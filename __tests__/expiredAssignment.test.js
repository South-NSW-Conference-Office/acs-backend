const { authorize } = require('../middleware/auth');
const authorizationService = require('../services/authorizationService');
const hierarchicalAuthService = require('../services/hierarchicalAuthService');

// models/User.js gives every union, conference and church assignment an
// expiresAt, and nothing read it. A conference_admin grant that expired 30 days
// ago still created churches, because each resolver built its own list of the
// user's assignments. They now all read authorizationService.liveOrgAssignments.
//
// The user is built the way authenticateToken leaves it: role and conference
// populated, so no lookup is attempted. authorize() and the hierarchy service are
// the real code.

const DAY = 24 * 3600 * 1000;

const CONFERENCE_ADMIN = {
  _id: 'role-conference-admin',
  name: 'conference_admin',
  displayName: 'Conference Administrator',
  level: 'conference',
  hierarchyLevel: 1,
  canManage: [2, 3, 4],
  permissions: ['churches.create:subordinate', 'conferences.read:own'],
};

const SUPER_ADMIN = { _id: 'role-super', name: 'super_admin', hierarchyLevel: 0, permissions: ['*'] };

const conferenceAdmin = (expiresAt) => ({
  _id: 'user-1',
  teamAssignments: [],
  conferenceAssignments: [
    { role: CONFERENCE_ADMIN, conference: { _id: 'c1', hierarchyPath: 'u1/c1' }, expiresAt },
  ],
});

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
  return { allowed, status };
}

describe('an expired assignment grants nothing', () => {
  it('a live conference_admin grant creates a church in its conference', async () => {
    const user = conferenceAdmin(undefined);
    expect((await runAuthorize(user, 'churches.create')).allowed).toBe(true);
    await expect(hierarchicalAuthService.canUserCreateUnder(user, 'u1/c1', 2)).resolves.toBe(true);
  });

  it('a grant with an expiry still ahead counts', async () => {
    const user = conferenceAdmin(new Date(Date.now() + 30 * DAY));
    expect((await runAuthorize(user, 'churches.create')).allowed).toBe(true);
    await expect(hierarchicalAuthService.getUserHierarchyPath(user)).resolves.toBe('u1/c1');
  });

  it('the same grant expired 30 days ago is refused everywhere', async () => {
    const user = conferenceAdmin(new Date(Date.now() - 30 * DAY));

    expect(await runAuthorize(user, 'churches.create')).toEqual({ allowed: false, status: 403 });
    await expect(hierarchicalAuthService.canUserCreateUnder(user, 'u1/c1', 2)).resolves.toBe(false);
    await expect(hierarchicalAuthService.getUserHighestAssignment(user)).resolves.toBeNull();
    await expect(hierarchicalAuthService.getUserHierarchyPath(user)).resolves.toBeNull();
    await expect(hierarchicalAuthService.getUserHighestLevel(user)).resolves.toBe(999);
  });

  it('an expired super_admin role assignment is not a super admin', () => {
    const expired = {
      unionAssignments: [{ role: SUPER_ADMIN, union: { _id: 'u1' }, expiresAt: new Date(Date.now() - DAY) }],
    };
    const live = { unionAssignments: [{ role: SUPER_ADMIN, union: { _id: 'u1' } }] };

    expect(authorizationService.isSuperAdmin(expired)).toBe(false);
    expect(authorizationService.isSuperAdmin(live)).toBe(true);
  });
});
