/**
 * Auto-Create Tools - Single-call wrappers for quiz, poll, survey, knowledge check
 *
 * These tools automate the complete creation flow:
 * 1. Generate content using LLM
 * 2. Create the resource in LMS
 * 3. Add questions/items
 * 4. Save/Publish
 * 5. Return resource_id
 */

import axios from 'axios';
import lmsClient from '../lmsClient.js';
import { config } from '../config.js';
import { getLLM } from '../llm/index.js';
import { getActiveModel, getActiveToken } from '../userContext.js';

async function generateWithLLM(prompt) {
  const llm = getLLM(getActiveModel());
  const { content } = await llm.createMessage({
    messages: [{ role: 'user', content: prompt }],
    tools: [],
    system: '',
  });
  return content.find((b) => b.type === 'text')?.text ?? '';
}

// ────────────────────────────────────────────────────────────────────────────
// QUIZ
// ────────────────────────────────────────────────────────────────────────────

export const auto_create_quiz = {
  name: 'auto_create_quiz',
  description:
    'Create a complete quiz with questions in one call. Generates quiz questions on a topic, ' +
    'creates the quiz, adds all questions, and saves it. Returns quiz_id. ' +
    'This is the recommended way to create quizzes.',
  input_schema: {
    type: 'object',
    properties: {
      title: {
        type: 'string',
        description: 'Quiz title (e.g., "JavaScript Fundamentals Quiz").',
      },
      topic: {
        type: 'string',
        description: 'Topic/subject for auto-generated questions.',
      },
      num_questions: {
        type: 'number',
        description: 'Number of questions to generate. Default: 5.',
      },
      difficulty: {
        type: 'string',
        enum: ['Beginner', 'Intermediate', 'Advanced'],
        description: 'Difficulty level. Default: Beginner.',
      },
    },
    required: ['title', 'topic'],
  },
  execute: async ({
    title,
    topic,
    num_questions = 5,
    difficulty = 'Beginner',
  }) => {
    try {
      // Step 1: Generate questions
      const genPrompt = `Generate ${num_questions} multiple-choice quiz questions about "${topic}" at ${difficulty} level.
Return JSON array with this structure:
[
  {
    "title": "question text",
    "options": [
      {"text": "option 1", "isCorrect": true},
      {"text": "option 2", "isCorrect": false}
    ],
    "explanation": "why this answer is correct"
  }
]
Return ONLY valid JSON, no markdown.`;

      const genContent = await generateWithLLM(genPrompt);
      const questions = JSON.parse(genContent);

      // Step 2: Create quiz shell
      const quizBody = { isTemplate: true };
      const quizRes = await lmsClient.post('/api/quiz', quizBody);
      const quiz_id = quizRes.data?.data?.id ?? quizRes.data?.id;

      if (!quiz_id) throw new Error('Quiz creation failed');

      // Step 3: Create default module
      const modRes = await lmsClient.post('/api/quiz/quiz-module', {
        quizId: quiz_id,
        title: 'Questions',
      });
      const module_id = modRes.data?.data?.id ?? modRes.data?.id;

      // Step 4: Set title
      await lmsClient.put('/api/quiz/title', { id: quiz_id, title });

      // Step 5: Get question types
      const typesRes = await lmsClient.get('/api/quiz/quiz-question-type');
      // API returns { questionTypes: [...] } not { data: [...] }
      const questionTypes = typesRes.data?.data ?? typesRes.data?.questionTypes ?? [];
      const singleSelectType = questionTypes.find(
        (t) => t.shortName === 'SINGLE_SELECT' || t.name === 'SINGLE_SELECT' || t.name === 'Single Select Question'
      );

      if (!singleSelectType) throw new Error(`SINGLE_SELECT question type not found. Available: ${questionTypes.map(t=>t.shortName).join(', ')}`);

      // Step 6: Add questions
      for (const q of questions) {
        // Step 6a: Create question shell
        const qRes = await lmsClient.post('/api/quiz/quiz-question', {
          quizId: quiz_id,
          quizModuleId: module_id,
          quizQuestionTypeId: singleSelectType.id,
        });
        const question_id = qRes.data?.data?.id ?? qRes.data?.id;

        if (question_id) {
          // Step 6b: Set question content
          const qOptions = q.options.map((opt, i) => ({
            text: opt.text,
            order: i + 1,
            isCorrect: opt.isCorrect,
            explanation: q.explanation || '',
          }));

          await lmsClient.put('/api/quiz/quiz-question', {
            id: question_id,
            question: q.title,
            multiChoiceOptions: qOptions,
            points: 1,
            isMandatory: true,
          });
        }
      }

      // Step 7: Save quiz — correct endpoint is PUT /api/quiz with {id}
      await lmsClient.put('/api/quiz', { id: quiz_id });

      return {
        status: 'ok',
        quiz_id,
        message: `Quiz "${title}" created with ${questions.length} questions. Ready to publish or attach to course.`,
        next_steps: ['publish_quiz', 'attach_quiz_to_course'],
      };
    } catch (err) {
      throw new Error(`Failed to create quiz: ${err.message}`);
    }
  },
};

