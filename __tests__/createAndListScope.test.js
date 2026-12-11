const express = require('express');
const request = require('supertest');

// Two holes of one shape: the check looked at the caller's level, never at where
// the request lands.
//
// - Creating: authorizeHierarchical('create') compared levels only, so a
//   conference A1 admin created churches in conference A2 and in union B, and a
//   union A admin created conferences under union B.
// - Listing: GET /api/churches filtered only when the level was above 1, and
//   GET /api/conferences only when the user had a hierarchy path. A conference
//   admin listed every church, and a signed-in user with no role listed every
//   conference and church. /teams/church/:churchId named its church :churchId,
//   which authorizeHierarchical did not read, so anyone read any church's teams.
//
// The real routes and authorization run over in-memory models; sign-in is
// stubbed to set the caller. Reaching the audit log means a create was allowed.

let mockCaller;

jest.mock('../middleware/auth', () => ({
  authenticateToken: (req, res, next) => {
    req.user = mockCaller;
    next();
  },
  authorize: () => (req, res, next) => next(),
  authorizeWithTeam: () => (req, res, next) => next(),
  requireSuperAdmin: (req, res, next) => next(),
}));
jest.mock('../middleware/auditLog', () => ({
  auditLogMiddleware: (action) => (req, res) => res.status(299).json({ reached: action }),
}));
jest.mock('../models/Union', () => require('./helpers/fakeModel').fakeModel());
jest.mock('../models/Conference', () => require('./helpers/fakeModel').fakeModel());
jest.mock('../models/Church', () => require('./helpers/fakeModel').fakeModel());
jest.mock('../models/Team', () => require('./helpers/fakeModel').fakeModel());

const Union = require('../models/Union');
const Conference = require('../models/Conference');
const Church = require('../models/Church');
const Team = require('../models/Team');

const id = (n) => n.toString(16).padStart(24, '0');
const uA = id(1);
const uB = id(2);
const cA1 = id(11);
const cA2 = id(12);
const cB1 = id(21);
const chA1 = id(111);
const chA2 = id(121);
const chB1 = id(211);
const tA1 = id(1111);
const tB1 = id(2111);

Union.reset([
  { _id: uA, name: 'Union A', hierarchyPath: uA, isActive: true },
  { _id: uB, name: 'Union B', hierarchyPath: uB, isActive: true },
]);
Conference.reset([
  { _id: cA1, name: 'Conf A1', unionId: uA, hierarchyPath: `${uA}/${cA1}`, isActive: true },
  { _id: cA2, name: 'Conf A2', unionId: uA, hierarchyPath: `${uA}/${cA2}`, isActive: true },
  { _id: cB1, name: 'Conf B1', unionId: uB, hierarchyPath: `${uB}/${cB1}`, isActive: true },
]);
Church.reset([
  { _id: chA1, name: 'Church A1', conferenceId: cA1, hierarchyPath: `${uA}/${cA1}/${chA1}`, hierarchyLevel: 2, isActive: true },
  { _id: chA2, name: 'Church A2', conferenceId: cA2, hierarchyPath: `${uA}/${cA2}/${chA2}`, hierarchyLevel: 2, isActive: true },
  { _id: chB1, name: 'Church B1', conferenceId: cB1, hierarchyPath: `${uB}/${cB1}/${chB1}`, hierarchyLevel: 2, isActive: true },
]);
Team.reset([
  { _id: tA1, name: 'Team A1', churchId: chA1, hierarchyPath: `${uA}/${cA1}/${chA1}/team_${tA1}`, isActive: true },
  { _id: tB1, name: 'Team B1', churchId: chB1, hierarchyPath: `${uB}/${cB1}/${chB1}/team_${tB1}`, isActive: true },
]);
Team.getTeamsByChurch = async (churchId) => Team.docs.filter((team) => team.churchId === churchId);

const UNION_ADMIN = { _id: 'r-u', name: 'union_admin', hierarchyLevel: 0, canManage: [1, 2, 3, 4], permissions: ['unions.update:own', 'conferences.create:subordinate'] };
const CONFERENCE_ADMIN = { _id: 'r-c', name: 'conference_admin', hierarchyLevel: 1, canManage: [2, 3, 4], permissions: ['churches.create:subordinate', 'conferences.update:own'] };

