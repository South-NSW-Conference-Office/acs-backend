// Team roles, and who counts as a team's member. The one home of both: the User
// schema, the validators and the team and assignment routes read them here
// (acs/team-roles-one-list, acs/team-row-elem-match).

// The roles a team membership can hold. The admin panel offers leader,
// communications (shown as "Herald") and member. The User schema allowed only
// leader, coordinator and member, so adding a herald failed validation.
const TEAM_ROLES = ['leader', 'coordinator', 'communications', 'member'];

// Who may hand out which role: a team leader gives none above their own.
const TEAM_ROLE_RANK = { member: 1, communications: 2, coordinator: 2, leader: 3 };

// The roles that manage their own team's services (middleware/serviceAuth.js).
// They read their team like any member and change nothing else in it.
const SERVICE_TEAM_ROLES = ['leader', 'coordinator', 'communications'];

// A User filter for the active members of `teamId`, holding `role` if given.
// One $elemMatch, so every condition holds on the same row: a pending invitation
// is not a member, and leading another team does not make a plain member of this
// one its leader.
const activeMembersOf = (teamId, role) => ({
  teamAssignments: {
    $elemMatch: { teamId, status: 'active', ...(role ? { role } : {}) },
  },
});

module.exports = { TEAM_ROLES, TEAM_ROLE_RANK, SERVICE_TEAM_ROLES, activeMembersOf };
