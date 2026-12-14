const crypto = require('crypto');
const rateLimit = require('express-rate-limit');
const { ipKeyGenerator } = require('express-rate-limit');
const { emailBucket } = require('../utils/email');
const { recordSecurityEvent } = require('../services/securityEvents');

// Limits on the endpoints anyone can call without signing in: sign-in, password
// reset, the invitation links and the contact forms. app.js mounts them ahead of
// the routes with applyRateLimiters(app).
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
//   address alone, except the contact forms' client tier (see there): sign-in
//   and reset add the email, and the link limiter adds the link itself. One person's expired link then never blocks anyone
//   else's invitation. Guessing a link is no threat to limit: a link holds 64
//   random hex characters, and query operators are refused (rejectQueryOperators).

const FIFTEEN_MINUTES = 15 * 60 * 1000;
const ONE_HOUR = 60 * 60 * 1000;

// Each refusal answers 429 with `message`. The first refusal of a window is
// logged and audited with the email and client address; later ones in the same
// window only reach the request log, so a flood writes one entry, not thousands.
const limiter = ({ name, message, ...options }) =>
  rateLimit({
    standardHeaders: true,
    legacyHeaders: false,
    passOnStoreError: true,
    handler: (req, res) => {
      if (req.rateLimit.used === req.rateLimit.limit + 1) {
        recordSecurityEvent(req, 'rate_limit.refused', {
          email: req.body?.email,
          statusCode: 429,
          limit: name,
        });
      }
      res.status(429).json({ success: false, message });
    },
    ...options,
  });

const clientIp = (req) => ipKeyGenerator(req.ip || '');
// One key per mailbox: victim+1@ and victim+2@ are the same person to the routes.
const bodyEmail = (req) => emailBucket(req.body?.email);

// Sign-in guessing is limited here and nowhere else. routes/auth.js locked an
// account after five wrong passwords: only a real account answered 423, the
// count was read and saved per request (40 parallel guesses were all checked),
// and a stranger kept the owner out. These keys are the same whether or not the
// account exists, and each counts before the route runs. Successful sign-ins do
// not count, and a completed password reset clears the email's keys.
//
// Accepted: a stranger can use up an email's 20 and keep its owner out for 15
// minutes; the reset link lets them back in. Once `trust proxy` is known to give
// the client's address, the address tier can carry more of the load.
const SIGNIN_REFUSED =
  'Too many failed sign-in attempts. Wait 15 minutes, or reset your password.';
const signinKey = (req) => `signin:${clientIp(req)}:${bodyEmail(req)}`;
const signinEmailKey = (req) => `signin-email:${bodyEmail(req)}`;

// Failed sign-ins for one email from one client address.
const signinLimiter = limiter({
  name: 'signin',
  windowMs: FIFTEEN_MINUTES,
  limit: 10,
  skipSuccessfulRequests: true,
  keyGenerator: signinKey,
  message: SIGNIN_REFUSED,
});

// Failed sign-ins for one email from anywhere, so guesses spread over many
// addresses are capped too. No RateLimit headers: they would replace those of
// the per-address tier, the one a person signing in meets first.
const signinEmailLimiter = limiter({
  name: 'signin-email',
  windowMs: FIFTEEN_MINUTES,
  limit: 20,
  standardHeaders: false,
  skipSuccessfulRequests: true,
  keyGenerator: signinEmailKey,
  message: SIGNIN_REFUSED,
});

/**
 * After a completed password reset: the email's owner may sign in again, from
 * the address the reset came from.
 */
async function clearSigninLimits(req, email) {
  const owner = { ip: req.ip, body: { email } };
  await Promise.all([
    signinLimiter.resetKey(signinKey(owner)),
    signinEmailLimiter.resetKey(signinEmailKey(owner)),
  ]);
}

// Reset emails sent to one address. Every request counts: the reply is the same
// whether or not the account exists.
const passwordResetRequestLimiter = limiter({
  name: 'forgot-password',
  windowMs: ONE_HOUR,
  limit: 5,
  keyGenerator: (req) => `forgot:${clientIp(req)}:${bodyEmail(req)}`,
  message:
    'Too many password reset requests. Check your inbox, or try again in an hour.',
});

// The link a request carries, in its body. Hashed, so no key holds a token.
const presentedLink = (req) =>
  crypto
    .createHash('sha256')
    .update(String(req.body?.token ?? ''))
    .digest('hex')
    .slice(0, 32);

// Retries of one invitation or reset link that did not work. A valid link never counts.
const tokenLimiter = limiter({
  name: 'link',
  windowMs: FIFTEEN_MINUTES,
  limit: 5,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => `token:${clientIp(req)}:${presentedLink(req)}`,
  message:
    'Too many invalid or expired links. Wait 15 minutes, or ask your administrator for a new one.',
});

// The contact and volunteer forms need no sign-in, and each mails the address the
// caller typed. With no limit anyone made ACS's mail server send 60 mails to one
// stranger. Every form counts, sent or refused.
//
// The client-address tier is the one key on the address alone: it is there to cap
// forms that each name a different person. While `trust proxy` is unconfirmed (see the note at
// the top), everyone behind one proxy address may share it: then a flood of
// forms can turn real visitors away for the rest of the hour.
const CONTACT_REFUSED = 'Too many messages. Please try again in an hour.';

// Forms naming one address, from anywhere.
const contactRecipientLimiter = limiter({
  name: 'contact-to',
  windowMs: ONE_HOUR,
  limit: 3,
  keyGenerator: (req) => `contact-to:${bodyEmail(req)}`,
  message: CONTACT_REFUSED,
});

// Forms from one client address, whatever they name.
const contactClientLimiter = limiter({
  name: 'contact-from',
  windowMs: ONE_HOUR,
  limit: 10,
  keyGenerator: (req) => `contact-from:${clientIp(req)}`,
  message: CONTACT_REFUSED,
});

/**
 * Mount the limiters. Call before the routes: Express runs middleware in the
 * order it was added.
 * @param {Express.Application} app
 */
function applyRateLimiters(app) {
  app.use('/api/auth/signin', signinLimiter, signinEmailLimiter);
  app.use('/api/auth/forgot-password', passwordResetRequestLimiter);
  app.use(
    ['/api/contact/submit', '/api/contact/volunteer'],
    contactClientLimiter,
    contactRecipientLimiter
  );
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

module.exports = { applyRateLimiters, clearSigninLimits };
