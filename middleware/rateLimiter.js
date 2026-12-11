const crypto = require('crypto');
const rateLimit = require('express-rate-limit');
const { ipKeyGenerator } = require('express-rate-limit');

// Limits on the endpoints anyone can call without signing in: sign-in, password
// reset and the invitation links. app.js mounts them ahead of the routes with
// applyRateLimiters(app).
//
// Until 2026-12-11 index.js applied a longer list after require('./app'), when
// app.js had already mounted every route and the catch-all 404, so none of them
// ever ran. That list is gone rather than switched on: its write limiters ran
// before sign-in, keyed on a req.user that did not exist yet, so every admin in
// the country would have shared 20 writes an hour.
//
// - The store is in memory, one per process. passOnStoreError lets a request
//   through if the store ever fails, so a limiter fault never blocks sign-in.
// - In production the API sits behind two proxies and `trust proxy` is 1, so
//   req.ip may be the inner proxy's address for everyone. So no key is the
//   address alone: sign-in and reset add the email, and the link limiter adds
//   the link itself. One person's expired link then never blocks anyone
//   else's invitation. Guessing a link is no threat to limit: a link holds 64
//   random hex characters, and query operators are refused (rejectQueryOperators).

const FIFTEEN_MINUTES = 15 * 60 * 1000;
const ONE_HOUR = 60 * 60 * 1000;

const limiter = ({ message, ...options }) =>
  rateLimit({
    standardHeaders: true,
    legacyHeaders: false,
    passOnStoreError: true,
    handler: (req, res) => {
      res.status(429).json({ success: false, message });
    },
    ...options,
  });

const clientIp = (req) => ipKeyGenerator(req.ip || '');
const bodyEmail = (req) =>
  String(req.body?.email ?? '')
    .trim()
    .toLowerCase();

// Failed sign-ins for one email from one address. Successful ones do not count.
const signinLimiter = limiter({
  windowMs: FIFTEEN_MINUTES,
  limit: 10,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => `signin:${clientIp(req)}:${bodyEmail(req)}`,
  message:
    'Too many failed sign-in attempts. Wait 15 minutes, or reset your password.',
});

// Reset emails sent to one address. Every request counts: the reply is the same
// whether or not the account exists.
const passwordResetRequestLimiter = limiter({
  windowMs: ONE_HOUR,
  limit: 5,
  keyGenerator: (req) => `forgot:${clientIp(req)}:${bodyEmail(req)}`,
  message:
    'Too many password reset requests. Check your inbox, or try again in an hour.',
});

// The link a request carries: the body's token, or the path's last segment for
// GET /api/auth/check-verification-token/:token. Hashed, so no key holds a token.
const presentedLink = (req) =>
  crypto
    .createHash('sha256')
    .update(String(req.body?.token ?? req.path.split('/').pop() ?? ''))
    .digest('hex')
    .slice(0, 32);

// Retries of one invitation or reset link that did not work. A valid link never counts.
const tokenLimiter = limiter({
  windowMs: FIFTEEN_MINUTES,
  limit: 5,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => `token:${clientIp(req)}:${presentedLink(req)}`,
  message:
    'Too many invalid or expired links. Wait 15 minutes, or ask your administrator for a new one.',
});

/**
 * Mount the limiters. Call before the routes: Express runs middleware in the
 * order it was added.
 * @param {Express.Application} app
 */
function applyRateLimiters(app) {
  app.use('/api/auth/signin', signinLimiter);
  app.use('/api/auth/forgot-password', passwordResetRequestLimiter);
  app.use(
    [
      '/api/auth/reset-password',
      '/api/auth/verify-email',
      '/api/auth/verify-email-and-set-password',
      '/api/auth/check-verification-token',
    ],
    tokenLimiter
  );
}

module.exports = { applyRateLimiters };
