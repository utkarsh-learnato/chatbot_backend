/**
 * POLL RULES — the single, in-code source of truth for the poll service.
 *
 * Everything the poll feature enforces lives here: numeric limits, the exact
 * user-facing messages, and every input/edge case documented inline. The skill
 * (PollSkill.js) and the edit tool (pollTools.js → update_poll_question) import
 * and USE these — so behavior always matches this file. The human-readable spec
 * in docs/POLL_RULES.md mirrors it.
 *
 * Change a limit or message HERE and the whole service follows.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * RULES BY PARAMETER (what the skill enforces)
 *
 * title (required):
 *   • non-empty, non-whitespace string — else rejected (titleRequired).
 *   • trimmed; if longer than MAX_TITLE_LEN it is TRUNCATED (never errors — the
 *     LMS column is varchar(255), a longer value would 500).
 *   • HTML / script / SQL / emoji / unicode are stored as literal, safe text.
 *   • the agent always generates a title from the topic/file; it never asks.
 *
 * topic (required by schema):
 *   • drives generation. Empty topic still creates (generic questions) — not an error.
 *
 * questions (optional — DICTATED content):
 *   • when the user gives the EXACT questions/options, the agent passes them here and
 *     they are used VERBATIM (not regenerated). num_questions is then ignored; the
 *     count = questions.length and is still validated against MAX_QUESTIONS.
 *   • a dictated question WITH ≥ MIN_OPTIONS options → options kept as given.
 *   • a dictated question WITHOUT enough options → its exact text is kept and options
 *     are generated for it (falling back to Yes/No if generation fails).
 *
 * num_questions (optional):
 *   • omitted → DEFAULT_QUESTIONS (3).
 *   • must be an integer in [MIN_QUESTIONS, MAX_QUESTIONS] = [1, 5].
 *   • 0 / negative / decimal / non-number → rejected (badCount).
 *   • > MAX_QUESTIONS → rejected (overCap).
 *   • the generated list is clamped to exactly num_questions.
 *
 * num_options (optional, per question):
 *   • omitted → DEFAULT_OPTIONS ("3 to 4").
 *   • integer requests are clamped to [MIN_OPTIONS, MAX_OPTIONS] = [2, 10].
 *   • every question must end with ≥ MIN_OPTIONS distinct, non-empty options or it
 *     is dropped; if NO question survives → rejected (noValidQuestions).
 *
 * allow_multiple (optional):
 *   • true → MULTI_SELECT; false/omitted → SINGLE_SELECT.
 *   • true but tenant lacks MULTI_SELECT → downgraded to single + multiSelectDowngrade note.
 *
 * course_id (optional):
 *   • absent → not attached.
 *   • present but attach fails → poll is KEPT, courseAttachFailed note (never discarded).
 *
 * duration (optional — the "Duration of Poll?" answer):
 *   • the LMS stores it in SECONDS via PUT /api/poll/settings.
 *   • accepted as a number of MINUTES (1/2/5/10 in Figma, any positive number allowed)
 *     or seconds — parseDuration() normalizes "2 mins", "120", 2, etc. to seconds.
 *   • omitted/unparseable → DEFAULT_DURATION_SECONDS (120s = 2 min), matching the Figma default.
 *   • clamped to [MIN_DURATION_SECONDS, MAX_DURATION_SECONDS].
 *   • setting it failing does NOT discard the poll (it is already saved) — durationSetFailed note.
 *
 * RELIABILITY:
 *   • any post-create step failing trashes the orphan poll (cleanup-on-error).
 *   • zero questions persisted → emptyPoll error (never a silently-empty poll).
 *   • LLM JSON is retried once, then a clean parse error.
 *
 * EDITING (update_poll_question): edit by 1-based question_number OR question_id;
 *   re-saves the poll. Out-of-range/no-questions/no-change return the edit* messages.
 *   NOTE: edits/additions are NOT capped at MAX_QUESTIONS (the cap is create-only).
 * ─────────────────────────────────────────────────────────────────────────────
 */

