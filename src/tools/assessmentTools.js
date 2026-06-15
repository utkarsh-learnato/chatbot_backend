import lmsClient from '../lmsClient.js';

export const create_assessment = {
  name: 'create_assessment',
  description: 'Create an Assessment draft. Returns assessment_id.',
  input_schema: {
    type: 'object',
    properties: {
      folderId: { type: 'string', description: 'Optional folder UUID.' },
    },
    required: [],
  },
  execute: async ({ folderId } = {}) => {
    // workspaceId: 'default' is required by the assessment API (unlike poll, which rejects it)
    const body = { isTemplate: true, workspaceId: 'default' };
    if (folderId) body.folderId = folderId;
    const res = await lmsClient.post('/api/assessment', body);
    const id = res.data?.data?.id ?? res.data?.id;
    if (!id) throw new Error('Assessment creation returned no id');
    return { status: 'ok', assessment_id: id };
  },
};

export const set_assessment_title = {
  name: 'set_assessment_title',
  description: 'Set or update the title of an existing assessment.',
  input_schema: {
    type: 'object',
    properties: {
      assessment_id: { type: 'string' },
      title:         { type: 'string' },
    },
    required: ['assessment_id', 'title'],
  },
  execute: async ({ assessment_id, title }) => {
    const res = await lmsClient.put('/api/assessment/title', { id: assessment_id, title });
    return { status: 'ok', assessment_id, title, data: res.data?.data ?? res.data };
  },
};

export const set_assessment_description = {
  name: 'set_assessment_description',
  description: 'Set the description for an assessment.',
  input_schema: {
    type: 'object',
    properties: {
      assessment_id: { type: 'string' },
      description:   { type: 'string' },
    },
    required: ['assessment_id', 'description'],
  },
  execute: async ({ assessment_id, description }) => {
    const res = await lmsClient.put('/api/assessment/description', { id: assessment_id, description });
    return { status: 'ok', assessment_id, data: res.data?.data ?? res.data };
  },
};

export const set_assessment_task = {
  name: 'set_assessment_task',
  description: 'Set the task/instructions that learners must complete for this assessment.',
  input_schema: {
    type: 'object',
    properties: {
      assessment_id: { type: 'string' },
      task:          { type: 'string', description: 'Task instructions for learners.' },
    },
    required: ['assessment_id', 'task'],
  },
  execute: async ({ assessment_id, task }) => {
    const res = await lmsClient.put('/api/assessment/task', { id: assessment_id, task });
    return { status: 'ok', assessment_id, data: res.data?.data ?? res.data };
  },
};

export const set_assessment_evaluation_criteria = {
  name: 'set_assessment_evaluation_criteria',
  description:
    'Set evaluation/grading criteria for an assessment. ' +
    'Each criterion has a name, points value, and order.',
  input_schema: {
    type: 'object',
    properties: {
      assessment_id: { type: 'string' },
      criteria: {
        type: 'array',
        description: 'Array of { criteria: string, points: number, order: number }.',
        items: {
          type: 'object',
          properties: {
            criteria: { type: 'string' },
            points:   { type: 'number' },
            order:    { type: 'number' },
          },
        },
      },
    },
    required: ['assessment_id', 'criteria'],
  },
  execute: async ({ assessment_id, criteria }) => {
    const res = await lmsClient.put('/api/assessment/evaluation-criteria', {
      id: assessment_id,
      evaluationCriteria: criteria,
    });
    return { status: 'ok', assessment_id, data: res.data?.data ?? res.data };
  },
};

export const submit_assessment = {
  name: 'submit_assessment',
  description:
    'Save/commit an assessment. REQUIRED after setting title and task, before attaching to a course.',
  input_schema: {
    type: 'object',
    properties: {
      assessment_id: { type: 'string' },
    },
    required: ['assessment_id'],
  },
  execute: async ({ assessment_id }) => {
    const res = await lmsClient.put('/api/assessment', { id: assessment_id });
    return { status: 'ok', assessment_id, data: res.data?.data ?? res.data };
  },
};

export const attach_assessment_to_course = {
  name: 'attach_assessment_to_course',
  description: 'Attach one or more assessments to a course.',
  input_schema: {
    type: 'object',
    properties: {
      course_id:      { type: 'string' },
      assessment_ids: { type: 'array', items: { type: 'string' } },
    },
    required: ['course_id', 'assessment_ids'],
  },
  execute: async ({ course_id, assessment_ids }) => {
    const res = await lmsClient.post('/api/assessment/course', {
      courseId:      course_id,
      assessmentIds: assessment_ids,
    });
    return { status: 'ok', course_id, assessment_ids, data: res.data?.data ?? res.data };
  },
};

export const get_assessment = {
  name: 'get_assessment',
  description: 'Get full details of an assessment including its task and criteria.',
  input_schema: {
    type: 'object',
    properties: {
      assessment_id: { type: 'string' },
    },
    required: ['assessment_id'],
  },
  execute: async ({ assessment_id }) => {
    const res = await lmsClient.get(`/api/assessment/${assessment_id}`);
    return { status: 'ok', assessment: res.data?.data ?? res.data };
  },
};

export const list_assessments = {
  name: 'list_assessments',
  description: 'List all assessment templates for the current instructor.',
  input_schema: { type: 'object', properties: {}, required: [] },
  execute: async () => {
    const res = await lmsClient.get('/api/assessment/assessment-folder/instructor/global');
    return { status: 'ok', assessments: res.data?.data ?? res.data };
  },
};

export const delete_assessment = {
  name: 'delete_assessment',
  description: 'Permanently delete an assessment. Confirm with user before calling.',
  input_schema: {
    type: 'object',
    properties: {
      assessment_id: { type: 'string' },
    },
    required: ['assessment_id'],
  },
  execute: async ({ assessment_id }) => {
    const res = await lmsClient.delete(`/api/assessment/${assessment_id}`);
    return { status: 'ok', assessment_id, data: res.data?.data ?? res.data };
  },
};

export const get_course_assessments = {
  name: 'get_course_assessments',
  description: 'Get all assessment templates attached to a course. Shows which assessments are being used in a course.',
  input_schema: {
    type: 'object',
    properties: { course_id: { type: 'string', description: 'UUID of the course.' } },
    required: ['course_id'],
  },
  execute: async ({ course_id }) => {
    const res = await lmsClient.get(`/api/assessment/template/course/${course_id}`);
    return { status: 'ok', course_id, assessments: res.data?.data ?? res.data };
  },
};
