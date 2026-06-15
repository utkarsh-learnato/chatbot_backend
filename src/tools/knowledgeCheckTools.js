import lmsClient from '../lmsClient.js';
import { resolveQuestion } from './_questionEdit.js';

export const create_knowledge_check = {
  name: 'create_knowledge_check',
  description: 'Create a Knowledge Check draft. Returns kc_id.',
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
    const res = await lmsClient.post('/api/knowledge-check', body);
    const kc_id = res.data?.data?.id ?? res.data?.id;
    if (!kc_id) throw new Error('Knowledge Check creation returned no id');
    return { status: 'ok', kc_id };
  },
};

export const set_knowledge_check_title = {
  name: 'set_knowledge_check_title',
  description: 'Set or update the title of a Knowledge Check.',
  input_schema: {
    type: 'object',
    properties: {
      kc_id: { type: 'string' },
      title: { type: 'string' },
    },
    required: ['kc_id', 'title'],
  },
  execute: async ({ kc_id, title }) => {
    const res = await lmsClient.put('/api/knowledge-check/title', { id: kc_id, title });
    return { status: 'ok', kc_id, title, data: res.data?.data ?? res.data };
  },
};

export const set_knowledge_check_description = {
  name: 'set_knowledge_check_description',
  description: 'Set or update the description of a Knowledge Check.',
  input_schema: {
    type: 'object',
    properties: {
      kc_id:       { type: 'string' },
      description: { type: 'string' },
    },
    required: ['kc_id', 'description'],
  },
  execute: async ({ kc_id, description }) => {
    const res = await lmsClient.put('/api/knowledge-check/description', { id: kc_id, description });
    return { status: 'ok', kc_id, description, data: res.data?.data ?? res.data };
  },
};

export const get_knowledge_check_question_types = {
  name: 'get_knowledge_check_question_types',
  description:
    'Retrieve KC question type IDs. Returns [{ id, name }]. ' +
    'Call before add_question_to_knowledge_check to get kc_question_type_id.',
  input_schema: { type: 'object', properties: {}, required: [] },
  execute: async () => {
    const res = await lmsClient.get('/api/knowledge-check/knowledge-check-question-type');
    // The endpoint returns { questionTypes: [...] } on this tenant — handle that key too.
    return { status: 'ok', question_types: res.data?.data ?? res.data?.questionTypes ?? res.data };
  },
};

export const add_question_to_knowledge_check = {
  name: 'add_question_to_knowledge_check',
  description: 'Add one question to a Knowledge Check. Returns question_id. Call once per question.',
  input_schema: {
    type: 'object',
    properties: {
      kc_id:               { type: 'string', description: 'UUID of the Knowledge Check.' },
      kc_question_type_id: { type: 'string', description: 'UUID from get_knowledge_check_question_types.' },
      title:               { type: 'string', description: 'Question text.' },
      options: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            text:        { type: 'string' },
            isCorrect:   { type: 'boolean' },
            explanation: { type: 'string', description: 'Optional per-option explanation (overrides the top-level explanation for this option).' },
          },
        },
        description: 'Answer choices. Mark correct answer with isCorrect:true.',
      },
      explanation: { type: 'string', description: 'Explanation shown after answering.' },
      points:      { type: 'number', description: 'Point value. Default: 1.' },
      order:       { type: 'number', description: 'Question order. Default: 1.' },
    },
    required: ['kc_id', 'kc_question_type_id', 'title'],
  },
  execute: async ({ kc_id, kc_question_type_id, title, options = [], explanation = null, points = 1, order = 1 }) => {
    // Step 1: create empty question shell
    const createRes = await lmsClient.post('/api/knowledge-check/knowledge-check-question', {
      knowledgeCheckId:             kc_id,
      knowledgeCheckQuestionTypeId: kc_question_type_id,
    });
    const createdQ    = createRes.data?.data ?? createRes.data;
    const question_id = createdQ?.id;
    if (!question_id) throw new Error('Question creation returned no id');

    // Step 2: update question content via PUT (not PATCH), NO option ids (Postman: just {text,order,isCorrect,explanation})
    // NOTE: top-level "order" field is rejected by this API endpoint; "points" is accepted
    const updateBody = {
      id:          question_id,
      question:    title,
      points,
      isMandatory: true,
    };

    if (options.length > 0) {
      updateBody.multiChoiceOptions = options.map((opt, i) => ({
        text:        opt.text,
        order:       i + 1,
        isCorrect:   opt.isCorrect ?? false,
        // Honour a per-option explanation when provided; otherwise fall back to
        // the single top-level explanation (preserves existing caller behaviour).
        explanation: opt.explanation !== undefined ? opt.explanation : (explanation ?? null),
      }));
    }

    const updateRes = await lmsClient.put('/api/knowledge-check/knowledge-check-question', updateBody);
    return { status: 'ok', question_id, data: updateRes.data?.data ?? updateRes.data };
  },
};

