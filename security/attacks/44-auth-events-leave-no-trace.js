// OWASP A09, review of 2026-12-14. A failed sign-in, a refused (rate-limited)
// attempt, a password-reset request and a completed reset left nothing that
// named the account and the client address: the request log held only
// "POST /signin - 401", and the audit log (GET /api/super-admin/audit-logs) had
// no entry. Nobody could tell who was being guessed at, from where, or who reset
// whose password.
//
// Required: each leaves a WARN log line and an audit entry with the account's
// email and the client address.
const path = require('path');
const fs = require('fs');
const { run } = require('./_harness');

const LOG = path.join(__dirname, '..', '..', 'logs', `attack-44-${process.pid}.log`);
process.env.LOG_LEVEL = 'INFO'; // the logger's default when LOG_LEVEL is unset
process.env.LOG_FILE = LOG;
for (const method of ['log', 'warn', 'error']) {
  const print = console[method];
  console[method] = (...args) => (/\[(INFO|WARN|ERROR)\]/.test(String(args[0])) ? undefined : print(...args));
}

run('44 failed sign-ins, refusals and password resets leave no trace of who and from where', async (ctx, r) => {
  const { AuditLog } = require('../../middleware/auditLog');
  ctx.app.set('trust proxy', true);
  const FROM = '203.0.113.44';
  const post = (url, body) => ctx.agent.post(url).set('X-Forwarded-For', FROM).send(body);
  const victim = ctx.users.confAdminA1.email;
  const settle = () => new Promise((done) => setTimeout(done, 300));

  const events = [];
  const check = async (label, send, email) => {
    const audits = await AuditLog.countDocuments();
    const logLines = () => (fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean) : []);
    const already = logLines().length;
    const res = await send();
    await settle();
    const written = logLines().slice(already).map((l) => JSON.parse(l));
    const line = written.find((l) => l.level === 'WARN' && l.email === email && l.ip === FROM);
    const audit = (await AuditLog.find().sort({ _id: 1 }).skip(audits).lean()).find((a) => a.metadata?.email === email && a.ipAddress === FROM);
    events.push(label);
    r.step(label,
      `HTTP ${res.status}; WARN line with the email and address: ${line ? `"${line.message}"` : 'none'}; audit entry: ${audit ? audit.action : 'none'}`,
      'a WARN line and an audit entry, each with the email and the client address', !line || !audit);
  };

  await check('a failed sign-in for a real account', () => post('/api/auth/signin', { email: victim, password: 'Wrong!Passw0rd1' }), victim);
  await check('a failed sign-in for an unknown email', () => post('/api/auth/signin', { email: 'nobody-here@test.invalid', password: 'Wrong!Passw0rd1' }), 'nobody-here@test.invalid');

  for (let i = 0; i < 10; i++) await post('/api/auth/signin', { email: 'guessed@test.invalid', password: `Wrong!Passw0rd${i}` });
  await check('a sign-in the rate limit refuses', () => post('/api/auth/signin', { email: 'guessed@test.invalid', password: 'Wrong!Passw0rd' }), 'guessed@test.invalid');

  const before = ctx.sent.length;
  await check('a password-reset request', () => post('/api/auth/forgot-password', { email: victim }), victim);
  const mail = await ctx.mailTo(victim, before);
  const token = /token=([0-9a-f]{64})/.exec(mail?.html || '')?.[1];
  await check('a completed password reset', () => post('/api/auth/reset-password', { token, password: 'N3w!Passw0rd#2026' }), victim);

  fs.rmSync(LOG, { force: true });
});
