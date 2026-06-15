import lmsClient from '../lmsClient.js';
import { resolveQuestion } from './_questionEdit.js';
import { POLL_RULES, POLL_MESSAGES } from '../skills/pollRules.js';

export const create_poll = {
  name: 'create_poll',
  description: 'Create a poll draft. Returns poll_id.',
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
    const res = await lmsClient.post('/api/poll', body);
    const id = res.data?.data?.id ?? res.data?.id;
    if (!id) throw new Error('Poll creation returned no id');
    return { status: 'ok', poll_id: id };
  },
};

export const set_poll_title = {
  name: 'set_poll_title',
  description: 'Set or update a poll title.',
  input_schema: {
    type: 'object',
    properties: {
      poll_id: { type: 'string', description: 'UUID of the poll.' },
      title:   { type: 'string', description: 'New title for the poll.' },
    },
    required: ['poll_id', 'title'],
  },
  execute: async ({ poll_id, title }) => {
    const res = await lmsClient.put('/api/poll/title', { id: poll_id, title });
    return { status: 'ok', poll_id, title, data: res.data?.data ?? res.data };
  },
};

export const set_poll_description = {
  name: 'set_poll_description',
  description: 'Set or update a poll description.',
  input_schema: {
    type: 'object',
    properties: {
      poll_id:     { type: 'string', description: 'UUID of the poll.' },
      description: { type: 'string', description: 'Description text for the poll.' },
    },
    required: ['poll_id', 'description'],
  },
  execute: async ({ poll_id, description }) => {
    const res = await lmsClient.put('/api/poll/description', { id: poll_id, description });
    return { status: 'ok', poll_id, data: res.data?.data ?? res.data };
  },
};

export const get_poll_question_types = {
  name: 'get_poll_question_types',
  description: 'Get poll question type IDs. Usually not needed — add_poll_question resolves types automatically.',
  input_schema: { type: 'object', properties: {}, required: [] },
  execute: async () => {
    const res = await lmsClient.get('/api/poll/poll-question-type');
    const data = res.data?.questionTypes ?? res.data?.data ?? res.data;
    return { status: 'ok', question_types: data };
  },
};

// Cache of tenant-specific question type IDs, populated on first use
let _pollTypeCache = null;

async function getPollTypeId(shortName) {
  if (!_pollTypeCache) {
    try {
      const res = await lmsClient.get('/api/poll/poll-question-type');
      const types = res.data?.questionTypes ?? res.data?.data ?? [];
      _pollTypeCache = {};
      for (const t of types) {
        _pollTypeCache[t.shortName] = t.id;
      }
    } catch {
      _pollTypeCache = {};
    }
  }
  const upper = shortName.toUpperCase();
  // Direct match
  if (_pollTypeCache[upper]) return { id: _pollTypeCache[upper], resolved: upper };
  // Fallback: YES_NO and SHORT_TEXT → SINGLE_SELECT
  if (upper === 'YES_NO' || upper === 'SHORT_TEXT') {
    const fallback = _pollTypeCache['SINGLE_SELECT'];
    if (fallback) return { id: fallback, resolved: 'SINGLE_SELECT', fallback: true };
  }
  // Last resort: first available type
  const first = Object.values(_pollTypeCache)[0];
  return first ? { id: first, resolved: Object.keys(_pollTypeCache)[0], fallback: true } : null;
}

// YES_NO and SHORT_TEXT don't need multiChoiceOptions when the type is native
const TYPES_WITHOUT_OPTIONS = new Set(['YES_NO', 'SHORT_TEXT']);

