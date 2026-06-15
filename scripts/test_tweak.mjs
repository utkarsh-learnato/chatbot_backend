/**
 * Live test for the edit-in-place TWEAK mechanism (POST /api/ai/tweak core).
 *
 * Creates a poll with a known question, then runs the SAME logic the /ai/tweak route
 * runs (fetch current content → agent edits in place via update_ tools), and verifies
 * the question text actually changed on the LMS — without creating a second poll.
 * Cleans up afterwards.
 *
 * Usage: node scripts/test_tweak.mjs
 */
import 'dotenv/config';
import { userTokenStore } from '../src/userContext.js';
import { executeTool } from '../src/tools/registry.js';
import { runHybridAgent } from '../src/agent/loop.js';
import {
  create_poll, set_poll_title, add_poll_question, submit_poll, get_poll, delete_poll,
} from '../src/tools/pollTools.js';

const TOKEN = process.env.LMS_API_AUTH_TOKEN;
let fail = 0, pollId = null;
const ok  = (n) => console.log(`  ✅ ${n}`);
const bad = (n) => { console.log(`  ❌ ${n}`); fail++; };

const firstQuestionText = (poll) => {
  const qs = poll?.pollQuestions ?? poll?.questions ?? poll?.data?.pollQuestions ?? [];
  const q = Array.isArray(qs) ? qs[0] : null;
  return q?.question ?? q?.title ?? null;
};

await userTokenStore.run({ token: TOKEN, model: 'gemini', sessionId: 'tweak-test' }, async () => {
  try {
    console.log('\n1. Create a poll with one known question …');
    pollId = (await create_poll.execute({})).poll_id;
    await set_poll_title.execute({ poll_id: pollId, title: 'TWEAK TEST — delete me' });
    await add_poll_question.execute({
      poll_id: pollId, question_type_name: 'SINGLE_SELECT',
      questionData: { title: 'What is your favorite color?', options: [{ text: 'Red' }, { text: 'Blue' }] },
      skipCapCheck: true,
    });
    await submit_poll.execute({ poll_id: pollId });
    const before = firstQuestionText((await get_poll.execute({ poll_id: pollId })).poll);
    ok(`created poll ${pollId} — Q1 before: "${before}"`);

    console.log('\n2. Run the tweak (edit-in-place via agent) …');
    const cfg = { getTool: 'get_poll', idArg: 'poll_id', label: 'poll' };
    const cur = await executeTool(cfg.getTool, { [cfg.idArg]: pollId });
    const snippet = JSON.stringify(cur).slice(0, 3000);
    const userMessage =
      `TWEAK an existing ${cfg.label}. It ALREADY EXISTS (id: "${pollId}"). Apply the requested change ` +
      `IN PLACE using the update_/set_ tools for this ${cfg.label}. Do NOT create a new ${cfg.label}; ` +
      `do NOT call any create_*_skill or auto_create_* tool.\n\n` +
      `Current ${cfg.label} (reference):\n"""\n${snippet}\n"""\n\n` +
      `Requested change: change question 1 to "What is your favorite season?" with options Summer and Winter.\n\n` +
      `After applying it, reply with a one-line summary of exactly what changed.`;

    const result = await runHybridAgent({
      sessionId: 'tweak-test', userMessage, history: [], model: 'gemini',
      templateContext: [{ type: 'poll', id: pollId, title: '' }],
    });
    console.log(`     agent: "${(result.reply || '').slice(0, 160)}"`);
    const usedCreate = (result.steps || []).some(s => /create_poll_skill|auto_create/.test(s.tool || ''));
    usedCreate ? bad('agent CREATED a new poll (should have edited in place)') : ok('no create_*_skill called (edited in place)');

    console.log('\n3. Verify the change on the LMS …');
    const after = firstQuestionText((await get_poll.execute({ poll_id: pollId })).poll);
    console.log(`     Q1 after: "${after}"`);
    if (after && /season/i.test(after)) ok('question text was updated in place');
    else bad(`question not updated (still "${after}")`);
  } catch (e) {
    bad(`threw: ${e.lmsMessage || e.message}`);
  } finally {
    if (pollId) { try { await delete_poll.execute({ poll_id: pollId }); console.log(`\n🧹 deleted poll ${pollId}`); } catch {} }
  }
});

console.log(fail === 0 ? '\n🎉 TWEAK TEST PASSED\n' : `\n⛔ ${fail} check(s) failed\n`);
process.exit(fail === 0 ? 0 : 1);
