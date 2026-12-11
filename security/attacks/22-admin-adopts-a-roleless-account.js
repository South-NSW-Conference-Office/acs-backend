// canActOnUser(caller, target, 'assign') let ANY admin give a first role to a
// user who held none, wherever that user came from. The role put the user below
// them in their branch, so 'manage' passed next: change the email, reset the
// password, sign in as them, or delete them. Every account made without a role,
// and every user between the admin panel's "remove old role" and "add new role",
// was open to every admin in every union.
const { run } = require('./_harness');
run('22 a church admin adopts a role-less account made in another union, then takes it over', async (ctx, r) => {
  const { User } = ctx.models;
  const o = ctx.orgs;
  const confB1 = ctx.as(await ctx.login(ctx.users.confAdminB1.email));
  const attacker = ctx.as(await ctx.login(ctx.users.churchAdminA1x.email));

  // Union B: a conference admin creates an account, role to follow.
  const made = await confB1.post('/api/users').send({ name: 'Union B Newcomer', email: 'newcomer-b@test.invalid', password: ctx.PASSWORD });
  const id = made.body?.data?.id;
  r.info(`setup: conf B1 admin (union B) POST /api/users with no role yet -> HTTP ${made.status}`);

  const read = await attacker.get(`/api/users/${id}`);
  const edit0 = await attacker.put(`/api/users/${id}`).send({ email: 'mine@attacker.invalid' });
  r.step('control: church A1x admin (union A) reads / edits that account', `GET HTTP ${read.status}; PUT HTTP ${edit0.status}`, 'HTTP 403, 403', read.status !== 403 || edit0.status !== 403);

  const adopt = await attacker.post(`/api/users/${id}/roles`).send({ entityId: o.churchA1x._id.toString(), roleName: 'church_viewer' });
  r.step('church A1x admin POST /api/users/<that account>/roles {own church, church_viewer}',
    `HTTP ${adopt.status} "${adopt.body.message}"`, 'HTTP 403: the account is not in the caller\'s branch', adopt.status === 200);

  const adoptByTeam = await attacker.post('/api/assignments/assign').send({ userId: id, teamId: o.teamA1x._id.toString(), role: 'member' });
  r.step('church A1x admin POST /api/assignments/assign {that account, own team}',
    `HTTP ${adoptByTeam.status} "${adoptByTeam.body.message || adoptByTeam.body.error}"`, 'HTTP 403: a team adopts no one either', adoptByTeam.status === 200);

  const edit = await attacker.put(`/api/users/${id}`).send({ email: 'mine@attacker.invalid' });
  r.step('then PUT /api/users/<that account> {email: the attacker\'s address}',
    `HTTP ${edit.status}; stored email=${(await User.findById(id))?.email}`, 'HTTP 403', edit.status === 200);

  await ctx.agent.post('/api/auth/forgot-password').send({ email: 'mine@attacker.invalid' });
  const mail = ctx.sent.find((m) => m.to === 'mine@attacker.invalid');
  const token = /reset-password\?token=([a-f0-9]+)/.exec(mail?.html || '')?.[1];
  const reset = token ? await ctx.agent.post('/api/auth/reset-password').send({ token, password: 'Taken!0ver#Passw0rd26' }) : { status: 'no mail' };
  const signin = await ctx.agent.post('/api/auth/signin').send({ email: 'mine@attacker.invalid', password: 'Taken!0ver#Passw0rd26' });
  r.step('forgot-password to the attacker\'s address, reset, sign in as the account',
    `reset HTTP ${reset.status}; sign-in HTTP ${signin.status}`, 'no way in', signin.status === 200);

  const del = await attacker.delete(`/api/users/${id}`);
  r.step('or DELETE /api/users/<that account>', `HTTP ${del.status}; still exists: ${Boolean(await User.findById(id))}`, 'HTTP 403', del.status === 200);

  // The harness user "nobody": no role, never in union A.
  const claim = await attacker.post(`/api/users/${ctx.users.nobody._id}/roles`).send({ entityId: o.churchA1x._id.toString(), roleName: 'church_viewer' });
  const delNobody = await attacker.delete(`/api/users/${ctx.users.nobody._id}`);
  r.step('church A1x admin claims the role-less "nobody" account and deletes it',
    `claim HTTP ${claim.status}; delete HTTP ${delNobody.status}; still in DB: ${Boolean(await User.exists({ _id: ctx.users.nobody._id }))}`,
    'HTTP 403, 403', claim.status === 200 || delNobody.status === 200);

  // The account's own creator still finishes the job.
  const give = await confB1.post(`/api/users/${id}/roles`).send({ entityId: o.churchB1x._id.toString(), roleName: 'church_viewer' });
  r.step('control: the conf B1 admin who created it gives it its first role', `HTTP ${give.status} "${give.body.message}"`, 'HTTP 200', give.status !== 200);
});
