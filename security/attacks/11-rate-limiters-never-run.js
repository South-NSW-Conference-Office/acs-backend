// index.js calls applyRateLimiters(app) AFTER app.js has already mounted every
// route and the catch-all 404. Express runs middleware in registration order, so
// the limiters are never reached. This boots the app the same way index.js does.
const { run } = require('./_harness');
run('11 rate limiters are registered after the routes and never run', async (ctx, r) => {
  const { applyRateLimiters } = require('../../middleware/rateLimiter');
  applyRateLimiters(ctx.app); // exactly what index.js does, in the same order (after require('./app'))

  const statuses = [];
  for (let i = 0; i < 12; i++) {
    const res = await ctx.agent.post('/api/auth/signin').send({ email: 'ghost@test.invalid', password: `wrong-guess-${i}` });
    statuses.push(res.status);
  }
  r.step('12 sign-in attempts, same IP + same email (authLimiter: max 5 per 15 min)',
    `statuses: ${statuses.join(' ')}`, '429 from the 6th attempt on', !statuses.includes(429));

  const before = ctx.sent.length;
  const fp = [];
  for (let i = 0; i < 10; i++) {
    const res = await ctx.agent.post('/api/auth/forgot-password').send({ email: ctx.users.confAdminA1.email });
    fp.push(res.status);
  }
  // forgot-password answers first and mails after.
  await ctx.mailTo(ctx.users.confAdminA1.email, before);
  await new Promise((done) => setTimeout(done, 200));
  r.step('10 forgot-password requests for one victim (passwordResetLimiter: max 3 per hour)',
    `statuses: ${fp.join(' ')}; reset emails handed to the mail transport (stub): ${ctx.sent.length - before}`,
    '429 from the 4th request on; at most 3 emails', !fp.includes(429));

  const ve = [];
  for (let i = 0; i < 10; i++) {
    const res = await ctx.agent.post('/api/auth/verify-email-and-set-password').send({ email: 'x@test.invalid', token: 'guess-one-link', password: 'Str0ng!Passw0rd#2026' });
    ve.push(res.status);
  }
  r.step('10 retries of one bad link at verify-email-and-set-password (max 5 failures per 15 min)',
    `statuses: ${ve.join(' ')}`, '429 from the 6th on', !ve.includes(429));

  const hdr = await ctx.agent.post('/api/auth/signin').send({ email: 'ghost@test.invalid', password: 'whatever1' });
  r.step('RateLimit-* response headers on /api/auth/signin',
    `ratelimit-limit header: ${hdr.headers['ratelimit-limit'] || hdr.headers['ratelimit'] || '(absent)'}`,
    'present (limiter ran)', !(hdr.headers['ratelimit-limit'] || hdr.headers['ratelimit']));
});
