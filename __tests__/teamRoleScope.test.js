const express = require('express');
const request = require('supertest');

// A team role is about one team, and only an active membership counts.
//
// - /api/assignments asked only whether the caller had any team assignment, of
//   any status, in the team's church. A pending invitee made themselves the
//   team's active leader. (getOrganizationalScope threw for anyone in an active
//   team, which is the only reason active members got a 403.)
// - getPermissionsForTeam ignored the status, so a pending invitee held the
//   permissions of the role they were invited to.
// - authorize() took the first active team role as the user's global role: a
//   leader's "teams.manage" passed authorize('teams.manage') on the system-wide
//   team-type catalogue, and a church admin who also sat in a team as a plain
//   member lost every church-admin permission.
// - /api/assignments never asked whether the caller may put this USER in the
//   team: a leader made anyone in the system an active member, and a church
//   admin adopted any role-less account by adding it to a team.
//
// The real routes, services and middleware run over in-memory models; sign-in
// is stubbed to set the caller.

let mockCaller;

jest.mock('../middleware/auth', () => ({
  ...jest.requireActual('../middleware/auth'),
  authenticateToken: (req, res, next) => {
    req.user = mockCaller;
    next();
  },
}));
jest.mock('../models/Team', () => {
  const { fakeModel } = require('./helpers/fakeModel');
  // chA and chB below, so Team.findById(...).populate('churchId') resolves them.
  const churches = fakeModel([{ _id: '0'.repeat(21) + '064' }, { _id: '0'.repeat(21) + '0c8' }]);
  return fakeModel([], { churchId: churches });
});
jest.mock('../models/User', () => {
  const model = require('./helpers/fakeModel').fakeModel();
  // The real helpers, run on the in-memory documents.
  model.realMethods = jest.requireActual('../models/User').schema.methods;
  return model;
});
jest.mock('../models/TeamType', () => require('./helpers/fakeModel').fakeModel());

const Team = require('../models/Team');
const User = require('../models/User');
const { authorize } = require('../middleware/auth');

// findUserForAuthority populates the teams a user holds, as mongoose would.
User.refs['teamAssignments.teamId'] = Team;

const id = (n) => n.toString(16).padStart(24, '0');
const chA = id(100);
const chB = id(200);
const TEAM_A = id(1);
const TEAM_A2 = id(2);
const TEAM_B = id(3);

Team.reset([
  { _id: TEAM_A, name: 'A', churchId: chA, hierarchyPath: `uA/cA/${chA}/team_${TEAM_A}`, isActive: true },
  { _id: TEAM_A2, name: 'A2', churchId: chA, hierarchyPath: `uA/cA/${chA}/team_${TEAM_A2}`, isActive: true },
  { _id: TEAM_B, name: 'B', churchId: chB, hierarchyPath: `uB/cB/${chB}/team_${TEAM_B}`, isActive: true },
]);

const CHURCH_ADMIN = {
  _id: 'r-ch',
  name: 'church_admin',
  hierarchyLevel: 2,
  canManage: [3, 4],
  permissions: ['churches.read:own', 'churches.update:own', 'teams.create:own', 'teams.read:own', 'users.manage:own'],
};
const CHURCH_VIEWER = { _id: 'r-cv', name: 'church_viewer', hierarchyLevel: 2, canManage: [], permissions: [] };

// A user document with the real User helpers and a no-op populate.
function person(_id, { teams = [], church, churchRole = CHURCH_ADMIN, superAdmin = false } = {}) {
  const doc = {
    _id,
    isSuperAdmin: superAdmin,
    unionAssignments: [],
    conferenceAssignments: [],
    churchAssignments: church
      ? [{ role: churchRole, church: { _id: church, hierarchyPath: `uA/cA/${church}` } }]
      : [],
    // Populated, as authenticateToken loads them.
    teamAssignments: teams.map(([teamId, role, status]) => ({
      teamId: { ...Team.docs.find((team) => team._id === teamId), churchId: { _id: Team.docs.find((team) => team._id === teamId).churchId } },
      role,
      status,
      permissions: [],
    })),
    populate: async () => doc,
  };
  for (const name of ['getPermissionsForTeam', 'getTeams', 'getOrganizationalScope']) {
    doc[name] = User.realMethods[name].bind(doc);
  }
  return doc;
}

