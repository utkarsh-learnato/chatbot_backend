/**
 * CourseSkill — orchestrates course tools to produce the Figma "create course"
 * OVERVIEW blueprint end-to-end (skill → tools → LMS API).
 *
 * Mirrors the other create-skills: validates/normalizes input, generates the
 * overview via AI, creates the course shell, fills every overview field, and
 * returns a blueprint. The curriculum (modules/sections) is built separately —
 * the Figma create flow stops at the overview blueprint card.
 */

import { create_course } from '../tools/courseTools.js';
import { generate_course_details, update_course_details } from '../tools/projectTools.js';
import { normalizeTitle, TITLE_REQUIRED_MSG, groundingPrefix } from './_validation.js';
import { COURSE_RULES, COURSE_TYPE_MAP, COURSE_MESSAGES } from './courseRules.js';

export const create_course_skill = {
  name: 'create_course_skill',
  description:
    'SKILL: Create a complete course OVERVIEW end-to-end. Generates the subtitle, description, ' +
    'tags, category and subcategory via AI, creates the course, and fills every overview field. ' +
    'Use for "create a course" / "make an ILT or self-paced course". Returns course_id + the overview blueprint. ' +
    'The curriculum (modules/lessons) is built separately afterwards.',
  input_schema: {
    type: 'object',
    properties: {
      title:           { type: 'string', description: 'Course title.' },
      topic:           { type: 'string', description: 'Topic the course covers (drives AI generation).' },
      course_type:     { type: 'string', enum: ['ilt', 'self_paced', 'one_on_one'], description: 'Delivery type. ilt = instructor-led (default), self_paced, one_on_one.' },
      difficulty:      { type: 'string', enum: ['Beginner', 'Intermediate', 'Advanced'], description: 'Default: Beginner.' },
      language:        { type: 'string', enum: ['English', 'Hindi', 'Tamil'], description: 'Default: English.' },
      target_audience: { type: 'string', description: 'Who the course is for (e.g. "Beginners in Programming"). Default: Learners.' },
    },
    required: ['title', 'topic'],
  },
  execute: async ({
    title, topic,
    course_type = COURSE_RULES.DEFAULT_TYPE,
    difficulty = COURSE_RULES.DEFAULT_DIFFICULTY,
    language = COURSE_RULES.DEFAULT_LANGUAGE,
    target_audience = COURSE_RULES.DEFAULT_AUDIENCE,
  }) => {
    const cleanTitle = normalizeTitle(title);
    if (!cleanTitle) return { error: TITLE_REQUIRED_MSG, recoverable: true };

    const typeCfg = COURSE_TYPE_MAP[course_type] ?? COURSE_TYPE_MAP[COURSE_RULES.DEFAULT_TYPE];

    // Step 1: Generate overview details — TOOL generate_course_details (LLM).
    // Ground in an uploaded file when present (the "add file" flow), like the other skills.
    let details;
    try {
      const gen = await generate_course_details.execute({
        topic, difficulty, target_audience, grounding: groundingPrefix('course material'),
      });
      details = gen?.details;
      if (gen?.error || !details) return { error: COURSE_MESSAGES.parseFailed, recoverable: true };
    } catch {
      return { error: COURSE_MESSAGES.parseFailed, recoverable: true };
    }

    // Step 2: Create the course shell — TOOL create_course (title + description + type).
    const createRes = await create_course.execute({
      title: cleanTitle,
      description: details.description,
      type: typeCfg.lms,
    });
    const course_id = createRes.course_id;
    if (!course_id) throw new Error(COURSE_MESSAGES.createFailed);

    // Step 3: Fill the overview fields — TOOL update_course_details (resolves level/
    // language/category/tag IDs). BEST-EFFORT: the course already exists, so a metadata
    // failure shouldn't lose it (the LMS has no hard course-delete to roll back to).
    let overviewSet = false;
    try {
      await update_course_details.execute({
        course_id,
        subtitle:    details.subtitle,
        difficulty,
        language,
        category:    details.category,
        tags:        Array.isArray(details.tags) ? details.tags.slice(0, COURSE_RULES.MAX_TAGS) : undefined,
        description: details.description,
      });
      overviewSet = true;
    } catch (e) {
      console.log('course overview fill failed:', e.response?.status ?? e.message);
    }

    return {
      status: 'ok',
      course_id,
      course_type,
      course_type_slug: typeCfg.slug,   // for the result-card deep-link
      title: cleanTitle,
      overview: {
        subtitle:    details.subtitle ?? null,
        level:       difficulty,
        language,
        category:    details.category ?? null,
        subcategory: details.subcategory ?? null,
        tags:        Array.isArray(details.tags) ? details.tags.slice(0, COURSE_RULES.MAX_TAGS) : [],
        description: details.description ?? null,
      },
      overview_set: overviewSet,
      message: COURSE_MESSAGES.created(cleanTitle),
    };
  },
};
