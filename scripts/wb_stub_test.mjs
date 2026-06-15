/**
 * Integration test for create_whiteboard_skill against a LOCAL stub LMS,
 * so it runs even while the real whiteboard service is down.
 * Verifies: end-to-end flow, the uploaded Excalidraw payload, and honest
 * upload-failure reporting.
 */
import 'dotenv/config';
import express from 'express';

let uploadedBody = null;
let failNextUpload = false;
const app = express();
app.use(express.json());
app.post('/api/whiteboard', (_q, r) => r.json({ data: { id: 'wb-stub-1' } }));
app.put('/api/whiteboard/title', (_q, r) => r.json({ data: {} }));
app.put('/api/whiteboard/description', (_q, r) => r.json({ data: {} }));
app.post('/api/whiteboard/course', (_q, r) => r.json({ data: {} }));
app.post('/api/whiteboard/save/:id', (req, res) => {
  if (failNextUpload) return res.status(503).json({ message: 'stub upload down' });
  const chunks = [];
  req.on('data', (d) => chunks.push(d));
  req.on('end', () => { uploadedBody = Buffer.concat(chunks).toString('utf8'); res.json({ ok: true }); });
});
const srv = app.listen(0);
const port = srv.address().port;

// Point the app config at the stub BEFORE importing the skill (config reads env at load)
process.env.LMS_API_BASE_URL = `http://localhost:${port}`;
process.env.LMS_API_AUTH_TOKEN = 'stub-token';

const { create_whiteboard_skill } = await import('../src/skills/WhiteboardSkill.js');

function validateScene(scene) {
  const byId = Object.fromEntries(scene.elements.map((e) => [e.id, e]));
  const errs = [];
  for (const t of scene.elements.filter((e) => e.type === 'text')) {
    if (!byId[t.containerId]) errs.push('text without container');
  }
  for (const a of scene.elements.filter((e) => e.type === 'arrow')) {
    if (!byId[a.startBinding?.elementId] || !byId[a.endBinding?.elementId]) errs.push('arrow unbound');
  }
  return errs;
}

let pass = 0, fail = 0;
const ok = (c, m) => { console.log((c ? '  ✅ ' : '  ❌ ') + m); c ? pass++ : fail++; };

// ── Test 1: happy path (tree forced) ──
console.log('\n── Test 1: full flow, diagram_type=tree ──');
let out = await create_whiteboard_skill.execute({ title: 'Stub Tree', topic: 'classification of data structures', diagram_type: 'tree' });
ok(out.status === 'ok', `status=ok (got ${out.status})`);
ok(out.diagram_uploaded === true, 'diagram_uploaded=true');
ok(out.whiteboard_id === 'wb-stub-1', 'whiteboard_id returned');
ok(Array.isArray(out.nodes) && out.nodes.length > 0, `nodes=${out.nodes?.length}`);
const m = uploadedBody && uploadedBody.match(/window\.__LAB_CONTENT__ = (\{[\s\S]*?\});/);
ok(!!m, 'upload contained excalidraw payload');
if (m) {
  const scene = JSON.parse(m[1]);
  ok(scene.type === 'excalidraw' && Array.isArray(scene.elements), 'uploaded scene is valid excalidraw');
  const errs = validateScene(scene);
  ok(errs.length === 0, `uploaded scene bindings valid (${errs.join('; ') || 'all bound'})`);
  ok(out.diagram_type === 'tree', `diagram_type=tree (got ${out.diagram_type})`);
}

// ── Test 2: honest reporting when upload fails ──
console.log('\n── Test 2: upload failure is reported honestly ──');
failNextUpload = true;
out = await create_whiteboard_skill.execute({ title: 'Stub Fail', topic: 'mind map of REST', diagram_type: 'mindmap' });
ok(out.status === 'partial', `status=partial (got ${out.status})`);
ok(out.diagram_uploaded === false, 'diagram_uploaded=false');
ok(/could not be uploaded/i.test(out.message), 'message warns the board may be empty');
failNextUpload = false;

// ── Test 3: blank title rejected before any LMS call ──
console.log('\n── Test 3: validation ──');
out = await create_whiteboard_skill.execute({ title: '   ', topic: 'x' });
ok(!!out.error && /non-empty title/i.test(out.error), 'blank title rejected: ' + JSON.stringify(out.error));

console.log(`\nSUMMARY  ✅ ${pass}  ❌ ${fail}`);
srv.close();
process.exit(fail ? 1 : 0);
