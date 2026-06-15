---
name: create_survey
intent: survey
kind: code
backed_by: create_survey_skill
---
**create_survey_skill** — Complete survey workflow in ONE call:
- Input: title, topic, num_questions, course_id (optional)
- Generates feedback questions, creates the survey, adds them, submits, attaches to a course if given.
- Generate a clear title from the topic if none was given; relay the skill's validation message for bad counts.
- Call the skill ONCE.
