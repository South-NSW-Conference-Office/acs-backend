// POST /api/users accepts any assignment arrays (no scope / role-level check),
// and user responses include emailVerificationToken (only `password` is stripped).
const { run } = require('./_harness');
run('04 POST /api/users cross-org assignments + invitation token leaked by user endpoints', async (ctx, r) => {
  const { User } = ctx.models;
  const t = await ctx.login(ctx.users.churchAdminA1x.email);
  const api = ctx.as(t);

  // (a) church admin of A1x (union A) creates a ready-to-use church admin of B1x (union B)
  const me = await api.get('/api/auth/is-auth');
  const ownRoleId = me.body.data.role.id; // church_admin role id, handed to every church admin
  const pw = 'Attacker!Owns#This2026';
  const create = await api.post('/api/users').send({
    name: 'Planted', email: 'planted@test.invalid', password: pw,
    churchAssignments: [{ church: ctx.orgs.churchB1x._id, role: ownRoleId }],
  });
  r.step('church admin (union A) creates a church_admin for church B1x (union B) with a password they chose',
    `HTTP ${create.status} "${create.body.message}"`, 'HTTP 403', create.status === 201);
  r.step('the create response body contains the invitation token',
    `emailVerificationToken=${String(create.body?.data?.emailVerificationToken).slice(0, 16)}...`,
    'no token in any API response', Boolean(create.body?.data?.emailVerificationToken));

  const signin = await ctx.agent.post('/api/auth/signin').send({ email: 'planted@test.invalid', password: pw });
  const asPlanted = ctx.as(signin.body?.data?.token);
  const list = await asPlanted.get('/api/users');
  r.step('sign in as the planted account and list users of union B',
    `signin HTTP ${signin.status} role=${signin.body?.data?.role?.name}; GET /api/users -> ${(list.body.users || []).map((u) => u.email).join(', ')}`,
    'no access to union B', signin.status === 200 && (list.body.users || []).length > 0);

  // (b) GET /api/users leaks the invitation token of pending users -> set their password, become them
  const pending = await User.create({
    name: 'Pending Peer Admin', email: 'pending-peer@test.invalid', verified: false,
    churchAssignments: [{ church: ctx.orgs.churchA1x._id, role: ctx.roles.church_admin._id }],
    emailVerificationToken: require('crypto').randomBytes(32).toString('hex'),
    emailVerificationExpires: new Date(Date.now() + 72 * 3600e3),
  });
  const viewerT = await ctx.login(ctx.users.confAdminA1.email);
  const mine = await ctx.as(viewerT).get('/api/users?limit=100');
  const row = (mine.body.users || []).find((u) => u.email === pending.email) || {};
  r.step('GET /api/users row for a pending invitee',
    `emailVerificationToken=${String(row.emailVerificationToken).slice(0, 16)}... (matches DB: ${row.emailVerificationToken === pending.emailVerificationToken})`,
    'token never returned', row.emailVerificationToken === pending.emailVerificationToken);

  // (c) upward read: a church admin fetches a pending CONFERENCE admin of their branch and takes the account
  const pendingConf = await User.create({
    name: 'Pending Conf Admin', email: 'pending-conf@test.invalid', verified: false,
    conferenceAssignments: [{ conference: ctx.orgs.confA1._id, role: ctx.roles.conference_admin._id }],
    emailVerificationToken: require('crypto').randomBytes(32).toString('hex'),
    emailVerificationExpires: new Date(Date.now() + 72 * 3600e3),
  });
  const churchT = await ctx.login(ctx.users.churchAdminA1y.email);
  const one = await ctx.as(churchT).get(`/api/users/${pendingConf._id}`);
  r.step('church admin GETs /api/users/<pending conference admin of their own conference> (user id known)',
    `HTTP ${one.status} emailVerificationToken=${String(one.body.emailVerificationToken).slice(0, 16)}...`,
    'HTTP 403 (a church admin has no rights over conference-level users), and never a token',
    one.status === 200 && Boolean(one.body.emailVerificationToken));
  const setPw = await ctx.agent.post('/api/auth/verify-email-and-set-password')
    .send({ token: one.body.emailVerificationToken, password: pw });
  const asConf = await ctx.agent.post('/api/auth/signin').send({ email: pendingConf.email, password: pw });
  r.step('church admin uses the leaked token to set the password and sign in as the conference admin',
    `set-password HTTP ${setPw.status}; signin HTTP ${asConf.status} role=${asConf.body?.data?.role?.name}`,
    'not possible', asConf.status === 200);
});
