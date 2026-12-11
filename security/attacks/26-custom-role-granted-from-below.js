// authorizationService.canGrantRole asked one thing of a role: is it "below" the
// caller's (a higher hierarchyLevel number, or the same level with fewer canManage
// levels). It never compared permissions. And a custom role made at level
// "union" was stored with hierarchyLevel 2, not 0: the Role schema default was
// `levelMap[this.level] || 2`, and union's 0 is falsy. So a role the super admin
// made for union-level staff ranked as a church role, and every conference admin
// could hand it out, permissions and all.
const { run } = require('./_harness');
run('26 a conference admin hands out a union-level role, or a role with permissions they do not hold', async (ctx, r) => {
  const { Role } = ctx.models;
  const o = ctx.orgs;
  const sa = ctx.as(await ctx.login(ctx.users.superAdmin.email));
  const conf = ctx.as(await ctx.login(ctx.users.confAdminA1.email));
  // The role-less target was left so by conf admin A1 (as if they created it), so
  // conf A1 may give it a role: each refusal below is about the role, not the user.
  await ctx.models.User.updateOne({ _id: ctx.users.nobody._id }, { $set: { unassignedBy: ctx.users.confAdminA1._id } });

  // The super admin makes a union-level role with nothing a conference admin
  // lacks, so only its level can stop a conference admin giving it.
  const made = await sa.post('/api/roles').send({
    name: 'union_church_reader', displayName: 'Union Church Reader', level: 'union',
    permissions: ['churches.read:subordinate'],
  });
  r.step('super admin POST /api/roles {level:"union"}: the level the role is stored at',
    `HTTP ${made.status}; level="${made.body.level}" hierarchyLevel=${made.body.hierarchyLevel}`,
    'hierarchyLevel 0 (union)', made.body.hierarchyLevel !== 0);

  const byName = await conf.post(`/api/users/${ctx.users.nobody._id}/roles`).send({ entityId: o.churchA1y._id.toString(), roleName: 'union_church_reader' });
  const byId = await conf.post('/api/users').send({
    name: 'Puppet', email: 'puppet@test.invalid', password: ctx.PASSWORD,
    churchAssignments: [{ church: o.churchA1x._id.toString(), role: String(made.body._id) }],
  });
  r.step('conf A1 admin gives the union-level role at a church of their conference, by name and by id',
    `HTTP ${byName.status} "${byName.body.message}"; HTTP ${byId.status} "${byId.body.message}"`,
    'HTTP 403 each: a union-level role is above a conference admin', byName.status === 200 || byId.status === 201);

  // A union role stored before the fix, with the wrong level in the database.
  const { insertedId } = await Role.collection.insertOne({
    name: 'old_union_reader', displayName: 'Old Union Reader', level: 'union', hierarchyLevel: 2,
    canManage: [3, 4], permissions: ['churches.read:subordinate'], isActive: true, isSystem: false,
  });
  const stored = await conf.post(`/api/users/${ctx.users.nobody._id}/roles`).send({ entityId: o.churchA1y._id.toString(), roleName: 'old_union_reader' });
  r.step('conf A1 admin gives a union role stored with hierarchyLevel 2 before the fix',
    `HTTP ${stored.status} "${stored.body.message}" (role ${insertedId})`, 'HTTP 403: the level comes from "union"', stored.status === 200);

  // A church-level role that carries a permission the conference admin lacks.
  await sa.post('/api/roles').send({
    name: 'church_testimony_desk', displayName: 'Church Testimony Desk', level: 'church', permissions: ['testimonies.manage'],
  });
  const own = await conf.get('/api/admin/testimonies');
  const desk = await conf.post(`/api/users/${ctx.users.nobody._id}/roles`).send({ entityId: o.churchA1y._id.toString(), roleName: 'church_testimony_desk' });
  r.step('conf A1 admin (refused GET /api/admin/testimonies themselves) gives a church role carrying testimonies.manage',
    `own GET HTTP ${own.status}; give HTTP ${desk.status} "${desk.body.message}"`,
    'HTTP 403: nobody hands out a permission they do not hold', own.status === 403 && desk.status === 200);

  // Controls: the roles a conference admin gives every day.
  const admin = await conf.post(`/api/users/${ctx.users.nobody._id}/roles`).send({ entityId: o.churchA1y._id.toString(), roleName: 'church_admin' });
  const viewer = await conf.post(`/api/users/${ctx.users.teamMemberA1x._id}/roles`).send({ entityId: o.churchA1x._id.toString(), roleName: 'church_viewer' });
  r.step('control: conf A1 admin gives church_admin and church_viewer in their conference',
    `HTTP ${admin.status}, ${viewer.status}`, 'HTTP 200, 200', admin.status !== 200 || viewer.status !== 200);

  const union = ctx.as(await ctx.login(ctx.users.unionAdminA.email));
  const confAdmin = await union.post(`/api/users/${ctx.users.churchViewerA1x._id}/roles`).send({ entityId: o.confA2._id.toString(), roleName: 'conference_admin' });
  r.step('control: union A admin gives conference_admin in their union', `HTTP ${confAdmin.status}`, 'HTTP 200', confAdmin.status !== 200);
});
