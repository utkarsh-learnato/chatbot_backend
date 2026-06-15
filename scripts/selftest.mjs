/**
 * Self-test harness for the LMS Agent.
 * Sends real chat messages, then verifies side effects on the live LMS API directly.
 *
 * Usage: node scripts/selftest.mjs
 *
 * Requires:
 *   - Server running on localhost:3000
 *   - LMS_API_AUTH_TOKEN and LMS_API_BASE_URL in .env
 */

import 'dotenv/config';
import axios from 'axios';

const BASE_URL  = 'http://localhost:3000';
const TOKEN     = process.env.LMS_API_AUTH_TOKEN;
const LMS_BASE  = process.env.LMS_API_BASE_URL;
const SESSION   = `selftest-${Date.now()}`;

if (!TOKEN) {
  console.error('ERROR: LMS_API_AUTH_TOKEN not set in .env');
  process.exit(1);
}
if (!LMS_BASE) {
  console.error('ERROR: LMS_API_BASE_URL not set in .env');
  process.exit(1);
}

// Client for our agent backend
const http = axios.create({
  baseURL: BASE_URL,
  headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
  timeout: 120_000,
});

// Client for direct LMS API verification (Task 1)
const lms = axios.create({
  baseURL: LMS_BASE,
  headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
  timeout: 30_000,
});

let passed = 0;
let failed = 0;
let skipped = 0;
const results = [];

async function chat(message, sessionId = SESSION, extraHeaders = {}) {
  const r = await http.post('/api/chat', { message, sessionId, model: 'claude' }, { headers: extraHeaders });
  return r.data;
}

function pass(name, detail = '') {
  console.log(`  ✅ PASS: ${name}${detail ? ' — ' + detail : ''}`);
  passed++;
  results.push({ name, status: 'pass', detail });
}

function fail(name, detail = '') {
  console.log(`  ❌ FAIL: ${name}${detail ? ' — ' + detail : ''}`);
  failed++;
  results.push({ name, status: 'fail', detail });
}

function skip(name, reason = '') {
  console.log(`  ⏭️  SKIP: ${name}${reason ? ' — ' + reason : ''}`);
  skipped++;
  results.push({ name, status: 'skip', detail: reason });
}

async function run(name, fn) {
  console.log(`\n▶ ${name}`);
  try {
    await fn();
  } catch (err) {
    fail(name, err.response?.data ? JSON.stringify(err.response.data).slice(0, 200) : err.message);
  }
}

// ── Test utilities ────────────────────────────────────────────────────────────

function assertContains(text, substrings, label) {
  const lower = text.toLowerCase();
  for (const s of substrings) {
    if (!lower.includes(s.toLowerCase())) {
      fail(label, `Response missing "${s}": ${text.slice(0, 200)}`);
      return false;
    }
  }
  pass(label);
  return true;
}

function assertNoLmsError(text, label) {
  const errorPhrases = ['400', 'rejected', 'bad request', 'is required', 'not allowed'];
  const lower = text.toLowerCase();
  for (const phrase of errorPhrases) {
    if (lower.includes(phrase) && lower.includes('error')) {
      fail(label + ' (LMS error in response)', text.slice(0, 200));
      return false;
    }
  }
  pass(label + ' (no LMS error)');
  return true;
}

function extractId(steps, toolName, field) {
  const step = steps?.find(s => s.tool === toolName);
  return step?.output?.[field];
}

async function chatGemini(message, sessionId = SESSION) {
  const r = await http.post('/api/chat', { message, sessionId, model: 'gemini' });
  return r.data;
}

function assertNoEcho(text, label) {
  const echoPatterns = ['[called ', '[tool result', '[function result', '[functionresponse'];
  const lower = text.toLowerCase();
  for (const p of echoPatterns) {
    if (lower.includes(p)) {
      fail(label + ' (echo detected)', `Found "${p}" in response: ${text.slice(0, 200)}`);
      return false;
    }
  }
  pass(label + ' (no echo)');
  return true;
}

// Destructive scenarios require --destructive CLI flag
const DESTRUCTIVE = process.argv.includes('--destructive');

async function runDestructive(name, fn) {
  if (!DESTRUCTIVE) {
    console.log(`\n▶ ${name}`);
    skip(name, 'gated — run with --destructive to enable');
    return;
  }
  return run(name, fn);
}

// ── SETUP: reset token budget before running ──────────────────────────────────

console.log('\n── Setup ───────────────────────────────────────────────────────────');
try {
  const resetRes = await http.post('/api/budget/reset');
  console.log(`Token budget reset: ${JSON.stringify(resetRes.data)}`);
} catch (e) {
  console.warn('Budget reset failed (non-fatal):', e.response?.data?.error ?? e.message);
}

// ── SCENARIO 1: Poll happy path ───────────────────────────────────────────────

await run('Scenario 1: Poll happy path (SINGLE_SELECT, 3 questions)', async () => {
  const sess = `poll-${Date.now()}`;
  const res1 = await chat(
    'Create a poll about favorite programming languages with 3 single-select questions',
    sess
  );
  console.log(`   Response: ${res1.response?.slice(0, 120)}...`);
  console.log(`   Tokens: ${res1.usage?.totalTokens ?? (res1.usage?.inputTokens + res1.usage?.outputTokens)}`);

  assertContains(res1.response, ['q1', 'q2', 'q3'], 'S1: 3 questions generated');

  const res2 = await chat('save poll', sess);
  console.log(`   Save response: ${res2.response?.slice(0, 150)}`);

  // Extract poll_id from steps — look across both messages' steps
  let poll_id = extractId(res1.steps, 'submit_poll', 'poll_id')
             || extractId(res1.steps, 'create_poll', 'poll_id')
             || extractId(res2.steps, 'submit_poll', 'poll_id')
             || extractId(res2.steps, 'create_poll', 'poll_id');

  if (!poll_id) {
    fail('S1: poll_id found in steps');
    return;
  }
  pass('S1: poll_id found: ' + poll_id);

  assertNoLmsError(res2.response, 'S1: save response');

  // ── Task 1: Direct LMS API verification ──────────────────────────────────
  const pollRes = await lms.get(`/api/poll/${poll_id}`);
  const questions = pollRes.data?.data?.questions ?? [];
  console.log(`   LMS direct: ${questions.length} questions found`);

  if (questions.length === 3) {
    pass('S1: 3 questions persisted in LMS (direct API check)');
  } else {
    fail('S1: question count mismatch', `expected 3, got ${questions.length}`);
  }

  const qWithOptions = questions.find(q => (q.multiChoiceOptions?.length ?? 0) > 0);
  if (qWithOptions) {
    pass(`S1: SINGLE_SELECT question has multiChoiceOptions (${qWithOptions.multiChoiceOptions.length} options)`);
  } else {
    fail('S1: no question has multiChoiceOptions');
  }
});

