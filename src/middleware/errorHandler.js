/**
 * Centralised error handler — must be registered last in Express.
 *
 * Catches both programmer errors (thrown inside route handlers) and
 * explicit next(err) calls.  Returns a consistent JSON shape so the
 * client always knows what to expect.
 */
export function errorHandler(err, req, res, next) { // eslint-disable-line no-unused-vars
  const status  = err.status ?? err.statusCode ?? 500;
  const message = err.message ?? 'Internal server error';

  console.error(JSON.stringify({
    ts:      new Date().toISOString(),
    level:   'error',
    status,
    message,
    stack:   process.env.NODE_ENV !== 'production' ? err.stack : undefined,
    path:    req.path,
    method:  req.method,
  }));

  res.status(status).json({ error: message });
}
