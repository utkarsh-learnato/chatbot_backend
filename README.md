# chatbot_backend

Sprout — the Agentic AI co-creator backend for the Learnato LMS. A Node.js/Express
agent that turns natural-language requests into LMS content (courses, quizzes, polls,
surveys, knowledge checks, labs, whiteboards, assessments) via a ReAct tool/skill loop.

## Architecture
`user → agent → skill → tool → LMS API`
- **`src/agent/`** — the ReAct loop, tool router (progressive disclosure), system prompt, clarifying flows.
- **`src/skills/`** — `create_*_skill` per feature; each composes atomic tools (one rules file per feature).
- **`src/tools/`** — atomic LMS operations grouped by feature; `registry.js` exposes them to the loop.
- **`src/routes/chat.js`** — `/api/chat` (agent), `/api/ai/tweak` (NL edit-in-place), `/api/templates/:type`, `/api/upload`.
- **`public/`** — prototype chat UI served by Express.

## Run
```bash
npm install
cp .env.example .env        # then fill in LMS_API_BASE_URL, LMS_API_AUTH_TOKEN, model keys
npm run dev                 # auto-reload (or: npm start)
```
Server runs on **http://localhost:3000**.

## Tests / health
```bash
node scripts/healthcheck.mjs        # non-destructive: tools, LLMs, LMS, endpoints
node scripts/test_all_features.mjs  # live create per feature (auto-cleanup)
```

## Notes
- LLM providers: Claude + Gemini, with automatic failover.
- Redis is used for sessions/token-budget; falls back to an in-memory store if unavailable.
- Secrets live in `.env` (gitignored). Never commit real tokens.