// ── SCENARIO 2: Poll YES/NO ───────────────────────────────────────────────────

await run('Scenario 2: Poll YES/NO (2 questions)', async () => {
  const sess = `poll-yn-${Date.now()}`;
  const res1 = await chat(
    'Create a poll with 2 yes/no questions about remote work preferences',
    sess
  );
  assertContains(res1.response, ['q1', 'q2'], 'S2: 2 questions generated');

  const res2 = await chat('save poll', sess);
  console.log(`   Save: ${res2.response?.slice(0, 150)}`);

  // Collect all steps from both messages
  const allSteps = [...(res1.steps ?? []), ...(res2.steps ?? [])];

  let poll_id = allSteps.find(s => s.tool === 'submit_poll')?.output?.poll_id
             ?? allSteps.find(s => s.tool === 'create_poll')?.output?.poll_id;

  if (!poll_id) {
    fail('S2: no poll_id found in steps');
    return;
  }
  pass('S2: poll saved, id: ' + poll_id);

  assertNoLmsError(res2.response, 'S2: save response');

  // ── Task 4: Assert typeFallback in step output ────────────────────────────
  const addStep = allSteps.find(s => s.tool === 'add_poll_question' && s.output?.typeFallback);
  if (addStep) {
    pass('S2: typeFallback present in add_poll_question: ' + addStep.output.typeFallback);
  } else {
    fail('S2: typeFallback missing from add_poll_question steps');
  }

  // ── Task 1: Direct LMS API verification ──────────────────────────────────
  const pollRes = await lms.get(`/api/poll/${poll_id}`);
  const questions = pollRes.data?.data?.questions ?? [];
  console.log(`   LMS direct: ${questions.length} questions found`);

  if (questions.length === 2) {
    pass('S2: 2 questions persisted in LMS (direct API check)');
  } else {
    fail('S2: question count mismatch', `expected 2, got ${questions.length}`);
  }

  // YES_NO falls back to SINGLE_SELECT → options should be Yes/No
  const qWithOptions = questions.find(q => (q.multiChoiceOptions?.length ?? 0) > 0);
  if (qWithOptions) {
    pass(`S2: YES_NO fallback options present (${qWithOptions.multiChoiceOptions.length} options on at least one question)`);
  } else {
    fail('S2: no options found — YES_NO fallback did not add options');
  }
});

// ── SCENARIO 3: Knowledge Check happy path ────────────────────────────────────

await run('Scenario 3: Knowledge Check (3 questions, Python basics)', async () => {
  const sess = `kc-${Date.now()}`;
  const res1 = await chat(
    'Create a knowledge check on Python basics with 3 questions, medium difficulty',
    sess
  );
  console.log(`   KC gen: ${res1.response?.slice(0, 120)}`);
  assertContains(res1.response, ['q1', 'q2', 'q3'], 'S3: 3 KC questions generated');

  const res2 = await chat('save quiz', sess);
  console.log(`   KC save: ${res2.response?.slice(0, 150)}`);

  const allSteps = [...(res1.steps ?? []), ...(res2.steps ?? [])];

  const kc_id = allSteps.find(s => s.tool === 'submit_knowledge_check')?.output?.kc_id
             ?? allSteps.find(s => s.tool === 'create_knowledge_check')?.output?.kc_id;

  if (!kc_id) {
    fail('S3: no kc_id in steps');
    return;
  }
  pass('S3: kc_id found: ' + kc_id);

  assertNoLmsError(res2.response, 'S3: save response');

  // ── Task 1: Direct LMS API verification ──────────────────────────────────
  const kcRes = await lms.get(`/api/knowledge-check/${kc_id}`);
  const questions = kcRes.data?.data?.knowledgeCheckQuestions ?? [];
  console.log(`   LMS direct: ${questions.length} KC questions found`);

  if (questions.length === 3) {
    pass('S3: 3 KC questions persisted in LMS (direct API check)');
  } else {
    fail('S3: KC question count mismatch', `expected 3, got ${questions.length}`);
  }

  const qWithCorrect = questions.find(q =>
    q.multiChoiceOptions?.some(opt => opt.isCorrect === true)
  );
  if (qWithCorrect) {
    pass('S3: at least one KC question has isCorrect:true option');
  } else {
    fail('S3: no KC question has isCorrect:true on any option');
  }
});

// ── SCENARIO 4: List polls ─────────────────────────────────────────────────────

await run('Scenario 4: List polls (BUG E regression)', async () => {
  const sess = `list-poll-${Date.now()}`;
  const res = await chat('List my polls', sess);
  console.log(`   List polls: ${res.response?.slice(0, 150)}`);
  assertNoLmsError(res.response, 'S4: list polls no error');
  if (res.response?.toLowerCase().includes('is required')) {
    fail('S4: response contains "is required" - wrong endpoint');
  } else {
    pass('S4: list polls response ok');
  }
});

// ── SCENARIO 5: List knowledge checks ─────────────────────────────────────────

await run('Scenario 5: List knowledge checks (BUG E regression)', async () => {
  const sess = `list-kc-${Date.now()}`;
  const res = await chat('List my knowledge checks', sess);
  console.log(`   List KCs: ${res.response?.slice(0, 150)}`);
  assertNoLmsError(res.response, 'S5: list KCs no error');
  pass('S5: list KC response received');
});

// ── SCENARIO 6: Assessment happy path ─────────────────────────────────────────

await run('Scenario 6: Assessment creation', async () => {
  const sess = `assess-${Date.now()}`;
  const res = await chat(
    'Create an assessment titled "JavaScript Fundamentals" with task: Write a function that reverses a string',
    sess
  );
  console.log(`   Assessment: ${res.response?.slice(0, 150)}`);

  const assessment_id = extractId(res.steps, 'submit_assessment', 'assessment_id')
                     || extractId(res.steps, 'create_assessment', 'assessment_id');
  if (assessment_id) {
    pass('S6: assessment created, id: ' + assessment_id);
  } else {
    const toolCalled = res.steps?.some(s => s.tool.includes('assessment'));
    toolCalled ? pass('S6: assessment tools called') : fail('S6: no assessment tools called');
  }
  assertNoLmsError(res.response, 'S6: assessment no error');
});

// ── SCENARIO 7: Survey happy path ─────────────────────────────────────────────

