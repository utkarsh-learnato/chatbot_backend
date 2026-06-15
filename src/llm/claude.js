/**
 * Claude tool-use wrapper.
 *
 * Exposes a single method:
 *   createMessage({ messages, tools, system }) → { stopReason, content, toolCalls }
 *
 * Normalises Claude's content-block format into the unified shape that
 * agent/loop.js expects, hiding all SDK specifics from the loop.
 */

import Anthropic from '@anthropic-ai/sdk';
import { config } from '../config.js';

const client = new Anthropic({ apiKey: config.anthropicApiKey });

/**
 * Convert our tool schemas (input_schema shape) into Claude's expected format.
 * Claude uses { name, description, input_schema } — same as our internal shape.
 */
function toClaudeTools(tools) {
  return tools.map(({ name, description, input_schema }) => ({
    name,
    description,
    input_schema,
  }));
}

/**
 * createMessage — sends one turn to Claude and normalises the response.
 *
 * @param {object} opts
 * @param {Array}  opts.messages  - Conversation history in OpenAI/Anthropic message format
 * @param {Array}  opts.tools     - Tool schema array from registry.getToolSchemas()
 * @param {string} opts.system    - System prompt
 * @returns {{ stopReason: string, content: Array, toolCalls: Array }}
 *   stopReason: "end_turn" | "tool_use" | "max_tokens"
 *   content:    raw content blocks (for appending to history)
 *   toolCalls:  [{ id, name, input }] — populated when stopReason === "tool_use"
 */
function stripExtraFields(messages) {
  return messages.map((msg) => {
    if (!Array.isArray(msg.content)) return msg;
    const content = msg.content.map((block) => {
      if (block.type !== 'tool_result') return block;
      // Claude rejects unknown fields on tool_result blocks — strip tool_name
      const { tool_name, ...rest } = block;
      return rest;
    });
    return { ...msg, content };
  });
}

export async function createMessage({ messages, tools, system }) {
  const claudeTools = toClaudeTools(tools);
  // Prompt caching: mark system prompt and tool schemas as cacheable.
  // Cached tokens cost 10% of normal input price; cache TTL is 5 minutes.
  if (claudeTools.length > 0) {
    claudeTools[claudeTools.length - 1] = {
      ...claudeTools[claudeTools.length - 1],
      cache_control: { type: 'ephemeral' },
    };
  }
  const params = {
    model:    config.claudeModel,
    max_tokens: 2048,
    messages: stripExtraFields(messages),
  };
  // Claude rejects tools: [] — only include when tools are present
  if (claudeTools.length > 0) params.tools = claudeTools;
  // Claude rejects an empty system block — only include when system is non-empty
  if (system && system.trim()) {
    params.system = [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }];
  }

  const response = await client.messages.create(params);

  const toolCalls = response.content
    .filter((block) => block.type === 'tool_use')
    .map((block) => ({
      id:    block.id,
      name:  block.name,
      input: block.input,
    }));

  return {
    stopReason: response.stop_reason,  // "end_turn" | "tool_use" | "max_tokens"
    content:    response.content,       // raw blocks, appended to history as-is
    toolCalls,
    usage: {
      inputTokens:  response.usage?.input_tokens  ?? 0,
      outputTokens: response.usage?.output_tokens ?? 0,
    },
  };
}