export const add_poll_question = {
  name: 'add_poll_question',
  description: 'Add one question to a poll. Call once per question. Types: SINGLE_SELECT/MULTI_SELECT/YES_NO/SHORT_TEXT. YES_NO/SHORT_TEXT need no options.',
  input_schema: {
    type: 'object',
    properties: {
      poll_id: { type: 'string', description: 'UUID of the poll.' },
      question_type_name: {
        type: 'string',
        enum: ['SINGLE_SELECT', 'MULTI_SELECT', 'YES_NO', 'SHORT_TEXT'],
      },
      questionData: {
        type: 'object',
        description: '{ title: string, options: [{ text: string }] }. Omit options for YES_NO/SHORT_TEXT.',
        properties: {
          title:   { type: 'string' },
          options: { type: 'array', items: { type: 'object', properties: { text: { type: 'string' } } } },
        },
      },
      order: { type: 'number', description: 'Question order number. Default: 1.' },
    },
    required: ['poll_id', 'question_type_name', 'questionData'],
  },
  execute: async ({ poll_id, question_type_name = 'SINGLE_SELECT', questionData = {}, order = 1, skipCapCheck = false }) => {
    // Enforce the poll question cap on ad-hoc additions. The create skill passes
    // skipCapCheck=true (it already validated the count and adds from an empty poll),
    // so the bulk create loop doesn't pay a GET per question.
    if (!skipCapCheck) {
      try {
        const cur = await lmsClient.get(`/api/poll/${poll_id}`);
        const count = (cur.data?.data?.questions ?? cur.data?.questions ?? []).length;
        if (count >= POLL_RULES.MAX_QUESTIONS) {
          return { status: 'error', recoverable: true, error: POLL_MESSAGES.atCap(POLL_RULES.MAX_QUESTIONS) };
        }
      } catch { /* if the count can't be read, fall through and let the add proceed */ }
    }

    const typeName = question_type_name.toUpperCase();
    const typeInfo = await getPollTypeId(typeName);
    if (!typeInfo) throw new Error('No poll question types available on this tenant');

    const { id: typeId, resolved, fallback } = typeInfo;
    const usedType = resolved;

    // Step 1: create empty question shell
    const createRes = await lmsClient.post('/api/poll/poll-question', {
      pollId:             poll_id,
      pollQuestionTypeId: typeId,
    });
    const createdQ    = createRes.data?.data ?? createRes.data;
    const question_id = createdQ?.id;
    if (!question_id) throw new Error('Poll question creation returned no id');

    // Accept the question text under ANY field the model might use. Our schema
    // says `title`, but the LMS field is `question`, so the model often passes
    // that (or `text`). Previously we only read `title`: a call without it
    // early-returned status:ok having created an EMPTY shell — no text, options
    // dropped — and the agent reported false success ("didn't update the question").
    const { options = [] } = questionData;
    const title =
      questionData.title ?? questionData.question ?? questionData.text ?? questionData.questionText ?? '';

    // Nothing to set at all → leave the empty shell, but say so honestly.
    if (!title && options.length === 0) {
      return { status: 'ok', question_id, data: createdQ, note: 'Created an empty question (no title or options were provided).' };
    }

    // Step 2: update question content
    // NOTE: top-level "order" field is rejected by this endpoint
    const updateBody = {
      id:          question_id,
      question:    title,
      isMandatory: true,
    };

    // If original type was YES_NO but fell back to SINGLE_SELECT, add Yes/No options
    let effectiveOptions = options;
    if (fallback && typeName === 'YES_NO' && effectiveOptions.length === 0) {
      effectiveOptions = [{ text: 'Yes' }, { text: 'No' }];
    }

    if (!TYPES_WITHOUT_OPTIONS.has(usedType) && effectiveOptions.length > 0) {
      updateBody.multiChoiceOptions = effectiveOptions.map((opt, i) => ({
        text:  opt.text,
        order: i + 1,
      }));
    }

    const updateRes = await lmsClient.put('/api/poll/poll-question', updateBody);
    return {
      status:    'ok',
      question_id,
      data:      updateRes.data?.data ?? updateRes.data,
      typeUsed:  usedType,
      typeFallback: fallback ? typeName + '→' + usedType : undefined,
    };
  },
};

