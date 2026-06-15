/**
 * KnowledgeCheckSkill — orchestrates knowledge check tools.
 */

import {
  create_knowledge_check, set_knowledge_check_title, set_knowledge_check_description,
  get_knowledge_check_question_types, add_question_to_knowledge_check, submit_knowledge_check,
  attach_knowledge_check_to_course, get_course_knowledge_checks_template,
} from '../tools/knowledgeCheckTools.js';
import { cleanupOnError } from './_cleanup.js';
import { generateWithLLM } from './_llm.js';
import { normalizeTitle, validateNumQuestions, generateQuestions, TITLE_REQUIRED_MSG, groundingPrefix } from './_validation.js';
import { KC_RULES, KC_MESSAGES } from './knowledgeCheckRules.js';

export const create_knowledge_check_skill = {
  name: 'create_knowledge_check_skill',
  description:
    'SKILL: Create a complete knowledge check end-to-end. Generates true/false questions via AI, ' +
    'creates the knowledge check, adds all questions, submits, and optionally attaches to a course.',
  input_schema: {
    type: 'object',
    properties: {
      title:         { type: 'string', description: 'Knowledge check title.' },
      topic:         { type: 'string', description: 'Topic for AI-generated questions.' },
      num_questions: { type: 'number', description: 'Number of questions. Default: 5.' },
      difficulty:    { type: 'string', enum: ['Beginner', 'Intermediate', 'Advanced'], description: 'Default: Beginner.' },
      course_id:     { type: 'string', description: 'Optional: attach to this course.' },
    },
    required: ['title', 'topic'],
  },
  execute: async ({ title, topic, num_questions, difficulty = KC_RULES.DEFAULT_DIFFICULTY, course_id }) => {
    // Validate + normalize input uniformly (title required, count = positive int ≤ MAX)
    const cleanTitle = normalizeTitle(title);
    if (!cleanTitle) return { error: TITLE_REQUIRED_MSG, recoverable: true };
    const nq = validateNumQuestions(num_questions, KC_RULES.DEFAULT_QUESTIONS);
    if (nq.error) return { error: nq.error, recoverable: true };
    num_questions = nq.value;

    // Step 1: Generate questions — LLM (retries once on bad JSON), clamped to num_questions
    const questions = await generateQuestions(generateWithLLM,
      groundingPrefix('notes/material') + `Generate ${num_questions} knowledge check questions about "${topic}" at ${difficulty} level.
Each question should have a statement and indicate if it's true or false.
Return JSON: [{"statement":"statement to verify","isTrue":true/false,"explanation":"why"}]
Return ONLY a JSON array, no markdown formatting, no code blocks.`,
      num_questions);

    // Step 2: Create knowledge check — TOOL: create_knowledge_check
    const kcRes = await create_knowledge_check.execute({});
    const kc_id = kcRes.kc_id;
    if (!kc_id) throw new Error(KC_MESSAGES.createFailed);

    return cleanupOnError('/api/knowledge-check', kc_id, async () => {

    // Step 2b: Set title — TOOL: set_knowledge_check_title
    // (Was missing — KCs were created with a null title and showed blank on Learnato.)
    await set_knowledge_check_title.execute({ kc_id, title: cleanTitle });

    // Step 2c: Fill the description field (was left blank on the LMS). Best-effort.
    const kcDescription = `A ${String(difficulty).toLowerCase()} knowledge check on ${topic} with ${questions.length} true/false question${questions.length === 1 ? '' : 's'}.`;
    try { await set_knowledge_check_description.execute({ kc_id, description: kcDescription }); }
    catch (e) { console.log('kc description set failed:', e.response?.status ?? e.message); }

    // Step 3: Get question types — TOOL: get_knowledge_check_question_types
    const typesRes = await get_knowledge_check_question_types.execute();
    const types = typesRes.question_types ?? [];
    const kcType = types.find(t => t.shortName === 'YES_NO' || t.shortName === 'SINGLE_SELECT') ?? types[0];
    if (!kcType) throw new Error(KC_MESSAGES.noQuestionType);

    // Step 4: Add questions — TOOL: add_question_to_knowledge_check (x N). One bad
    // question shouldn't trash the whole KC — skip it; the added===0 guard catches a total failure.
    let added = 0;
    for (let i = 0; i < questions.length; i++) {
      const q = questions[i];
      try {
        const res = await add_question_to_knowledge_check.execute({
          kc_id,
          kc_question_type_id: kcType.id,
          title: q.statement,
          points: KC_RULES.DEFAULT_POINTS,
          options: [
            { text: 'True',  isCorrect: q.isTrue,  explanation: q.explanation || null },
            { text: 'False', isCorrect: !q.isTrue, explanation: null },
          ],
        });
        if (res?.error || !res?.question_id) continue;
        added++;
      } catch (e) {
        console.log('kc question add failed:', e.response?.status ?? e.message);
      }
    }
    // Guard: never leave a silently-empty knowledge check — the throw triggers cleanupOnError.
    if (added === 0) throw new Error(KC_MESSAGES.emptyKnowledgeCheck);

    // Step 6: Submit — TOOL: submit_knowledge_check
    await submit_knowledge_check.execute({ kc_id });

    // Step 7: Attach to course (optional) — TOOL: attach_knowledge_check_to_course.
    // BEST-EFFORT: a bad course_id must not discard the KC we just built.
    let attachedTo = null;
    let attachFailed = false;
    if (course_id) {
      try {
        await attach_knowledge_check_to_course.execute({ course_id, kc_ids: [kc_id] });
        attachedTo = course_id;
      } catch {
        attachFailed = true;
      }
    }

    return {
      status: 'ok',
      kc_id,
      title: cleanTitle,
      questions_added: added,
      attached_to_course: attachedTo,
      message: KC_MESSAGES.created(cleanTitle, added)
        + (attachedTo ? KC_MESSAGES.courseAttached : attachFailed ? KC_MESSAGES.courseAttachFailed : ''),
    };
    });
  },
};

export const attach_knowledge_check_skill = {
  name: 'attach_knowledge_check_skill',
  description: 'SKILL: Attach a knowledge check to a course and confirm.',
  input_schema: {
    type: 'object',
    properties: {
      kc_id:     { type: 'string', description: 'Knowledge check UUID.' },
      course_id: { type: 'string' },
    },
    required: ['kc_id', 'course_id'],
  },
  execute: async ({ kc_id, course_id }) => {
    await attach_knowledge_check_to_course.execute({ course_id, kc_ids: [kc_id] });
    const verifyRes = await get_course_knowledge_checks_template.execute({ course_id });
    const kcs = verifyRes.knowledge_checks ?? [];
    return {
      status: 'ok',
      kc_id,
      course_id,
      total_in_course: kcs.length,
      message: `Knowledge check attached. Course now has ${kcs.length} knowledge check(s).`,
    };
  },
};
