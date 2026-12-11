const express = require('express');
const request = require('supertest');

// GET /api/admin/services/stories treated Story as if it had a teamId:
//
//   - it populated Story.teamId, which mongoose 7 refuses (the path is not in
//     the schema), so the list answered 500 for everyone;
//   - it "hid" stories from anyone but a super admin with
//     `{ teamId: { $exists: false } }`. No story has a teamId, so that filter
//     matches every story: once the populate stopped throwing, a church admin
//     would have seen every church's stories;
//   - the super admin's `organization` (team) filter matched nothing.
//
// A story belongs to a service, and a service to a team, so stories are scoped
// through the services the user may manage, as the services list is.

let mockCaller;

jest.mock('../middleware/auth', () => ({
  authenticateToken: (req, res, next) => {
    req.user = mockCaller;
    next();
  },
}));

jest.mock('../models/Team', () =>
  require('./helpers/fakeModel').fakeModel()
);
jest.mock('../models/Service', () =>
  require('./helpers/fakeModel').fakeModel()
);
jest.mock('../models/Story', () =>
  require('./helpers/fakeModel').fakeModel()
);
jest.mock('../models/ServiceEvent', () => ({}));
jest.mock('../models/VolunteerRole', () => ({}));

const Team = require('../models/Team');
const Service = require('../models/Service');
const Story = require('../models/Story');
const hierarchicalAuthService = require('../services/hierarchicalAuthService');
const router = require('../routes/admin-services');

const app = express();
app.use(express.json());
app.use('/api/admin/services', router);

Story.refs.service = Service;
Service.refs.teamId = Team;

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

beforeEach(() => {
  Team.reset([
    { _id: 'own-team', name: 'Pantry team', isActive: true, hierarchyPath: `${CHURCH_ADMIN_PATH}/t1` },
    { _id: 'other-team', name: 'Shed team', isActive: true, hierarchyPath: 'u1/c1/ch2/t2' },
  ]);
  Service.reset([
    { _id: 'own-service', name: 'Pantry', teamId: 'own-team' },
    { _id: 'other-service', name: 'Shed', teamId: 'other-team' },
  ]);
  Story.reset([
    { _id: 's1', title: 'Pantry story', service: 'own-service', status: 'published' },
    { _id: 's2', title: 'Shed story', service: 'other-service', status: 'published' },
  ]);

  jest
    .spyOn(hierarchicalAuthService, 'getUserHierarchyPath')
    .mockImplementation(async (user) =>
      user === churchAdmin ? CHURCH_ADMIN_PATH : null
    );
});

afterEach(() => jest.restoreAllMocks());

const titles = (res) => res.body.stories.map((s) => s.title).sort();

describe('GET /api/admin/services/stories', () => {
  it("shows a church admin only their church's stories", async () => {
    mockCaller = churchAdmin;

    const res = await request(app).get('/api/admin/services/stories');

    expect(res.status).toBe(200);
    expect(titles(res)).toEqual(['Pantry story']);
  });

  it("names each story's service and the team that runs it", async () => {
    mockCaller = churchAdmin;

    const res = await request(app).get('/api/admin/services/stories');

    expect(res.body.stories[0].service).toEqual(
      expect.objectContaining({
        name: 'Pantry',
        teamId: expect.objectContaining({ name: 'Pantry team' }),
      })
    );
  });

  it('shows a super admin every story', async () => {
    mockCaller = superAdmin;

    const res = await request(app).get('/api/admin/services/stories');

    expect(titles(res)).toEqual(['Pantry story', 'Shed story']);
  });

  it("narrows a super admin's list to one team", async () => {
    mockCaller = superAdmin;

    const res = await request(app).get(
      '/api/admin/services/stories?organization=other-team'
    );

    expect(titles(res)).toEqual(['Shed story']);
  });
});
