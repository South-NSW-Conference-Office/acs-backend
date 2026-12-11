const express = require('express');
const request = require('supertest');

// DELETE /api/users/:userId refuses to delete someone above you. The guard read
// the removed `organizations` field, so it never fired: any admin with
// users.delete in scope could permanently delete a super admin. The shared user
// guard (authorizationService.canActOnUser) now asks isSuperAdmin for both people.

const mockState = { caller: null, target: null, deleted: [] };

jest.mock('../middleware/auth', () => ({
  authenticateToken: (req, res, next) => {
    req.user = mockState.caller;
    next();
  },
  authorize: () => (req, res, next) => next(),
  validateOrganizationContext: (req, res, next) => next(),
}));

jest.mock('../services/emailService', () => ({}));

jest.mock('../models/User', () => {
  const findById = () => {
    const result = Promise.resolve(mockState.target);
    const chain = {
      populate: () => chain,
      then: (resolve, reject) => result.then(resolve, reject),
    };
    return chain;
  };
  return {
    findById,
    findByIdAndDelete: async (id) => mockState.deleted.push(id),
  };
});

const usersRouter = require('../routes/users');

const app = express();
app.use(express.json());
app.use('/api/users', usersRouter);

// The parts of the system roles the guard reads.
const ROLES = {
  super_admin: { hierarchyLevel: 0, canManage: [1, 2, 3, 4], permissions: ['*'] },
  conference_admin: { hierarchyLevel: 1, canManage: [2, 3, 4], permissions: ['users.manage:subordinate'] },
  church_admin: { hierarchyLevel: 2, canManage: [3, 4], permissions: ['users.manage:own'] },
};
const assignment = (name) => ({ role: { _id: `role-${name}`, name, ...ROLES[name] } });
const UNION = { _id: 'u1', hierarchyPath: 'u1' };
const CONFERENCE = { _id: 'conf-1', hierarchyPath: 'u1/conf-1' };
const CHURCH = { _id: 'ch1', hierarchyPath: 'u1/conf-1/ch1' };

const person = (id, extra = {}) => ({
  _id: { toString: () => id },
  name: id,
  email: `${id}@example.com`,
  unionAssignments: [],
  conferenceAssignments: [],
  churchAssignments: [],
  ...extra,
});

beforeEach(() => {
  mockState.deleted = [];
});

const conferenceAdmin = () =>
  person('caller', {
    conferenceAssignments: [{ ...assignment('conference_admin'), conference: CONFERENCE }],
  });

describe('DELETE /api/users/:userId', () => {
  it('refuses to let a conference admin delete a super admin (flag)', async () => {
    mockState.caller = conferenceAdmin();
    mockState.target = person('target', { isSuperAdmin: true });

    const res = await request(app).delete('/api/users/target');

    expect(res.status).toBe(403);
    expect(mockState.deleted).toEqual([]);
  });

  it('refuses to let a conference admin delete a super admin (role)', async () => {
    mockState.caller = conferenceAdmin();
    mockState.target = person('target', {
      unionAssignments: [{ ...assignment('super_admin'), union: UNION }],
    });

    const res = await request(app).delete('/api/users/target');

    expect(res.status).toBe(403);
    expect(mockState.deleted).toEqual([]);
  });

  it('lets a super admin delete another super admin', async () => {
    mockState.caller = person('caller', { isSuperAdmin: true });
    mockState.target = person('target', { isSuperAdmin: true });

    const res = await request(app).delete('/api/users/target');

    expect(res.status).toBe(200);
    expect(mockState.deleted).toEqual(['target']);
  });

  it('lets a conference admin delete a church admin', async () => {
    mockState.caller = conferenceAdmin();
    mockState.target = person('target', {
      churchAssignments: [{ ...assignment('church_admin'), church: CHURCH }],
    });

    const res = await request(app).delete('/api/users/target');

    expect(res.status).toBe(200);
  });
});
