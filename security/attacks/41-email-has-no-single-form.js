// OWASP A04 / A07, review of 2026-12-14. An email had no single form.
// middleware/rateLimiter.js keyed the forgot-password limit (5 an hour) on the
// address as typed, and routes/auth.js then ran express-validator's
// normalizeEmail(), which drops "+tag" for Gmail, Outlook and iCloud and the
// dots for Gmail. So victim+1@, victim+2@ ... were new keys to the limiter and the
// same account to the handler: every request mailed the victim and replaced the
// reset link sent before it. The other way round, POST /api/users stored the
// address as typed and sign-in looked up the normalized one, so an admin created
// as first.last@gmail.com could never sign in.
//
// Required: one stored form (trimmed, lower case, dots and tags kept), one
// bucket per mailbox for limits, and rows stored in the old stripped form still
// found.
const crypto = require('crypto');
const { run } = require('./_harness');

run('41 the reset limit is skipped with +tag addresses; dotted Gmail admins cannot sign in', async (ctx, r) => {
  const { User } = ctx.models;
  const forgot = (email) => ctx.agent.post('/api/auth/forgot-password').send({ email });
  await User.create({ name: 'Outlook Victim', email: 'victim@outlook.com', password: ctx.PASSWORD, verified: true });

  const plain = [];
  for (let i = 0; i < 8; i++) plain.push((await forgot('victim@outlook.com')).status);
  r.info(`control, the same address 8 times: ${plain.join(' ')}`);
  const genuine = await ctx.mailTo('victim@outlook.com');
  await new Promise((done) => setTimeout(done, 300));
  const genuineToken = /token=([0-9a-f]{64})/.exec(ctx.sent.filter((m) => m.to === 'victim@outlook.com').pop()?.html || genuine?.html || '')?.[1];

  const before = ctx.sent.length;
  const tagged = [];
  for (let i = 0; i < 40; i++) tagged.push((await forgot(`victim+${i}@outlook.com`)).status);
  await new Promise((done) => setTimeout(done, 300));
  const mails = ctx.sent.slice(before).filter((m) => m.to === 'victim@outlook.com').length;
  r.step('40 more requests for the same person, typed victim+0@ ... victim+39@outlook.com',
    `429s: ${tagged.filter((s) => s === 429).length} of 40; reset emails sent to victim@outlook.com: ${mails}`,
    "429 for every one: the hour's 5 are used up", mails > 0);

  const live = await User.exists({ email: 'victim@outlook.com', resetPasswordToken: crypto.createHash('sha256').update(genuineToken || '').digest('hex') });
  r.step('the reset link the victim received before the flood',
    live ? 'still works' : 'no longer works: a later request replaced it',
    "still works (a stranger cannot cancel someone's reset link)", !live);

  const sa = ctx.as(await ctx.login(ctx.users.superAdmin.email));
  const church = { church: String(ctx.orgs.churchA1x._id), role: String(ctx.roles.church_admin._id) };
  const made = await sa.post('/api/users').send({ name: 'Dotted Gmail', email: 'First.Last@Gmail.com', password: ctx.PASSWORD, verified: true, churchAssignments: [church] });
  const signin = await ctx.agent.post('/api/auth/signin').send({ email: 'first.last@gmail.com', password: ctx.PASSWORD });
  r.step('an admin created as First.Last@Gmail.com signs in as first.last@gmail.com',
    `create HTTP ${made.status} (stored as ${made.body?.data?.email}); sign-in HTTP ${signin.status}`,
    'stored as first.last@gmail.com; sign-in HTTP 200', made.body?.data?.email !== 'first.last@gmail.com' || signin.status !== 200);

  // A row register or a script stored in the old stripped Gmail form.
  await User.create({ name: 'Old Row', email: 'oldform@gmail.com', password: ctx.PASSWORD, verified: true });
  const old = await ctx.agent.post('/api/auth/signin').send({ email: 'Old.Form@gmail.com', password: ctx.PASSWORD });
  r.step('an account stored as oldform@gmail.com signs in as Old.Form@gmail.com',
    `HTTP ${old.status}`, 'HTTP 200 (rows stored in the old form are still found)', old.status !== 200);

  const twin = await sa.post('/api/users').send({ name: 'Same Mailbox', email: 'old.form@gmail.com', churchAssignments: [church] });
  const owners = await User.countDocuments({ email: { $in: ['oldform@gmail.com', 'old.form@gmail.com'] } });
  r.step('create old.form@gmail.com while oldform@gmail.com has an account',
    `HTTP ${twin.status}; accounts for that mailbox: ${owners}`,
    'HTTP 409 and one account (two would make sign-in pick either)', owners !== 1);
});
