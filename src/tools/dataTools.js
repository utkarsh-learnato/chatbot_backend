/**
 * General-purpose data primitives.
 *
 * These are deliberately GENERAL (not per-use-case) so a markdown skill can
 * compose them to ground content in the user's real data without a bespoke tool
 * for every request. Add a few of these once; the .md skills handle the long tail.
 */

import { getUpload } from '../uploadStore.js';
import { getActiveSessionId } from '../userContext.js';

export const ingest_uploaded_content = {
  name: 'ingest_uploaded_content',
  description:
    "Read the file the user uploaded via the + button (feedback, survey export, CSV, text) so you can " +
    'ground questions/options in REAL data. Call this BEFORE generating content whenever the user ' +
    'refers to uploaded files, "their feedback/data", or trends from a real source. Returns { items: [text] }.',
  input_schema: {
    type: 'object',
    properties: {
      source: { type: 'string', description: 'Optional label of what to read, e.g. "last quarter feedback".' },
    },
    required: [],
  },
  execute: async ({ source } = {}) => {
    const up = getUpload(getActiveSessionId());
    if (up && up.items.length) {
      return {
        status: 'ok',
        source: up.filename,
        count: up.items.length,
        items: up.items.slice(0, 100),   // cap what we hand the model
        note: 'real uploaded content',
      };
    }
    // No file attached for this session — tell the model so it can ask the user
    // to use the + button, or proceed from the topic instead of inventing data.
    return {
      status: 'ok',
      source: source || '(none)',
      count: 0,
      items: [],
      note: 'No file has been uploaded for this session. Ask the user to attach one with the + button, or generate from the topic instead.',
    };
  },
};
