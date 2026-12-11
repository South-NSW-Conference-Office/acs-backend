const { run } = require('./_harness');
run('16 smaller gaps: unverified sign-in, password policy skipped, expired role grants honoured', async (ctx, r) => {
  const { User } = ctx.models;
  const sa = ctx.as(await ctx.login(ctx.users.superAdmin.email));

  // (a) Sign-in does not check email verification. That is a hole only if a
  // stranger can make an account for an address they do not own. Nobody can:
  // /api/auth/register and POST /api/users both need a signed-in admin with
  // users.create, so every account with a password was made by an admin, who
  // chose that password (18 checks those still sign in). Refusing unverified
  // accounts would lock those people out. So this checks the premise: a
  // stranger cannot register. Changed on fix/auth-accounts; the first version
  // had a super admin register the account and called its sign-in a hole.
  const selfReg = await ctx.agent.post('/api/auth/register').send({ name: 'Stranger', email: 'unverified@test.invalid', password: ctx.PASSWORD });
  const selfIn = await ctx.agent.post('/api/auth/signin').send({ email: 'unverified@test.invalid', password: ctx.PASSWORD });
  r.step('a stranger registers an account for an address they do not own, then signs in',
    `register HTTP ${selfReg.status}; signin HTTP ${selfIn.status}`,
    'register HTTP 401, sign-in refused', selfReg.status !== 401 || selfIn.status === 200);

  // (b) POST /api/users skips the password policy the other endpoints enforce
  const weakReset = await sa.post('/api/auth/register').send({ name: 'Weak2', email: 'weak2@test.invalid', password: '123456' });
  const weak = await sa.post('/api/users').send({ name: 'Weak', email: 'weak@test.invalid', password: '123456' });
  const weakIn = await ctx.agent.post('/api/auth/signin').send({ email: 'weak@test.invalid', password: '123456' });
  r.step('POST /api/users with password "123456"',
    `HTTP ${weak.status}; sign-in with "123456": HTTP ${weakIn.status} (policy elsewhere: /api/auth/register with "123456" -> HTTP ${weakReset.status} "${weakReset.body.message}")`,
    'HTTP 400 "Password does not meet requirements"', weak.status === 201 && weakIn.status === 200);

  // (c) expiresAt on a role assignment is stored but never enforced
  const expired = await User.create({
    name: 'Expired Conf Admin', email: 'expired@test.invalid', password: ctx.PASSWORD, verified: true,
    conferenceAssignments: [{ conference: ctx.orgs.confA1._id, role: ctx.roles.conference_admin._id, expiresAt: new Date(Date.now() - 30 * 24 * 3600e3) }],
  });
  const ex = ctx.as(await ctx.login(expired.email));
  const who = await ex.get('/api/auth/is-auth-hierarchical');
  const write = await ex.post('/api/churches').send({ name: 'Created on an expired grant', conferenceId: ctx.orgs.confA1._id.toString() });
  r.step('conference_admin assignment that expired 30 days ago',
    `is-auth role=${who.body?.data?.role?.name}; POST /api/churches -> HTTP ${write.status}`,
    'no role; HTTP 403', write.status === 201);
});
