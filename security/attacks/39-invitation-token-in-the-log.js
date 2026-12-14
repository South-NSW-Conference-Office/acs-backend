// OWASP A09 / A07, review of 2026-12-14. The admin panel's set-password page
// (admin/src/app/verify-email/page.tsx) checked an invitation with
// GET /api/auth/check-verification-token/<token>, and app.js logged every
// request as "[REQUEST] <method> <req.path>" at INFO, the default level. So every
// invitation token was written to logs/app.log, and whoever read the log set the
// invited admin's password and signed in as them.
//
// Required: no API route takes a secret in its path, no log line holds a URL,
// and the panel's token check still works with the token in the body.
const path = require('path');
const fs = require('fs');
const { run } = require('./_harness');

// The harness silences the log (LOG_LEVEL=ERROR). Production leaves LOG_LEVEL
// unset, which loggerService reads as INFO. Read before boot() requires the app.
const LOG = path.join(__dirname, '..', '..', 'logs', `attack-39-${process.pid}.log`);
process.env.LOG_LEVEL = 'INFO';
process.env.LOG_FILE = LOG;
// The logger prints every line outside production. Keep the report readable.
for (const method of ['log', 'warn', 'error']) {
  const print = console[method];
  console[method] = (...args) => (/\[(INFO|WARN|ERROR)\]/.test(String(args[0])) ? undefined : print(...args));
}

run('39 an invitation token is written to the app log, and usable from there', async (ctx, r) => {
  const sa = ctx.as(await ctx.login(ctx.users.superAdmin.email));
  const created = await sa.post('/api/users').send({ name: 'New Church Admin', email: 'invitee@test.invalid' });
  const invite = ctx.sent.find((m) => m.to === 'invitee@test.invalid');
  const token = /token=([0-9a-f]{64})/.exec(invite?.html || '')?.[1];
  r.info(`invitation created HTTP ${created.status}; emailed token ${token ? `${token.slice(0, 8)}...` : 'none'}`);

  // The invitee opens the link. The old panel asked with the token in the path.
  const inPath = await ctx.agent.get(`/api/auth/check-verification-token/${token}`);
  r.step('GET /api/auth/check-verification-token/<token> (the token in the URL path)',
    `HTTP ${inPath.status}`, 'HTTP 404: no API route takes a secret in its path', inPath.status !== 404);

  const inBody = await ctx.agent.post('/api/auth/check-verification-token').send({ token });
  r.step('POST /api/auth/check-verification-token with the token in the body (what the panel does now)',
    `HTTP ${inBody.status} requiresPasswordSetup=${inBody.body?.data?.requiresPasswordSetup}`,
    'HTTP 200 and the invitee needs a password', inBody.status !== 200 || inBody.body?.data?.requiresPasswordSetup !== true);

  await new Promise((done) => setTimeout(done, 300));
  const lines = fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').split('\n') : [];
  const leaked = lines.find((line) => line.includes(token)) || '';
  const sample = lines.find((line) => line.includes('check-verification-token')) || '';
  r.info(`a log line for that route: ${sample.slice(0, 170)}`);
  r.step('logs/app.log after the invitee opened the link',
    leaked ? `holds the token: ${leaked.slice(0, 170)}` : 'no line holds the token',
    'no line holds the token', Boolean(leaked));

  // Whoever reads the log sets the password before the invitee does.
  const fromLog = /[0-9a-f]{64}/.exec(leaked)?.[0];
  const take = fromLog
    ? await ctx.agent.post('/api/auth/verify-email-and-set-password').send({ token: fromLog, password: 'Att4cker!Owns#It' })
    : { status: 'no token to use' };
  const signin = await ctx.agent.post('/api/auth/signin').send({ email: 'invitee@test.invalid', password: 'Att4cker!Owns#It' });
  r.step("set the invitee's password with a token read from the log, then sign in as them",
    `set-password HTTP ${take.status}; sign-in HTTP ${signin.status}`,
    'impossible: the log holds no usable token', signin.status === 200);

  fs.rmSync(LOG, { force: true });
});
