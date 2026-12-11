// GET /api/users must list exactly the users GET /api/users/:id would show.
//
// secureQueryBuilder.buildUserQuery listed anyone with a church role or team
// membership in the caller's churches, whatever else they held: a church admin
// read a super admin, another union's admin and the conference admin above them,
// with all their roles, while GET /api/users/:id (canActOnUser 'read') refused
// all three. It also left out conference and union admins that the caller may
// read. Which rows a list shows is a judgement no lint rule can see.
//
// The real query builder and authorization run over in-memory models.

jest.mock('../models/Union', () => require('./helpers/fakeModel').fakeModel());
jest.mock('../models/Conference', () => require('./helpers/fakeModel').fakeModel());
jest.mock('../models/Church', () => require('./helpers/fakeModel').fakeModel());
jest.mock('../models/Team', () => require('./helpers/fakeModel').fakeModel());
jest.mock('../models/Role', () => require('./helpers/fakeModel').fakeModel());
jest.mock('../models/User', () => require('./helpers/fakeModel').fakeModel());

const Union = require('../models/Union');
const Conference = require('../models/Conference');
const Church = require('../models/Church');
const Team = require('../models/Team');
const Role = require('../models/Role');
const User = require('../models/User');
const secureQueryBuilder = require('../utils/secureQueryBuilder');
const authorizationService = require('../services/authorizationService');

const id = (n) => n.toString(16).padStart(24, '0');
const [uA, uB, cA1, cB1, chA1x, chA1y, chB1x, tA1x] = [1, 2, 11, 21, 111, 112, 211, 1111].map(id);

Union.reset([
  { _id: uA, hierarchyPath: uA, isActive: true },
  { _id: uB, hierarchyPath: uB, isActive: true },
]);
Conference.reset([
  { _id: cA1, hierarchyPath: `${uA}/${cA1}`, isActive: true },
  { _id: cB1, hierarchyPath: `${uB}/${cB1}`, isActive: true },
]);
Church.reset([
  { _id: chA1x, hierarchyPath: `${uA}/${cA1}/${chA1x}`, isActive: true },
  { _id: chA1y, hierarchyPath: `${uA}/${cA1}/${chA1y}`, isActive: true },
  { _id: chB1x, hierarchyPath: `${uB}/${cB1}/${chB1x}`, isActive: true },
]);
Team.reset([{ _id: tA1x, churchId: chA1x, hierarchyPath: `${uA}/${cA1}/${chA1x}/team_${tA1x}`, isActive: true }]);

const ROLES = {
  union_admin: { _id: 'r-u', name: 'union_admin', hierarchyLevel: 0, canManage: [1, 2, 3, 4], permissions: ['users.manage:subordinate'] },
  conference_admin: { _id: 'r-c', name: 'conference_admin', hierarchyLevel: 1, canManage: [2, 3, 4], permissions: ['users.manage:subordinate'] },
  church_admin: { _id: 'r-ch', name: 'church_admin', hierarchyLevel: 2, canManage: [3, 4], permissions: ['users.manage:own'] },
  church_viewer: { _id: 'r-cv', name: 'church_viewer', hierarchyLevel: 2, canManage: [], permissions: [] },
};
Role.reset(Object.values(ROLES));

// Stored as MongoDB holds them: ids only. findUsersForAuthority populates them.
User.refs = {
  'unionAssignments.role': Role,
  'conferenceAssignments.role': Role,
  'churchAssignments.role': Role,
  'unionAssignments.union': Union,
  'conferenceAssignments.conference': Conference,
  'churchAssignments.church': Church,
  'teamAssignments.teamId': Team,
};
let next = 900;
const stored = (email, { union = [], conference = [], church = [], teams = [], ...extra } = {}) => ({
  _id: id((next += 1)),
  email,
  unionAssignments: union.map(([at, role]) => ({ union: at, role: ROLES[role]._id })),
  conferenceAssignments: conference.map(([at, role]) => ({ conference: at, role: ROLES[role]._id })),
  churchAssignments: church.map(([at, role]) => ({ church: at, role: ROLES[role]._id })),
  teamAssignments: teams.map(([teamId, status]) => ({ teamId, role: 'member', status })),
  ...extra,
});

const people = [
  stored('viewer-a1x', { church: [[chA1x, 'church_viewer']] }),
  stored('member-a1x', { teams: [[tA1x, 'active']] }),
  stored('conf-a1', { conference: [[cA1, 'conference_admin']] }),
  // Each holds a role in church A1x and something the church admin may not read.
  stored('super-in-a1x', { isSuperAdmin: true, church: [[chA1x, 'church_viewer']] }),
  stored('union-b-in-team-a1x', { union: [[uB, 'union_admin']], teams: [[tA1x, 'active']] }),
  stored('conf-a1-also-viewer', { conference: [[cA1, 'conference_admin']], church: [[chA1x, 'church_viewer']] }),
  stored('church-a1y', { church: [[chA1y, 'church_admin']] }),
  // Only invited to team A1x: an invitation places no one.
  stored('invited-to-a1x', { church: [[chB1x, 'church_admin']], teams: [[tA1x, 'pending']] }),
];
User.reset(people);

// Signed-in callers, populated as authenticateToken loads them.
const caller = (role, entity, key) => ({
  _id: `caller-${role}`,
  unionAssignments: [],
  conferenceAssignments: [],
  churchAssignments: [],
  teamAssignments: [],
  [`${key}Assignments`]: [{ [key]: entity, role: ROLES[role] }],
});
const churchAdminA1x = caller('church_admin', Church.docs[0], 'church');
const unionAdminA = caller('union_admin', Union.docs[0], 'union');

const listed = async (who) => {
  const query = await secureQueryBuilder.buildUserQuery(who, {}, { includeOwnData: false });
  return (await User.find(query)).map((user) => user.email).sort();
};
const readable = async (who) => {
  const all = await authorizationService.findUsersForAuthority({});
  return all
    .filter((user) => authorizationService.canActOnUser(who, user, 'read'))
    .map((user) => user.email)
    .sort();
};

describe('the user list shows what the single read shows', () => {
  it('a church admin lists their church, and nobody above or elsewhere', async () => {
    expect(await listed(churchAdminA1x)).toEqual(['member-a1x', 'viewer-a1x']);
    expect(await listed(churchAdminA1x)).toEqual(await readable(churchAdminA1x));
  });

  it('a union admin lists the conference admins of their union too', async () => {
    const got = await listed(unionAdminA);
    expect(got).toEqual(expect.arrayContaining(['conf-a1', 'conf-a1-also-viewer', 'church-a1y']));
    expect(got).not.toContain('super-in-a1x');
    expect(got).not.toContain('union-b-in-team-a1x');
    expect(got).toEqual(await readable(unionAdminA));
  });

  it('a search narrows the list, not widens it', async () => {
    const query = await secureQueryBuilder.buildUserQuery(
      churchAdminA1x,
      secureQueryBuilder.buildSearchConditions('viewer', ['email']),
      { includeOwnData: false }
    );
    expect((await User.find(query)).map((user) => user.email)).toEqual(['viewer-a1x']);
  });
});
