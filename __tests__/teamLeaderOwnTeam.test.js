// A team leader by assignment could neither open nor edit their own team.
//
// - getTeamDetails compared `assignment.teamId.toString()` with the team id. The
//   signed-in user's teamAssignments are populated, so that is the whole Team
//   document as text and matched nothing; it also ignored the status.
// - updateTeam, addTeamMember, removeTeamMember and updateMemberRole let a team
//   leader act only when the team's `leaderId` named them, not when they held an
//   active leader assignment, which is how /api/assignments and authorizeWithTeam
//   make and count leaders.
//
// The real TeamService and authorization run over in-memory models.

jest.mock('../models/Team', () => require('./helpers/fakeModel').fakeModel());
jest.mock('../models/Church', () => require('./helpers/fakeModel').fakeModel());
jest.mock('../models/User', () => require('./helpers/fakeModel').fakeModel());

const Team = require('../models/Team');
const Church = require('../models/Church');
const TeamService = require('../services/teamService');

const CHURCH = 'c'.repeat(24);
const TEAM = 'a'.repeat(24);
const OTHER_TEAM = 'b'.repeat(24);

Church.reset([{ _id: CHURCH, hierarchyPath: `u/conf/${CHURCH}`, isActive: true }]);
const teamDoc = (_id) => ({
  _id,
  name: `Team ${_id[0]}`,
  churchId: CHURCH,
  hierarchyPath: `u/conf/${CHURCH}/team_${_id}`,
  getMembers: async () => [],
});
Team.reset([teamDoc(TEAM), teamDoc(OTHER_TEAM)]);
Team.findByIdAndUpdate = jest.fn(async () => ({ acknowledged: true }));

// Assignments are populated, as authenticateToken leaves them.
const person = (_id, role, status, teamId = TEAM) => ({
  _id,
  unionAssignments: [],
  conferenceAssignments: [],
  churchAssignments: [],
  teamAssignments: [{ teamId: { ...teamDoc(teamId), churchId: { _id: CHURCH } }, role, status }],
});

const leader = person('1'.repeat(24), 'leader', 'active');
const member = person('2'.repeat(24), 'member', 'active');
const invitee = person('3'.repeat(24), 'leader', 'pending');
const otherLeader = person('4'.repeat(24), 'leader', 'active', OTHER_TEAM);

describe('a team’s own leader can open and edit it', () => {
  it('opens the team for its active members only', async () => {
    await expect(TeamService.getTeamDetails(TEAM, leader)).resolves.toMatchObject({ _id: TEAM });
    await expect(TeamService.getTeamDetails(TEAM, member)).resolves.toMatchObject({ _id: TEAM });
    await expect(TeamService.getTeamDetails(TEAM, invitee)).rejects.toThrow('No permission');
    await expect(TeamService.getTeamDetails(TEAM, otherLeader)).rejects.toThrow('No permission');
  });

  it('edits the team when they are its active leader', async () => {
    await expect(TeamService.updateTeam(TEAM, { description: 'x' }, leader)).resolves.toBeDefined();
    await expect(TeamService.updateTeam(TEAM, { description: 'x' }, member)).rejects.toThrow('Insufficient permissions');
    await expect(TeamService.updateTeam(TEAM, { description: 'x' }, invitee)).rejects.toThrow('Insufficient permissions');
    await expect(TeamService.updateTeam(TEAM, { description: 'x' }, otherLeader)).rejects.toThrow('Insufficient permissions');
  });

  it('manages members only as its active leader', async () => {
    // The permission check comes first; past it the user lookup fails, which is fine here.
    const past = (promise) => promise.then(() => 'allowed', (error) => error.message);
    expect(await past(TeamService.updateMemberRole(TEAM, member._id, 'coordinator', leader))).not.toMatch(/permission/i);
    expect(await past(TeamService.updateMemberRole(TEAM, member._id, 'leader', member))).toMatch(/permission/i);
    expect(await past(TeamService.removeTeamMember(TEAM, member._id, otherLeader))).toMatch(/permission/i);
  });
});
