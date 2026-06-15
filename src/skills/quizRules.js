/**
 * QUIZ RULES — the single, in-code source of truth for the quiz service.
 *
 * Mirrors pollRules.js: numeric limits + canonical user-facing messages in ONE
 * place, used by QuizSkill.js so behavior always matches this file. The shared
 * title/count validators live in _validation.js (MAX_QUESTIONS = 50 cap).
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * RULES BY PARAMETER
 *
 * title (required):
 *   • non-empty, non-whitespace; trimmed; truncated to MAX_TITLE_LEN (varchar 255).
 *   • the agent generates it; it never asks.
 *
 * topic (required by schema): drives generation. Empty still creates generic questions.
 *
 * num_questions (optional):
 *   • omitted → DEFAULT_QUESTIONS (5).
 *   • integer in [1, MAX_QUESTIONS=50]; 0 / negative / decimal / non-number → rejected.
 *
 * difficulty (optional): Beginner | Intermediate | Advanced → DEFAULT_DIFFICULTY (Beginner).
 *
 * Each question:
 *   • SINGLE_SELECT, exactly ONE correct option, every option has a non-empty
 *     explanation (the add_question_to_quiz tool normalizes this — empty explanation
 *     → 400, missing → 500 on this tenant). points = DEFAULT_POINTS (1).
 *
 * course_id (optional):
 *   • absent → not attached.
 *   • present but attach fails → quiz is KEPT, courseAttachFailed note (never discarded).
 *
 * RELIABILITY:
 *   • any post-create step failing trashes the orphan quiz (cleanup-on-error).
 *   • zero questions persisted → emptyQuiz error (never a silently-empty quiz).
 *   • LLM JSON is retried once (generateQuestions); transient LLM errors retried (shared _llm).
 * ─────────────────────────────────────────────────────────────────────────────
 */

export const QUIZ_RULES = {
  DEFAULT_QUESTIONS:  5,          // used when the user doesn't specify a count
  DEFAULT_DIFFICULTY: 'Beginner',
  DEFAULT_POINTS:     1,          // points per question
  MAX_TITLE_LEN:      255,        // LMS title column is varchar(255)
};

export const QUIZ_MESSAGES = {
  createFailed:       'Quiz creation failed',
  noQuestionType:     'SINGLE_SELECT type not found',
  emptyQuiz:          'Failed to add any questions to the quiz.',
  courseAttached:     ' Attached to the course.',
  courseAttachFailed: " I couldn't attach it to that course, but the quiz is saved.",
  created:            (title, n) =>
    `Quiz "${title}" created with ${n} question${n === 1 ? '' : 's'}.`,
};
