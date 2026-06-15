/**
 * Diagnose the Learnato poll-builder crash ("Cannot read properties of null (reading 'type')").
 *
 * Compares a poll WE created (crashes the builder) against a poll that opens fine
 * in the builder, and prints the structural differences — the missing/null field
 * the builder chokes on is almost certainly in the diff.
 *
 * Run when the LMS is reachable:  node scripts/diff_poll.mjs
 * Override ids:  node scripts/diff_poll.mjs <ourPollId> <workingPollId>
 */
import lmsClient from '../src/lmsClient.js';

const OUR_POLL     = process.argv[2] || '80bd6e0a-277f-4b43-8704-00569594c3bd'; // ours (crashes)
const WORKING_POLL = process.argv[3] || 'faf89d33-2b4f-4d09-9cf5-2625ec851f09'; // opens fine

async function fetchPoll(id, label) {
  try {
    const res = await lmsClient.get(`/api/poll/${id}`);
    return res.data?.data ?? res.data;
  } catch (e) {
    console.log(`FETCH FAILED for ${label} (${id}):`, e.response?.status ?? e.message, '— is the LMS up?');
    return null;
  }
}

const keys = (o) => (o && typeof o === 'object' ? Object.keys(o).sort() : []);
const diffKeys = (a, b) => ({
  onlyInWorking: keys(b).filter((k) => !keys(a).includes(k)),
  onlyInOurs:    keys(a).filter((k) => !keys(b).includes(k)),
});

const ours = await fetchPoll(OUR_POLL, 'ours');
const work = await fetchPoll(WORKING_POLL, 'working');
if (!ours || !work) process.exit(1);

console.log('\n=== POLL-LEVEL KEY DIFF (working has / ours lacks) ===');
console.log(diffKeys(ours, work));

const oq = (ours.questions ?? ours.pollQuestions ?? [])[0];
const wq = (work.questions ?? work.pollQuestions ?? [])[0];
console.log('\n=== QUESTION-LEVEL KEY DIFF ===');
console.log(diffKeys(oq, wq));

const oo = (oq?.multiChoiceOptions ?? [])[0];
const wo = (wq?.multiChoiceOptions ?? [])[0];
console.log('\n=== OPTION-LEVEL KEY DIFF (the likely culprit) ===');
console.log(diffKeys(oo, wo));
console.log('\nour first option:    ', JSON.stringify(oo));
console.log('working first option:', JSON.stringify(wo));

// Surface any null-valued fields on the working question that ours leaves unset —
// the builder reads `<something>.type`, so look for type-bearing relations.
console.log('\n=== type-bearing fields on the WORKING question ===');
for (const [k, v] of Object.entries(wq ?? {})) {
  if (v && typeof v === 'object' && !Array.isArray(v) && 'type' in v) console.log(`  ${k}.type =`, v.type);
}
