// Moving a team to another church (PUT /api/teams/:teamId {churchId}) rewrote the
// team's hierarchyPath but not the churchId and hierarchyPath each of its services
// copies from it. The service routes authorize on the copy and the church lists
// filter on it, so the OLD church admin kept editing and archiving the moved
// team's services and the new church admin was refused.
const { run } = require('./_harness');
run('31 team moved to another church: its services move with it', async (ctx, r) => {
  const { users: u, orgs: o } = ctx;
  const Service = require('../../models/Service');
  const ServiceType = require('../../models/ServiceType');
  await ServiceType.create({ name: 'Food', value: 'food_pantry', createdBy: u.superAdmin._id });
  const svc = await new Service({ name: 'Team A1x Pantry', teamId: o.teamA1x._id, type: 'food_pantry', status: 'active', createdBy: u.superAdmin._id }).save();
  const show = async () => {
    const s = await Service.findById(svc._id);
    return `name="${s.name}" status=${s.status}`;
  };

  // A legitimate move by the conference admin who governs both churches.
  const conf = ctx.as(await ctx.login(u.confAdminA1.email));
  const move = await conf.put(`/api/teams/${o.teamA1x._id}`).send({ churchId: String(o.churchA1y._id) });
  r.info(`conference admin A1 moves Team A1x from Church A1x to Church A1y: HTTP ${move.status}`);
  const moved = await Service.findById(svc._id);
  r.step('the moved team\'s service names the new church',
    `service.churchId is A1y: ${String(moved.churchId) === String(o.churchA1y._id)}; hierarchyPath under church A1y: ${moved.hierarchyPath.includes(String(o.churchA1y._id))}`,
    'both true', String(moved.churchId) !== String(o.churchA1y._id) || !moved.hierarchyPath.includes(String(o.churchA1y._id)));

  const oldAdmin = ctx.as(await ctx.login(u.churchAdminA1x.email));
  const put = await oldAdmin.put(`/api/services/${svc._id}`).send({ name: 'Renamed by the OLD church admin' });
  r.step('church admin A1x (old church): PUT /api/services/<service of the moved team>',
    `HTTP ${put.status}; ${await show()}`, 'HTTP 403; service unchanged', put.status !== 403);

  const oldList = await oldAdmin.get(`/api/services/church/${o.churchA1x._id}`);
  r.step('church admin A1x: GET /api/services/church/<A1x>',
    `HTTP ${oldList.status} -> ${JSON.stringify((oldList.body.data || []).map((x) => x.name))}`, 'the moved service is not listed',
    (oldList.body.data || []).some((x) => String(x._id) === String(svc._id)));

  const del = await oldAdmin.delete(`/api/services/${svc._id}`);
  r.step('church admin A1x (old church): DELETE /api/services/<that service>',
    `HTTP ${del.status}; ${await show()}`, 'HTTP 403; service still active', del.status !== 403);

  // The new church admin governs the team now, and its services with it.
  const newAdmin = ctx.as(await ctx.login(u.churchAdminA1y.email));
  const edit = await newAdmin.put(`/api/services/${svc._id}`).send({ name: 'Renamed by the NEW church admin' });
  r.step('control: church admin A1y (new church) edits the moved service',
    `HTTP ${edit.status}; ${await show()}`, 'HTTP 200', edit.status !== 200);
  const newList = await newAdmin.get(`/api/services/church/${o.churchA1y._id}`);
  r.step('control: church admin A1y finds it under church A1y',
    `HTTP ${newList.status} -> ${JSON.stringify((newList.body.data || []).map((x) => x.name))}`, 'listed',
    !(newList.body.data || []).some((x) => String(x._id) === String(svc._id)));
  const archive = await newAdmin.delete(`/api/services/${svc._id}`);
  const restore = await newAdmin.post(`/api/services/${svc._id}/restore`);
  r.step('control: church admin A1y archives and restores it',
    `DELETE HTTP ${archive.status}; restore HTTP ${restore.status}; ${await show()}`, 'HTTP 200, 200, active',
    archive.status !== 200 || restore.status !== 200);
});
