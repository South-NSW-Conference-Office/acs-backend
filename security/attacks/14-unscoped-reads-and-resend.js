// Routes whose scope check silently does nothing.
const { run } = require('./_harness');
run('14 signed-in users with no rights read other organisations; resend-verification is unscoped', async (ctx, r) => {
  const { User, Team } = ctx.models;
  await User.updateOne({ _id: ctx.users.churchAdminB1x._id }, { $push: { teamAssignments: { teamId: ctx.orgs.teamB1x._id, role: 'leader', status: 'active' } } });
  await Team.updateOne({ _id: ctx.orgs.teamB1x._id }, { leaderId: ctx.users.churchAdminB1x._id });

  const nobody = ctx.as(await ctx.login(ctx.users.nobody.email)); // account with no role or team anywhere
  const who = await nobody.get('/api/auth/is-auth-hierarchical');
  r.info(`caller "nobody": role=${JSON.stringify(who.body.data.role)} permissions=${JSON.stringify(who.body.data.permissions)} level=${who.body.data.hierarchyLevel}`);

  const teams = await nobody.get(`/api/teams/church/${ctx.orgs.churchB1x._id}`);
  r.step('no-role user: GET /api/teams/church/<church B1x>  (authorizeHierarchical looks for :id, route uses :churchId)',
    `HTTP ${teams.status} ${JSON.stringify((teams.body.data || []).map((t) => ({ team: t.name, leader: t.leaderId?.email })))}`,
    'HTTP 403', teams.status === 200);

  const svc = await nobody.get(`/api/services/church/${ctx.orgs.churchB1x._id}?includeArchived=true`);
  r.step('no-role user: GET /api/services/church/<church B1x>?includeArchived=true', `HTTP ${svc.status}`, 'HTTP 403', svc.status === 200);

  const confs = await nobody.get('/api/conferences?includeInactive=true');
  r.step('no-role user: GET /api/conferences?includeInactive=true',
    `HTTP ${confs.status} -> ${(confs.body.data || []).map((c) => c.name).join(' | ')}`, 'HTTP 403 or empty list', confs.status === 200 && (confs.body.data || []).length > 0);

  const churches = await nobody.get('/api/churches?includeInactive=true&limit=100');
  r.step('no-role user: GET /api/churches?includeInactive=true',
    `HTTP ${churches.status} -> ${(churches.body.data || []).length} churches`, 'HTTP 403 or empty list', churches.status === 200 && (churches.body.data || []).length > 0);

  // resend-verification: authorize('users.update') and nothing else
  const pending = await User.create({
    name: 'Pending in union B', email: 'pending-b@test.invalid', verified: false,
    churchAssignments: [{ church: ctx.orgs.churchB1x._id, role: ctx.roles.church_admin._id }],
    emailVerificationToken: 'original-invitation-token', emailVerificationExpires: new Date(Date.now() + 72 * 3600e3),
  });
  const churchA = ctx.as(await ctx.login(ctx.users.churchAdminA1x.email));
  const before = ctx.sent.length;
  const resend = await churchA.post('/api/auth/resend-verification').send({ userId: pending._id.toString() });
  const after = await User.findById(pending._id);
  r.step('church admin (union A) POSTs /api/auth/resend-verification for a pending user of union B',
    `HTTP ${resend.status} "${resend.body.message}"; invitation token replaced: ${after.emailVerificationToken !== 'original-invitation-token'}; mails handed to stub: ${ctx.sent.length - before}`,
    'HTTP 403; token untouched', resend.status === 200);
});
