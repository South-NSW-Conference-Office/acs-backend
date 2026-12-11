// /api/assignments/* has no permission check of its own; it only asks whether
// the caller has ANY team assignment (any status) in that church. For a member
// with an ACTIVE assignment a crash in getOrganizationalScope happens to turn
// that into a 403, but someone who has merely been INVITED (status "pending")
// sails through: they make themselves the active leader, pull users in, and
// then hold the global "teams.manage" permission.
const { run } = require('./_harness');
run('07 /api/assignments - a pending invitee makes themselves team leader', async (ctx, r) => {
  const { User } = ctx.models;
  const invitee = ctx.users.nobody; // existing account, no role anywhere
  const teamA1x = ctx.orgs.teamA1x._id.toString();

  // Precondition, through the real API: a super admin invites the user as a plain member.
  const sa = ctx.as(await ctx.login(ctx.users.superAdmin.email));
  const inv = await sa.post('/api/assignments/invite-to-team').send({ teamId: teamA1x, email: invitee.email, role: 'member' });
  const before = (await User.findById(invitee._id)).teamAssignments[0];
  r.info(`setup: super admin invite -> HTTP ${inv.status}; invitee assignment = role "${before.role}", status "${before.status}"`);

  const t = await ctx.login(invitee.email);
  const api = ctx.as(t);

  const active = await ctx.as(await ctx.login(ctx.users.teamMemberA1x.email))
    .post('/api/assignments/assign').send({ userId: ctx.users.teamMemberA1x._id.toString(), teamId: teamA1x, role: 'leader' });
  r.step('control: an ACTIVE plain member tries to make themselves leader', `HTTP ${active.status}`, 'HTTP 403', active.status !== 403);

  const promote = await api.post('/api/assignments/assign').send({ userId: invitee._id.toString(), teamId: teamA1x, role: 'leader' });
  const after = (await User.findById(invitee._id)).teamAssignments[0];
  r.step('the PENDING invitee POSTs /api/assignments/assign {self, team, role: "leader"}',
    `HTTP ${promote.status} "${promote.body.message || promote.body.error}"; stored role="${after.role}" status="${after.status}"`,
    'HTTP 403', after.role === 'leader');

  const pull = await api.post('/api/assignments/assign').send({ userId: ctx.users.churchAdminB1x._id.toString(), teamId: ctx.orgs.teamA1y ? teamA1x : teamA1x, role: 'member' });
  r.step('control (now active, so the crash-403 applies again): assign a user from another union',
    `HTTP ${pull.status} "${pull.body.message || pull.body.error}"`, 'HTTP 403', pull.status === 200);

  const members = await api.get(`/api/assignments/team/${teamA1x}/members`);
  r.step('control: read the member list',
    `HTTP ${members.status} ${JSON.stringify((members.body.members || []).map((m) => m.email))}`, 'HTTP 403', members.status === 200);

  // A team role is team-scoped, but authorize() treats its "teams.manage" as global:
  const tt = await api.post('/api/team-types').send({ name: 'Planted type', description: 'x' });
  r.step('self-made leader of ONE team: POST /api/team-types (system-wide catalogue)',
    `HTTP ${tt.status} "${tt.body.message}"`, 'HTTP 403', tt.status === 201);
});
