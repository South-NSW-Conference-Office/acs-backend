// POST /api/users copies unionAssignments/conferenceAssignments/churchAssignments
// from the body without checking the role or the entity against the caller.
// A church admin creates a brand-new account holding the super_admin role, with
// a password they choose, and signs in as it. Ported from adversary-2/06.
const { run } = require('./_harness');
run('17 church admin creates a super_admin account through POST /api/users', async (ctx, r) => {
  const api = ctx.as(await ctx.login(ctx.users.churchAdminA1x.email));
  const pw = 'Puppet!Passw0rd1';

  const res = await api.post('/api/users').send({
    name: 'Sock Puppet', email: 'puppet@test.invalid', password: pw,
    unionAssignments: [{ union: String(ctx.orgs.unionB._id), role: String(ctx.roles.super_admin._id) }],
  });
  r.step('church admin POSTs /api/users with unionAssignments [{union B, super_admin}] and a password',
    `HTTP ${res.status} "${res.body.message}"`, 'HTTP 403', res.status === 201);
  r.step('the create response carries the invitation token',
    `emailVerificationToken=${String(res.body?.data?.emailVerificationToken).slice(0, 16)}...`,
    'no token in any API response', Boolean(res.body?.data?.emailVerificationToken));

  const signin = await ctx.agent.post('/api/auth/signin').send({ email: 'puppet@test.invalid', password: pw });
  const token = signin.body?.data?.token;
  const stats = token ? await ctx.as(token).get('/api/super-admin/stats') : null;
  r.step('sign in as the new account and call GET /api/super-admin/stats',
    `signin HTTP ${signin.status}; stats HTTP ${stats ? stats.status : '(no token)'}`,
    'no such account, or HTTP 403', stats?.status === 200);
});
