/**
 * AssessmentSkill — orchestrates assessment tools.
 */

import { getActiveSessionId } from '../userContext.js';
import { getGroundingText } from '../uploadStore.js';
import {
  create_assessment, set_assessment_title, set_assessment_description,
  set_assessment_task, set_assessment_evaluation_criteria, submit_assessment,
  attach_assessment_to_course, get_course_assessments,
} from '../tools/assessmentTools.js';
import { cleanupOnError } from './_cleanup.js';
import { generateWithLLM } from './_llm.js';
import { normalizeTitle, TITLE_REQUIRED_MSG } from './_validation.js';
import { ASSESSMENT_RULES, ASSESSMENT_MESSAGES } from './assessmentRules.js';

export const create_assessment_skill = {
  name: 'create_assessment_skill',
  description:
    'SKILL: Create a complete assessment end-to-end. AI generates the task and evaluation criteria, ' +
    'creates the assessment, sets all fields, submits it, and optionally attaches to a course.',
  input_schema: {
    type: 'object',
    properties: {
      title:      { type: 'string', description: 'Assessment title.' },
      topic:      { type: 'string', description: 'Topic for the assessment.' },
      difficulty: { type: 'string', enum: ['Beginner', 'Intermediate', 'Advanced'], description: 'Default: Intermediate.' },
      course_id:  { type: 'string', description: 'Optional: attach to this course.' },
    },
    required: ['title', 'topic'],
  },
  execute: async ({ title, topic, difficulty = ASSESSMENT_RULES.DEFAULT_DIFFICULTY, course_id }) => {
    // Validate + normalize the title (was previously passed raw → blank/too-long titles 500'd)
    const cleanTitle = normalizeTitle(title);
    if (!cleanTitle) return { error: TITLE_REQUIRED_MSG, recoverable: true };

    // Step 1: Generate assessment details — LLM (grounded in the uploaded file if present)
    const _g = getGroundingText(getActiveSessionId());
    const _gn = _g ? `\nBase the task on the user's uploaded brief/material:\n"""\n${_g}\n"""\n` : '';
    const genContent = await generateWithLLM(
      `Generate assessment details for a ${difficulty} assessment on "${topic}".${_gn}
Return ONLY a JSON object, no markdown:
{
  "description": "what this assessment evaluates",
  "task": "detailed instructions for the learner (100-200 words)",
  "evaluationCriteria": ["criteria 1", "criteria 2", "criteria 3"]
}`
    );
    // Extract JSON from markdown if wrapped in ```json...```
    let jsonStr = genContent.trim();
    const jsonMatch = jsonStr.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (jsonMatch) jsonStr = jsonMatch[1].trim();
    let details;
    try { details = JSON.parse(jsonStr); }
    catch {
      const m = jsonStr.match(/\{[\s\S]*\}/);
      if (!m) return { error: ASSESSMENT_MESSAGES.parseFailed, recoverable: true };
      try { details = JSON.parse(m[0]); }
      catch { return { error: ASSESSMENT_MESSAGES.parseFailed, recoverable: true }; }
    }

    // Ensure evaluationCriteria is an array of objects {criteria, points, order}
    const pts = ASSESSMENT_RULES.DEFAULT_CRITERIA_POINTS;
    if (details.evaluationCriteria) {
      if (typeof details.evaluationCriteria === 'string') {
        details.evaluationCriteria = details.evaluationCriteria.split('\n').filter(c => c.trim()).map((c, i) => ({ criteria: c, points: pts, order: i + 1 }));
      } else if (Array.isArray(details.evaluationCriteria) && details.evaluationCriteria.length > 0 && typeof details.evaluationCriteria[0] === 'string') {
        details.evaluationCriteria = details.evaluationCriteria.map((c, i) => ({ criteria: c, points: pts, order: i + 1 }));
      }
    } else {
      details.evaluationCriteria = [];
    }

    // Step 2: Create assessment — TOOL: create_assessment
    const aRes = await create_assessment.execute({});
    const assessment_id = aRes.assessment_id;
    if (!assessment_id) throw new Error(ASSESSMENT_MESSAGES.createFailed);

    return cleanupOnError('/api/assessment', assessment_id, async () => {

    // Step 3: Set title — TOOL: set_assessment_title
    await set_assessment_title.execute({ assessment_id, title: cleanTitle });

    // Step 4: Set description — TOOL: set_assessment_description
    if (details.description) {
      await set_assessment_description.execute({ assessment_id, description: details.description });
    }

    // Step 5: Set task — TOOL: set_assessment_task
    if (details.task) {
      await set_assessment_task.execute({ assessment_id, task: details.task });
    }

    // Step 6: Set evaluation criteria — TOOL: set_assessment_evaluation_criteria
    if (details.evaluationCriteria) {
      await set_assessment_evaluation_criteria.execute({
        assessment_id, criteria: details.evaluationCriteria,
      });
    }

    // Step 7: Submit — TOOL: submit_assessment
    await submit_assessment.execute({ assessment_id });

    // Step 8: Attach to course (optional) — TOOL: attach_assessment_to_course.
    // BEST-EFFORT: a bad course_id must not discard the assessment we just built.
    let attachedTo = null;
    let attachFailed = false;
    if (course_id) {
      try {
        await attach_assessment_to_course.execute({ course_id, assessment_ids: [assessment_id] });
        attachedTo = course_id;
      } catch {
        attachFailed = true;
      }
    }

    return {
      status: 'ok',
      assessment_id,
      title: cleanTitle,
      description: details.description,
      attached_to_course: attachedTo,
      message: ASSESSMENT_MESSAGES.created(cleanTitle)
        + (attachedTo ? ASSESSMENT_MESSAGES.courseAttached : attachFailed ? ASSESSMENT_MESSAGES.courseAttachFailed : ''),
    };
    });
  },
};

export const attach_assessment_skill = {
  name: 'attach_assessment_skill',
  description: 'SKILL: Attach an assessment to a course and confirm.',
  input_schema: {
    type: 'object',
    properties: {
      assessment_id: { type: 'string' },
      course_id:     { type: 'string' },
    },
    required: ['assessment_id', 'course_id'],
  },
  execute: async ({ assessment_id, course_id }) => {
    await attach_assessment_to_course.execute({ course_id, assessment_ids: [assessment_id] });
    const verifyRes = await get_course_assessments.execute({ course_id });
    const assessments = verifyRes.assessments ?? [];
    return {
      status: 'ok',
      assessment_id,
      course_id,
      total_assessments_in_course: assessments.length,
      message: `Assessment attached. Course now has ${assessments.length} assessment(s).`,
    };
  },
};
