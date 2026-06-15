/**
 * PollSkill — orchestrates the poll TOOLS (skill → tools → LMS API).
 *
 * The skill composes the atomic poll tools rather than calling the LMS directly,
 * so each endpoint's payload/fallback/cap logic lives in ONE place (the tool) and
 * a fix to a tool automatically benefits the skill.
 */

import {
  create_poll, set_poll_title, set_poll_description,
  add_poll_question, submit_poll, set_poll_settings, attach_poll_to_course, get_course_polls,
} from '../tools/pollTools.js';
import { normalizeTitle, validateNumQuestions, generateQuestions, TITLE_REQUIRED_MSG, groundingPrefix } from './_validation.js';
import { cleanupOnError } from './_cleanup.js';
import { generateWithLLM } from './_llm.js';
import { POLL_RULES, POLL_MESSAGES, parseDuration } from './pollRules.js';

/**
 * Repair + validate the LLM's question output so the poll can't be malformed:
 *  - question text from any of title/question/text (LLM key drift)
 *  - options accepted as [{text}], [{label}], or plain strings ["a","b"]
 *  - drop blank/whitespace options, de-dupe case-insensitively
 *  - clamp option count when the user asked for a specific number
 *  - drop any question left with a blank prompt or fewer than 2 options
 * Returns a clean [{ text, options: string[] }] (possibly shorter, or empty).
 */
export function cleanPollQuestions(raw, maxOpts) {
  const out = [];
  for (const q of (Array.isArray(raw) ? raw : [])) {
    const text = String(q?.title ?? q?.question ?? q?.text ?? '').trim();
    if (!text) continue;
    const seen = new Set();
    let opts = [];
    for (const o of (Array.isArray(q?.options) ? q.options : [])) {
      const t = String(o?.text ?? o?.label ?? o ?? '').trim();
      if (!t || seen.has(t.toLowerCase())) continue;
      seen.add(t.toLowerCase());
      opts.push(t);
    }
    if (maxOpts) opts = opts.slice(0, maxOpts);
    if (opts.length < POLL_RULES.MIN_OPTIONS) continue;   // a poll question needs at least MIN_OPTIONS choices
    out.push({ text, options: opts });
  }
  return out;
}

