---
name: create_knowledge_check
intent: knowledge_check
kind: code
backed_by: create_knowledge_check_skill
---
**create_knowledge_check_skill** — Complete knowledge-check workflow in ONE call:
- Input: title, topic, num_questions, difficulty (optional), course_id (optional)
- Generates true/false questions, creates the KC, adds them, submits, attaches to a course if given.
- Generate a clear title from the topic if none was given; relay the skill's validation message for bad counts.
- Call the skill ONCE.
