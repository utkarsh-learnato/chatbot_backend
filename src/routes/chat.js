import { Router }        from 'express';
import multer            from 'multer';
import { runHybridAgent } from '../agent/loop.js';
import { extractText }   from '../fileExtract.js';
import { getMessages, setMessages } from '../agent/memory.js';
import { getToolSchemas, executeTool } from '../tools/registry.js';
import lmsClient                       from '../lmsClient.js';
import { requireAuth }               from '../middleware/auth.js';
import { userTokenStore }            from '../userContext.js';
import { setUpload, clearUpload }    from '../uploadStore.js';
import { config }                    from '../config.js';
import {
  hasBudget,
  deductTokens,
  getBudgetStatus,
  calcCost,
  resetUserUsage,
} from '../usage/tokenBudget.js';

const router = Router();

// True if an LLM provider error means the provider itself is unavailable
// (out of credits, bad key, quota/rate limit, overloaded) — vs a real request error.
function isProviderDown(err) {
  const status = err?.status ?? err?.response?.status;
  if (status === 401 || status === 403 || status === 429) return true;
  const msg = String(err?.message || err?.error?.message || '').toLowerCase();
  return /credit balance|billing|insufficient|quota|rate.?limit|overloaded|api key|unauthenticat|permission denied/.test(msg);
}

// Map a created resource (found in tool steps) → a navigable result card. The
// frontend renders this as a "blueprint" card with a link to open the item.
// Deep-link pattern (confirmed): {base}/builder/template/{route}/{id}
// (note: knowledge check's route slug uses an underscore — knowledge_check).
// The → on the result card deep-links straight to the created item's builder page:
//   {base}/builder/template/{route}/{id}
// This is the CORRECT redirect. If it crashes, it's the Learnato builder's
// cold-load bug (it renders before tenant features load — console shows
// "Tenant Features: Array(0)" → null.type), which must be fixed on the builder
// side OR avoided by navigating IN-APP (router push) once Sprout is embedded in
// the Learnato SPA. We also expose nav { type, id } so the host app can intercept
// the click and route internally instead of doing a hard (cold) page load.
const ARTIFACT_TYPES = [
  { idKey: 'quiz_id',       type: 'quiz',            label: 'Quiz',            icon: '📝', route: 'quiz' },
  { idKey: 'poll_id',       type: 'poll',            label: 'Poll',            icon: '📊', route: 'poll' },
  { idKey: 'survey_id',     type: 'survey',          label: 'Survey',          icon: '🗳️', route: 'survey' },
  { idKey: 'kc_id',         type: 'knowledge_check', label: 'Knowledge Check', icon: '✅', route: 'knowledge_check' },
  { idKey: 'whiteboard_id', type: 'whiteboard',      label: 'Whiteboard',      icon: '🧩', route: 'whiteboard' },
  { idKey: 'lab_id',        type: 'lab',             label: 'Lab',             icon: '🧪', route: 'lab' },
  { idKey: 'assessment_id', type: 'assessment',      label: 'Assessment',      icon: '📋', route: 'assessment' },
];
const TEMPLATE_PATH = 'builder/template';   // {base}/builder/template/{route}/{id}

// Scan this turn's tool steps for a created/edited resource and build a card.
function extractArtifact(steps = []) {
  if (!Array.isArray(steps)) return null;
  let found = null, title = null, count = null, durationSeconds = null, course = null;
  for (const s of steps) {
    const out = s.output ?? {};
    const inp = s.input ?? {};
    if (out.title) title = out.title; else if (inp.title) title = inp.title;
    if (out.questions_added != null) count = out.questions_added;
    else if (out.num_questions != null) count = out.num_questions;
    else if (Array.isArray(out.nodes)) count = out.nodes.length;
    if (out.duration_seconds != null) durationSeconds = out.duration_seconds;
    // Course is special: its builder URL differs from the template pattern, and
    // course_id appears as an INPUT on attach_* tools — so only treat it as a course
    // artifact when a course-CREATE step emits it.
    if ((s.tool === 'create_course_skill' || s.tool === 'create_course') && out.course_id) {
      course = { id: out.course_id, slug: out.course_type_slug || 'live' };
    }
    for (const t of ARTIFACT_TYPES) {
      const id = out[t.idKey] ?? inp[t.idKey];
      if (id) found = { ...t, id };   // keep the LAST matching resource of the turn
    }
  }
  const base = String(config.lmsApiBaseUrl || '').replace(/\/$/, '');
  // Prefer the course card when a course was created this turn (the headline artifact).
  if (course) {
    return {
      type: 'course', label: 'Course', icon: '🎓', id: course.id,
      title: title || 'Course', count: null, durationSeconds: null,
      url: base ? `${base}/builder/course/${course.slug}/overview/${course.id}` : null,
    };
  }
  if (!found) return null;
  return {
    type:  found.type,
    label: found.label,
    icon:  found.icon,
    id:    found.id,
    title: title || found.label,
    count,
    durationSeconds,
    url:   base ? `${base}/${TEMPLATE_PATH}/${found.route}/${found.id}` : null,
  };
}

