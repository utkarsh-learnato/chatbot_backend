/**
 * ReAct agent loop — model-agnostic.
 *
 * Token optimizations applied:
 *  - History capped at MAX_HISTORY_MESSAGES to avoid unbounded context growth
 *  - Large tool outputs are summarized before appending to history
 */

import { getLLM }          from '../llm/index.js';
import { getToolSchemas, executeTool } from '../tools/registry.js';
import { selectTools }     from './toolRouter.js';
import { buildSystemPrompt } from './systemPrompt.js';
import { getUpload } from '../uploadStore.js';
import { config }          from '../config.js';

// Tools that CHANGE the LMS (create/modify/delete). In Plan mode these are blocked
// at execution time so a plan can never accidentally build anything.
const MUTATING_TOOL_RE = /^(create|add|update|set|submit|save|attach|delete|publish|remove|auto_create)_/;

const MAX_HISTORY_MESSAGES = 8;  // keep last N assistant+user message pairs
const MAX_TOOL_OUTPUT_CHARS = 5000; // truncate large tool results before adding to history
// 5000 chars ≈ 8–10 quiz questions at full content; prevents double-generate on 5-question requests

/**
 * Summarize a tool output to avoid bloating message history.
 * Keeps IDs and names, drops bulky arrays.
 */
function summarizeLargeOutput(output) {
  const str = JSON.stringify(output);
  if (str.length <= MAX_TOOL_OUTPUT_CHARS) return str; 

  // For list-type results, keep first 3 items
  if (output && typeof output === 'object') {
    const key = Object.keys(output).find((k) => Array.isArray(output[k]));
    if (key && Array.isArray(output[key]) && output[key].length > 3) {
      const trimmed = { ...output };
      trimmed[key] = output[key].slice(0, 3);
      trimmed._truncated = `(showing 3 of ${output[key].length} items)`;
      return JSON.stringify(trimmed);
    }
  }

  return str.slice(0, MAX_TOOL_OUTPUT_CHARS) + '...[truncated]';
}