// ────────────────────────────────────────────────────────────────────────────
// POLL
// ────────────────────────────────────────────────────────────────────────────

export const auto_create_poll = {
  name: 'auto_create_poll',
  description:
    'Create a complete poll with questions in one call. Generates poll questions on a topic, ' +
    'creates the poll, adds all questions, and publishes it. Returns poll_id. ' +
    'This is the recommended way to create polls.',
  input_schema: {
    type: 'object',
    properties: {
      title: {
        type: 'string',
        description: 'Poll title (e.g., "Programming Language Preferences").',
      },
      topic: {
        type: 'string',
        description: 'Topic/subject for auto-generated poll questions.',
      },
      num_questions: {
        type: 'number',
        description: 'Number of poll questions to generate. Default: 3.',
      },
    },
    required: ['title', 'topic'],
  },
  execute: async ({ title, topic, num_questions = 3 }) => {
    try {
      // Step 1: Generate poll questions and options
      const genPrompt = `Generate ${num_questions} poll questions about "${topic}".
For each question, provide 3-4 answer options.
Return JSON array:
[
  {
    "title": "question text",
    "options": [
      {"text": "option 1"},
      {"text": "option 2"}
    ]
  }
]
Return ONLY valid JSON, no markdown.`;

      const genContent = await generateWithLLM(genPrompt);
      const questions = JSON.parse(genContent);

      // Step 2: Create poll
      const pollRes = await lmsClient.post('/api/poll', { isTemplate: true });
      const poll_id = pollRes.data?.data?.id ?? pollRes.data?.id;

      if (!poll_id) throw new Error('Poll creation failed');

      // Step 3: Set poll title
      await lmsClient.put('/api/poll/title', { id: poll_id, title });

      // Step 4: Add questions
      for (const q of questions) {
        const qRes = await lmsClient.post('/api/poll/poll-question', {
          pollId: poll_id,
          title: q.title,
        });
        const question_id = qRes.data?.data?.id ?? qRes.data?.id;

        if (question_id) {
          // Add options for this question
          for (const opt of q.options) {
            await lmsClient.post('/api/poll/poll-option', {
              questionId: question_id,
              text: opt.text,
            });
          }
        }
      }

      // Step 5: Submit poll
      await lmsClient.post('/api/poll/submit-poll', { pollId: poll_id });

      return {
        status: 'ok',
        poll_id,
        message: `Poll "${title}" created with ${questions.length} questions and published. Ready to attach to course.`,
        next_steps: ['attach_poll_to_course'],
      };
    } catch (err) {
      throw new Error(`Failed to create poll: ${err.message}`);
    }
  },
};

