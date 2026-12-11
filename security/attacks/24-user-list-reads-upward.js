// GET /api/users listed anyone with a church role or team membership inside the
// caller's churches, whatever else they held. GET /api/users/:id asks
// canActOnUser(read), which refuses an upward read ("never upward"); the list did
// not, so a church admin read a super admin's and another union's admin's
// account and roles through the list.
const { run } = require('./_harness');

run('24 a church admin lists users above them through GET /api/users', async (ctx, r) => {
  const { User } = ctx.models;
  const { orgs, roles } = ctx;

  // A union admin of union B who also volunteers in team A1x.
  const unionBAdmin = await User.create({
    name: 'Union B Admin, volunteer in A1x', email: 'ub-admin@test.invalid', password: ctx.PASSWORD, verified: true,
    unionAssignments: [{ union: orgs.unionB._id, role: roles.union_admin._id }],
    teamAssignments: [{ teamId: orgs.teamA1x._id, role: 'member', status: 'active' }],
  });
  // A super admin (flag) who is also a church viewer at A1x.
  const superInChurch = await User.create({
    name: 'Second Super', email: 'super2@test.invalid', password: ctx.PASSWORD, verified: true, isSuperAdmin: true,
    churchAssignments: [{ church: orgs.churchA1x._id, role: roles.church_viewer._id }],
  });
  // The conference admin above A1x, who is also a church viewer at A1x.
  const confAbove = await User.create({
    name: 'Conf A1 admin, viewer at A1x', email: 'conf-above@test.invalid', password: ctx.PASSWORD, verified: true,
    conferenceAssignments: [{ conference: orgs.confA1._id, role: roles.conference_admin._id }],
    churchAssignments: [{ church: orgs.churchA1x._id, role: roles.church_viewer._id }],
  });

  const api = ctx.as(await ctx.login(ctx.users.churchAdminA1x.email));
  const list = await api.get('/api/users?limit=100');
  const emails = (list.body.users || []).map((u) => u.email);

  for (const target of [unionBAdmin, superInChurch, confAbove]) {
    const one = await api.get(`/api/users/${target._id}`);
    const listed = emails.includes(target.email);
    r.step(`church admin A1x reads ${target.email}`,
      `GET /api/users/:id -> HTTP ${one.status}; GET /api/users lists them: ${listed}`,
      'the list agrees with GET /api/users/:id: not listed (HTTP 403 by id)',
      one.status === 403 && listed);
  }

  const own = ['viewer-a1x@test.invalid', 'member-a1x@test.invalid', 'leader-a1x@test.invalid'];
  r.step('control: church admin A1x lists the people of their church',
    `HTTP ${list.status} total=${list.body.pagination?.total} ${JSON.stringify(emails.filter((e) => own.includes(e)))}`,
    `HTTP 200 with ${own.join(', ')}`, list.status !== 200 || !own.every((e) => emails.includes(e)));

  const union = ctx.as(await ctx.login(ctx.users.unionAdminA.email));
  const unionList = (await union.get('/api/users?limit=100')).body.users || [];
  const byId = await union.get(`/api/users/${ctx.users.confAdminA1._id}`);
  r.step('control: union A admin lists the conference admin they can open',
    `GET /api/users/:id -> HTTP ${byId.status}; listed: ${unionList.some((u) => u.email === ctx.users.confAdminA1.email)}`,
    'HTTP 200 and listed', byId.status !== 200 || !unionList.some((u) => u.email === ctx.users.confAdminA1.email));
});
