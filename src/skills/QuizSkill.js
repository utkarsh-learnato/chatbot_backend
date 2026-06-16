/**
 * QuizSkill — orchestrates quiz tools to complete full quiz workflows.
 * Skills call tools; tools call the LMS API.
 */

import {
  create_empty_quiz, set_quiz_title, set_quiz_description, get_question_types,
  add_question_to_quiz, save_quiz, update_quiz_settings, attach_quiz_to_course, get_course_quizzes,
} from '../tools/quizTools.js';
import { normalizeTitle, validateNumQuestions, generateQuestions, TITLE_REQUIRED_MSG, groundingPrefix } from './_validation.js';
import { cleanupOnError } from './_cleanup.js';
import { generateWithLLM } from './_llm.js';
import { parseDuration } from './pollRules.js';   // shared minutes/seconds → seconds helper
import { QUIZ_RULES, QUIZ_MESSAGES } from './quizRules.js';

// ─── Tool: create_quiz_skill ──────────────────────────────────────────────────

export const create_quiz_skill = {
  name: 'create_quiz_skill',
  description:
    'SKILL: Create a complete quiz end-to-end. Generates questions with AI, creates the quiz, ' +
    'adds all questions, saves it, and optionally attaches to a course. ' +
    'Returns quiz_id. Use this instead of individual quiz tools.',
  input_schema: {
    type: 'object',
    properties: {
      title:        { type: 'string', description: 'Quiz title.' },
      topic:        { type: 'string', description: 'Topic for AI-generated questions.' },
      num_questions:{ type: 'number', description: 'Number of questions. Default: 5.' },
      difficulty:   { type: 'string', enum: ['Beginner', 'Intermediate', 'Advanced'], description: 'Default: Beginner.' },
      duration:     { type: 'string', description: 'Optional: the "Duration of Quiz?" answer (e.g. "30 mins"). Sets the quiz time limit.' },
      course_id:    { type: 'string', description: 'Optional: attach quiz to this course after creating.' },
    },
    required: ['title', 'topic'],
  },
  execute: async ({ title, topic, num_questions, difficulty = QUIZ_RULES.DEFAULT_DIFFICULTY, duration, course_id }) => {
    // Validate + normalize input uniformly (title required, count = positive int ≤ MAX)
    const cleanTitle = normalizeTitle(title);
    if (!cleanTitle) return { error: TITLE_REQUIRED_MSG, recoverable: true };
    const nq = validateNumQuestions(num_questions, QUIZ_RULES.DEFAULT_QUESTIONS);
    if (nq.error) return { error: nq.error, recoverable: true };
    num_questions = nq.value;

    // Step 1: Generate questions via LLM
    const genPrompt = groundingPrefix('notes/material') + `Generate ${num_questions} multiple-choice quiz questions about "${topic}" at ${difficulty} level.
Return JSON array:
[{"title":"question","options":[{"text":"opt","isCorrect":true/false}],"explanation":"why"}]
Return ONLY valid JSON, no markdown.`;

    // Generate + parse (retries once on bad JSON), clamped to exactly num_questions
    const questions = await generateQuestions(generateWithLLM, genPrompt, num_questions);

    // Step 2: Create quiz shell + default module — TOOL create_empty_quiz
    const createRes = await create_empty_quiz.execute({});
    const quiz_id = createRes.quiz_id;
    const module_id = createRes.module_id;
    if (!quiz_id) throw new Error(QUIZ_MESSAGES.createFailed);

    return cleanupOnError('/api/quiz', quiz_id, async () => {

    // Step 3: Set title — TOOL set_quiz_title
    await set_quiz_title.execute({ quiz_id, title: cleanTitle });

    // Step 4: Set description — TOOL set_quiz_description (best-effort)
    const quizDescription = `A ${String(difficulty).toLowerCase()} quiz on ${topic} with ${questions.length} question${questions.length === 1 ? '' : 's'} to test understanding of the topic.`;
    try { await set_quiz_description.execute({ quiz_id, description: quizDescription }); }
    catch (e) { console.log('quiz description set failed:', e.response?.status ?? e.message); }

    // Step 5: Get question types — TOOL get_question_types
    const typesRes = await get_question_types.execute();
    const questionTypes = typesRes.question_types ?? [];
    const singleSelect = questionTypes.find(t =>
      t.shortName === 'SINGLE_SELECT' || t.name === 'Single Select Question'
    );
    if (!singleSelect) throw new Error(QUIZ_MESSAGES.noQuestionType);

    // Step 6: Add questions — TOOL add_question_to_quiz (x N). The tool now applies
    // the exactly-one-correct + non-empty-explanation normalisation the skill used to.
    let added = 0;
    for (const q of questions) {
      try {
        const res = await add_question_to_quiz.execute({
          quiz_id,
          quiz_module_id: module_id,
          quiz_question_type_id: singleSelect.id,
          title: q.title,
          options: Array.isArray(q.options) ? q.options : [],
          explanation: q.explanation,
          points: QUIZ_RULES.DEFAULT_POINTS,
        });
        if (res?.error || !res?.question_id) continue;
        added++;
      } catch (e) {
        // One malformed question shouldn't trash the whole quiz — skip it and
        // continue; the added===0 guard below catches a total failure.
        console.log('quiz question add failed:', e.response?.status ?? e.message);
      }
    }
    // Guard: never leave a silently-empty quiz (every add failed) — the throw
    // triggers cleanupOnError, which trashes the orphan instead of "succeeding".
    if (added === 0) throw new Error(QUIZ_MESSAGES.emptyQuiz);

    // Step 7: Save quiz — TOOL save_quiz
    await save_quiz.execute({ quiz_id });

    // Step 7b: Set duration — TOOL update_quiz_settings (the "Duration of Quiz?" answer).
    // BEST-EFFORT: the quiz is already saved, so a settings failure must not discard it.
    let durationSeconds = null;
    if (duration != null && String(duration).trim()) {
      try {
        durationSeconds = parseDuration(duration);
        await update_quiz_settings.execute({ quiz_id, duration: durationSeconds });
      } catch (e) {
        durationSeconds = null;
        console.log('quiz duration set failed:', e.response?.status ?? e.message);
      }
    }

    // Step 8: Attach to course (optional) — TOOL attach_quiz_to_course. BEST-EFFORT:
    // a bad course_id must not discard the quiz we just built.
    let attachedTo = null;
    let attachFailed = false;
    if (course_id) {
      try {
        await attach_quiz_to_course.execute({ course_id, quiz_ids: [quiz_id] });
        attachedTo = course_id;
      } catch {
        attachFailed = true;
      }
    }

    return {
      status: 'ok',
      quiz_id,
      title: cleanTitle,
      questions_added: added,
      duration_seconds: durationSeconds,
      attached_to_course: attachedTo,
      message: QUIZ_MESSAGES.created(cleanTitle, added)
        + (attachedTo ? QUIZ_MESSAGES.courseAttached : attachFailed ? QUIZ_MESSAGES.courseAttachFailed : ''),
    };
    });
  },
};

// ─── Tool: attach_quiz_skill ──────────────────────────────────────────────────

export const attach_quiz_skill = {
  name: 'attach_quiz_skill',
  description: 'SKILL: Attach a quiz to a course and confirm the attachment.',
  input_schema: {
    type: 'object',
    properties: {
      quiz_id:   { type: 'string' },
      course_id: { type: 'string' },
    },
    required: ['quiz_id', 'course_id'],
  },
  execute: async ({ quiz_id, course_id }) => {
    await attach_quiz_to_course.execute({ course_id, quiz_ids: [quiz_id] });   // TOOL
    const verify = await get_course_quizzes.execute({ course_id });            // TOOL
    const quizzes = Array.isArray(verify.quizzes) ? verify.quizzes : [];

    return {
      status: 'ok',
      quiz_id,
      course_id,
      total_quizzes_in_course: quizzes.length,
      course_quizzes: quizzes.map(q => q.title),
      message: `Quiz attached. Course now has ${quizzes.length} quiz(zes): ${quizzes.map(q => q.title).join(', ')}.`,
    };
  },
};