// ────────────────────────────────────────────────────────────────────────────
// SURVEY
// ────────────────────────────────────────────────────────────────────────────

export const auto_create_survey = {
  name: 'auto_create_survey',
  description:
    'Create a complete survey with questions in one call. Generates survey questions on a topic, ' +
    'creates the survey, adds all questions, and saves it. Returns survey_id. ' +
    'This is the recommended way to create surveys.',
  input_schema: {
    type: 'object',
    properties: {
      title: {
        type: 'string',
        description: 'Survey title (e.g., "Course Feedback Survey").',
      },
      topic: {
        type: 'string',
        description: 'Topic/subject for auto-generated survey questions.',
      },
      num_questions: {
        type: 'number',
        description: 'Number of survey questions to generate. Default: 5.',
      },
    },
    required: ['title', 'topic'],
  },
  execute: async ({ title, topic, num_questions = 5 }) => {
    try {
      // Step 1: Generate survey questions
      const genPrompt = `Generate ${num_questions} survey questions about "${topic}".
Use a variety of question types: open-ended, rating scales, multiple choice.
Return JSON array:
[
  {
    "title": "question text",
    "description": "optional description"
  }
]
Return ONLY valid JSON, no markdown.`;

      const genContent = await generateWithLLM(genPrompt);
      const questions = JSON.parse(genContent);

      // Step 2: Create survey
      const surveyRes = await lmsClient.post('/api/survey', { isTemplate: true });
      const survey_id = surveyRes.data?.data?.id ?? surveyRes.data?.id;

      if (!survey_id) throw new Error('Survey creation failed');

      // Step 3: Set survey title
      await lmsClient.put('/api/survey/title', { id: survey_id, title });

      // Step 4: Get question types
      const typesRes = await lmsClient.get('/api/survey/survey-question-type');
      const questionTypes = typesRes.data?.questionTypes ?? typesRes.data?.data ?? [];
      const shortTextType = questionTypes.find((t) => t.name === 'SHORT_TEXT' || t.shortName === 'SHORT_TEXT');

      if (!shortTextType) throw new Error('SHORT_TEXT question type not found');

      // Step 5: Add questions — POST creates shell, PUT {id,question} sets text
      for (const q of questions) {
        const qRes = await lmsClient.post('/api/survey/survey-question', {
          surveyId: survey_id,
          surveyQuestionTypeId: shortTextType.id,
        });
        const q_id = qRes.data?.data?.id ?? qRes.data?.id;
        if (q_id) {
          await lmsClient.put('/api/survey/survey-question', {
            id: q_id,
            question: q.title,
          });
        }
      }

      // Step 6: Submit survey — PUT /api/survey with {id}
      await lmsClient.put('/api/survey', { id: survey_id });

      return {
        status: 'ok',
        survey_id,
        message: `Survey "${title}" created with ${questions.length} questions. Ready to attach to course.`,
        next_steps: ['attach_survey_to_course'],
      };
    } catch (err) {
      throw new Error(`Failed to create survey: ${err.message}`);
    }
  },
};

// ────────────────────────────────────────────────────────────────────────────
// KNOWLEDGE CHECK
// ────────────────────────────────────────────────────────────────────────────

