/**
 * Pure-LLM content generation tools.
 * These tools have NO side effects — they generate structured data that
 * the agent then passes to the quiz/poll tools to persist.
 *
 * They work by asking the active LLM inside the tool (no HTTP calls).
 * The agent uses them to generate content before calling add_question_to_quiz.
 */

import { getLLM }         from '../llm/index.js';
import { getActiveModel } from '../userContext.js';

async function generateText(prompt) {
  const llm = getLLM(getActiveModel());
  const { content } = await llm.createMessage({
    messages: [{ role: 'user', content: prompt }],
    tools: [],
    system: '',
  });
  return content.find((b) => b.type === 'text')?.text ?? '';
}

export const generate_quiz_questions = {
  name: 'generate_quiz_questions',
  description: 'Generate quiz questions for a topic. Returns [{title, options:[{text,isCorrect}], explanation, suggestedType}]. No side effects.',
  input_schema: {
    type: 'object',
    properties: {
      topic: {
        type: 'string',
        description: 'Subject or topic for the questions, e.g. "JavaScript closures".',
      },
      count: {
        type: 'number',
        description: 'Number of questions to generate. Recommended: 3–10.',
      },
      difficulty: {
        type: 'string',
        enum: ['beginner', 'intermediate', 'advanced'],
        description: 'Difficulty level. Default: beginner.',
      },
      question_type: {
        type: 'string',
        enum: ['SINGLE_SELECT', 'MULTI_SELECT', 'YES_NO', 'SHORT_TEXT'],
        description: 'Preferred question format. Default: SINGLE_SELECT.',
      },
    },
    required: ['topic', 'count'],
  },
  execute: async ({ topic, count, difficulty = 'beginner', question_type = 'SINGLE_SELECT' }) => {
    const prompt = `Generate ${count} ${difficulty} quiz questions about "${topic}".
Return ONLY a JSON array. Each element must have:
- "title": the question text
- "options": array of { "text": string, "isCorrect": boolean } — 4 options for SINGLE_SELECT, 2 for YES_NO
- "explanation": one-sentence explanation of the correct answer
- "suggestedType": "${question_type}"

No prose. No markdown fences. Pure JSON array only.`;

    const text = await generateText(prompt);
    let questions;
    try {
      questions = JSON.parse(text);
    } catch {
      const match = text.match(/\[[\s\S]*\]/);
      questions = match ? JSON.parse(match[0]) : [];
    }

    return { status: 'ok', questions };
  },
};

export const generate_poll_questions = {
  name: 'generate_poll_questions',
  description: 'Generate poll questions for a topic. Returns [{title, options:[{text}], suggestedType}]. No side effects.',
  input_schema: {
    type: 'object',
    properties: {
      topic:        { type: 'string',  description: 'Subject or topic for the poll.' },
      count:        { type: 'number',  description: 'Number of questions to generate. Recommended: 2–10.' },
      question_type: {
        type: 'string',
        enum: ['SINGLE_SELECT', 'MULTI_SELECT', 'YES_NO'],
        description: 'Type of poll question. Default: SINGLE_SELECT.',
      },
      option_count: { type: 'number', description: 'Number of answer options per question. Default: 4.' },
    },
    required: ['topic', 'count'],
  },
  execute: async ({ topic, count, question_type = 'SINGLE_SELECT', option_count = 4 }) => {
    const prompt = `Generate ${count} poll questions about "${topic}". Each question should have ${option_count} answer options.
Return ONLY a JSON array. Each element must have:
- "title": the question text
- "options": array of { "text": string } — polls have NO correct/incorrect answers
- "suggestedType": "${question_type}"

No prose. No markdown fences. Pure JSON array only.`;

    const text = await generateText(prompt);
    let questions;
    try {
      questions = JSON.parse(text);
    } catch {
      const match = text.match(/\[[\s\S]*\]/);
      questions = match ? JSON.parse(match[0]) : [];
    }

    return { status: 'ok', questions };
  },
};

export const generate_poll_options = {
  name: 'generate_poll_options',
  description: 'Generate one poll question with options for a topic. Returns {title, options, suggestedType}. No side effects.',
  input_schema: {
    type: 'object',
    properties: {
      topic: {
        type: 'string',
        description: 'What the poll is about, e.g. "preferred JavaScript framework".',
      },
      option_count: {
        type: 'number',
        description: 'Number of answer options to generate. Default: 4.',
      },
      question_type: {
        type: 'string',
        enum: ['SINGLE_SELECT', 'MULTI_SELECT', 'YES_NO'],
        description: 'Type of poll question. Default: SINGLE_SELECT.',
      },
    },
    required: ['topic'],
  },
  execute: async ({ topic, option_count = 4, question_type = 'SINGLE_SELECT' }) => {
    const prompt = `Generate a single poll question about "${topic}" with ${option_count} answer options.
Return ONLY a JSON object with:
- "title": the question text
- "options": array of { "text": string } — no correct/incorrect for polls
- "suggestedType": "${question_type}"

No prose. No markdown fences. Pure JSON object only.`;

    const text = await generateText(prompt);
    let question;
    try {
      question = JSON.parse(text);
    } catch {
      const match = text.match(/\{[\s\S]*\}/);
      question = match ? JSON.parse(match[0]) : { title: topic, options: [] };
    }

    return { status: 'ok', question };
  },
};
