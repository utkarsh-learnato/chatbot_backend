import 'dotenv/config';
import express  from 'express';
import cors     from 'cors';
import path     from 'path';
import { fileURLToPath } from 'url';
import { config }       from './config.js';
import redis            from './redis.js';
import chatRouter       from './routes/chat.js';
import authRouter       from './routes/auth.js';
import { errorHandler } from './middleware/errorHandler.js';
import { getToolSchemas } from './tools/registry.js';
import { validateCards }  from './skills/skillLoader.js';

// Attempt Redis connection at startup — non-fatal if unavailable
redis.connect().catch(() => {});  // error already logged by redis.js 'error' handler

// Validate hybrid skill cards against the tool registry (warns on .md↔.js drift)
const cards = validateCards(getToolSchemas().map((s) => s.name));
console.log(JSON.stringify({ ts: new Date().toISOString(), level: 'info', message: 'skill cards loaded', cards }));

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();

// ── Middleware ───────────────────────────────────────────────────────────────

app.use(cors({ origin: config.corsOrigin }));
app.use(express.json({ limit: '1mb' }));

// Request logging (lightweight — swap for pino/morgan in production)
app.use((req, _res, next) => {
  console.log(JSON.stringify({
    ts:     new Date().toISOString(),
    method: req.method,
    path:   req.path,
  }));
  next();
});

// ── Static frontend ──────────────────────────────────────────────────────────

app.use(express.static(path.join(__dirname, '../public')));

// ── Routes ───────────────────────────────────────────────────────────────────

app.use('/api', authRouter);
app.use('/api', chatRouter);

// ── Error handler (must be last) ─────────────────────────────────────────────

app.use(errorHandler);

// ── Start ────────────────────────────────────────────────────────────────────

app.listen(config.port, () => {
  console.log(JSON.stringify({
    ts:      new Date().toISOString(),
    level:   'info',
    message: `LMS Agent server running on port ${config.port}`,
    model:   config.defaultModel,
    maxSteps: config.maxAgentSteps,
  }));
});

export default app;
