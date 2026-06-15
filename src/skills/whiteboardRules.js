/**
 * WHITEBOARD RULES — the single, in-code source of truth for the whiteboard service.
 *
 * Mirrors pollRules.js, adapted to the whiteboard shape: a whiteboard is an
 * Excalidraw DIAGRAM uploaded to the LMS, not a list of questions. Used by WhiteboardSkill.js.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * RULES BY PARAMETER
 *
 * title (required): non-empty, trimmed, truncated to MAX_TITLE_LEN (varchar 255).
 * topic (required): drives the diagram content (grounded in an uploaded file if present).
 * diagram_type (optional): auto | one of DIAGRAM_TYPES → DEFAULT_TYPE (mindmap) when
 *   unrecognized or 'auto' and the model doesn't pick a valid one.
 * difficulty (optional): Beginner | Intermediate | Advanced → DEFAULT_DIFFICULTY (Beginner).
 *
 * course_id (optional): absent → not attached; attach failure → whiteboard KEPT + note.
 *
 * RELIABILITY:
 *   • any post-create step failing trashes the orphan whiteboard (cleanup-on-error).
 *   • a diagram-upload failure is reported honestly (status 'partial', not a false
 *     "success" on a blank board).
 *   • transient LLM errors retried (shared _llm).
 * ─────────────────────────────────────────────────────────────────────────────
 */

export const WHITEBOARD_RULES = {
  DEFAULT_DIFFICULTY: 'Beginner',
  DEFAULT_TYPE:       'mindmap',
  DIAGRAM_TYPES:      ['mindmap', 'flowchart', 'tree', 'cycle', 'timeline', 'comparison'],
  MAX_TITLE_LEN:      255,
};

export const WHITEBOARD_MESSAGES = {
  createFailed:       'Whiteboard creation failed',
  titleRequired:      "Please provide a non-empty title — it can't be blank or just spaces.",
  topicRequired:      'Please provide a topic for the whiteboard diagram.',
  courseAttached:     ' Attached to the course.',
  courseAttachFailed: " I couldn't attach it to that course, but the whiteboard is saved.",
};
