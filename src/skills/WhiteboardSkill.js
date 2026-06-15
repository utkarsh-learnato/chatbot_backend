/**
 * WhiteboardSkill — orchestrates whiteboard tools.
 *
 * Generates an Excalidraw diagram for a topic and uploads it to the LMS.
 * Supports three diagram types (chosen automatically from the topic, or forced
 * via `diagram_type`):
 *   - mindmap   — a central idea with related concepts radiating out
 *   - flowchart — an ordered, top-to-bottom sequence of steps
 *   - tree      — a hierarchy: root → branches → leaves
 *
 * All elements are properly BOUND (text→container, arrows→shapes) so the diagram
 * stays coherent when an instructor edits it in the LMS UI.
 */

import { getActiveToken, getActiveSessionId } from '../userContext.js';
import { getGroundingText } from '../uploadStore.js';
import { config } from '../config.js';
import {
  create_whiteboard, set_whiteboard_title, set_whiteboard_description,
  attach_whiteboard_to_course, get_course_whiteboards,
} from '../tools/whiteboardTools.js';
import { cleanupOnError } from './_cleanup.js';
import { generateWithLLM } from './_llm.js';
import { normalizeTitle } from './_validation.js';
import { WHITEBOARD_RULES, WHITEBOARD_MESSAGES } from './whiteboardRules.js';
import axios from 'axios';

// ─── Excalidraw element factory (with binding support) ────────────────────────

const PALETTE = {
  central: { strokeColor: '#1971c2', backgroundColor: '#e7f5ff' },
  branch:  { strokeColor: '#2f9e44', backgroundColor: '#ebfbee' },
  leaf:    { strokeColor: '#e8590c', backgroundColor: '#fff4e6' },
  step:    { strokeColor: '#1971c2', backgroundColor: '#e7f5ff' },
};

function makeFactory() {
  const ts = Date.now();
  const rnd = () => Math.floor(Math.random() * 2147483647);
  const id  = () => Math.random().toString(36).slice(2, 12);
  const base = (type, x, y, w, h, extra = {}) => ({
    id: id(), type,
    x: Math.round(x), y: Math.round(y),
    width: Math.round(Math.abs(w) || 1), height: Math.round(Math.abs(h) || 1),
    angle: 0, strokeColor: '#1e1e1e', backgroundColor: 'transparent',
    fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100,
    groupIds: [], frameId: null, roundness: null, boundElements: [], updated: ts,
    link: null, locked: false, seed: rnd(), version: 1, versionNonce: rnd(), isDeleted: false,
    ...extra,
  });
  return { base, id };
}

/** A node = a rounded rectangle with a text label bound to it. */
function node(F, text, x, y, w, h, style, fontSize) {
  x = Math.round(x); y = Math.round(y); w = Math.round(w); h = Math.round(h);
  const rectId = F.id(), textId = F.id();
  const rect = {
    ...F.base('rectangle', x, y, w, h, {
      strokeColor: style.strokeColor, backgroundColor: style.backgroundColor,
      fillStyle: 'solid', strokeWidth: 2, roundness: { type: 3 },
    }),
    id: rectId,
    boundElements: [{ type: 'text', id: textId }],
  };
  const th = Math.round(fontSize * 1.25);
  const txt = {
    ...F.base('text', x + 8, y + Math.round(h / 2 - th / 2), Math.max(w - 16, 10), th, {}),
    id: textId, text, originalText: text,
    fontSize, fontFamily: 1, textAlign: 'center', verticalAlign: 'middle',
    containerId: rectId, lineHeight: 1.25, baseline: Math.round(fontSize), autoResize: false,
  };
  return { id: rectId, rect, txt };
}

/** Distance from a rect's center to its edge along a unit vector (ux,uy). */
function edgeOffset(r, ux, uy) {
  const hw = r.width / 2, hh = r.height / 2;
  const tx = ux !== 0 ? hw / Math.abs(ux) : Infinity;
  const ty = uy !== 0 ? hh / Math.abs(uy) : Infinity;
  return Math.min(tx, ty);
}

