const { authorize } = require('../middleware/auth');
const authorizationService = require('../services/authorizationService');
const hierarchicalAuthService = require('../services/hierarchicalAuthService');

// DELETE /api/roles/:id only sets isActive false, and PUT /api/roles/:id can
// switch a role off. Nothing that decides access read isActive, so a switched-off
// role kept working for everyone who held it, and a deleted role could still be
// given out. authorizationService.isLiveAssignment now refuses an assignment whose
// role is switched off, so every resolver that reads liveOrgAssignments (authorize,
// the hierarchy service, canActOnUser, isSuperAdmin) ignores it, and canGrantRole
// refuses the role itself.
//
// Users are built the way authenticateToken leaves them (roles and entities
// populated), so no lookup is attempted. The decisions are the real code.

const CONFERENCE_ADMIN = {
  _id: 'role-conference-admin',
  name: 'conference_admin',
  level: 'conference',
  hierarchyLevel: 1,
  canManage: [2, 3, 4],
  permissions: ['churches.create:subordinate', 'churches.update:subordinate', 'users.manage:subordinate'],
};
const CHURCH_ADMIN = {
  _id: 'role-church-admin',
  name: 'church_admin',
  level: 'church',
  hierarchyLevel: 2,
  canManage: [3, 4],
  permissions: ['churches.update:own', 'users.manage:own'],
};
const SUPER_ADMIN = { _id: 'role-super', name: 'super_admin', hierarchyLevel: 0, canManage: [1, 2, 3, 4], permissions: ['*'] };

const CONF = { _id: 'c1', hierarchyPath: 'u1/c1' };
const CHURCH = { _id: 'ch1', hierarchyPath: 'u1/c1/ch1' };

const conferenceAdmin = (isActive) => ({
  _id: 'conf-admin',
  teamAssignments: [],
  conferenceAssignments: [{ role: { ...CONFERENCE_ADMIN, isActive }, conference: CONF }],
});
const churchAdmin = { _id: 'church-admin', teamAssignments: [], churchAssignments: [{ role: CHURCH_ADMIN, church: CHURCH }] };

async function runAuthorize(user, permission) {
  const req = { user, headers: {}, params: {}, body: {} };
  const res = { status() { return this; }, json() { return this; } };
  let allowed = false;
  await authorize(permission)(req, res, () => {
    allowed = true;
  });
  return allowed;
}

describe('a role that was switched off grants nothing', () => {
  it('a live conference_admin role works (control)', async () => {
    const user = conferenceAdmin(true);
    expect(await runAuthorize(user, 'churches.create')).toBe(true);
    await expect(hierarchicalAuthService.canUserManageEntity(user, CHURCH.hierarchyPath, 'update')).resolves.toBe(true);
    expect(authorizationService.canActOnUser(user, churchAdmin, 'manage')).toBe(true);
    expect(authorizationService.canGrantRole(user, CHURCH_ADMIN, CHURCH)).toBe(true);
  });

  it('the same role switched off passes no gate', async () => {
    const user = conferenceAdmin(false);
    expect(await runAuthorize(user, 'churches.create')).toBe(false);
    await expect(hierarchicalAuthService.canUserManageEntity(user, CHURCH.hierarchyPath, 'update')).resolves.toBe(false);
    await expect(hierarchicalAuthService.canUserCreateUnder(user, CONF.hierarchyPath, 2)).resolves.toBe(false);
    expect(authorizationService.canActOnUser(user, churchAdmin, 'manage')).toBe(false);
    expect(authorizationService.canGrantRole(user, CHURCH_ADMIN, CHURCH)).toBe(false);
  });

  it('a switched-off super_admin role makes nobody a super admin', () => {
    const holder = { _id: 'sa', unionAssignments: [{ role: { ...SUPER_ADMIN, isActive: false }, union: { _id: 'u1', hierarchyPath: 'u1' } }] };
    expect(authorizationService.isSuperAdmin(holder)).toBe(false);
    expect(authorizationService.isSuperAdmin({ ...holder, unionAssignments: [{ ...holder.unionAssignments[0], role: SUPER_ADMIN }] })).toBe(true);
  });
});

describe('a role that was switched off or deleted cannot be given', () => {
  const superAdmin = { _id: 'flag', isSuperAdmin: true };
  const deleted = { ...CHURCH_ADMIN, isActive: false };

  it('not by the admin above it, nor by a super admin', () => {
    expect(authorizationService.canGrantRole(conferenceAdmin(true), deleted, CHURCH)).toBe(false);
    expect(authorizationService.canGrantRole(superAdmin, deleted, CHURCH)).toBe(false);
    expect(authorizationService.canGrantRole(superAdmin, CHURCH_ADMIN, CHURCH)).toBe(true);
  });
});
