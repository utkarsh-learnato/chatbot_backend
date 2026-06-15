/**
 * Non-destructive health check for the LMS Agent.
 *
 * Verifies every layer WITHOUT creating any data on the LMS:
 *   1. Tools + Skills load with valid schemas (structural)
 *   2. LLM APIs reachable + keys valid (Claude, Gemini — tiny live ping)
 *   3. LMS API reachable + auth token valid (read-only GETs only)
 *   4. Redis connection
 *   5. Our own Express endpoints (health, tools, guest-token)
 *
 * Usage: node scripts/healthcheck.mjs
 */

import 'dotenv/config';
import axios from 'axios';

let pass = 0, fail = 0, warn = 0;
const line = (s) => console.log(s);
const ok   = (n, d = '') => { line(`  ✅ ${n}${d ? ' — ' + d : ''}`); pass++; };
const bad  = (n, d = '') => { line(`  ❌ ${n}${d ? ' — ' + d : ''}`); fail++; };
const wrn  = (n, d = '') => { line(`  ⚠️  ${n}${d ? ' — ' + d : ''}`); warn++; };
const section = (s) => line(`\n=== ${s} ===`);

// ─────────────────────────────────────────────────────────────────────────────
// 1. TOOLS + SKILLS (structural — schema validity)
// ─────────────────────────────────────────────────────────────────────────────
async function checkRegistry() {
  section('1. TOOLS & SKILLS — schema validity');
  const { getToolSchemas } = await import('../src/tools/registry.js');
  const schemas = getToolSchemas();
  line(`  Registered tools (incl. skills): ${schemas.length}`);

  const skillNames = new Set([
    'create_assessment_skill','attach_assessment_skill',
    'create_knowledge_check_skill','attach_knowledge_check_skill',
    'create_lab_skill','attach_lab_skill',
    'create_poll_skill','attach_poll_skill',
    'create_quiz_skill','attach_quiz_skill',
    'create_survey_skill','attach_survey_skill',
    'create_whiteboard_skill','attach_whiteboard_skill',
  ]);

  let badSchema = 0;
  const seen = new Set();
  for (const s of schemas) {
    const problems = [];
    if (!s.name || typeof s.name !== 'string') problems.push('missing name');
    if (seen.has(s.name)) problems.push('DUPLICATE name');
    seen.add(s.name);
    if (!s.description || typeof s.description !== 'string') problems.push('missing description');
    if (!s.input_schema || typeof s.input_schema !== 'object') problems.push('missing input_schema');
    else if (s.input_schema.type !== 'object') problems.push(`input_schema.type=${s.input_schema.type}`);
    if (problems.length) { bad(s.name || '(unnamed)', problems.join(', ')); badSchema++; }
  }
  const foundSkills = schemas.filter((s) => skillNames.has(s.name)).length;

  if (badSchema === 0) ok(`All ${schemas.length} tool schemas valid`);
  ok(`Skills present: ${foundSkills}/${skillNames.size}`,
     foundSkills === skillNames.size ? 'all 7 skills (create+attach)' : 'SOME MISSING');
  if (foundSkills !== skillNames.size) {
    const missing = [...skillNames].filter((n) => !seen.has(n));
    wrn('Missing skills', missing.join(', '));
  }
  return schemas;
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. LLM APIs (live ping)
// ─────────────────────────────────────────────────────────────────────────────
async function checkLLMs() {
  section('2. LLM APIs — live ping');
  const tinyTools = [];
  const probe = { messages: [{ role: 'user', content: 'Reply with the single word: pong' }], tools: tinyTools, system: '' };

  // Claude
  try {
    const claude = await import('../src/llm/claude.js');
    const r = await claude.createMessage(probe);
    const txt = (r.content?.find?.((b) => b.type === 'text')?.text ?? '').trim().slice(0, 30);
    ok('Claude API', `stop=${r.stopReason}, in/out=${r.usage.inputTokens}/${r.usage.outputTokens}, reply="${txt}"`);
  } catch (e) {
    bad('Claude API', (e.status ? `HTTP ${e.status} ` : '') + (e.message || e).toString().slice(0, 120));
  }

  // Gemini
  try {
    const gemini = await import('../src/llm/gemini.js');
    const r = await gemini.createMessage(probe);
    const txt = (r.content?.find?.((b) => b.type === 'text')?.text ?? '').trim().slice(0, 30);
    ok('Gemini API', `stop=${r.stopReason}, in/out=${r.usage.inputTokens}/${r.usage.outputTokens}, reply="${txt}"`);
  } catch (e) {
    bad('Gemini API', (e.message || e).toString().slice(0, 120));
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. LMS API (read-only GETs — validates reachability + token)
// ─────────────────────────────────────────────────────────────────────────────
async function checkLMS() {
  section('3. LMS API — reachability + token (read-only)');
  const base  = process.env.LMS_API_BASE_URL;
  const token = process.env.LMS_API_AUTH_TOKEN;
  const lms = axios.create({
    baseURL: base,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    timeout: 30_000,
  });

  // Read-only metadata endpoints that need no ID and create nothing
  const endpoints = [
    ['/api/quiz/quiz-question-type',                          'quiz question types'],
    ['/api/poll/poll-question-type',                          'poll question types'],
    ['/api/knowledge-check/knowledge-check-question-type',    'KC question types'],
    ['/api/survey/survey-question-type',                      'survey question types'],
    ['/api/course/course-level',                              'course levels'],
    ['/api/course/category',                                  'course categories'],
    ['/api/data/languages',                                   'languages'],
    ['/api/assessment/assessment-folder/instructor/global',  'assessment folders'],
  ];

  let tokenValid = null;
  for (const [path, label] of endpoints) {
    try {
      const r = await lms.get(path);
      const n = Array.isArray(r.data) ? r.data.length
              : Array.isArray(r.data?.data) ? r.data.data.length
              : Array.isArray(r.data?.result) ? r.data.result.length : '?';
      ok(`GET ${path}`, `${r.status}, ${n} items (${label})`);
      tokenValid = true;
    } catch (e) {
      const st = e.response?.status;
      if (st === 401 || st === 403) { bad(`GET ${path}`, `${st} — TOKEN INVALID/EXPIRED`); tokenValid = false; }
      else bad(`GET ${path}`, (st ? `HTTP ${st} ` : '') + (e.lmsMessage || e.message || e).toString().slice(0, 100));
    }
  }
  if (tokenValid === true) ok('LMS_API_AUTH_TOKEN', 'accepted by LMS');
  else if (tokenValid === false) bad('LMS_API_AUTH_TOKEN', 'rejected — agent tool calls will 401');
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. Redis
// ─────────────────────────────────────────────────────────────────────────────
async function checkRedis() {
  section('4. Redis — session/budget store');
  try {
    const redis = (await import('../src/redis.js')).default;
    // ioredis auto-connects lazily; force a ping
    const pong = await Promise.race([
      redis.ping(),
      new Promise((_, rej) => setTimeout(() => rej(new Error('ping timeout 4s')), 4000)),
    ]);
    if (pong === 'PONG') ok('Redis PING', `${process.env.REDIS_HOST}:${process.env.REDIS_PORT}`);
    else wrn('Redis PING', `unexpected reply: ${pong}`);
    redis.disconnect();
  } catch (e) {
    wrn('Redis', (e.message || e).toString().slice(0, 120) + ' (non-fatal — falls back to in-memory)');
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. Our Express endpoints
// ─────────────────────────────────────────────────────────────────────────────
async function checkServer() {
  section('5. Express server endpoints (localhost:3000)');
  const app = axios.create({ baseURL: 'http://localhost:3000', timeout: 15_000, validateStatus: () => true });

  try {
    const h = await app.get('/api/health');
    h.status === 200 && h.data?.status === 'ok' ? ok('GET /api/health', JSON.stringify(h.data)) : bad('GET /api/health', `status ${h.status}`);
  } catch (e) { bad('GET /api/health', 'server not running? ' + (e.message || e)); return; }

  try {
    const t = await app.get('/api/tools');
    t.status === 200 && t.data?.count > 0 ? ok('GET /api/tools', `${t.data.count} tools`) : bad('GET /api/tools', `status ${t.status}`);
  } catch (e) { bad('GET /api/tools', e.message); }

  // auth gate
  try {
    const u = await app.post('/api/chat', { message: 'hi', sessionId: 'hc' });
    u.status === 401 ? ok('POST /api/chat (no token)', '401 as expected — auth gate works') : wrn('POST /api/chat (no token)', `expected 401, got ${u.status}`);
  } catch (e) { bad('POST /api/chat auth gate', e.message); }

  // guest-token proxy → LMS
  try {
    const g = await app.post('/api/auth/guest-token', {});
    g.status === 200 ? ok('POST /api/auth/guest-token', 'LMS auth proxy reachable') : wrn('POST /api/auth/guest-token', `status ${g.status}: ${JSON.stringify(g.data).slice(0,80)}`);
  } catch (e) { bad('POST /api/auth/guest-token', e.message); }
}

// ─────────────────────────────────────────────────────────────────────────────
(async () => {
  line('\n🔎 LMS Agent — full non-destructive health check\n');
  await checkRegistry().catch((e) => bad('Registry load', e.message));
  await checkLLMs();
  await checkLMS();
  await checkRedis();
  await checkServer();

  section('SUMMARY');
  line(`  ✅ pass: ${pass}    ❌ fail: ${fail}    ⚠️  warn: ${warn}`);
  line(fail === 0 ? '\n🎉 All critical checks passed.\n' : `\n⛔ ${fail} critical check(s) failed — see above.\n`);
  process.exit(fail === 0 ? 0 : 1);
})();
