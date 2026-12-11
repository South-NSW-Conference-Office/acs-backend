// Simplified Authorization Service for Hierarchical System
const Union = require('../models/Union');
const Conference = require('../models/Conference');
const Church = require('../models/Church');

/**
 * Authorization Service
 * Simplified version for the new hierarchical Union/Conference/Church system
 */
class AuthorizationService {
  /**
   * Check if user is a superadmin (has super_admin role or wildcard permissions)
   * @param {Object} user - User object with populated organizations
   * @returns {Boolean} - True if user is superadmin
   */
  isSuperAdmin(user) {
    if (!user) {
      return false;
    }

    // Check direct super admin flag
    if (this.hasSuperAdminFlag(user)) {
      return true;
    }

    return this.liveOrgAssignments(user).some((assignment) =>
      this.isSuperAdminRole(assignment.role)
    );
  }

  /**
   * Whether an assignment still grants anything: one past its expiresAt does not,
   * nor one whose role was switched off or deleted (DELETE /api/roles/:id only
   * sets isActive false).
   * @param {Object} assignment - A union, conference or church assignment
   * @param {Date} [now]
   * @returns {Boolean}
   */
  isLiveAssignment(assignment, now = new Date()) {
    return (
      Boolean(assignment) &&
      (!assignment.expiresAt || new Date(assignment.expiresAt) > now) &&
      !isSwitchedOff(assignment.role)
    );
  }

  /**
   * The union, conference and church assignments that still grant something.
   * Everything that resolves a user's role or place in the hierarchy reads them
   * through here, so an expired grant counts nowhere (lint:
   * acs/org-assignments-via-service).
   * @param {Object} user - User object
   * @returns {Array} - Live assignments, union first, then conference, then church
   */
  liveOrgAssignments(user) {
    if (!user) return [];
    const now = new Date();
    return [
      ...(user.unionAssignments || []),
      ...(user.conferenceAssignments || []),
      ...(user.churchAssignments || []),
    ].filter((assignment) => this.isLiveAssignment(assignment, now));
  }

  /**
   * Whether a Role document is the super admin role (not whether a person is).
   * @param {Object} role - Role document or populated role
   * @returns {Boolean}
   */
  isSuperAdminRole(role) {
    return Boolean(role) && role.name === 'super_admin';
  }

  /**
   * Whether the stored isSuperAdmin flag is set. Only for code that grants,
   * revokes or reports the flag itself. To decide access use isSuperAdmin(user),
   * which also counts a super_admin role assignment.
   * @param {Object} user - User object
   * @returns {Boolean}
   */
  hasSuperAdminFlag(user) {
    return Boolean(user) && user.isSuperAdmin === true;
  }

  /**
   * Check if user has specific permission
   * @param {Object} user - User object
   * @param {String} permission - Permission to check
   * @returns {Boolean} - True if user has permission
   */
  hasPermission(user, permission) {
    if (!user) {
      return false;
    }

    // Super admin has all permissions
    if (this.isSuperAdmin(user)) {
      return true;
    }

    // Check if user has the specific permission
    return this.liveOrgAssignments(user).some(
      (assignment) =>
        assignment.role &&
        assignment.role.permissions &&
        assignment.role.permissions.includes(permission)
    );
  }