const people = {
  invitee: person(id(901), { teams: [[TEAM_A, 'member', 'pending']] }),
  member: person(id(902), { teams: [[TEAM_A, 'member', 'active']] }),
  coordinator: person(id(903), { teams: [[TEAM_A, 'coordinator', 'active']] }),
  leader: person(id(904), { teams: [[TEAM_A, 'leader', 'active']] }),
  churchAdmin: person(id(905), { church: chA, teams: [[TEAM_A2, 'member', 'active']] }),
  superAdmin: person(id(906), { superAdmin: true }),
  // A member of church A, whom its leaders and its admin may put in its teams.
  target: person(id(907), { church: chA, churchRole: CHURCH_VIEWER }),
  // Neither belongs to church A.
  elsewhere: person(id(909), { church: chB, churchRole: CHURCH_VIEWER }),
  roleless: person(id(910)),
};
User.reset(Object.values(people));

const app = express();
app.use(express.json());
app.use('/api/assignments', require('../routes/assignments'));
app.use('/api/team-types', require('../routes/teamTypes'));

const as = (who) => {
  mockCaller = people[who];
  return request(app);
};
const assign = (who, teamId, role, userId = people[who]._id) =>
  as(who).post('/api/assignments/assign').send({ userId, teamId, role });

describe('only a team manager assigns, never above their own role', () => {
  it('a pending invitee cannot make themselves leader', async () => {
    expect((await assign('invitee', TEAM_A, 'leader')).status).toBe(403);
    expect(people.invitee.teamAssignments[0]).toMatchObject({ role: 'member', status: 'pending' });
  });

  it('an active member or coordinator cannot assign', async () => {
    expect((await assign('member', TEAM_A, 'leader')).status).toBe(403);
    expect((await assign('coordinator', TEAM_A, 'member', people.target._id)).status).toBe(403);
  });

  it('a leader assigns in their own team only', async () => {
    expect((await assign('leader', TEAM_A, 'member', people.target._id)).status).toBe(200);
    expect((await assign('leader', TEAM_B, 'member', people.target._id)).status).toBe(403);
    // A sibling team in the same church is not theirs either.
    expect((await assign('leader', TEAM_A2, 'member', people.target._id)).status).toBe(403);
  });

  it('a church admin assigns in any team of their church, a super admin anywhere', async () => {
    expect((await assign('churchAdmin', TEAM_A, 'leader', people.target._id)).status).toBe(200);
    expect((await assign('churchAdmin', TEAM_B, 'member', people.target._id)).status).toBe(403);
    expect((await assign('superAdmin', TEAM_B, 'leader', people.target._id)).status).toBe(200);
  });

  it('nobody puts a user from outside the team\'s church in it', async () => {
    for (const who of ['leader', 'churchAdmin']) {
      for (const stranger of ['elsewhere', 'roleless', 'superAdmin']) {
        expect((await assign(who, TEAM_A, 'member', people[stranger]._id)).status).toBe(403);
      }
    }
    expect(User.docs.find((doc) => doc._id === people.roleless._id).teamAssignments).toEqual([]);
  });

  it('the member list is for the team’s managers and its active members', async () => {
    expect((await as('invitee').get(`/api/assignments/team/${TEAM_A}/members`)).status).toBe(403);
    expect((await as('leader').get(`/api/assignments/team/${TEAM_B}/members`)).status).toBe(403);
  });
});

