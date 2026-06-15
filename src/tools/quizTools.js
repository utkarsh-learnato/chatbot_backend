import lmsClient from '../lmsClient.js';
import { resolveQuestion } from './_questionEdit.js';

export const create_empty_quiz = {
  name: 'create_empty_quiz',
  description: 'Create a quiz draft and default module. Returns quiz_id and module_id (both required for add_question_to_quiz).',
  input_schema: {
    type: 'object',
    properties: {
      folderId: { type: 'string', description: 'Optional folder UUID to organise the quiz.' },
    },
    required: [],
  },
  execute: async ({ folderId } = {}) => {
    const quizBody = { isTemplate: true };
    if (folderId) quizBody.folderId = folderId;
    const quizRes = await lmsClient.post('/api/quiz', quizBody);
    const quiz_id = quizRes.data?.data?.id ?? quizRes.data?.id;
    if (!quiz_id) throw new Error('Quiz creation returned no id');

    const modRes = await lmsClient.post('/api/quiz/quiz-module', {
      quizId: quiz_id,
      title: 'Questions',
    });
    const module_id = modRes.data?.data?.id ?? modRes.data?.id;

    return { status: 'ok', quiz_id, module_id };
  },
};

export const set_quiz_title = {
  name: 'set_quiz_title',
  description: 'Set or update a quiz title.',
  input_schema: {
    type: 'object',
    properties: {
      quiz_id: { type: 'string', description: 'UUID of the quiz to update.' },
      title:   { type: 'string', description: 'New title for the quiz.' },
    },
    required: ['quiz_id', 'title'],
  },
  execute: async ({ quiz_id, title }) => {
    const res = await lmsClient.put('/api/quiz/title', { id: quiz_id, title });
    return { status: 'ok', quiz_id, title, data: res.data?.data ?? res.data };
  },
};

export const set_quiz_description = {
  name: 'set_quiz_description',
  description: 'Set or update a quiz description.',
  input_schema: {
    type: 'object',
    properties: {
      quiz_id:     { type: 'string', description: 'UUID of the quiz.' },
      description: { type: 'string', description: 'Description text for the quiz.' },
    },
    required: ['quiz_id', 'description'],
  },
  execute: async ({ quiz_id, description }) => {
    const res = await lmsClient.put('/api/quiz/description', { id: quiz_id, description });
    return { status: 'ok', quiz_id, data: res.data?.data ?? res.data };
  },
};

export const get_question_types = {
  name: 'get_question_types',
  description: 'Get quiz question type IDs needed for add_question_to_quiz. Types: SINGLE_SELECT, MULTI_SELECT, YES_NO, SHORT_TEXT, SCORE, LIKERT, NPS.',
  input_schema: { type: 'object', properties: {}, required: [] },
  execute: async () => {
    const res = await lmsClient.get('/api/quiz/quiz-question-type');
    // API returns { questionTypes: [...] } not { data: [...] }
    const types = res.data?.data ?? res.data?.questionTypes ?? res.data ?? [];
    return { status: 'ok', question_types: types };
  },
};

