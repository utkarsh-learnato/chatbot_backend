/**
 * Token budget store — Redis-backed with automatic in-memory fallback.
 *
 * Key schema:
 *   budget:<userId>:used   →  integer (tokens consumed)
 *   budget:<userId>:total  →  integer (allocated budget)
 *
 * Pricing (per token):
 *   claude-sonnet-4-6  input $3/1M  output $15/1M
 *   gemini-2.5-flash   input $0.075/1M  output $0.30/1M
 */

import redis, { isRedisAvailable } from '../redis.js';
import { config } from '../config.js';

const PRICING = {
  claude: { input: 3 / 1_000_000, output: 15 / 1_000_000 },
  gemini: { input: 0.075 / 1_000_000, output: 0.30 / 1_000_000 },
};

// In-memory fallback store: userId → { budget, used }
const _mem = new Map();

function _memEntry(userId) {
  if (!_mem.has(userId)) _mem.set(userId, { budget: config.defaultTokenBudget, used: 0 });
  return _mem.get(userId);
}

// ── Redis helpers ────────────────────────────────────────────────────────────

async function redisGetUsed(userId) {
  const v = await redis.get(`budget:${userId}:used`);
  return v !== null ? parseInt(v, 10) : 0;
}

async function redisGetTotal(userId) {
  const key = `budget:${userId}:total`;
  const v   = await redis.get(key);
  if (v !== null) return parseInt(v, 10);
  await redis.set(key, config.defaultTokenBudget);
  return config.defaultTokenBudget;
}

// ── Public API ───────────────────────────────────────────────────────────────

export async function hasBudget(userId) {
  if (isRedisAvailable()) {
    try {
      const [used, total] = await Promise.all([redisGetUsed(userId), redisGetTotal(userId)]);
      return used < total;
    } catch { /* fall through */ }
  }
  const e = _memEntry(userId);
  return e.used < e.budget;
}

export async function deductTokens(userId, tokens) {
  if (isRedisAvailable()) {
    try {
      const [used, total] = await Promise.all([
        redis.incrby(`budget:${userId}:used`, tokens),
        redisGetTotal(userId),
      ]);
      return { used, budget: total, remaining: Math.max(0, total - used) };
    } catch { /* fall through */ }
  }
  const e = _memEntry(userId);
  e.used += tokens;
  return { used: e.used, budget: e.budget, remaining: Math.max(0, e.budget - e.used) };
}

export async function getBudgetStatus(userId) {
  if (isRedisAvailable()) {
    try {
      const [used, total] = await Promise.all([redisGetUsed(userId), redisGetTotal(userId)]);
      return { used, budget: total, remaining: Math.max(0, total - used), exhausted: used >= total };
    } catch { /* fall through */ }
  }
  const e = _memEntry(userId);
  return { used: e.used, budget: e.budget, remaining: Math.max(0, e.budget - e.used), exhausted: e.used >= e.budget };
}

export async function setUserBudget(userId, tokens) {
  if (isRedisAvailable()) {
    try { await redis.set(`budget:${userId}:total`, tokens); return; } catch { /* fall through */ }
  }
  _memEntry(userId).budget = tokens;
}

export async function resetUserUsage(userId) {
  if (isRedisAvailable()) {
    try { await redis.set(`budget:${userId}:used`, 0); return; } catch { /* fall through */ }
  }
  _memEntry(userId).used = 0;
}

export function calcCost(model, inputTokens, outputTokens) {
  const rates = PRICING[model] ?? PRICING.claude;
  return rates.input * inputTokens + rates.output * outputTokens;
}
