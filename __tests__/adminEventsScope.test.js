const express = require('express');
const request = require('supertest');

// The admin Events page scoped everyone but a super admin by "the churches of the
// caller's team assignments": every row, whatever its status, team role or team.
//
//   - GET /:id checked nothing, so any admin read another union's events,
//   - ?serviceId= replaced the church filter instead of narrowing it,
//   - a pending invitation as a plain member of one team in another union let an
//     admin create, edit and delete events on every service of that church,
//   - and a church's own admin, who sits in no team, was refused.
//
// An event belongs to a service and a service to a team, so the rule is the one
// volunteer opportunities use: canManageServiceItems (middleware/serviceAuth.js).
// Which teams sit inside the admin's church is hierarchicalAuthService's
// question, covered by its own tests; here it is a path-prefix stand-in.

let mockCaller;

jest.mock('../middleware/auth', () => ({
  authenticateToken: (req, res, next) => {
    req.user = mockCaller;
    next();
  },
  authorize: () => (req, res, next) => next(),
}));

jest.mock('../models/Team', () => require('./helpers/fakeModel').fakeModel());
jest.mock('../models/Service', () => require('./helpers/fakeModel').fakeModel());
jest.mock('../models/ServiceEvent', () =>
  require('./helpers/fakeModel').fakeModel()
);

const Team = require('../models/Team');
const Service = require('../models/Service');
const ServiceEvent = require('../models/ServiceEvent');
const hierarchicalAuthService = require('../services/hierarchicalAuthService');
const router = require('../routes/admin-events');

const app = express();
app.use(express.json());
app.use('/api/admin/events', router);

ServiceEvent.refs.service = Service;

const ID = {
  ownTeam: 'c00000000000000000000001',
  otherTeam: 'c00000000000000000000002',
  ownService: 'a00000000000000000000001',
  otherService: 'a00000000000000000000002',
  ownEvent: 'b00000000000000000000001',
  otherEvent: 'b00000000000000000000002',
};

const CHURCH_ADMIN_PATH = 'u1/c1/ch1';

// A church admin of ch1 who sits in no team, then the same admin holding a
// pending, and an active plain-member, row in the other church's team.
const churchAdmin = (teamAssignments = []) => ({
  _id: 'church-admin',
  isSuperAdmin: false,
  teamAssignments,
  unionAssignments: [],
  conferenceAssignments: [],
  churchAssignments: [{ church: 'ch1', role: { name: 'church_admin' } }],
});
const superAdmin = { _id: 'super-admin', isSuperAdmin: true };

const when = {
  start: '2027-01-10T09:00:00.000Z',
  end: '2027-01-10T11:00:00.000Z',
};
const event = (_id, service, name) => ({ _id, service, name, ...when });
const body = (name, serviceId) => ({ name, serviceId, ...when });
const names = (res) => res.body.map((e) => e.name).sort();

beforeEach(() => {
  Team.reset([
    { _id: ID.ownTeam, isActive: true, hierarchyPath: `${CHURCH_ADMIN_PATH}/t1` },
    { _id: ID.otherTeam, isActive: true, hierarchyPath: 'u2/c2/ch2/t2' },
  ]);
  Service.reset([
    { _id: ID.ownService, name: 'Pantry', teamId: ID.ownTeam, churchId: 'ch1', status: 'active' },
    { _id: ID.otherService, name: 'Shed', teamId: ID.otherTeam, churchId: 'ch2', status: 'active' },
  ]);
  ServiceEvent.reset([
    event(ID.ownEvent, ID.ownService, 'Food drive'),
    event(ID.otherEvent, ID.otherService, 'Planning night'),
  ]);

  jest
    .spyOn(hierarchicalAuthService, 'getUserHierarchyPath')
    .mockImplementation(async (user) =>
      user.churchAssignments ? CHURCH_ADMIN_PATH : null
    );
  jest
    .spyOn(hierarchicalAuthService, 'canUserActOnChildLevel')
    .mockImplementation(
      async (user, teamPath) =>
        Boolean(user.churchAssignments) &&
        teamPath.startsWith(`${CHURCH_ADMIN_PATH}/`)
    );
});

afterEach(() => jest.restoreAllMocks());

describe('a church admin who sits in no team', () => {
  beforeEach(() => {
    mockCaller = churchAdmin();
  });

  it('lists the events of their church, and ?serviceId= only narrows that', async () => {
    const all = await request(app).get('/api/admin/events');
    const other = await request(app).get(
      `/api/admin/events?serviceId=${ID.otherService}`
    );

    expect(all.status).toBe(200);
    expect(names(all)).toEqual(['Food drive']);
    expect(other.status).toBe(200);
    expect(other.body).toEqual([]);
  });

  it('opens an event of their church, not another', async () => {
    const own = await request(app).get(`/api/admin/events/${ID.ownEvent}`);
    const other = await request(app).get(`/api/admin/events/${ID.otherEvent}`);

    expect(own.status).toBe(200);
    expect(own.body.name).toBe('Food drive');
    expect(other.status).toBe(403);
  });

  it('creates, edits and deletes events in their church', async () => {
    const created = await request(app)
      .post('/api/admin/events')
      .send(body('Soup night', ID.ownService));
    const edited = await request(app)
      .put(`/api/admin/events/${ID.ownEvent}`)
      .send(body('Winter food drive', ID.ownService));
    const deleted = await request(app).delete(
      `/api/admin/events/${created.body._id}`
    );

    expect([created.status, edited.status, deleted.status]).toEqual([201, 200, 200]);
    expect(ServiceEvent.docs.map((e) => e.name).sort()).toEqual([
      'Planning night',
      'Winter food drive',
    ]);
  });
});

describe('a team row in another church opens nothing there', () => {
  it.each([
    ['a pending invitation', { role: 'member', status: 'pending' }],
    ['an active plain membership', { role: 'member', status: 'active' }],
  ])('%s', async (label, row) => {
    // authenticateToken populates teamId, church included.
    const team = { _id: ID.otherTeam, churchId: { _id: 'ch2' } };
    mockCaller = churchAdmin([{ teamId: team, ...row }]);

    const created = await request(app)
      .post('/api/admin/events')
      .send(body('Planted', ID.otherService));
    const edited = await request(app)
      .put(`/api/admin/events/${ID.otherEvent}`)
      .send(body('Defaced', ID.otherService));
    const deleted = await request(app).delete(
      `/api/admin/events/${ID.otherEvent}`
    );

    expect([created.status, edited.status, deleted.status]).toEqual([403, 403, 403]);
    expect(ServiceEvent.docs.map((e) => e.name).sort()).toEqual([
      'Food drive',
      'Planning night',
    ]);
  });
});

describe('a super admin', () => {
  beforeEach(() => {
    mockCaller = superAdmin;
  });

  it('lists every event and can narrow to one service', async () => {
    const all = await request(app).get('/api/admin/events');
    const one = await request(app).get(
      `/api/admin/events?serviceId=${ID.otherService}`
    );

    expect(names(all)).toEqual(['Food drive', 'Planning night']);
    expect(names(one)).toEqual(['Planning night']);
  });
});
