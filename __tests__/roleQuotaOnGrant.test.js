const express = require('express');
const request = require('supertest');

// Role limits (Settings > Role Limits) were checked by checkRoleQuota, which read
// the role from body.role or body.roleId. POST /api/users gives roles in its
// assignment arrays and POST /api/users/:userId/roles by roleName, so a limit
// stopped nobody who left out the legacy field. Both routes now count every role
// they give. And GET /api/quota/status took the organization from the query or
// the X-Organization-Id header without checking it: a church admin counted the
// admins of another union's church.

const mockState = { callerId: null };

jest.mock('../middleware/auth', () => ({
  // As the real one: the caller with their roles and entities populated.
  authenticateToken: async (req, res, next) => {
    req.user = await require('../models/User')
      .findById(mockState.callerId)
      .populate('unionAssignments.role unionAssignments.union')
      .populate('conferenceAssignments.role conferenceAssignments.conference')
      .populate('churchAssignments.role churchAssignments.church');
    next();
  },
  authorize: () => (req, res, next) => next(),
  validateOrganizationContext: (req, res, next) => next(),
}));
jest.mock('../services/emailService', () => ({}));
jest.mock('../services/userService', () => ({
  createUser: jest.fn(async (data) => ({ _id: 'new-user', ...data })),
}));
jest.mock('../models/User', () => require('./helpers/fakeModel').fakeModel());
jest.mock('../models/Role', () => require('./helpers/fakeModel').fakeModel());
jest.mock('../models/Union', () => require('./helpers/fakeModel').fakeModel());
jest.mock('../models/Conference', () => require('./helpers/fakeModel').fakeModel());
jest.mock('../models/Church', () => require('./helpers/fakeModel').fakeModel());

const User = require('../models/User');
const Role = require('../models/Role');
const Union = require('../models/Union');
const Conference = require('../models/Conference');
const Church = require('../models/Church');
const UserService = require('../services/userService');

const app = express();
app.use(express.json());
app.use('/api/users', require('../routes/users'));
app.use('/api/quota', require('../routes/quota'));

const id = (n) => n.toString(16).padStart(24, '0');
const UNION_A = { _id: id(0xa), hierarchyPath: 'uA' };
const CONF_A1 = { _id: id(0xa1), hierarchyPath: 'uA/cA1' };
const CONF_A2 = { _id: id(0xa2), hierarchyPath: 'uA/cA2' };
const CHURCH_A1X = { _id: id(0xa1a), hierarchyPath: 'uA/cA1/chA1x' };
const CHURCH_B1X = { _id: id(0xb1a), hierarchyPath: 'uB/cB1/chB1x' };

// conference_admin is full in conf A1 and has room in conf A2.
const checkQuota = jest.fn(async (entityId) => ({ allowed: entityId !== CONF_A1._id, current: 2, max: 2 }));
const ROLES = {
  union_admin: { _id: id(0xf0), name: 'union_admin', hierarchyLevel: 0, canManage: [1, 2, 3, 4], permissions: ['users.manage:subordinate'] },
  conference_admin: {
    _id: id(0xf1), name: 'conference_admin', displayName: 'Conference Administrator', hierarchyLevel: 1, canManage: [2, 3, 4],
    permissions: ['users.manage:subordinate'], quotaLimits: { maxUsers: 2, scope: 'conference' }, checkQuota,
  },
  church_admin: { _id: id(0xf2), name: 'church_admin', hierarchyLevel: 2, canManage: [3, 4], permissions: ['users.manage:own'] },
};

User.refs['unionAssignments.role'] = Role;
User.refs['conferenceAssignments.role'] = Role;
User.refs['churchAssignments.role'] = Role;
User.refs['unionAssignments.union'] = Union;
User.refs['conferenceAssignments.conference'] = Conference;
User.refs['churchAssignments.church'] = Church;

const person = (userId, fields = {}) => ({
  _id: userId, name: userId, email: `${userId}@example.com`, isActive: true,
  teamAssignments: [], unionAssignments: [], conferenceAssignments: [], churchAssignments: [], ...fields,
});

beforeEach(() => {
  Role.reset(Object.values(ROLES));
  Role.getQuotaStatus = jest.fn(async () => []);
  Union.reset([UNION_A]);
  Conference.reset([CONF_A1, CONF_A2]);
  Church.reset([CHURCH_A1X, CHURCH_B1X]);
  User.reset([
    person('union-admin', { unionAssignments: [{ union: UNION_A._id, role: ROLES.union_admin._id }] }),
    person('church-admin', { churchAssignments: [{ church: CHURCH_A1X._id, role: ROLES.church_admin._id }] }),
    // Role-less, left so by the union admin, so the union admin may give the role.
    person('nobody', { unassignedBy: 'union-admin' }),
  ]);
  UserService.createUser.mockClear();
  checkQuota.mockClear();
});

const as = (callerId) => {
  mockState.callerId = callerId;
  return request(app);
};

describe('a role limit holds on both routes that give a role', () => {
  it('POST /api/users counts the roles in its assignment arrays', async () => {
    const full = await as('union-admin').post('/api/users').send({
      name: 'Over', email: 'over@example.com',
      conferenceAssignments: [{ conference: CONF_A1._id, role: ROLES.conference_admin._id }],
    });
    expect(full.status).toBe(403);
    expect(full.body.message).toBe('Role quota exceeded for Conference Administrator');
    expect(UserService.createUser).not.toHaveBeenCalled();
    expect(checkQuota).toHaveBeenCalledWith(CONF_A1._id, 'conference', null);

    const room = await as('union-admin').post('/api/users').send({
      name: 'Fits', email: 'fits@example.com',
      conferenceAssignments: [{ conference: CONF_A2._id, role: ROLES.conference_admin._id }],
    });
    expect(room.status).toBe(201);
  });

  it('POST /api/users/:userId/roles counts the role, but not its user twice', async () => {
    const full = await as('union-admin').post('/api/users/nobody/roles').send({ entityId: CONF_A1._id, roleName: 'conference_admin' });
    expect(full.status).toBe(403);
    expect(full.body.message).toBe('Role quota exceeded for Conference Administrator');
    expect(User.docs.find((u) => u._id === 'nobody').conferenceAssignments).toEqual([]);
    expect(checkQuota).toHaveBeenCalledWith(CONF_A1._id, 'conference', 'nobody');

    const room = await as('union-admin').post('/api/users/nobody/roles').send({ entityId: CONF_A2._id, roleName: 'conference_admin' });
    expect(room.status).toBe(200);
  });
});

describe('GET /api/quota/status', () => {
  it('counts only inside the caller\'s branch', async () => {
    const own = await as('church-admin').get(`/api/quota/status?organizationId=${CHURCH_A1X._id}`);
    expect(own.status).toBe(200);
    expect(Role.getQuotaStatus).toHaveBeenCalledWith(CHURCH_A1X._id, 'church');

    const foreign = await as('church-admin').get(`/api/quota/status?organizationId=${CHURCH_B1X._id}`);
    expect(foreign.status).toBe(403);
    expect(Role.getQuotaStatus).toHaveBeenCalledTimes(1);
  });

  it('ignores the X-Organization-Id header', async () => {
    const res = await as('church-admin').get('/api/quota/status').set('X-Organization-Id', CHURCH_B1X._id);
    expect(res.status).toBe(200);
    expect(Role.getQuotaStatus).toHaveBeenCalledWith(null, undefined);
  });
});
