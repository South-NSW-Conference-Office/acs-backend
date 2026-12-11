const express = require('express');
const request = require('supertest');

// The user routes acted on any user id and gave any role. A church admin could:
//   - give themselves super_admin (POST /api/users/:userId/roles),
//   - plant a reset token on the super admin, then reset their password and sign
//     in as them (PUT /api/users/:userId wrote the whole request body),
//   - create a super admin account of their own (POST /api/users),
//   - delete the conference admin above them (DELETE /api/users/:userId).
// Each route now asks authorizationService.canActOnUser and canGrantRole. These
// tests drive the routes the way the admin panel does; userAuthority.test.js
// covers the rule itself.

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
jest.mock('../middleware/quotaCheck', () => ({
  checkRoleQuota: (req, res, next) => next(),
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
const usersRouter = require('../routes/users');

const app = express();
app.use(express.json());
app.use('/api/users', usersRouter);

// Ids are 24 hex characters, as the routes' validators require.
const id = (n) => n.toString(16).padStart(24, '0');
const UNION_A = { _id: id(0xa), name: 'Union A', hierarchyPath: 'uA' };
const UNION_B = { _id: id(0xb), name: 'Union B', hierarchyPath: 'uB' };
const CONF_A1 = { _id: id(0xa1), name: 'Conf A1', hierarchyPath: 'uA/cA1' };
const CHURCH_A1X = { _id: id(0xa1a), name: 'Church A1x', hierarchyPath: 'uA/cA1/chA1x' };
const CHURCH_A1Y = { _id: id(0xa1b), name: 'Church A1y', hierarchyPath: 'uA/cA1/chA1y' };
const CHURCH_B1X = { _id: id(0xb1a), name: 'Church B1x', hierarchyPath: 'uB/cB1/chB1x' };

const ROLES = {
  super_admin: { _id: id(0xf0), name: 'super_admin', hierarchyLevel: 0, canManage: [1, 2, 3, 4], permissions: ['*'] },
  conference_admin: { _id: id(0xf1), name: 'conference_admin', hierarchyLevel: 1, canManage: [2, 3, 4], permissions: ['users.manage:subordinate'] },
  church_admin: { _id: id(0xf2), name: 'church_admin', hierarchyLevel: 2, canManage: [3, 4], permissions: ['users.manage:own'] },
  church_viewer: { _id: id(0xf3), name: 'church_viewer', hierarchyLevel: 2, canManage: [], permissions: [] },
};

User.refs['unionAssignments.role'] = Role;
User.refs['conferenceAssignments.role'] = Role;
User.refs['churchAssignments.role'] = Role;
User.refs['unionAssignments.union'] = Union;
User.refs['conferenceAssignments.conference'] = Conference;
User.refs['churchAssignments.church'] = Church;

function person(userId, fields = {}) {
  return {
    _id: userId,
    name: userId,
    email: `${userId}@example.com`,
    isActive: true,
    teamAssignments: [],
    unionAssignments: [],
    conferenceAssignments: [],
    churchAssignments: [],
    ...fields,
  };
}
const atChurch = (church, role) => ({ churchAssignments: [{ church: church._id, role: ROLES[role]._id }] });

beforeEach(() => {
  Role.reset(Object.values(ROLES));
  Union.reset([UNION_A, UNION_B]);
  Conference.reset([CONF_A1]);
  Church.reset([CHURCH_A1X, CHURCH_A1Y, CHURCH_B1X]);
  User.reset([
    person('super-admin', { isSuperAdmin: true }),
    person('conf-admin', {
      conferenceAssignments: [{ conference: CONF_A1._id, role: ROLES.conference_admin._id }],
    }),
    person('expired-conf-admin', {
      conferenceAssignments: [
        {
          conference: CONF_A1._id,
          role: ROLES.conference_admin._id,
          expiresAt: new Date(Date.now() - 24 * 3600 * 1000),
        },
      ],
    }),
    person('church-admin', atChurch(CHURCH_A1X, 'church_admin')),
    person('viewer', atChurch(CHURCH_A1X, 'church_viewer')),
  ]);
  UserService.createUser.mockClear();
});

const stored = (userId) => User.docs.find((u) => u._id === userId);
const as = (callerId) => {
  mockState.callerId = callerId;
  return request(app);
};

describe('POST /api/users/:userId/roles', () => {
  it('refuses a church admin who gives themselves super_admin', async () => {
    const res = await as('church-admin')
      .post('/api/users/church-admin/roles')
      .send({ entityId: UNION_A._id, roleName: 'super_admin' });

    expect(res.status).toBe(403);
    expect(stored('church-admin').unionAssignments).toEqual([]);
  });

  it('refuses a church admin who makes their viewer a church admin', async () => {
    const res = await as('church-admin')
      .post('/api/users/viewer/roles')
      .send({ entityId: CHURCH_A1X._id, roleName: 'church_admin' });

    expect(res.status).toBe(403);
    expect(stored('viewer').churchAssignments).toHaveLength(1);
  });

  it('lets a conference admin give a church role in their conference', async () => {
    const res = await as('conf-admin')
      .post('/api/users/viewer/roles')
      .send({ entityId: CHURCH_A1Y._id, roleName: 'church_admin' });

    expect(res.status).toBe(200);
    expect(stored('viewer').churchAssignments[1]).toMatchObject({
      church: CHURCH_A1Y._id,
      role: ROLES.church_admin._id,
    });
  });
});

describe('DELETE /api/users/:userId/roles/:organizationId', () => {
  it('lets a conference admin remove a church role', async () => {
    const res = await as('conf-admin').delete(`/api/users/viewer/roles/${CHURCH_A1X._id}`);

    expect(res.status).toBe(200);
    expect(stored('viewer').churchAssignments).toEqual([]);
  });

  it('refuses a church admin removing the role of the conference admin', async () => {
    const res = await as('church-admin').delete(`/api/users/conf-admin/roles/${CONF_A1._id}`);

    expect(res.status).toBe(403);
    expect(stored('conf-admin').conferenceAssignments).toHaveLength(1);
  });
});

describe('PUT /api/users/:userId', () => {
  it('refuses a church admin who plants a reset token on the super admin', async () => {
    const res = await as('church-admin')
      .put('/api/users/super-admin')
      .send({ resetPasswordToken: 'planted', resetPasswordExpires: '2099-01-01' });

    expect(res.status).toBe(403);
    expect(stored('super-admin').resetPasswordToken).toBeUndefined();
  });

  it('writes only profile and account fields, even for a manager', async () => {
    const res = await as('conf-admin')
      .put('/api/users/church-admin')
      .send({
        name: 'Renamed',
        isActive: false,
        resetPasswordToken: 'planted',
        emailVerificationToken: 'planted',
        isSuperAdmin: true,
        unionAssignments: [{ union: UNION_A._id, role: ROLES.super_admin._id }],
      });

    expect(res.status).toBe(200);
    const after = stored('church-admin');
    expect(after.name).toBe('Renamed');
    expect(after.isActive).toBe(false);
    expect(after.resetPasswordToken).toBeUndefined();
    expect(after.emailVerificationToken).toBeUndefined();
    expect(after.isSuperAdmin).toBeUndefined();
    expect(after.unionAssignments).toEqual([]);
  });

  it('lets anyone edit their own profile but not their account', async () => {
    const res = await as('church-admin')
      .put('/api/users/church-admin')
      .send({ name: 'Me', isActive: false, verified: true });

    expect(res.status).toBe(200);
    expect(stored('church-admin')).toMatchObject({ name: 'Me', isActive: true });
    expect(stored('church-admin').verified).toBeUndefined();
  });
});

describe('POST /api/users', () => {
  const newUser = (fields) => ({ name: 'New', email: 'new@example.com', ...fields });

  it('refuses a church admin who creates a super admin', async () => {
    const res = await as('church-admin')
      .post('/api/users')
      .send(newUser({ unionAssignments: [{ union: UNION_B._id, role: ROLES.super_admin._id }] }));

    expect(res.status).toBe(403);
    expect(UserService.createUser).not.toHaveBeenCalled();
  });

  it('refuses a church admin who creates an admin for a church in another union', async () => {
    const res = await as('church-admin')
      .post('/api/users')
      .send(newUser({ churchAssignments: [{ church: CHURCH_B1X._id, role: ROLES.church_viewer._id }] }));

    expect(res.status).toBe(403);
    expect(UserService.createUser).not.toHaveBeenCalled();
  });

  it('refuses a role or church that does not exist', async () => {
    const res = await as('super-admin')
      .post('/api/users')
      .send(newUser({ churchAssignments: [{ church: id(0x999), role: ROLES.church_viewer._id }] }));

    expect(res.status).toBe(400);
    expect(UserService.createUser).not.toHaveBeenCalled();
  });

  // Not a scope check: the password rules that set-password and reset already
  // apply. An account created with "123456" could sign in.
  it('refuses a password that breaks the password rules', async () => {
    const res = await as('super-admin')
      .post('/api/users')
      .send(newUser({ password: '123456' }));

    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Password does not meet requirements');
    expect(UserService.createUser).not.toHaveBeenCalled();
  });

  it('lets a church admin create a viewer of their own church', async () => {
    const res = await as('church-admin')
      .post('/api/users')
      .send(newUser({ churchAssignments: [{ church: CHURCH_A1X._id, role: ROLES.church_viewer._id }] }));

    expect(res.status).toBe(201);
    expect(UserService.createUser).toHaveBeenCalledTimes(1);
  });
});

describe('DELETE /api/users/:userId', () => {
  it('refuses a church admin who deletes the conference admin above them', async () => {
    const res = await as('church-admin').delete('/api/users/conf-admin');

    expect(res.status).toBe(403);
    expect(stored('conf-admin')).toBeDefined();
  });

  it('lets a church admin delete a viewer of their own church', async () => {
    const res = await as('church-admin').delete('/api/users/viewer');

    expect(res.status).toBe(200);
    expect(stored('viewer')).toBeUndefined();
  });
});

describe('GET /api/users/:userId', () => {
  it('refuses a church admin reading the conference admin above them', async () => {
    const res = await as('church-admin').get('/api/users/conf-admin');

    expect(res.status).toBe(403);
  });
});

describe('a conference admin whose assignment has expired', () => {
  it('can no longer read or delete the users of that conference', async () => {
    const read = await as('expired-conf-admin').get('/api/users/church-admin');
    const remove = await as('expired-conf-admin').delete('/api/users/viewer');

    expect(read.status).toBe(403);
    expect(remove.status).toBe(403);
    expect(stored('viewer')).toBeDefined();
  });
});
