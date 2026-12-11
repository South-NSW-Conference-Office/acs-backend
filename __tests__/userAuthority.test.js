// Who may act on which user, and which roles they may give.
//
// The user routes checked neither. A church admin gave themselves super_admin
// through POST /api/users/:userId/roles, planted a reset token on the super admin
// through PUT /api/users/:userId and signed in as them, created accounts holding
// any role in any union through POST /api/users, and deleted the conference admin
// above them, because canAccessUser counted the parent conference as theirs.
//
// The rule now: act only on users whose every role sits inside your branch and
// below your own role, give only roles below your own inside your branch, and
// leave super admins to super admins. Reading may go down to your own level,
// never up.

const authorizationService = require('../services/authorizationService');

const canActOnUser = (...args) => authorizationService.canActOnUser(...args);
const canGrantRole = (...args) => authorizationService.canGrantRole(...args);
const canAddToTeam = (...args) => authorizationService.canAddToTeam(...args);

// The system roles, as Role.createSystemRoles stores them (the parts that matter:
// a giver must hold every permission of the role they give).
const ROLES = {
  super_admin: { name: 'super_admin', hierarchyLevel: 0, canManage: [1, 2, 3, 4], permissions: ['*'] },
  union_admin: { name: 'union_admin', hierarchyLevel: 0, canManage: [1, 2, 3, 4], permissions: ['users.manage:subordinate', 'services.read:subordinate'] },
  conference_admin: { name: 'conference_admin', hierarchyLevel: 1, canManage: [2, 3, 4], permissions: ['users.manage:subordinate', 'services.read:subordinate'] },
  church_admin: { name: 'church_admin', hierarchyLevel: 2, canManage: [3, 4], permissions: ['users.manage:own', 'services.read:own'] },
  church_viewer: { name: 'church_viewer', hierarchyLevel: 2, canManage: [], permissions: ['services.read:public'] },
  team_leader: { name: 'team_leader', hierarchyLevel: 3, canManage: [4], permissions: ['users.read:team'] },
  // A custom role an admin might make.
  church_reader: { name: 'church_reader', hierarchyLevel: 2, canManage: [3, 4], permissions: ['users.read:own'] },
};

// Union A > conferences A1, A2 > churches A1x, A1y, A2x. Union B > B1 > B1x.
const ORG = {
  unionA: { _id: 'uA', hierarchyPath: 'uA' },
  unionB: { _id: 'uB', hierarchyPath: 'uB' },
  confA1: { _id: 'cA1', hierarchyPath: 'uA/cA1' },
  confB1: { _id: 'cB1', hierarchyPath: 'uB/cB1' },
  churchA1x: { _id: 'chA1x', hierarchyPath: 'uA/cA1/chA1x' },
  churchA1y: { _id: 'chA1y', hierarchyPath: 'uA/cA1/chA1y' },
  churchB1x: { _id: 'chB1x', hierarchyPath: 'uB/cB1/chB1x' },
  teamA1x: { _id: 'tA1x', hierarchyPath: 'uA/cA1/chA1x/team_tA1x' },
};

let nextId = 0;
function user(roles = [], extra = {}) {
  const lists = { unionAssignments: [], conferenceAssignments: [], churchAssignments: [] };
  for (const [roleName, entity, more] of roles) {
    const kind = entity.hierarchyPath.split('/').length;
    const [list, key] = [
      ['unionAssignments', 'union'],
      ['conferenceAssignments', 'conference'],
      ['churchAssignments', 'church'],
    ][kind - 1];
    lists[list].push({ [key]: entity, role: ROLES[roleName], ...more });
  }
  nextId += 1;
  return { _id: `user-${nextId}`, teamAssignments: [], ...lists, ...extra };
}

const superAdmin = user([], { isSuperAdmin: true });
const unionAdminA = user([['union_admin', ORG.unionA]]);
const confAdminA1 = user([['conference_admin', ORG.confA1]]);
const churchAdminA1x = user([['church_admin', ORG.churchA1x]]);
const viewerA1x = user([['church_viewer', ORG.churchA1x]]);

