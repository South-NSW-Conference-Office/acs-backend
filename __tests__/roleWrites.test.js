const express = require('express');
const request = require('supertest');

// routes/roles.js checked only that the caller held roles.create or roles.update:
// never which permissions went into the role, nor whether the role was their
// own, and it decided "super admin" from user.permissions, which users do not
// have. So a role manager wrote ["*"] into their own role, and authorize(),
// roleAllowsWrite() and authorityOf() each read "*" as everything without asking
// authorizationService.isSuperAdmin. Any roles.update holder could also switch off
// a system role, cutting off everyone who held it.
//
// Now: nobody writes into a role a permission they do not hold, nobody but a super
// admin edits a role they hold or a system role, and "*" in a role is not super
// admin anywhere.

const mockState = { caller: null };

jest.mock('../middleware/auth', () => ({
  authenticateToken: (req, res, next) => {
    req.user = mockState.caller;
    next();
  },
  authorize: () => (req, res, next) => next(),
}));
jest.mock('../models/Role', () => require('./helpers/fakeModel').fakeModel());

const Role = require('../models/Role');
const rolesRouter = require('../routes/roles');
const authorizationService = require('../services/authorizationService');
const hierarchicalAuthService = require('../services/hierarchicalAuthService');
const { authorize } = jest.requireActual('../middleware/auth');

const app = express();
app.use(express.json());
app.use('/api/roles', rolesRouter);

const id = (n) => n.toString(16).padStart(24, '0');
const CONF = { _id: id(0xc1), hierarchyPath: 'u1/c1' };

const MANAGER_ROLE = {
  _id: id(1), name: 'conf_role_manager', level: 'conference', hierarchyLevel: 1, canManage: [2, 3, 4],
  permissions: ['roles.read', 'roles.create', 'roles.update', 'users.manage:subordinate'],
  isSystem: false, isActive: true,
};
const HELPER_ROLE = {
  _id: id(2), name: 'church_helper', level: 'church', hierarchyLevel: 2, canManage: [3, 4],
  permissions: ['roles.read'], isSystem: false, isActive: true,
};
const SYSTEM_ROLE = {
  _id: id(3), name: 'conference_admin', level: 'conference', hierarchyLevel: 1, canManage: [2, 3, 4],
  permissions: ['users.manage:subordinate'], isSystem: true, isActive: true,
};

const manager = { _id: 'manager', teamAssignments: [], conferenceAssignments: [{ conference: CONF, role: MANAGER_ROLE }] };
const superAdmin = { _id: 'super', isSuperAdmin: true, teamAssignments: [] };

beforeEach(() => {
  Role.docs = [MANAGER_ROLE, HELPER_ROLE, SYSTEM_ROLE].map((role) => ({ ...role, permissions: [...role.permissions] }));
});

const stored = (role) => Role.docs.find((doc) => doc._id === role._id);
const as = (caller) => {
  mockState.caller = caller;
  return request(app);
};

describe('a role manager', () => {
  it('cannot change a role they hold', async () => {
    const res = await as(manager).put(`/api/roles/${MANAGER_ROLE._id}`).send({ permissions: ['*'] });
    expect(res.status).toBe(403);
    expect(stored(MANAGER_ROLE).permissions).not.toContain('*');
  });

  it('cannot write "*", or a permission they lack, into another role', async () => {
    const star = await as(manager).put(`/api/roles/${HELPER_ROLE._id}`).send({ permissions: ['*'] });
    const more = await as(manager).put(`/api/roles/${HELPER_ROLE._id}`).send({ permissions: ['roles.read', 'testimonies.manage'] });
    expect([star.status, more.status]).toEqual([403, 403]);
    expect(stored(HELPER_ROLE).permissions).toEqual(['roles.read']);
  });

  it('cannot create a role carrying "*" or a permission they lack', async () => {
    const base = { displayName: 'New', level: 'church' };
    const star = await as(manager).post('/api/roles').send({ ...base, name: 'star_role', permissions: ['*'] });
    const more = await as(manager).post('/api/roles').send({ ...base, name: 'desk_role', permissions: ['testimonies.manage'] });
    expect([star.status, more.status]).toEqual([403, 403]);
    expect(Role.docs).toHaveLength(3);
  });

  it('cannot switch off a system role', async () => {
    const res = await as(manager).put(`/api/roles/${SYSTEM_ROLE._id}`).send({ isActive: false });
    expect(res.status).toBe(403);
    expect(stored(SYSTEM_ROLE).isActive).toBe(true);
  });

  it('cannot mark a role they create as a system role', async () => {
    // isSystem came from the body: a made-up role marked system could not be
    // edited by other role managers, and reset refused it.
    const made = await as(manager).post('/api/roles').send({ name: 'fake_system', displayName: 'Fake', level: 'church', permissions: ['roles.read'], isSystem: true });
    expect(made.status).toBe(201);
    expect(Role.docs.find((doc) => doc.name === 'fake_system').isSystem).not.toBe(true);
  });

  it('still creates and edits roles with permissions they hold', async () => {
    const made = await as(manager).post('/api/roles').send({ name: 'reader', displayName: 'Reader', level: 'church', permissions: ['roles.read'] });
    const edit = await as(manager).put(`/api/roles/${HELPER_ROLE._id}`).send({ permissions: ['roles.read', 'users.manage:own'] });
    expect([made.status, edit.status]).toEqual([201, 200]);
  });
});

describe('a super admin', () => {
  it('puts any permission in a role and switches system roles off', async () => {
    const star = await as(superAdmin).put(`/api/roles/${HELPER_ROLE._id}`).send({ permissions: ['*'] });
    const off = await as(superAdmin).put(`/api/roles/${SYSTEM_ROLE._id}`).send({ isActive: false });
    expect([star.status, off.status]).toEqual([200, 200]);
    expect(stored(SYSTEM_ROLE).isActive).toBe(false);
  });
});

describe('"*" in a role that is not super_admin grants nothing', () => {
  const holder = {
    _id: 'holder',
    teamAssignments: [],
    conferenceAssignments: [{ conference: CONF, role: { ...MANAGER_ROLE, permissions: ['*'] } }],
  };
  const churchAdmin = {
    _id: 'church-admin',
    churchAssignments: [{ church: { _id: 'ch1', hierarchyPath: 'u1/c1/ch1' }, role: { name: 'church_admin', hierarchyLevel: 2, canManage: [3, 4], permissions: ['users.manage:own'] } }],
  };

  async function runAuthorize(user, permission) {
    const req = { user, headers: {}, params: {}, body: {} };
    const res = { status() { return this; }, json() { return this; } };
    let allowed = false;
    await authorize(permission)(req, res, () => {
      allowed = true;
    });
    return { allowed, permissions: req.userPermissions?.permissions };
  }

  it('not in authorize(), the hierarchy service, or over other users', async () => {
    expect((await runAuthorize(holder, 'testimonies.manage')).allowed).toBe(false);
    expect((await runAuthorize(holder, '*')).allowed).toBe(false);
    await expect(hierarchicalAuthService.canUserManageEntity(holder, CONF.hierarchyPath, 'update')).resolves.toBe(false);
    expect(authorizationService.canActOnUser(holder, churchAdmin, 'manage')).toBe(false);
    expect(authorizationService.isSuperAdmin(holder)).toBe(false);
  });

  it('a super admin still passes every gate', async () => {
    expect((await runAuthorize(superAdmin, '*')).allowed).toBe(true);
    expect((await runAuthorize(superAdmin, 'testimonies.manage')).permissions).toEqual(['*']);
  });
});