export const add_question_to_quiz = {
  name: 'add_question_to_quiz',
  description: 'Add one question to a quiz module. Returns question_id. Call once per question.',
  input_schema: {
    type: 'object',
    properties: {
      quiz_id: {
        type: 'string',
        description: 'UUID of the quiz (returned by create_empty_quiz).',
      },
      quiz_module_id: {
        type: 'string',
        description: 'UUID of the quiz module (returned by create_empty_quiz).',
      },
      quiz_question_type_id: {
        type: 'string',
        description: 'UUID of the question type from get_question_types.',
      },
      title: { type: 'string', description: 'The question text.' },
      options: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            text:      { type: 'string' },
            isCorrect: { type: 'boolean' },
          },
        },
        description: 'Answer choices. For YES_NO use [{ text: "Yes" }, { text: "No" }].',
      },
      explanation: { type: 'string', description: 'Shown after answering.' },
      points:      { type: 'number', description: 'Point value. Default: 1.' },
    },
    required: ['quiz_id', 'quiz_module_id', 'quiz_question_type_id', 'title'],
  },
  execute: async ({ quiz_id, quiz_module_id, quiz_question_type_id, title, options = [], explanation, points = 1 }) => {
    // Step 1: create empty question shell (POST only accepts these 3 fields)
    const createRes = await lmsClient.post('/api/quiz/quiz-question', {
      quizId:             quiz_id,
      quizModuleId:       quiz_module_id,
      quizQuestionTypeId: quiz_question_type_id,
    });
    const question_id = createRes.data?.data?.id ?? createRes.data?.id;
    if (!question_id) throw new Error('Question creation returned no id');

    // Step 2: set content via PUT (live API confirmed: PUT works, PATCH returns 405)
    const updateBody = {
      id:       question_id,
      question: title,
      points,
      isMandatory: true,
    };
    if (options.length > 0) {
      // SINGLE_SELECT requires EXACTLY ONE correct option (the LMS rejects 0 or >1),
      // and the quiz API rejects empty option explanations. Normalise whatever was
      // passed: pick one correct, and fill each explanation (per-option → question →
      // a generic fallback). Mirrors the rule the create skill used to apply.
      let correctIdx = options.findIndex((o) => o.isCorrect);
      if (correctIdx < 0) correctIdx = 0;
      updateBody.multiChoiceOptions = options.map((opt, i) => {
        const isCorrect = i === correctIdx;
        const exp = String(opt.explanation ?? explanation ?? '').trim() || (isCorrect ? 'Correct answer.' : 'Incorrect answer.');
        return { text: opt.text, order: i + 1, isCorrect, explanation: exp };
      });
    }

    try {
      const updateRes = await lmsClient.put('/api/quiz/quiz-question', updateBody);
      return { status: 'ok', question_id, data: updateRes.data?.data ?? updateRes.data };
    } catch (err) {
      return {
        status: 'partial',
        question_id,
        warning: `Question shell created but content update failed: ${err.lmsMessage ?? err.message}`,
      };
    }
  },
};

export const get_quiz = {
  name: 'get_quiz',
  description: 'Get quiz details including questions and status.',
  input_schema: {
    type: 'object',
    properties: {
      quiz_id: { type: 'string', description: 'UUID of the quiz.' },
    },
    required: ['quiz_id'],
  },
  execute: async ({ quiz_id }) => {
    const res = await lmsClient.get(`/api/quiz/${quiz_id}`);
    return { status: 'ok', quiz: res.data?.data ?? res.data };
  },
};