// Multipart upload (in-memory, 5 MB cap) — handles binary files (PDF/Excel/Word).
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });
function handleFile(req, res, next) {
  upload.single('file')(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'File too large (max 5 MB).' });
      return res.status(400).json({ error: err.message });
    }
    next();
  });
}

// ── POST /api/chat ───────────────────────────────────────────────────────────

router.post('/chat', requireAuth, async (req, res, next) => {
  try {
    const { message, sessionId, model, agentMode, templateContext, templateContexts } = req.body;
    const planMode = agentMode === 'plan';   // 'plan' = propose a plan without building anything
    // Optional "Add template" context: one or more existing items the user attached.
    const rawTmpls = Array.isArray(templateContexts) ? templateContexts : (templateContext ? [templateContext] : []);
    const tmpls = rawTmpls
      .filter((t) => t && t.id && t.type)
      .map((t) => ({ type: String(t.type), id: String(t.id), title: String(t.title || '') }))
      .slice(0, 10);   // hard cap — keep the prompt small and the agent reliable

    if (!message || typeof message !== 'string' || !message.trim()) {
      return res.status(400).json({ error: 'message is required and must be a non-empty string.' });
    }
    if (message.length > 8000) {
      return res.status(400).json({ error: 'Your message is too long (max 8000 characters). For large content, attach a file with the + button.' });
    }
    if (!sessionId || typeof sessionId !== 'string') {
      return res.status(400).json({ error: 'sessionId is required.' });
    }

    const selectedModel = model ?? config.defaultModel;
    if (!['claude', 'gemini'].includes(selectedModel)) {
      return res.status(400).json({ error: 'model must be "claude" or "gemini".' });
    }

    const userId = req.user?.id ?? req.user?.userId ?? req.user?.sub ?? 'anonymous';

    // ── Budget pre-check ──────────────────────────────────────────────────────
    if (!await hasBudget(userId)) {
      const status = await getBudgetStatus(userId);
      return res.status(429).json({
        error: `Token budget exhausted. You have used all ${status.budget.toLocaleString()} allocated tokens. Please contact your admin to reset your budget.`,
        usage: {
          inputTokens:  0,
          outputTokens: 0,
          totalTokens:  0,
          costUsd:      0,
          budgetUsed:      status.used,
          budgetTotal:     status.budget,
          budgetRemaining: 0,
        },
      });
    }

    const history   = await getMessages(sessionId);
    const userToken = req.userToken;

    const bypassRouter = req.headers['x-router-bypass'] === '1';

    const runWith = (m) => userTokenStore.run({ token: userToken, model: m, sessionId }, () =>
      runHybridAgent({ sessionId, userMessage: message.trim(), history, model: m, bypassRouter, planMode, templateContext: tmpls.length ? tmpls : null }));

    // Provider failover: if the chosen model's provider is down (e.g. Claude out
    // of credits), retry once on the other model instead of hard-failing.
    let usedModel = selectedModel;
    let providerNote = '';
    let result;
    try {
      result = await runWith(selectedModel);
    } catch (err) {
      const fallback = selectedModel === 'claude' ? 'gemini' : 'claude';
      if (isProviderDown(err)) {
        usedModel = fallback;
        providerNote = `\n\n_(${selectedModel} was unavailable, so I used ${fallback}.)_`;
        result = await runWith(fallback);
      } else {
        throw err;
      }
    }

    await setMessages(sessionId, result.updatedHistory);
    if (providerNote) result.reply = (result.reply || '') + providerNote;

    // ── Token accounting ──────────────────────────────────────────────────────
    const { inputTokens = 0, outputTokens = 0 } = result.usage ?? {};
    const totalTokens = inputTokens + outputTokens;
    const costUsd     = calcCost(usedModel, inputTokens, outputTokens);

    const budgetAfter = await deductTokens(userId, totalTokens);

    const navStep = result.steps?.find((s) => s.tool === 'navigate_user' && s.output?.navigation);
    const navigation = navStep?.output?.navigation ?? null;

    // Interactive clarifying-questions card (from ask_clarifying_questions).
    const qStep = result.steps?.find((s) => s.tool === 'ask_clarifying_questions' && s.output?.clarifying);
    const clarifying = qStep?.output?.clarifying ?? null;

    return res.json({
      response: result.reply,
      steps:    result.steps,
      navigation,
      clarifying,                                 // { intro, questions:[{question, options[]}] } or null
      artifact: extractArtifact(result.steps),   // result card (created/edited item)
      sessionId,
      usage: {
        inputTokens,
        outputTokens,
        totalTokens,
        costUsd:         parseFloat(costUsd.toFixed(6)),
        budgetUsed:      budgetAfter.used,
        budgetTotal:     budgetAfter.budget,
        budgetRemaining: budgetAfter.remaining,
      },
    });
  } catch (err) {
    next(err);
  }
});

