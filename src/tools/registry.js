/**
 * Tool registry — single source of truth for all executable tools.
 *
 * Architecture:  User → Agent → Skills → Tools → LMS API
 * Skills orchestrate tools; tools call the LMS API directly.
 */

import { config } from '../config.js';
// ─── Tools (low-level LMS API wrappers) ────────────────────────────────────
import * as courseTools          from './courseTools.js';
import * as quizTools            from './quizTools.js';
import * as knowledgeCheckTools  from './knowledgeCheckTools.js';
import * as pollTools            from './pollTools.js';
import * as contentTools         from './contentTools.js';
import * as navigationTools      from './navigationTools.js';
import * as assessmentTools      from './assessmentTools.js';
import * as surveyTools          from './surveyTools.js';
import * as labTools             from './labTools.js';
import * as whiteboardTools      from './whiteboardTools.js';
import * as projectTools         from './projectTools.js';
import * as autoCreateTools      from './autoCreateTools.js';
import * as dataTools            from './dataTools.js';
// ─── Skills (orchestrate tools for complete workflows) ──────────────────────
import * as skills               from '../skills/index.js';

const allModules = [
  // Tools layer
  courseTools,
  quizTools,
  knowledgeCheckTools,
  pollTools,
  contentTools,
  navigationTools,
  assessmentTools,
  surveyTools,
  labTools,
  whiteboardTools,
  projectTools,
  autoCreateTools,
  dataTools,
  // Skills layer (sit above tools)
  skills,
];

const registry = Object.fromEntries(
  allModules
    .flatMap((mod) => Object.values(mod))
    .filter((tool) => tool && typeof tool.name === 'string' && typeof tool.execute === 'function')
    .map((tool) => [tool.name, tool])
);

export function getToolSchemas() {
  return Object.values(registry).map(({ name, description, input_schema }) => ({
    name,
    description,
    input_schema,
  }));
}

export async function executeTool(name, input) {
  const tool = registry[name];
  if (!tool) {
    return { error: `Unknown tool: "${name}"`, recoverable: false };
  }

  const timeoutMs = config.toolTimeoutMs;
  const timeoutPromise = new Promise((_, reject) =>
    setTimeout(() => reject(new Error(`Tool "${name}" timed out after ${timeoutMs}ms`)), timeoutMs)
  );

  try {
    const result = await Promise.race([tool.execute(input), timeoutPromise]);
    return result;
  } catch (err) {
    const httpStatus = err.response?.status;
    const recoverable = httpStatus !== undefined && httpStatus >= 400 && httpStatus < 500;
    return {
      error: err.lmsMessage ?? err.message,
      status: httpStatus,
      recoverable,
    };
  }
}