export const update_poll_question = {
  name: 'update_poll_question',
  description:
    'Edit an EXISTING question in a poll — change its text and/or its options — then re-save so the change shows. ' +
    'Use this (NOT add_poll_question) whenever the user refers to a question that already exists, e.g. "question 1 should ask…", ' +
    '"change the second question". Identify the question by its 1-based position (question_number) or its question_id.',
  input_schema: {
    type: 'object',
    properties: {
      poll_id:         { type: 'string', description: 'UUID of the poll that contains the question.' },
      question_number: { type: 'number', description: '1-based position of the question to edit (1 = first). Use this OR question_id.' },
      question_id:     { type: 'string', description: 'UUID of the specific question to edit (alternative to question_number).' },
      title:           { type: 'string', description: 'New question text (omit to keep current).' },
      options:         { type: 'array', items: { type: 'object', properties: { text: { type: 'string' } } },
                         description: 'New answer options — REPLACES the existing options (omit to keep current).' },
    },
    required: ['poll_id'],
  },
  execute: async ({ poll_id, question_number, question_id, title, options }) => {
    // 1. Locate the existing question (by id, else 1-based position).
    const { target, count, error } = await resolveQuestion('/api/poll', poll_id, { question_id, question_number });
    if (error === 'no_questions') return { status: 'error', error: POLL_MESSAGES.editNoQuestions, recoverable: true };
    if (!target?.id) {
      return { status: 'error', recoverable: true, error: POLL_MESSAGES.editOutOfRange(count) };
    }
    if (title === undefined && !(Array.isArray(options) && options.length)) {
      return { status: 'error', error: POLL_MESSAGES.editNoChange, recoverable: true };
    }

    // 2. PUT the updated content (only fields this endpoint allows — no top-level "order").
    const updateBody = { id: target.id, isMandatory: true };
    if (title !== undefined) updateBody.question = title;
    if (Array.isArray(options) && options.length) {
      updateBody.multiChoiceOptions = options.map((opt, i) => ({ text: opt.text, order: i + 1 }));
    }
    await lmsClient.put('/api/poll/poll-question', updateBody);

    // 3. Re-save the poll so the edit is committed/visible (two-step commit pattern).
    await lmsClient.put('/api/poll', { id: poll_id });

    return {
      status: 'ok',
      poll_id,
      question_id: target.id,
      position: question_id ? undefined : (question_number ?? 1),
      message: POLL_MESSAGES.editSuccess(question_number),
    };
  },
};

export const submit_poll = {
  name: 'submit_poll',
  description: 'Commit poll draft. REQUIRED after all add_poll_question calls or questions are lost.',
  input_schema: {
    type: 'object',
    properties: {
      poll_id: { type: 'string', description: 'UUID of the poll to save.' },
    },
    required: ['poll_id'],
  },
  execute: async ({ poll_id }) => {
    const res = await lmsClient.put('/api/poll', { id: poll_id });
    return { status: 'ok', poll_id, data: res.data?.data ?? res.data };
  },
};

export const set_poll_settings = {
  name: 'set_poll_settings',
  description:
    'Set poll settings: duration (in SECONDS), shuffle, and notifications. ' +
    'Use to apply the "Duration of Poll?" answer. Call after submit_poll.',
  input_schema: {
    type: 'object',
    properties: {
      poll_id:       { type: 'string', description: 'UUID of the poll.' },
      duration:      { type: 'number', description: 'Poll duration in SECONDS (e.g. 120 = 2 min).' },
      shuffle:       { type: 'boolean', description: 'Shuffle question order. Default false.' },
      notifications: {
        type: 'object',
        description: 'Optional notification flags.',
        properties: {
          reminder:          { type: 'boolean' },
          compilationAlert:  { type: 'boolean' },
          missedNotification:{ type: 'boolean' },
        },
      },
    },
    required: ['poll_id'],
  },
  execute: async ({ poll_id, duration, shuffle, notifications }) => {
    const body = { id: poll_id };
    if (duration != null) body.duration = duration;        // seconds
    if (shuffle != null) body.settings = { shuffle };
    if (notifications) body.notifications = notifications;
    const res = await lmsClient.put('/api/poll/settings', body);
    return { status: 'ok', poll_id, duration_seconds: duration ?? null, data: res.data?.data ?? res.data };
  },
};

