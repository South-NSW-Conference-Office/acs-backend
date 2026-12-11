const { authorize } = require('../middleware/auth');
const hierarchicalAuthService = require('../services/hierarchicalAuthService');

// union_admin sits at hierarchy level 0, and so does super_admin. Six checks in
// hierarchicalAuthService read `userLevel === 0` as "super admin", and
// getImplicitPermissions(0) handed authorize() '*'. So a union A admin renamed and
// deleted union B's union, conferences, churches and teams, and created roles
// with ["*"]. A union admin now has full rights inside its own union only.
//
// Users are built the way authenticateToken leaves them (role and union
// populated), so no lookup is attempted. The decisions are the real code.

// Mirrors the union_admin seed in models/Role.js.
const UNION_ADMIN = {
  _id: 'role-union-admin',
  name: 'union_admin',
  displayName: 'Union Administrator',
  level: 'union',
  hierarchyLevel: 0,
  canManage: [1, 2, 3, 4],
  permissions: [
    'unions.read:own',
    'unions.update:own',
    'conferences.create:subordinate',
    'conferences.read:subordinate',
    'conferences.update:subordinate',
    'conferences.delete:subordinate',
    'churches.read:subordinate',
    'churches.manage:subordinate',
    'teams.read:subordinate',
    'teams.manage:subordinate',
    'services.read:subordinate',
    'services.manage:subordinate',
    'users.manage:subordinate',
    'dashboard.view',
    'page_content.manage',
    'media.upload',
    'media.manage',
  ],
};

const unionAdminOfA = {
  _id: 'union-admin-a',
  teamAssignments: [],
  unionAssignments: [{ role: UNION_ADMIN, union: { _id: 'uA', hierarchyPath: 'uA' } }],
};

const A = {
  union: 'uA',
  conference: 'uA/cA1',
  church: 'uA/cA1/chA1',
  team: 'uA/cA1/chA1/team_tA1',
  service: 'uA/cA1/chA1/team_tA1/service_sA1',
};
const B = {
  union: 'uB',
  conference: 'uB/cB1',
  church: 'uB/cB1/chB1',
  team: 'uB/cB1/chB1/team_tB1',
};

async function runAuthorize(user, permission) {
  const req = { user, headers: {}, params: {}, body: {} };
  let status = null;
  const res = {
    status(code) {
      status = code;
      return this;
    },
    json() {
      return this;
    },
  };
  let allowed = false;
  await authorize(permission)(req, res, () => {
    allowed = true;
  });
  return { allowed, status, permissions: req.userPermissions?.permissions };
}

const can = (path, action) => hierarchicalAuthService.canUserManageEntity(unionAdminOfA, path, action);

describe('a union admin is not a super admin', () => {
  it('cannot touch another union or anything inside it', async () => {
    await expect(can(B.union, 'update')).resolves.toBe(false);
    await expect(can(B.conference, 'update')).resolves.toBe(false);
    await expect(can(B.conference, 'delete')).resolves.toBe(false);
    await expect(can(B.church, 'update')).resolves.toBe(false);
    await expect(can(B.team, 'delete')).resolves.toBe(false);
    await expect(can(B.church, 'read')).resolves.toBe(false);
    await expect(
      hierarchicalAuthService.canUserActOnChildLevel(unionAdminOfA, B.team, 4, 'update')
    ).resolves.toBe(false);
    await expect(hierarchicalAuthService.canUserCreateUnder(unionAdminOfA, B.union, 1)).resolves.toBe(false);
  });

  it('gets no wildcard from authorize(), so roles stay super-admin only', async () => {
    const { permissions } = await runAuthorize(unionAdminOfA, 'conferences.create');
    expect(permissions).not.toContain('*');

    expect(await runAuthorize(unionAdminOfA, 'roles.create')).toMatchObject({ allowed: false, status: 403 });
    expect(await runAuthorize(unionAdminOfA, 'roles.update')).toMatchObject({ allowed: false, status: 403 });
    expect(await runAuthorize(unionAdminOfA, '*')).toMatchObject({ allowed: false, status: 403 });
    expect(await runAuthorize(unionAdminOfA, 'system.configure')).toMatchObject({ allowed: false, status: 403 });
  });

  it('manages levels 1 to 4, not level 0', async () => {
    await expect(hierarchicalAuthService.getUserManagedLevels(unionAdminOfA)).resolves.toEqual([1, 2, 3, 4]);
  });
});

describe('a union admin keeps full rights inside its own union', () => {
  it('reads and updates its union, but does not delete it', async () => {
    await expect(can(A.union, 'read')).resolves.toBe(true);
    await expect(can(A.union, 'update')).resolves.toBe(true);
    await expect(can(A.union, 'delete')).resolves.toBe(false);
  });

  it('manages every conference, church, team and service below it', async () => {
    for (const path of [A.conference, A.church, A.team, A.service]) {
      for (const action of ['read', 'update', 'delete']) {
        await expect(can(path, action)).resolves.toBe(true);
      }
    }
    await expect(hierarchicalAuthService.canUserCreateUnder(unionAdminOfA, A.union, 1)).resolves.toBe(true);
    await expect(hierarchicalAuthService.canUserCreateUnder(unionAdminOfA, A.conference, 2)).resolves.toBe(true);
    await expect(hierarchicalAuthService.canUserCreateUnder(unionAdminOfA, A.church, 3)).resolves.toBe(true);
    await expect(
      hierarchicalAuthService.canUserActOnChildLevel(unionAdminOfA, A.team, 4, 'update')
    ).resolves.toBe(true);
  });

  it('passes every authorize() gate its admin-panel screens use', async () => {
    // Users (with the role list in the user form), events, volunteer opportunities,
    // team types, teams, media and the public-site editor.
    for (const permission of [
      'users.read',
      'users.create',
      'users.update',
      'users.delete',
      'users.assign_role',
      'roles.read',
      'services.manage',
      'teams.read',
      'teams.manage',
      'teams.delete',
      'media.read',
      'media.upload',
      'media.delete',
      'page_content.manage',
    ]) {
      expect(await runAuthorize(unionAdminOfA, permission)).toMatchObject({ allowed: true });
    }
  });
});
