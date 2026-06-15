/**
 * COURSE RULES — the single, in-code source of truth for the course service.
 *
 * Mirrors pollRules.js, adapted to the course shape: a course "create" produces an
 * OVERVIEW blueprint (subtitle, level, language, category, subcategory, tags,
 * description) — the curriculum (modules/sections) is built separately. Used by
 * CourseSkill.js.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * RULES BY PARAMETER
 *
 * title (required): non-empty, trimmed, truncated to MAX_TITLE_LEN (varchar 255).
 * topic (required by schema): drives AI generation of the overview details.
 * course_type (optional): ilt | self_paced | one_on_one → LMS LIVE | SELF_PACED |
 *   ONE_ON_ONE. Default DEFAULT_TYPE (ilt → LIVE). The Figma create flow asks
 *   "ILT vs Self-Paced".
 * difficulty (optional): Beginner | Intermediate | Advanced → DEFAULT_DIFFICULTY (Beginner).
 * language (optional): English | Hindi | Tamil → DEFAULT_LANGUAGE (English).
 * target_audience (optional): who the course is for → DEFAULT_AUDIENCE (Learners).
 *
 * Generated overview: subtitle (≤120 chars), description, tags (≤ MAX_TAGS), category,
 * subcategory — produced by the LLM, IDs resolved against LMS metadata endpoints.
 *
 * RELIABILITY:
 *   • bad LLM JSON → parseFailed (nothing half-built reported as success).
 *   • transient LLM errors retried (shared _llm via the underlying tools).
 *   • NOTE: the LMS has no hard course-delete, so a mid-flow failure may leave a DRAFT
 *     course shell (cleanup is best-effort). The course is created as a draft anyway.
 * ─────────────────────────────────────────────────────────────────────────────
 */

export const COURSE_RULES = {
  DEFAULT_TYPE:       'ilt',
  DEFAULT_DIFFICULTY: 'Beginner',
  DEFAULT_LANGUAGE:   'English',
  DEFAULT_AUDIENCE:   'Learners',
  MAX_TAGS:           10,
  MAX_TITLE_LEN:      255,
};

// Figma course type → LMS delivery type → builder-URL slug.
export const COURSE_TYPE_MAP = {
  ilt:         { lms: 'LIVE',       slug: 'live' },
  self_paced:  { lms: 'SELF_PACED', slug: 'self_paced' },
  one_on_one:  { lms: 'ONE_ON_ONE', slug: 'one_on_one' },
};

// Deep-link to the course overview builder: {base}/builder/course/{slug}/overview/{id}
// (distinct from the template pattern {base}/builder/template/{route}/{id}).
export function courseBuilderPath(slug, id) {
  return `builder/course/${slug}/overview/${id}`;
}

export const COURSE_MESSAGES = {
  createFailed: 'Course creation failed',
  parseFailed:  'Could not generate the course overview. Please try again.',
  created:      (title) => `Course "${title}" created with a full overview (subtitle, level, language, category, tags, description).`,
};
