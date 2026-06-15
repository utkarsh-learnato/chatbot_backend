/**
 * Gemini function-calling wrapper.
 *
 * Exposes the same interface as llm/claude.js:
 *   createMessage({ messages, tools, system }) → { stopReason, content, toolCalls }
 *
 * Key differences from Claude handled here:
 *  - Gemini uses "parts" not "content blocks"
 *  - Gemini is single-tool-per-turn (agent/loop.js handles parallel via Claude)
 *  - Gemini uses "functionDeclarations" instead of tool_use blocks
 *  - History format: { role: "user"|"model", parts: [{ text }] }
 *  - System instruction is a separate field, not a message
 */

import { GoogleGenerativeAI } from '@google/generative-ai';
import { config } from '../config.js';

const genai = new GoogleGenerativeAI(config.geminiApiKey);

/**
 * Convert input_schema (JSON Schema) to Gemini's FunctionDeclaration parameters format.
 * Gemini accepts a subset of JSON Schema — we pass through as-is; it handles most cases.
 */
function toGeminiTools(tools) {
  return [
    {
      functionDeclarations: tools.map(({ name, description, input_schema }) => ({
        name,
        description,
        parameters: input_schema,
      })),
    },
  ];
}

/**
 * Convert our unified message history to Gemini's format.
 * Our history uses { role: "user"|"assistant", content: string|Array }.
 * Gemini needs { role: "user"|"model", parts: [{ text }|{ functionCall }|{ functionResponse }] }.
 */
function toGeminiHistory(messages) {
  // Gemini requires history to START with a real 'user' text turn. Tool-result
  // messages also carry our internal role 'user', so skip those when finding the
  // start (a leading functionResponse turn — role 'function' — would be invalid).
  const isToolResult = (m) => Array.isArray(m.content) && m.content.some((b) => b.type === 'tool_result');
  const startIdx = messages.findIndex((m) => m.role === 'user' && !isToolResult(m));
  const safeMessages = startIdx > 0 ? messages.slice(startIdx) : messages;
  const history = safeMessages.map((msg) => {
    const baseRole = msg.role === 'assistant' ? 'model' : 'user';

    if (typeof msg.content === 'string') {
      return { role: baseRole, parts: [{ text: msg.content }] };
    }

    // Claude-style content blocks from prior turns
    if (Array.isArray(msg.content)) {
      const parts = [];
      for (const block of msg.content) {
        if (block.type === 'text') {
          parts.push({ text: block.text });
        } else if (block.type === 'tool_use') {
          // Native functionCall (NOT text). Rendering this as a "[Called: ...]"
          // string made Gemini imitate the placeholder as a reply — or worse, emit
          // it INSTEAD of actually calling the tool on later turns. Keeping it as a
          // real functionCall removes anything for the model to copy.
          parts.push({ functionCall: { name: block.name, args: block.input ?? {} } });
        } else if (block.type === 'tool_result') {
          // Native functionResponse paired with the functionCall above. Gemini
          // requires the response to be an object.
          let response;
          try { response = JSON.parse(block.content); }
          catch { response = { result: String(block.content) }; }
          if (response === null || typeof response !== 'object' || Array.isArray(response)) {
            response = { result: response };
          }
          parts.push({ functionResponse: { name: block.tool_name ?? 'tool', response } });
        }
      }
      const safeParts = parts.length ? parts : [{ text: '' }];
      // A functionResponse turn must use role 'function' (Gemini SDK rule), not 'user'.
      const role = safeParts.some((p) => p.functionResponse) ? 'function' : baseRole;
      return { role, parts: safeParts };
    }

    return { role: baseRole, parts: [{ text: String(msg.content) }] };
  });

  // Gemini hard rule: the first content MUST be role 'user'. After history
  // capping, a long tool-heavy turn can leave the window starting on a
  // functionResponse ('function') or functionCall ('model') turn — which throws
  // "First content should be with role 'user', got function". Drop any such
  // leading orphan turns until the history begins on a real user turn.
  while (history.length && history[0].role !== 'user') history.shift();
  return history;
}

