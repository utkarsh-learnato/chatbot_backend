import { config } from '../config.js';

/**
 * JWT verification middleware.
 *
 * We trust the LMS as the auth issuer — the token is signed by the LMS,
 * not by us, so we decode (not verify) it to extract user context.
 * The real validation happens when tool calls hit the LMS API: if the token
 * is expired or forged, the LMS will reject those requests with 401.
 *
 * What this middleware enforces:
 *  - A Bearer token MUST be present — no token, no access.
 *  - The token must be a decodable JWT (3 base64 segments).
 */
export function requireAuth(req, res, next) {
  const header = req.headers.authorization ?? '';
  const [scheme, token] = header.split(' ');

  if (scheme?.toLowerCase() !== 'bearer' || !token) {
    return res.status(401).json({ error: 'Authentication required. Please log in.' });
  }

  try {
    const parts = token.split('.');
    if (parts.length !== 3) throw new Error('Malformed JWT');

    const payload = JSON.parse(
      Buffer.from(
        parts[1].replace(/-/g, '+').replace(/_/g, '/'),
        'base64'
      ).toString('utf8')
    );

    req.user      = payload;
    req.userToken = token;
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid token. Please log in again.' });
  }
}