  /**
   * Get user's accessible union IDs
   * @param {Object} user - User object
   * @returns {Array} - Array of union IDs user can access
   */
  async getUserUnionAccess(user) {
    if (!user) return [];

    // Super admin can access all unions
    if (this.isSuperAdmin(user)) {
      const unions = await Union.find({ isActive: true });
      return unions.map((u) => u._id.toString());
    }

    // Get union IDs from user assignments
    const unionIds = new Set();

    const live = (assignments) =>
      (assignments || []).filter((assignment) => this.isLiveAssignment(assignment));

    // Direct union assignments
    if (user.unionAssignments) {
      for (const assignment of live(user.unionAssignments)) {
        unionIds.add(assignment.union.toString());
      }
    }

    // Conference assignments - get their unions
    if (user.conferenceAssignments) {
      for (const assignment of live(user.conferenceAssignments)) {
        try {
          const conference = await Conference.findById(assignment.conference);
          if (conference) {
            unionIds.add(conference.unionId.toString());
          }
        } catch (error) {
          // console.warn(`Error resolving conference ${assignment.conference}:`, error.message);
        }
      }
    }

    // Church assignments - get their unions
    if (user.churchAssignments) {
      for (const assignment of live(user.churchAssignments)) {
        try {
          const church = await Church.findById(assignment.church);
          if (church) {
            unionIds.add(church.unionId.toString());
          }
        } catch (error) {
          // console.warn(`Error resolving church ${assignment.church}:`, error.message);
        }
      }
    }

    return Array.from(unionIds);
  }

  /**
   * Get user's accessible conference IDs
   * @param {Object} user - User object
   * @returns {Array} - Array of conference IDs user can access
   */
  async getUserConferenceAccess(user) {
    if (!user) return [];

    // Super admin can access all conferences
    if (this.isSuperAdmin(user)) {
      const conferences = await Conference.find({ isActive: true });
      return conferences.map((c) => c._id.toString());
    }

    const conferenceIds = new Set();

    // Union assignments - get all conferences in union
    if (user.unionAssignments) {
      for (const assignment of user.unionAssignments) {
        try {
          const conferences = await Conference.find({
            unionId: assignment.union,
          });
          conferences.forEach((c) => conferenceIds.add(c._id.toString()));
        } catch (error) {
          // console.warn(`Error resolving union ${assignment.union}:`, error.message);
        }
      }
    }

    // Direct conference assignments
    if (user.conferenceAssignments) {
      for (const assignment of user.conferenceAssignments) {
        conferenceIds.add(assignment.conference.toString());
      }
    }

    // Church assignments - get their conferences
    if (user.churchAssignments) {
      for (const assignment of user.churchAssignments) {
        try {
          const church = await Church.findById(assignment.church);
          if (church) {
            conferenceIds.add(church.conferenceId.toString());
          }
        } catch (error) {
          // console.warn(`Error resolving church ${assignment.church}:`, error.message);
        }
      }
    }

    return Array.from(conferenceIds);
  }

  /**
   * Get user's accessible church IDs
   * @param {Object} user - User object
   * @returns {Array} - Array of church IDs user can access
   */
  async getUserChurchAccess(user) {
    if (!user) return [];

    // Super admin can access all churches
    if (this.isSuperAdmin(user)) {
      const churches = await Church.find({ isActive: true });
      return churches.map((c) => c._id.toString());
    }

    const churchIds = new Set();
    const live = (assignments) =>
      (assignments || []).filter((assignment) => this.isLiveAssignment(assignment));

    // Union assignments - get all churches in union
    if (user.unionAssignments) {
      for (const assignment of live(user.unionAssignments)) {
        try {
          const conferences = await Conference.find({
            unionId: assignment.union,
            isActive: true,
          });
          for (const conference of conferences) {
            const churches = await Church.find({
              conferenceId: conference._id,
              isActive: true,
            });
            churches.forEach((c) => churchIds.add(c._id.toString()));
          }
        } catch (error) {
          // console.warn(`Error resolving union ${assignment.union}:`, error.message);
        }
      }
    }

    // Conference assignments - get all churches in conference
    if (user.conferenceAssignments) {
      for (const assignment of live(user.conferenceAssignments)) {
        try {
          const churches = await Church.find({
            conferenceId: assignment.conference,
            isActive: true,
          });
          churches.forEach((c) => churchIds.add(c._id.toString()));
        } catch (error) {
          // console.warn(`Error resolving conference ${assignment.conference}:`, error.message);
        }
      }
    }

    // Direct church assignments
    if (user.churchAssignments) {
      for (const assignment of live(user.churchAssignments)) {
        churchIds.add(assignment.church.toString());
      }
    }

    return Array.from(churchIds);
  }

