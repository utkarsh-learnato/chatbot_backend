/**
 * Shared input validation + normalization for create_*_skill skills.
 *
 * Centralizes the rules so every skill reports them IDENTICALLY. Previously each
 * skill had no validation and the LLM improvised inconsistent messages
 * ("positive number" vs "whole number" vs "max 10"). These helpers make the
 * behaviour deterministic and uniform across quiz / survey / poll / knowledge-check.
 */

import { getGroundingText } from '../uploadStore.js';
import { getActiveSessionId } from '../userContext.js';

/**
 * If the current session has an uploaded file, returns a prompt prefix that grounds
 * generation in it; otherwise ''. Gives every code skill a RELIABLE grounding path,
 * independent of the (fragile, expensive) md-orchestration route.
 */
export function groundingPrefix(label = 'material') {
  const text = getGroundingText(getActiveSessionId());
  if (!text) return '';
  return `Base your output on the user's uploaded ${label} below — derive the content from it, not from generic knowledge:\n"""\n${text}\n"""\n\n`;
}

// Hard cap on questions per item. Each question costs 2 sequential LMS calls
// (create empty question + set its content), so large counts blow past
// TOOL_TIMEOUT_MS (30s) and surface as "operation timed out" (reported for
// 100-question requests). Keeping this comfortably under the ceiling prevents it.
export const MAX_QUESTIONS = 50;

export const TITLE_REQUIRED_MSG =
  "Please provide a non-empty title — it can't be blank or just spaces.";

// The LMS title column is varchar(255); a longer title throws a 500
// ("value too long...") and fails the whole create. Cap it so long auto-generated
// titles (from big topics / uploads) truncate cleanly instead of erroring.
export const MAX_TITLE_LEN = 255;

/** Returns a trimmed, length-capped title, or null if missing / blank / whitespace-only. */
export function normalizeTitle(title) {
  if (typeof title !== 'string') return null;
  const trimmed = title.trim();
  if (!trimmed.length) return null;
  return trimmed.length > MAX_TITLE_LEN ? trimmed.slice(0, MAX_TITLE_LEN).trim() : trimmed;
}

/**
 * Validate num_questions uniformly across all skills.
 * @returns {{ value: number } | { error: string }}
 */
export function validateNumQuestions(num, fallback, max = MAX_QUESTIONS) {
  if (num === undefined || num === null) return { value: fallback };
  if (
    typeof num !== 'number' ||
    !Number.isFinite(num) ||
    !Number.isInteger(num) ||
    num < 1
  ) {
    return { error: 'Please provide the number of questions as a positive integer (1 or more).' };
  }
  if (num > max) {
    return { error: `I can create at most ${max} questions at a time. Please request ${max} or fewer.` };
  }
  return { value: num };
}

/**
 * Parse the LLM's JSON question array and clamp it to exactly `count` items.
 * Fixes the "asked N, got N+2" over-generation bug.
 * @param {string} rawContent  raw text from the generation LLM call
 * @param {number} count       requested number of questions
 * @returns {Array} parsed, length-clamped question array
 */
export function parseAndClampQuestions(rawContent, count) {
  let jsonStr = (rawContent ?? '').trim();
  const fence = jsonStr.match(/```[a-z]*\s*([\s\S]*?)```/i);   // strip ```json / ```python / ``` fences
  if (fence) jsonStr = fence[1].trim();

  let parsed;
  try {
    parsed = JSON.parse(jsonStr);
  } catch {
    // The LLM sometimes wraps the array in prose — grab the outermost [ ... ].
    const arr = jsonStr.match(/\[[\s\S]*\]/);
    if (!arr) throw new Error('Could not parse the generated questions. Please try again.');
    parsed = JSON.parse(arr[0]);
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error('No questions were generated. Please try again.');
  }
  return parsed.slice(0, count);
}

/**
 * Quality bar prepended to every generation prompt so the content that lands in
 * the LMS is publishable as-is: correct grammar, natural phrasing, easy to read.
 * (The app generates straight from the user's prompt, so this is where we enforce
 * editorial quality rather than trusting the raw request to be well-formed.)
 */
export const QUALITY_RULES =
  'WRITING QUALITY (mandatory): Write every question and every option in clear, natural, ' +
  'grammatically correct English. Each question must be a complete, well-formed sentence that ' +
  'reads smoothly and is unambiguous. Reframe awkward, run-on, or terse wording into polished, ' +
  'professional phrasing — do NOT copy the user\'s wording verbatim if it is ungrammatical or unclear. ' +
  'Keep it concise and consistent in tense and style.';

/**
 * Generate a question array and parse it, retrying ONCE with a stronger JSON
 * instruction if the model returns prose/code instead of JSON (Gemini does this
 * intermittently). `generate` is the skill's generateWithLLM(prompt) function.
 */
export async function generateQuestions(generate, prompt, count) {
  const quality = QUALITY_RULES + '\n\n';
  try {
    return parseAndClampQuestions(await generate(quality + prompt), count);
  } catch {
    const strict = quality + 'Output ONLY a raw JSON array — no prose, no explanations, no code fences, no language tags.\n\n' + prompt;
    return parseAndClampQuestions(await generate(strict), count);
  }
}