// ── POST /api/ai/tweak ─────────────────────────────────────────────────────────
// Natural-language EDIT of an existing item (the Figma "Tweaks" bar). Edit-in-place:
// the LMS has no version API, so a tweak mutates the SAME item via the update_/set_
// tools; "Tweak N" history is the frontend's concern. Stateless — the FE sends the
// item type + id + instruction each call.
const TWEAK_TYPES = {
  poll:            { getTool: 'get_poll',            idArg: 'poll_id',       label: 'poll' },
  quiz:            { getTool: 'get_quiz',            idArg: 'quiz_id',       label: 'quiz' },
  survey:          { getTool: 'get_survey',          idArg: 'survey_id',     label: 'survey' },
  knowledge_check: { getTool: 'get_knowledge_check', idArg: 'kc_id',         label: 'knowledge check' },
  assessment:      { getTool: 'get_assessment',      idArg: 'assessment_id', label: 'assessment' },
  lab:             { getTool: 'get_lab',             idArg: 'lab_id',        label: 'lab' },
  whiteboard:      { getTool: 'get_whiteboard',      idArg: 'whiteboard_id', label: 'whiteboard' },
  course:          { getTool: 'get_course',          idArg: 'course_id',     label: 'course' },
};

router.post('/ai/tweak', requireAuth, async (req, res, next) => {
  try {
    const { type, id, instruction, model, sessionId } = req.body;
    const cfg = TWEAK_TYPES[type];
    if (!cfg)                  return res.status(400).json({ error: `Unknown type. Use one of: ${Object.keys(TWEAK_TYPES).join(', ')}.` });
    if (!id || typeof id !== 'string')             return res.status(400).json({ error: 'id is required.' });
    if (!instruction || typeof instruction !== 'string' || !instruction.trim())
      return res.status(400).json({ error: 'instruction is required and must be a non-empty string.' });
    if (instruction.length > 4000) return res.status(400).json({ error: 'instruction is too long (max 4000 characters).' });

    const selectedModel = model ?? config.defaultModel;
    if (!['claude', 'gemini'].includes(selectedModel)) return res.status(400).json({ error: 'model must be "claude" or "gemini".' });

    const userId = req.user?.id ?? req.user?.userId ?? req.user?.sub ?? 'anonymous';
    if (!await hasBudget(userId)) {
      const status = await getBudgetStatus(userId);
      return res.status(429).json({ error: `Token budget exhausted (${status.budget.toLocaleString()} tokens used).` });
    }

    const userToken = req.userToken;
    const sid = (typeof sessionId === 'string' && sessionId) ? sessionId : `tweak-${id}`;

    const run = (m) => userTokenStore.run({ token: userToken, model: m, sessionId: sid }, async () => {
      // Fetch the current item so the model edits against real content (best-effort).
      let snippet = '(could not load current content)';
      try {
        const cur = await executeTool(cfg.getTool, { [cfg.idArg]: id });
        if (cur && !cur.error) snippet = JSON.stringify(cur).slice(0, 3000);
      } catch { /* grounding is best-effort */ }

      const userMessage =
        `TWEAK an existing ${cfg.label}. It ALREADY EXISTS (id: "${id}"). Apply the requested change ` +
        `IN PLACE using the update_/set_ tools for this ${cfg.label}. Do NOT create a new ${cfg.label}; ` +
        `do NOT call any create_*_skill or auto_create_* tool.\n\n` +
        `Current ${cfg.label} (reference):\n"""\n${snippet}\n"""\n\n` +
        `Requested change: ${instruction.trim()}\n\n` +
        `After applying it, reply with a one-line summary of exactly what changed.`;

      return runHybridAgent({
        sessionId: sid, userMessage, history: [], model: m,
        templateContext: [{ type, id, title: '' }],
      });
    });

    // Provider failover (same policy as /chat).
    let usedModel = selectedModel, result;
    try {
      result = await run(selectedModel);
    } catch (err) {
      const fallback = selectedModel === 'claude' ? 'gemini' : 'claude';
      if (isProviderDown(err)) { usedModel = fallback; result = await run(fallback); }
      else throw err;
    }

    const { inputTokens = 0, outputTokens = 0 } = result.usage ?? {};
    const budgetAfter = await deductTokens(userId, inputTokens + outputTokens);

    return res.json({
      status: 'ok',
      type,
      id,
      changeSummary: result.reply,
      steps: result.steps,
      artifact: extractArtifact(result.steps),
      usage: {
        inputTokens, outputTokens, totalTokens: inputTokens + outputTokens,
        costUsd: parseFloat(calcCost(usedModel, inputTokens, outputTokens).toFixed(6)),
        budgetUsed: budgetAfter.used, budgetTotal: budgetAfter.budget, budgetRemaining: budgetAfter.remaining,
      },
    });
  } catch (err) {
    next(err);
  }
});

