---
name: create_lab
intent: lab
kind: code
backed_by: create_lab_skill
---
**create_lab_skill** — Complete lab (hands-on exercise) workflow in ONE call:
- Input: title, topic, difficulty (optional), num_steps (optional), course_id (optional)
- Generates lab content, creates the lab, sets details, submits, attaches to a course if given.
- ALWAYS generate a title and topic yourself — never ask the user for them.
- If the request references an uploaded file ("from my notes/upload"), call the skill immediately
  with a title/topic derived from that content; the skill reads the file and grounds the lab in it.
- Call the skill ONCE.
