// DELETE /api/roles/:id answers "Role deleted successfully" and only sets
// isActive:false; PUT /api/roles/:id {isActive:false} switches a role off.
// Nothing that decides access read isActive: authorize()
// (resolveOrgLevelPermissions), hierarchicalAuthService and
// authorizationService.canGrantRole took the role as it was. So a role that was
// switched off kept working for everyone who held it, and a deleted role could
// still be given out, by id or by name, permissions intact.
const { run } = require('./_harness');
run('25 a role that was switched off or deleted keeps granting its permissions', async (ctx, r) => {
  const { Role } = ctx.models;
  const o = ctx.orgs;
  const sa = ctx.as(await ctx.login(ctx.users.superAdmin.email));
  const conf = ctx.as(await ctx.login(ctx.users.confAdminA1.email));

  // --- (a) switched off while someone holds it ------------------------------
  const made = await sa.post('/api/roles').send({
    name: 'testimony_desk', displayName: 'Testimony Desk', level: 'church', permissions: ['testimonies.manage'],
  });
  const give = await sa.post(`/api/users/${ctx.users.nobody._id}/roles`).send({ entityId: o.churchA1x._id.toString(), roleName: 'testimony_desk' });
  const holder = ctx.as(await ctx.login(ctx.users.nobody.email));
  const before = await holder.get('/api/admin/testimonies');
  r.step('control: super admin makes a role and gives it; the holder uses it',
    `create HTTP ${made.status}, give HTTP ${give.status}; holder GET /api/admin/testimonies HTTP ${before.status}`,
    'HTTP 201, 200, 200', made.status !== 201 || give.status !== 200 || before.status !== 200);

  const off = await sa.put(`/api/roles/${made.body._id}`).send({ isActive: false });
  const after = await holder.get('/api/admin/testimonies');
  r.step('super admin PUT /api/roles/<id> {isActive:false}; then the holder calls GET /api/admin/testimonies again',
    `switch off HTTP ${off.status}, stored isActive=${(await Role.findById(made.body._id)).isActive}; holder HTTP ${after.status}`,
    'holder HTTP 403: an inactive grant counts for nothing', after.status === 200);

  const on = await sa.put(`/api/roles/${made.body._id}`).send({ isActive: true });
  const back = await holder.get('/api/admin/testimonies');
  r.step('control: super admin switches it back on; the holder uses it again',
    `switch on HTTP ${on.status}; holder HTTP ${back.status}`, 'HTTP 200, 200', on.status !== 200 || back.status !== 200);

  // --- (b) a built-in role switched off --------------------------------------
  const sysOff = await sa.put(`/api/roles/${ctx.roles.church_admin._id}`).send({ isActive: false });
  const churchAdmin = ctx.as(await ctx.login(ctx.users.churchAdminA1x.email));
  const write = await churchAdmin.put(`/api/churches/${o.churchA1x._id}`).send({ name: 'Renamed on a switched-off role' });
  r.step('super admin switches off church_admin; a church admin then PUTs their church',
    `switch off HTTP ${sysOff.status}, stored isActive=${(await Role.findById(ctx.roles.church_admin._id)).isActive}; church admin PUT /api/churches/<own> HTTP ${write.status}`,
    'HTTP 403', write.status === 200);
  await sa.put(`/api/roles/${ctx.roles.church_admin._id}`).send({ isActive: true });

  // --- (c) deleted, then given out again -------------------------------------
  const made2 = await sa.post('/api/roles').send({
    name: 'retired_desk', displayName: 'Retired Desk', level: 'church', permissions: ['services.read:own'],
  });
  const del = await sa.delete(`/api/roles/${made2.body._id}`);
  r.info(`setup: super admin creates "retired_desk" (HTTP ${made2.status}) and deletes it: HTTP ${del.status} "${del.body.message}"`);

  const regrant = await conf.post('/api/users').send({
    name: 'Late Holder', email: 'late-holder@test.invalid', password: ctx.PASSWORD,
    churchAssignments: [{ church: o.churchA1y._id.toString(), role: made2.body._id }],
  });
  const byName = await conf.post(`/api/users/${ctx.users.teamMemberA1x._id}/roles`).send({ entityId: o.churchA1x._id.toString(), roleName: 'retired_desk' });
  r.step('conf A1 admin gives the deleted role: POST /api/users (by id) and POST /api/users/<user>/roles (by name)',
    `HTTP ${regrant.status} "${regrant.body.message}"; HTTP ${byName.status} "${byName.body.message}"`,
    'HTTP 400 or 403: the role was deleted', regrant.status === 201 || byName.status === 200);

  const saRegrant = await sa.post(`/api/users/${ctx.users.teamMemberA1x._id}/roles`).send({ entityId: o.churchA1x._id.toString(), roleName: 'retired_desk' });
  r.step('super admin gives the deleted role by name', `HTTP ${saRegrant.status} "${saRegrant.body.message}"`,
    'HTTP 400 or 403: nobody gives a deleted role', saRegrant.status === 200);
});