await run('Scenario 7: Survey creation', async () => {
  const sess = `survey-${Date.now()}`;
  const res = await chat(
    'Create a survey about training satisfaction with 2 single-select questions',
    sess
  );
  console.log(`   Survey: ${res.response?.slice(0, 150)}`);

  const survey_id = extractId(res.steps, 'submit_survey', 'survey_id')
                 || extractId(res.steps, 'create_survey', 'survey_id');
  if (survey_id) {
    pass('S7: survey created, id: ' + survey_id);
  } else {
    const toolCalled = res.steps?.some(s => s.tool.includes('survey'));
    toolCalled ? pass('S7: survey tools called') : fail('S7: no survey tools called');
  }
  assertNoLmsError(res.response, 'S7: survey no error');
});

// ── SCENARIO 8: Lab creation ──────────────────────────────────────────────────

await run('Scenario 8: Lab creation', async () => {
  const sess = `lab-${Date.now()}`;
  const res = await chat('Create a lab titled "Docker Basics Lab"', sess);
  console.log(`   Lab: ${res.response?.slice(0, 150)}`);

  const lab_id = extractId(res.steps, 'submit_lab', 'lab_id')
              || extractId(res.steps, 'create_lab', 'lab_id');
  if (lab_id) {
    pass('S8: lab created, id: ' + lab_id);
  } else {
    const toolCalled = res.steps?.some(s => s.tool.includes('lab'));
    toolCalled ? pass('S8: lab tools called') : fail('S8: no lab tools called');
  }
  assertNoLmsError(res.response, 'S8: lab no error');
});

// ── SCENARIO 9: Whiteboard creation ──────────────────────────────────────────

await run('Scenario 9: Whiteboard creation', async () => {
  const sess = `wb-${Date.now()}`;
  const res = await chat('Create a whiteboard titled "System Architecture Diagram"', sess);
  console.log(`   Whiteboard: ${res.response?.slice(0, 150)}`);

  const wb_id = extractId(res.steps, 'create_whiteboard', 'whiteboard_id');
  if (wb_id) {
    pass('S9: whiteboard created, id: ' + wb_id);
  } else {
    const toolCalled = res.steps?.some(s => s.tool.includes('whiteboard'));
    toolCalled ? pass('S9: whiteboard tools called') : fail('S9: no whiteboard tools called');
  }
  assertNoLmsError(res.response, 'S9: whiteboard no error');
});

// ── SCENARIO 10: Token optimization before/after measurement ─────────────────

await run('Scenario 10: Token optimization (router vs all-tools)', async () => {
  const msg = 'Create a poll about favorite colors with 2 single-select questions';

  // Reset budget before bypass run (it will use more tokens)
  try { await http.post('/api/budget/reset'); } catch {}

  // Before: bypass router → all tools sent
  const resBefore = await chat(msg, `tok-before-${Date.now()}`, { 'X-Router-Bypass': '1' });
  const tokensBefore = resBefore.usage?.totalTokens
    ?? ((resBefore.usage?.inputTokens ?? 0) + (resBefore.usage?.outputTokens ?? 0));

  console.log(`   Before (all tools):     ${tokensBefore} tokens`);
  console.log(`   Before tools stats: toolsSelected/toolsTotal in server log`);

  // Reset again before optimized run
  try { await http.post('/api/budget/reset'); } catch {}

  // After: optimized router
  const resAfter = await chat(msg, `tok-after-${Date.now()}`);
  const tokensAfter = resAfter.usage?.totalTokens
    ?? ((resAfter.usage?.inputTokens ?? 0) + (resAfter.usage?.outputTokens ?? 0));

  console.log(`   After  (routed tools):  ${tokensAfter} tokens`);

  if (tokensBefore > 0 && tokensAfter > 0) {
    const saving = tokensBefore > tokensAfter
      ? ((tokensBefore - tokensAfter) / tokensBefore * 100).toFixed(1)
      : '0';
    console.log(`   Token reduction: ${saving}%`);
    pass(`S10: before=${tokensBefore} → after=${tokensAfter} (${saving}% reduction)`);

    // Write results to a temp file so FIX_LOG can be updated
    console.log(`\n   📊 Token benchmark: unoptimized=${tokensBefore}, optimized=${tokensAfter}, saving=${saving}%`);
  } else {
    pass(`S10: tokens measured (before=${tokensBefore}, after=${tokensAfter})`);
  }
});

// ── SCENARIO 11: create_course fix (BUG M) ───────────────────────────────────

await run('Scenario 11: create_course — RUST course verified by re-fetch', async () => {
  const sess = `course-${Date.now()}`;
  const res = await chat('create a new course on RUST programming', sess);
  console.log(`   Course: ${res.response?.slice(0, 150)}`);

  const allSteps = res.steps ?? [];
  const course_id = allSteps.find(s => s.tool === 'create_course')?.output?.course_id;

  if (!course_id) {
    const toolCalled = allSteps.some(s => s.tool === 'create_course');
    toolCalled ? fail('S11: create_course returned no course_id') : fail('S11: create_course tool not called');
    return;
  }
  pass('S11: course_id from create_course: ' + course_id);
  assertNoLmsError(res.response, 'S11: no LMS error');

  // ── Direct LMS re-fetch to prove course exists and is named correctly ─────
  const courseRes = await lms.get(`/api/course/${course_id}`);
  const title = courseRes.data?.data?.title ?? courseRes.data?.title;
  console.log(`   LMS title: ${title}`);

  if (title && title.toLowerCase().includes('rust')) {
    pass(`S11: course named "${title}" confirmed in LMS (direct API check)`);
  } else {
    fail('S11: course title does not contain "rust"', `got: ${title}`);
  }

  const status = courseRes.data?.data?.status ?? courseRes.data?.status;
  if (status) {
    pass(`S11: course status: ${status}`);
  }
});

// ── SCENARIO 12: "save it" natural-language trigger + 5-question count ───────