/** An arrow bound to a source and target node (so it follows them when moved). */
function edge(F, from, to) {
  const a = from.rect, b = to.rect;
  const acx = a.x + a.width / 2, acy = a.y + a.height / 2;
  const bcx = b.x + b.width / 2, bcy = b.y + b.height / 2;
  const dx = bcx - acx, dy = bcy - acy, len = Math.hypot(dx, dy) || 1;
  const ux = dx / len, uy = dy / len;
  const sx = acx + ux * edgeOffset(a, ux, uy), sy = acy + uy * edgeOffset(a, ux, uy);
  const ex = bcx - ux * edgeOffset(b, ux, uy), ey = bcy - uy * edgeOffset(b, ux, uy);
  const adx = ex - sx, ady = ey - sy;
  const arrowId = F.id();
  const arrow = {
    ...F.base('arrow', sx, sy, adx, ady, {
      strokeColor: '#868e96', strokeWidth: 1.5, roughness: 0, roundness: { type: 2 },
    }),
    id: arrowId,
    width: Math.abs(adx) < 1 ? 1 : Math.round(adx),
    height: Math.abs(ady) < 1 ? 1 : Math.round(ady),
    points: [[0, 0], [Math.round(adx), Math.round(ady)]],
    lastCommittedPoint: null,
    startBinding: { elementId: from.id, focus: 0, gap: 6 },
    endBinding:   { elementId: to.id,   focus: 0, gap: 6 },
    startArrowhead: null, endArrowhead: 'arrow', elbowed: false,
  };
  from.rect.boundElements.push({ type: 'arrow', id: arrowId });
  to.rect.boundElements.push({ type: 'arrow', id: arrowId });
  return arrow;
}

function assemble(nodes, edges) {
  const elements = [];
  for (const n of nodes) { elements.push(n.rect, n.txt); }
  for (const e of edges) { elements.push(e); }
  return {
    type: 'excalidraw', version: 2, source: 'Learnato', elements,
    appState: { theme: 'light', viewBackgroundColor: '#ffffff', gridSize: null, zoom: { value: 1 }, scrollX: 0, scrollY: 0, collaborators: {} },
    files: {},
  };
}

// ─── Layouts ──────────────────────────────────────────────────────────────────

function mindMapLayout(F, title, concepts) {
  const cx = 900, cy = 450, cW = 200, cH = 72;
  const nodes = [], edges = [];
  const root = node(F, title, cx - cW / 2, cy - cH / 2, cW, cH, PALETTE.central, 18);
  nodes.push(root);
  const N = Math.max(concepts.length, 1);
  const r = Math.max(300, 58 * N);
  concepts.forEach((c, i) => {
    const ang = -Math.PI / 2 + (i * 2 * Math.PI) / N;
    const nx = cx + r * Math.cos(ang), ny = cy + r * Math.sin(ang);
    const w = 170, h = 56;
    const n = node(F, c, nx - w / 2, ny - h / 2, w, h, PALETTE.branch, 14);
    nodes.push(n); edges.push(edge(F, root, n));
  });
  return assemble(nodes, edges);
}

function flowchartLayout(F, title, steps) {
  const cx = 900; let y = 80;
  const nodes = [], edges = [];
  const tW = 260, tH = 64;
  const root = node(F, title, cx - tW / 2, y, tW, tH, PALETTE.central, 17);
  nodes.push(root); y += tH + 56;
  let prev = root;
  steps.forEach((s, i) => {
    const w = 280, h = 60;
    const n = node(F, `${i + 1}. ${s}`, cx - w / 2, y, w, h, PALETTE.step, 14);
    nodes.push(n); edges.push(edge(F, prev, n));
    prev = n; y += h + 50;
  });
  return assemble(nodes, edges);
}

