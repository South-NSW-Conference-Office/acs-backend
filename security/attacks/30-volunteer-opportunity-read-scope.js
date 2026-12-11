// GET /api/admin/volunteer-opportunities/:id checked only authorize('services.manage'),
// never that the opportunity's service is in the caller's branch, so a church admin
// read another union's private drafts by id. The list and every write on the same
// router already asked canManageService.
const { run } = require('./_harness');
run('30 admin volunteer opportunity: read one only inside the caller\'s branch', async (ctx, r) => {
  const { users: u, orgs: o } = ctx;
  const Service = require('../../models/Service');
  const VolunteerRole = require('../../models/VolunteerRole');
  const ServiceType = require('../../models/ServiceType');
  await ServiceType.create({ name: 'Food', value: 'food_pantry', createdBy: u.superAdmin._id });
  const svcB = await new Service({ name: 'B1x Pantry', teamId: o.teamB1x._id, type: 'food_pantry', status: 'active', createdBy: u.superAdmin._id }).save();
  const opp = await new VolunteerRole({
    service: svcB._id, title: 'B1x private driver roster', description: 'internal only',
    visibility: 'private', status: 'draft', createdBy: u.churchAdminB1x._id, updatedBy: u.churchAdminB1x._id,
  }).save();

  const a1x = ctx.as(await ctx.login(u.churchAdminA1x.email));
  const one = await a1x.get(`/api/admin/volunteer-opportunities/${opp._id}`);
  r.step('church admin A1x: GET /api/admin/volunteer-opportunities/<private draft of church B1x, other union>',
    `HTTP ${one.status} title="${one.body.title ?? ''}"`, 'HTTP 403 (or 404)', one.status === 200);

  const b1x = ctx.as(await ctx.login(u.churchAdminB1x.email));
  const own = await b1x.get(`/api/admin/volunteer-opportunities/${opp._id}`);
  r.step('control: church admin B1x opens their own church\'s opportunity',
    `HTTP ${own.status} title="${own.body.title ?? ''}"`, 'HTTP 200', own.status !== 200);
});
