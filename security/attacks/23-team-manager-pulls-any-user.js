// The team routes checked only that the caller manages the TEAM, never whether
// the caller may act on the USER. A team leader, the lowest role that manages
// anything, could:
//   1. read anyone's whole record (a super admin's too) from the answer of
//      POST or DELETE /api/teams/:teamId/members;
//   2. make anyone an active member through /api/assignments/assign, no consent;
//   3. lock a user of another union away from their own admins: a team row,
//      even a pending invitation nobody accepted, counted as a place outside
//      their branch, so their own conference admin could no longer edit,
//      demote or delete them.
const { run } = require('./_harness');
run('23 a team manager pulls any user into the team, reads them, and locks out their own admins', async (ctx, r) => {
  const { User } = ctx.models;
  const u = ctx.users;
  const o = ctx.orgs;
  const teamA1x = o.teamA1x._id.toString();
  const leader = ctx.as(await ctx.login(u.teamLeaderA1x.email));
  const confB1 = ctx.as(await ctx.login(u.confAdminB1.email));
  const churchA1x = ctx.as(await ctx.login(u.churchAdminA1x.email));

  // --- 1. reading any record through the member routes ----------------------
  const direct = await leader.get(`/api/users/${u.superAdmin._id}`);
  r.step('control: team leader A1x GET /api/users/<super admin>', `HTTP ${direct.status}`, 'HTTP 403', direct.status !== 403);

  const pull = await leader.post(`/api/teams/${teamA1x}/members`).send({ userId: u.superAdmin._id.toString() });
  const got = pull.body?.data?.user || {};
  r.step('team leader A1x POST /api/teams/<own team>/members {userId: <super admin>}',
    `HTTP ${pull.status} "${pull.body.message}"; response fields=[${Object.keys(got).join(',')}]; super admin team rows=${(await User.findById(u.superAdmin._id)).teamAssignments.length}`,
    'HTTP 403, the super admin untouched', pull.status === 200 || (await User.findById(u.superAdmin._id)).teamAssignments.length > 0);

  const drop = await leader.delete(`/api/teams/${teamA1x}/members/${u.confAdminB1._id}`);
  r.step('team leader A1x DELETE /api/teams/<own team>/members/<conf B1 admin, not a member>',
    `HTTP ${drop.status}; response carries conferenceAssignments=${Boolean(drop.body?.data?.user?.conferenceAssignments)}`,
    'HTTP 403: not the team\'s member, and never their record', drop.status === 200);

  // --- 2. making anyone an active member ------------------------------------
  const plant = await leader.post('/api/assignments/assign').send({ userId: u.confAdminB1._id.toString(), teamId: teamA1x, role: 'member' });
  r.step('team leader A1x (union A) POST /api/assignments/assign {userId: <conference admin of union B>}',
    `HTTP ${plant.status}; that user's team rows=${JSON.stringify((await User.findById(u.confAdminB1._id)).teamAssignments.map((a) => `${a.role}/${a.status}`))}`,
    'HTTP 403: the user is outside the caller\'s branch', plant.status === 200);

  const asLeader = await churchA1x.post('/api/teams').send({ name: 'Led by a stranger', churchId: o.churchA1x._id.toString(), leaderId: u.churchAdminB1x._id.toString() });
  r.step('church A1x admin POST /api/teams {leaderId: <church admin of union B>}',
    `HTTP ${asLeader.status}; that user's team rows=${(await User.findById(u.churchAdminB1x._id)).teamAssignments.length}`,
    'HTTP 403', asLeader.status === 201);

  // --- 3. locking a user away from their own admins --------------------------
  const victim = u.churchAdminB1x; // church admin in union B, managed by conf admin B1
  const invite = await leader.post('/api/assignments/invite-to-team').send({ teamId: teamA1x, email: victim.email, role: 'member' });
  r.info(`team leader A1x POST /api/assignments/invite-to-team {email: <church admin of union B>} -> HTTP ${invite.status}`);
  // A pending row from before this fix, or from a legitimate inviter.
  await User.updateOne({ _id: victim._id }, { $push: { teamAssignments: { teamId: o.teamA1x._id, role: 'member', status: 'pending' } } });

  const edit = await confB1.put(`/api/users/${victim._id}`).send({ phone: '0400 111 111' });
  const demote = await confB1.delete(`/api/users/${victim._id}/roles/${o.churchB1x._id}`);
  const del = await confB1.delete(`/api/users/${victim._id}`);
  r.step('conf B1 admin edits, demotes, then deletes their church admin who holds a pending invitation from union A',
    `edit HTTP ${edit.status}; remove role HTTP ${demote.status}; delete HTTP ${del.status}`,
    'HTTP 200 each: a conference admin manages the church admins of their conference',
    edit.status !== 200 || demote.status !== 200 || del.status !== 200);

  // --- controls: a team's managers still add their own church's people --------
  // { userId, role } is what the admin panel sends (admin/src/lib/teams.ts).
  const add = await leader.post(`/api/teams/${teamA1x}/members`).send({ userId: u.churchViewerA1x._id.toString(), role: 'member' });
  r.step('control: team leader A1x adds a viewer of church A1x to the team, as the admin panel sends it',
    `HTTP ${add.status}; response fields=[${Object.keys(add.body?.data?.user || {}).join(',')}]`,
    'HTTP 200, the member\'s id, name and email only',
    add.status !== 200 || Object.keys(add.body.data.user).sort().join(',') !== '_id,email,name');

  const byAdmin = await churchA1x.post('/api/assignments/assign').send({ userId: u.churchViewerA1x._id.toString(), teamId: teamA1x, role: 'leader' });
  r.step('control: church A1x admin makes that viewer the team\'s leader', `HTTP ${byAdmin.status}`, 'HTTP 200', byAdmin.status !== 200);
});
