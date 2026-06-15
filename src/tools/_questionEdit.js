/**
 * Shared helper for the update_*_question tools (poll / quiz / survey / KC).
 *
 * Locates ONE existing question in an item by 1-based position or by question_id.
 * The LMS returns the question list under different keys per feature — and quiz
 * nests its questions inside modules — so the lookup is deliberately defensive:
 * it tries known keys, then nested arrays, then any question-shaped array.
 */
import lmsClient from '../lmsClient.js';

const QUESTION_KEYS = [
  'pollQuestions', 'quizQuestions', 'quizModuleQuestions', 'surveyQuestions', 'knowledgeCheckQuestions',
  'questions', 'pollQuestion', 'surveyQuestion', 'knowledgeCheckQuestion',
];

// A real question carries answer text — `question` or `multiChoiceOptions`. We do
// NOT treat `title`/`order` alone as a marker: quiz MODULES and folders also have
// `id`+`title`, and matching those would edit the wrong object (the original bug).
function looksLikeQuestion(o) {
  return o && typeof o === 'object' && 'id' in o &&
    ('question' in o || 'multiChoiceOptions' in o);
}

function collectQuestions(item) {
  // 1. Known top-level keys.
  for (const k of QUESTION_KEYS) {
    if (Array.isArray(item[k]) && item[k].some(looksLikeQuestion)) return item[k];
  }
  // 2. Quiz-style: a modules array whose entries each hold their own question array.
  for (const v of Object.values(item)) {
    if (Array.isArray(v) && v.length && v[0] && typeof v[0] === 'object') {
      const nested = v.flatMap((m) => QUESTION_KEYS.map((k) => m?.[k]).find(Array.isArray) ?? []);
      if (nested.some(looksLikeQuestion)) return nested;
      if (v.some(looksLikeQuestion)) return v;   // 3. a direct array of questions
    }
  }
  return [];
}

/**
 * Fetch `${getPath}/${itemId}` and return the selected question.
 * @returns {Promise<{ target?: object, count: number, error?: 'no_questions' }>}
 */
export async function resolveQuestion(getPath, itemId, { question_id, question_number } = {}) {
  const res = await lmsClient.get(`${getPath}/${itemId}`);
  const item = res.data?.data ?? res.data ?? {};
  const questions = collectQuestions(item);
  if (!questions.length) return { count: 0, error: 'no_questions' };
  // Questions order by `order` (poll/survey/KC) or `orderNumber` (quiz).
  const sorted = [...questions].sort((a, b) => (a.order ?? a.orderNumber ?? 0) - (b.order ?? b.orderNumber ?? 0));
  const target = question_id ? sorted.find((q) => q.id === question_id) : sorted[(question_number ?? 1) - 1];
  return { target, count: sorted.length };
}
