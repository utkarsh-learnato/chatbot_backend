import lmsClient from '../lmsClient.js';

// Maps our type names to LMS API endpoint suffixes
const COURSE_TYPE_ENDPOINT = {
  LIVE:        'live',
  GROUP:       'live',
  ONE_ON_ONE:  'one_on_one',
  SELF_PACED:  'self_paced',
};

export const list_courses = {
  name: 'list_courses',
  description:
    'List available courses on the platform. Returns an array of course objects with id, name, and status. ' +
    'Use search_course when you need to find a course by keyword.',
  input_schema: {
    type: 'object',
    properties: {
      page:  { type: 'number', description: 'Page number, starting at 1. Default: 1.' },
      limit: { type: 'number', description: 'Items per page. Default: 10.' },
    },
    required: [],
  },
  execute: async ({} = {}) => {
    const [selfPaced, group, oneOnOne] = await Promise.allSettled([
      lmsClient.post('/api/course/creator/list/self_paced', {
        filter: { sortBy: 'LAST_MODIFIED' },
        pagination: { page: 1, limit: 20 },
      }),
      lmsClient.post('/api/course/creator/list/group', {
        filter: { sortBy: 'LAST_MODIFIED' },
        pagination: { page: 1, limit: 20 },
      }),
      lmsClient.post('/api/course/creator/list/one_on_one', {
        filter: { sortBy: 'LAST_MODIFIED' },
        pagination: { page: 1, limit: 20 },
      }),
    ]);
    const extract = (r) => {
      if (r.status !== 'fulfilled') return [];
      const d = r.value.data?.data ?? r.value.data;
      return Array.isArray(d) ? d : (d?.courses ?? d?.data ?? []);
    };
    return { status: 'ok', courses: [...extract(selfPaced), ...extract(group), ...extract(oneOnOne)] };
  },
};

export const search_course = {
  name: 'search_course',
  description:
    'Search for a course by name or keyword. Returns matching courses with id, name, and status. ' +
    'Call this before any operation that requires a course_id and you only have a name.',
  input_schema: {
    type: 'object',
    properties: {
      searchText: { type: 'string', description: 'Keyword or course name to search for.' },
      page:  { type: 'number', description: 'Page number. Default: 1.' },
      limit: { type: 'number', description: 'Results per page. Default: 10.' },
    },
    required: ['searchText'],
  },
  execute: async ({ searchText }) => {
    const [selfPaced, group, oneOnOne] = await Promise.allSettled([
      lmsClient.post('/api/course/creator/list/self_paced', {
        filter: { searchText, sortBy: 'LAST_MODIFIED' },
        pagination: { page: 1, limit: 10 },
      }),
      lmsClient.post('/api/course/creator/list/group', {
        filter: { searchText, sortBy: 'LAST_MODIFIED' },
        pagination: { page: 1, limit: 10 },
      }),
      lmsClient.post('/api/course/creator/list/one_on_one', {
        filter: { searchText, sortBy: 'LAST_MODIFIED' },
        pagination: { page: 1, limit: 10 },
      }),
    ]);
    const extract = (r) => {
      if (r.status !== 'fulfilled') return [];
      const d = r.value.data?.data ?? r.value.data;
      return Array.isArray(d) ? d : (d?.courses ?? d?.data ?? []);
    };
    return { status: 'ok', courses: [...extract(selfPaced), ...extract(group), ...extract(oneOnOne)] };
  },
};

export const get_course = {
  name: 'get_course',
  description:
    'Retrieve full details of a course by its ID. Returns name, description, status, and curriculum info. ' +
    'Precondition: you must have the course_id (use search_course to find it).',
  input_schema: {
    type: 'object',
    properties: {
      course_id: { type: 'string', description: 'UUID of the course.' },
    },
    required: ['course_id'],
  },
  execute: async ({ course_id }) => {
    // Try course template first (new create_course), fall back to batch details
    const [byCourse, byBatch] = await Promise.allSettled([
      lmsClient.get(`/api/course/${course_id}`),
      lmsClient.get(`/api/course/batch/${course_id}/batch-details`),
    ]);
    const data = byCourse.status === 'fulfilled'
      ? (byCourse.value.data?.data ?? byCourse.value.data)
      : byBatch.status === 'fulfilled'
        ? (byBatch.value.data?.data ?? byBatch.value.data)
        : null;
    if (!data) throw byCourse.reason ?? byBatch.reason;
    return { status: 'ok', course: data };
  },
};

export const get_course_curriculum = {
  name: 'get_course_curriculum',
  description:
    'Get the full curriculum (modules, sessions, attached quizzes/polls/labs) for a course. ' +
    'Returns structured list of curriculum items with their types and IDs.',
  input_schema: {
    type: 'object',
    properties: {
      course_id: { type: 'string', description: 'UUID of the course.' },
    },
    required: ['course_id'],
  },
  execute: async ({ course_id }) => {
    const [byCourse, byBatch] = await Promise.allSettled([
      lmsClient.get(`/api/course/curriculum/${course_id}`),
      lmsClient.get(`/api/course/batch/${course_id}/curriculum`),
    ]);
    // Prefer the course endpoint; only fall back to batch if course has no data
    const courseData = byCourse.status === 'fulfilled'
      ? (byCourse.value.data?.data ?? byCourse.value.data) : null;
    const batchData = byBatch.status === 'fulfilled'
      ? (byBatch.value.data?.data ?? byBatch.value.data) : null;

    // Use course data if it has milestones/chapters, else try batch
    const hasCurriculum = (d) => d && (d.milestones?.length || d.classes?.length || d.chapters?.length);
    const data = hasCurriculum(courseData) ? courseData
                : hasCurriculum(batchData) ? batchData
                : courseData ?? batchData;

    if (!data) throw byCourse.reason ?? byBatch.reason;
    return { status: 'ok', curriculum: data };
  },
};

export const create_course = {
  name: 'create_course',
  description:
    'Create a new course. Returns course_id. ' +
    'The title is set at creation — no separate title step needed. ' +
    'After creation, attach quizzes, polls, labs, or assessments via their attach_* tools.',
  input_schema: {
    type: 'object',
    properties: {
      title: { type: 'string', description: 'Course title shown to learners.' },
      description: { type: 'string', description: 'Short description of the course (optional).' },
      type: {
        type: 'string',
        enum: ['LIVE', 'SELF_PACED', 'ONE_ON_ONE'],
        description: 'Course delivery type. Default: LIVE (group/instructor-led).',
      },
    },
    required: ['title'],
  },
  execute: async ({ title, description, type = 'LIVE' }) => {
    const endpoint = `/api/course/${COURSE_TYPE_ENDPOINT[type.toUpperCase()] ?? 'live'}`;
    const body = { title };
    if (description) body.description = description;
    const res = await lmsClient.post(endpoint, body);
    const d = res.data?.data ?? res.data;
    const id = d?.id ?? d?.courseId;
    if (!id) throw new Error('Course creation returned no id');
    return { status: 'ok', course_id: id, course: d };
  },
};

export const get_enrollment_status = {
  name: 'get_enrollment_status',
  description:
    'Check whether the current user is enrolled in a specific course. ' +
    'Returns enrollment status: ENROLLED, NOT_ENROLLED, or BLACKLISTED.',
  input_schema: {
    type: 'object',
    properties: {
      course_id: { type: 'string', description: 'UUID of the course.' },
    },
    required: ['course_id'],
  },
  execute: async ({ course_id }) => {
    const res = await lmsClient.get(`/api/course/enrollment/check/${course_id}`);
    return { status: 'ok', enrollment: res.data?.data ?? res.data };
  },
};
