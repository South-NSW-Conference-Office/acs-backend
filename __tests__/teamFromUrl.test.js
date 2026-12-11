// The team being authorized came from a value the caller sends, not from the
// resource being acted on:
//
// - authorizeWithTeam read `X-Team-Id || :teamId || body.teamId`. A plain member
//   of team A sent `X-Team-Id: A` on GET /api/teams/B/members and read team B's
//   members (another union), and a leader deleted team B's banner the same way.
// - requireServicePermission checked body.teamId when present, so a leader of
//   team A edited and deleted any service by adding "teamId": A to the body.
//
// Both now check the team in the URL, or the team that owns the service in the
// URL. The middleware is the real code; models are in memory.

jest.mock('../models/Service', () => require('./helpers/fakeModel').fakeModel());
jest.mock('../models/Team', () => require('./helpers/fakeModel').fakeModel());

const Service = require('../models/Service');
const Team = require('../models/Team');
const { authorizeWithTeam } = require('../middleware/auth');
const { requireServicePermission } = require('../middleware/serviceAuth');

const TEAM_A = 'a'.repeat(24);
const TEAM_B = 'b'.repeat(24);
const SERVICE_B = 'c'.repeat(24);

Team.reset([
  { _id: TEAM_A, hierarchyPath: 'uA/cA/chA/team_a', isActive: true },
  { _id: TEAM_B, hierarchyPath: 'uB/cB/chB/team_b', isActive: true },
]);
Service.reset([{ _id: SERVICE_B, teamId: TEAM_B }]);

const LEADER_PERMISSIONS = ['teams.read', 'teams.update', 'teams.manage', 'teams.manage_members'];

// A leader (or plain member) of team A only, with no org-level role.
function memberOfA(role = 'leader') {
  return {
    _id: 'user-a',
    unionAssignments: [],
    conferenceAssignments: [],
    churchAssignments: [],
    teamAssignments: [{ teamId: TEAM_A, role, status: 'active', permissions: [] }],
    getPermissionsForTeam: async (teamId) =>
      String(teamId) === TEAM_A
        ? { teamRole: role, permissions: role === 'leader' ? LEADER_PERMISSIONS : ['teams.read'] }
        : { role: null, permissions: [] },
  };
}

async function run(middleware, req) {
  let status = null;
  const res = {
    status(code) {
      status = code;
      return this;
    },
    json() {
      return this;
    },
  };
  let allowed = false;
  await middleware({ headers: {}, params: {}, body: {}, ...req }, res, () => {
    allowed = true;
  });
  return { allowed, status };
}

describe('authorizeWithTeam checks the team in the URL', () => {
  it('ignores an X-Team-Id header naming the caller’s own team', async () => {
    const read = await run(authorizeWithTeam('teams.read'), {
      user: memberOfA('member'),
      params: { teamId: TEAM_B },
      headers: { 'x-team-id': TEAM_A },
    });
    expect(read).toEqual({ allowed: false, status: 403 });

    const removeBanner = await run(authorizeWithTeam('teams.manage'), {
      user: memberOfA('leader'),
      params: { teamId: TEAM_B },
      headers: { 'x-team-id': TEAM_A },
      body: { teamId: TEAM_A },
    });
    expect(removeBanner).toEqual({ allowed: false, status: 403 });
  });

  it('still lets a leader act on their own team, header or not', async () => {
    const own = await run(authorizeWithTeam('teams.manage'), {
      user: memberOfA('leader'),
      params: { teamId: TEAM_A },
      headers: { 'x-team-id': TEAM_A },
    });
    expect(own.allowed).toBe(true);
  });
});

describe('requireServicePermission checks the team that owns the service', () => {
  it('ignores a body teamId naming the caller’s own team', async () => {
    for (const permission of ['services.update', 'services.delete']) {
      const result = await run(requireServicePermission(permission), {
        user: memberOfA('leader'),
        params: { id: SERVICE_B },
        body: { teamId: TEAM_A, name: 'defaced' },
      });
      expect(result).toEqual({ allowed: false, status: 403 });
    }
  });

  it('lets a leader create a service for their own team, not another', async () => {
    const own = await run(requireServicePermission('services.create'), {
      user: memberOfA('leader'),
      body: { teamId: TEAM_A, name: 'New' },
    });
    expect(own.allowed).toBe(true);

    const other = await run(requireServicePermission('services.create'), {
      user: memberOfA('leader'),
      body: { teamId: TEAM_B, name: 'Planted' },
    });
    expect(other).toEqual({ allowed: false, status: 403 });
  });
});