export const publish_poll = {
  name: 'publish_poll',
  description: 'Publish poll so learners can respond. Confirm with user first.',
  input_schema: {
    type: 'object',
    properties: {
      poll_id: { type: 'string' },
    },
    required: ['poll_id'],
  },
  execute: async ({ poll_id }) => {
    const res = await lmsClient.put('/api/poll/start', { id: poll_id });
    return { status: 'ok', poll_id, data: res.data?.data ?? res.data };
  },
};

export const attach_poll_to_course = {
  name: 'attach_poll_to_course',
  description: 'Attach polls to a course.',
  input_schema: {
    type: 'object',
    properties: {
      course_id: { type: 'string' },
      poll_ids:  { type: 'array', items: { type: 'string' }, description: 'Array of poll UUIDs.' },
    },
    required: ['course_id', 'poll_ids'],
  },
  execute: async ({ course_id, poll_ids }) => {
    const res = await lmsClient.post('/api/poll/course', { courseId: course_id, pollIds: poll_ids });
    return { status: 'ok', course_id, poll_ids, data: res.data?.data ?? res.data };
  },
};

export const get_poll = {
  name: 'get_poll',
  description: 'Get full details of a poll including questions and status.',
  input_schema: {
    type: 'object',
    properties: {
      poll_id: { type: 'string' },
    },
    required: ['poll_id'],
  },
  execute: async ({ poll_id }) => {
    const res = await lmsClient.get(`/api/poll/${poll_id}`);
    return { status: 'ok', poll: res.data?.data ?? res.data };
  },
};

export const get_poll_result = {
  name: 'get_poll_result',
  description: 'Get aggregated response data for a completed or active poll.',
  input_schema: {
    type: 'object',
    properties: {
      poll_id: { type: 'string' },
    },
    required: ['poll_id'],
  },
  execute: async ({ poll_id }) => {
    const res = await lmsClient.get(`/api/poll/result/${poll_id}`);
    return { status: 'ok', result: res.data?.data ?? res.data };
  },
};

export const delete_poll = {
  name: 'delete_poll',
  description: 'Permanently delete a poll. Confirm with user before calling.',
  input_schema: {
    type: 'object',
    properties: {
      poll_id: { type: 'string' },
    },
    required: ['poll_id'],
  },
  execute: async ({ poll_id }) => {
    const res = await lmsClient.delete(`/api/poll/${poll_id}`);
    return { status: 'ok', poll_id, data: res.data?.data ?? res.data };
  },
};

export const list_polls = {
  name: 'list_polls',
  description: 'List instructor poll templates. Returns array of { id, title, status }.',
  input_schema: {
    type: 'object',
    properties: {
      mode:       { type: 'string', enum: ['FOLDER', 'RECENT'], description: 'List mode. Default: FOLDER.' },
      status:     { type: 'string', enum: ['ALL', 'SAVED'],     description: 'Filter by status. Default: ALL.' },
      searchText: { type: 'string', description: 'Optional search text.' },
    },
    required: [],
  },
  execute: async ({ mode = 'FOLDER', status = 'ALL', searchText = '' } = {}) => {
    const res = await lmsClient.post('/api/poll/list', {
      filter: { mode, status },
      searchText,
    });
    return { status: 'ok', polls: res.data?.data ?? res.data };
  },
};

export const get_course_polls = {
  name: 'get_course_polls',
  description: 'Get all poll templates attached to a course. Shows which polls are being used in a course.',
  input_schema: {
    type: 'object',
    properties: { course_id: { type: 'string', description: 'UUID of the course.' } },
    required: ['course_id'],
  },
  execute: async ({ course_id }) => {
    const res = await lmsClient.get(`/api/poll/template/course/${course_id}`);
    return { status: 'ok', course_id, polls: res.data?.data ?? res.data };
  },
};
