/**
 * Shared LLM generation helper for all create_*_skill skills.
 *
 * Every skill used to define its own bare `generateWithLLM`; only poll had the
 * retry-on-transient-error logic added during testing. This centralizes that
 * resilient version so ALL skills get the same behavior:
 *   - one model call (active model from userContext)
 *   - retry up to 2× on 429 / 503 / overload / rate-limit / quota (0.5s, 1s backoff)
 * so concurrent creates don't fail under burst load.
 */

import { getLLM } from '../llm/index.js';
import { getActiveModel } from '../userContext.js';

export async function generateWithLLM(prompt) {
  for (let attempt = 0; ; attempt++) {
    try {
      const llm = getLLM(getActiveModel());
      const { content } = await llm.createMessage({
        messages: [{ role: 'user', content: prompt }],
        tools: [], system: '',
      });
      return content.find((b) => b.type === 'text')?.text ?? '';
    } catch (err) {
      const status = err?.status ?? err?.response?.status;
      const transient = status === 429 || status === 503 ||
        /rate.?limit|overloaded|quota|temporarily|unavailable/i.test(String(err?.message || ''));
      if (transient && attempt < 2) {
        await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
        continue;
      }
      throw err;
    }
  }
}
