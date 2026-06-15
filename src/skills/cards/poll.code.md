---
name: create_poll
intent: poll
kind: code
backed_by: create_poll_skill
---
**create_poll_skill** — Complete poll workflow in ONE call:
- Input: title, topic, num_questions, allow_multiple (optional), course_id (optional)
- Generates poll questions with options, creates the poll, adds questions, submits, and attaches to a course if given.
- Extract title (generate a clear one from the topic if the user gave none), topic, and num_questions from the message.
- If the user wants learners to pick MORE THAN ONE option ("multiple answers", "select all that apply", "multi-select", "choose multiple"), pass allow_multiple=true.
- If the user DICTATES the exact questions and/or options ("ask exactly these…", "with options Mon, Wed, Fri only", a numbered list of questions), pass them in `questions` as `[{title, options:[{text}]}]` — they are used VERBATIM, not regenerated. Otherwise omit `questions` and they're generated from the topic.
- Pass num_questions exactly as the user gave it (even 0/negative/decimal) — the skill validates it and returns one clear message; relay that message.
- Call the skill ONCE. Do NOT call create_poll / add_poll_question directly.