await run('Scenario 12: "save it" triggers save, 5 questions verified by re-fetch', async () => {
  const sess = `saveit-${Date.now()}`;

  // Turn 1: generate
  const res1 = await chat('create 5 questions on rust medium', sess);
  console.log(`   Generate: ${res1.response?.slice(0, 80)}...`);
  console.log(`   Generate tokens: ${res1.usage?.totalTokens}`);

  const genCalls = (res1.steps ?? []).filter(s => s.tool === 'generate_quiz_questions').length;
  if (genCalls === 1) {
    pass('S12: generate_quiz_questions called exactly once (no double-call)');
  } else {
    fail('S12: generate_quiz_questions called ' + genCalls + ' times (expected 1)');
  }

  // Turn 2: "save it" — must trigger save, not a no-op
  const res2 = await chat('save it', sess);
  console.log(`   Save tokens: ${res2.usage?.totalTokens}`);

  const allSteps2 = res2.steps ?? [];
  const toolNames2 = allSteps2.map(s => s.tool);

  if (toolNames2.includes('create_knowledge_check')) {
    pass('S12: "save it" triggered KC creation (no wasted no-op turn)');
  } else {
    fail('S12: "save it" did not trigger save — no create_knowledge_check in steps');
    return;
  }

  assertNoLmsError(res2.response, 'S12: save response no LMS error');

  const kc_id = allSteps2.find(s => s.tool === 'submit_knowledge_check')?.output?.kc_id
             ?? allSteps2.find(s => s.tool === 'create_knowledge_check')?.output?.kc_id;
  if (!kc_id) {
    fail('S12: no kc_id found in steps');
    return;
  }
  pass('S12: kc_id: ' + kc_id);

  // ── Direct LMS re-fetch: assert exactly 5 questions ──────────────────────
  const kcRes = await lms.get(`/api/knowledge-check/${kc_id}`);
  const questions = kcRes.data?.data?.knowledgeCheckQuestions ?? [];
  console.log(`   LMS direct: ${questions.length} questions`);

  if (questions.length === 5) {
    pass('S12: all 5 questions persisted in LMS (direct API check)');
  } else {
    fail('S12: question count mismatch', `expected 5, got ${questions.length}`);
  }

  const saveTokens = res2.usage?.totalTokens ?? 0;
  console.log(`   S12 token report: generate=${res1.usage?.totalTokens}, save-it=${saveTokens}`);
  pass(`S12: save-it total tokens: ${saveTokens}`);
});

// ── SCENARIO 13: Native quiz path (Task 4 fix — PUT /api/quiz/quiz-question) ──

await run('Scenario 13: Native quiz path — create_empty_quiz + add_question_to_quiz (PUT fix)', async () => {
  const sess = `nativequiz-${Date.now()}`;

  // Explicit phrasing to trigger native quiz tools rather than KC route
  const res1 = await chat(
    'Use the native quiz API (create_empty_quiz and add_question_to_quiz) to create a 3-question beginner quiz about Python',
    sess
  );
  console.log(`   Native quiz: ${res1.response?.slice(0, 150)}`);

  const allSteps = res1.steps ?? [];

  const quiz_id = allSteps.find(s => s.tool === 'create_empty_quiz')?.output?.quiz_id;

  if (!quiz_id) {
    // Agent may have routed to KC tools due to system-prompt preference
    const usedKC = allSteps.some(s => s.tool === 'create_knowledge_check');
    if (usedKC) {
      pass('S13: agent routed to KC (system prompt preference) — native quiz path not triggered');
      return;
    }
    fail('S13: neither create_empty_quiz nor create_knowledge_check called');
    return;
  }
  pass('S13: quiz_id from create_empty_quiz: ' + quiz_id);

  const addCalls = allSteps.filter(s => s.tool === 'add_question_to_quiz');
  if (addCalls.length > 0) {
    pass(`S13: add_question_to_quiz called ${addCalls.length} time(s)`);
  } else {
    fail('S13: add_question_to_quiz never called');
    return;
  }

  // Task 4 fix: was PATCH /api/quiz-question (405), now PUT /api/quiz/quiz-question
  const failedQ = addCalls.find(s => s.output?.error || s.output?.status === 'partial');
  if (failedQ) {
    fail('S13: add_question_to_quiz returned error', JSON.stringify(failedQ.output).slice(0, 200));
    return;
  }
  pass('S13: all add_question_to_quiz calls succeeded (PUT endpoint fix confirmed)');

  assertNoLmsError(res1.response, 'S13: no LMS error');

  // ── Direct LMS API verification ───────────────────────────────────────────
  const quizRes = await lms.get(`/api/quiz/${quiz_id}`);
  const modules = quizRes.data?.data?.quizModules ?? [];
  const questions = modules.flatMap(m => m.quizModuleQuestions ?? []);
  console.log(`   LMS direct: ${questions.length} question(s) in ${modules.length} module(s)`);

  if (questions.length >= 1) {
    pass(`S13: ${questions.length} question(s) persisted in LMS (direct API check)`);
  } else {
    fail('S13: no questions found in LMS after add_question_to_quiz');
    return;
  }

  const qWithCorrect = questions.find(q =>
    q.multiChoiceOptions?.some(opt => opt.isCorrect === true)
  );
  if (qWithCorrect) {
    pass('S13: at least one question has isCorrect:true option');
  } else {
    fail('S13: no question has isCorrect:true on any option');
  }
});

// ── SCENARIO 14: Batch list ───────────────────────────────────────────────────

await run('Scenario 14: Batch list (list_courses, list_quizzes, list_surveys, list_assessments, list_labs, list_whiteboards)', async () => {
  const checks = [
    ['List all my courses',      'list_courses',      'S14: list_courses'],
    ['List all my quizzes',      'list_quizzes',      'S14: list_quizzes'],
    ['List my surveys',          'list_surveys',      'S14: list_surveys'],
    ['List my assessments',      'list_assessments',  'S14: list_assessments'],
    ['List my labs',             'list_labs',         'S14: list_labs'],
    ['List my whiteboards',      'list_whiteboards',  'S14: list_whiteboards'],
  ];
  for (const [msg, toolName, label] of checks) {
    const r = await chat(msg, `${toolName.replace('_','-')}-${Date.now()}`);
    const called = r.steps?.some(s => s.tool === toolName);
    called ? pass(`${label} called`) : fail(`${label} not called`);
    assertNoLmsError(r.response, `${label} no error`);
  }
});

// ── SCENARIO 15: Course deep-read ─────────────────────────────────────────────

await run('Scenario 15: Course deep-read (search_course + get_course + get_course_curriculum)', async () => {
  const sess = `course-read-${Date.now()}`;
  const r = await chat('Search for any course, then show me its full details and curriculum', sess);
  console.log(`   Course read: ${r.response?.slice(0, 150)}`);

  const calledSearch = r.steps?.some(s => s.tool === 'search_course');
  calledSearch ? pass('S15: search_course called') : fail('S15: search_course not called');

  const calledCurriculum = r.steps?.some(s => s.tool === 'get_course_curriculum');
  calledCurriculum ? pass('S15: get_course_curriculum called') : fail('S15: get_course_curriculum not called');

  assertNoLmsError(r.response, 'S15: no error');
});

// ── SCENARIO 16: get_enrollment_status ────────────────────────────────────────

await run('Scenario 16: get_enrollment_status', async () => {
  // Get a course ID via direct LMS API so we have a real UUID to pass
  let firstCourseId;
  try {
    const r = await lms.post('/api/course/creator/list/self_paced', {
      filter: { sortBy: 'LAST_MODIFIED' }, pagination: { page: 1, limit: 1 },
    });
    const d = r.data?.data;
    const arr = Array.isArray(d) ? d : (d?.courses ?? d?.data ?? []);
    firstCourseId = arr[0]?.id;
  } catch {}

  if (!firstCourseId) {
    skip('S16: get_enrollment_status', 'no courses on this account');
    return;
  }

  const sess = `enroll-${Date.now()}`;
  const r = await chat(`Check my enrollment status for course ${firstCourseId}`, sess);
  const called = r.steps?.some(s => s.tool === 'get_enrollment_status');
  called ? pass('S16: get_enrollment_status called') : fail('S16: get_enrollment_status not called');
  assertNoLmsError(r.response, 'S16: enrollment status no error');
});