export const auto_create_knowledge_check = {
  name: 'auto_create_knowledge_check',
  description:
    'Create a complete knowledge check with questions in one call. Generates knowledge check questions on a topic, ' +
    'creates the knowledge check, adds all questions, and saves it. Returns knowledge_check_id. ' +
    'This is the recommended way to create knowledge checks.',
  input_schema: {
    type: 'object',
    properties: {
      title: {
        type: 'string',
        description: 'Knowledge check title (e.g., "REST API Concepts Check").',
      },
      topic: {
        type: 'string',
        description: 'Topic/subject for auto-generated knowledge check questions.',
      },
      num_questions: {
        type: 'number',
        description: 'Number of questions to generate. Default: 5.',
      },
      difficulty: {
        type: 'string',
        enum: ['Beginner', 'Intermediate', 'Advanced'],
        description: 'Difficulty level. Default: Beginner.',
      },
    },
    required: ['title', 'topic'],
  },
  execute: async ({
    title,
    topic,
    num_questions = 5,
    difficulty = 'Beginner',
  }) => {
    try {
      // Step 1: Generate questions
      const genPrompt = `Generate ${num_questions} true/false knowledge check questions about "${topic}" at ${difficulty} level.
Return JSON array:
[
  {
    "title": "statement to verify",
    "isTrue": true,
    "explanation": "why this statement is true/false"
  }
]
Return ONLY valid JSON, no markdown.`;

      const genContent = await generateWithLLM(genPrompt);
      const questions = JSON.parse(genContent);

      // Step 2: Create knowledge check
      const kcRes = await lmsClient.post('/api/knowledge-check', { isTemplate: true });
      const kc_id = kcRes.data?.data?.id ?? kcRes.data?.id;

      if (!kc_id) throw new Error('Knowledge check creation failed');

      // Step 3: Set knowledge check title
      await lmsClient.put('/api/knowledge-check/title', { id: kc_id, title });

      // Step 4: Get question types
      const typesRes = await lmsClient.get('/api/knowledge-check/knowledge-check-question-type');
      const questionTypes = typesRes.data?.data ?? [];
      const yesNoType = questionTypes.find((t) => t.name === 'YES_NO' || t.shortName === 'YES_NO');

      if (!yesNoType) throw new Error('YES_NO question type not found');

      // Step 5: Add questions
      for (const q of questions) {
        const options = [
          { text: 'True', isCorrect: q.isTrue },
          { text: 'False', isCorrect: !q.isTrue },
        ];

        await lmsClient.post('/api/knowledge-check/knowledge-check-question', {
          kcId: kc_id,
          kcQuestionTypeId: yesNoType.id,
          title: q.title,
          options,
          explanation: q.explanation || '',
        });
      }

      // Step 6: Submit knowledge check
      await lmsClient.post('/api/knowledge-check/submit-knowledge-check', { kcId: kc_id });

      return {
        status: 'ok',
        kc_id,
        message: `Knowledge check "${title}" created with ${questions.length} questions. Ready to attach to course.`,
        next_steps: ['publish_knowledge_check', 'attach_knowledge_check_to_course'],
      };
    } catch (err) {
      throw new Error(`Failed to create knowledge check: ${err.message}`);
    }
  },
};

// ────────────────────────────────────────────────────────────────────────────
// Shared helpers for file/form upload
// ────────────────────────────────────────────────────────────────────────────

