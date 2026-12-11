// Ordinary admin tasks that answered 500 because the code called something that
// does not exist:
// - GET /api/assignments/user/:userId and /api/assignments/team-suggestions/:userId
//   called authorizationService.canAccessUser.
// - POST /api/roles/:id/reset read Role.defaultRoles.
// - Every /api/users request carrying an X-Organization-Id header ran
//   validateOrganizationContext, which called
//   authorizationService.validateOrganizationContext.
const { run } = require('./_harness');
run('37 admin tasks that answered 500', async (ctx, r) => {
  const { Role } = ctx.models;
  const { orgs, users, roles } = ctx;
  const show = (res) => `HTTP ${res.status} "${res.body?.message ?? res.body?.error ?? ''}"`;

  const church = ctx.as(await ctx.login(users.churchAdminA1x.email));
  const otherUnion = ctx.as(await ctx.login(users.churchAdminB1x.email));
  const sa = ctx.as(await ctx.login(users.superAdmin.email));
  const viewer = users.churchViewerA1x._id;

  for (const url of [`/api/assignments/user/${viewer}`, `/api/assignments/team-suggestions/${viewer}`]) {
    const mine = await church.get(url);
    const theirs = await otherUnion.get(url);
    r.step(`GET ${url.replace(String(viewer), '<church A1x viewer>')} as church admin A1x, then as church admin B1x`,
      `${show(mine)}, ${show(theirs)}`, 'HTTP 200, then 403', mine.status !== 200 || theirs.status !== 403);
  }

  await Role.updateOne({ _id: roles.church_viewer._id }, { displayName: 'Changed', permissions: ['services.read:public', 'teams.read:own'], isActive: false });
  const reset = await sa.post(`/api/roles/${roles.church_viewer._id}/reset`);
  const stored = await Role.findById(roles.church_viewer._id);
  r.step('super admin resets the changed, switched-off church_viewer role',
    `${show(reset)}; stored ${stored.displayName} ${JSON.stringify(stored.permissions)} isActive=${stored.isActive}`,
    'HTTP 200; Church Viewer ["services.read:public"] isActive=true, as createSystemRoles seeds it',
    reset.status !== 200 || stored.displayName !== 'Church Viewer' ||
      JSON.stringify(stored.permissions) !== '["services.read:public"]' || stored.isActive !== true);

  const custom = await sa.post('/api/roles').send({ name: 'custom_reader', displayName: 'Custom Reader', level: 'church', permissions: ['teams.read'] });
  const resetCustom = await sa.post(`/api/roles/${custom.body._id}/reset`);
  r.step('super admin resets a custom role', show(resetCustom), 'HTTP 400: only a system role has a default', resetCustom.status !== 400);

  const plain = await church.get('/api/users');
  const header = await church.get('/api/users').set('X-Organization-Id', String(orgs.churchA1x._id));
  const ids = (res) => (res.body?.users || []).map((u) => u._id).sort().join();
  r.step('church admin GET /api/users, then the same with an X-Organization-Id header',
    `${show(plain)}, ${show(header)}`, 'HTTP 200 both, the same list',
    plain.status !== 200 || header.status !== 200 || ids(plain) !== ids(header));
});
