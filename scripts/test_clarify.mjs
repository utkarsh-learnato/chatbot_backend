/**
 * Verifies the per-feature clarifying flow:
 *   A. VAGUE "create a poll" → agent asks ask_clarifying_questions with the canonical
 *      Figma questions (What is the poll about? / How many questions? / Duration), no build.
 *   B. SPECIFIC "create a poll about teamwork with 3 questions" → agent builds directly
 *      (no clarifying card). Cleans up the created poll.
 *
 * Usage: node scripts/test_clarify.mjs
 */
import 'dotenv/config';
import { userTokenStore } from '../src/userContext.js';
import { runHybridAgent } from '../src/agent/loop.js';
import { delete_poll } from '../src/tools/pollTools.js';
import { CLARIFYING_FLOWS } from '../src/agent/clarifyingFlows.js';

const TOKEN = process.env.LMS_API_AUTH_TOKEN;
let fail = 0;
const ok  = (n) => console.log(`  ✅ ${n}`);
const bad = (n) => { console.log(`  ❌ ${n}`); fail++; };
const stepTool = (steps, name) => (steps || []).find((s) => s.tool === name);

await userTokenStore.run({ token: TOKEN, model: 'gemini', sessionId: 'clarify-test' }, async () => {
  // ── A. Vague → should ASK ──
  console.log('\nA. Vague "I want to create a poll template" → expect clarifying card');
  try {
    const r = await runHybridAgent({ sessionId: 'clarify-A', userMessage: 'I want to create a poll template', history: [], model: 'gemini' });
    const ask = stepTool(r.steps, 'ask_clarifying_questions');
    const built = stepTool(r.steps, 'create_poll_skill');
    if (!ask) bad('did NOT call ask_clarifying_questions');
    else {
      ok('called ask_clarifying_questions');
      const qs = (ask.output?.clarifying?.questions || ask.input?.questions || []).map((q) => q.question || '');
      const wantFirst = CLARIFYING_FLOWS.poll.questions[0].question; // "What is the poll about?"
      qs.some((q) => q.toLowerCase().includes('about')) ? ok(`asked canonical Q1 (${wantFirst})`) : bad(`Q1 not canonical: ${JSON.stringify(qs)}`);
    }
    built ? bad('built a poll instead of asking') : ok('did NOT build (correct — waited for answers)');
  } catch (e) { bad(`vague case threw: ${e.lmsMessage || e.message}`); }

  // ── B. Specific → should BUILD ──
  console.log('\nB. Specific "create a poll about teamwork with 3 questions" → expect direct build');
  let pollId = null;
  try {
    const r = await runHybridAgent({ sessionId: 'clarify-B', userMessage: 'create a poll about teamwork with 3 questions', history: [], model: 'gemini' });
    const built = stepTool(r.steps, 'create_poll_skill');
    const asked = stepTool(r.steps, 'ask_clarifying_questions');
    pollId = built?.output?.poll_id;
    built && pollId ? ok(`built poll directly (id=${pollId})`) : bad('did NOT build a poll');
    asked ? bad('asked clarifying questions despite a clear topic') : ok('did NOT ask (correct — topic was given)');
  } catch (e) { bad(`specific case threw: ${e.lmsMessage || e.message}`); }
  finally { if (pollId) { try { await delete_poll.execute({ poll_id: pollId }); console.log(`  🧹 deleted poll ${pollId}`); } catch {} } }
});

console.log(fail === 0 ? '\n🎉 CLARIFY TEST PASSED\n' : `\n⛔ ${fail} check(s) failed\n`);
process.exit(fail === 0 ? 0 : 1);
