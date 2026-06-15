/**
 * Session store — Redis-backed with automatic in-memory fallback.
 * Key schema: session:<sessionId>:messages  →  JSON array, TTL = SESSION_TTL_SECONDS
 */

import redis, { isRedisAvailable } from '../redis.js';
import { config } from '../config.js';

const TTL    = config.sessionTtlSeconds;
const PREFIX = 'session:';

// In-memory fallback (used when Redis is unreachable)
const _mem = new Map();

export async function getMessages(sessionId) {
  if (isRedisAvailable()) {
    try {
      const raw = await redis.get(`${PREFIX}${sessionId}:messages`);
      if (!raw) return [];
      return JSON.parse(raw);
    } catch { /* fall through */ }
  }
  return _mem.get(sessionId)?.messages ?? [];
}

export async function setMessages(sessionId, messages) {
  if (isRedisAvailable()) {
    try {
      await redis.set(`${PREFIX}${sessionId}:messages`, JSON.stringify(messages), 'EX', TTL);
      return;
    } catch { /* fall through */ }
  }
  _mem.set(sessionId, { messages, updatedAt: Date.now() });
}

export async function clearSession(sessionId) {
  _mem.delete(sessionId);
  if (isRedisAvailable()) {
    try { await redis.del(`${PREFIX}${sessionId}:messages`); } catch { /* ignore */ }
  }
}

export async function listSessions() {
  if (isRedisAvailable()) {
    try {
      const keys = await redis.keys(`${PREFIX}*:messages`);
      return keys.map((k) => k.slice(PREFIX.length, -':messages'.length));
    } catch { /* fall through */ }
  }
  return Array.from(_mem.keys());
}
