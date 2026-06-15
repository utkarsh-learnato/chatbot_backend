/**
 * ASSESSMENT RULES — the single, in-code source of truth for the assessment service.
 *
 * Mirrors pollRules.js (limits + canonical messages in one place), adapted to the
 * assessment shape: an assessment is a TASK + EVALUATION CRITERIA (not a list of
 * generated questions), so there is no num_questions / empty-questions rule.
 * Used by AssessmentSkill.js.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * RULES BY PARAMETER
 *
 * title (required): non-empty, trimmed, truncated to MAX_TITLE_LEN (varchar 255).
 * topic (required by schema): drives generation (grounded in an uploaded brief if present).
 * difficulty (optional): Beginner | Intermediate | Advanced → DEFAULT_DIFFICULTY (Intermediate).
 *
 * Generated content:
 *   • description, task (100–200 words), and evaluationCriteria[] are produced by the LLM.
 *   • each criterion → { criteria, points: DEFAULT_CRITERIA_POINTS (10), order } (1-based).
 *
 * course_id (optional): absent → not attached; attach failure → assessment KEPT + note.
 *
 * RELIABILITY:
 *   • any post-create step failing trashes the orphan assessment (cleanup-on-error).
 *   • bad LLM JSON → parseFailed error (nothing half-built is reported as success).
 *   • transient LLM errors retried (shared _llm).
 * ─────────────────────────────────────────────────────────────────────────────
 */

export const ASSESSMENT_RULES = {
  DEFAULT_DIFFICULTY:    'Intermediate',
  DEFAULT_CRITERIA_POINTS: 10,
  MAX_TITLE_LEN:         255,
};

export const ASSESSMENT_MESSAGES = {
  createFailed:       'Assessment creation failed',
  parseFailed:        'Could not parse the generated assessment details. Please try again.',
  courseAttached:     ' Attached to the course.',
  courseAttachFailed: " I couldn't attach it to that course, but the assessment is saved.",
  created:            (title) => `Assessment "${title}" created and submitted.`,
};
