/**
 * Dynamic tool router.
 * Classifies user message into intents, returns relevant tool subset.
 * Falls back to ALL tools when no intent matched.
 */

const GROUPS = {
  quiz: new Set([
    // Skills (preferred — complete workflows)
    'create_quiz_skill',
    'attach_quiz_skill',
    // Tools (low-level — used by skills)
    'auto_create_quiz',
    'generate_quiz_questions',
    'create_empty_quiz',
    'set_quiz_title',
    'get_question_types',
    'add_question_to_quiz',
    'update_quiz_question',
    'save_quiz',
    'publish_quiz',
    'attach_quiz_to_course',
    'get_quiz',
    'list_quizzes',
    'delete_quiz',
    'update_quiz_settings',
    'get_quiz_result',
    'get_course_quizzes',
  ]),

  knowledge_check: new Set([
    'create_knowledge_check_skill',
    'attach_knowledge_check_skill',
    'auto_create_knowledge_check',
    'create_knowledge_check',
    'set_knowledge_check_title',
    'get_knowledge_check_question_types',
    'add_question_to_knowledge_check',
    'update_knowledge_check_question',
    'submit_knowledge_check',
    'attach_knowledge_check_to_course',
    'list_knowledge_checks',
    'get_knowledge_check',
    'delete_knowledge_check',
    'get_course_knowledge_checks',
    'publish_knowledge_check',
  ]),

  poll: new Set([
    'create_poll_skill',
    'attach_poll_skill',
    'auto_create_poll',
    'generate_poll_questions',
    'generate_poll_options',
    'create_poll',
    'set_poll_title',
    'get_poll_question_types',
    'add_poll_question',
    'update_poll_question',
    'submit_poll',
    'set_poll_settings',
    'publish_poll',
    'attach_poll_to_course',
    'get_poll', 
    'get_poll_result',
    'delete_poll',
    'list_polls',
    'get_course_polls',
  ]),

  survey: new Set([
    'create_survey_skill',
    'attach_survey_skill',
    'auto_create_survey',
    'create_survey',
    'set_survey_title',
    'get_survey_question_types',
    'add_survey_question',
    'update_survey_question',
    'submit_survey',
    'attach_survey_to_course',
    'get_survey',
    'list_surveys',
    'delete_survey',
    'get_course_surveys',
  ]),

  assessment: new Set([
    'create_assessment_skill',
    'attach_assessment_skill',
    'create_assessment',
    'set_assessment_title',
    'set_assessment_description',
    'set_assessment_task',
    'set_assessment_evaluation_criteria',
    'submit_assessment',
    'attach_assessment_to_course',
    'get_assessment',
    'list_assessments',
    'delete_assessment',
    'get_course_assessments',
  ]),

  lab: new Set([
    'create_lab_skill',
    'attach_lab_skill',
    'auto_create_lab',
    'create_lab',
    'set_lab_title',
    'set_lab_description',
    'set_lab_expertise_level',
    'set_lab_settings',
    'submit_lab',
    'attach_lab_to_course',
    'get_lab',
    'list_labs',
    'delete_lab',
    'get_course_labs',
  ]),

  whiteboard: new Set([
    'create_whiteboard_skill',
    'attach_whiteboard_skill',
    'auto_create_whiteboard',
    'create_whiteboard',
    'set_whiteboard_title',
    'set_whiteboard_description',
    'attach_whiteboard_to_course',
    'get_whiteboard',
    'list_whiteboards',
    'delete_whiteboard',
    'get_course_whiteboards',
  ]),

  course: new Set([
    'create_course_skill',
    'list_courses',
    'search_course',
    'get_course',
    'get_course_curriculum',
    'create_course',
    'get_enrollment_status',
    'add_resource_to_curriculum',
  ]),

  navigation: new Set([
    'navigate_user',
  ]),

  project: new Set([
    'auto_create_complete_course',
    'fill_course_overview',
    'update_course_details',
    'create_course_module',
    'create_course_section',
    'publish_course',
    'generate_course_outline',
    'generate_module_content',
    'generate_section_content',
    'generate_course_details',
    'add_resource_to_curriculum',
  ]),
};

const ALWAYS_INCLUDED = new Set([
  'search_course',
  'list_courses',
  'navigate_user',
  'ask_clarifying_questions',   // interactive question card — usable in any context
]);

