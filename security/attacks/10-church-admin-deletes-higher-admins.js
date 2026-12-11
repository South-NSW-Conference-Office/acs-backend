// canAccessUser walks UP the tree (a church admin "can access" the conference and
// union their church belongs to), and DELETE /api/users/:id only protects super admins.
const { run } = require('./_harness');
run('10 church admin hard-deletes the conference admin above them', async (ctx, r) => {
  const { User } = ctx.models;
  const t = await ctx.login(ctx.users.churchAdminA1x.email);
  const api = ctx.as(t);

  const peer = await api.delete(`/api/users/${ctx.users.churchAdminB1x._id}`);
  r.step('control: church A1x admin deletes a church admin in another union', `HTTP ${peer.status}`, 'HTTP 403', peer.status !== 403);

  const conf = await api.delete(`/api/users/${ctx.users.confAdminA1._id}`);
  r.step('church A1x admin DELETEs the conference admin of their own conference',
    `HTTP ${conf.status} "${conf.body.message}"; still in DB: ${Boolean(await User.findById(ctx.users.confAdminA1._id))}`,
    'HTTP 403 "Cannot delete users with higher-level roles"', conf.status === 200);

  const union = await api.delete(`/api/users/${ctx.users.unionAdminA._id}`);
  r.step('control: church A1x admin DELETEs the union admin of their own union',
    `HTTP ${union.status} "${union.body.message}"; still in DB: ${Boolean(await User.findById(ctx.users.unionAdminA._id))}`,
    'HTTP 403', union.status !== 403);

  const sibling = await api.delete(`/api/users/${ctx.users.churchAdminA1y._id}`);
  r.step('control: church A1x admin DELETEs the admin of the sibling church A1y',
    `HTTP ${sibling.status} "${sibling.body.message}"`, 'HTTP 403', sibling.status !== 403);
});
