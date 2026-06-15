/**
 * Skills Registry
 *
 * Skills layer sits between the Agent and the Tools.
 * Each skill orchestrates multiple tool calls to complete a full workflow.
 *
 * Architecture:
 *   User → Agent → Skill → Tools → LMS API
 */

export * from './QuizSkill.js';
export * from './SurveySkill.js';
export * from './PollSkill.js';
export * from './KnowledgeCheckSkill.js';
export * from './LabSkill.js';
export * from './WhiteboardSkill.js';
export * from './AssessmentSkill.js';
export * from './CourseSkill.js';