function treeLayout(F, title, branches) {
  const nodes = [], edges = [];
  const leafW = 160, leafGap = 28, originX = 140;
  const slotCenter = (i) => originX + leafW / 2 + i * (leafW + leafGap);
  let slot = 0;
  branches.forEach((b) => {
    const kids = (b.children || []).slice(0, 5);
    b._kids = kids;
    if (!kids.length) { b._c = slotCenter(slot++); }
    else { const cs = kids.map(() => slotCenter(slot++)); b._kidC = cs; b._c = (cs[0] + cs[cs.length - 1]) / 2; }
  });
  const rootC = branches.length ? branches.reduce((a, b) => a + b._c, 0) / branches.length : slotCenter(0);
  const yRoot = 100, yBranch = 260, yLeaf = 420, rW = 220, rH = 64, bW = 170, bH = 54, leafH = 48;
  const root = node(F, title, rootC - rW / 2, yRoot, rW, rH, PALETTE.central, 17);
  nodes.push(root);
  branches.forEach((b) => {
    const bn = node(F, b.name, b._c - bW / 2, yBranch, bW, bH, PALETTE.branch, 14);
    nodes.push(bn); edges.push(edge(F, root, bn));
    (b._kids || []).forEach((k, ki) => {
      const lc = b._kidC[ki];
      const ln = node(F, k, lc - leafW / 2, yLeaf, leafW, leafH, PALETTE.leaf, 13);
      nodes.push(ln); edges.push(edge(F, bn, ln));
    });
  });
  return assemble(nodes, edges);
}

// A repeating loop: stages around a circle, each arrow leading to the next and
// the last looping back to the first. A central label names the cycle.
function cycleLayout(F, title, steps) {
  const cx = 900, cy = 470;
  const nodes = [], edges = [];
  const cW = 180, cH = 64;
  const center = node(F, title, cx - cW / 2, cy - cH / 2, cW, cH, PALETTE.central, 16);
  nodes.push(center);
  const N = Math.max(steps.length, 1);
  const r = Math.max(300, 62 * N);
  const ring = [];
  steps.forEach((s, i) => {
    const ang = -Math.PI / 2 + (i * 2 * Math.PI) / N;
    const nx = cx + r * Math.cos(ang), ny = cy + r * Math.sin(ang);
    const w = 170, h = 58;
    const n = node(F, `${i + 1}. ${s}`, nx - w / 2, ny - h / 2, w, h, PALETTE.step, 13);
    nodes.push(n); ring.push(n);
  });
  if (ring.length > 1) {
    for (let i = 0; i < ring.length; i++) edges.push(edge(F, ring[i], ring[(i + 1) % ring.length]));
  }
  return assemble(nodes, edges);
}

// A chronological timeline: a title header with stages laid out left-to-right,
// each connected to the next.
function timelineLayout(F, title, steps) {
  const nodes = [], edges = [];
  const startX = 140, y = 360, w = 200, h = 64, gap = 70;
  const n = Math.max(steps.length, 1);
  const totalW = n * w + (n - 1) * gap;
  const titleNode = node(F, title, startX + totalW / 2 - 110, 200, 220, 60, PALETTE.central, 17);
  nodes.push(titleNode);
  const row = [];
  steps.forEach((s, i) => {
    const x = startX + i * (w + gap);
    const sn = node(F, `${i + 1}. ${s}`, x, y, w, h, PALETTE.step, 13);
    nodes.push(sn); row.push(sn);
  });
  for (let i = 0; i < row.length - 1; i++) edges.push(edge(F, row[i], row[i + 1]));
  return assemble(nodes, edges);
}