// ── GET /api/health ──────────────────────────────────────────────────────────

router.get('/health', (_req, res) => {
  res.json({ status: 'ok', ts: new Date().toISOString() });
});

// ── GET /api/tools ───────────────────────────────────────────────────────────

router.get('/tools', (_req, res) => {
  const schemas = getToolSchemas().map(({ name, description }) => ({ name, description }));
  res.json({ count: schemas.length, tools: schemas });
});

// ── POST /api/upload ─────────────────────────────────────────────────────────
// Attach a file (PDF/Excel/Word/CSV/TXT/JSON/MD) to a session. The frontend sends
// it as multipart; we extract text on the server; ingest_uploaded_content then
// grounds content in it.

router.post('/upload', requireAuth, handleFile, async (req, res) => {
  const sessionId = req.body?.sessionId;
  if (!sessionId || typeof sessionId !== 'string') {
    return res.status(400).json({ error: 'sessionId is required.' });
  }
  if (!req.file) return res.status(400).json({ error: 'file is required.' });

  let text;
  try {
    text = await extractText(req.file.originalname, req.file.mimetype, req.file.buffer);
  } catch (e) {
    if (e.code === 'UNSUPPORTED_TYPE') return res.status(415).json({ error: e.message });
    return res.status(500).json({ error: 'Could not read the file: ' + e.message });
  }
  if (!text || !text.trim()) {
    return res.status(422).json({ error: 'No text could be extracted from this file (a scanned/image PDF needs OCR, which is not supported).' });
  }
  const info = setUpload(sessionId, { filename: req.file.originalname, text });
  return res.json({ status: 'ok', ...info });
});

// ── DELETE /api/upload ───────────────────────────────────────────────────────

