// Team types are one catalogue for every union, so adding one is super admin
// only. Editing and deleting asked authorize('teams.manage'), and authorize()
// drops the scope suffix: a union or conference admin's
// 'teams.manage:subordinate' ("the teams below me") passed as plain
// 'teams.manage'. A conference admin of one union renamed, switched off and
// deleted the types every other union uses. Each line reads [ok] once only a
// super admin changes the catalogue.
const { run } = require('./_harness');

run('34 union and conference admins change the system-wide team-type catalogue', async (ctx, r) => {
  const TeamType = require('../../models/TeamType');
  const u = ctx.users;
  await TeamType.createDefaultTypes(u.superAdmin._id);
  const acs = await TeamType.findOne({ name: 'ACS Service' });

  const sa = ctx.as(await ctx.login(u.superAdmin.email));
  const made = await sa.post('/api/team-types').send({ name: 'Disaster Response', description: 'every union uses this' });
  const id = made.body?.data?._id;
  r.info(`setup: super admin creates "Disaster Response" -> HTTP ${made.status}`);

  const attackers = [
    ['conference admin B1', u.confAdminB1],
    ['union admin A', u.unionAdminA],
    ['church admin A1x', u.churchAdminA1x],
  ];
  for (const [who, user] of attackers) {
    const api = ctx.as(await ctx.login(user.email));
    const off = await api.put(`/api/team-types/${acs._id}`).send({ name: acs.name, isActive: false, description: `switched off by ${who}` });
    const stored = await TeamType.findById(acs._id);
    r.step(`${who}: PUT /api/team-types/<default "ACS Service"> {isActive:false}`,
      `HTTP ${off.status}; stored isActive=${stored.isActive}`, 'HTTP 403, type unchanged', off.status !== 403 || stored.isActive !== true);

    const renamed = await api.put(`/api/team-types/${id}`).send({ name: `Renamed by ${who}` });
    r.step(`${who}: PUT /api/team-types/<"Disaster Response"> {name}`,
      `HTTP ${renamed.status}; stored name="${(await TeamType.findById(id))?.name}"`, 'HTTP 403', renamed.status !== 403);

    const del = await api.delete(`/api/team-types/${id}`);
    r.step(`${who}: DELETE /api/team-types/<"Disaster Response">`,
      `HTTP ${del.status}; still stored: ${Boolean(await TeamType.findById(id))}`, 'HTTP 403, type kept', del.status !== 403);
  }

  // Controls: the super admin still keeps the catalogue.
  const edit = await sa.put(`/api/team-types/${id}`).send({ name: 'Disaster Relief', description: 'renamed' });
  r.step('control: super admin renames "Disaster Response"', `HTTP ${edit.status} name=${edit.body?.data?.name}`, 'HTTP 200', edit.status !== 200);
  const del = await sa.delete(`/api/team-types/${id}`);
  r.step('control: super admin deletes it', `HTTP ${del.status}`, 'HTTP 200', del.status !== 200);
  const read = await ctx.as(await ctx.login(u.confAdminB1.email)).get('/api/team-types/all');
  r.step('control: conference admin B1 still reads the catalogue', `HTTP ${read.status}`, 'HTTP 200', read.status !== 200);
});
