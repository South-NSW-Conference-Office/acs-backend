const express = require('express');
const request = require('supertest');

// routes/users.js read `user.organizations` in two places. The User schema no
// longer has that field; roles are held in unionAssignments,
// conferenceAssignments and churchAssignments.
//
//   - GET /api/users/:userId/roles answered with user.organizations, which is
//     undefined, so the caller got an empty body instead of the user's roles.
//   - DELETE /api/users/:userId refused to delete "users with higher-level
//     roles" only when user.organizations held super_admin. It never did, so an
//     admin who could reach a super admin's account could delete it.

const mockState = { caller: null };

jest.mock('../middleware/auth', () => ({
  authenticateToken: (req, res, next) => {
    req.user = mockState.caller;
    next();
  },
  authorize: () => (req, res, next) => next(),
  validateOrganizationContext: (req, res, next) => next(),
}));

jest.mock('../models/User', () =>
  require('./helpers/fakeModel').fakeModel()
);
jest.mock('../models/Role', () =>
  require('./helpers/fakeModel').fakeModel()
);
// Unions, conferences and churches in one store: only their hierarchyPath matters.
const mockOrg = require('./helpers/fakeModel').fakeModel([
  { _id: 'u1', hierarchyPath: 'u1' },
  { _id: 'conf1', hierarchyPath: 'u1/conf1' },
  { _id: 'ch1', hierarchyPath: 'u1/conf1/ch1' },
]);

const User = require('../models/User');
const Role = require('../models/Role');
const usersRouter = require('../routes/users');

const app = express();
app.use(express.json());
app.use('/api/users', usersRouter);

const SUPER_ADMIN = {
  _id: 'role-super-admin',
  name: 'super_admin',
  hierarchyLevel: 0,
  canManage: [1, 2, 3, 4],
  permissions: ['*'],
};
const CONFERENCE_ADMIN = {
  _id: 'role-conference-admin',
  name: 'conference_admin',
  hierarchyLevel: 1,
  canManage: [2, 3, 4],
  permissions: ['users.manage:subordinate'],
};
const CHURCH_ADMIN = {
  _id: 'role-church-admin',
  name: 'church_admin',
  hierarchyLevel: 2,
  canManage: [3, 4],
  permissions: ['users.manage:own'],
};

for (const level of ['union', 'conference', 'church']) {
  User.refs[`${level}Assignments.role`] = Role;
  User.refs[`${level}Assignments.${level}`] = mockOrg;
}

function user(id, fields = {}) {
  return {
    _id: id,
    name: id,
    email: `${id}@example.com`,
    isSuperAdmin: false,
    teamAssignments: [],
    unionAssignments: [],
    conferenceAssignments: [],
    churchAssignments: [],
    ...fields,
  };
}

// A conference admin whose conference holds ch1, so they manage anyone whose
// roles all sit at ch1 below conference level.
const conferenceAdmin = user('conference-admin', {
  conferenceAssignments: [
    { conference: { _id: 'conf1', hierarchyPath: 'u1/conf1' }, role: CONFERENCE_ADMIN },
  ],
});
const superAdmin = user('super-admin', { isSuperAdmin: true });

beforeEach(() => {
  Role.reset([SUPER_ADMIN, CONFERENCE_ADMIN, CHURCH_ADMIN]);
  User.reset([
    user('flagged', {
      isSuperAdmin: true,
      churchAssignments: [{ church: 'ch1', role: CHURCH_ADMIN._id }],
    }),
    user('assigned', {
      unionAssignments: [{ union: 'u1', role: SUPER_ADMIN._id }],
      churchAssignments: [{ church: 'ch1', role: CHURCH_ADMIN._id }],
    }),
    user('church-admin', {
      churchAssignments: [{ church: 'ch1', role: CHURCH_ADMIN._id }],
    }),
  ]);
});

const stillThere = (id) => User.docs.some((u) => u._id === id);

describe('GET /api/users/:userId/roles', () => {
  it("answers with the user's role assignments", async () => {
    mockState.caller = superAdmin;

    const res = await request(app).get('/api/users/assigned/roles');

    expect(res.status).toBe(200);
    expect(res.body.unionAssignments).toEqual([
      expect.objectContaining({
        union: expect.objectContaining({ _id: 'u1' }),
        role: expect.objectContaining({ name: 'super_admin' }),
      }),
    ]);
    expect(res.body.churchAssignments).toEqual([
      expect.objectContaining({
        church: expect.objectContaining({ _id: 'ch1' }),
        role: expect.objectContaining({ name: 'church_admin' }),
      }),
    ]);
    expect(res.body.conferenceAssignments).toEqual([]);
  });
});

describe('DELETE /api/users/:userId', () => {
  it('refuses to let a non-super-admin delete a super admin (flag)', async () => {
    mockState.caller = conferenceAdmin;

    const res = await request(app).delete('/api/users/flagged');

    expect(res.status).toBe(403);
    expect(stillThere('flagged')).toBe(true);
  });

  it('refuses to let a non-super-admin delete a super admin (assigned role)', async () => {
    mockState.caller = conferenceAdmin;

    const res = await request(app).delete('/api/users/assigned');

    expect(res.status).toBe(403);
    expect(stillThere('assigned')).toBe(true);
  });

  it('still lets a non-super-admin delete a user below them', async () => {
    mockState.caller = conferenceAdmin;

    const res = await request(app).delete('/api/users/church-admin');

    expect(res.status).toBe(200);
    expect(stillThere('church-admin')).toBe(false);
  });

  it('lets a super admin delete another super admin', async () => {
    mockState.caller = superAdmin;

    const res = await request(app).delete('/api/users/flagged');

    expect(res.status).toBe(200);
    expect(stillThere('flagged')).toBe(false);
  });
});