// Two things contrasted side by side: a header per side with a stack of points
// underneath (no arrows — a comparison isn't a flow).
function comparisonLayout(F, title, left, right) {
  const nodes = [];
  const colW = 260, headH = 60, itemH = 50, gap = 18, leftX = 430, rightX = 740, topY = 150;
  const centerX = (leftX + rightX + colW) / 2;
  nodes.push(node(F, title, centerX - 140, 50, 280, 60, PALETTE.central, 17));
  const column = (x, col, style) => {
    nodes.push(node(F, col.name, x, topY, colW, headH, style, 15));
    (col.items || []).slice(0, 6).forEach((it, i) => {
      nodes.push(node(F, it, x, topY + headH + gap + i * (itemH + gap), colW, itemH, PALETTE.leaf, 13));
    });
  };
  column(leftX, left, PALETTE.branch);
  column(rightX, right, { strokeColor: '#9c36b5', backgroundColor: '#f8f0fc' });
  return assemble(nodes, []);
}

/**
 * Build an Excalidraw scene from a normalized spec.
 * Exported for unit testing.
 * @param {{diagramType:string, title:string, concepts?:string[], steps?:string[], branches?:Array}} spec
 * @returns {{ kind:string, data:object, summary:string[] }}
 */
export function buildWhiteboardDiagram(spec) {
  const F = makeFactory();
  const title = (spec.title || 'Topic').trim() || 'Topic';
  const steps    = (spec.steps    || []).filter(Boolean).slice(0, 8);
  const branches = (spec.branches || []).filter((b) => b && b.name).slice(0, 5);
  const concepts = (spec.concepts || []).filter(Boolean).slice(0, 8);
  const c = spec.comparison;
  const comparison = c && c.left && c.right && (c.left.items?.length || c.right.items?.length)
    ? { left:  { name: c.left.name  || 'Option A', items: (c.left.items  || []).filter(Boolean) },
        right: { name: c.right.name || 'Option B', items: (c.right.items || []).filter(Boolean) } }
    : null;

  if (spec.diagramType === 'flowchart' && steps.length) {
    return { kind: 'flowchart', data: flowchartLayout(F, title, steps), summary: steps };
  }
  if (spec.diagramType === 'tree' && branches.length) {
    return { kind: 'tree', data: treeLayout(F, title, branches), summary: branches.map((b) => b.name) };
  }
  if (spec.diagramType === 'cycle' && steps.length) {
    return { kind: 'cycle', data: cycleLayout(F, title, steps), summary: steps };
  }
  if (spec.diagramType === 'timeline' && steps.length) {
    return { kind: 'timeline', data: timelineLayout(F, title, steps), summary: steps };
  }
  if (spec.diagramType === 'comparison' && comparison) {
    const summary = [comparison.left.name, ...comparison.left.items, comparison.right.name, ...comparison.right.items];
    return { kind: 'comparison', data: comparisonLayout(F, title, comparison.left, comparison.right), summary };
  }
  // Default / fallback: mind map. If concepts are empty, synthesize from other fields.
  const fallback = concepts.length ? concepts
    : steps.length ? steps
    : branches.length ? branches.map((b) => b.name)
    : comparison ? [comparison.left.name, comparison.right.name]
    : ['Overview'];
  return { kind: 'mindmap', data: mindMapLayout(F, title, fallback.slice(0, 8)), summary: fallback.slice(0, 8) };
}

// ─── Content generation ───────────────────────────────────────────────────────

const ALLOWED_TYPES = new Set(['mindmap', 'flowchart', 'tree', 'cycle', 'timeline', 'comparison']);