describe('team permissions need an active membership', () => {
  it('a pending invitee holds no team permissions', async () => {
    const pending = await people.invitee.getPermissionsForTeam(TEAM_A);
    expect(pending.permissions).toEqual([]);
    expect(pending.teamRole).toBeUndefined();

    const active = await people.leader.getPermissionsForTeam(TEAM_A);
    expect(active.teamRole).toBe('leader');
  });

  it('getOrganizationalScope counts active teams and does not throw', async () => {
    const team = (teamId) => ({ ...Team.docs.find((t) => t._id === teamId), churchId: { _id: chA } });
    const user = person(id(908));
    user.teamAssignments = [
      { teamId: team(TEAM_A), role: 'member', status: 'active' },
      { teamId: { ...team(TEAM_B), churchId: { _id: chB } }, role: 'member', status: 'pending' },
    ];
    const scope = await user.getOrganizationalScope();
    expect(scope.teams).toEqual([TEAM_A]);
    expect(scope.churches).toEqual([chA]);
  });
});

describe('a team role stays inside its team', () => {
  const allowed = async (who, permission) => {
    let passed = false;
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
    await authorize(permission)({ user: people[who] }, res, () => {
      passed = true;
    });
    return passed || status;
  };

  it('a leader keeps reading, but holds no team write permission outside the team', async () => {
    expect(await allowed('leader', 'teams.read')).toBe(true);
    expect(await allowed('leader', 'teams.manage')).toBe(403);
    expect(await allowed('leader', 'teams.delete')).toBe(403);
  });

  it('a church admin who is a plain member of a team keeps the church-admin role', async () => {
    expect(await allowed('churchAdmin', 'churches.update')).toBe(true);
    expect(await allowed('churchAdmin', 'users.update')).toBe(true);
  });

  it('a pending invitee has no role', async () => {
    expect(await allowed('invitee', 'teams.read')).toBe(403);
  });

  it('only a super admin adds to the team-type catalogue', async () => {
    expect((await as('leader').post('/api/team-types').send({ name: 'Planted' })).status).toBe(403);
    expect((await as('churchAdmin').post('/api/team-types/initialize')).status).toBe(403);
    expect((await as('superAdmin').post('/api/team-types').send({ name: 'Real' })).status).toBe(201);
  });
});

// POST /api/assignments/invite-to-team created an account for any text with no
// account behind it (no mail, no role, so only a super admin could clear it), and
// answered 403 for an address with an account out of reach but 200 for a new one:
// a team leader took addresses before their real admin could, and learned who has
// an account anywhere. An invitation now lands only on an account the inviter may
// add, and every well-formed address gets the same answer.
describe('a team invitation creates no account and tells nothing about who has one', () => {
  const invite = (who, email) =>
    as(who).post('/api/assignments/invite-to-team').send({ teamId: TEAM_A, email });
  const invitable = person(id(911), { church: chA, churchRole: CHURCH_VIEWER });
  const answer = (res) => ({ status: res.status, body: res.body });

  beforeAll(() => {
    invitable.email = 'invitable@church-a.invalid';
    people.elsewhere.email = 'elsewhere@church-b.invalid';
    User.docs.push(invitable);
  });

  it('refuses text that is not an email address, and creates nothing', async () => {
    const count = User.docs.length;
    expect((await invite('leader', '<b>not an email</b>')).status).toBe(400);
    // An operator would match whichever account sorts first.
    expect((await invite('leader', { $gt: '' })).status).toBe(400);
    expect(User.docs.length).toBe(count);
  });

  it('answers a new address, an account out of reach and one in reach alike', async () => {
    const count = User.docs.length;
    const fresh = await invite('leader', 'new.pastor@church-b.example');
    const outOfReach = await invite('leader', people.elsewhere.email);
    const inReach = await invite('leader', invitable.email);

    expect(answer(fresh)).toEqual(answer(outOfReach));
    expect(answer(inReach)).toEqual(answer(fresh));
    expect(fresh.status).toBe(200);
    expect(User.docs.length).toBe(count);
  });

  it('puts a pending row only on the account the leader may add', async () => {
    const rows = (userId) => User.docs.find((doc) => doc._id === userId).teamAssignments;
    expect(rows(invitable._id)).toEqual([expect.objectContaining({ teamId: TEAM_A, status: 'pending' })]);
    expect(rows(people.elsewhere._id)).toEqual([]);
  });
});