export const submit_knowledge_check = {
  name: 'submit_knowledge_check',
  description: 'Commit Knowledge Check draft. REQUIRED after all add_question_to_knowledge_check calls or questions are lost.',
  input_schema: {
    type: 'object',
    properties: {
      kc_id: { type: 'string', description: 'UUID of the Knowledge Check to save.' },
    },
    required: ['kc_id'],
  },
  execute: async ({ kc_id }) => {
    const res = await lmsClient.put('/api/knowledge-check', { id: kc_id });
    return { status: 'ok', kc_id, data: res.data?.data ?? res.data };
  },
};

export const publish_knowledge_check = {
  name: 'publish_knowledge_check',
  description: 'Publish KC so learners can take it. Confirm with user first.',
  input_schema: {
    type: 'object',
    properties: {
      kc_id: { type: 'string' },
    },
    required: ['kc_id'],
  },
  execute: async ({ kc_id }) => {
    const res = await lmsClient.put('/api/knowledge-check/start', { id: kc_id });
    return { status: 'ok', kc_id, data: res.data?.data ?? res.data };
  },
};

export const attach_knowledge_check_to_course = {
  name: 'attach_knowledge_check_to_course',
  description: 'Attach one or more Knowledge Checks to a course.',
  input_schema: {
    type: 'object',
    properties: {
      course_id: { type: 'string' },
      kc_ids:    { type: 'array', items: { type: 'string' } },
    },
    required: ['course_id', 'kc_ids'],
  },
  execute: async ({ course_id, kc_ids }) => {
    const res = await lmsClient.post('/api/knowledge-check/course', {
      courseId:          course_id,
      knowledgeCheckIds: kc_ids,
    });
    return { status: 'ok', course_id, kc_ids, data: res.data?.data ?? res.data };
  },
};

export const list_knowledge_checks = {
  name: 'list_knowledge_checks',
  description: 'List recent Knowledge Check templates for the current instructor.',
  input_schema: {
    type: 'object',
    properties: {
      page:  { type: 'number', description: 'Page number. Default: 1.' },
      limit: { type: 'number', description: 'Items per page. Default: 10.' },
    },
    required: [],
  },
  execute: async ({ page = 1, limit = 10 } = {}) => {
    const res = await lmsClient.post('/api/knowledge-check/recent', { page, limit });
    return { status: 'ok', knowledge_checks: res.data?.data ?? res.data };
  },
};

export const get_knowledge_check = {
  name: 'get_knowledge_check',
  description: 'Get full details of a Knowledge Check including questions and status.',
  input_schema: {
    type: 'object',
    properties: {
      kc_id: { type: 'string' },
    },
    required: ['kc_id'],
  },
  execute: async ({ kc_id }) => {
    const res = await lmsClient.get(`/api/knowledge-check/${kc_id}`);
    return { status: 'ok', knowledge_check: res.data?.data ?? res.data };
  },
};

