import lmsClient from '../lmsClient.js';

// NOTE: Whiteboard file content upload (excalidraw format) is not supported via chat
// because it requires a binary file. The tools here support creating, naming, and
// attaching a whiteboard to a course. Instructors add visual content via the LMS UI.

export const create_whiteboard = {
  name: 'create_whiteboard',
  description:
    'Create a new Whiteboard template. Returns whiteboard_id. ' +
    'Next: set_whiteboard_title, set_whiteboard_description, then attach_whiteboard_to_course. ' +
    'Note: Whiteboard drawing content must be added via the LMS UI (file upload not supported via chat).',
  input_schema: {
    type: 'object',
    properties: {
      folderId: { type: 'string', description: 'Optional folder UUID.' },
    },
    required: [],
  },
  execute: async ({ folderId } = {}) => {
    // workspaceId: 'default' is required by the whiteboard API (unlike poll, which rejects it)
    const body = { isTemplate: true, workspaceId: 'default' };
    if (folderId) body.folderId = folderId;
    const res = await lmsClient.post('/api/whiteboard', body);
    const id = res.data?.data?.id ?? res.data?.id;
    if (!id) throw new Error('Whiteboard creation returned no id');
    return { status: 'ok', whiteboard_id: id };
  },
};

export const set_whiteboard_title = {
  name: 'set_whiteboard_title',
  description: 'Set or update the title of an existing whiteboard.',
  input_schema: {
    type: 'object',
    properties: {
      whiteboard_id: { type: 'string' },
      title:         { type: 'string' },
    },
    required: ['whiteboard_id', 'title'],
  },
  execute: async ({ whiteboard_id, title }) => {
    const res = await lmsClient.put('/api/whiteboard/title', { id: whiteboard_id, title });
    return { status: 'ok', whiteboard_id, title, data: res.data?.data ?? res.data };
  },
};

export const set_whiteboard_description = {
  name: 'set_whiteboard_description',
  description: 'Set the description for a whiteboard.',
  input_schema: {
    type: 'object',
    properties: {
      whiteboard_id: { type: 'string' },
      description:   { type: 'string' },
    },
    required: ['whiteboard_id', 'description'],
  },
  execute: async ({ whiteboard_id, description }) => {
    const res = await lmsClient.put('/api/whiteboard/description', { id: whiteboard_id, description });
    return { status: 'ok', whiteboard_id, data: res.data?.data ?? res.data };
  },
};

export const attach_whiteboard_to_course = {
  name: 'attach_whiteboard_to_course',
  description: 'Attach a whiteboard to a course. Pass the whiteboard_id returned by auto_create_whiteboard or create_whiteboard.',
  input_schema: {
    type: 'object',
    properties: {
      course_id:     { type: 'string', description: 'UUID of the course.' },
      whiteboard_id: { type: 'string', description: 'UUID of the whiteboard to attach.' },
    },
    required: ['course_id', 'whiteboard_id'],
  },
  execute: async ({ course_id, whiteboard_id, whiteboard_ids }) => {
    const ids = whiteboard_ids ?? (whiteboard_id ? [whiteboard_id] : []);
    const res = await lmsClient.post('/api/whiteboard/course', {
      courseId:      course_id,
      whiteboardIds: ids,
    });
    const data = res.data?.data ?? res.data ?? {};
    const attached    = data.attachedWhiteboards    ?? [];
    const notAttached = data.notAttachedWhiteboards ?? [];

    // Verify by fetching current whiteboards in course
    let courseWhiteboards = [];
    try {
      const verifyRes = await lmsClient.get(`/api/whiteboard/template/course/${course_id}`);
      courseWhiteboards = verifyRes.data?.data ?? [];
    } catch {}

    const success = attached.length > 0 || notAttached.length === 0;
    return {
      status: success ? 'ok' : 'error',
      course_id,
      whiteboard_id,
      attached_count:       attached.length,
      not_attached_count:   notAttached.length,
      failed_ids:           notAttached.map(n => `${n.id}: ${n.reason}`),
      total_in_course_now:  courseWhiteboards.length,
      course_whiteboards:   courseWhiteboards.map(w => ({ id: w.id, title: w.title })),
      message: success
        ? `Whiteboard successfully attached to course. Course now has ${courseWhiteboards.length} whiteboard(s): ${courseWhiteboards.map(w=>w.title).join(', ')}.`
        : `Attach failed: ${notAttached.map(n=>n.reason).join(', ')}`,
    };
  },
};

export const get_whiteboard = {
  name: 'get_whiteboard',
  description: 'Get details of a whiteboard.',
  input_schema: {
    type: 'object',
    properties: {
      whiteboard_id: { type: 'string' },
    },
    required: ['whiteboard_id'],
  },
  execute: async ({ whiteboard_id }) => {
    const res = await lmsClient.get(`/api/whiteboard/${whiteboard_id}`);
    return { status: 'ok', whiteboard: res.data?.data ?? res.data };
  },
};

export const list_whiteboards = {
  name: 'list_whiteboards',
  description: 'List recent whiteboard templates for the current instructor.',
  input_schema: {
    type: 'object',
    properties: {
      page:  { type: 'number', description: 'Default: 1.' },
      limit: { type: 'number', description: 'Default: 10.' },
    },
    required: [],
  },
  execute: async ({ page = 1, limit = 10 } = {}) => {
    const res = await lmsClient.post('/api/whiteboard/recent', { page, limit });
    return { status: 'ok', whiteboards: res.data?.data ?? res.data };
  },
};

export const delete_whiteboard = {
  name: 'delete_whiteboard',
  description: 'Permanently delete a whiteboard. Confirm with user before calling.',
  input_schema: {
    type: 'object',
    properties: {
      whiteboard_id: { type: 'string' },
    },
    required: ['whiteboard_id'],
  },
  execute: async ({ whiteboard_id }) => {
    const res = await lmsClient.delete(`/api/whiteboard/${whiteboard_id}`);
    return { status: 'ok', whiteboard_id, data: res.data?.data ?? res.data };
  },
};

export const get_course_whiteboards = {
  name: 'get_course_whiteboards',
  description: 'Get all whiteboard templates attached to a course. Shows which whiteboards are being used in a course.',
  input_schema: {
    type: 'object',
    properties: { course_id: { type: 'string', description: 'UUID of the course.' } },
    required: ['course_id'],
  },
  execute: async ({ course_id }) => {
    const res = await lmsClient.get(`/api/whiteboard/template/course/${course_id}`);
    return { status: 'ok', course_id, whiteboards: res.data?.data ?? res.data };
  },
};
