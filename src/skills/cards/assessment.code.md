---
name: create_assessment
intent: assessment
kind: code
backed_by: create_assessment_skill
---
**create_assessment_skill** — Complete assessment workflow in ONE call:
- Input: title, description, task_description, course_id (optional)
- Creates the assessment, sets all details, submits, attaches to a course if given.
- If the user refers to an uploaded brief/rubric, the skill grounds the task in it automatically.
- Call the skill ONCE.