export const update_quiz_question = {
  name: 'update_quiz_question',
  description:
    'Edit an EXISTING question in a quiz — change its text, options, correct answer, or explanation — then re-save. ' +
    'Use this (NOT add_question_to_quiz) when the user refers to a question that already exists, e.g. "question 2 should ask…", ' +
    '"fix the options on question 3". Identify the question by its 1-based position (question_number) or its question_id.',
  input_schema: {
    type: 'object',
    properties: {
      quiz_id:         { type: 'string', description: 'UUID of the quiz that contains the question.' },
      question_number: { type: 'number', description: '1-based position of the question to edit (1 = first). Use this OR question_id.' },
      question_id:     { type: 'string', description: 'UUID of the specific question to edit (alternative to question_number).' },
      title:           { type: 'string', description: 'New question text (omit to keep current).' },
      options:         { type: 'array',
                         items: { type: 'object', properties: { text: { type: 'string' }, isCorrect: { type: 'boolean' } } },
                         description: 'New answer choices — REPLACES existing. Mark the right one isCorrect:true (omit to keep current).' },
      explanation:     { type: 'string', description: 'Explanation shown after answering (optional).' },
    },
    required: ['quiz_id'],
  },
  execute: async ({ quiz_id, question_number, question_id, title, options, explanation }) => {
    const { target, count, error } = await resolveQuestion('/api/quiz', quiz_id, { question_id, question_number });
    if (error === 'no_questions') return { status: 'error', error: 'This quiz has no questions to edit.', recoverable: true };
    if (!target?.id) {
      return { status: 'error', recoverable: true,
        error: `Couldn't find that question — the quiz has ${count} question(s); use question_number 1–${count}.` };
    }
    if (title === undefined && !(Array.isArray(options) && options.length)) {
      return { status: 'error', error: 'Provide a new title and/or options to update.', recoverable: true };
    }

    const updateBody = { id: target.id, points: target.points ?? 1, isMandatory: true };
    if (title !== undefined) updateBody.question = title;
    if (Array.isArray(options) && options.length) {
      // SINGLE_SELECT requires EXACTLY ONE correct option + non-empty explanations.
      let correctIdx = options.findIndex((o) => o.isCorrect);
      if (correctIdx < 0) correctIdx = 0;
      updateBody.multiChoiceOptions = options.map((o, i) => {
        const isCorrect = i === correctIdx;
        const exp = String(o.explanation ?? explanation ?? '').trim() || (isCorrect ? 'Correct answer.' : 'Incorrect answer.');
        return { text: o.text, order: i + 1, isCorrect, explanation: exp };
      });
    }
    await lmsClient.put('/api/quiz/quiz-question', updateBody);
    await lmsClient.put('/api/quiz', { id: quiz_id });   // re-save so the edit is committed/visible

    return {
      status: 'ok',
      quiz_id,
      question_id: target.id,
      position: question_id ? undefined : (question_number ?? 1),
      message: `Updated question ${question_number ?? ''}`.trim() + ' and re-saved the quiz.',
    };
  },
};

export const update_quiz_settings = {
  name: 'update_quiz_settings',
  description: 'Update quiz settings: duration, passing criteria, shuffle, etc.',
  input_schema: {
    type: 'object',
    properties: {
      quiz_id:  { type: 'string', description: 'UUID of the quiz.' },
      duration: { type: 'number', description: 'Time limit in seconds. Omit for untimed.' },
      settings: {
        type: 'object',
        description:
          'Behaviour flags: { shuffle, allowSkip, autoSubmission, showCorrectAnswer, showExplaination, displayScore, displayPassingCriteria }.',
      },
      passingCriteria: {
        type: 'array',
        description: 'Array of { title, minScore, maxScore } grade bands.',
        items: {
          type: 'object',
          properties: {
            title:    { type: 'string' },
            minScore: { type: 'number' },
            maxScore: { type: 'number' },
          },
        },
      },
    },
    required: ['quiz_id'],
  },
  execute: async ({ quiz_id, duration, settings, passingCriteria }) => {
    const body = { id: quiz_id };
    if (duration !== undefined)        body.duration = duration;
    if (settings !== undefined)        body.settings = settings;
    if (passingCriteria !== undefined) body.passingCriteria = passingCriteria;
    const res = await lmsClient.put('/api/quiz/settings', body);
    return { status: 'ok', quiz_id, data: res.data?.data ?? res.data };
  },
};

export const publish_quiz = {
  name: 'publish_quiz',
  description: 'Publish quiz so learners can take it. Irreversible — confirm with user first.',
  input_schema: {
    type: 'object',
    properties: {
      quiz_id: { type: 'string', description: 'UUID of the quiz to publish.' },
    },
    required: ['quiz_id'],
  },
  execute: async ({ quiz_id }) => {
    const res = await lmsClient.put('/api/quiz/start', { id: quiz_id });
    return { status: 'ok', quiz_id, data: res.data?.data ?? res.data };
  },
};