describe('a church admin', () => {
  const me = churchAdminA1x;

  it('manages a viewer and a team member of their own church', () => {
    const member = user([], { teamAssignments: [{ teamId: ORG.teamA1x, role: 'member', status: 'active' }] });

    expect(canActOnUser(me, viewerA1x, 'manage')).toBe(true);
    expect(canActOnUser(me, member, 'manage')).toBe(true);
  });

  it('reads but does not manage another admin of the same church', () => {
    const peer = user([['church_admin', ORG.churchA1x]]);

    expect(canActOnUser(me, peer, 'read')).toBe(true);
    expect(canActOnUser(me, peer, 'manage')).toBe(false);
  });

  it('neither reads nor manages the admins above them', () => {
    for (const above of [confAdminA1, unionAdminA]) {
      expect(canActOnUser(me, above, 'read')).toBe(false);
      expect(canActOnUser(me, above, 'manage')).toBe(false);
    }
  });

  it('has no reach into a sibling church or another union', () => {
    const sibling = user([['church_viewer', ORG.churchA1y]]);
    const elsewhere = user([['church_viewer', ORG.churchB1x]]);

    expect(canActOnUser(me, sibling, 'read')).toBe(false);
    expect(canActOnUser(me, elsewhere, 'manage')).toBe(false);
  });

  it('does not manage someone who also holds a role outside their church', () => {
    const twoChurches = user([
      ['church_viewer', ORG.churchA1x],
      ['church_admin', ORG.churchA1y],
    ]);

    expect(canActOnUser(me, twoChurches, 'manage')).toBe(false);
  });

  it('reads but never manages themselves', () => {
    expect(canActOnUser(me, me, 'read')).toBe(true);
    expect(canActOnUser(me, me, 'manage')).toBe(false);
    expect(canActOnUser(me, me, 'assign')).toBe(false);
  });

  it('gives only roles below their own, in their own church', () => {
    expect(canGrantRole(me, ROLES.church_viewer, ORG.churchA1x)).toBe(true);
    expect(canGrantRole(me, ROLES.church_admin, ORG.churchA1x)).toBe(false);
    expect(canGrantRole(me, ROLES.church_viewer, ORG.churchA1y)).toBe(false);
    expect(canGrantRole(me, ROLES.church_viewer, ORG.churchB1x)).toBe(false);
    expect(canGrantRole(me, ROLES.conference_admin, ORG.confA1)).toBe(false);
    expect(canGrantRole(me, ROLES.super_admin, ORG.churchA1x)).toBe(false);
  });
});

describe('a conference admin', () => {
  const me = confAdminA1;

  it('manages the church admins of their conference', () => {
    const below = user([['church_admin', ORG.churchA1y]]);

    expect(canActOnUser(me, churchAdminA1x, 'manage')).toBe(true);
    expect(canActOnUser(me, below, 'manage')).toBe(true);
    expect(canGrantRole(me, ROLES.church_admin, ORG.churchA1x)).toBe(true);
  });

  it('does not manage another conference admin, or anyone in another union', () => {
    const peer = user([['conference_admin', ORG.confA1]]);
    const elsewhere = user([['church_admin', ORG.churchB1x]]);

    expect(canActOnUser(me, peer, 'manage')).toBe(false);
    expect(canActOnUser(me, elsewhere, 'read')).toBe(false);
    expect(canGrantRole(me, ROLES.conference_admin, ORG.confA1)).toBe(false);
    expect(canGrantRole(me, ROLES.church_admin, ORG.churchB1x)).toBe(false);
  });

  it('loses that power when their assignment has expired', () => {
    const expired = user([
      ['conference_admin', ORG.confA1, { expiresAt: new Date(Date.now() - 1000) }],
    ]);

    expect(canActOnUser(expired, churchAdminA1x, 'manage')).toBe(false);
    expect(canGrantRole(expired, ROLES.church_admin, ORG.churchA1x)).toBe(false);
  });
});

describe('a union admin', () => {
  it('manages their conferences but not another union admin or union', () => {
    const peer = user([['union_admin', ORG.unionA]]);
    const otherUnion = user([['conference_admin', ORG.confB1]]);

    expect(canActOnUser(unionAdminA, confAdminA1, 'manage')).toBe(true);
    expect(canActOnUser(unionAdminA, peer, 'manage')).toBe(false);
    expect(canActOnUser(unionAdminA, otherUnion, 'read')).toBe(false);
    expect(canGrantRole(unionAdminA, ROLES.union_admin, ORG.unionA)).toBe(false);
    expect(canGrantRole(unionAdminA, ROLES.super_admin, ORG.unionA)).toBe(false);
  });
});

describe('super admins', () => {
  const roleHolder = user([['super_admin', ORG.unionA]]);

  it('may do anything', () => {
    expect(canActOnUser(superAdmin, unionAdminA, 'manage')).toBe(true);
    expect(canActOnUser(superAdmin, roleHolder, 'manage')).toBe(true);
    expect(canGrantRole(superAdmin, ROLES.super_admin, ORG.unionB)).toBe(true);
  });

  it('are out of everyone else\'s reach, by flag or by role', () => {
    for (const target of [superAdmin, roleHolder]) {
      expect(canActOnUser(unionAdminA, target, 'read')).toBe(false);
      expect(canActOnUser(unionAdminA, target, 'manage')).toBe(false);
    }
  });
});

