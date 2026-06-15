/**
 * Auth proxy routes — no JWT required on these endpoints.
 *
 * Proxies to the LMS auth API so the frontend avoids CORS issues.
 *
 * POST /api/auth/guest-token  → fetch a tenant guest token
 * POST /api/auth/login        → email + password login (needs guest token as Bearer)
 */

import { Router } from 'express';
import axios      from 'axios';
import { config } from '../config.js';

const router = Router();

// ── GET guest token for the configured tenant ────────────────────────────────

router.post('/auth/guest-token', async (req, res, next) => {
  try {
    const url = new URL(config.lmsApiBaseUrl);
    // e.g. https://teams.learnato.in  →  subDomain=teams, domain=learnato.in
    const hostParts = url.hostname.split('.');
    const subDomain = req.body.subDomain ?? (hostParts.length >= 3 ? hostParts[0] : '');
    const domain    = req.body.domain    ?? hostParts.slice(-2).join('.');

    const r = await axios.post(
      `${config.lmsApiBaseUrl}/api/auth/guest-token`,
      { domain, subDomain },
      { headers: { 'Content-Type': 'application/json' } }
    );
    res.json(r.data);
  } catch (err) {
    const status  = err.response?.status ?? 502;
    const message = err.response?.data?.message || err.response?.data?.error || err.message;
    res.status(status).json({ error: message });
  }
});

// ── Login with email + password (guest token required as Bearer) ─────────────

router.post('/auth/login', async (req, res, next) => {
  try {
    const { email, password, guestToken } = req.body;

    if (!email || !password)    return res.status(400).json({ error: 'email and password are required.' });
    if (!guestToken)             return res.status(400).json({ error: 'guestToken is required.' });

    const r = await axios.post(
      `${config.lmsApiBaseUrl}/api/auth/user-login`,
      { email, password },
      {
        headers: {
          'Content-Type':  'application/json',
          Authorization:   `Bearer ${guestToken}`,
        },
      }
    );
    res.json(r.data);
  } catch (err) {
    const status  = err.response?.status ?? 502;
    const message = err.response?.data?.message || err.response?.data?.error || err.message;
    res.status(status).json({ error: message });
  }
});

export default router;
