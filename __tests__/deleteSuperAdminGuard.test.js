const express = require('express');
const request = require('supertest');

// DELETE /api/users/:userId refuses to delete someone above you. The guard read
// the removed `organizations` field, so it never fired: any admin with
// users.delete in scope could permanently delete a super admin. It now asks
// authorizationService.isSuperAdmin for both people.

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

const authorizationService = require('../services/authorizationService');
const usersRouter = require('../routes/users');

const app = express();
app.use(express.json());
app.use('/api/users', usersRouter);

const assignment = (name, hierarchyLevel) => ({
  role: { _id: `role-${name}`, name, hierarchyLevel, permissions: [] },
  conference: { _id: 'conf-1' },
});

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
  jest.spyOn(authorizationService, 'canAccessUser').mockResolvedValue(true);
});
afterEach(() => jest.restoreAllMocks());

const conferenceAdmin = () =>
  person('caller', { conferenceAssignments: [assignment('conference_admin', 1)] });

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
      unionAssignments: [{ ...assignment('super_admin', 0), union: { _id: 'u1' } }],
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
      churchAssignments: [{ ...assignment('church_admin', 2), church: { _id: 'ch1' } }],
    });

    const res = await request(app).delete('/api/users/target');

    expect(res.status).toBe(200);
  });
});
