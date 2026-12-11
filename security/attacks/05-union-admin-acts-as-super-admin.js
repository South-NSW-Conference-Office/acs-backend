// hierarchicalAuthService treats "hierarchy level 0" as super admin. union_admin
// is level 0, so a union admin of union A can change anything in union B.
const { run } = require('./_harness');
run('05 union_admin (level 0) gets super-admin reach across unions', async (ctx, r) => {
  const { Conference, Church, Team, Union } = ctx.models;
  const t = await ctx.login(ctx.users.unionAdminA.email);
  const api = ctx.as(t);
  const o = ctx.orgs;

  const sa = await api.get('/api/super-admin/users');
  r.step('control: union admin is NOT a super admin (requireSuperAdmin)', `HTTP ${sa.status}`, 'HTTP 403', sa.status !== 403);

  const a = await api.put(`/api/unions/${o.unionB._id}`).send({ name: 'Union B renamed by union A admin' });
  r.step('union A admin: PUT /api/unions/<union B>', `HTTP ${a.status}; name now "${(await Union.findById(o.unionB._id)).name}"`,
    'HTTP 403', a.status === 200);

  const b = await api.put(`/api/conferences/${o.confB1._id}`).send({ name: 'Conf B1 renamed by union A admin' });
  r.step('union A admin: PUT /api/conferences/<conference of union B>', `HTTP ${b.status}; name now "${(await Conference.findById(o.confB1._id)).name}"`,
    'HTTP 403', b.status === 200);

  const c = await api.put(`/api/churches/${o.churchB1x._id}`).send({ name: 'Church B1x renamed by union A admin' });
  r.step('union A admin: PUT /api/churches/<church of union B>', `HTTP ${c.status}; name now "${(await Church.findById(o.churchB1x._id)).name}"`,
    'HTTP 403', c.status === 200);

  const d = await api.delete(`/api/teams/${o.teamB1x._id}`);
  r.step('union A admin: DELETE /api/teams/<team of union B>', `HTTP ${d.status}; team still exists: ${Boolean(await Team.findById(o.teamB1x._id))}`,
    'HTTP 403', d.status === 200);

  const e = await api.delete(`/api/churches/${o.churchB1x._id}`);
  r.step('union A admin: DELETE /api/churches/<church of union B>', `HTTP ${e.status}; isActive=${(await Church.findById(o.churchB1x._id)).isActive}`,
    'HTTP 403', e.status === 200);

  const f = await api.delete(`/api/conferences/${o.confB1._id}`);
  r.step('union A admin: DELETE /api/conferences/<conference of union B>', `HTTP ${f.status} "${f.body.message}"`,
    'HTTP 403', f.status !== 403);

  const g = await api.post('/api/conferences').send({ name: 'Planted conference', unionId: o.unionB._id.toString() });
  r.step('union A admin: POST /api/conferences under union B', `HTTP ${g.status} "${g.body.message}"`, 'HTTP 403', g.status === 201);
});
