/**
 * SurveySkill — orchestrates survey tools.
 */

import {
  create_survey, set_survey_title, set_survey_description, get_survey_question_types,
  add_survey_question, submit_survey, attach_survey_to_course, get_course_surveys,
} from '../tools/surveyTools.js';
import { cleanupOnError } from './_cleanup.js';
import { generateWithLLM } from './_llm.js';
import { normalizeTitle, validateNumQuestions, generateQuestions, TITLE_REQUIRED_MSG, groundingPrefix } from './_validation.js';
import { SURVEY_RULES, SURVEY_MESSAGES } from './surveyRules.js';

export const create_survey_skill = {
  name: 'create_survey_skill',
  description:
    'SKILL: Create a complete survey end-to-end. Generates questions with AI, creates the survey, ' +
    'adds all questions, submits it, and optionally attaches to a course.',
  input_schema: {
    type: 'object',
    properties: {
      title:         { type: 'string', description: 'Survey title.' },
      topic:         { type: 'string', description: 'Topic for AI-generated questions.' },
      num_questions: { type: 'number', description: 'Number of questions. Default: 5.' },
      course_id:     { type: 'string', description: 'Optional: attach to this course after creating.' },
    },
    required: ['title', 'topic'],
  },
  execute: async ({ title, topic, num_questions, course_id }) => {
    // Validate + normalize input uniformly (title required, count = positive int ≤ MAX)
    const cleanTitle = normalizeTitle(title);
    if (!cleanTitle) return { error: TITLE_REQUIRED_MSG, recoverable: true };
    const nq = validateNumQuestions(num_questions, SURVEY_RULES.DEFAULT_QUESTIONS);
    if (nq.error) return { error: nq.error, recoverable: true };
    num_questions = nq.value;

    // Step 1: Generate question texts via LLM
    const genPrompt = groundingPrefix('feedback/data') + `Generate ${num_questions} survey questions about "${topic}".
Return ONLY a JSON array, no markdown formatting, no code blocks:
[{"question":"question text"},{"question":"another question"}]`;

    // Generate + parse (retries once on bad JSON), clamped to exactly num_questions
    const questions = await generateQuestions(generateWithLLM, genPrompt, num_questions);

    // Step 2: Create survey — TOOL create_survey
    const createRes = await create_survey.execute({});
    const survey_id = createRes.survey_id;
    if (!survey_id) throw new Error(SURVEY_MESSAGES.createFailed);

    return cleanupOnError('/api/survey', survey_id, async () => {

    // Step 3: Set title — TOOL set_survey_title
    await set_survey_title.execute({ survey_id, title: cleanTitle });

    // Step 3b: Set description — TOOL set_survey_description (best-effort)
    try { await set_survey_description.execute({ survey_id, description: `A survey to collect feedback on ${topic}.` }); }
    catch (e) { console.log('survey description set failed:', e.response?.status ?? e.message); }

    // Step 4: Get question types — TOOL get_survey_question_types
    const typesRes = await get_survey_question_types.execute();
    const types = typesRes.question_types ?? [];
    const shortTextType = types.find(t => t.shortName === 'SHORT_TEXT') ?? types[0];
    if (!shortTextType) throw new Error(SURVEY_MESSAGES.noQuestionType);

    // Step 5: Add questions — TOOL add_survey_question (x N). One malformed question
    // shouldn't trash the whole survey — skip it; the added===0 guard catches a total failure.
    let added = 0;
    for (let i = 0; i < questions.length; i++) {
      try {
        const res = await add_survey_question.execute({
          survey_id,
          survey_question_type_id: shortTextType.id,
          title: questions[i].question,
        });
        if (res?.error || !res?.question_id) continue;
        added++;
      } catch (e) {
        console.log('survey question add failed:', e.response?.status ?? e.message);
      }
    }
    // Guard: never leave a silently-empty survey — the throw triggers cleanupOnError.
    if (added === 0) throw new Error(SURVEY_MESSAGES.emptySurvey);

    // Step 6: Submit survey — TOOL submit_survey
    await submit_survey.execute({ survey_id });

    // Step 7: Attach to course (optional) — TOOL attach_survey_to_course. BEST-EFFORT:
    // a bad course_id must not discard the survey we just built.
    let attachedTo = null;
    let attachFailed = false;
    if (course_id) {
      try {
        await attach_survey_to_course.execute({ course_id, survey_ids: [survey_id] });
        attachedTo = course_id;
      } catch {
        attachFailed = true;
      }
    }

    return {
      status: 'ok',
      survey_id,
      title: cleanTitle,
      questions_added: added,
      attached_to_course: attachedTo,
      message: SURVEY_MESSAGES.created(cleanTitle, added)
        + (attachedTo ? SURVEY_MESSAGES.courseAttached : attachFailed ? SURVEY_MESSAGES.courseAttachFailed : ''),
    };
    });
  },
};

export const attach_survey_skill = {
  name: 'attach_survey_skill',
  description: 'SKILL: Attach a survey to a course and confirm the attachment.',
  input_schema: {
    type: 'object',
    properties: {
      survey_id: { type: 'string' },
      course_id: { type: 'string' },
    },
    required: ['survey_id', 'course_id'],
  },
  execute: async ({ survey_id, course_id }) => {
    await attach_survey_to_course.execute({ course_id, survey_ids: [survey_id] });   // TOOL
    const verify = await get_course_surveys.execute({ course_id });                  // TOOL
    const surveys = Array.isArray(verify.surveys) ? verify.surveys : [];
    return {
      status: 'ok',
      survey_id,
      course_id,
      total_surveys_in_course: surveys.length,
      course_surveys: surveys.map(s => s.title),
      message: `Survey attached. Course now has ${surveys.length} survey(s): ${surveys.map(s => s.title).join(', ')}.`,
    };
  },
};
