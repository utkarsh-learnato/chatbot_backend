/**
 * LabSkill — orchestrates lab tools.
 */

import { getActiveToken, getActiveSessionId } from '../userContext.js';
import { getGroundingText } from '../uploadStore.js';
import { config } from '../config.js';
import lmsClient from '../lmsClient.js';
import {
  create_lab, set_lab_description, set_lab_expertise_level, set_lab_settings,
  submit_lab, attach_lab_to_course, get_course_labs,
} from '../tools/labTools.js';
import { cleanupOnError } from './_cleanup.js';
import { generateWithLLM } from './_llm.js';
import { normalizeTitle, TITLE_REQUIRED_MSG } from './_validation.js';
import { parseDuration } from './pollRules.js';   // shared minutes/seconds → seconds helper
import { LAB_RULES, LAB_MESSAGES } from './labRules.js';
import axios from 'axios';

function editorId() { return Math.random().toString(36).slice(2, 12); }

function mdToHtml(text) {
  return (text || '')
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
    .replace(/\*(.+?)\*/g, '<i>$1</i>')
    .replace(/`(.+?)`/g, (_, c) => `<code>${c.replace(/</g,'&lt;').replace(/>/g,'&gt;')}</code>`);
}

function toEditorBlocks(sections) {
  return sections.flatMap(s => {
    const id = editorId();
    switch (s.type) {
      case 'header':    return { id, type: 'header',    data: { text: s.text, level: s.level || 2 } };
      case 'code':      return { id, type: 'code',      data: { code: s.code || '' } };
      case 'alert':     return { id, type: 'alert',     data: { type: s.alertType || 'info', message: mdToHtml(s.text || ''), align: 'left' } };
      case 'list':      return (s.items || []).map((item, i) => ({ id: editorId(), type: 'paragraph', data: { text: mdToHtml(`${i + 1}. ${item}`) } }));
      default:          return { id, type: 'paragraph', data: { text: mdToHtml(s.text || '') } };
    }
  });
}

