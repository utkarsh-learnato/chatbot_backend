/**
 * Canonical clarifying-question sets per feature — the EXACT questions the Figma
 * "create" flows ask before building (mirrored from the Figma screens in
 * figma_flow/ and the production FE's dummyData.js flows).
 *
 * The agent calls ask_clarifying_questions; this gives it the authoritative
 * questions/options so the interactive card matches the design instead of the
 * model improvising different wording each time. Injected into the system prompt
 * for the detected create-intent (see clarifyingDirective).
 *
 * Keyed by router intent. Each entry: { intro, questions: [{ question, options[] }] }.
 */
export const CLARIFYING_FLOWS = {
  poll: {
    intro: 'Tell me a bit more so I can build the right poll for you!',
    questions: [
      { question: 'What is the poll about?', options: ['Topic preference poll', 'Learning pace poll', 'Instructor rating poll', 'Content difficulty poll'] },
      { question: 'How many questions?', options: ['1', '3', '5', '7'] },
      { question: 'Duration of Poll?', options: ['1 min', '2 mins', '5 mins', '10 mins'] },
    ],
  },
  quiz: {
    intro: 'Tell me a bit more so I can build the right quiz for you!',
    questions: [
      { question: 'What topic is this quiz for?', options: ['Python Programming', 'JavaScript Language', 'Programming in C & C++', 'Java Programming'] },
      { question: 'How many questions?', options: ['5 - 10 Questions', '10 - 20 Questions', '20 - 30 Questions', '30 - 40 Questions'] },
      { question: 'Duration of Quiz?', options: ['15 mins', '20 mins', '30 mins', '60 mins'] },
    ],
  },
  // Survey (Figma): type of survey → how many questions (ranges). 2 questions.
  survey: {
    intro: 'Tell me a bit more so I can build the right survey for you!',
    questions: [
      { question: 'What type of survey do you want to create?', options: ['Course feedback survey', 'Instructor feedback survey', 'Pre-course survey', 'Post-course survey'] },
      { question: 'How many questions?', options: ['5 - 10 Questions', '10 - 20 Questions', '20 - 30 Questions', '30 - 40 Questions'] },
    ],
  },
  // Knowledge Check (Figma): topic only — the count is chosen automatically. 1 question.
  knowledge_check: {
    intro: 'Tell me a bit more so I can build the right knowledge check for you!',
    questions: [
      { question: 'What topic is this knowledge check for?', options: ['Python Programming', 'JavaScript Language', 'Programming in C & C++', 'Java Programming'] },
    ],
  },
  // Assessment (Figma): topic → free-text scenario (the 2nd question has no options). 2 questions.
  assessment: {
    intro: 'Tell me a bit more so I can build the right assessment for you!',
    questions: [
      { question: 'What topic is this assessment for?', options: ['Python Programming', 'JavaScript Language', 'Programming in C & C++', 'Java Programming'] },
      { question: 'Tell me about the scenario of the assessment?', options: [] },   // free text — no preset options
    ],
  },
  // Lab (Figma): topic → duration. 2 questions.
  lab: {
    intro: 'Tell me a bit more so I can build the right lab for you!',
    questions: [
      { question: 'What topic is this lab for?', options: ['Python Programming', 'JavaScript Language', 'Programming in C & C++', 'Java Programming'] },
      { question: 'Duration of lab?', options: ['15 mins', '30 mins', '45 mins', '60 mins'] },
    ],
  },
  // Whiteboard (Figma): topic only — the diagram style is chosen automatically. 1 question.
  whiteboard: {
    intro: 'Tell me a bit more so I can build the right whiteboard for you!',
    questions: [
      { question: 'What topic is this whiteboard for?', options: ['Python Programming', 'JavaScript Language', 'Programming in C & C++', 'Java Programming'] },
    ],
  },
  course: {
    intro: 'Tell me a bit more so I can build the right course for you!',
    questions: [
      { question: 'What type of course do you want to create?', options: ['Instructor Led Training (ILT)', 'Self Paced Course'] },
      { question: 'What is the specific topic of the course?', options: ['Python Programming', 'Complete JavaScript course', 'Programming in C & C++', 'Programming in Java'] },
      { question: 'What is the duration of your course?', options: ['1 Week', '2 Weeks', '1 Month', '2 Months'] },
      { question: 'Who are the audience of the course?', options: ['Beginners in Programming', 'Product Managers', 'Career Switchers', 'Aspiring Developers'] },
    ],
  },
  // Trego is blocked on its LMS API (see docs/TREGO_SPEC.md) but the canonical set is
  // ready: topic / #questions / per-question time limit.
  trego: {
    intro: 'Tell me a bit more so I can build the right trego for you!',
    questions: [
      { question: 'What topic is this trego for?', options: ['Python Programming', 'JavaScript Language', 'Java Programming', 'Data Structures'] },
      { question: 'How many questions?', options: ['10 - 20 Questions', '20 - 30 Questions', '30 - 40 Questions'] },
      { question: 'Time limit of each question?', options: ['10 sec', '20 sec', '30 sec', '60 sec'] },
    ],
  },
};

// Intents that represent CREATING a feature (so we know to offer the clarifying set).
const CREATE_INTENTS = Object.keys(CLARIFYING_FLOWS);

/**
 * Build a system-prompt directive listing the canonical clarifying questions for the
 * detected create-intent(s). Returns '' when no create-intent is present.
 *
 * Behaviour we want (matches Figma's "interactive chat"): when the user asks to
 * create something but HASN'T given the key details (esp. the topic), ask these exact
 * questions via ask_clarifying_questions first; if they already gave the details, build now.
 */
export function clarifyingDirective(intents = []) {
  const feature = CREATE_INTENTS.find((f) => intents.includes(f));
  if (!feature) return '';
  const flow = CLARIFYING_FLOWS[feature];
  const lines = flow.questions
    .map((q, i) => {
      const opts = (q.options && q.options.length)
        ? `options: ${q.options.map((o) => `"${o}"`).join(', ')}`
        : 'free text (no preset options — let the user type their answer)';
      return `  ${i + 1}. "${q.question}" — ${opts}`;
    })
    .join('\n');
  return `════════════════════════════════════════
CLARIFY BEFORE BUILDING (${feature.replace(/_/g, ' ')})
════════════════════════════════════════
If the user asked to create a ${feature.replace(/_/g, ' ')} but did NOT already give the topic/subject,
call ask_clarifying_questions ONCE with EXACTLY these questions (keep this wording and these
options; the user may also type their own), then END your turn and wait for the answers:
  intro: "${flow.intro}"
${lines}
If the user ALREADY provided the topic/details in their message, skip the questions and build
immediately with sensible defaults for anything unspecified. After the user answers, map their
replies to the create_*_skill parameters (topic, num_questions, duration/difficulty, etc.) and build.`;
}