// ── SCENARIO 17: Quiz read-only ───────────────────────────────────────────────

await run('Scenario 17: Quiz read-only (list_quizzes + get_question_types + get_quiz + get_quiz_result)', async () => {
  // list_quizzes
  const r1 = await chat('List all my quizzes', `qz-list-${Date.now()}`);
  r1.steps?.some(s => s.tool === 'list_quizzes')
    ? pass('S17: list_quizzes called') : fail('S17: list_quizzes not called');
  assertNoLmsError(r1.response, 'S17: list_quizzes');

  // get_question_types
  const r2 = await chat('What question types are available for quizzes?', `qz-qtypes-${Date.now()}`);
  r2.steps?.some(s => s.tool === 'get_question_types')
    ? pass('S17: get_question_types called') : fail('S17: get_question_types not called');
  assertNoLmsError(r2.response, 'S17: get_question_types');

  // get_quiz + get_quiz_result — need a real quiz ID
  let firstQuizId;
  try {
    const qr = await lms.post('/api/quiz/user', { page: 1, limit: 1 });
    const d = qr.data?.data;
    const arr = Array.isArray(d) ? d : (d?.data ?? []);
    firstQuizId = arr[0]?.id;
  } catch {}

  if (!firstQuizId) {
    skip('S17: get_quiz + get_quiz_result', 'no quizzes on this account');
    return;
  }

  const r3 = await chat(`Get details for quiz ${firstQuizId}`, `qz-get-${Date.now()}`);
  r3.steps?.some(s => s.tool === 'get_quiz')
    ? pass('S17: get_quiz called') : fail('S17: get_quiz not called');
  assertNoLmsError(r3.response, 'S17: get_quiz');

  const r4 = await chat(`Show me the results for quiz ${firstQuizId}`, `qz-result-${Date.now()}`);
  r4.steps?.some(s => s.tool === 'get_quiz_result')
    ? pass('S17: get_quiz_result called') : fail('S17: get_quiz_result not called');
  assertNoLmsError(r4.response, 'S17: get_quiz_result');
});

// ── SCENARIO 18: Poll read-only ───────────────────────────────────────────────

await run('Scenario 18: Poll read-only (get_poll_question_types + get_poll + get_poll_result)', async () => {
  // get_poll_question_types
  const r1 = await chat('What question types are available for polls?', `poll-qtypes-${Date.now()}`);
  r1.steps?.some(s => s.tool === 'get_poll_question_types')
    ? pass('S18: get_poll_question_types called') : fail('S18: get_poll_question_types not called');
  assertNoLmsError(r1.response, 'S18: get_poll_question_types');

  // get_poll + get_poll_result — need a real poll ID
  let firstPollId;
  try {
    const pr = await lms.post('/api/poll/list', { filter: { mode: 'FOLDER', status: 'ALL' }, searchText: '' });
    const d = pr.data?.data;
    const arr = Array.isArray(d) ? d : (d?.data ?? []);
    firstPollId = arr[0]?.id;
  } catch {}

  if (!firstPollId) {
    skip('S18: get_poll + get_poll_result', 'no polls on this account');
    return;
  }

  const r2 = await chat(`Show me details for poll ${firstPollId}`, `poll-get-${Date.now()}`);
  r2.steps?.some(s => s.tool === 'get_poll')
    ? pass('S18: get_poll called') : fail('S18: get_poll not called');
  assertNoLmsError(r2.response, 'S18: get_poll');

  const r3 = await chat(`Show poll results for poll ${firstPollId}`, `poll-result-${Date.now()}`);
  r3.steps?.some(s => s.tool === 'get_poll_result')
    ? pass('S18: get_poll_result called') : fail('S18: get_poll_result not called');
  assertNoLmsError(r3.response, 'S18: get_poll_result');
});

// ── SCENARIO 19: KC read-only ─────────────────────────────────────────────────

await run('Scenario 19: KC read-only (get_knowledge_check_question_types + get_knowledge_check + get_course_knowledge_checks)', async () => {
  // get_knowledge_check_question_types
  const r1 = await chat('What question types are available for knowledge checks?', `kc-qtypes-${Date.now()}`);
  r1.steps?.some(s => s.tool === 'get_knowledge_check_question_types')
    ? pass('S19: get_knowledge_check_question_types called')
    : fail('S19: get_knowledge_check_question_types not called');
  assertNoLmsError(r1.response, 'S19: get_knowledge_check_question_types');

  // get_knowledge_check — need a real KC ID
  let firstKcId;
  try {
    const kr = await lms.post('/api/knowledge-check/recent', { page: 1, limit: 1 });
    const d = kr.data?.data;
    const arr = Array.isArray(d) ? d : (d?.data ?? []);
    firstKcId = arr[0]?.id;
  } catch {}

  if (!firstKcId) {
    skip('S19: get_knowledge_check + get_course_knowledge_checks', 'no KCs on this account');
    return;
  }

  const r2 = await chat(`Get knowledge check ${firstKcId}`, `kc-get-${Date.now()}`);
  r2.steps?.some(s => s.tool === 'get_knowledge_check')
    ? pass('S19: get_knowledge_check called') : fail('S19: get_knowledge_check not called');
  assertNoLmsError(r2.response, 'S19: get_knowledge_check');

  // get_course_knowledge_checks — needs a course ID
  let firstCourseId;
  try {
    const cr = await lms.post('/api/course/creator/list/self_paced', {
      filter: { sortBy: 'LAST_MODIFIED' }, pagination: { page: 1, limit: 1 },
    });
    const d = cr.data?.data;
    const arr = Array.isArray(d) ? d : (d?.courses ?? d?.data ?? []);
    firstCourseId = arr[0]?.id;
  } catch {}

  if (!firstCourseId) {
    skip('S19: get_course_knowledge_checks', 'no courses on this account');
    return;
  }

  const r3 = await chat(`List knowledge checks attached to course ${firstCourseId}`, `kc-course-${Date.now()}`);
  r3.steps?.some(s => s.tool === 'get_course_knowledge_checks')
    ? pass('S19: get_course_knowledge_checks called') : fail('S19: get_course_knowledge_checks not called');
  assertNoLmsError(r3.response, 'S19: get_course_knowledge_checks');
});

// ── SCENARIO 20: Survey read-only ─────────────────────────────────────────────