async function multipartToLMS(method, path, fields) {
  const fd = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    if (value == null) continue;
    if (value instanceof Blob) {
      fd.append(key, value, value.name || `${key}.bin`); // filename is required for multer to treat it as a file
    } else {
      fd.append(key, value);
    }
  }
  const token = getActiveToken();
  try {
    return await axios[method](`${config.lmsApiBaseUrl}${path}`, fd, {
      timeout: config.toolTimeoutMs + 30000,
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
  } catch (err) {
    err.lmsMessage = err.response?.data?.message || err.response?.data?.error || err.message;
    throw err;
  }
}

const postMultipartToLMS = (path, fields) => multipartToLMS('post', path, fields);
const putMultipartToLMS  = (path, fields) => multipartToLMS('put',  path, fields);

// ────────────────────────────────────────────────────────────────────────────
// Editor.js block helpers
// ────────────────────────────────────────────────────────────────────────────

function editorId() {
  return Math.random().toString(36).slice(2, 12);
}

// Convert basic Markdown inline syntax to HTML for EditorJS paragraph blocks
function mdToHtml(text) {
  return (text || '')
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')  // **bold**
    .replace(/\*(.+?)\*/g,   '<i>$1</i>')    // *italic*
    .replace(/`(.+?)`/g, (_, code) =>        // `inline code` — escape HTML inside
      `<code>${code.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')}</code>`
    );
}

function toEditorBlocks(sections) {
  return sections.flatMap(s => {
    const id = editorId();
    switch (s.type) {
      case 'header':
        return { id, type: 'header', data: { text: s.text, level: s.level || 2 } };
      case 'code':
        return { id, type: 'code', data: { code: s.code || '' } };
      case 'list':
        // LMS editor has no list plugin — render each item as a numbered paragraph
        return (s.items || []).map((item, i) => ({
          id: editorId(),
          type: 'paragraph',
          data: { text: mdToHtml(`${i + 1}. ${item}`) },
        }));
      case 'alert':
        return { id, type: 'alert', data: { type: s.alertType || 'info', message: mdToHtml(s.text || ''), align: 'left' } };
      default:
        return { id, type: 'paragraph', data: { text: mdToHtml(s.text || '') } };
    }
  });
}

// ────────────────────────────────────────────────────────────────────────────
// Excalidraw mind map builder
// ────────────────────────────────────────────────────────────────────────────

function buildMindMap(topic, concepts) {
  const genId = () => Math.random().toString(36).slice(2, 14);
  const seed  = () => Math.floor(Math.random() * 2147483647);
  const ts    = Date.now();

  const base = (type, x, y, w, h, extra = {}) => ({
    id: genId(), type,
    x: Math.round(x), y: Math.round(y),
    width: Math.round(Math.abs(w) || 1),   // never zero/negative
    height: Math.round(Math.abs(h) || 1),
    angle: 0,
    strokeColor: '#1e1e1e', backgroundColor: 'transparent',
    fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid',
    roughness: 1, opacity: 100,
    groupIds: [], frameId: null,
    boundElements: [],              // [] not null — null crashes Excalidraw
    updated: ts, link: null, locked: false,
    seed: seed(),
    version: 1, versionNonce: seed(), isDeleted: false,
    ...extra,
  });

  const textEl = (x, y, w, h, content, fontSize = 14) => ({
    ...base('text', x, y, w, h),
    text: content, fontSize, fontFamily: 1,
    textAlign: 'center', verticalAlign: 'middle',
    baseline: Math.round(h * 0.8),
    containerId: null, originalText: content, lineHeight: 1.25, autoResize: true,
    roundness: null,
  });

  const elements = [];
  // cx=870, cy=350: centers mind map in LMS canvas (viewport offset ≈ 175px left, 0 top)
  const cx = 870, cy = 350, cW = 200, cH = 60;

  // Center node
  elements.push(base('rectangle', cx - cW / 2, cy - cH / 2, cW, cH, {
    strokeColor: '#1971c2', backgroundColor: '#e7f5ff',
    roundness: { type: 3, value: 8 },
  }));
  elements.push(textEl(cx - cW / 2, cy - 12, cW, 24, topic, 18));

  // Concept nodes in a circle
  const r = 280;
  for (let i = 0; i < concepts.length; i++) {
    const angle = (i / concepts.length) * 2 * Math.PI - Math.PI / 2;
    const nx = cx + r * Math.cos(angle);
    const ny = cy + r * Math.sin(angle);
    const nW = 160, nH = 50;

    elements.push(base('rectangle', nx - nW / 2, ny - nH / 2, nW, nH, {
      strokeColor: '#2f9e44', backgroundColor: '#ebfbee',
      strokeWidth: 1, roundness: { type: 3, value: 6 },
    }));
    elements.push(textEl(nx - nW / 2, ny - 10, nW, 20, concepts[i], 13));

    // Arrow — must have all required fields to avoid generateElementShape crash
    const dx = nx - cx, dy = ny - cy;
    const len = Math.sqrt(dx * dx + dy * dy) || 1;
    const sx = cx + (cW / 2) * (dx / len);
    const sy = cy + (cH / 2) * (dy / len);
    const ex = nx - (nW / 2) * (dx / len);
    const ey = ny - (nH / 2) * (dy / len);
    const aw = ex - sx, ah = ey - sy;

    elements.push({
      ...base('arrow', sx, sy, aw, ah, {
        strokeColor: '#868e96', strokeWidth: 1.5, roughness: 0,
        roundness: { type: 2 },   // required for linear elements
      }),
      width: Math.abs(aw) < 1 ? 1 : Math.round(aw),
      height: Math.abs(ah) < 1 ? 1 : Math.round(ah),
      points: [[0, 0], [Math.round(aw), Math.round(ah)]],
      lastCommittedPoint: null,
      startBinding: null, endBinding: null,
      startArrowhead: null, endArrowhead: 'arrow',
      elbowed: false,             // required — prevents elbow-arrow mode crash
    });
  }

  return {
    type: 'excalidraw',
    version: 2,
    source: 'Learnato',
    elements,
    appState: {
      theme: 'light',
      viewBackgroundColor: '#ffffff',
      zoom: { value: 0.75 },
      scrollX: null,
      scrollY: null,
      collaborators: {},
    },
    files: {},
  };
}

// ────────────────────────────────────────────────────────────────────────────
// LAB
// ────────────────────────────────────────────────────────────────────────────

export const auto_create_lab = {
  name: 'auto_create_lab',
  description:
    'Create a complete lab with AI-generated hands-on content in one call. ' +
    'Generates step-by-step instructions, code examples, and exercises for a topic, ' +
    'creates the lab, and saves the content. Returns lab_id. ' +
    'This is the recommended way to create labs.',
  input_schema: {
    type: 'object',
    properties: {
      title: {
        type: 'string',
        description: 'Lab title (e.g., "Python Variables Lab").',
      },
      topic: {
        type: 'string',
        description: 'Topic/subject for the lab content.',
      },
      difficulty: {
        type: 'string',
        enum: ['Beginner', 'Intermediate', 'Advanced'],
        description: 'Difficulty level. Default: Beginner.',
      },
      num_steps: {
        type: 'number',
        description: 'Number of hands-on steps to generate. Default: 5.',
      },
    },
    required: ['title', 'topic'],
  },
  execute: async ({ title, topic, difficulty = 'Beginner', num_steps = 5 }) => {
    try {
      // Step 1: Generate lab content
      const genPrompt = `Generate a ${difficulty} hands-on lab for "${topic}" with ${num_steps} practical steps.

Return ONLY a JSON object:
{
  "description": "string (1-2 sentence lab description)",
  "sections": [
    { "type": "header", "text": "string", "level": 2 },
    { "type": "paragraph", "text": "string" },
    { "type": "code", "code": "string (code example with comments)" },
    { "type": "list", "style": "ordered", "items": ["step text", "step text"] },
    { "type": "alert", "alertType": "info", "text": "tip or note text" }
  ]
}

Include: 1 intro header+paragraph, ${num_steps} numbered steps as a list, 1-2 code blocks, 1 tip/note alert.
IMPORTANT: In paragraph and list text, do NOT use inline backtick code with HTML tags (e.g. do not write \`<form>\`). Write tag names as plain text like "the form tag" or "the input element".
Pure JSON only.`;

      const genContent = await generateWithLLM(genPrompt);
      let structured;
      try {
        structured = JSON.parse(genContent);
      } catch {
        const m = genContent.match(/\{[\s\S]*\}/);
        if (!m) throw new Error('Failed to parse lab content');
        structured = JSON.parse(m[0]);
      }

      const blocks = toEditorBlocks(structured.sections || []);
      const editorJSON = { time: Date.now(), blocks, version: '2.31.1' };
      const editorContent = JSON.stringify(editorJSON);
      // Build the JS file the frontend reads: window.__LAB_CONTENT__ = {...};
      const labJsContent = `window.__LAB_CONTENT__ = ${editorContent};`;
      const contentFileBlob = new Blob([labJsContent]); // no explicit MIME type — server rejects with type set

      // Step 2: Create lab shell (title required at creation time)
      const labRes = await lmsClient.post('/api/lab', { isTemplate: true, title });
      const lab_id = labRes.data?.data?.id ?? labRes.data?.id;
      if (!lab_id) throw new Error('Lab creation failed');
      contentFileBlob.name = `${lab_id}.js`; // filename for multer

      const flags = { descriptionSet: false, expertiseSet: false, settingsSet: false, contentSaved: false };

      // Step 3: Set description (non-fatal)
      if (structured.description) {
        try {
          await lmsClient.put('/api/lab/description', { id: lab_id, description: structured.description });
          flags.descriptionSet = true;
        } catch { /* service may be temporarily unavailable */ }
      }

      // Step 4: Set expertise level (non-fatal)
      const expertiseMap = { Beginner: 'BEGINNER', Intermediate: 'INTERMEDIATE', Advanced: 'ADVANCED' };
      const expertiseLevel = expertiseMap[difficulty] || 'BEGINNER';
      try {
        await lmsClient.put('/api/lab/expertise-level', { id: lab_id, expertiseLevel });
        flags.expertiseSet = true;
      } catch { /* service may be temporarily unavailable */ }

      // Step 5: Set duration — 6 min per step, minimum 20 min
      const duration = Math.max(1200, num_steps * 360);
      try {
        await lmsClient.put('/api/lab/settings', { id: lab_id, duration, autoStartEnabled: false });
        flags.settingsSet = true;
      } catch { /* service may be temporarily unavailable */ }

      // Step 6: POST with contentFile — creates DB record + uploads JS file to GCS in one call
      try {
        await postMultipartToLMS('/api/lab/lab-contents', {
          labId:       lab_id,
          title:       `Lab_Content_${lab_id}`,
          orderNumber: '1',
          contentFile: contentFileBlob,
        });
        flags.contentSaved = true;
      } catch {
        // Fallback: JSON-only save to DB
        try {
          await lmsClient.post('/api/lab/lab-contents', { labId: lab_id, title: `Lab_Content_${lab_id}`, orderNumber: 1 });
          await lmsClient.put('/api/lab/lab-contents', { labId: lab_id, content: editorContent });
          flags.contentSaved = true;
        } catch { /* service unavailable */ }
      }

      // Step 8: Submit/save
      await lmsClient.put('/api/lab', { id: lab_id });

      const overviewStatus = [
        flags.descriptionSet ? 'description' : null,
        flags.expertiseSet ? `expertise (${expertiseLevel})` : null,
        flags.settingsSet ? `duration (${Math.round(duration / 60)} min)` : null,
      ].filter(Boolean);

      const notes = [];
      if (!flags.expertiseSet || !flags.settingsSet) notes.push('some overview fields not set (lab service temporarily unavailable)');
      if (flags.contentSaved) notes.push('lab instructions uploaded to GCS — content will appear in the Lab Instructions tab');

      return {
        status: 'ok',
        lab_id,
        overview_set: overviewStatus,
        content_blocks: blocks.length,
        message: `Lab "${title}" created.${overviewStatus.length ? ` Overview: ${overviewStatus.join(', ')}.` : ''}${notes.length ? ` Note: ${notes.join('; ')}.` : ''} Ready to attach to course.`,
        next_steps: ['attach_lab_to_course'],
      };
    } catch (err) {
      throw new Error(`Failed to create lab: ${err.message}`);
    }
  },
};

// ────────────────────────────────────────────────────────────────────────────
// WHITEBOARD
// ────────────────────────────────────────────────────────────────────────────

export const auto_create_whiteboard = {
  name: 'auto_create_whiteboard',
  description:
    'Create a complete whiteboard with an AI-generated mind map in one call. ' +
    'Generates key concepts for a topic and draws them as an Excalidraw mind map diagram, ' +
    'creates the whiteboard, and uploads the diagram. Returns whiteboard_id. ' +
    'This is the recommended way to create whiteboards.',
  input_schema: {
    type: 'object',
    properties: {
      title: {
        type: 'string',
        description: 'Whiteboard title (e.g., "Java Concepts Mind Map").',
      },
      topic: {
        type: 'string',
        description: 'Topic/subject for the mind map.',
      },
      difficulty: {
        type: 'string',
        enum: ['Beginner', 'Intermediate', 'Advanced'],
        description: 'Difficulty level (influences concept depth). Default: Beginner.',
      },
    },
    required: ['title', 'topic'],
  },
  execute: async ({ title, topic, difficulty = 'Beginner' }) => {
    try {
      // Step 1: Generate concept list
      const genPrompt = `Generate key concepts for a ${difficulty} mind map on "${topic}".

Return ONLY a JSON object:
{
  "concepts": ["concept 1", "concept 2", "concept 3", "concept 4", "concept 5", "concept 6"]
}

Rules:
- 5 to 8 concepts maximum
- Each concept: 2–4 words, short and clear
- Cover the most important aspects of "${topic}"
Pure JSON only.`;

      const genContent = await generateWithLLM(genPrompt);
      let conceptData;
      try {
        conceptData = JSON.parse(genContent);
      } catch {
        const m = genContent.match(/\{[\s\S]*\}/);
        if (!m) throw new Error('Failed to parse concepts');
        conceptData = JSON.parse(m[0]);
      }

      const concepts = (conceptData.concepts || []).slice(0, 8);
      if (concepts.length === 0) throw new Error('No concepts generated');

      // Step 2: Build Excalidraw mind map
      const excalidrawData = buildMindMap(topic, concepts);
      // Wrap in window.__LAB_CONTENT__ with .js extension — same format the frontend reads/writes
      const excalidrawJs = `window.__LAB_CONTENT__ = ${JSON.stringify(excalidrawData)};`;
      const excalidrawBlob = new Blob([excalidrawJs]); // no explicit MIME type

      // Step 3: Create whiteboard shell
      const wbRes = await lmsClient.post('/api/whiteboard', { isTemplate: true, workspaceId: 'default' });
      const whiteboard_id = wbRes.data?.data?.id ?? wbRes.data?.id;
      if (!whiteboard_id) throw new Error('Whiteboard creation failed');
      excalidrawBlob.name = `${whiteboard_id}.js`; // .js extension — required by frontend

      // Step 4: Set title
      await lmsClient.put('/api/whiteboard/title', { id: whiteboard_id, title });

      // Step 5: Set description with generated concepts
      await lmsClient.put('/api/whiteboard/description', {
        id: whiteboard_id,
        description: `Mind map covering: ${concepts.join(', ')}.`,
      });

      // Step 6: Upload Excalidraw diagram — POST /api/whiteboard/save/:id (PUT returns 404)
      let diagramUploaded = false;
      try {
        await postMultipartToLMS(`/api/whiteboard/save/${whiteboard_id}`, {
          excalidrawFile: excalidrawBlob,
        });
        diagramUploaded = true;
      } catch {
        // Upload endpoint not available — whiteboard still created without diagram
      }

      const uploadNote = diagramUploaded
        ? ''
        : ' (Diagram upload not available on this instance — open the whiteboard in the LMS to draw manually.)';

      return {
        status: 'ok',
        whiteboard_id,
        concepts,
        message: `Whiteboard "${title}" (ID: ${whiteboard_id}) created with ${concepts.length} concepts: ${concepts.join(', ')}.${uploadNote} To attach to a course use whiteboard_id: ${whiteboard_id}.`,
        next_steps: ['attach_whiteboard_to_course'],
      };
    } catch (err) {
      throw new Error(`Failed to create whiteboard: ${err.message}`);
    }
  },
};
