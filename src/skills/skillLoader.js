/**
 * Skill-card loader.
 *
 * Discovers `*.code.md` skill cards in src/skills/cards/ and injects their
 * guidance into the system prompt PER TURN, filtered by the router's detected
 * intents (progressive disclosure). Each card (frontmatter `kind: code`,
 * `backed_by: <skill tool>`) describes how the agent should call a `.js` skill.
 *
 * Hard rules (validation, payloads, types) live in code — a card only DESCRIBES them.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CARDS_DIR = path.join(__dirname, 'cards');

/** Minimal frontmatter parser — no dependency. Supports `key: value` and `key: [a, b]`. */
function parseCard(raw) {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return null;
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i < 0) continue;
    const key = line.slice(0, i).trim();
    let val = line.slice(i + 1).trim();
    if (val.startsWith('[') && val.endsWith(']')) {
      val = val.slice(1, -1).split(',').map((s) => s.trim()).filter(Boolean);
    }
    meta[key] = val;
  }
  return { meta, body: m[2].trim() };
}

// Load all cards once at startup (from src/skills/cards/).
const CARDS = [];
for (const file of fs.readdirSync(CARDS_DIR)) {
  if (!file.endsWith('.md')) continue;
  const parsed = parseCard(fs.readFileSync(path.join(CARDS_DIR, file), 'utf8'));
  // A valid card needs an intent and a kind ('code' | 'md').
  if (parsed && parsed.meta.intent && (parsed.meta.kind === 'code' || parsed.meta.kind === 'md')) {
    CARDS.push({ file, ...parsed.meta, body: parsed.body });
  }
}

/** Code-skill card bodies whose intent is active (injected into the system prompt). */
export function getCards(intents = []) {
  const set = new Set(intents);
  return CARDS.filter((c) => c.kind === 'code' && set.has(c.intent)).map((c) => c.body);
}

/**
 * Startup check: every tool a card references must be registered. Logs warnings
 * (does not throw) so a typo in a card is caught early instead of failing live.
 */
export function validateCards(registeredToolNames) {
  const known = new Set(registeredToolNames);
  const warn = (msg) => console.log(JSON.stringify({ ts: new Date().toISOString(), level: 'warn', message: msg }));
  for (const c of CARDS) {
    if (c.backed_by && !known.has(c.backed_by)) {
      warn(`skill card ${c.file}: backed_by "${c.backed_by}" is not a registered tool`);
    }
  }
  return CARDS.map((c) => ({ file: c.file, name: c.name, intent: c.intent, kind: c.kind }));
}

export function listCards() {
  return CARDS.map((c) => ({ file: c.file, name: c.name, intent: c.intent, kind: c.kind }));
}