export const POLL_RULES = {
  MIN_QUESTIONS:     1,        // fewest questions a poll may have
  MAX_QUESTIONS:     5,        // most questions a poll may have (poll-specific cap)
  DEFAULT_QUESTIONS: 3,        // used when the user doesn't specify a count

  MIN_OPTIONS:       2,        // every question needs at least two choices
  MAX_OPTIONS:       10,       // upper bound when a specific option count is requested
  DEFAULT_OPTIONS:   '3 to 4', // wording used in the generation prompt when unspecified

  MAX_TITLE_LEN:     255,      // LMS title column is varchar(255); longer titles truncate

  // Poll duration (PUT /api/poll/settings, in SECONDS).
  MIN_DURATION_SECONDS:     30,    // floor — a poll shorter than this is almost certainly a mistake
  MAX_DURATION_SECONDS:     3600,  // ceiling — 1 hour
  DEFAULT_DURATION_SECONDS: 120,   // 2 minutes — the Figma default
};

// The duration choices the Figma poll flow offers (minutes → seconds).
export const POLL_DURATIONS = [
  { label: '1 min',   seconds: 60 },
  { label: '2 mins',  seconds: 120 },
  { label: '5 mins',  seconds: 300 },
  { label: '10 mins', seconds: 600 },
];

/**
 * Normalize a duration answer to seconds, clamped to the allowed range.
 * Accepts: a number (minutes if ≤ 60, else seconds), or a string like
 * "2 mins" / "120s" / "5 minutes" / "90". Returns DEFAULT_DURATION_SECONDS
 * when the input is missing or unparseable.
 */
export function parseDuration(input) {
  const {
    MIN_DURATION_SECONDS: MIN, MAX_DURATION_SECONDS: MAX,
    DEFAULT_DURATION_SECONDS: DEF,
  } = POLL_RULES;
  const clamp = (s) => Math.min(MAX, Math.max(MIN, Math.round(s)));

  if (input == null || input === '') return DEF;

  if (typeof input === 'number' && Number.isFinite(input)) {
    if (input <= 0) return DEF;
    // A bare number ≤ 60 reads as minutes (the UI offers 1/2/5/10); larger is seconds.
    return clamp(input <= 60 ? input * 60 : input);
  }

  const str = String(input).toLowerCase().trim();
  const num = parseFloat(str);
  if (!Number.isFinite(num) || num <= 0) return DEF;

  if (/\b(sec|second|s)\b/.test(str)) return clamp(num);        // explicit seconds
  if (/\b(min|minute|m)\b/.test(str)) return clamp(num * 60);   // explicit minutes
  // No unit: same heuristic as the numeric branch.
  return clamp(num <= 60 ? num * 60 : num);
}

/**
 * Canonical user-facing messages the poll service owns. Parameterized ones are
 * functions. (The title/count VALIDATION messages are produced by the shared
 * validators in _validation.js — `TITLE_REQUIRED_MSG` and `validateNumQuestions`,
 * the latter using POLL_RULES.MAX_QUESTIONS — so they read identically here.)
 */
export const POLL_MESSAGES = {
  // ── create ────────────────────────────────────────────────────────────────
  noValidQuestions:     'I could not generate valid poll questions for that topic — please try rephrasing it.',
  titleSetFailed:       (detail) => `Failed to set poll title: ${detail}`,
  emptyPoll:            'Failed to add any questions to the poll.',
  noQuestionType:      'No poll question type found',
  createFailed:        'Poll creation failed',
  courseAttached:      ' Attached to the course.',
  courseAttachFailed:  " I couldn't attach it to that course, but the poll is saved.",
  multiSelectDowngrade:" (Multi-select isn't available on this account, so I made it single-choice.)",
  durationSetFailed:   " (I couldn't set the poll duration, but the poll is saved — you can set it in the builder.)",
  created:             (title, n, label) =>
    `Poll "${title}" created with ${n} ${label} question${n === 1 ? '' : 's'}.`,

  // ── add (add_poll_question) ───────────────────────────────────────────────
  atCap:               (max) => `This poll already has the maximum of ${max} questions. Remove one before adding another, or edit an existing question instead.`,

  // ── edit (update_poll_question) ───────────────────────────────────────────
  editNoQuestions:     'This poll has no questions to edit.',
  editNoChange:        'Provide a new title and/or options to update.',
  editOutOfRange:      (count) =>
    `Couldn't find that question — the poll has ${count} question(s); use question_number 1–${count}.`,
  editSuccess:         (n) => `Updated question ${n ?? ''}`.trim() + ' and re-saved the poll.',
};