/**
 * createMessage — sends one turn to Gemini and normalises the response.
 *
 * Accepts an optional _llmSession (ChatSession) to reuse across steps within
 * one agent turn. Without this, each call creates a fresh startChat from text
 * history, which breaks the functionCall→functionResponse pairing Gemini requires.
 * The loop passes the session back via the returned _llmSession field.
 */
export async function createMessage({ messages, tools, system, _llmSession }) {
  const lastMsg = messages[messages.length - 1];

  let chat = _llmSession ?? null;

  if (!chat) {
    // First step of this agent turn — build a new session from prior history
    const model = genai.getGenerativeModel({
      model: config.geminiModel,
      systemInstruction: system,
      tools: toGeminiTools(tools),
      generationConfig: {
        maxOutputTokens: 8192,
        thinkingConfig: { thinkingBudget: 0 },
      },
    });
    const history = toGeminiHistory(messages.slice(0, -1));
    chat = model.startChat({ history });
  }

  // Build the sendMessage payload.
  // Tool results → functionResponse (session already has the matching functionCall).
  // Text → plain string.
  let sendContent;
  if (Array.isArray(lastMsg.content)) {
    const toolResultBlocks = lastMsg.content.filter((b) => b.type === 'tool_result');
    if (toolResultBlocks.length > 0) {
      sendContent = toolResultBlocks.map((block) => {
        let responseData;
        try { responseData = JSON.parse(block.content); } catch { responseData = { result: block.content }; }
        return {
          functionResponse: {
            name: block.tool_name ?? block.tool_use_id ?? 'unknown',
            response: responseData,
          },
        };
      });
    } else {
      sendContent = lastMsg.content.find((b) => b.type === 'text')?.text ?? '';
    }
  } else {
    sendContent = typeof lastMsg.content === 'string' ? lastMsg.content : '';
  }

  // Retry up to 2 times on transient fetch failures (network blip, DNS, etc.)
  let result;
  for (let attempt = 0; attempt <= 2; attempt++) {
    try {
      result = await chat.sendMessage(sendContent);
      break;
    } catch (err) {
      const isNetworkErr = err.message?.toLowerCase().includes('fetch failed') ||
                           err.message?.toLowerCase().includes('network');
      if (isNetworkErr && attempt < 2) {
        await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
        continue;
      }
      throw err;
    }
  }
  const resp   = result.response;

  const candidate  = resp.candidates?.[0];
  const finishReason = candidate?.finishReason ?? 'STOP';
  const parts      = candidate?.content?.parts ?? [];

  // Check for function call
  const functionCallPart = parts.find((p) => p.functionCall);

  let stopReason;
  let toolCalls = [];
  let content;

  if (functionCallPart) {
    stopReason = 'tool_use';
    const fc = functionCallPart.functionCall;
    // Gemini returns a single function call per turn
    toolCalls = [{ id: `gemini-call-${Date.now()}`, name: fc.name, input: fc.args ?? {} }];
    // Normalise content to a Claude-like block array for history consistency
    content = [{ type: 'tool_use', id: toolCalls[0].id, name: fc.name, input: fc.args ?? {} }];
  } else {
    stopReason = finishReason === 'STOP' ? 'end_turn' : finishReason.toLowerCase();
    const text = parts.map((p) => p.text ?? '').join('');
    content = [{ type: 'text', text }];
  }

  const usageMeta = resp.usageMetadata;
  return {
    stopReason,
    content,
    toolCalls,
    usage: {
      inputTokens:  usageMeta?.promptTokenCount     ?? 0,
      outputTokens: usageMeta?.candidatesTokenCount ?? 0,
    },
    _llmSession: chat,  // pass session back so loop can reuse it for next step
  };
}