// Contextual attach: "attach it to my X course" rarely names the resource type
// (poll/survey/...), so make every attach skill available whenever a course/attach
// intent fires. The model then picks the right one from conversation context.
const ATTACH_SKILLS = [
  'attach_quiz_skill',
  'attach_survey_skill',
  'attach_poll_skill',
  'attach_knowledge_check_skill',
  'attach_lab_skill',
  'attach_whiteboard_skill',
  'attach_assessment_skill',
];

const RULES = [
  {
    re: /\b(?:quiz|mcq)\b/i,
    intents: ['quiz', 'course'],
  },
  {
    re: /\bknowledge[\s-]?check\b/i,
    intents: ['knowledge_check', 'course'],
  },
  {
    re: /\bpoll\b/i,
    intents: ['poll', 'course'],
  },
  {
    re: /\bsurvey\b/i,
    intents: ['survey', 'course'],
  },
  {
    re: /\bassessment\b/i,
    intents: ['assessment', 'course'],
  },
  {
    re: /\blab\b/i,
    intents: ['lab', 'course'],
  },
  {
    re: /\bwhiteboard\b/i,
    intents: ['whiteboard', 'course'],
  },
  {
    re: /\bcourse|batch|curriculum|enroll|lesson|module\b/i,
    intents: ['course'],
  },
  {
    re: /save\s+(it\s+)?(in|into|to)|attach\s+to|add\s+to\s+(a\s+)?course/i,
    intents: ['course'],
  },
  {
    re: /\bgo\s+to|navigate|open|show\s+me\b/i,
    intents: ['navigation'],
  },
  {
    re: /\bproject\b|create\s+(?:a\s+)?(?:\w+\s+)*course|build\s+(?:a\s+)?(?:\w+\s+)*course|generate\s+(?:a\s+)?(?:\w+\s+)*course|design\s+(?:a\s+)?(?:\w+\s+)*course/i,
    intents: ['project', 'course'],
  },
];

export function selectTools(userMessage, allSchemas) {
  const detectedIntents = new Set();

  for (const { re, intents } of RULES) {
    if (re.test(userMessage)) {
      intents.forEach((i) => detectedIntents.add(i));
    }
  }

  if (detectedIntents.size === 0) {
    return { tools: allSchemas, intents: ['*all*'], filtered: false };
  }

  const allowed = new Set(ALWAYS_INCLUDED);
  for (const intent of detectedIntents) {
    const group = GROUPS[intent];
    if (group) group.forEach((name) => allowed.add(name));
  }

  // When the request involves a course/attachment, expose all attach_*_skill tools
  // so a contextual "attach it to my course" can attach the right resource type.
  if (detectedIntents.has('course')) {
    ATTACH_SKILLS.forEach((name) => allowed.add(name));
  }

  // Hide lower-level tools when skills are available — agent should use skills
  if (detectedIntents.has('project')) {
    allowed.delete('create_course');
  }
  if (detectedIntents.has('whiteboard')) {
    allowed.delete('create_whiteboard');
    allowed.delete('auto_create_whiteboard'); // skill replaces this
  }
  if (detectedIntents.has('lab')) {
    allowed.delete('create_lab');
    allowed.delete('auto_create_lab'); // skill replaces this
  }
  if (detectedIntents.has('quiz')) {
    allowed.delete('auto_create_quiz'); // skill replaces this
  }
  if (detectedIntents.has('survey')) {
    allowed.delete('auto_create_survey'); // skill replaces this
    allowed.delete('create_survey');      // low-level tool — use skill instead
  }
  if (detectedIntents.has('poll')) {
    allowed.delete('auto_create_poll'); // skill replaces this
    allowed.delete('create_poll');      // low-level tool — use skill instead
  }
  if (detectedIntents.has('knowledge_check')) {
    allowed.delete('auto_create_knowledge_check'); // skill replaces this
  }
  if (detectedIntents.has('assessment')) {
    allowed.delete('create_assessment'); // skill replaces this (full flow)
  }

  const filtered = allSchemas.filter((t) => allowed.has(t.name));

  return {
    tools:    filtered,
    intents:  [...detectedIntents],
    filtered: true,
    stats:    { selected: filtered.length, total: allSchemas.length },
  };
}