export const update_knowledge_check_question = {
  name: 'update_knowledge_check_question',
  description:
    'Edit an EXISTING question in a Knowledge Check — change its statement, options, or which answer is correct — then re-save. ' +
    'Use this (NOT add_question_to_knowledge_check) when the user refers to a question that already exists, e.g. "question 1 should say…", ' +
    '"make question 2 false". Identify the question by its 1-based position (question_number) or its question_id.',
  input_schema: {
    type: 'object',
    properties: {
      kc_id:           { type: 'string', description: 'UUID of the Knowledge Check that contains the question.' },
      question_number: { type: 'number', description: '1-based position of the question to edit (1 = first). Use this OR question_id.' },
      question_id:     { type: 'string', description: 'UUID of the specific question to edit (alternative to question_number).' },
      title:           { type: 'string', description: 'New question/statement text (omit to keep current).' },
      options:         { type: 'array',
                         items: { type: 'object', properties: { text: { type: 'string' }, isCorrect: { type: 'boolean' } } },
                         description: 'New answer choices (e.g. True/False) — REPLACES existing. Mark the correct one isCorrect:true (omit to keep current).' },
      explanation:     { type: 'string', description: 'Explanation shown after answering (optional).' },
    },
    required: ['kc_id'],
  },
  execute: async ({ kc_id, question_number, question_id, title, options, explanation = null }) => {
    const { target, count, error } = await resolveQuestion('/api/knowledge-check', kc_id, { question_id, question_number });
    if (error === 'no_questions') return { status: 'error', error: 'This Knowledge Check has no questions to edit.', recoverable: true };
    if (!target?.id) {
      return { status: 'error', recoverable: true,
        error: `Couldn't find that question — the Knowledge Check has ${count} question(s); use question_number 1–${count}.` };
    }
    if (title === undefined && !(Array.isArray(options) && options.length)) {
      return { status: 'error', error: 'Provide a new title and/or options to update.', recoverable: true };
    }

    const updateBody = { id: target.id, points: target.points ?? 1, isMandatory: true };
    if (title !== undefined) updateBody.question = title;
    if (Array.isArray(options) && options.length) {
      updateBody.multiChoiceOptions = options.map((o, i) => ({
        text: o.text, order: i + 1, isCorrect: o.isCorrect ?? false, explanation: explanation ?? null,
      }));
    }
    await lmsClient.put('/api/knowledge-check/knowledge-check-question', updateBody);
    await lmsClient.put('/api/knowledge-check', { id: kc_id });   // re-save so the edit is committed/visible

    return {
      status: 'ok',
      kc_id,
      question_id: target.id,
      position: question_id ? undefined : (question_number ?? 1),
      message: `Updated question ${question_number ?? ''}`.trim() + ' and re-saved the Knowledge Check.',
    };
  },
};

export const get_course_knowledge_checks = {
  name: 'get_course_knowledge_checks',
  description: 'List Knowledge Checks attached to a specific course.',
  input_schema: {
    type: 'object',
    properties: {
      course_id: { type: 'string' },
    },
    required: ['course_id'],
  },
  execute: async ({ course_id }) => {
    const [byCourse, byBatch] = await Promise.allSettled([
      lmsClient.get(`/api/knowledge-check/course/${course_id}`),
      lmsClient.get(`/api/knowledge-check/batch/${course_id}`),
    ]);

    const fromCourse = byCourse.status === 'fulfilled'
      ? (byCourse.value.data?.data ?? byCourse.value.data) : null;
    const fromBatch = byBatch.status === 'fulfilled'
      ? (byBatch.value.data?.data ?? byBatch.value.data) : null;

    const list = Array.isArray(fromCourse) ? fromCourse
               : Array.isArray(fromBatch)  ? fromBatch
               : (fromCourse ?? fromBatch);

    return { status: 'ok', course_id, knowledge_checks: list };
  },
};

export const get_course_knowledge_checks_template = {
  name: 'get_course_knowledge_checks_template',
  description: 'List Knowledge Check templates attached to a course (via the /template/course endpoint). Used to confirm an attachment.',
  input_schema: {
    type: 'object',
    properties: {
      course_id: { type: 'string' },
    },
    required: ['course_id'],
  },
  execute: async ({ course_id }) => {
    const res = await lmsClient.get(`/api/knowledge-check/template/course/${course_id}`);
    return { status: 'ok', course_id, knowledge_checks: res.data?.data ?? [] };
  },
};

export const delete_knowledge_check = {
  name: 'delete_knowledge_check',
  description: 'Permanently delete a Knowledge Check. Confirm with user before calling.',
  input_schema: {
    type: 'object',
    properties: {
      kc_id: { type: 'string' },
    },
    required: ['kc_id'],
  },
  execute: async ({ kc_id }) => {
    const res = await lmsClient.delete(`/api/knowledge-check/${kc_id}`);
    return { status: 'ok', kc_id, data: res.data?.data ?? res.data };
  },
};
