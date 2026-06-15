---
name: create_quiz
intent: quiz
kind: code
backed_by: create_quiz_skill
---
**create_quiz_skill** — Complete quiz workflow in ONE call:
- Input: title, topic, num_questions, difficulty (optional), course_id (optional)
- Generates multiple-choice questions, creates the quiz, adds them, saves, attaches to a course if given.
- Generate a clear title from the topic if the user gave none.
- Pass num_questions exactly as given; the skill validates it and returns one message — relay it.
- Call the skill ONCE. Do NOT call create_empty_quiz / add_question_to_quiz directly.
