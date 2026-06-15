/**
 * LLM switcher — model-agnostic entry point for the agent loop.
 *
 * Usage:
 *   import { getLLM } from './llm/index.js';
 *   const llm = getLLM('claude');   // or 'gemini'
 *   const result = await llm.createMessage({ messages, tools, system });
 */

import * as claude from './claude.js';
import * as gemini from './gemini.js';
import { config } from '../config.js';

const providers = { claude, gemini };

export function getLLM(model) {
  const key = (model ?? config.defaultModel).toLowerCase();
  const provider = providers[key];
  if (!provider) {
    throw new Error(
      `Unknown model "${key}". Valid options: ${Object.keys(providers).join(', ')}`
    );
  }
  return provider;
}
