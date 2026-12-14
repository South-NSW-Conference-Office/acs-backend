// services/emailService.js built its HTML mails with template strings and escaped
// nothing: `Hello ${user.name},` in the invitation and the welcome mail. A church
// admin, the lowest admin, made ACS send a genuine "Verify your email" mail with
// their own headings and links inside it.
// Adapted from the OWASP review (adv-1 05).
const { run } = require('./_harness');

const PAYLOAD = 'there</p><h2>Your payment details have expired</h2><p><a href="http://evil.invalid/pay">Update your card</a></p><p style="display:none">';
const injected = (mail) => /<a href="http:\/\/evil\.invalid|<h2>Your payment/.test(mail?.html || '');
const greeting = (mail) => ((mail?.html || '').split('\n').find((l) => l.includes('Hello ')) || '').trim().slice(0, 200);

run('54 a church admin puts their own HTML and links in ACS account emails', async (ctx, r) => {
  const { User } = ctx.models;
  const churchAdmin = ctx.as(await ctx.login(ctx.users.churchAdminA1x.email));
  const before = ctx.sent.length;
  const res = await churchAdmin.post('/api/users').send({
    name: PAYLOAD, email: 'new.viewer@test.invalid',
    churchAssignments: [{ church: String(ctx.orgs.churchA1x._id), role: String(ctx.roles.church_viewer._id) }],
  });
  const invite = ctx.sent.slice(before).find((m) => m.to === 'new.viewer@test.invalid');
  r.step('church admin A1x: POST /api/users with HTML in the name; the invitation mail',
    `HTTP ${res.status}; mail sent: ${Boolean(invite)}; greeting line: ${greeting(invite)}`,
    'the name arrives as text (&lt;h2&gt;...), no link of the caller\'s', !invite || injected(invite));

  // The invitee sets a password; ACS sends the welcome mail with the same name.
  const token = (await User.findOne({ email: 'new.viewer@test.invalid' }).select('+emailVerificationToken').lean())?.emailVerificationToken;
  const mark = ctx.sent.length;
  const verify = await ctx.agent.post('/api/auth/verify-email-and-set-password').send({ token, password: 'N3w!Viewer#Passw0rd' });
  await new Promise((done) => setTimeout(done, 200));
  const welcome = ctx.sent.slice(mark).find((m) => m.to === 'new.viewer@test.invalid');
  r.step('the invitee sets a password; the welcome mail',
    `HTTP ${verify.status}; mail sent: ${Boolean(welcome)}; greeting line: ${greeting(welcome)}`,
    'the name arrives as text', !welcome || injected(welcome));
});
