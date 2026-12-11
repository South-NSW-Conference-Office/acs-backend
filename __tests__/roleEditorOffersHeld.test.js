const express = require('express');
const request = require('supertest');

// The role editor lists its choices from GET /api/permissions/available-for-role,
// which offered every permission in the catalogue. POST and PUT /api/roles refuse
// a permission the caller does not hold (authorizationService.missingPermissions),
// so a delegated role manager ticked what they were shown and the save failed
// with 403. The editor now offers exactly what the save accepts: what the caller
// holds, everything for a super admin.

const mockState = { caller: null };

jest.mock('../middleware/auth', () => ({
  authenticateToken: (req, res, next) => {
    req.user = mockState.caller;
    next();
  },
  authorize: () => (req, res, next) => next(),
}));
jest.mock('../models/Role', () => require('./helpers/fakeModel').fakeModel());
jest.mock('../models/Permission', () => ({
  getGroupedPermissions: async () => {
    const group = (name, keys) => [name, { category: { name }, permissions: keys.map((key) => ({ key, label: key })) }];
    return Object.fromEntries([
      group('system', ['system.backup']),
      group('roles', ['roles.read', 'roles.create', 'roles.update']),
      group('users', ['users.read', 'users.manage']),
      group('teams', ['teams.read', 'teams.manage']),
    ]);
  },
}));

const app = express();
app.use(express.json());
app.use('/api/permissions', require('../routes/permissions'));
app.use('/api/roles', require('../routes/roles'));

const CONF = { _id: 'c'.repeat(24), hierarchyPath: 'u1/c1' };
const manager = {
  _id: 'manager',
  teamAssignments: [],
  conferenceAssignments: [
    {
      conference: CONF,
      role: { name: 'conf_role_manager', hierarchyLevel: 1, permissions: ['roles.read', 'roles.create', 'teams.read:subordinate'], isActive: true },
    },
  ],
};
const superAdmin = { _id: 'super', isSuperAdmin: true, teamAssignments: [] };

const offered = async (caller, roleLevel) => {
  mockState.caller = caller;
  const res = await request(app).get(`/api/permissions/available-for-role?roleLevel=${roleLevel}`);
  expect(res.status).toBe(200);
  return Object.values(res.body.permissions).flat().map((p) => p.key).sort();
};

describe('the role editor offers what the role save accepts', () => {
  it('offers a role manager only the permissions they hold', async () => {
    expect(await offered(manager, 'conference')).toEqual(['roles.create', 'roles.read', 'teams.read']);
  });

  it('accepts a role carrying everything it offered', async () => {
    const permissions = await offered(manager, 'conference');
    const res = await request(app)
      .post('/api/roles')
      .send({ name: 'conf_helper', displayName: 'Conference Helper', level: 'conference', permissions });
    expect(res.status).toBe(201);
  });

  it('offers a super admin every permission, system ones included', async () => {
    expect(await offered(superAdmin, 'union')).toHaveLength(8);
  });
});