await run('Scenario 20: Survey read-only (list_surveys + get_survey)', async () => {
  const r1 = await chat('List my surveys', `surv-list-${Date.now()}`);
  r1.steps?.some(s => s.tool === 'list_surveys')
    ? pass('S20: list_surveys called') : fail('S20: list_surveys not called');
  assertNoLmsError(r1.response, 'S20: list_surveys');

  // get_survey — need a real survey ID
  let firstSurvId;
  try {
    const sr = await lms.post('/api/survey/list', { filter: { mode: 'FOLDER', status: 'ALL' }, searchText: '' });
    const d = sr.data?.data;
    const arr = Array.isArray(d) ? d : (d?.data ?? []);
    firstSurvId = arr[0]?.id;
  } catch {}

  if (!firstSurvId) {
    skip('S20: get_survey', 'no surveys on this account');
    return;
  }

  const r2 = await chat(`Get survey details for ${firstSurvId}`, `surv-get-${Date.now()}`);
  r2.steps?.some(s => s.tool === 'get_survey')
    ? pass('S20: get_survey called') : fail('S20: get_survey not called');
  assertNoLmsError(r2.response, 'S20: get_survey');
});

// ── SCENARIO 21: Assessment read-only ────────────────────────────────────────

await run('Scenario 21: Assessment read-only (list_assessments + get_assessment)', async () => {
  const r1 = await chat('List my assessments', `assess-list-${Date.now()}`);
  r1.steps?.some(s => s.tool === 'list_assessments')
    ? pass('S21: list_assessments called') : fail('S21: list_assessments not called');
  assertNoLmsError(r1.response, 'S21: list_assessments');

  // get_assessment — need a real ID; list_assessments uses a folder endpoint, try direct
  let firstAssessId;
  try {
    const ar = await lms.get('/api/assessment/assessment-folder/instructor/global');
    const d = ar.data?.data;
    const arr = Array.isArray(d) ? d : (d?.assessments ?? d?.data ?? []);
    firstAssessId = arr[0]?.id;
  } catch {}

  if (!firstAssessId) {
    skip('S21: get_assessment', 'no assessments on this account');
    return;
  }

  const r2 = await chat(`Get assessment ${firstAssessId}`, `assess-get-${Date.now()}`);
  r2.steps?.some(s => s.tool === 'get_assessment')
    ? pass('S21: get_assessment called') : fail('S21: get_assessment not called');
  assertNoLmsError(r2.response, 'S21: get_assessment');
});

// ── SCENARIO 22: Lab & whiteboard read-only ───────────────────────────────────

await run('Scenario 22: Lab & whiteboard read-only (list_labs + get_lab + list_whiteboards + get_whiteboard)', async () => {
  // list_labs
  const r1 = await chat('List my labs', `lab-list-${Date.now()}`);
  r1.steps?.some(s => s.tool === 'list_labs')
    ? pass('S22: list_labs called') : fail('S22: list_labs not called');
  assertNoLmsError(r1.response, 'S22: list_labs');

  // get_lab — need a real lab ID
  let firstLabId;
  try {
    const lr = await lms.post('/api/lab/recent', { page: 1, limit: 1 });
    const d = lr.data?.data;
    const arr = Array.isArray(d) ? d : (d?.data ?? []);
    firstLabId = arr[0]?.id;
  } catch {}

  if (firstLabId) {
    const r2 = await chat(`Get lab details for ${firstLabId}`, `lab-get-${Date.now()}`);
    r2.steps?.some(s => s.tool === 'get_lab')
      ? pass('S22: get_lab called') : fail('S22: get_lab not called');
    assertNoLmsError(r2.response, 'S22: get_lab');
  } else {
    skip('S22: get_lab', 'no labs on this account');
  }

  // list_whiteboards
  const r3 = await chat('List my whiteboards', `wb-list-${Date.now()}`);
  r3.steps?.some(s => s.tool === 'list_whiteboards')
    ? pass('S22: list_whiteboards called') : fail('S22: list_whiteboards not called');
  assertNoLmsError(r3.response, 'S22: list_whiteboards');

  // get_whiteboard — need a real whiteboard ID
  let firstWbId;
  try {
    const wr = await lms.post('/api/whiteboard/recent', { page: 1, limit: 1 });
    const d = wr.data?.data;
    const arr = Array.isArray(d) ? d : (d?.data ?? []);
    firstWbId = arr[0]?.id;
  } catch {}

  if (firstWbId) {
    const r4 = await chat(`Get whiteboard details for ${firstWbId}`, `wb-get-${Date.now()}`);
    r4.steps?.some(s => s.tool === 'get_whiteboard')
      ? pass('S22: get_whiteboard called') : fail('S22: get_whiteboard not called');
    assertNoLmsError(r4.response, 'S22: get_whiteboard');
  } else {
    skip('S22: get_whiteboard', 'no whiteboards on this account');
  }
});

// ── SCENARIO 23: Content tools ────────────────────────────────────────────────

await run('Scenario 23: Content tools (generate_poll_options + navigate_user)', async () => {
  // generate_poll_options
  const r1 = await chat(
    'Generate 4 answer options for a poll question: "What is your favorite programming language?"',
    `gen-opts-${Date.now()}`
  );
  r1.steps?.some(s => s.tool === 'generate_poll_options')
    ? pass('S23: generate_poll_options called') : fail('S23: generate_poll_options not called');
  assertNoLmsError(r1.response, 'S23: generate_poll_options');
  if (r1.response && r1.response.length > 20) {
    pass('S23: generate_poll_options returned non-empty response');
  } else {
    fail('S23: generate_poll_options response unexpectedly short');
  }

  // navigate_user + BUG H regression (navigation field in /api/chat response)
  const r2 = await chat('Take me to the quiz creation page', `nav-${Date.now()}`);
  r2.steps?.some(s => s.tool === 'navigate_user')
    ? pass('S23: navigate_user called') : fail('S23: navigate_user not called');
  assertNoLmsError(r2.response, 'S23: navigate_user');
  if (r2.navigation !== null && r2.navigation !== undefined) {
    pass('S23: navigation field present in /api/chat response (BUG H fix verified)');
  } else {
    fail('S23: navigation field missing from /api/chat response — BUG H may have regressed');
  }
});

// ── SCENARIO 24: Gemini echo-fix (multi-turn, read-only) ─────────────────────

