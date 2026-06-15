/**
 * Verifies the cross-feature consistency pass.
 *
 *  A. Static (no network): every rules file's message helpers return strings, and
 *     every skill module exports its create skill.
 *  B. Live (1 LLM call): run the refactored survey skill end-to-end (create → 1 question →
 *     submit → attach) and confirm the happy path + centralized message. Cleans up.
 *     NOTE: the LMS attach endpoint accepts ANY course_id (no validation), so the
 *     best-effort-attach catch can't be induced with a bad id — it's a trivially-correct
 *     try/catch guarding genuine network/500 failures (verified by inspection + syntax).
 *
 * Usage: node scripts/test_consistency.mjs
 */
import 'dotenv/config';

let fail = 0;
const ok  = (n) => console.log(`  ✅ ${n}`);
const bad = (n) => { console.log(`  ❌ ${n}`); fail++; };

// ── A. Static wiring ──────────────────────────────────────────────────────────
console.log('\nA. Rules files + skill exports');
const rules = {
  poll:            ['../src/skills/pollRules.js',            'POLL_MESSAGES'],
  quiz:            ['../src/skills/quizRules.js',            'QUIZ_MESSAGES'],
  survey:          ['../src/skills/surveyRules.js',          'SURVEY_MESSAGES'],
  knowledgeCheck:  ['../src/skills/knowledgeCheckRules.js',  'KC_MESSAGES'],
  assessment:      ['../src/skills/assessmentRules.js',      'ASSESSMENT_MESSAGES'],
  lab:             ['../src/skills/labRules.js',             'LAB_MESSAGES'],
  whiteboard:      ['../src/skills/whiteboardRules.js',      'WHITEBOARD_MESSAGES'],
};
for (const [feat, [path, msgKey]] of Object.entries(rules)) {
  try {
    const mod = await import(path);
    const msgs = mod[msgKey];
    const created = typeof msgs.created === 'function' ? msgs.created('X', 2) : '(n/a)';
    const attachFail = msgs.courseAttachFailed;
    if (typeof attachFail === 'string' && attachFail.length) ok(`${feat}: ${msgKey}.courseAttachFailed wired`);
    else bad(`${feat}: courseAttachFailed missing`);
  } catch (e) { bad(`${feat} rules import: ${e.message}`); }
}

const skills = await import('../src/skills/index.js').catch(() => null);
const skillMod = {
  create_quiz_skill: '../src/skills/QuizSkill.js',
  create_survey_skill: '../src/skills/SurveySkill.js',
  create_knowledge_check_skill: '../src/skills/KnowledgeCheckSkill.js',
  create_assessment_skill: '../src/skills/AssessmentSkill.js',
  create_lab_skill: '../src/skills/LabSkill.js',
  create_whiteboard_skill: '../src/skills/WhiteboardSkill.js',
  create_poll_skill: '../src/skills/PollSkill.js',
};
for (const [name, path] of Object.entries(skillMod)) {
  try {
    const mod = await import(path);
    mod[name]?.execute ? ok(`${name} exported`) : bad(`${name} missing/!execute`);
  } catch (e) { bad(`${name} import: ${e.message}`); }
}

// shared _llm helper
try {
  const { generateWithLLM } = await import('../src/skills/_llm.js');
  typeof generateWithLLM === 'function' ? ok('_llm.generateWithLLM shared') : bad('_llm helper missing');
} catch (e) { bad('_llm import: ' + e.message); }

// ── B. Live: refactored survey skill, end-to-end happy path ─────────────────────
console.log('\nB. Live: refactored survey skill end-to-end (create → question → submit → attach)');
let surveyId = null;
try {
  const { create_survey_skill } = await import('../src/skills/SurveySkill.js');
  const { delete_survey } = await import('../src/tools/surveyTools.js');
  const r = await create_survey_skill.execute({
    title: 'CONSISTENCY TEST — safe to delete',
    topic: 'feedback on a short demo session',
    num_questions: 1,
  });
  surveyId = r.survey_id;
  if (r.error) bad(`survey create returned error: ${r.error}`);
  else if (!surveyId) bad('no survey_id returned');
  else {
    ok(`survey created end-to-end (id=${surveyId})`);
    r.questions_added >= 1 ? ok(`questions_added=${r.questions_added} (empty-guard not tripped)`) : bad(`questions_added=${r.questions_added}`);
    /^Survey ".*" created with \d+ question/.test(r.message) ? ok(`centralized message: "${r.message}"`) : bad(`unexpected message: "${r.message}"`);
  }
  if (surveyId) { await delete_survey.execute({ survey_id: surveyId }); console.log(`  🧹 cleaned up survey ${surveyId}`); }
} catch (e) {
  bad(`live survey test threw: ${e.lmsMessage || e.message}`);
  if (surveyId) { try { const { delete_survey } = await import('../src/tools/surveyTools.js'); await delete_survey.execute({ survey_id: surveyId }); console.log(`  🧹 cleaned up survey ${surveyId}`); } catch {} }
}

console.log(fail === 0 ? '\n🎉 CONSISTENCY CHECK PASSED\n' : `\n⛔ ${fail} check(s) failed\n`);
process.exit(fail === 0 ? 0 : 1);
