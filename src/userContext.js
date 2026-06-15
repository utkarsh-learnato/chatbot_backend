/**
 * Per-request user token store using AsyncLocalStorage.
 *
 * Allows tool files to read the current user's LMS JWT without
 * it being passed explicitly through every function signature.
 *
 * Usage:
 *   // In routes/chat.js — wrap the agent run:
 *   userTokenStore.run({ token: req.userToken }, () => runAgentLoop(...))
 *
 *   // In any tool — read the active token:
 *   import { getActiveToken } from '../userContext.js';
 *   const jwt = getActiveToken();
 */

import { AsyncLocalStorage } from 'async_hooks';
import { config } from './config.js';

export const userTokenStore = new AsyncLocalStorage();

/**
 * Returns the JWT for the current request.
 * Falls back to LMS_API_AUTH_TOKEN if called outside a request context.
 */
export function getActiveToken() {
  return userTokenStore.getStore()?.token || config.lmsApiAuthToken;
}

/**
 * Returns the LLM model key ('claude' | 'gemini') for the current request.
 * Falls back to DEFAULT_MODEL if called outside a request context.
 */
export function getActiveModel() {
  return userTokenStore.getStore()?.model || config.defaultModel;
}

/** Returns the sessionId for the current request (so tools can read its uploads). */
export function getActiveSessionId() {
  return userTokenStore.getStore()?.sessionId || null;
}