  /**
   * Check if user can access a specific union
   * @param {Object} user - User object
   * @param {String} unionId - Union ID to check
   * @returns {Boolean} - True if user can access the union
   */
  async canAccessUnion(user, unionId) {
    const accessibleUnions = await this.getUserUnionAccess(user);
    return accessibleUnions.includes(unionId.toString());
  }

  /**
   * Check if user can access a specific conference
   * @param {Object} user - User object
   * @param {String} conferenceId - Conference ID to check
   * @returns {Boolean} - True if user can access the conference
   */
  async canAccessConference(user, conferenceId) {
    const accessibleConferences = await this.getUserConferenceAccess(user);
    return accessibleConferences.includes(conferenceId.toString());
  }

  /**
   * Check if user can access a specific church
   * @param {Object} user - User object
   * @param {String} churchId - Church ID to check
   * @returns {Boolean} - True if user can access the church
   */
  async canAccessChurch(user, churchId) {
    const accessibleChurches = await this.getUserChurchAccess(user);
    return accessibleChurches.includes(churchId.toString());
  }

  /**
   * Whether `caller` may act on the user `target`. The one rule for every user
   * route:
   *
   *   read    themselves, or someone whose every role sits in the caller's branch
   *           at the caller's level or below. Never upward.
   *   manage  someone whose every role sits in the caller's branch and below the
   *           caller's role. Never themselves, never a peer.
   *   assign  as manage: give them a role or a team.
   *
   * Someone with no role at all sits in no branch. They are only for the admin
   * who left them so (`unassignedBy`: created them without one, or removed the
   * last one), who had their say over them already; the admin panel removes a
   * user's old role before it adds the new one. Anyone else giving a role-less
   * account its first role would make it theirs to take over or delete.
   *
   * A role is a union, conference or church assignment, or an active team
   * membership: a pending invitation grants nothing, so it neither places the
   * user in a branch nor keeps their own admins out.
   *
   * A super admin may do anything, and only a super admin may touch one.
   * Authority comes from the caller's unexpired union, conference and church
   * roles: reading needs a users.* permission, the rest one beyond users.read. Both users need their roles and the
   * hierarchyPath of every entity and team populated: authenticateToken and
   * findUserForAuthority load them so.
   * @param {Object} caller - The signed-in user
   * @param {Object|null} target - The user acted on
   * @param {'read'|'manage'|'assign'} action
   * @returns {Boolean}
   */
  canActOnUser(caller, target, action) {
    if (this.isSuperAdmin(caller)) return true;
    if (!caller || !target) return false;
    if (idOf(caller) === idOf(target)) return action === 'read';
    if (this.isSuperAdmin(target)) return false;

    const authority = authorityOf(caller, action, this);
    const positions = positionsOf(target);
    if (positions.length === 0) {
      return authority.length > 0 && idOf(target.unassignedBy) === idOf(caller);
    }

    const fits = action === 'read' ? isAtOrBelow : isBelow;
    return positions.every(
      (position) =>
        position.path &&
        isRole(position.role) &&
        authority.some(
          (held) =>
            isWithin(position.path, held.path) && fits(position.role, held.role)
        )
    );
  }

  /**
   * Whether `caller` may give `role` at `entity`: inside their branch, below
   * their own role, and carrying no permission their own role lacks. Only a
   * super admin may give super_admin, and nobody gives a role that was switched
   * off or deleted.
   * @param {Object} caller - The signed-in user, populated as for canActOnUser
   * @param {Object} role - Role document
   * @param {Object} entity - Union, Conference or Church document
   * @returns {Boolean}
   */
  canGrantRole(caller, role, entity) {
    if (isSwitchedOff(role)) return false;
    if (this.isSuperAdminRole(role)) return this.isSuperAdmin(caller);
    if (this.isSuperAdmin(caller)) return true;
    if (!isRole(role) || !entity?.hierarchyPath) return false;

    return authorityOf(caller, 'assign', this).some(
      (held) =>
        isWithin(entity.hierarchyPath, held.path) &&
        isBelow(role, held.role) &&
        (role.permissions || []).every((permission) =>
          covers(held.role.permissions || [], permission)
        )
    );
  }

