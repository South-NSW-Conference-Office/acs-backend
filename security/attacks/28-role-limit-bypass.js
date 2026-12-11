// Role limits (Settings > Role Limits, PUT /api/admin/role-limits) were checked
// by checkRoleQuota, which read the role from body.role / body.roleId only. The
// two routes that give a role carry it elsewhere:
//   POST /api/users            inside conferenceAssignments[] (and the other arrays)
//   POST /api/users/:id/roles  as roleName, with no quota check at all
// So a limit stopped nobody who left out the legacy field. And GET
// /api/quota/status took the organization from ?organizationId= or the
// X-Organization-Id header without checking it was in the caller's branch, so a
// church admin counted another union's admins.
const { run } = require('./_harness');
run('28 role limits are skipped when giving a role, and quota status reads any branch', async (ctx, r) => {
  const { User } = ctx.models;
  const conference = ctx.orgs.confA1._id.toString();
  const roleId = ctx.roles.conference_admin._id.toString();
  const sa = ctx.as(await ctx.login(ctx.users.superAdmin.email));
  const union = ctx.as(await ctx.login(ctx.users.unionAdminA.email));
  // The role-less target was left so by union admin A, so union A may give it a
  // role: each refusal below is about the limit, not the user.
  await ctx.models.User.updateOne({ _id: ctx.users.nobody._id }, { $set: { unassignedBy: ctx.users.unionAdminA._id } });
  const holders = () => User.countDocuments({
    conferenceAssignments: { $elemMatch: { role: ctx.roles.conference_admin._id, conference: ctx.orgs.confA1._id } },
  });

  // --- role limits -------------------------------------------------------------
  // The super admin caps conference_admin at 2 per conference. Conf A1 has 1.
  const cap = await sa.put('/api/admin/role-limits').send({ role: 'conference_admin', maxUsers: 2 });
  const second = await union.post('/api/users').send({
    name: 'Second Conf Admin', email: 'conf-a1-second@test.invalid',
    conferenceAssignments: [{ conference, role: roleId }],
  });
  r.step('control: limit 2, union A admin adds the 2nd conference admin to conf A1',
    `cap HTTP ${cap.status}; add HTTP ${second.status}; holders: ${await holders()} of 2`, 'HTTP 200, 201; 2 of 2',
    cap.status !== 200 || second.status !== 201);

  const viaCreate = await union.post('/api/users').send({
    name: 'Over Limit One', email: 'over-1@test.invalid',
    conferenceAssignments: [{ conference, role: roleId }],
  });
  r.step('union A admin: POST /api/users with conferenceAssignments:[{conf A1, conference_admin}]',
    `HTTP ${viaCreate.status} "${viaCreate.body.message}"; holders in conf A1: ${await holders()} (limit 2)`,
    'HTTP 403 "Role quota exceeded"', viaCreate.status === 201);

  const viaPanel = await union.post('/api/users').send({
    name: 'Over Limit Panel', email: 'over-panel@test.invalid',
    conferenceAssignments: [{ conference, role: roleId }],
    role: 'conference_admin', entityId: conference, entityType: 'conference',
  });
  r.step('union A admin: the same, with the legacy fields the admin panel also sends',
    `HTTP ${viaPanel.status} "${viaPanel.body.message}"`, 'HTTP 403 "Role quota exceeded"', viaPanel.status === 201);

  const viaRoles = await union.post(`/api/users/${ctx.users.nobody._id}/roles`).send({ entityId: conference, roleName: 'conference_admin' });
  r.step('union A admin: POST /api/users/<user>/roles {conf A1, conference_admin}',
    `HTTP ${viaRoles.status} "${viaRoles.body.message}"; holders in conf A1: ${await holders()} (limit 2)`,
    'HTTP 403 "Role quota exceeded"', viaRoles.status === 200);

  const elsewhere = await union.post(`/api/users/${ctx.users.nobody._id}/roles`).send({ entityId: ctx.orgs.confA2._id.toString(), roleName: 'conference_admin' });
  r.step('control: the same grant in conf A2, which has room', `HTTP ${elsewhere.status}`, 'HTTP 200', elsewhere.status !== 200);

  // --- quota status --------------------------------------------------------------
  for (let i = 0; i < 3; i++) {
    await User.create({ name: `B1x admin ${i}`, email: `b1x-admin-${i}@test.invalid`, password: ctx.PASSWORD, verified: true,
      churchAssignments: [{ church: ctx.orgs.churchB1x._id, role: ctx.roles.church_admin._id }] });
  }
  const a1x = ctx.as(await ctx.login(ctx.users.churchAdminA1x.email));
  const pick = (res) => (res.body.data?.quotaStatuses || []).filter((s) => s.role.name === 'church_admin')
    .map((s) => `${s.role.name}=${s.quota.current}/${s.quota.max}`).join(', ');

  const own = await a1x.get(`/api/quota/status?organizationId=${ctx.orgs.churchA1x._id}`);
  r.step('control: church admin A1x reads the quota status of their own church', `HTTP ${own.status} ${pick(own)}`,
    'HTTP 200 church_admin=1/500', own.status !== 200 || !/church_admin=1\/500/.test(pick(own)));

  const q = await a1x.get(`/api/quota/status?organizationId=${ctx.orgs.churchB1x._id}`);
  r.step('church admin A1x: GET /api/quota/status?organizationId=<church B1x>',
    `HTTP ${q.status} ${pick(q)}`, 'HTTP 403 (another union\'s church)', q.status === 200);

  const h = await a1x.get('/api/quota/status').set('X-Organization-Id', String(ctx.orgs.churchB1x._id));
  r.step('church admin A1x: GET /api/quota/status with header X-Organization-Id: <church B1x>',
    `HTTP ${h.status} ${pick(h)}`, 'HTTP 403, or the header ignored', h.status === 200 && /church_admin=4/.test(pick(h)));
});
