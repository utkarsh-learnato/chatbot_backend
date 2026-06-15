import lmsClient from '../lmsClient.js';

export const create_lab = {
  name: 'create_lab',
  description:
    'Create a new Lab. Returns lab_id. ' +
    'Next: set_lab_title (if not passed in create), set_lab_description, submit_lab, attach_lab_to_course.',
  input_schema: {
    type: 'object',
    properties: {
      title:    { type: 'string', description: 'Lab title (optional — can also use set_lab_title).' },
      folderId: { type: 'string', description: 'Optional folder UUID.' },
    },
    required: [],
  },
  execute: async ({ title, folderId } = {}) => {
    const body = { isTemplate: true, title: title || 'New Lab' };
    if (folderId) body.folderId = folderId;
    const res = await lmsClient.post('/api/lab', body);
    const id = res.data?.data?.id ?? res.data?.id;
    if (!id) throw new Error('Lab creation returned no id');
    return { status: 'ok', lab_id: id };
  },
};

export const set_lab_title = {
  name: 'set_lab_title',
  description: 'Set or update the title of an existing lab.',
  input_schema: {
    type: 'object',
    properties: {
      lab_id: { type: 'string' },
      title:  { type: 'string' },
    },
    required: ['lab_id', 'title'],
  },
  execute: async ({ lab_id, title }) => {
    const res = await lmsClient.put('/api/lab/title', { id: lab_id, title });
    return { status: 'ok', lab_id, title, data: res.data?.data ?? res.data };
  },
};

export const set_lab_description = {
  name: 'set_lab_description',
  description: 'Set the description for a lab.',
  input_schema: {
    type: 'object',
    properties: {
      lab_id:      { type: 'string' },
      description: { type: 'string' },
    },
    required: ['lab_id', 'description'],
  },
  execute: async ({ lab_id, description }) => {
    const res = await lmsClient.put('/api/lab/description', { id: lab_id, description });
    return { status: 'ok', lab_id, data: res.data?.data ?? res.data };
  },
};

export const submit_lab = {
  name: 'submit_lab',
  description: 'Save/commit a lab. REQUIRED before attaching to a course.',
  input_schema: {
    type: 'object',
    properties: {
      lab_id: { type: 'string' },
    },
    required: ['lab_id'],
  },
  execute: async ({ lab_id }) => {
    const res = await lmsClient.put('/api/lab', { id: lab_id });
    return { status: 'ok', lab_id, data: res.data?.data ?? res.data };
  },
};

export const attach_lab_to_course = {
  name: 'attach_lab_to_course',
  description: 'Attach one or more labs to a course.',
  input_schema: {
    type: 'object',
    properties: {
      course_id: { type: 'string' },
      lab_ids:   { type: 'array', items: { type: 'string' } },
    },
    required: ['course_id', 'lab_ids'],
  },
  execute: async ({ course_id, lab_ids }) => {
    const res = await lmsClient.post('/api/lab/course', {
      courseId: course_id,
      labIds:   lab_ids,
    });
    let courseLabs = [];
    try {
      const v = await lmsClient.get(`/api/lab/template/course/${course_id}`);
      courseLabs = v.data?.data ?? [];
    } catch {}
    return {
      status: 'ok', course_id, lab_ids,
      total_in_course_now: courseLabs.length,
      course_labs: courseLabs.map(l => ({ id: l.id, title: l.title })),
      message: `Lab attached. Course now has ${courseLabs.length} lab(s): ${courseLabs.map(l=>l.title).join(', ')}.`,
    };
  },
};

export const get_lab = {
  name: 'get_lab',
  description: 'Get full details of a lab.',
  input_schema: {
    type: 'object',
    properties: {
      lab_id: { type: 'string' },
    },
    required: ['lab_id'],
  },
  execute: async ({ lab_id }) => {
    const res = await lmsClient.get(`/api/lab/${lab_id}`);
    return { status: 'ok', lab: res.data?.data ?? res.data };
  },
};

export const list_labs = {
  name: 'list_labs',
  description: 'List recent lab templates for the current instructor.',
  input_schema: {
    type: 'object',
    properties: {
      page:  { type: 'number', description: 'Default: 1.' },
      limit: { type: 'number', description: 'Default: 10.' },
    },
    required: [],
  },
  execute: async ({ page = 1, limit = 10 } = {}) => {
    const res = await lmsClient.post('/api/lab/recent', { page, limit });
    return { status: 'ok', labs: res.data?.data ?? res.data };
  },
};

export const set_lab_expertise_level = {
  name: 'set_lab_expertise_level',
  description: 'Set the expertise/difficulty level of a lab.',
  input_schema: {
    type: 'object',
    properties: {
      lab_id: { type: 'string' },
      expertise_level: {
        type: 'string',
        enum: ['BEGINNER', 'INTERMEDIATE', 'ADVANCED'],
        description: 'Expertise level.',
      },
    },
    required: ['lab_id', 'expertise_level'],
  },
  execute: async ({ lab_id, expertise_level }) => {
    const res = await lmsClient.put('/api/lab/expertise-level', { id: lab_id, expertiseLevel: expertise_level });
    return { status: 'ok', lab_id, expertise_level, data: res.data?.data ?? res.data };
  },
};

export const set_lab_settings = {
  name: 'set_lab_settings',
  description: 'Set lab duration and auto-start setting.',
  input_schema: {
    type: 'object',
    properties: {
      lab_id: { type: 'string' },
      duration_minutes: { type: 'number', description: 'Lab duration in minutes (converted to seconds internally).' },
      auto_start: { type: 'boolean', description: 'Enable auto-start. Default: false.' },
    },
    required: ['lab_id', 'duration_minutes'],
  },
  execute: async ({ lab_id, duration_minutes, auto_start = false }) => {
    const duration = duration_minutes * 60;
    const res = await lmsClient.put('/api/lab/settings', { id: lab_id, duration, autoStartEnabled: auto_start });
    return { status: 'ok', lab_id, duration_minutes, data: res.data?.data ?? res.data };
  },
};

export const delete_lab = {
  name: 'delete_lab',
  description: 'Permanently delete a lab. Confirm with user before calling.',
  input_schema: {
    type: 'object',
    properties: {
      lab_id: { type: 'string' },
    },
    required: ['lab_id'],
  },
  execute: async ({ lab_id }) => {
    const res = await lmsClient.delete(`/api/lab/${lab_id}`);
    return { status: 'ok', lab_id, data: res.data?.data ?? res.data };
  },
};

export const get_course_labs = {
  name: 'get_course_labs',
  description: 'Get all lab templates attached to a course. Shows which labs are being used in a course.',
  input_schema: {
    type: 'object',
    properties: { course_id: { type: 'string', description: 'UUID of the course.' } },
    required: ['course_id'],
  },
  execute: async ({ course_id }) => {
    const res = await lmsClient.get(`/api/lab/template/course/${course_id}`);
    return { status: 'ok', course_id, labs: res.data?.data ?? res.data };
  },
};
