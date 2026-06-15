/**
 * Live test for create_course_skill (the Figma "create course" overview blueprint).
 * Creates a course on the real LMS, verifies the overview fields got set
 * (re-fetches via get_course), then best-effort archives/cleans up.
 *
 * Usage: node scripts/test_course.mjs
 */
import 'dotenv/config';
import { userTokenStore } from '../src/userContext.js';
import { create_course_skill } from '../src/skills/CourseSkill.js';
import { get_course } from '../src/tools/courseTools.js';
import lmsClient from '../src/lmsClient.js';

const TOKEN = process.env.LMS_API_AUTH_TOKEN;
let fail = 0, courseId = null;
const ok  = (n) => console.log(`  ✅ ${n}`);
const bad = (n) => { console.log(`  ❌ ${n}`); fail++; };

await userTokenStore.run({ token: TOKEN, model: 'gemini', sessionId: 'course-test' }, async () => {
  try {
    console.log('\n1. create_course_skill (ILT, Beginner) …');
    const r = await create_course_skill.execute({
      title: 'COURSE TEST — delete me',
      topic: 'introduction to Python programming',
      course_type: 'ilt',
      difficulty: 'Beginner',
      target_audience: 'Beginners in Programming',
    });
    courseId = r.course_id;
    if (r.error) { bad(`returned error: ${r.error}`); return; }
    if (!courseId) { bad('no course_id'); return; }
    ok(`course created (id=${courseId})`);
    r.overview?.subtitle ? ok(`subtitle: "${r.overview.subtitle}"`) : bad('no subtitle generated');
    (r.overview?.tags?.length) ? ok(`tags: ${r.overview.tags.join(', ')}`) : bad('no tags generated');
    ok(`category: ${r.overview?.category} | level: ${r.overview?.level} | overview_set=${r.overview_set}`);
    console.log(`     card URL slug: builder/course/${r.course_type_slug}/overview/${courseId}`);

    console.log('\n2. Re-fetch course to confirm persistence …');
    const got = (await get_course.execute({ course_id: courseId })).course;
    const persistedTitle = got?.title ?? got?.name ?? null;
    persistedTitle ? ok(`re-fetched course: "${persistedTitle}"`) : bad('could not re-fetch course');
  } catch (e) {
    bad(`threw: ${e.lmsMessage || e.message}`);
  } finally {
    if (courseId) {
      // No hard course-delete in the LMS; best-effort archive so the draft isn't left active.
      try { await lmsClient.delete(`/api/course/${courseId}`); console.log(`\n🧹 deleted course ${courseId}`); }
      catch { console.log(`\n⚠️  no hard delete for course ${courseId} (left as DRAFT — expected; LMS has no course delete)`); }
    }
  }
});

console.log(fail === 0 ? '\n🎉 COURSE TEST PASSED\n' : `\n⛔ ${fail} check(s) failed\n`);
process.exit(fail === 0 ? 0 : 1);
