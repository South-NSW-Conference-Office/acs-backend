const express = require('express');
const request = require('supertest');

// The Volunteer Opportunities page scoped everyone but a super admin by
// `user.organizations`, a field the User schema no longer has:
//
//   - the list returned [] for them,
//   - edit and delete read `opportunity.organization`, which VolunteerRole does
//     not have either, and answered 500,
//   - create and the service picker only looked at team memberships, so a
//     church admin, who holds the role through churchAssignments, got 403 and
//     an empty picker.
//
// An opportunity belongs to a service, and a service to a team. A church admin
// manages the opportunities of the services in their own church and no other,
// the same rule the services pages use (middleware/serviceAuth.js).
//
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

jest.mock('../models/Team', () =>
  require('./helpers/fakeModel').fakeModel()
);
jest.mock('../models/Service', () =>
  require('./helpers/fakeModel').fakeModel()
);
jest.mock('../models/VolunteerRole', () =>
  require('./helpers/fakeModel').fakeModel()
);

const Team = require('../models/Team');
const Service = require('../models/Service');
const VolunteerRole = require('../models/VolunteerRole');
const hierarchicalAuthService = require('../services/hierarchicalAuthService');
const router = require('../routes/admin-volunteer-opportunities');

const app = express();
app.use(express.json());
app.use('/api/admin/volunteer-opportunities', router);

VolunteerRole.refs.service = Service;

const ID = {
  ownService: 'a00000000000000000000001',
  otherService: 'a00000000000000000000002',
  ownOpportunity: 'b00000000000000000000001',
  otherOpportunity: 'b00000000000000000000002',
};

const CHURCH_ADMIN_PATH = 'u1/c1/ch1';

const churchAdmin = {
  _id: 'church-admin',
  isSuperAdmin: false,
  teamAssignments: [],
  unionAssignments: [],
  conferenceAssignments: [],
  churchAssignments: [{ church: 'ch1', role: { name: 'church_admin' } }],
};
const superAdmin = { _id: 'super-admin', isSuperAdmin: true };

function opportunity(id, service, title) {
  return {
    _id: id,
    service,
    title,
    description: `${title} wanted`,
    status: 'open',
  };
}

beforeEach(() => {
  Team.reset([
    { _id: 'own-team', isActive: true, hierarchyPath: `${CHURCH_ADMIN_PATH}/t1` },
    { _id: 'other-team', isActive: true, hierarchyPath: 'u1/c1/ch2/t2' },
  ]);
  Service.reset([
    { _id: ID.ownService, name: 'Pantry', type: 'food', teamId: 'own-team', churchId: 'ch1', status: 'active' },
    { _id: ID.otherService, name: 'Shed', type: 'repair', teamId: 'other-team', churchId: 'ch2', status: 'active' },
  ]);
  VolunteerRole.reset([
    opportunity(ID.ownOpportunity, ID.ownService, 'Driver'),
    opportunity(ID.otherOpportunity, ID.otherService, 'Carpenter'),
  ]);

  jest
    .spyOn(hierarchicalAuthService, 'getUserHierarchyPath')
    .mockImplementation(async (user) =>
      user === churchAdmin ? CHURCH_ADMIN_PATH : null
    );
  jest
    .spyOn(hierarchicalAuthService, 'canUserActOnChildLevel')
    .mockImplementation(
      async (user, teamPath) =>
        user === churchAdmin && teamPath.startsWith(`${CHURCH_ADMIN_PATH}/`)
    );
});

afterEach(() => jest.restoreAllMocks());

const titles = (body) => body.map((o) => o.title).sort();
const update = (title, serviceId) => ({
  title,
  description: 'Updated',
  serviceId,
});

describe('a church admin on the Volunteer Opportunities page', () => {
  beforeEach(() => {
    mockCaller = churchAdmin;
  });

  it('lists the opportunities of services in their church', async () => {
    const res = await request(app).get('/api/admin/volunteer-opportunities');

    expect(res.status).toBe(200);
    expect(titles(res.body)).toEqual(['Driver']);
    expect(res.body[0].service).toEqual(
      expect.objectContaining({ name: 'Pantry', type: 'food' })
    );
  });

  it('is offered the services in their church', async () => {
    const res = await request(app).get(
      '/api/admin/volunteer-opportunities/services'
    );

    expect(res.status).toBe(200);
    expect(res.body.map((s) => s.name)).toEqual(['Pantry']);
  });

  it('can open one in their church, not another', async () => {
    // GET /:id checked nothing, so any admin read another union's private drafts.
    const own = await request(app).get(
      `/api/admin/volunteer-opportunities/${ID.ownOpportunity}`
    );
    const other = await request(app).get(
      `/api/admin/volunteer-opportunities/${ID.otherOpportunity}`
    );

    expect(own.status).toBe(200);
    expect(own.body.title).toBe('Driver');
    expect(other.status).toBe(403);
  });

  it('can create one for a service in their church, not another', async () => {
    const own = await request(app)
      .post('/api/admin/volunteer-opportunities')
      .send(update('Cook', ID.ownService));
    const other = await request(app)
      .post('/api/admin/volunteer-opportunities')
      .send(update('Cook', ID.otherService));

    expect(own.status).toBe(201);
    expect(other.status).toBe(403);
    expect(VolunteerRole.docs.filter((o) => o.title === 'Cook')).toHaveLength(1);
  });

  it('can edit one in their church, not another', async () => {
    const own = await request(app)
      .put(`/api/admin/volunteer-opportunities/${ID.ownOpportunity}`)
      .send(update('Head driver', ID.ownService));
    const other = await request(app)
      .put(`/api/admin/volunteer-opportunities/${ID.otherOpportunity}`)
      .send(update('Head carpenter', ID.otherService));

    expect(own.status).toBe(200);
    expect(own.body.title).toBe('Head driver');
    expect(other.status).toBe(403);
    expect(titles(VolunteerRole.docs)).toEqual(['Carpenter', 'Head driver']);
  });

  it('can delete one in their church, not another', async () => {
    const own = await request(app).delete(
      `/api/admin/volunteer-opportunities/${ID.ownOpportunity}`
    );
    const other = await request(app).delete(
      `/api/admin/volunteer-opportunities/${ID.otherOpportunity}`
    );

    expect(own.status).toBe(200);
    expect(other.status).toBe(403);
    expect(titles(VolunteerRole.docs)).toEqual(['Carpenter']);
  });
});

describe('a super admin on the Volunteer Opportunities page', () => {
  beforeEach(() => {
    mockCaller = superAdmin;
  });

  it('lists every opportunity', async () => {
    const res = await request(app).get('/api/admin/volunteer-opportunities');

    expect(res.status).toBe(200);
    expect(titles(res.body)).toEqual(['Carpenter', 'Driver']);
  });

  it('can narrow the list to one service', async () => {
    const res = await request(app).get(
      `/api/admin/volunteer-opportunities?serviceId=${ID.otherService}`
    );

    expect(titles(res.body)).toEqual(['Carpenter']);
  });
});
