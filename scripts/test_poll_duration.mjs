/**
 * Live test for the NEW poll-duration path (set_poll_settings → PUT /api/poll/settings).
 *
 * Exercises the tools directly against the real LMS (uses LMS_API_AUTH_TOKEN from .env),
 * so it does NOT burn LLM tokens. Creates a poll WITH a duration, reads it back to confirm
 * the duration round-trips, then deletes the poll to clean up.
 *
 * Usage: node scripts/test_poll_duration.mjs
 */
import 'dotenv/config';
import {
  create_poll, set_poll_title, add_poll_question,
  submit_poll, set_poll_settings, get_poll, delete_poll,
} from '../src/tools/pollTools.js';

const DURATION_SECONDS = 120; // "2 mins" from the Figma flow
let pollId = null;
let failed = false;
const log = (s) => console.log(s);

// Pull a duration-ish value out of the poll detail regardless of exact key.
function findDuration(poll) {
  for (const k of ['duration', 'durationInSeconds', 'durationSeconds', 'timeLimit', 'time']) {
    if (poll && poll[k] != null) return { key: k, value: poll[k] };
  }
  if (poll?.settings && poll.settings.duration != null) return { key: 'settings.duration', value: poll.settings.duration };
  return null;
}

try {
  log('\n🔬 Poll duration live test\n');

  log('1. create_poll …');
  const c = await create_poll.execute({});
  pollId = c.poll_id;
  log(`   ✅ poll_id = ${pollId}`);

  log('2. set_poll_title …');
  await set_poll_title.execute({ poll_id: pollId, title: 'DURATION TEST — safe to delete' });
  log('   ✅ title set');

  log('3. add_poll_question ×1 (single select) …');
  const q = await add_poll_question.execute({
    poll_id: pollId,
    question_type_name: 'SINGLE_SELECT',
    questionData: { title: 'Which do you prefer?', options: [{ text: 'Option A' }, { text: 'Option B' }] },
    skipCapCheck: true,
  });
  if (q?.error || !q?.question_id) throw new Error('add_poll_question failed: ' + JSON.stringify(q));
  log(`   ✅ question_id = ${q.question_id}`);

  log('4. submit_poll …');
  await submit_poll.execute({ poll_id: pollId });
  log('   ✅ submitted');

  log(`5. set_poll_settings { duration: ${DURATION_SECONDS} } …`);
  const s = await set_poll_settings.execute({ poll_id: pollId, duration: DURATION_SECONDS, shuffle: false });
  log(`   ✅ returned duration_seconds = ${s.duration_seconds}`);

  log('6. get_poll → read back …');
  const g = await get_poll.execute({ poll_id: pollId });
  const found = findDuration(g.poll);
  if (!found) {
    log('   ⚠️  No duration field found on the poll detail. Top-level keys:');
    log('       ' + Object.keys(g.poll || {}).join(', '));
    failed = true;
  } else if (Number(found.value) === DURATION_SECONDS) {
    log(`   ✅ duration round-tripped: ${found.key} = ${found.value}`);
  } else {
    log(`   ❌ duration mismatch: ${found.key} = ${found.value} (expected ${DURATION_SECONDS})`);
    failed = true;
  }
} catch (e) {
  failed = true;
  const st = e.response?.status;
  log(`\n❌ ERROR${st ? ' HTTP ' + st : ''}: ${e.lmsMessage || e.message}`);
  if (e.response?.data) log('   body: ' + JSON.stringify(e.response.data).slice(0, 300));
} finally {
  if (pollId) {
    try { await delete_poll.execute({ poll_id: pollId }); log(`\n🧹 cleaned up poll ${pollId}`); }
    catch (e) { log(`\n⚠️  cleanup failed for ${pollId}: ${e.lmsMessage || e.message}`); }
  }
  log(failed ? '\n⛔ TEST FAILED\n' : '\n🎉 TEST PASSED\n');
  process.exit(failed ? 1 : 0);
}
