import lmsClient from '../lmsClient.js';
import { resolveQuestion } from './_questionEdit.js';

// Survey question type names — IDs are platform-specific, fetched dynamically via get_survey_question_types
const SURVEY_TYPES_WITHOUT_OPTIONS = new Set(['YES_NO', 'SHORT_TEXT', 'NPS', 'SCORE']);

export const create_survey = {
  name: 'create_survey',
  description:
    'Create an empty Survey container. Returns survey_id. ' +
    'Next: set_survey_title, then add_survey_question (once per question), then submit_survey. ' +
    'IMPORTANT: always call submit_survey after adding all questions.',
  input_schema: {
    type: 'object',
    properties: {
      folderId: { type: 'string', description: 'Optional folder UUID.' },
    },
    required: [],
  },
  execute: async ({ folderId } = {}) => {
    const body = { isTemplate: true };
    if (folderId) body.folderId = folderId;
    const res = await lmsClient.post('/api/survey', body);
    const id = res.data?.data?.id ?? res.data?.id;
    if (!id) throw new Error('Survey creation returned no id');
    return { status: 'ok', survey_id: id };
  },
};

export const set_survey_title = {
  name: 'set_survey_title',
  description: 'Set or update the title of an existing survey.',
  input_schema: {
    type: 'object',
    properties: {
      survey_id: { type: 'string' },
      title:     { type: 'string' },
    },
    required: ['survey_id', 'title'],
  },
  execute: async ({ survey_id, title }) => {
    const res = await lmsClient.put('/api/survey/title', { id: survey_id, title });
    return { status: 'ok', survey_id, title, data: res.data?.data ?? res.data };
  },
};

export const set_survey_description = {
  name: 'set_survey_description',
  description: 'Set or update a survey description.',
  input_schema: {
    type: 'object',
    properties: {
      survey_id:   { type: 'string', description: 'UUID of the survey.' },
      description: { type: 'string', description: 'Description text for the survey.' },
    },
    required: ['survey_id', 'description'],
  },
  execute: async ({ survey_id, description }) => {
    const res = await lmsClient.put('/api/survey/description', { id: survey_id, description });
    return { status: 'ok', survey_id, data: res.data?.data ?? res.data };
  },
};

export const get_survey_question_types = {
  name: 'get_survey_question_types',
  description:
    'Retrieve all survey question type IDs and names. Returns [{ id, name }]. ' +
    'Call before add_survey_question to get survey_question_type_id.',
  input_schema: { type: 'object', properties: {}, required: [] },
  execute: async () => {
    const res = await lmsClient.get('/api/survey/survey-question-type');
    return { status: 'ok', question_types: res.data?.questionTypes ?? res.data?.data ?? res.data };
  },
};

export const add_survey_question = {
  name: 'add_survey_question',
  description:
    'Add a single question to an existing survey. Returns question_id. ' +
    'Call ONCE PER QUESTION. After ALL questions added, call submit_survey. ' +
    'survey_question_type_id must come from get_survey_question_types.',
  input_schema: {
    type: 'object',
    properties: {
      survey_id:              { type: 'string' },
      survey_question_type_id: { type: 'string', description: 'UUID from get_survey_question_types.' },
      title:                  { type: 'string', description: 'Question text.' },
      options: {
        type: 'array',
        items: { type: 'object', properties: { text: { type: 'string' } } },
        description: 'Answer options. Omit for YES_NO, SHORT_TEXT, NPS, SCORE types.',
      },
      order:       { type: 'number', description: 'Question order. Default: 1.' },
      isMandatory: { type: 'boolean', description: 'Default: true.' },
    },
    required: ['survey_id', 'survey_question_type_id', 'title'],
  },
  execute: async (args) => {
    const { survey_id, survey_question_type_id, options = [], order = 1, isMandatory = true } = args;
    // Resolve the question text from any field name the model may use (schema says
    // `title`, LMS field is `question`) so we never PUT-skip and silently succeed.
    const title = args.title ?? args.question ?? args.text ?? args.questionText ?? '';

    // Step 1: create question shell
    const createRes = await lmsClient.post('/api/survey/survey-question', {
      surveyId:              survey_id,
      surveyQuestionTypeId:  survey_question_type_id,
    });
    const createdQ    = createRes.data?.data ?? createRes.data;
    const question_id = createdQ?.id;
    if (!question_id) throw new Error('Survey question creation returned no id');

    if (!title && options.length === 0) {
      return { status: 'ok', question_id, data: createdQ, note: 'Created an empty question (no title or options were provided).' };
    }

    // Step 2: update question content — PUT /api/survey/survey-question
    // NOTE: "order" and "surveyId" at top-level are rejected by this endpoint
    const updateBody = {
      id:          question_id,
      question:    title,
      isMandatory,
    };

    if (options.length > 0) {
      updateBody.multiChoiceOptions = options.map((opt, i) => ({
        text:  opt.text,
        order: i + 1,
      }));
    }

    const updateRes = await lmsClient.put('/api/survey/survey-question', updateBody);
    return { status: 'ok', question_id, data: updateRes.data?.data ?? updateRes.data };
  },
};

