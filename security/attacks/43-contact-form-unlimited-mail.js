// OWASP A04, review of 2026-12-14. POST /api/contact/submit and /volunteer need no
// sign-in and had no rate limit (applyRateLimiters covered only /api/auth/*).
// Each call mails the ACS inbox and a confirmation to whatever address the
// caller typed, so anyone made ACS's mail server send 60 mails to one stranger,
// or one each to a list of strangers.
//
// Required: a handful an hour per address mailed, and per client address.
// (What the confirmation says, and whether an unverified address gets one, is a
// separate change to routes/contact.js and services/emailService.js.)
const { run } = require('./_harness');

const contact = (email) => ({ name: 'A Visitor', email, phone: '0400 000 000', subject: 'A question', message: 'ten chars or more' });
const volunteer = (email) => ({
  name: 'A Visitor', email, phone: '0400 000 000', availability: 'weekends', interests: 'foodbank',
  motivation: 'I would like to help on weekends.',
});

run('43 the contact form mails anyone, unlimited and without sign-in', async (ctx, r) => {
  ctx.app.set('trust proxy', true); // so each request below can come from its own address

  const before = ctx.sent.length;
  const toOne = [];
  for (let i = 0; i < 60; i++) {
    const res = await ctx.agent.post('/api/contact/submit').set('X-Forwarded-For', `198.51.100.${i + 1}`).send(contact('stranger@example.org'));
    toOne.push(res.status);
  }
  const toStranger = ctx.sent.slice(before).filter((m) => m.to === 'stranger@example.org').length;
  r.step('60 anonymous contact forms naming stranger@example.org, each from a different address',
    `accepted: ${toOne.filter((s) => s !== 429).length} of 60 (429s: ${toOne.filter((s) => s === 429).length}); mails to the stranger: ${toStranger}`,
    'at most 3 accepted an hour for one address', toOne.filter((s) => s !== 429).length > 3);

  const fromOne = [];
  for (let i = 0; i < 20; i++) {
    const res = await ctx.agent.post('/api/contact/volunteer').set('X-Forwarded-For', '203.0.113.9').send(volunteer(`person${i}@example.org`));
    fromOne.push(res.status);
  }
  r.step('20 anonymous volunteer forms from one client address, each naming a different person',
    `accepted: ${fromOne.filter((s) => s !== 429).length} of 20; ${fromOne.join(' ')}`,
    'at most 10 accepted an hour from one address', fromOne.filter((s) => s !== 429).length > 10);
});