router.delete('/upload', requireAuth, (req, res) => {
  const sessionId = req.body?.sessionId || req.query?.sessionId;
  if (!sessionId) return res.status(400).json({ error: 'sessionId is required.' });
  clearUpload(sessionId);
  return res.json({ status: 'ok' });
});

// ── GET /api/budget ──────────────────────────────────────────────────────────

router.get('/budget', requireAuth, async (req, res) => {
  const userId = req.user?.id ?? req.user?.userId ?? req.user?.sub ?? 'anonymous';
  res.json(await getBudgetStatus(userId));
});

// ── POST /api/budget/reset ───────────────────────────────────────────────────

router.post('/budget/reset', requireAuth, async (req, res) => {
  const userId = req.user?.id ?? req.user?.userId ?? req.user?.sub ?? 'anonymous';
  await resetUserUsage(userId);
  res.json({ status: 'ok', userId, message: 'Token usage reset to 0.' });
});

// ── GET /api/templates/:type ─────────────────────────────────────────────────
// Lists the instructor's existing templates of a feature type, for the
// "Add template" picker. Each type is sourced either from a list-* tool or a
// direct LMS endpoint (courses/project have no dedicated list tool).
const COURSE_BODY = { filter: { sortBy: 'LAST_MODIFIED' }, pagination: { page: 1, limit: 30 } };
const LIST_BODY   = { filter: { mode: 'FOLDER', status: 'ALL' }, searchText: '' };
const TEMPLATE_SOURCES = {
  poll:            { tool: 'list_polls' },
  quiz:            { tool: 'list_quizzes' },
  survey:          { tool: 'list_surveys' },
  knowledge_check: { tool: 'list_knowledge_checks' },
  assessment:      { tool: 'list_assessments' },
  lab:             { tool: 'list_labs' },
  whiteboard:      { tool: 'list_whiteboards' },
  ilt:             { post: '/api/course/creator/list/group',      body: COURSE_BODY },  // Instructor-Led Training
  self_paced:      { post: '/api/course/creator/list/self_paced', body: COURSE_BODY },
  project:         { post: '/api/project/list',                   body: LIST_BODY },
  trego:           { post: '/api/trego/list',                     body: LIST_BODY },     // endpoint TBD — fails gracefully
};

// Deep-find the templates array in any list response (tool result OR raw res.data),
// skipping "folders" arrays (which also carry titles) and the status flag.
function findTemplateArray(obj, depth = 0) {
  if (depth > 5 || !obj || typeof obj !== 'object') return null;
  if (Array.isArray(obj)) return obj.some((x) => x && x.id) ? obj : null;
  let best = null;
  for (const [k, v] of Object.entries(obj)) {
    if (k === 'status' || k.toLowerCase() === 'folders') continue;
    const found = findTemplateArray(v, depth + 1);
    if (found && (!best || found.length > best.length)) best = found;
  }
  if (!best && Array.isArray(obj.folders) && obj.folders.some((x) => x && x.id)) best = obj.folders;
  return best;
}
function normalizeTemplates(raw) {
  const arr = findTemplateArray(raw) || [];
  return arr
    .filter((t) => t && t.id && !t.isDeleted)
    .map((t) => ({
      id: t.id,
      title: t.title || t.name || '(untitled)',
      updatedAt: t.updatedAt || t.lastModified || t.modifiedAt || t.createdAt || null,
    }))
    .slice(0, 100);
}

router.get('/templates/:type', requireAuth, async (req, res) => {
  const src = TEMPLATE_SOURCES[req.params.type];
  if (!src) return res.status(400).json({ error: 'Unknown template type.', templates: [] });
  try {
    const raw = await userTokenStore.run({ token: req.userToken }, async () => {
      if (src.tool) {
        const r = await executeTool(src.tool, {});
        if (r?.error) throw new Error(r.error);
        return r;
      }
      const r = await lmsClient.post(src.post, src.body);  // direct endpoint (courses/project/trego)
      return r.data;
    });
    res.json({ type: req.params.type, templates: normalizeTemplates(raw) });
  } catch (e) {
    res.status(502).json({ error: e.lmsMessage || e.message, templates: [] });
  }
});

export default router;