async function generateSpec(topic, difficulty, forcedType) {
  const typeInstruction = forcedType && forcedType !== 'auto'
    ? `Use diagramType "${forcedType}".`
    : `Choose the most suitable diagramType:
- "flowchart" for a linear process/algorithm/procedure (ordered steps).
- "cycle" for a repeating process where the last step leads back to the first.
- "timeline" for events/stages in chronological order.
- "tree" for hierarchies, taxonomies, classifications (categories with sub-items).
- "comparison" for contrasting two things side by side (X vs Y, pros vs cons).
- "mindmap" for exploring related concepts around a central idea.`;

  const grounding = getGroundingText(getActiveSessionId());
  const groundNote = grounding
    ? `\nBase the diagram on the user's uploaded material below — derive the nodes/labels from it:\n"""\n${grounding}\n"""\n`
    : '';

  const prompt = `You are designing a learning whiteboard diagram for the topic "${topic}" at ${difficulty} level.${groundNote}
${typeInstruction}
Return ONLY JSON (no markdown), filling ONLY the field(s) for the chosen type:
{
  "diagramType": "mindmap" | "flowchart" | "tree" | "cycle" | "timeline" | "comparison",
  "title": "<short central label, 2-5 words>",
  "concepts": ["concept", "..."],                                  // mindmap: 5-8 items, 2-4 words each
  "steps": ["step", "..."],                                        // flowchart/cycle/timeline: 4-8 ordered items, 2-6 words each
  "branches": [{"name":"category","children":["item","item"]}],    // tree: 3-5 branches, each 2-4 children
  "comparison": {"left":{"name":"Side A","items":["point","point"]},"right":{"name":"Side B","items":["point","point"]}}  // comparison: 3-5 points per side
}`;

  let spec;
  try {
    let raw = (await generateWithLLM(prompt)).trim();
    const m = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (m) raw = m[1].trim();
    if (raw[0] !== '{') { const b = raw.match(/\{[\s\S]*\}/); if (b) raw = b[0]; }
    spec = JSON.parse(raw);
  } catch {
    spec = {};
  }

  let diagramType = forcedType && forcedType !== 'auto' ? forcedType : spec.diagramType;
  if (!ALLOWED_TYPES.has(diagramType)) diagramType = 'mindmap';

  return {
    diagramType,
    title: typeof spec.title === 'string' && spec.title.trim() ? spec.title.trim() : topic,
    concepts: Array.isArray(spec.concepts) ? spec.concepts : [],
    steps: Array.isArray(spec.steps) ? spec.steps : [],
    branches: Array.isArray(spec.branches) ? spec.branches : [],
    comparison: spec.comparison && typeof spec.comparison === 'object' ? spec.comparison : null,
  };
}

// ─── Skill ──────────────────────────────────────────────────────────────────

