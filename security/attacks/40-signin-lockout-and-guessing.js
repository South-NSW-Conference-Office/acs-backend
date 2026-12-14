// OWASP A07 / A04, review of 2026-12-14. Sign-in guessing was not really limited,
// and the account lock told a stranger which emails have an account.
// - routes/auth.js locked an account for 15 minutes after 5 wrong passwords and
//   answered 423 while locked. Only a real account could answer 423, the lock
//   never reset its count (one more guess after it ran out locked it again), and
//   a completed password reset left it locked. Anyone who knew an admin's email
//   kept them out.
// - The count was read, increased and saved per request, so 40 guesses sent at
//   once were all checked, and the limiter keyed on the address as typed, so
//   Gmail spellings of one address were 40 different keys.
//
// Required: the limiter alone limits guessing, keyed the same for accounts that
// exist and those that do not; failed attempts only; one key per client address
// and email (10 per 15 minutes) and one per email (20); a completed reset clears
// the email's keys. Accepted: a stranger can still use up an email's 20 and keep
// its owner out for 15 minutes; the reset link gets them back in.
const { run } = require('./_harness');

run('40 the sign-in lock tells who has an account and locks out the owner; guessing is not limited', async (ctx, r) => {
  const { User } = ctx.models;
  const signin = (email, password, from) => {
    const req = ctx.agent.post('/api/auth/signin');
    if (from) req.set('X-Forwarded-For', from);
    return req.send({ email, password });
  };
  const tries = async (n, email, password, from) => {
    const out = [];
    for (let i = 0; i < n; i++) out.push(await signin(email, `${password}-${i}`, from));
    return out;
  };
  const victim = ctx.users.superAdmin.email;

  const ghost = await tries(6, 'ghost@test.invalid', 'Wrong!Passw0rd');
  const real = await tries(6, victim, 'Wrong!Passw0rd');
  r.step('6 wrong passwords: an unknown email vs the real super admin',
    `unknown -> ${ghost.map((x) => x.status).join(' ')} | super admin -> ${real.map((x) => x.status).join(' ')}`,
    'the same statuses for both', ghost.map((x) => x.status).join() !== real.map((x) => x.status).join());

  const owner = await signin(victim, ctx.PASSWORD);
  r.step('the super admin signs in with the CORRECT password after a stranger sent 6 wrong ones',
    `HTTP ${owner.status} ${owner.body.message}`, 'HTTP 200 (a stranger cannot lock the owner out)', owner.status !== 200);

  // The lock an old release left on an account runs out; one more wrong guess.
  await User.updateOne({ _id: ctx.users.superAdmin._id }, { $set: { lockUntil: new Date(Date.now() - 1000), failedLoginAttempts: 6 } }, { strict: false });
  await signin(victim, 'One!More#Wrong1');
  const again = await signin(victim, ctx.PASSWORD);
  r.step('a lock has run out; ONE more wrong guess, then the correct password',
    `HTTP ${again.status}`, 'HTTP 200 (one stray guess does not lock the owner out)', again.status !== 200);

  // Same answer when the limit trips, account or not.
  const known = await tries(12, ctx.users.confAdminA1.email, 'Wrong!Passw0rd');
  const unknown = await tries(12, 'ghost-two@test.invalid', 'Wrong!Passw0rd');
  const seq = (list) => list.map((x) => x.status).join(' ');
  const lastBody = (list) => JSON.stringify(list[list.length - 1].body);
  r.step('12 wrong passwords: a real conference admin vs an unknown email',
    `real -> ${seq(known)} | unknown -> ${seq(unknown)}`,
    'the same statuses and the same last answer for both',
    seq(known) !== seq(unknown) || lastBody(known) !== lastBody(unknown));

  // 40 guesses at once, Gmail spellings of one account, the right password last.
  await User.create({ name: 'Gmail Admin', email: 'victimadmin@gmail.com', password: ctx.PASSWORD, verified: true, isSuperAdmin: true });
  const spellings = [];
  for (let i = 1; i < 'victimadmin'.length; i++) spellings.push(`${'victimadmin'.slice(0, i)}.${'victimadmin'.slice(i)}@gmail.com`);
  for (let i = 0; spellings.length < 40; i++) spellings.push(`victimadmin+${i}@googlemail.com`);
  const burst = await Promise.all(spellings.map((email, i) => signin(email, i === 39 ? ctx.PASSWORD : `Wrong-guess-${i}!`)));
  const counts = {};
  for (const res of burst) counts[res.status] = (counts[res.status] || 0) + 1;
  r.step('40 sign-ins at once for one Gmail account in 40 spellings (39 wrong, the right one last)',
    `statuses ${JSON.stringify(counts)}; the 40th -> ${burst[39].status}${burst[39].body?.data?.token ? ' WITH A TOKEN' : ''}`,
    'at most 10 passwords checked (401), the rest 429; the 40th never signs in',
    (counts[401] || 0) > 10 || Boolean(burst[39].body?.data?.token));

  // Guesses spread over client addresses: each stays under 10, the email is capped at 20.
  ctx.app.set('trust proxy', true);
  await User.create({ name: 'Spread Target', email: 'spread@test.invalid', password: ctx.PASSWORD, verified: true });
  const spread = [];
  for (const from of ['198.51.100.1', '198.51.100.2', '198.51.100.3']) {
    spread.push(...(await tries(8, 'spread@test.invalid', 'Wrong!Passw0rd', from)).map((x) => x.status));
  }
  r.step('24 wrong passwords for one email, 8 from each of 3 client addresses',
    spread.join(' '), '429 once the email has 20 failures, though no address reached 10',
    !spread.slice(20).every((s) => s === 429));

  const blocked = await signin('spread@test.invalid', ctx.PASSWORD, '203.0.113.7');
  r.info(`accepted tradeoff: the owner, from their own address, with the right password -> HTTP ${blocked.status}`);

  // The owner resets the password by email, then signs in.
  const before = ctx.sent.length;
  await ctx.agent.post('/api/auth/forgot-password').set('X-Forwarded-For', '203.0.113.7').send({ email: 'spread@test.invalid' });
  const mail = await ctx.mailTo('spread@test.invalid', before);
  const token = /token=([0-9a-f]{64})/.exec(mail?.html || '')?.[1];
  const NEW = 'N3w!Passw0rd#2026';
  const reset = await ctx.agent.post('/api/auth/reset-password').set('X-Forwarded-For', '203.0.113.7').send({ token, password: NEW });
  const back = await signin('spread@test.invalid', NEW, '203.0.113.7');
  r.step('the owner resets the password by the emailed link, then signs in with the new one',
    `reset HTTP ${reset.status}; sign-in HTTP ${back.status} ${back.body.message}`,
    'HTTP 200 (a completed reset clears what a stranger ran up)', back.status !== 200);
});
