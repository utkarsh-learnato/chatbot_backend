/**
 * LAB RULES — the single, in-code source of truth for the lab service.
 *
 * Mirrors pollRules.js, adapted to the lab shape: a lab is hands-on CONTENT
 * (Excalidraw/editor blocks) uploaded to GCS, not a list of questions. Used by LabSkill.js.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * RULES BY PARAMETER
 *
 * title (required): non-empty, trimmed, truncated to MAX_TITLE_LEN (varchar 255).
 * topic (required by schema): drives generation (grounded in an uploaded file if present).
 * difficulty (optional): Beginner | Intermediate | Advanced → DEFAULT_DIFFICULTY (Beginner).
 *   maps to LMS expertise BEGINNER | INTERMEDIATE | ADVANCED.
 * num_steps (optional): hands-on steps to generate → DEFAULT_STEPS (5).
 *
 * Duration: derived = max(MIN_DURATION_SECONDS, num_steps × SECONDS_PER_STEP), in seconds.
 *
 * course_id (optional): absent → not attached; attach failure → lab KEPT + note.
 *
 * RELIABILITY:
 *   • any post-create step failing trashes the orphan lab (cleanup-on-error).
 *   • description/expertise/duration/content steps are each best-effort and reported
 *     via flags; a content-upload failure is surfaced honestly (no "blank lab" success).
 *   • bad LLM JSON → parseFailed; transient LLM errors retried (shared _llm).
 * ─────────────────────────────────────────────────────────────────────────────
 */

export const LAB_RULES = {
  DEFAULT_DIFFICULTY:   'Beginner',
  DEFAULT_STEPS:        5,
  MIN_DURATION_SECONDS: 1200,   // 20 min floor
  SECONDS_PER_STEP:     360,    // 6 min per generated step
  MAX_TITLE_LEN:        255,
};

export const LAB_MESSAGES = {
  createFailed:       'Lab creation failed',
  parseFailed:        'Could not parse the generated lab content. Please try again.',
  courseAttached:     ' Attached to the course.',
  courseAttachFailed: " I couldn't attach it to that course, but the lab is saved.",
  created:            (title, n) => `Lab "${title}" created with ${n} content block${n === 1 ? '' : 's'}.`,
};