// Matches internal history placeholders that Gemini sometimes imitates and emits
// as its actual reply, e.g. "[Called: create_poll_skill]" or
// "[Result of create_survey_skill: {...}]". See llm/gemini.js toGeminiHistory.
const LEAKED_PLACEHOLDER_RE = /^\s*\[(?:called|result of|tool result|function result|functionresponse)\b/i;

/**
 * Produce the user-facing reply, guarding against the model returning an empty
 * string or echoing an internal placeholder. In those cases we fall back to the
 * last successful tool's own (already user-friendly) `message`, or the last
 * tool error, so the user never sees "[Called: create_poll_skill]".
 */
function finalizeReply(reply, steps) {
  // If the final tool call ended in an error, surface that message VERBATIM.
  // The skills return uniform validation messages (e.g. "Please provide the
  // number of questions as a positive whole number (1 or more).") — relaying
  // them unchanged keeps the wording identical everywhere, instead of letting
  // the model paraphrase it differently each time.
  for (let i = steps.length - 1; i >= 0; i--) {
    const out = steps[i]?.output;
    if (!out) continue;
    if (typeof out.error === 'string' && out.error.trim()) return out.error;
    break; // last tool succeeded — fall through to normal reply handling
  }

  const text = typeof reply === 'string' ? reply.trim() : '';
  if (text && !LEAKED_PLACEHOLDER_RE.test(text)) return reply;

  // Empty / leaked-placeholder reply → fall back to the last successful tool's message.
  for (let i = steps.length - 1; i >= 0; i--) {
    const out = steps[i]?.output;
    if (out && !out.error && typeof out.message === 'string' && out.message.trim()) {
      return out.message;
    }
  }
  // No tool ran (the model emitted a placeholder instead of calling the tool) —
  // never surface the placeholder; ask the user to retry.
  if (text && LEAKED_PLACEHOLDER_RE.test(text)) {
    return "Sorry, I couldn't complete that — could you rephrase your request?";
  }
  return text || 'Done.';
}

/**
 * Cap history to the last N messages, preserving tool_use/tool_result pairs.
 * Never splits a tool_use from its corresponding tool_result.
 */
function capHistory(history) {
  if (history.length <= MAX_HISTORY_MESSAGES) return history;

  // Walk backwards from end and collect up to MAX_HISTORY_MESSAGES messages
  // but ensure we don't orphan a tool_use block
  const kept = history.slice(-MAX_HISTORY_MESSAGES);

  // Walk forward from the start, dropping any orphaned tool_use/tool_result pairs
  // that lost their counterpart when the window was sliced.
  let trimmed = kept;
  // Drop leading orphaned tool_result (user role) — its tool_use was cut off
  if (trimmed.length > 0) {
    const first = trimmed[0];
    if (first.role === 'user' && Array.isArray(first.content) &&
        first.content[0]?.type === 'tool_result') {
      trimmed = trimmed.slice(1);
    }
  }
  // Drop leading orphaned tool_use (assistant role) — now exposed after above drop
  if (trimmed.length > 0) {
    const first = trimmed[0];
    if (first.role === 'assistant' && Array.isArray(first.content) &&
        first.content[0]?.type === 'tool_use') {
      trimmed = trimmed.slice(1);
    }
  }

  // Drop trailing orphaned tool_use (assistant) — its tool_result was pushed out by the window.
  // Use .some() not content[0] — Claude often prepends a text block before tool_use.
  if (trimmed.length > 0) {
    const last = trimmed[trimmed.length - 1];
    if (last.role === 'assistant' && Array.isArray(last.content) &&
        last.content.some((b) => b.type === 'tool_use')) {
      trimmed = trimmed.slice(0, -1);
    }
  }

  return trimmed;
}

export async function runAgentLoop({ sessionId, userMessage, history, model, bypassRouter = false, planMode = false, templateContext = null }) {
  const llm = getLLM(model);
  const allSchemas = getToolSchemas();
  let { tools, intents, stats } = bypassRouter
    ? { tools: allSchemas, intents: ['*bypass*'], stats: { selected: allSchemas.length, total: allSchemas.length }, filtered: false }
    : selectTools(userMessage, allSchemas);

  // PLANNING MODE: strip every mutating tool from the offered set (so the model
  // isn't nudged to build). NOTE: this isn't enough on its own — the act phase
  // also HARD-BLOCKS mutating tools at execution time (see MUTATING_TOOL_RE below),
  // because executeTool() would otherwise run any registered tool by name even if
  // the model "hallucinates" a call to one we didn't offer.
  if (planMode) {
    tools = tools.filter((t) => !MUTATING_TOOL_RE.test(t.name));
    stats = { selected: tools.length, total: allSchemas.length };
  }

  // System prompt is built per turn from the detected intents (injects matching
  // skill cards). When a file is attached, pass its name + a content snippet so the
  // prompt tells the model to ground in it AND gives it concrete material to derive
  // a title/topic — otherwise Gemini stalls by asking the user for a title.
  const up = getUpload(sessionId);
  const uploadInfo = up
    ? { filename: up.filename, snippet: String(up.text || '').slice(0, 500) }
    : null;
  const systemPrompt = buildSystemPrompt(intents, uploadInfo, templateContext, planMode);

  // Cap history before building messages
  const cappedHistory = capHistory(history);

  const messages = [
    ...cappedHistory,
    { role: 'user', content: userMessage },
  ];

  console.log(JSON.stringify({
    ts: new Date().toISOString(),
    sessionId,
    phase: 'route',
    intents,
    skillMode: 'code',
    toolsSelected: stats?.selected ?? tools.length,
    toolsTotal:    stats?.total    ?? tools.length,
    historyLength: cappedHistory.length,
  }));

  const steps = [];
  let stepNumber = 0;
  let totalInputTokens  = 0;
  let totalOutputTokens = 0;
  let _llmSession       = null;  // Gemini: reuse chat session across steps in this turn

  while (stepNumber < config.maxAgentSteps) {
    stepNumber++;

    log(sessionId, stepNumber, 'think', null, null, null, 'Calling LLM');

    const { stopReason, content, toolCalls, usage, _llmSession: nextSession } = await llm.createMessage({
      messages,
      tools,
      system: systemPrompt,
      _llmSession,
    });
    _llmSession = nextSession ?? null;

    totalInputTokens  += usage?.inputTokens  ?? 0;
    totalOutputTokens += usage?.outputTokens ?? 0;

    messages.push({ role: 'assistant', content });

    if (stopReason === 'end_turn' || stopReason === 'stop') {
      const textBlock = Array.isArray(content)
        ? content.find((b) => b.type === 'text')
        : null;
      const reply = textBlock?.text ?? (typeof content === 'string' ? content : '');

      log(sessionId, stepNumber, 'end', null, null, null, 'end_turn reached');
      return {
        reply: finalizeReply(reply, steps),
        steps,
        updatedHistory: messages,
        usage: { inputTokens: totalInputTokens, outputTokens: totalOutputTokens },
      };
    }

    if (stopReason !== 'tool_use' || toolCalls.length === 0) {
      const textBlock = Array.isArray(content)
        ? content.find((b) => b.type === 'text')
        : null;
      const reply = textBlock?.text ?? 'Task complete.';
      return {
        reply: finalizeReply(reply, steps),
        steps,
        updatedHistory: messages,
        usage: { inputTokens: totalInputTokens, outputTokens: totalOutputTokens },
      };
    }

    // Execute tool calls (parallel for Claude, serial for Gemini)
    const toolResults = await Promise.all(
      toolCalls.map(async ({ id, name, input }) => {
        const start = Date.now();
        log(sessionId, stepNumber, 'act', name, input, null, planMode && MUTATING_TOOL_RE.test(name) ? 'BLOCKED (plan mode)' : 'executing');

        // Plan mode: never run a mutating tool, even if the model insists on calling it.
        const output = (planMode && MUTATING_TOOL_RE.test(name))
          ? { error: `"${name}" is unavailable in Planning mode. Produce the PLAN instead and tell the user to switch to Execute to build it.`, recoverable: true }
          : await executeTool(name, input);
        const durationMs = Date.now() - start;

        const status = output.error ? 'error' : 'ok';
        log(sessionId, stepNumber, 'observe', name, input, output, `${status} in ${durationMs}ms`);

        steps.push({ tool: name, input, output, durationMs });

        return { id, name, output };
      })
    );

    // Append tool results — summarize large outputs to save tokens
    const toolResultBlocks = toolResults.map(({ id, name, output }) => ({
      type:        'tool_result',
      tool_use_id: id,
      tool_name:   name,
      content:     summarizeLargeOutput(output),
    }));

    messages.push({ role: 'user', content: toolResultBlocks });
  }

  // Clean up orphaned tool_use on the abort path so saved history starts clean next turn
  const abortLast = messages[messages.length - 1];
  if (abortLast?.role === 'assistant' && Array.isArray(abortLast.content) &&
      abortLast.content.some((b) => b.type === 'tool_use')) {
    messages.pop();
  }

  log(sessionId, stepNumber, 'abort', null, null, null, `Exceeded MAX_AGENT_STEPS (${config.maxAgentSteps})`);
  return {
    reply: `I've reached the maximum number of steps (${config.maxAgentSteps}). Please try a smaller request.`,
    steps,
    updatedHistory: messages,
    usage: { inputTokens: totalInputTokens, outputTokens: totalOutputTokens },
  };
}

function log(sessionId, stepNumber, phase, toolName, input, output, note) {
  const entry = {
    ts: new Date().toISOString(),
    sessionId,
    stepNumber,
    phase,
    toolName,
    note,
  };
  if (input  !== null) entry.input  = input;
  if (output !== null) entry.output = output;
  console.log(JSON.stringify(entry));
}

/**
 * Agent entry point used by the routes. Runs the request through the code-skill
 * path (the only path). Kept as a thin wrapper so callers don't change.
 */
export async function runHybridAgent(opts) {
  const result = await runAgentLoop(opts);
  result.skillMode = 'code';
  return result;
}