const base = { unionAssignments: [], conferenceAssignments: [], churchAssignments: [], teamAssignments: [] };
const CALLERS = {
  superAdmin: { ...base, _id: 'sa', isSuperAdmin: true },
  unionAdminA: { ...base, _id: 'ua', unionAssignments: [{ role: UNION_ADMIN, union: { _id: uA, hierarchyPath: uA } }] },
  confAdminA1: {
    ...base,
    _id: 'ca',
    conferenceAssignments: [{ role: CONFERENCE_ADMIN, conference: { _id: cA1, hierarchyPath: `${uA}/${cA1}` } }],
  },
  teamLeaderA1: { ...base, _id: 'tl', teamAssignments: [{ teamId: { _id: tA1, churchId: chA1 }, role: 'leader', status: 'active' }] },
  nobody: { ...base, _id: 'nobody' },
};

const app = express();
app.use(express.json());
app.use('/api/churches', require('../routes/churches'));
app.use('/api/conferences', require('../routes/conferences'));
app.use('/api/teams', require('../routes/teams'));

const as = (caller) => {
  mockCaller = CALLERS[caller];
  return request(app);
};
const names = (res) => (res.body.data || []).map((row) => row.name).sort();

describe('create checks where the new entity goes', () => {
  it('a conference admin creates a church in its own conference only', async () => {
    expect((await as('confAdminA1').post('/api/churches').send({ name: 'Own', conferenceId: cA1 })).status).toBe(299);
    expect((await as('confAdminA1').post('/api/churches').send({ name: 'Sibling', conferenceId: cA2 })).status).toBe(403);
    expect((await as('confAdminA1').post('/api/churches').send({ name: 'Other union', conferenceId: cB1 })).status).toBe(403);
  });

  it('a union admin creates a conference in its own union only', async () => {
    expect((await as('unionAdminA').post('/api/conferences').send({ name: 'Own', unionId: uA })).status).toBe(299);
    expect((await as('unionAdminA').post('/api/conferences').send({ name: 'Planted', unionId: uB })).status).toBe(403);
  });

  it('a super admin creates anywhere', async () => {
    expect((await as('superAdmin').post('/api/conferences').send({ name: 'Any', unionId: uB })).status).toBe(299);
  });
});

describe('admin lists show only the caller’s branch', () => {
  it('GET /api/churches', async () => {
    expect(names(await as('superAdmin').get('/api/churches'))).toEqual(['Church A1', 'Church A2', 'Church B1']);
    expect(names(await as('unionAdminA').get('/api/churches'))).toEqual(['Church A1', 'Church A2']);
    expect(names(await as('confAdminA1').get('/api/churches?includeInactive=true'))).toEqual(['Church A1']);
    // The team form needs the church its team is in.
    expect(names(await as('teamLeaderA1').get('/api/churches?limit=100'))).toEqual(['Church A1']);
    expect(names(await as('nobody').get('/api/churches?includeInactive=true'))).toEqual([]);
  });

  it('GET /api/conferences', async () => {
    expect(names(await as('superAdmin').get('/api/conferences'))).toEqual(['Conf A1', 'Conf A2', 'Conf B1']);
    expect(names(await as('unionAdminA').get('/api/conferences'))).toEqual(['Conf A1', 'Conf A2']);
    expect(names(await as('confAdminA1').get('/api/conferences'))).toEqual(['Conf A1']);
    expect(names(await as('nobody').get('/api/conferences?includeInactive=true'))).toEqual([]);
  });

  it('GET /api/teams/church/:churchId checks the church in the URL', async () => {
    expect((await as('nobody').get(`/api/teams/church/${chB1}`)).status).toBe(403);
    expect((await as('confAdminA1').get(`/api/teams/church/${chB1}`)).status).toBe(403);
    const own = await as('confAdminA1').get(`/api/teams/church/${chA1}`);
    expect(own.status).toBe(200);
    expect(names(own)).toEqual(['Team A1']);
  });
});