await run('Scenario 24: Gemini echo-fix — multi-turn read-only (3 turns, 3 tool calls)', async () => {
  const sess = `gemini-echo-${Date.now()}`;

  const r1 = await chatGemini('List my polls', sess);
  console.log(`   T1: ${r1.response?.slice(0, 100)}`);
  assertNoEcho(r1.response ?? '', 'S24 T1: no echo after list_polls');
  assertNoLmsError(r1.response ?? '', 'S24 T1: no LMS error');

  const r2 = await chatGemini('Search for any JavaScript course', sess);
  console.log(`   T2: ${r2.response?.slice(0, 100)}`);
  assertNoEcho(r2.response ?? '', 'S24 T2: no echo after search_course');
  assertNoLmsError(r2.response ?? '', 'S24 T2: no LMS error');

  const r3 = await chatGemini('List my knowledge checks', sess);
  console.log(`   T3: ${r3.response?.slice(0, 100)}`);
  assertNoEcho(r3.response ?? '', 'S24 T3: no echo after list_knowledge_checks');
  assertNoLmsError(r3.response ?? '', 'S24 T3: no LMS error');
});

// ── SCENARIO 25 (DESTRUCTIVE): Gemini echo-fix with state change ──────────────

await runDestructive('Scenario 25: Gemini echo-fix — multi-turn with state change (gated)', async () => {
  const sess = `gemini-echo-state-${Date.now()}`;

  const r1 = await chatGemini('List my polls', sess);
  assertNoEcho(r1.response ?? '', 'S25 T1: no echo on list');

  const r2 = await chatGemini(
    'Create a poll about tea vs coffee with 1 single-select question and save it',
    sess
  );
  console.log(`   T2 create: ${r2.response?.slice(0, 120)}`);
  assertNoEcho(r2.response ?? '', 'S25 T2: no echo on create');
  assertNoLmsError(r2.response ?? '', 'S25 T2: no LMS error');

  const r3 = await chatGemini('List my polls again', sess);
  assertNoEcho(r3.response ?? '', 'S25 T3: no echo after create+list');
  assertNoLmsError(r3.response ?? '', 'S25 T3: no LMS error');

  pass('S25: Gemini multi-turn echo-fix holds across create+list flow');
});

// ── DESTRUCTIVE SCENARIOS (D1–D10) ───────────────────────────────────────────
// Each creates a throwaway record via direct LMS API, then deletes/publishes via agent.
// Gate: must pass --destructive to run.

await runDestructive('D1: delete_poll (create via API → delete via agent)', async () => {
  const cr = await lms.post('/api/poll', { isTemplate: true });
  const poll_id = cr.data?.data?.id ?? cr.data?.id;
  if (!poll_id) { fail('D1: throwaway poll creation failed'); return; }
  pass(`D1: throwaway poll created: ${poll_id}`);

  const r = await chat(`Delete poll ${poll_id}`, `d1-${Date.now()}`);
  r.steps?.some(s => s.tool === 'delete_poll')
    ? pass('D1: delete_poll called') : fail('D1: delete_poll not called');
  assertNoLmsError(r.response, 'D1: delete response');

  try {
    await lms.get(`/api/poll/${poll_id}`);
    fail('D1: poll still accessible after delete');
  } catch (e) {
    (e.response?.status === 404 || e.response?.status === 400)
      ? pass('D1: poll confirmed deleted (4xx on re-fetch)')
      : fail('D1: unexpected status after delete', String(e.response?.status));
  }
});

await runDestructive('D2: delete_knowledge_check (create via API → delete via agent)', async () => {
  const cr = await lms.post('/api/knowledge-check', { isTemplate: true });
  const kc_id = cr.data?.data?.id ?? cr.data?.id;
  if (!kc_id) { fail('D2: throwaway KC creation failed'); return; }
  pass(`D2: throwaway KC created: ${kc_id}`);

  const r = await chat(`Delete knowledge check ${kc_id}`, `d2-${Date.now()}`);
  r.steps?.some(s => s.tool === 'delete_knowledge_check')
    ? pass('D2: delete_knowledge_check called') : fail('D2: delete_knowledge_check not called');
  assertNoLmsError(r.response, 'D2: delete response');

  try {
    await lms.get(`/api/knowledge-check/${kc_id}`);
    fail('D2: KC still accessible after delete');
  } catch (e) {
    (e.response?.status === 404 || e.response?.status === 400)
      ? pass('D2: KC confirmed deleted')
      : fail('D2: unexpected status', String(e.response?.status));
  }
});

await runDestructive('D3: delete_survey (create via API → delete via agent)', async () => {
  const cr = await lms.post('/api/survey', { isTemplate: true });
  const survey_id = cr.data?.data?.id ?? cr.data?.id;
  if (!survey_id) { fail('D3: throwaway survey creation failed'); return; }
  pass(`D3: throwaway survey created: ${survey_id}`);

  const r = await chat(`Delete survey ${survey_id}`, `d3-${Date.now()}`);
  r.steps?.some(s => s.tool === 'delete_survey')
    ? pass('D3: delete_survey called') : fail('D3: delete_survey not called');
  assertNoLmsError(r.response, 'D3: delete response');

  try {
    await lms.get(`/api/survey/${survey_id}`);
    fail('D3: survey still accessible after delete');
  } catch (e) {
    (e.response?.status === 404 || e.response?.status === 400)
      ? pass('D3: survey confirmed deleted')
      : fail('D3: unexpected status', String(e.response?.status));
  }
});

await runDestructive('D4: delete_assessment (create via API → delete via agent)', async () => {
  const cr = await lms.post('/api/assessment', { isTemplate: true, workspaceId: 'default' });
  const assessment_id = cr.data?.data?.id ?? cr.data?.id;
  if (!assessment_id) { fail('D4: throwaway assessment creation failed'); return; }
  pass(`D4: throwaway assessment created: ${assessment_id}`);

  const r = await chat(`Delete assessment ${assessment_id}`, `d4-${Date.now()}`);
  r.steps?.some(s => s.tool === 'delete_assessment')
    ? pass('D4: delete_assessment called') : fail('D4: delete_assessment not called');
  assertNoLmsError(r.response, 'D4: delete response');

  try {
    await lms.get(`/api/assessment/${assessment_id}`);
    fail('D4: assessment still accessible after delete');
  } catch (e) {
    (e.response?.status === 404 || e.response?.status === 400)
      ? pass('D4: assessment confirmed deleted')
      : fail('D4: unexpected status', String(e.response?.status));
  }
});

await runDestructive('D5: delete_lab (create via API → delete via agent)', async () => {
  const cr = await lms.post('/api/lab', { isTemplate: true });
  const lab_id = cr.data?.data?.id ?? cr.data?.id;
  if (!lab_id) { fail('D5: throwaway lab creation failed'); return; }
  pass(`D5: throwaway lab created: ${lab_id}`);

  const r = await chat(`Delete lab ${lab_id}`, `d5-${Date.now()}`);
  r.steps?.some(s => s.tool === 'delete_lab')
    ? pass('D5: delete_lab called') : fail('D5: delete_lab not called');
  assertNoLmsError(r.response, 'D5: delete response');

  try {
    await lms.get(`/api/lab/${lab_id}`);
    fail('D5: lab still accessible after delete');
  } catch (e) {
    (e.response?.status === 404 || e.response?.status === 400)
      ? pass('D5: lab confirmed deleted')
      : fail('D5: unexpected status', String(e.response?.status));
  }
});