export const attach_quiz_to_course = {
  name: 'attach_quiz_to_course',
  description: 'Attach quizzes to a course.',
  input_schema: {
    type: 'object',
    properties: {
      course_id: { type: 'string', description: 'UUID of the target course/batch.' },
      quiz_ids: {
        type: 'array',
        items: { type: 'string' },
        description: 'Array of quiz UUIDs to attach.',
      },
    },
    required: ['course_id', 'quiz_ids'],
  },
  execute: async ({ course_id, quiz_ids }) => {
    const res = await lmsClient.post('/api/quiz/course', {
      courseId: course_id,
      quizIds:  quiz_ids,
    });
    // Verify by fetching quizzes now in course
    let courseQuizzes = [];
    try {
      const v = await lmsClient.get(`/api/quiz/template/course/${course_id}`);
      courseQuizzes = v.data?.data ?? [];
    } catch {}
    return {
      status: 'ok', course_id, quiz_ids,
      total_in_course_now: courseQuizzes.length,
      course_quizzes: courseQuizzes.map(q => ({ id: q.id, title: q.title })),
      message: `Quiz attached. Course now has ${courseQuizzes.length} quiz(zes): ${courseQuizzes.map(q=>q.title).join(', ')}.`,
    };
  },
};

export const save_quiz = {
  name: 'save_quiz',
  description: 'Save/submit a quiz so it is ready to use. REQUIRED before attaching to a course or publishing.',
  input_schema: {
    type: 'object',
    properties: {
      quiz_id: { type: 'string', description: 'UUID of the quiz to save.' },
    },
    required: ['quiz_id'],
  },
  execute: async ({ quiz_id }) => {
    const res = await lmsClient.put('/api/quiz', { id: quiz_id });
    return { status: 'ok', quiz_id, data: res.data?.data ?? res.data };
  },
};

export const delete_quiz = {
  name: 'delete_quiz',
  description: 'Permanently delete a quiz. Confirm with user first.',
  input_schema: {
    type: 'object',
    properties: {
      quiz_id: { type: 'string', description: 'UUID of the quiz to delete.' },
    },
    required: ['quiz_id'],
  },
  execute: async ({ quiz_id }) => {
    const res = await lmsClient.delete(`/api/quiz/${quiz_id}`);
    return { status: 'ok', quiz_id, data: res.data?.data ?? res.data };
  },
};

export const get_quiz_result = {
  name: 'get_quiz_result',
  description: 'Get aggregated learner scores and results for a quiz.',
  input_schema: {
    type: 'object',
    properties: {
      quiz_id: { type: 'string', description: 'UUID of the quiz.' },
    },
    required: ['quiz_id'],
  },
  execute: async ({ quiz_id }) => {
    const res = await lmsClient.get(`/api/quiz/result/${quiz_id}`);
    return { status: 'ok', result: res.data?.data ?? res.data };
  },
};

export const list_quizzes = {
  name: 'list_quizzes',
  description: 'List instructor quizzes. Returns [{id, title, status}].',
  input_schema: {
    type: 'object',
    properties: {
      page:  { type: 'number', description: 'Page number. Default: 1.' },
      limit: { type: 'number', description: 'Items per page. Default: 10.' },
    },
    required: [],
  },
  execute: async () => {
    // /api/quiz/recent returns 404 — the correct list endpoint mirrors poll/survey.
    const res = await lmsClient.post('/api/quiz/list', { filter: { mode: 'FOLDER', status: 'ALL' }, searchText: '' });
    const data = res.data?.data ?? res.data;
    const quizzes = Array.isArray(data) ? data : (data?.quizzes ?? data?.templates ?? []);
    return { status: 'ok', quizzes };
  },
};

export const get_course_quizzes = {
  name: 'get_course_quizzes',
  description: 'Get all quiz templates attached to a course. Shows which quizzes are being used in a course.',
  input_schema: {
    type: 'object',
    properties: { course_id: { type: 'string', description: 'UUID of the course.' } },
    required: ['course_id'],
  },
  execute: async ({ course_id }) => {
    const res = await lmsClient.get(`/api/quiz/template/course/${course_id}`);
    return { status: 'ok', course_id, quizzes: res.data?.data ?? res.data };
  },
};
