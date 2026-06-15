/**
 * KNOWLEDGE CHECK RULES — the single, in-code source of truth for the KC service.
 *
 * Mirrors pollRules.js. Used by KnowledgeCheckSkill.js. Shared title/count
 * validators live in _validation.js (MAX_QUESTIONS = 50 cap).
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * RULES BY PARAMETER
 *
 * title (required): non-empty, trimmed, truncated to MAX_TITLE_LEN (varchar 255).
 * topic (required by schema): drives generation.
 * num_questions (optional): omitted → DEFAULT_QUESTIONS (5); integer in [1, 50].
 * difficulty (optional): Beginner | Intermediate | Advanced → DEFAULT_DIFFICULTY (Beginner).
 *
 * Each question:
 *   • a true/false statement → two options: True (isCorrect = statement is true) / False.
 *   • type = YES_NO if the tenant has it, else SINGLE_SELECT, else the first type.
 *   • this tenant accepts explanation: null and REJECTS an `order` field on the
 *     question (the tool already omits it). points = DEFAULT_POINTS (1).
 *
 * course_id (optional): absent → not attached; attach failure → KC KEPT + note.
 *
 * RELIABILITY:
 *   • any post-create step failing trashes the orphan KC (cleanup-on-error).
 *   • zero questions persisted → emptyKnowledgeCheck error (never silently empty).
 *   • LLM JSON retried once; transient LLM errors retried (shared _llm).
 * ─────────────────────────────────────────────────────────────────────────────
 */

export const KC_RULES = {
  DEFAULT_QUESTIONS:  5,
  DEFAULT_DIFFICULTY: 'Beginner',
  DEFAULT_POINTS:     1,
  MAX_TITLE_LEN:      255,
};

export const KC_MESSAGES = {
  createFailed:        'Knowledge check creation failed',
  noQuestionType:      'No knowledge check question type found',
  emptyKnowledgeCheck: 'Failed to add any questions to the knowledge check.',
  courseAttached:      ' Attached to the course.',
  courseAttachFailed:  " I couldn't attach it to that course, but the knowledge check is saved.",
  created:             (title, n) =>
    `Knowledge check "${title}" created with ${n} question${n === 1 ? '' : 's'}.`,
};