  /**
   * The entries of `permissions` that `caller` does not hold through a live
   * union, conference or church role. Nobody writes into a role a permission
   * they lack (routes/roles.js); a super admin lacks none, and only a super
   * admin writes '*'.
   * @param {Object} caller - The signed-in user, roles populated
   * @param {Array<String>} permissions
   * @returns {Array<String>}
   */
  missingPermissions(caller, permissions) {
    if (this.isSuperAdmin(caller)) return [];
    const held = this.liveOrgAssignments(caller).flatMap(
      (assignment) => assignment.role?.permissions || []
    );
    return permissions.filter((permission) => !covers(held, permission));
  }

  /**
   * Whether `caller`, who manages the team at `place`, may put `target` in it.
   * Joining places the user there, so it must neither hand a stranger to the
   * team's admins nor take the user from their own. Either the caller may give
   * the user a role ('assign'), or the team sits inside every place the user
   * already holds, so the same admins manage them afterwards. A team leader
   * has no say over users, so the second is how they add their own church's
   * people.
   * @param {Object} caller - The signed-in user, populated as for canActOnUser
   * @param {Object|null} target - The user to add, as findUserForAuthority loads them
   * @param {Object} place - The team, or for a team not yet created its church (hierarchyPath)
   * @returns {Boolean}
   */
  canAddToTeam(caller, target, place) {
    if (this.canActOnUser(caller, target, 'assign')) return true;
    if (!target || this.isSuperAdmin(target) || !place?.hierarchyPath) {
      return false;
    }
    const positions = positionsOf(target);
    return (
      positions.length > 0 &&
      positions.every(
        (position) =>
          position.path && isWithin(place.hierarchyPath, position.path)
      )
    );
  }

  /**
   * Load a user the way canActOnUser needs them.
   * @param {String} userId
   * @returns {Promise<Object|null>}
   */
  async findUserForAuthority(userId) {
    const User = require('../models/User');
    try {
      return await populateForAuthority(User.findById(userId));
    } catch (error) {
      // A malformed id names nobody: null, so the route refuses it like any
      // stranger instead of answering 500.
      if (error.name === 'CastError') return null;
      throw error;
    }
  }

  /**
   * Load the users matching `filter` the way canActOnUser needs them.
   * @param {Object} filter - Mongo filter on User
   * @returns {Promise<Array>}
   */
  findUsersForAuthority(filter) {
    const User = require('../models/User');
    return populateForAuthority(User.find(filter));
  }

  /**
   * Legacy method for backward compatibility - now just returns empty array
   * @param {Object} user - User object
   * @returns {Array} - Empty array (organizations are now unions/conferences/churches)
   * @deprecated Use getUserUnionAccess, getUserConferenceAccess, or getUserChurchAccess instead
   */
  async getUserOrganizationAccess() {
    // getUserOrganizationAccess is deprecated. Use hierarchical access methods instead.
    return [];
  }

  /**
   * Legacy method for backward compatibility - always returns false
   * @param {Object} user - User object
   * @param {String} organizationId - Organization ID
   * @returns {Boolean} - Always false (use hierarchical methods instead)
   * @deprecated Use canAccessUnion, canAccessConference, or canAccessChurch instead
   */
  async canAccessOrganization() {
    // canAccessOrganization is deprecated. Use hierarchical access methods instead.
    return false;
  }
}

// --- Who may act on which user (canActOnUser, canGrantRole) ---