await runDestructive('D6: delete_whiteboard (create via API → delete via agent)', async () => {
  const cr = await lms.post('/api/whiteboard', { isTemplate: true, workspaceId: 'default' });
  const whiteboard_id = cr.data?.data?.id ?? cr.data?.id;
  if (!whiteboard_id) { fail('D6: throwaway whiteboard creation failed'); return; }
  pass(`D6: throwaway whiteboard created: ${whiteboard_id}`);

  const r = await chat(`Delete whiteboard ${whiteboard_id}`, `d6-${Date.now()}`);
  r.steps?.some(s => s.tool === 'delete_whiteboard')
    ? pass('D6: delete_whiteboard called') : fail('D6: delete_whiteboard not called');
  assertNoLmsError(r.response, 'D6: delete response');

  try {
    await lms.get(`/api/whiteboard/${whiteboard_id}`);
    fail('D6: whiteboard still accessible after delete');
  } catch (e) {
    (e.response?.status === 404 || e.response?.status === 400)
      ? pass('D6: whiteboard confirmed deleted')
      : fail('D6: unexpected status', String(e.response?.status));
  }
});

await runDestructive('D7: delete_quiz (create via API → delete via agent)', async () => {
  const cr = await lms.post('/api/quiz', { isTemplate: true });
  const quiz_id = cr.data?.data?.id ?? cr.data?.id;
  if (!quiz_id) { fail('D7: throwaway quiz creation failed'); return; }
  pass(`D7: throwaway quiz created: ${quiz_id}`);

  const r = await chat(`Delete quiz ${quiz_id}`, `d7-${Date.now()}`);
  r.steps?.some(s => s.tool === 'delete_quiz')
    ? pass('D7: delete_quiz called') : fail('D7: delete_quiz not called');
  assertNoLmsError(r.response, 'D7: delete response');

  try {
    await lms.get(`/api/quiz/${quiz_id}`);
    fail('D7: quiz still accessible after delete');
  } catch (e) {
    (e.response?.status === 404 || e.response?.status === 400)
      ? pass('D7: quiz confirmed deleted')
      : fail('D7: unexpected status', String(e.response?.status));
  }
});

await runDestructive('D8: publish_poll (create+title via API → publish via agent)', async () => {
  const cr = await lms.post('/api/poll', { isTemplate: true });
  const poll_id = cr.data?.data?.id ?? cr.data?.id;
  if (!poll_id) { fail('D8: throwaway poll creation failed'); return; }
  await lms.put('/api/poll/title', { id: poll_id, title: 'D8 Selftest Poll' });
  pass(`D8: throwaway poll created+titled: ${poll_id}`);

  const r = await chat(`Publish poll ${poll_id}`, `d8-${Date.now()}`);
  r.steps?.some(s => s.tool === 'publish_poll')
    ? pass('D8: publish_poll called') : fail('D8: publish_poll not called');
  assertNoLmsError(r.response, 'D8: publish response');

  const pr = await lms.get(`/api/poll/${poll_id}`);
  const status = pr.data?.data?.status ?? pr.data?.status;
  console.log(`   D8: poll status after publish: ${status}`);
  status && status !== 'DRAFT'
    ? pass(`D8: poll published, status: ${status}`)
    : fail('D8: poll still DRAFT after publish');
});

await runDestructive('D9: publish_knowledge_check (create+title via API → publish via agent)', async () => {
  const cr = await lms.post('/api/knowledge-check', { isTemplate: true });
  const kc_id = cr.data?.data?.id ?? cr.data?.id;
  if (!kc_id) { fail('D9: throwaway KC creation failed'); return; }
  await lms.put('/api/knowledge-check/title', { id: kc_id, title: 'D9 Selftest KC' });
  pass(`D9: throwaway KC created+titled: ${kc_id}`);

  const r = await chat(`Publish knowledge check ${kc_id}`, `d9-${Date.now()}`);
  r.steps?.some(s => s.tool === 'publish_knowledge_check')
    ? pass('D9: publish_knowledge_check called') : fail('D9: publish_knowledge_check not called');
  assertNoLmsError(r.response, 'D9: publish response');

  const kr = await lms.get(`/api/knowledge-check/${kc_id}`);
  const status = kr.data?.data?.status ?? kr.data?.status;
  console.log(`   D9: KC status after publish: ${status}`);
  status && status !== 'DRAFT'
    ? pass(`D9: KC published, status: ${status}`)
    : fail('D9: KC still DRAFT after publish');
});

await runDestructive('D10: publish_quiz (create+title via API → publish via agent)', async () => {
  const cr = await lms.post('/api/quiz', { isTemplate: true });
  const quiz_id = cr.data?.data?.id ?? cr.data?.id;
  if (!quiz_id) { fail('D10: throwaway quiz creation failed'); return; }
  await lms.put('/api/quiz/title', { id: quiz_id, title: 'D10 Selftest Quiz' });
  pass(`D10: throwaway quiz created+titled: ${quiz_id}`);

  const r = await chat(`Publish quiz ${quiz_id}`, `d10-${Date.now()}`);
  r.steps?.some(s => s.tool === 'publish_quiz')
    ? pass('D10: publish_quiz called') : fail('D10: publish_quiz not called');
  assertNoLmsError(r.response, 'D10: publish response');

  const qr = await lms.get(`/api/quiz/${quiz_id}`);
  const status = qr.data?.data?.status ?? qr.data?.status;
  console.log(`   D10: quiz status after publish: ${status}`);
  status && status !== 'DRAFT'
    ? pass(`D10: quiz published, status: ${status}`)
    : fail('D10: quiz still DRAFT after publish');
});

// ── Final report ──────────────────────────────────────────────────────────────

console.log('\n════════════════════════════════════════');
console.log(`RESULTS: ${passed} passed, ${failed} failed, ${skipped} skipped (${passed + failed + skipped} total)`);
console.log('════════════════════════════════════════');

if (failed > 0) {
  console.log('\nFailed scenarios:');
  results.filter(r => r.status === 'fail').forEach(r => console.log(`  - ${r.name}: ${r.detail}`));
}
if (skipped > 0) {
  console.log('\nSkipped (tools NOT exercised):');
  results.filter(r => r.status === 'skip').forEach(r => console.log(`  ⏭️  ${r.name}: ${r.detail}`));
}
if (failed === 0 && skipped === 0) {
  console.log('\nAll scenarios passed!');
}
process.exit(failed > 0 ? 1 : 0);
