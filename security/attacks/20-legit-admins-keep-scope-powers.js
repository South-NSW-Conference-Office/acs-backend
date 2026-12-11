// Controls for the scope fixes (05, 06, 07, 08, 09, 14, 16c): each admin level
// still does its everyday work inside its own branch, the way the admin panel
// calls the API. Every line here should read [ok]; a [VULNERABLE] line means a
// legitimate admin was locked out.
const { run } = require('./_harness');

run('19 legitimate admins keep their powers inside their own branch', async (ctx, r) => {
  const o = ctx.orgs;
  const u = ctx.users;
  const Service = require('../../models/Service');
  const ServiceType = require('../../models/ServiceType');
  await ServiceType.create({ name: 'Food', value: 'food_pantry', createdBy: u.superAdmin._id });
  const serviceA1x = await new Service({ name: 'A1x Pantry', teamId: o.teamA1x._id, type: 'food_pantry', status: 'active', createdBy: u.superAdmin._id }).save();

  const status = (expected) => (res) => ({ ok: res.status === expected, text: `HTTP ${res.status}` });
  const names = (res) => (res.body.data || res.body.teams || []).map((row) => row.name).sort();
  const check = async (label, call, expected, verdict = status(expected)) => {
    const res = await call;
    const v = verdict(res);
    const body = res.body?.message || res.body?.error || '';
    r.step(label, `${v.text}${body && !v.ok ? ` "${body}"` : ''}`, typeof expected === 'number' ? `HTTP ${expected}` : expected, !v.ok);
  };
  const lists = (expected) => (res) => {
    const got = names(res);
    return { ok: res.status === 200 && JSON.stringify(got) === JSON.stringify(expected), text: `HTTP ${res.status} ${JSON.stringify(got)}` };
  };
  const includes = (name) => (res) => {
    const got = names(res);
    return { ok: res.status === 200 && got.includes(name), text: `HTTP ${res.status} ${JSON.stringify(got)}` };
  };

  // Super admin: everything, everywhere.
  const sa = ctx.as(await ctx.login(u.superAdmin.email));
  await check('super admin: GET /api/unions lists every union', sa.get('/api/unions'), '200, both unions', lists(['Union A', 'Union B']));
  await check('super admin: PUT /api/unions/<union B>', sa.put(`/api/unions/${o.unionB._id}`).send({ name: 'Union B' }), 200);
  await check('super admin: POST /api/conferences under union B', sa.post('/api/conferences').send({ name: 'SA conference', unionId: o.unionB._id.toString() }), 201);
  await check('super admin: POST /api/team-types', sa.post('/api/team-types').send({ name: 'Super type', description: 'x' }), 201);
  await check('super admin: GET /api/roles', sa.get('/api/roles'), 200);

  // Union A admin: its union and everything below it.
  const ua = ctx.as(await ctx.login(u.unionAdminA.email));
  await check('union A admin: GET /api/unions shows its own union', ua.get('/api/unions'), '200, Union A only', lists(['Union A']));
  await check('union A admin: GET /api/conferences shows its conferences', ua.get('/api/conferences'), '200, A1 and A2', lists(['Conf A1', 'Conf A2']));
  await check('union A admin: GET /api/churches shows its churches', ua.get('/api/churches'), '200, A1x A1y A2x', lists(['Church A1x', 'Church A1y', 'Church A2x']));
  await check('union A admin: GET /api/roles?isSystemRole=true (user form)', ua.get('/api/roles?isSystemRole=true'), 200);
  await check('union A admin: PUT /api/unions/<union A>', ua.put(`/api/unions/${o.unionA._id}`).send({ name: 'Union A' }), 200);
  await check('union A admin: PUT /api/conferences/<conf A1>', ua.put(`/api/conferences/${o.confA1._id}`).send({ name: 'Conf A1' }), 200);
  await check('union A admin: PUT /api/churches/<church A2x>', ua.put(`/api/churches/${o.churchA2x._id}`).send({ name: 'Church A2x' }), 200);
  await check('union A admin: POST /api/conferences in union A', ua.post('/api/conferences').send({ name: 'Union A new conference', unionId: o.unionA._id.toString() }), 201);
  await check('union A admin: POST /api/churches in conf A2', ua.post('/api/churches').send({ name: 'Union A new church', conferenceId: o.confA2._id.toString() }), 201);
  // Union admins lost the '*' that level 0 used to hand out; their user work runs on their role's users.* permissions.
  await check('union A admin: GET /api/users', ua.get('/api/users'), 200);
  await check('union A admin: GET /api/users/<conf A1 admin>', ua.get(`/api/users/${u.confAdminA1._id}`), 200);
  await check('union A admin: PUT /api/users/<church A1y admin> (rename)', ua.put(`/api/users/${u.churchAdminA1y._id}`).send({ name: 'Church Admin A1y' }), 200);
  await check('union A admin: GET /api/users/<conf B1 admin> (other union) is refused', ua.get(`/api/users/${u.confAdminB1._id}`), 403);

  // Conference A1 admin: its conference and its churches.
  const ca = ctx.as(await ctx.login(u.confAdminA1.email));
  await check('conf A1 admin: GET /api/unions shows its union', ca.get('/api/unions'), '200, Union A only', lists(['Union A']));
  await check('conf A1 admin: GET /api/conferences shows its conference', ca.get('/api/conferences'), '200, Conf A1 only', lists(['Conf A1']));
  await check('conf A1 admin: GET /api/churches?limit=1000 shows its churches', ca.get('/api/churches?limit=1000'), '200, A1x and A1y', lists(['Church A1x', 'Church A1y']));
  await check('conf A1 admin: PUT /api/conferences/<conf A1>', ca.put(`/api/conferences/${o.confA1._id}`).send({ name: 'Conf A1' }), 200);
  await check('conf A1 admin: PUT /api/churches/<church A1y>', ca.put(`/api/churches/${o.churchA1y._id}`).send({ name: 'Church A1y' }), 200);
  await check('conf A1 admin: GET /api/teams/church/<church A1x>', ca.get(`/api/teams/church/${o.churchA1x._id}`), 200);
  await check('conf A1 admin: POST /api/teams in church A1y', ca.post('/api/teams').send({ name: 'Conf-made team', churchId: o.churchA1y._id.toString() }), 201);

  // Church A1x admin: its church and its teams.
  const cha = ctx.as(await ctx.login(u.churchAdminA1x.email));
  await check('church A1x admin: GET /api/churches shows its church', cha.get('/api/churches'), '200, Church A1x only', lists(['Church A1x']));
  await check('church A1x admin: PUT /api/churches/<church A1x>', cha.put(`/api/churches/${o.churchA1x._id}`).send({ name: 'Church A1x' }), 200);
  await check('church A1x admin: POST /api/teams in its church', cha.post('/api/teams').send({ name: 'Church-made team', churchId: o.churchA1x._id.toString() }), 201);
  await check('church A1x admin: PUT /api/teams/<team A1x> (panel sends X-Team-Id)', cha.put(`/api/teams/${o.teamA1x._id}`).set('X-Team-Id', o.teamA1x._id.toString()).send({ description: 'by church admin' }), 200);
  await check('church A1x admin: GET /api/teams/<team A1x>/members', cha.get(`/api/teams/${o.teamA1x._id}/members`), 200);
  await check('church A1x admin: GET /api/services/church/<church A1x>', cha.get(`/api/services/church/${o.churchA1x._id}`), 200);
  // A member of their church. Not "nobody": a role-less account from nowhere is
  // the stranger 9D/22 show must not be adopted.
  const churchMember = await ctx.models.User.create({ name: 'Viewer Two A1x', email: 'viewer2-a1x@test.invalid', password: ctx.PASSWORD, verified: true,
    churchAssignments: [{ church: o.churchA1x._id, role: ctx.roles.church_viewer._id }] });
  await check('church A1x admin: assigns a user of its church to team A1x', cha.post('/api/assignments/assign').send({ userId: churchMember._id.toString(), teamId: o.teamA1x._id.toString(), role: 'member' }), 200);
  await check('church A1x admin: PUT /api/admin/services/<A1x service>', cha.put(`/api/admin/services/${serviceA1x._id}`).send({ descriptionShort: 'by church admin' }), 200);

  // Team A1x leader: its team, its members and its services.
  const tl = ctx.as(await ctx.login(u.teamLeaderA1x.email));
  const own = o.teamA1x._id.toString();
  await check('team A1x leader: GET /api/teams/<own team> (with X-Team-Id)', tl.get(`/api/teams/${own}`).set('X-Team-Id', own), 200);
  await check('team A1x leader: PUT /api/teams/<own team> (with X-Team-Id)', tl.put(`/api/teams/${own}`).set('X-Team-Id', own).send({ description: 'by leader' }), 200);
  await check('team A1x leader: GET /api/teams/<own team>/members', tl.get(`/api/teams/${own}/members`).set('X-Team-Id', own), 200);
  await check('team A1x leader: POST /api/admin/services for own team', tl.post('/api/admin/services').send({ name: 'Leader pantry', teamId: own, type: 'food_pantry', status: 'active', createdBy: u.teamLeaderA1x._id.toString() }), 201);
  await check('team A1x leader: PUT /api/admin/services/<own service> with body teamId', tl.put(`/api/admin/services/${serviceA1x._id}`).send({ teamId: own, descriptionShort: 'by leader' }), 200);
  await check('team A1x leader: GET /api/churches?limit=100 (team form) shows its church', tl.get('/api/churches?limit=100'), '200, Church A1x', lists(['Church A1x']));
  await check('team A1x leader: GET /api/team-types/user/<self>', tl.get(`/api/team-types/user/${u.teamLeaderA1x._id}`), 200);
  await check('team A1x leader: GET /api/teams/search finds its team', tl.get('/api/teams/search?q=A1x'), '200, includes Team A1x', includes('Team A1x'));
  await check('team A1x leader: assigns a user to own team as member', tl.post('/api/assignments/assign').send({ userId: u.churchViewerA1x._id.toString(), teamId: own, role: 'member' }), 200);

  // Team A1x member: reads its own team.
  const tm = ctx.as(await ctx.login(u.teamMemberA1x.email));
  await check('team A1x member: GET /api/teams/<own team>/members', tm.get(`/api/teams/${own}/members`).set('X-Team-Id', own), 200);
  await check('team A1x member: GET /api/assignments/team/<own team>/members', tm.get(`/api/assignments/team/${own}/members`), 200);
});
