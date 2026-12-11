const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');

// "Super admin only" used to mean three different things, depending on which
// file a route imported requireSuperAdmin from:
//
//   - middleware/hierarchicalAuth.js let in anyone at hierarchy level 0. The
//     union_admin role is also level 0, so a union admin could create unions
//     and permanently delete conferences.
//   - middleware/auth.js and routes/superAdmin.js read only the isSuperAdmin
//     flag, so a super admin by role assignment was refused.
//
// authorizationService.isSuperAdmin(user) is the one answer: the flag, or a
// super_admin role assignment. This drives the real routes with a real token
// through the real sign-in middleware; only the database and the audit log are
// mocked. Reaching the audit log means the gate let the request through.

const mockUsers = new Map();

jest.mock('../models/User', () => {
  const findById = (id) => {
    const result = Promise.resolve(mockUsers.get(String(id)) || null);
    const chain = {
      populate: () => chain,
      select: () => chain,
      lean: () => chain,
      then: (resolve, reject) => result.then(resolve, reject),
    };
    return chain;
  };
  return { findById };
});

jest.mock('../services/tokenService', () => ({
  isBlacklisted: async () => false,
}));

jest.mock('../middleware/auditLog', () => ({
  auditLogMiddleware: (action) => (req, res) =>
    res.status(299).json({ reachedHandlerFor: action }),
}));

const unionRoutes = require('../routes/unions');
const conferenceRoutes = require('../routes/conferences');
const { requireSuperAdmin } = require('../middleware/auth');

const app = express();
app.use(express.json());
app.use('/api/unions', unionRoutes);
app.use('/api/conferences', conferenceRoutes);

const role = (name, hierarchyLevel) => ({
  _id: `role-${name}`,
  name,
  hierarchyLevel,
  permissions: [],
});

const base = {
  isActive: true,
  unionAssignments: [],
  conferenceAssignments: [],
  churchAssignments: [],
  teamAssignments: [],
};

const USERS = {
  flagSuperAdmin: { ...base, _id: 'u-flag', isSuperAdmin: true },
  roleSuperAdmin: {
    ...base,
    _id: 'u-role',
    unionAssignments: [{ role: role('super_admin', 0), union: { _id: 'un1' } }],
  },
  unionAdmin: {
    ...base,
    _id: 'u-union-admin',
    unionAssignments: [{ role: role('union_admin', 0), union: { _id: 'un1' } }],
  },
  churchAdmin: {
    ...base,
    _id: 'u-church-admin',
    churchAssignments: [{ role: role('church_admin', 2), church: { _id: 'ch1' } }],
  },
};
for (const user of Object.values(USERS)) mockUsers.set(user._id, user);

const tokenFor = (user) =>
  jwt.sign({ userId: user._id }, process.env.JWT_SECRET, { algorithm: 'HS256' });

const ID = '507f1f77bcf86cd799439011';
const SUPER_ADMIN_ONLY = [
  ['post', '/api/unions', 'union.create'],
  ['delete', `/api/unions/${ID}/permanent`, 'union.hard_delete'],
  ['delete', `/api/conferences/${ID}/permanent`, 'conference.hard_delete'],
];

describe('super-admin-only routes', () => {
  describe.each(SUPER_ADMIN_ONLY)('%s %s', (method, path) => {
    it.each(['flagSuperAdmin', 'roleSuperAdmin'])('let in %s', async (who) => {
      const res = await request(app)[method](path)
        .set('Authorization', `Bearer ${tokenFor(USERS[who])}`)
        .send({ name: 'Test' });
      expect(res.status).toBe(299);
    });

    it.each(['unionAdmin', 'churchAdmin'])('refuse %s', async (who) => {
      const res = await request(app)[method](path)
        .set('Authorization', `Bearer ${tokenFor(USERS[who])}`)
        .send({ name: 'Test' });
      expect(res.status).toBe(403);
    });
  });
});

describe('requireSuperAdmin', () => {
  const run = async (user) => {
    const res = { status: jest.fn(() => res), json: jest.fn(() => res) };
    const next = jest.fn();
    await requireSuperAdmin({ user }, res, next);
    return next.mock.calls.length === 1 ? 'next' : res.status.mock.calls[0][0];
  };

  it('lets in a super admin by flag or by role', async () => {
    expect(await run(USERS.flagSuperAdmin)).toBe('next');
    expect(await run(USERS.roleSuperAdmin)).toBe('next');
  });

  it('refuses a union admin, a church admin and nobody', async () => {
    expect(await run(USERS.unionAdmin)).toBe(403);
    expect(await run(USERS.churchAdmin)).toBe(403);
    expect(await run(undefined)).toBe(401);
  });
});