export const create_whiteboard_skill = {
  name: 'create_whiteboard_skill',
  description:
    'SKILL: Create a complete whiteboard with an AI-generated diagram end-to-end. ' +
    'Picks the best diagram style for the topic (mindmap, flowchart, tree, cycle, timeline, or comparison), ' +
    'builds an editable Excalidraw diagram, uploads it, and optionally attaches to a course.',
  input_schema: {
    type: 'object',
    properties: {
      title:        { type: 'string', description: 'Whiteboard title.' },
      topic:        { type: 'string', description: 'Topic for the diagram.' },
      diagram_type: { type: 'string', enum: ['auto', 'mindmap', 'flowchart', 'tree', 'cycle', 'timeline', 'comparison'], description: 'Diagram style. Default: auto (chosen from the topic).' },
      difficulty:   { type: 'string', enum: ['Beginner', 'Intermediate', 'Advanced'], description: 'Default: Beginner.' },
      course_id:    { type: 'string', description: 'Optional: attach to this course.' },
    },
    required: ['title', 'topic'],
  },
  execute: async ({ title, topic, diagram_type = 'auto', difficulty = WHITEBOARD_RULES.DEFAULT_DIFFICULTY, course_id }) => {
    const cleanTitle = normalizeTitle(title);
    if (!cleanTitle) return { error: WHITEBOARD_MESSAGES.titleRequired, recoverable: true };
    if (!topic || !String(topic).trim()) return { error: WHITEBOARD_MESSAGES.topicRequired, recoverable: true };

    // Step 1: Generate the diagram spec (type + content) via LLM
    const spec = await generateSpec(String(topic).trim(), difficulty, diagram_type);

    // Step 2: Build the Excalidraw scene (bound, editable elements)
    const { kind, data: excalidrawData, summary } = buildWhiteboardDiagram(spec);
    const excalidrawJs = `window.__LAB_CONTENT__ = ${JSON.stringify(excalidrawData)};`;
    const excalidrawBlob = new Blob([excalidrawJs]);

    // Step 3: Create whiteboard — TOOL: create_whiteboard
    const wbRes = await create_whiteboard.execute({});
    const whiteboard_id = wbRes.whiteboard_id;
    if (!whiteboard_id) throw new Error(WHITEBOARD_MESSAGES.createFailed);
    excalidrawBlob.name = `${whiteboard_id}.js`;

    return cleanupOnError('/api/whiteboard', whiteboard_id, async () => {
    // Step 4: Set title — TOOL: set_whiteboard_title
    await set_whiteboard_title.execute({ whiteboard_id, title: cleanTitle });

    // Step 5: Set description — TOOL: set_whiteboard_description
    await set_whiteboard_description.execute({
      whiteboard_id,
      description: `${kind} diagram covering: ${summary.join(', ')}.`,
    });

    // Step 6: Upload diagram — report failure honestly (don't claim success on a blank board)
    let diagramUploaded = false;
    let uploadError = null;
    try {
      const fd = new FormData();
      fd.append('excalidrawFile', excalidrawBlob, excalidrawBlob.name);
      const token = getActiveToken();
      await axios.post(`${config.lmsApiBaseUrl}/api/whiteboard/save/${whiteboard_id}`, fd, {
        timeout: config.toolTimeoutMs + 30000,
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      diagramUploaded = true;
    } catch (err) {
      uploadError = err.response?.data?.message || err.message;
    }

    // Step 7: Attach to course (optional) — TOOL: attach_whiteboard_to_course.
    // BEST-EFFORT: a bad course_id must not discard the whiteboard we just built.
    let attachedTo = null;
    let attachFailed = false;
    if (course_id) {
      try {
        await attach_whiteboard_to_course.execute({ course_id, whiteboard_id });
        attachedTo = course_id;
      } catch {
        attachFailed = true;
      }
    }
    const attachNote = attachedTo ? WHITEBOARD_MESSAGES.courseAttached
      : attachFailed ? WHITEBOARD_MESSAGES.courseAttachFailed : '';

    const baseMsg = `Whiteboard "${cleanTitle}" created as a ${kind} with ${summary.length} nodes: ${summary.join(', ')}.`;
    const message = diagramUploaded
      ? `${baseMsg}${attachNote}`
      : `${baseMsg} NOTE: the diagram image could not be uploaded (${uploadError}), so the board may appear empty — please try again or add it in the editor.${attachNote}`;

    return {
      status: diagramUploaded ? 'ok' : 'partial',
      whiteboard_id,
      title: cleanTitle,
      diagram_type: kind,
      nodes: summary,
      diagram_uploaded: diagramUploaded,
      upload_error: uploadError,
      attached_to_course: attachedTo,
      message,
    };
    });
  },
};

export const attach_whiteboard_skill = {
  name: 'attach_whiteboard_skill',
  description: 'SKILL: Attach a whiteboard to a course and confirm.',
  input_schema: {
    type: 'object',
    properties: {
      whiteboard_id: { type: 'string' },
      course_id:     { type: 'string' },
    },
    required: ['whiteboard_id', 'course_id'],
  },
  execute: async ({ whiteboard_id, course_id }) => {
    await attach_whiteboard_to_course.execute({ course_id, whiteboard_id });
    const verifyRes = await get_course_whiteboards.execute({ course_id });
    const wbs = verifyRes.whiteboards ?? [];
    return {
      status: 'ok',
      whiteboard_id,
      course_id,
      total_whiteboards_in_course: wbs.length,
      course_whiteboards: wbs.map(w => w.title),
      message: `Whiteboard attached. Course now has ${wbs.length} whiteboard(s): ${wbs.map(w => w.title).join(', ')}.`,
    };
  },
};
