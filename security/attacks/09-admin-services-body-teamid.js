// requireServicePermission checks req.body.teamId when present, not the team that
// owns the service in the URL. Name your own team in the body, hit anyone's service.
const { run } = require('./_harness');
run('09 /api/admin/services/:id - permission checked against body.teamId, not the service', async (ctx, r) => {
  const Service = require('../../models/Service');
  const ServiceType = require('../../models/ServiceType');
  await ServiceType.create({ name: 'Food', value: 'food_pantry', createdBy: ctx.users.superAdmin._id });
  const victim = await new Service({ name: 'B1x Food Pantry', teamId: ctx.orgs.teamB1x._id, type: 'food_pantry', status: 'active', createdBy: ctx.users.superAdmin._id }).save();
  const victim2 = await new Service({ name: 'B1x Second Service', teamId: ctx.orgs.teamB1x._id, type: 'food_pantry', status: 'active', createdBy: ctx.users.superAdmin._id }).save();

  const t = await ctx.login(ctx.users.teamLeaderA1x.email); // leader of ONE team in union A
  const api = ctx.as(t);
  const mine = ctx.orgs.teamA1x._id.toString();

  const plain = await api.put(`/api/admin/services/${victim._id}`).send({ name: 'defaced' });
  r.step('control: team A1x leader PUTs a service of team B1x (other union)', `HTTP ${plain.status}`, 'HTTP 403', plain.status !== 403);

  const edit = await api.put(`/api/admin/services/${victim._id}`).send({ teamId: mine, name: 'DEFACED by A1x leader', descriptionShort: 'defaced' });
  const s = await Service.findById(victim._id);
  r.step('same PUT with "teamId": <own team> added to the body',
    `HTTP ${edit.status}; stored name="${s.name}" status=${s.status} teamId still B1x=${String(s.teamId) === String(ctx.orgs.teamB1x._id)}`,
    'HTTP 403; service unchanged', edit.status === 200);

  const del = await ctx.agent.delete(`/api/admin/services/${victim2._id}`).set('Authorization', `Bearer ${t}`).send({ teamId: mine });
  r.step('DELETE /api/admin/services/<service of team B1x> with body {"teamId": <own team>}',
    `HTTP ${del.status} ${JSON.stringify(del.body)}; still in DB: ${Boolean(await Service.findById(victim2._id))}`,
    'HTTP 403; service kept', del.status === 200);
});