export const create_lab_skill = {
  name: 'create_lab_skill',
  description:
    'SKILL: Create a complete lab end-to-end. Generates hands-on instructions via AI, ' +
    'creates the lab, sets description/expertise/duration, uploads content to GCS, ' +
    'and optionally attaches to a course.',
  input_schema: {
    type: 'object',
    properties: {
      title:      { type: 'string', description: 'Lab title.' },
      topic:      { type: 'string', description: 'Topic for the lab content.' },
      difficulty: { type: 'string', enum: ['Beginner', 'Intermediate', 'Advanced'], description: 'Default: Beginner.' },
      num_steps:  { type: 'number', description: 'Number of hands-on steps. Default: 5.' },
      duration:   { type: 'string', description: 'Optional: the "Duration of lab?" answer (e.g. "30 mins"). Overrides the duration otherwise derived from the step count.' },
      course_id:  { type: 'string', description: 'Optional: attach to this course.' },
    },
    required: ['title', 'topic'],
  },
  execute: async ({ title, topic, difficulty = LAB_RULES.DEFAULT_DIFFICULTY, num_steps = LAB_RULES.DEFAULT_STEPS, duration, course_id }) => {
    // Validate + normalize the title (was previously passed raw → blank/too-long titles 500'd)
    const cleanTitle = normalizeTitle(title);
    if (!cleanTitle) return { error: TITLE_REQUIRED_MSG, recoverable: true };

    // Step 1: Generate content — LLM (grounded in the uploaded file if present)
    const _g = getGroundingText(getActiveSessionId());
    const _gn = _g ? `\nBase the lab on the user's uploaded material:\n"""\n${_g}\n"""\n` : '';
    const genContent = await generateWithLLM(
      `Generate a ${difficulty} hands-on lab for "${topic}" with ${num_steps} practical steps.${_gn}
Return ONLY a JSON object:
{"description":"1-2 sentence description","sections":[
  {"type":"header","text":"string","level":2},
  {"type":"paragraph","text":"string"},
  {"type":"code","code":"string"},
  {"type":"list","style":"ordered","items":["step text"]},
  {"type":"alert","alertType":"info","text":"tip text"}
]}
IMPORTANT: In paragraph/list text, do NOT use backtick inline code with HTML tags.
Pure JSON only.`
    );
    let structured;
    try { structured = JSON.parse(genContent); }
    catch {
      const m = genContent.match(/\{[\s\S]*\}/);
      if (!m) return { error: LAB_MESSAGES.parseFailed, recoverable: true };
      try { structured = JSON.parse(m[0]); }
      catch { return { error: LAB_MESSAGES.parseFailed, recoverable: true }; }
    }

    const blocks = toEditorBlocks(structured.sections || []);
    const editorJSON = { time: Date.now(), blocks, version: '2.31.1' };
    const labJsContent = `window.__LAB_CONTENT__ = ${JSON.stringify(editorJSON)};`;
    const contentFileBlob = new Blob([labJsContent]);

    // Step 2: Create lab shell — TOOL: create_lab
    const labRes = await create_lab.execute({ title: cleanTitle });
    const lab_id = labRes.lab_id;
    if (!lab_id) throw new Error(LAB_MESSAGES.createFailed);

    return cleanupOnError('/api/lab', lab_id, async () => {
    contentFileBlob.name = `${lab_id}.js`;

    const flags = { descriptionSet: false, expertiseSet: false, settingsSet: false, contentSaved: false };

    // Step 3: Set description — TOOL: set_lab_description
    if (structured.description) {
      try { await set_lab_description.execute({ lab_id, description: structured.description }); flags.descriptionSet = true; } catch {}
    }

    // Step 4: Set expertise level — TOOL: set_lab_expertise_level
    const expertiseMap = { Beginner: 'BEGINNER', Intermediate: 'INTERMEDIATE', Advanced: 'ADVANCED' };
    try { await set_lab_expertise_level.execute({ lab_id, expertise_level: expertiseMap[difficulty] || 'BEGINNER' }); flags.expertiseSet = true; } catch {}

    // Step 5: Set duration — TOOL: set_lab_settings. Use the explicit "Duration of lab?"
    // answer when given; otherwise derive it from the step count.
    const durationSecs = (duration != null && String(duration).trim())
      ? parseDuration(duration)
      : Math.max(LAB_RULES.MIN_DURATION_SECONDS, num_steps * LAB_RULES.SECONDS_PER_STEP);
    try { await set_lab_settings.execute({ lab_id, duration_minutes: durationSecs / 60, auto_start: false }); flags.settingsSet = true; } catch {}

    // Step 6: Upload content to GCS — TOOL: (internal upload)
    try {
      const fd = new FormData();
      fd.append('labId', lab_id);
      fd.append('title', `Lab_Content_${lab_id}`);
      fd.append('orderNumber', '1');
      fd.append('contentFile', contentFileBlob, contentFileBlob.name);
      const token = getActiveToken();
      await axios.post(`${config.lmsApiBaseUrl}/api/lab/lab-contents`, fd, {
        timeout: config.toolTimeoutMs + 30000,
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      flags.contentSaved = true;
    } catch {
      try {
        await lmsClient.post('/api/lab/lab-contents', { labId: lab_id, title: `Lab_Content_${lab_id}`, orderNumber: 1 });
        await lmsClient.put('/api/lab/lab-contents', { labId: lab_id, content: JSON.stringify(editorJSON) });
        flags.contentSaved = true;
      } catch {}
    }

    // Step 7: Submit — TOOL: submit_lab
    await submit_lab.execute({ lab_id });

    // Step 8: Attach to course (optional) — TOOL: attach_lab_to_course. BEST-EFFORT:
    // a bad course_id must not discard the lab we just built.
    let attachedTo = null;
    let attachFailed = false;
    if (course_id) {
      try {
        await attach_lab_to_course.execute({ course_id, lab_ids: [lab_id] });
        attachedTo = course_id;
      } catch {
        attachFailed = true;
      }
    }

    return {
      status: 'ok',
      lab_id,
      title: cleanTitle,
      content_blocks: blocks.length,
      overview_set: [
        flags.descriptionSet && 'description',
        flags.expertiseSet && `expertise (${expertiseMap[difficulty] || 'BEGINNER'})`,
        flags.settingsSet && `duration (${Math.round(durationSecs / 60)} min)`,
      ].filter(Boolean),
      instructions_uploaded: flags.contentSaved,
      duration_seconds: flags.settingsSet ? durationSecs : null,
      attached_to_course: attachedTo,
      message: LAB_MESSAGES.created(cleanTitle, blocks.length)
        + (attachedTo ? LAB_MESSAGES.courseAttached : attachFailed ? LAB_MESSAGES.courseAttachFailed : ''),
    };
    });
  },
};

export const attach_lab_skill = {
  name: 'attach_lab_skill',
  description: 'SKILL: Attach a lab to a course and confirm.',
  input_schema: {
    type: 'object',
    properties: {
      lab_id:    { type: 'string' },
      course_id: { type: 'string' },
    },
    required: ['lab_id', 'course_id'],
  },
  execute: async ({ lab_id, course_id }) => {
    await attach_lab_to_course.execute({ course_id, lab_ids: [lab_id] });
    const verifyRes = await get_course_labs.execute({ course_id });
    const labs = verifyRes.labs ?? [];
    return {
      status: 'ok',
      lab_id,
      course_id,
      total_labs_in_course: labs.length,
      course_labs: labs.map(l => l.title),
      message: `Lab attached. Course now has ${labs.length} lab(s): ${labs.map(l => l.title).join(', ')}.`,
    };
  },
};