// What canActOnUser reads on a user: each role, and the hierarchyPath of each
// entity and team.
const populateForAuthority = (query) =>
  query
    .populate('unionAssignments.role conferenceAssignments.role churchAssignments.role')
    .populate({ path: 'unionAssignments.union', select: 'hierarchyPath' })
    .populate({ path: 'conferenceAssignments.conference', select: 'hierarchyPath' })
    .populate({ path: 'churchAssignments.church', select: 'hierarchyPath' })
    .populate({ path: 'teamAssignments.teamId', select: 'hierarchyPath' });

const ASSIGNMENT_LISTS = [
  ['unionAssignments', 'union'],
  ['conferenceAssignments', 'conference'],
  ['churchAssignments', 'church'],
];

// A team role (leader, coordinator, member) sits below every church role and
// manages no one.
const TEAM_ROLE = { hierarchyLevel: 3, canManage: [], permissions: [] };

const idOf = (value) => String(value?._id ?? value);

const isRole = (role) => typeof role?.hierarchyLevel === 'number';

// A role switched off (PUT /api/roles/:id {isActive:false}) or deleted (DELETE
// sets isActive false) grants nothing. Only a populated role can tell.
const isSwitchedOff = (role) => role?.isActive === false;

// Every place a user holds a role: the entity's hierarchyPath and the role. A
// team counts only while the membership is active: anyone who manages a team
// can invite anyone, and that invitation grants nothing until accepted.
function positionsOf(user) {
  const positions = [];
  for (const [list, entity] of ASSIGNMENT_LISTS) {
    for (const assignment of user[list] || []) {
      positions.push({
        path: assignment[entity]?.hierarchyPath,
        role: assignment.role,
        assignment,
      });
    }
  }
  for (const assignment of user.teamAssignments || []) {
    if (assignment.status !== 'active') continue;
    positions.push({ path: assignment.teamId?.hierarchyPath, role: TEAM_ROLE });
  }
  return positions;
}

// The positions that let a user take `action` on other users: live
// (service.isLiveAssignment) union, conference and church roles. A permission
// scoped to a team (users.read:team) gives nothing here: the team routes check
// those. Nor does '*': super admins are let through before this.
function authorityOf(user, action, service) {
  const grants = (permission) =>
    permission.startsWith('users.') &&
    !permission.endsWith(':team') &&
    (action === 'read' || !permission.startsWith('users.read'));
  return positionsOf(user).filter(
    ({ path, role, assignment }) =>
      path &&
      isRole(role) &&
      service.isLiveAssignment(assignment) &&
      (role.permissions || []).some(grants)
  );
}

const isWithin = (path, branch) =>
  path === branch || path.startsWith(`${branch}/`);

// `role` can do strictly less than `than`: a lower level, or the same level and
// fewer of the levels it manages (church_viewer below church_admin).
function isBelow(role, than) {
  if (role.hierarchyLevel !== than.hierarchyLevel) {
    return role.hierarchyLevel > than.hierarchyLevel;
  }
  const manages = role.canManage || [];
  const theirs = than.canManage || [];
  return (
    manages.length < theirs.length &&
    manages.every((level) => theirs.includes(level))
  );
}

const isAtOrBelow = (role, than) => role.hierarchyLevel >= than.hierarchyLevel;

// Whether the permission list `held` covers `permission`: the same resource and
// action, or `manage` or `*` on that resource, the way authorize() matches them.
// The scope (':own', ':subordinate') is not compared: a role is given inside the
// giver's branch and below their role. '*' alone, the super admin's, is covered
// by no list.
function covers(held, permission) {
  const parse = (value) => {
    const [resource, rest = ''] = String(value).split('.');
    return [resource, rest.split(':')[0]];
  };
  const [resource, action] = parse(permission);
  if (!action) return false;
  return held.some((own) => {
    const [ownResource, ownAction] = parse(own);
    return (
      ownResource === resource &&
      (ownAction === action || ownAction === 'manage' || ownAction === '*')
    );
  });
}

module.exports = new AuthorizationService();
