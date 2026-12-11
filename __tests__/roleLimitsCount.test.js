const express = require('express');
const request = require('supertest');

// Settings > Role Limits counted each role's users with
// `{ 'organizations.role': role._id }`. The User schema no longer has
// `organizations`; a role is held through unionAssignments,
// conferenceAssignments or churchAssignments. So the page showed 0 users for
// every role, and a new limit was never checked against the real number of
// holders: a super admin could set a limit below it.

jest.mock('../middleware/auth', () => ({
  authenticateToken: (req, res, next) => {
    req.user = { id: 'caller', isSuperAdmin: true };
    next();
  },
  requireSuperAdmin: (req, res, next) => next(),
}));

jest.mock('../models/User', () =>
  require('./helpers/fakeModel').fakeModel()
);
jest.mock('../models/Role', () =>
  require('./helpers/fakeModel').fakeModel()
);

const User = require('../models/User');
const Role = require('../models/Role');
const roleLimitsRouter = require('../routes/admin/role-limits');

const app = express();
app.use(express.json());
app.use('/api/admin/role-limits', roleLimitsRouter);

const CHURCH_ADMIN = {
  _id: 'role-church-admin',
  name: 'church_admin',
  displayName: 'Church Administrator',
  quotaLimits: { maxUsers: 500 },
  isSystem: true,
};
const UNION_ADMIN = {
  _id: 'role-union-admin',
  name: 'union_admin',
  displayName: 'Union Administrator',
  quotaLimits: { maxUsers: 10 },
  isSystem: true,
};

function user(id, assignments, isActive = true) {
  return {
    _id: id,
    isActive,
    unionAssignments: [],
    conferenceAssignments: [],
    churchAssignments: [],
    ...assignments,
  };
}

beforeEach(() => {
  Role.reset([CHURCH_ADMIN, UNION_ADMIN]);
  User.reset([
    user('a', { churchAssignments: [{ church: 'ch1', role: CHURCH_ADMIN._id }] }),
    user('b', { churchAssignments: [{ church: 'ch2', role: CHURCH_ADMIN._id }] }),
    user('c', { unionAssignments: [{ union: 'u1', role: UNION_ADMIN._id }] }),
    // Deactivated accounts do not use up a place.
    user(
      'd',
      { churchAssignments: [{ church: 'ch3', role: CHURCH_ADMIN._id }] },
      false
    ),
    user('e', {}),
  ]);
});

describe('Settings > Role Limits', () => {
  it('shows how many active users hold each role', async () => {
    const res = await request(app).get('/api/admin/role-limits');

    expect(res.status).toBe(200);
    const counts = Object.fromEntries(
      res.body.map((row) => [row.role, row.currentCount])
    );
    expect(counts).toEqual({ church_admin: 2, union_admin: 1 });
  });

  it('refuses a limit below the number of current holders', async () => {
    const res = await request(app)
      .put('/api/admin/role-limits')
      .send({ role: 'church_admin', maxUsers: 1 });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/below current user count \(2\)/);
  });

  it('accepts a limit at the number of current holders', async () => {
    const res = await request(app)
      .put('/api/admin/role-limits')
      .send({ role: 'church_admin', maxUsers: 2 });

    expect(res.status).toBe(200);
    expect(res.body.maxUsers).toBe(2);
  });
});
