const Role = require('../models/Role');
const authorizationService = require('../services/authorizationService');

// A custom role made at level "union" was stored with hierarchyLevel 2: the Role
// default was `levelMap[this.level] || 2`, and union's 0 is falsy. And
// canGrantRole compared only levels, never permissions. So a conference admin
// gave a union-level role, or a church role carrying testimonies.manage, which
// they did not hold themselves. The level now always comes from `level`, stored
// roles included, and the giver's role must hold every permission of the role.
//
// Roles are real Role documents (no database), the system ones as
// Role.createSystemRoles writes them, so a seed change that makes a system role
// ungivable fails here.

async function systemRoles() {
  const roles = {};
  await Role.createSystemRoles.call({
    findOneAndUpdate: async ({ name }, data) => {
      roles[name] = Role.hydrate({ ...data, isActive: true });
    },
  });
  return roles;
}

const UNION = { _id: 'u1', hierarchyPath: 'u1' };
const CONF = { _id: 'c1', hierarchyPath: 'u1/c1' };
const CHURCH = { _id: 'ch1', hierarchyPath: 'u1/c1/ch1' };

const holder = (list, key, role, entity) => ({ _id: `${role.name}-holder`, teamAssignments: [], [list]: [{ [key]: entity, role }] });

let ROLES;
beforeAll(async () => {
  ROLES = await systemRoles();
});

describe('a role ranks by its level', () => {
  it('a new union role is level 0', () => {
    const role = new Role({ name: 'union_staff', displayName: 'Union Staff', level: 'union' });
    expect(role.hierarchyLevel).toBe(0);
    expect(role.canManage).toEqual([1, 2, 3, 4]);
  });

  it('a union role stored at level 2 before the fix reads as level 0', () => {
    const stored = Role.hydrate({ name: 'old_union', level: 'union', hierarchyLevel: 2, canManage: [3, 4] });
    expect(stored.hierarchyLevel).toBe(0);
  });
});

describe('a giver holds every permission of the role they give', () => {
  it('a conference admin gives neither a union role nor one with a permission they lack', () => {
    const confAdmin = holder('conferenceAssignments', 'conference', ROLES.conference_admin, CONF);
    const unionReader = Role.hydrate({
      name: 'old_union', level: 'union', hierarchyLevel: 2, canManage: [3, 4],
      permissions: ['churches.read:subordinate'], isActive: true,
    });
    const testimonyDesk = new Role({ name: 'desk', displayName: 'Desk', level: 'church', permissions: ['testimonies.manage'] });
    const star = new Role({ name: 'star', displayName: 'Star', level: 'church', permissions: ['*'] });

    expect(authorizationService.canGrantRole(confAdmin, unionReader, CHURCH)).toBe(false);
    expect(authorizationService.canGrantRole(confAdmin, testimonyDesk, CHURCH)).toBe(false);
    expect(authorizationService.canGrantRole(confAdmin, star, CHURCH)).toBe(false);
  });

  it('every admin still gives the system roles below them', () => {
    const unionAdmin = holder('unionAssignments', 'union', ROLES.union_admin, UNION);
    const confAdmin = holder('conferenceAssignments', 'conference', ROLES.conference_admin, CONF);
    const churchAdmin = holder('churchAssignments', 'church', ROLES.church_admin, CHURCH);

    expect(authorizationService.canGrantRole(unionAdmin, ROLES.conference_admin, CONF)).toBe(true);
    for (const name of ['church_admin', 'church_viewer', 'team_leader', 'team_member', 'service_coordinator']) {
      expect([name, authorizationService.canGrantRole(unionAdmin, ROLES[name], CHURCH)]).toEqual([name, true]);
      expect([name, authorizationService.canGrantRole(confAdmin, ROLES[name], CHURCH)]).toEqual([name, true]);
    }
    expect(authorizationService.canGrantRole(churchAdmin, ROLES.church_viewer, CHURCH)).toBe(true);
    expect(authorizationService.canGrantRole(churchAdmin, ROLES.team_leader, CHURCH)).toBe(true);
  });
});