describe('roles that may only read users, or only their team', () => {
  const reader = user([['church_reader', ORG.churchA1x]]);
  const leader = user([['team_leader', ORG.churchA1x]]);
  const member = user([], { teamAssignments: [{ teamId: ORG.teamA1x, role: 'member', status: 'active' }] });

  it('read but never change or give roles', () => {
    expect(canActOnUser(reader, viewerA1x, 'read')).toBe(true);
    expect(canActOnUser(reader, viewerA1x, 'manage')).toBe(false);
    expect(canActOnUser(reader, user(), 'assign')).toBe(false);
    expect(canGrantRole(reader, ROLES.church_viewer, ORG.churchA1x)).toBe(false);
  });

  it('give a team leader nothing over the rest of the church', () => {
    expect(canActOnUser(leader, member, 'read')).toBe(false);
    expect(canActOnUser(leader, member, 'manage')).toBe(false);
  });
});

// Any admin could give a role-less account its first role ("assign" let them),
// which put it below them: then they changed its email, reset the password and
// signed in as it, or deleted it. Every account made without a role, and every
// user between the admin panel's "remove old role" and "add new role", was open
// to every admin in every union.
describe('a user who holds no role yet', () => {
  const nobody = user();

  it('is no other admin\'s to give a role, read or manage', () => {
    for (const admin of [churchAdminA1x, confAdminA1, unionAdminA]) {
      expect(canActOnUser(admin, nobody, 'assign')).toBe(false);
      expect(canActOnUser(admin, nobody, 'manage')).toBe(false);
      expect(canActOnUser(admin, nobody, 'read')).toBe(false);
    }
  });

  it('stays with the admin who created them without one or removed their last', () => {
    const leftByMe = user([], { unassignedBy: churchAdminA1x._id });

    expect(canActOnUser(churchAdminA1x, leftByMe, 'assign')).toBe(true);
    expect(canActOnUser(churchAdminA1x, leftByMe, 'manage')).toBe(true);
    expect(canActOnUser(confAdminA1, leftByMe, 'assign')).toBe(false);
    expect(canActOnUser(superAdmin, leftByMe, 'assign')).toBe(true);
  });

  it('cannot be claimed by someone with no authority over users', () => {
    expect(canActOnUser(viewerA1x, user([], { unassignedBy: viewerA1x._id }), 'assign')).toBe(false);
  });
});

// A pending team invitation counted as a place the user held: one invitation
// from a team in union A and union B's admins could no longer manage their own
// church admin, and a role-less user it named became that church's to manage.
describe('a pending team invitation', () => {
  const invite = { teamId: ORG.teamA1x, role: 'member', status: 'pending' };

  it('keeps no admin from their own user', () => {
    const churchAdminB1x = user([['church_admin', ORG.churchB1x]], { teamAssignments: [invite] });
    const confAdminB1 = user([['conference_admin', ORG.confB1]]);

    expect(canActOnUser(confAdminB1, churchAdminB1x, 'manage')).toBe(true);
  });

  it('puts no one in the team\'s branch', () => {
    expect(canActOnUser(churchAdminA1x, user([], { teamAssignments: [invite] }), 'manage')).toBe(false);
  });
});

// The team routes asked only whether the caller managed the team: a leader put
// a super admin and another union's admins in their team, and a church admin
// adopted any role-less account by adding it to one.
describe('adding someone to a team', () => {
  const teamLeader = user([], { teamAssignments: [{ teamId: ORG.teamA1x, role: 'leader', status: 'active' }] });

  it('lets an admin add whom they may give a role', () => {
    expect(canAddToTeam(churchAdminA1x, viewerA1x, ORG.teamA1x)).toBe(true);
    expect(canAddToTeam(confAdminA1, user([['church_admin', ORG.churchA1y]]), ORG.teamA1x)).toBe(true);
  });

  it('lets a leader add someone who already belongs to the team\'s church', () => {
    expect(canAddToTeam(teamLeader, viewerA1x, ORG.teamA1x)).toBe(true);
  });

  it('refuses a super admin, another branch\'s user and a role-less account', () => {
    for (const caller of [teamLeader, churchAdminA1x]) {
      expect(canAddToTeam(caller, superAdmin, ORG.teamA1x)).toBe(false);
      expect(canAddToTeam(caller, user([['conference_admin', ORG.confB1]]), ORG.teamA1x)).toBe(false);
      expect(canAddToTeam(caller, user([['church_viewer', ORG.churchA1y]]), ORG.teamA1x)).toBe(false);
      expect(canAddToTeam(caller, user(), ORG.teamA1x)).toBe(false);
    }
  });

  it('refuses someone who also holds a place outside the team\'s church', () => {
    const twoChurches = user([['church_viewer', ORG.churchA1x], ['church_viewer', ORG.churchB1x]]);
    expect(canAddToTeam(teamLeader, twoChurches, ORG.teamA1x)).toBe(false);
  });
});
