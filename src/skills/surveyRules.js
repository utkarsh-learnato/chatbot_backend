/**
 * SURVEY RULES — the single, in-code source of truth for the survey service.
 *
 * Mirrors pollRules.js. Used by SurveySkill.js. Shared title/count validators
 * live in _validation.js (MAX_QUESTIONS = 50 cap).
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * RULES BY PARAMETER
 *
 * title (required): non-empty, trimmed, truncated to MAX_TITLE_LEN (varchar 255).
 * topic (required by schema): drives generation.
 * num_questions (optional): omitted → DEFAULT_QUESTIONS (5); integer in [1, 50].
 *
 * Each question:
 *   • SHORT_TEXT (open-ended feedback) — no correct answer, no options.
 *   • surveys collect opinions, so questions are NOT graded.
 *
 * course_id (optional): absent → not attached; attach failure → survey KEPT + note.
 *
 * RELIABILITY:
 *   • any post-create step failing trashes the orphan survey (cleanup-on-error).
 *   • zero questions persisted → emptySurvey error (never a silently-empty survey).
 *   • LLM JSON retried once; transient LLM errors retried (shared _llm).
 * ─────────────────────────────────────────────────────────────────────────────
 */

export const SURVEY_RULES = {
  DEFAULT_QUESTIONS: 5,
  MAX_TITLE_LEN:     255,
};

export const SURVEY_MESSAGES = {
  createFailed:       'Survey creation failed',
  noQuestionType:     'No survey question type found',
  emptySurvey:        'Failed to add any questions to the survey.',
  courseAttached:     ' Attached to the course.',
  courseAttachFailed: " I couldn't attach it to that course, but the survey is saved.",
  created:            (title, n) =>
    `Survey "${title}" created with ${n} question${n === 1 ? '' : 's'}.`,
};
