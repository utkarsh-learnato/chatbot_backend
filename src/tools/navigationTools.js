/**
 * Navigation tools — these emit structured navigation commands that the
 * frontend client interprets to route the user to a specific page.
 * No LMS API call is made; the payload is included in the agent's response
 * and the client handles the redirect.
 */

export const navigate_user = {
  name: 'navigate_user',
  description:
    'Direct the user\'s browser to a specific page in the LMS. ' +
    'Returns a navigation payload { destination, params } that the frontend intercepts. ' +
    'Use this after completing a task to send the user to the relevant page ' +
    '(e.g., after creating a quiz, navigate to the quiz editor).',
  input_schema: {
    type: 'object',
    properties: {
      destination: {
        type: 'string',
        enum: [
          'course_list',
          'course_detail',
          'quiz_editor',
          'quiz_list',
          'quiz_result',
          'poll_editor',
          'poll_list',
          'poll_result',
          'assessment_list',
          'knowledge_check_list',
          'dashboard',
          'enrollment_list',
        ],
        description: 'The named destination page.',
      },
      params: {
        type: 'object',
        description:
          'Route parameters. For course_detail: { course_id }. For quiz_editor: { quiz_id }. For poll_editor: { poll_id }.',
        properties: {
          course_id: { type: 'string' },
          quiz_id:   { type: 'string' },
          poll_id:   { type: 'string' },
        },
      },
    },
    required: ['destination'],
  },
  execute: async ({ destination, params = {} }) => {
    return {
      status: 'ok',
      navigation: {
        action: 'navigate',
        destination,
        params,
      },
    };
  },
};

export const ask_clarifying_questions = {
  name: 'ask_clarifying_questions',
  description:
    'Ask the user a short series of clarifying questions, shown as an INTERACTIVE multi-step card ' +
    '(the user taps an option or types their own). Use this — instead of asking in plain text — when ' +
    'key details are missing before you can plan or build (e.g. for a course: type, topic, duration, ' +
    'audience). Provide 2–5 questions, each with 2–5 short suggested options. After calling this, END ' +
    'your turn and WAIT for the user to answer; do NOT proceed until they reply.',
  input_schema: {
    type: 'object',
    properties: {
      intro: { type: 'string', description: 'One short line shown above the questions, e.g. "Tell me a bit more so I can build the right course for you."' },
      questions: {
        type: 'array',
        description: 'The questions to ask, in order (2–5).',
        items: {
          type: 'object',
          properties: {
            question: { type: 'string', description: 'The question text.' },
            options:  { type: 'array', items: { type: 'string' }, description: '2–5 short suggested options. The user can also type their own.' },
          },
          required: ['question'],
        },
      },
    },
    required: ['questions'],
  },
  // No side effects — just echoes a structured payload the frontend renders as a card.
  execute: async ({ intro = '', questions = [] }) => {
    const clean = (Array.isArray(questions) ? questions : [])
      .filter((q) => q && (q.question || q.text))
      .slice(0, 6)
      .map((q) => ({
        question: String(q.question ?? q.text ?? '').trim(),
        options: (Array.isArray(q.options) ? q.options : []).map((o) => String(o?.text ?? o ?? '').trim()).filter(Boolean).slice(0, 6),
      }));
    // Keep the output minimal so the model doesn't echo internal notes as its reply.
    // The "end your turn and wait" rule lives in the tool description.
    return { status: 'ok', shown: true, clarifying: { intro: String(intro || '').trim(), questions: clean } };
  },
};
