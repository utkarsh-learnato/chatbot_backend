---
name: create_whiteboard
intent: whiteboard
kind: code
backed_by: create_whiteboard_skill
---
**create_whiteboard_skill** — Create a whiteboard with an auto-generated diagram in ONE call:
- Input: title, topic, diagram_type (optional), course_id (optional)
- diagram_type: auto (default) | mindmap | flowchart | tree | cycle | timeline | comparison. If the user names a style, pass it.
- If the user refers to uploaded content, the skill grounds the diagram in it automatically — just pass the topic.
- Call the skill ONCE.
