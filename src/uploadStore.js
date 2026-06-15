/**
 * Per-session uploaded-content store.
 *
 * The "+" attach button uploads a text file (CSV/TXT/JSON/MD); we keep its parsed
 * text keyed by sessionId so `ingest_uploaded_content` can ground content in it.
 * In-memory (mirrors memory.js's fallback). Swap for Redis/GCS for multi-instance.
 */

const store = new Map(); // sessionId -> { filename, text, items, uploadedAt }
const MAX_CHARS = 100_000;
const MAX_ITEMS = 500;

/** Store an uploaded file's text for a session. Returns a small summary. */
export function setUpload(sessionId, { filename, text }) {
  const clipped = String(text || '').slice(0, MAX_CHARS);
  // Split into line items (CSV row / feedback line) for convenient grounding.
  const items = clipped
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, MAX_ITEMS);
  store.set(sessionId, { filename: filename || 'upload.txt', text: clipped, items, uploadedAt: new Date().toISOString() });
  return { filename: filename || 'upload.txt', chars: clipped.length, lines: items.length };
}

export function getUpload(sessionId) {
  return (sessionId && store.get(sessionId)) || null;
}

export function clearUpload(sessionId) {
  return store.delete(sessionId);
}

/**
 * Grounding text for a session's uploaded file, or null if none.
 * Used by code skills (whiteboard/lab/assessment) to generate content from the file.
 */
export function getGroundingText(sessionId, maxChars = 4000) {
  const up = getUpload(sessionId);
  if (!up || !up.items || !up.items.length) return null;
  return up.items.join('\n').slice(0, maxChars);
}
