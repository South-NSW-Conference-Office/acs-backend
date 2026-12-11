// /api/admin/events read GET /:id with no scope check, let ?serviceId= replace the
// church filter instead of narrowing it, and allowed writes when the service's
// church matched the church of ANY team assignment on the caller: pending or
// inactive, plain member or not, whichever team owned the service. Meanwhile a
// church's own admin, who sits in no team, was refused. An event belongs to a
// service, so canManageService (middleware/serviceAuth.js) decides, as it does for
// volunteer opportunities.
const { run } = require('./_harness');
run('29 admin events: scoped by the service\'s team, for reads and writes', async (ctx, r) => {
  const { User, Team } = ctx.models;
  const { orgs: o, users: u } = ctx;
  const Service = require('../../models/Service');
  const ServiceType = require('../../models/ServiceType');
  const ServiceEvent = require('../../models/ServiceEvent');
  await ServiceType.create({ name: 'Food', value: 'food_pantry', createdBy: u.superAdmin._id });

  const service = (name, teamId) =>
    new Service({ name, teamId, type: 'food_pantry', status: 'active', createdBy: u.superAdmin._id }).save();
  const teamB1x2 = await new Team({ name: 'Team B1x second', churchId: o.churchB1x._id, createdBy: u.superAdmin._id }).save();
  const teamA1x2 = await new Team({ name: 'Team A1x second', churchId: o.churchA1x._id, createdBy: u.superAdmin._id }).save();
  const svcB = await service('B1x Pantry', o.teamB1x._id);
  const svcB2 = await service('B1x Other Team Service', teamB1x2._id);
  const svcA = await service('A1x Pantry', o.teamA1x._id);
  const svcA2 = await service('A1x Soup Kitchen', teamA1x2._id);

  const when = { start: '2027-01-10T09:00:00.000Z', end: '2027-01-10T11:00:00.000Z' };
  const body = (svc, name) => ({ name, serviceId: String(svc._id), ...when });
  const seed = (svc, name) =>
    new ServiceEvent({ service: svc._id, name, ...when, createdBy: u.churchAdminB1x._id, updatedBy: u.churchAdminB1x._id }).save();
  const evB = await seed(svcB, 'B1x private planning night');
  const evB2 = await seed(svcB2, 'B1x other team event');
  const evA2 = await seed(svcA2, 'Soup night');
  const names = (res) => JSON.stringify(Array.isArray(res.body) ? res.body.map((e) => e.name) : res.body);
  const stored = async (id) => (await ServiceEvent.findById(id))?.name ?? '(deleted)';

  // --- reads outside the caller's branch ---
  const a1x = ctx.as(await ctx.login(u.churchAdminA1x.email));
  const one = await a1x.get(`/api/admin/events/${evB._id}`);
  r.step('church admin A1x: GET /api/admin/events/<event of church B1x, other union>',
    `HTTP ${one.status} name="${one.body.name ?? ''}"`, 'HTTP 403 (or 404)', one.status === 200);

  await User.updateOne({ _id: u.churchAdminA1y._id },
    { $push: { teamAssignments: { teamId: o.teamA1y._id, role: 'member', status: 'active' } } });
  const a1y = ctx.as(await ctx.login(u.churchAdminA1y.email));
  const narrowed = await a1y.get(`/api/admin/events?serviceId=${svcB._id}`);
  r.step('church admin A1y (also in a team of their own church): GET /api/admin/events?serviceId=<service of church B1x>',
    `HTTP ${narrowed.status} -> ${names(narrowed)}`, 'HTTP 200 with []', narrowed.status !== 200 || narrowed.body.length > 0);

  // --- writes through a pending team invitation in another union ---
  await User.updateOne({ _id: u.churchAdminA1x._id },
    { $push: { teamAssignments: { teamId: o.teamB1x._id, role: 'member', status: 'pending' } } });
  const a1xPending = ctx.as(await ctx.login(u.churchAdminA1x.email));
  const put = await a1xPending.put(`/api/admin/events/${evB._id}`).send(body(svcB, 'DEFACED'));
  r.step('church admin A1x with a PENDING member invite to team B1x: PUT /api/admin/events/<event of team B1x>',
    `HTTP ${put.status}; stored name="${await stored(evB._id)}"`, 'HTTP 403; event unchanged', put.status !== 403);
  const del = await a1xPending.delete(`/api/admin/events/${evB2._id}`);
  r.step('same caller: DELETE /api/admin/events/<event of another team of church B1x>',
    `HTTP ${del.status}; stored name="${await stored(evB2._id)}"`, 'HTTP 403; event kept', del.status !== 403);
  const planted = await a1xPending.post('/api/admin/events').send(body(svcB2, 'Planted event'));
  r.step('same caller: POST /api/admin/events for a service of Team B1x second',
    `HTTP ${planted.status}`, 'HTTP 403', planted.status !== 403);

  // The real invite flow: team A1x's leader invites church admin B1x as a plain member.
  const leader = ctx.as(await ctx.login(u.teamLeaderA1x.email));
  const invite = await leader.post('/api/assignments/invite-to-team')
    .send({ teamId: String(o.teamA1x._id), email: u.churchAdminB1x.email, role: 'member' });
  r.info(`setup: team A1x leader invites church admin B1x as a member -> HTTP ${invite.status}`);
  const b1x = ctx.as(await ctx.login(u.churchAdminB1x.email));
  const b1xCreate = await b1x.post('/api/admin/events').send(body(svcA, 'Planted by church B1x admin'));
  r.step('church B1x admin (pending invitee of team A1x): POST /api/admin/events on a service of team A1x',
    `HTTP ${b1xCreate.status}`, 'HTTP 403: a pending grant counts for nothing', b1xCreate.status !== 403);
  const b1xRename = await b1x.put(`/api/admin/events/${evA2._id}`).send(body(svcA2, 'Renamed by church B1x admin'));
  r.step('same caller: PUT /api/admin/events/<event of another team of church A1x>',
    `HTTP ${b1xRename.status}; stored name="${await stored(evA2._id)}"`, 'HTTP 403', b1xRename.status !== 403);

  // --- a plain active member manages nothing ---
  const member = ctx.as(await ctx.login(u.teamMemberA1x.email));
  const memberCreate = await member.post('/api/admin/events').send(body(svcA, 'By a plain member'));
  r.step('plain active member of team A1x: POST /api/admin/events on their team\'s service',
    `HTTP ${memberCreate.status}`, 'HTTP 403', memberCreate.status === 201);

  // --- controls: a church's own admin, in no team, runs its events ---
  const noTeamAdmin = await User.create({
    name: 'Church Admin A1y (no team)', email: 'church-a1y-no-team@test.invalid', password: ctx.PASSWORD, verified: true,
    churchAssignments: [{ church: o.churchA1y._id, role: ctx.roles.church_admin._id }],
  });
  const own = ctx.as(await ctx.login(noTeamAdmin.email));
  const svcA1y = await service('A1y Clothing', o.teamA1y._id);
  const created = await own.post('/api/admin/events').send(body(svcA1y, 'Clothing drive'));
  r.step('control: a church admin A1y in no team creates an event on a service of their church',
    `HTTP ${created.status} ${JSON.stringify(created.body.error ?? '')}`, 'HTTP 201', created.status !== 201);
  const id = created.body._id;
  const read = await own.get(`/api/admin/events/${id}`);
  const edit = await own.put(`/api/admin/events/${id}`).send(body(svcA1y, 'Winter clothing drive'));
  const listed = await own.get('/api/admin/events');
  r.step('control: the same admin reads, renames and lists it',
    `GET HTTP ${read.status}; PUT HTTP ${edit.status}; list -> ${names(listed)}`,
    'HTTP 200, 200, and the list holds only their church\'s event',
    read.status !== 200 || edit.status !== 200 || names(listed) !== '["Winter clothing drive"]');
  const ownDelete = await own.delete(`/api/admin/events/${id}`);
  r.step('control: the same admin deletes it', `HTTP ${ownDelete.status}`, 'HTTP 200', ownDelete.status !== 200);

  const sa = ctx.as(await ctx.login(u.superAdmin.email));
  const saList = await sa.get(`/api/admin/events?serviceId=${svcB._id}`);
  r.step('control: super admin narrows the list to one service', `HTTP ${saList.status} -> ${names(saList)}`,
    'HTTP 200 with that service\'s event', names(saList) !== '["B1x private planning night"]');
});
