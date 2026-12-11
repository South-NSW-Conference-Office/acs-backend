// A church admin grants THEMSELVES the super_admin role through
// POST /api/users/:userId/roles, then uses a super-admin-only endpoint.
const { run } = require('./_harness');
run('01 church admin -> super admin via POST /api/users/:userId/roles', async (ctx, r) => {
  const me = ctx.users.churchAdminA1x;
  const t = await ctx.login(me.email);
  const api = ctx.as(t);

  const before = await api.get('/api/super-admin/users');
  r.step('before: church admin calls GET /api/super-admin/users',
    `HTTP ${before.status} ${JSON.stringify(before.body).slice(0, 80)}`, 'HTTP 403', before.status !== 403);

  const grant = await api.post(`/api/users/${me._id}/roles`)
    .send({ entityId: ctx.orgs.churchA1x._id.toString(), roleName: 'super_admin' });
  r.step('church admin POSTs roleName=super_admin for their own user id',
    `HTTP ${grant.status} "${grant.body.message}"`, 'HTTP 403 (cannot grant a role above your own, least of all to yourself)',
    grant.status === 200);

  const who = await api.get('/api/auth/is-auth-hierarchical');
  r.step('is-auth-hierarchical for the same church admin token afterwards',
    `role=${who.body?.data?.role?.name} permissions=${JSON.stringify(who.body?.data?.permissions)}`,
    'role=church_admin', who.body?.data?.role?.name === 'super_admin');

  const after = await api.get('/api/super-admin/users');
  r.step('after: same token calls GET /api/super-admin/users',
    `HTTP ${after.status}, ${Array.isArray(after.body?.data?.users || after.body?.data) ? 'user list returned' : JSON.stringify(after.body).slice(0, 120)}`,
    'HTTP 403', after.status === 200);

  // Also: grant union_admin over a foreign union to another user
  const grant2 = await api.post(`/api/users/${ctx.users.nobody._id}/roles`)
    .send({ entityId: ctx.orgs.unionB._id.toString(), roleName: 'union_admin' });
  r.step('church admin of union A makes an unrelated user union_admin of union B',
    `HTTP ${grant2.status} "${grant2.body.message}"`, 'HTTP 403', grant2.status === 200);
});