export const create_poll_skill = {
  name: 'create_poll_skill',
  description:
    'SKILL: Create a complete poll end-to-end. Generates questions with options via AI, ' +
    'creates the poll, adds questions, submits, publishes, and optionally attaches to a course. ' +
    'Set allow_multiple=true for multi-select polls ("select all that apply"). ' +
    'IF the user dictates the EXACT questions and/or options ("ask exactly these…", ' +
    '"with options A, B, C only", a numbered list), pass them in `questions` (used verbatim); ' +
    'otherwise omit `questions` and they are generated from the topic.',
  input_schema: {
    type: 'object',
    properties: {
      title:          { type: 'string', description: 'Poll title.' },
      topic:          { type: 'string', description: 'Topic for AI-generated questions (used only when `questions` is not given).' },
      num_questions:  { type: 'number', description: 'Number of questions. Default: 3. Polls allow at most 5. Ignored when `questions` is given.' },
      num_options:    { type: 'number', description: 'Options per question. Default 3–4; honoured up to 10 if the user asks for a specific number (e.g. 8 options).' },
      questions: {
        type: 'array',
        description: 'OPTIONAL. Use ONLY when the user dictates the exact questions/options. Each item is the user\'s ' +
          'verbatim question with its options — used as-is, NOT regenerated. Omit to auto-generate from the topic.',
        items: {
          type: 'object',
          properties: {
            title:   { type: 'string', description: 'Exact question text.' },
            options: { type: 'array', items: { type: 'object', properties: { text: { type: 'string' } } },
                       description: 'Exact options for this question (≥2).' },
          },
        },
      },
      allow_multiple: { type: 'boolean', description: 'true if learners may select MULTIPLE options per question (multi-select / "select all that apply"). Default false (single choice).' },
      duration:       { type: 'string', description: 'Optional: poll duration from the "Duration of Poll?" answer (e.g. "2 mins", "5 minutes", or a number of minutes). Defaults to 2 minutes.' },
      course_id:      { type: 'string', description: 'Optional: attach to this course.' },
    },
    required: ['title', 'topic'],
  },
  execute: async ({ title, topic, num_questions, num_options, questions, allow_multiple = false, duration, course_id }) => {
    // Validate + normalize input uniformly (title required, count = positive int ≤ MAX)
    const cleanTitle = normalizeTitle(title);
    if (!cleanTitle) return { error: TITLE_REQUIRED_MSG, recoverable: true };

    // Dictated content: the user gave the exact questions/options → use them verbatim.
    const dictated = Array.isArray(questions) && questions.length > 0;

    // Count = dictated length (if given) else num_questions; validated against the cap either way.
    const nq = validateNumQuestions(dictated ? questions.length : num_questions, POLL_RULES.DEFAULT_QUESTIONS, POLL_RULES.MAX_QUESTIONS);
    if (nq.error) return { error: nq.error, recoverable: true };
    num_questions = nq.value;

    // Option count: default DEFAULT_OPTIONS; honour an explicit request, clamped to [MIN,MAX]_OPTIONS.
    const maxOpts = (typeof num_options === 'number' && Number.isInteger(num_options))
      ? Math.max(POLL_RULES.MIN_OPTIONS, Math.min(POLL_RULES.MAX_OPTIONS, num_options)) : null;
    const optSpec = maxOpts ? `exactly ${maxOpts}` : POLL_RULES.DEFAULT_OPTIONS;

    // Step 1: Obtain questions — either the user's dictated ones (verbatim) or AI-generated.
    let cleaned;
    if (dictated) {
      // Keep the dictated question TEXT verbatim. Honour dictated options where given;
      // for any dictated question WITHOUT enough options, generate options for that exact
      // question (so "ask exactly X, Y, Z" works even when the user gives no options).
      const parsed = [];
      for (const q of questions) {
        const text = String(q?.title ?? q?.question ?? q?.text ?? '').trim();
        if (!text) continue;
        const opts = (Array.isArray(q?.options) ? q.options : [])
          .map((o) => String(o?.text ?? o?.label ?? o ?? '').trim()).filter(Boolean);
        parsed.push({ title: text, options: opts });
      }
      const need = parsed.filter((p) => p.options.length < POLL_RULES.MIN_OPTIONS).map((p) => p.title);
      if (need.length) {
        let gen = [];
        try {
          gen = await generateQuestions(generateWithLLM,
            `For each poll question below, write ${optSpec} short, distinct answer options. Keep each question's text EXACTLY as given.
Return ONLY a JSON array, one object per question IN THE SAME ORDER:
[{"title":"<question text>","options":[{"text":"option 1"},{"text":"option 2"}]}]
Questions:
${need.map((t, i) => `${i + 1}. ${t}`).join('\n')}`,
            need.length);
        } catch { /* fall back to Yes/No below */ }
        let gi = 0;
        for (const p of parsed) {
          if (p.options.length < POLL_RULES.MIN_OPTIONS) {
            const g = gen.find((x) => String(x?.title ?? '').trim().toLowerCase() === p.title.toLowerCase()) ?? gen[gi];
            const gopts = (Array.isArray(g?.options) ? g.options : [])
              .map((o) => String(o?.text ?? o ?? '').trim()).filter(Boolean);
            p.options = gopts.length >= POLL_RULES.MIN_OPTIONS ? gopts : ['Yes', 'No'];
            gi++;
          }
        }
      }
      cleaned = cleanPollQuestions(parsed, POLL_RULES.MAX_OPTIONS);
    } else {
      const generated = await generateQuestions(generateWithLLM,
        groundingPrefix('feedback/data') + `Generate ${num_questions} poll questions about "${topic}" with ${optSpec} options each.
Every question MUST have at least 2 distinct, non-empty options.
Return ONLY a JSON array, no markdown formatting, no code blocks:
[{"title":"question text","options":[{"text":"option 1"},{"text":"option 2"}]}]`,
        num_questions);
      cleaned = cleanPollQuestions(generated, maxOpts);
    }
    if (cleaned.length === 0) {
      return { error: POLL_MESSAGES.noValidQuestions, recoverable: true };
    }

    // Step 2: Create poll shell — TOOL create_poll
    const createRes = await create_poll.execute({});
    const poll_id = createRes.poll_id;
    if (!poll_id) throw new Error(POLL_MESSAGES.createFailed);

    return cleanupOnError('/api/poll', poll_id, async () => {
    // Step 3: Set title — TOOL set_poll_title
    try {
      await set_poll_title.execute({ poll_id, title: cleanTitle });
    } catch (err) {
      console.log('POLL TITLE ERROR:', err.response?.status, err.response?.data);
      throw new Error(POLL_MESSAGES.titleSetFailed(err.lmsMessage ?? err.message));
    }

    // Step 4: Set description — TOOL set_poll_description (best-effort)
    try { await set_poll_description.execute({ poll_id, description: `A poll to gather learner opinions on ${topic}.` }); }
    catch (e) { console.log('poll description set failed:', e.response?.status ?? e.message); }

    // Step 5: Add each question — TOOL add_poll_question (resolves the type by name,
    // does the create-shell + content PUT, and reports a typeFallback if the tenant
    // lacks MULTI_SELECT). skipCapCheck: the count was already validated above.
    const typeName = allow_multiple ? 'MULTI_SELECT' : 'SINGLE_SELECT';
    let added = 0;
    let typeDowngraded = false;
    for (const q of cleaned) {
      const res = await add_poll_question.execute({
        poll_id,
        question_type_name: typeName,
        questionData: { title: q.text, options: q.options.map((text) => ({ text })) },
        skipCapCheck: true,
      });
      if (res?.error || !res?.question_id) continue;
      if (res.typeFallback) typeDowngraded = true;
      added++;
    }
    // Guard: never leave a silently-empty poll (every add failed) — the throw
    // triggers cleanupOnError, which trashes the orphan instead of "succeeding".
    if (added === 0) throw new Error(POLL_MESSAGES.emptyPoll);

    // Step 6: Submit poll — TOOL submit_poll
    await submit_poll.execute({ poll_id });

    // Step 7: Set duration — TOOL set_poll_settings (best-effort; the poll is already
    // saved, so a settings failure must NOT discard it). duration is normalized to
    // seconds via parseDuration (default = DEFAULT_DURATION_SECONDS).
    const durationSeconds = parseDuration(duration);
    let durationSet = false;
    try {
      await set_poll_settings.execute({ poll_id, duration: durationSeconds });
      durationSet = true;
    } catch (e) {
      console.log('poll duration set failed:', e.response?.status ?? e.message);
    }

    // Step 8: Attach to course (optional) — TOOL attach_poll_to_course. BEST-EFFORT:
    // a bad course_id must not discard the poll we just built.
    let attachedTo = null;
    let attachFailed = false;
    if (course_id) {
      try {
        await attach_poll_to_course.execute({ course_id, poll_ids: [poll_id] });
        attachedTo = course_id;
      } catch {
        attachFailed = true;
      }
    }

    const effectiveMulti = allow_multiple && !typeDowngraded;
    const selLabel = effectiveMulti ? 'multi-select' : 'single-choice';
    const message = POLL_MESSAGES.created(cleanTitle, added, selLabel)
      + (typeDowngraded ? POLL_MESSAGES.multiSelectDowngrade : '')
      + (durationSet ? '' : POLL_MESSAGES.durationSetFailed)
      + (attachedTo ? POLL_MESSAGES.courseAttached : attachFailed ? POLL_MESSAGES.courseAttachFailed : '');
    return {
      status: 'ok',
      poll_id,
      title: cleanTitle,
      questions_added: added,
      selection: effectiveMulti ? 'multiple' : 'single',
      duration_seconds: durationSet ? durationSeconds : null,
      attached_to_course: attachedTo,
      message,
    };
    });
  },
};

export const attach_poll_skill = {
  name: 'attach_poll_skill',
  description: 'SKILL: Attach a poll to a course and confirm.',
  input_schema: {
    type: 'object',
    properties: {
      poll_id:   { type: 'string' },
      course_id: { type: 'string' },
    },
    required: ['poll_id', 'course_id'],
  },
  execute: async ({ poll_id, course_id }) => {
    await attach_poll_to_course.execute({ course_id, poll_ids: [poll_id] });   // TOOL
    const verify = await get_course_polls.execute({ course_id });              // TOOL
    const polls = Array.isArray(verify.polls) ? verify.polls : [];
    return {
      status: 'ok',
      poll_id,
      course_id,
      total_polls_in_course: polls.length,
      message: `Poll attached. Course now has ${polls.length} poll(s): ${polls.map(p => p.title).join(', ')}.`,
    };
  },
};