export const submit_survey = {
  name: 'submit_survey',
  description:
    'Save/commit a survey so questions are persisted. REQUIRED after adding all questions.',
  input_schema: {
    type: 'object',
    properties: {
      survey_id: { type: 'string' },
    },
    required: ['survey_id'],
  },
  execute: async ({ survey_id }) => {
    const res = await lmsClient.put('/api/survey', { id: survey_id });
    return { status: 'ok', survey_id, data: res.data?.data ?? res.data };
  },
};

export const attach_survey_to_course = {
  name: 'attach_survey_to_course',
  description: 'Attach one or more surveys to a course.',
  input_schema: {
    type: 'object',
    properties: {
      course_id:  { type: 'string' },
      survey_ids: { type: 'array', items: { type: 'string' } },
    },
    required: ['course_id', 'survey_ids'],
  },
  execute: async ({ course_id, survey_ids }) => {
    const res = await lmsClient.post('/api/survey/course', {
      courseId:  course_id,
      surveyIds: survey_ids,
    });
    return { status: 'ok', course_id, survey_ids, data: res.data?.data ?? res.data };
  },
};

export const get_survey = {
  name: 'get_survey',
  description: 'Get full details of a survey including its questions and status.',
  input_schema: {
    type: 'object',
    properties: {
      survey_id: { type: 'string' },
    },
    required: ['survey_id'],
  },
  execute: async ({ survey_id }) => {
    const res = await lmsClient.get(`/api/survey/${survey_id}`);
    return { status: 'ok', survey: res.data?.data ?? res.data };
  },
};

export const update_survey_question = {
  name: 'update_survey_question',
  description:
    'Edit an EXISTING question in a survey — change its text and/or options — then re-save. ' +
    'Use this (NOT add_survey_question) when the user refers to a question that already exists, e.g. "question 1 should ask…", ' +
    '"change the second question". Identify the question by its 1-based position (question_number) or its question_id.',
  input_schema: {
    type: 'object',
    properties: {
      survey_id:       { type: 'string', description: 'UUID of the survey that contains the question.' },
      question_number: { type: 'number', description: '1-based position of the question to edit (1 = first). Use this OR question_id.' },
      question_id:     { type: 'string', description: 'UUID of the specific question to edit (alternative to question_number).' },
      title:           { type: 'string', description: 'New question text (omit to keep current).' },
      options:         { type: 'array', items: { type: 'object', properties: { text: { type: 'string' } } },
                         description: 'New answer options — REPLACES existing (omit to keep current).' },
    },
    required: ['survey_id'],
  },
  execute: async ({ survey_id, question_number, question_id, title, options }) => {
    const { target, count, error } = await resolveQuestion('/api/survey', survey_id, { question_id, question_number });
    if (error === 'no_questions') return { status: 'error', error: 'This survey has no questions to edit.', recoverable: true };
    if (!target?.id) {
      return { status: 'error', recoverable: true,
        error: `Couldn't find that question — the survey has ${count} question(s); use question_number 1–${count}.` };
    }
    if (title === undefined && !(Array.isArray(options) && options.length)) {
      return { status: 'error', error: 'Provide a new title and/or options to update.', recoverable: true };
    }

    const updateBody = { id: target.id, isMandatory: true };
    if (title !== undefined) updateBody.question = title;
    if (Array.isArray(options) && options.length) {
      updateBody.multiChoiceOptions = options.map((opt, i) => ({ text: opt.text, order: i + 1 }));
    }
    await lmsClient.put('/api/survey/survey-question', updateBody);
    await lmsClient.put('/api/survey', { id: survey_id });   // re-save so the edit is committed/visible

    return {
      status: 'ok',
      survey_id,
      question_id: target.id,
      position: question_id ? undefined : (question_number ?? 1),
      message: `Updated question ${question_number ?? ''}`.trim() + ' and re-saved the survey.',
    };
  },
};

export const list_surveys = {
  name: 'list_surveys',
  description: 'List instructor survey templates.',
  input_schema: {
    type: 'object',
    properties: {
      mode:       { type: 'string', enum: ['FOLDER', 'RECENT'], description: 'Default: FOLDER.' },
      searchText: { type: 'string', description: 'Optional search text.' },
    },
    required: [],
  },
  execute: async ({ mode = 'FOLDER', searchText = '' } = {}) => {
    const res = await lmsClient.post('/api/survey/list', {
      filter: { mode, status: 'ALL' },
      searchText,
    });
    return { status: 'ok', surveys: res.data?.data ?? res.data };
  },
};

export const delete_survey = {
  name: 'delete_survey',
  description: 'Permanently delete a survey. Confirm with user before calling.',
  input_schema: {
    type: 'object',
    properties: {
      survey_id: { type: 'string' },
    },
    required: ['survey_id'],
  },
  execute: async ({ survey_id }) => {
    const res = await lmsClient.delete(`/api/survey/${survey_id}`);
    return { status: 'ok', survey_id, data: res.data?.data ?? res.data };
  },
};

export const get_course_surveys = {
  name: 'get_course_surveys',
  description: 'Get all survey templates attached to a course. Shows which surveys are being used in a course.',
  input_schema: {
    type: 'object',
    properties: { course_id: { type: 'string', description: 'UUID of the course.' } },
    required: ['course_id'],
  },
  execute: async ({ course_id }) => {
    const res = await lmsClient.get(`/api/survey/template/course/${course_id}`);
    return { status: 'ok', course_id, surveys: res.data?.data ?? res.data };
  },
};
