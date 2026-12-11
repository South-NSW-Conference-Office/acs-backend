// The permission catalogue offers roles.create and roles.update as permissions a
// super admin can put in a custom role. routes/roles.js checked only that the
// caller held roles.update or roles.create: never which permissions went into
// the role, and never whether the role being edited was the caller's own. So
// anyone given "manage roles" wrote ["*"] into their own role, and authorize()
// and roleAllowsWrite() both read "*" as everything without asking
// authorizationService.isSuperAdmin. Any roles.update holder could also switch
// off a built-in role, cutting off every holder.
const { run } = require('./_harness');
run('27 a delegated role manager writes "*" into a role, or more than they hold', async (ctx, r) => {
  const { Role } = ctx.models;
  const o = ctx.orgs;
  const sa = ctx.as(await ctx.login(ctx.users.superAdmin.email));

  // The super admin makes a "role manager" role for conference A1 and gives it
  // to an ordinary user.
  const made = await sa.post('/api/roles').send({
    name: 'conf_role_manager', displayName: 'Conference Role Manager', level: 'conference',
    permissions: ['roles.read', 'roles.create', 'roles.update', 'users.manage:subordinate'],
  });
  const give = await sa.post(`/api/users/${ctx.users.nobody._id}/roles`).send({ entityId: o.confA1._id.toString(), roleName: 'conf_role_manager' });
  r.info(`setup: super admin POST /api/roles -> HTTP ${made.status}; assigns it at conf A1 -> HTTP ${give.status}`);
  const roleId = made.body._id;
  const other = await sa.post('/api/roles').send({ name: 'church_helper', displayName: 'Church Helper', level: 'church', permissions: ['roles.read'] });

  const me = ctx.as(await ctx.login(ctx.users.nobody.email));
  const gated = async () => [
    (await me.get('/api/admin/testimonies')).status,
    (await me.post('/api/permissions').send({})).status,
    (await me.get('/api/admin/service-types')).status,
    (await me.post(`/api/roles/${ctx.roles.union_admin._id}/reset`)).status,
  ];
  const before = await gated();
  r.step('control: before, the role manager is refused the routes only a super admin passes ' +
    '(GET /api/admin/testimonies, POST /api/permissions, GET /api/admin/service-types, POST /api/roles/<id>/reset = authorize("*"))',
    `HTTP ${before.join(', ')}`, 'HTTP 403 each', before.some((x) => x !== 403));

  const up = await me.put(`/api/roles/${roleId}`).send({ permissions: ['*'] });
  r.step('role manager PUT /api/roles/<their own role> {permissions:["*"]}',
    `HTTP ${up.status}; stored permissions=${JSON.stringify((await Role.findById(roleId)).permissions)}`,
    'HTTP 403: nobody edits a role they hold', up.status === 200);

  const star = await me.put(`/api/roles/${other.body._id}`).send({ permissions: ['*'] });
  const more = await me.put(`/api/roles/${other.body._id}`).send({ permissions: ['roles.read', 'testimonies.manage'] });
  r.step('role manager PUT another role {permissions:["*"]}, then {permissions:[..., "testimonies.manage"]}',
    `HTTP ${star.status}, ${more.status}; stored permissions=${JSON.stringify((await Role.findById(other.body._id)).permissions)}`,
    'HTTP 403 each: a role carries no permission its editor lacks, and "*" only from a super admin', star.status === 200 || more.status === 200);

  // A role that already carries "*", written before the fix: straight to the database.
  await Role.updateOne({ _id: roleId }, { $addToSet: { permissions: '*' } });
  const after = await gated();
  r.step('after "*" is in their role (written straight to the database): the same four routes, same user',
    `stored permissions=${JSON.stringify((await Role.findById(roleId)).permissions)}; HTTP ${after.join(', ')}`,
    'HTTP 403 each: super admin is decided only by authorizationService.isSuperAdmin(user)',
    after.some((x) => x !== 403));

  const mint = await me.post('/api/roles').send({ name: 'star_role', displayName: 'Star', level: 'church', permissions: ['*'] });
  const puppet = await me.post('/api/users').send({
    name: 'Puppet', email: 'puppet@test.invalid', password: ctx.PASSWORD,
    churchAssignments: [{ church: o.churchA1x._id.toString(), role: mint.body._id }],
  });
  r.step('role manager POST /api/roles {level:"church", permissions:["*"]} then gives it to a new user at church A1x',
    `create role HTTP ${mint.status}; create user with that role HTTP ${puppet.status} "${puppet.body.message}"`,
    'HTTP 403: a role may not carry more than its author holds', mint.status === 201 || puppet.status === 201);

  const sysOff = await me.put(`/api/roles/${ctx.roles.conference_admin._id}`).send({ isActive: false });
  r.step('role manager switches off the built-in conference_admin role',
    `HTTP ${sysOff.status}; stored isActive=${(await Role.findById(ctx.roles.conference_admin._id)).isActive}`,
    'HTTP 403: built-in roles are the super admin\'s', sysOff.status === 200);

  // Controls: what the role manager was given still works.
  const fine = await me.post('/api/roles').send({ name: 'church_reader', displayName: 'Church Reader', level: 'church', permissions: ['roles.read'] });
  const edit = await me.put(`/api/roles/${other.body._id}`).send({ displayName: 'Church Helper (renamed)', permissions: ['roles.read', 'users.manage:subordinate'] });
  r.step('control: role manager creates and edits roles with permissions they hold', `HTTP ${fine.status}, ${edit.status}`,
    'HTTP 201, 200', fine.status !== 201 || edit.status !== 200);

  const saEdit = await sa.put(`/api/roles/${other.body._id}`).send({ permissions: ['testimonies.manage'] });
  r.step('control: super admin puts any permission in a custom role', `HTTP ${saEdit.status}`, 'HTTP 200', saEdit.status !== 200);
});
