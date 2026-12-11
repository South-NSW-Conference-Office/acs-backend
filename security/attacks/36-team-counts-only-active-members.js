// A team's members are its active memberships. A pending invitation is a row on
// the invitee's account too, and the team code read any row:
// - PUT /api/teams/:teamId/members/:userId changed the role of whatever row the
//   user had, so a church admin or team leader made a pending invitee the team's
//   leader (team.leaderId) before they had accepted.
// - The member list and memberCount counted pending rows, and ?role=leader
//   matched a user who led another team and was a plain member of this one: the
//   filter's teamId and role could come from different rows.
// - The admin panel offers the team role "communications" (Herald), but the
//   User schema allowed only leader, coordinator and member, so adding one failed.
const { run } = require('./_harness');
run('36 a team lists, counts and promotes only its active members', async (ctx, r) => {
  const { User, Team } = ctx.models;
  const { orgs, users } = ctx;
  const team = orgs.teamA1x._id;
  const show = (res) => `HTTP ${res.status} "${res.body?.message ?? res.body?.error ?? ''}"`;
  const names = (res) => (res.body?.data || []).map((u) => u.name).sort().join(', ');
  const rowOf = async (userId) =>
    (await User.findById(userId)).teamAssignments.find((a) => String(a.teamId) === String(team));

  const church = ctx.as(await ctx.login(users.churchAdminA1x.email));
  const leader = ctx.as(await ctx.login(users.teamLeaderA1x.email));

  // The church viewer is invited to team A1x: pending until they accept.
  const invite = await church.post('/api/assignments/invite-to-team').send({ teamId: String(team), email: users.churchViewerA1x.email });
  r.info(`setup: church admin invites the church viewer to team A1x -> ${show(invite)}`);
  // Leads team A1y, plain member of team A1x.
  await User.create({
    name: 'Leads A1y', email: 'leads-a1y@test.invalid', password: ctx.PASSWORD, verified: true,
    teamAssignments: [
      { teamId: orgs.teamA1y._id, role: 'leader', status: 'active' },
      { teamId: team, role: 'member', status: 'active' },
    ],
  });
  const viewerRole = { church: orgs.churchA1x._id, role: ctx.roles.church_viewer._id };
  const second = await User.create({ name: 'Second Viewer', email: 'second-viewer@test.invalid', password: ctx.PASSWORD, verified: true, churchAssignments: [viewerRole] });
  const third = await User.create({ name: 'Third Viewer', email: 'third-viewer@test.invalid', password: ctx.PASSWORD, verified: true, churchAssignments: [viewerRole] });

  const active = 'Leads A1y, Team Leader A1x, Team Member A1x';
  const list = await church.get(`/api/teams/${team}/members`);
  r.step('church admin lists team A1x', `${show(list)}; ${names(list)}`,
    `HTTP 200; ${active} (not the pending invitee)`, list.status !== 200 || names(list) !== active);

  const leaders = await church.get(`/api/teams/${team}/members?role=leader`);
  r.step('church admin lists team A1x with ?role=leader', `${show(leaders)}; ${names(leaders)}`,
    'HTTP 200; Team Leader A1x only (a leader row in team A1y is not this team\'s)',
    leaders.status !== 200 || names(leaders) !== 'Team Leader A1x');

  const promote = await church.put(`/api/teams/${team}/members/${users.churchViewerA1x._id}`).send({ role: 'leader' });
  const row = await rowOf(users.churchViewerA1x._id);
  const leaderId = (await Team.findById(team)).leaderId;
  r.step('church admin makes the pending invitee team A1x\'s leader',
    `${show(promote)}; their row ${row?.role}/${row?.status}; team.leaderId=${leaderId ?? 'none'}`,
    'HTTP 4xx; the row stays member/pending and the team has no new leader',
    promote.status === 200 || row?.role !== 'member' || String(leaderId) === String(users.churchViewerA1x._id));

  const herald = await church.post(`/api/teams/${team}/members`).send({ userId: String(second._id), role: 'communications' });
  r.step('church admin adds a church A1x viewer as communications (Herald)',
    `${show(herald)}; stored ${(await rowOf(second._id))?.role ?? 'nothing'}`,
    'HTTP 200; stored communications', herald.status !== 200 || (await rowOf(second._id))?.role !== 'communications');

  const byLeader = await leader.post('/api/assignments/assign').send({ userId: String(third._id), teamId: String(team), role: 'communications' });
  r.step('team leader A1x assigns another church A1x viewer as communications',
    `${show(byLeader)}; stored ${(await rowOf(third._id))?.role ?? 'nothing'}`,
    'HTTP 200; stored communications', byLeader.status !== 200 || (await rowOf(third._id))?.role !== 'communications');

  const switchRole = await church.put(`/api/teams/${team}/members/${users.teamMemberA1x._id}`).send({ role: 'communications' });
  r.step('church admin changes an active member to communications',
    `${show(switchRole)}; stored ${(await rowOf(users.teamMemberA1x._id))?.role}`,
    'HTTP 200; stored communications', switchRole.status !== 200 || (await rowOf(users.teamMemberA1x._id))?.role !== 'communications');

  // Five active members now: the three above and the two heralds.
  const counted = (await Team.findById(team)).memberCount;
  const meta = (await church.get(`/api/teams/${team}/members`)).body?.meta?.total;
  r.step('team A1x memberCount after the adds (and meta.total on the member list)', `memberCount=${counted}, meta.total=${meta}`,
    '5 each: the pending invitee is not a member', counted !== 5 || meta !== 5);

  const removed = await church.delete(`/api/teams/${team}/members/${second._id}`);
  const after = (await Team.findById(team)).memberCount;
  r.step('church admin removes a herald; memberCount after', `${show(removed)}; memberCount=${after}`,
    'HTTP 200; 4', removed.status !== 200 || after !== 4);
});
