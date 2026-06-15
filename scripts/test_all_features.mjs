/**
 * Live end-to-end happy-path test for the remaining five create-skills after the
 * cross-feature consistency pass: quiz, knowledge-check, assessment, lab, whiteboard.
 * Each is created on the real LMS (small counts), asserted, then DELETED to clean up.
 *
 * Usage: node scripts/test_all_features.mjs
 */
import 'dotenv/config';

let fail = 0;
const ok  = (n) => console.log(`  ✅ ${n}`);
const bad = (n) => { console.log(`  ❌ ${n}`); fail++; };

const cases = [
  {
    label: 'quiz',
    skill: ['../src/skills/QuizSkill.js', 'create_quiz_skill'],
    del:   ['../src/tools/quizTools.js', 'delete_quiz', 'quiz_id'],
    args:  { title: 'FEATURE TEST quiz — delete me', topic: 'basic arithmetic', num_questions: 2 },
    idKey: 'quiz_id', expectQuestions: true,
  },
  {
    label: 'knowledge-check',
    skill: ['../src/skills/KnowledgeCheckSkill.js', 'create_knowledge_check_skill'],
    del:   ['../src/tools/knowledgeCheckTools.js', 'delete_knowledge_check', 'kc_id'],
    args:  { title: 'FEATURE TEST kc — delete me', topic: 'water cycle facts', num_questions: 2 },
    idKey: 'kc_id', expectQuestions: true,
  },
  {
    label: 'assessment',
    skill: ['../src/skills/AssessmentSkill.js', 'create_assessment_skill'],
    del:   ['../src/tools/assessmentTools.js', 'delete_assessment', 'assessment_id'],
    args:  { title: 'FEATURE TEST assessment — delete me', topic: 'write a short essay on teamwork' },
    idKey: 'assessment_id', expectQuestions: false,
  },
  {
    label: 'lab',
    skill: ['../src/skills/LabSkill.js', 'create_lab_skill'],
    del:   ['../src/tools/labTools.js', 'delete_lab', 'lab_id'],
    args:  { title: 'FEATURE TEST lab — delete me', topic: 'print hello world in Python', num_steps: 2 },
    idKey: 'lab_id', expectQuestions: false,
  },
  {
    label: 'whiteboard',
    skill: ['../src/skills/WhiteboardSkill.js', 'create_whiteboard_skill'],
    del:   ['../src/tools/whiteboardTools.js', 'delete_whiteboard', 'whiteboard_id'],
    args:  { title: 'FEATURE TEST whiteboard — delete me', topic: 'photosynthesis overview', diagram_type: 'mindmap' },
    idKey: 'whiteboard_id', expectQuestions: false,
  },
];

for (const c of cases) {
  console.log(`\n── ${c.label} ──`);
  let id = null;
  try {
    const { [c.skill[1]]: skill } = await import(c.skill[0]);
    const r = await skill.execute(c.args);
    id = r?.[c.idKey];
    if (r?.error) { bad(`${c.label}: returned error: ${r.error}`); }
    else if (!id) { bad(`${c.label}: no ${c.idKey} returned (msg: ${r?.message})`); }
    else {
      ok(`${c.label}: created (${c.idKey}=${id})`);
      if (c.expectQuestions) {
        r.questions_added >= 1 ? ok(`${c.label}: questions_added=${r.questions_added}`)
                               : bad(`${c.label}: questions_added=${r.questions_added}`);
      }
      if (r.message) ok(`${c.label}: "${r.message}"`);
      if (c.label === 'whiteboard' && r.status === 'partial') console.log(`     ⚠️  whiteboard upload partial: ${r.upload_error}`);
    }
  } catch (e) {
    bad(`${c.label}: threw ${e.lmsMessage || e.message}`);
  } finally {
    if (id) {
      try {
        const { [c.del[1]]: del } = await import(c.del[0]);
        await del.execute({ [c.del[2]]: id });
        console.log(`  🧹 deleted ${c.label} ${id}`);
      } catch (e) { console.log(`  ⚠️  cleanup failed for ${c.label} ${id}: ${e.lmsMessage || e.message}`); }
    }
  }
}

console.log(fail === 0 ? '\n🎉 ALL FEATURES PASSED\n' : `\n⛔ ${fail} check(s) failed\n`);
process.exit(fail === 0 ? 0 : 1);
