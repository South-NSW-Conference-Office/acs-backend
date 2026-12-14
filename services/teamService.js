const Team = require('../models/Team');
const User = require('../models/User');
const Service = require('../models/Service');
const hierarchicalAuthService = require('./hierarchicalAuthService');
const authorizationService = require('./authorizationService');
const { isObjectIdHex } = require('../utils/objectId');

// The user's active membership of a team. teamAssignments[].teamId is a Team
// document once authenticateToken has populated it, so compare ids, never
// `teamId.toString()`: on a document that is the whole object, and it matched
// nothing.
const activeMembership = (user, teamId) =>
  (user?.teamAssignments || []).find(
    (assignment) =>
      assignment.status === 'active' &&
      String(assignment.teamId?._id ?? assignment.teamId) === String(teamId)
  );

// What a team's managers get back about the member they added, changed or
// removed: what the member list shows them, never the whole account. The whole
// record went back, so a leader read a super admin's account by adding them.
const memberView = (user) => ({ _id: user._id, name: user.name, email: user.email });

// Leads the team: the leader it names, or an active leader by assignment (as
// authorizeWithTeam and /api/assignments count them). Only leaderId counted, so
// a leader by assignment, the usual case, could not edit their own team or its
// members.
const leadsTeam = (team, user) =>
  team.leaderId?.toString() === user._id.toString() ||
  activeMembership(user, team._id)?.role === 'leader';

class TeamService {
  /**
   * Create a new team
   *
   * NOTE: nothing calls this — POST /teams builds the team through Team.createTeam
   * instead. Before wiring it up, fix the check below: it asks whether the user can
   * create *a church*, because it names the church as the target of a 'create'. That
   * is the bug that denied church admins their own teams; the route now uses
   * hierarchicalAuthService.canUserCreateUnder(user, church.hierarchyPath, 3).
   */
  static async createTeam(data, createdBy) {
    const { churchId, leaderId, name, type, description } = data;

    // Validate church exists and user has permission
    const hasPermission = await hierarchicalAuthService.canUserManageEntityById(
      createdBy,
      'church',
      churchId,
      'create'
    );

    if (!hasPermission) {
      throw new Error('Insufficient permissions to create team in this church');
    }

    // Validate leader if specified
    if (leaderId) {
      const leader = await User.findById(leaderId);
      if (!leader) {
        throw new Error('Leader not found');
      }

      // Check if leader belongs to the church hierarchy
      const canAccess = await hierarchicalAuthService.canUserManageEntityById(
        leader,
        'church',
        churchId,
        'read'
      );

      if (!canAccess) {
        throw new Error('Leader must have access to this church');
      }
    }

    // Create team
    const team = await Team.createTeam({
      name,
      churchId,
      category: type || 'acs',
      leaderId,
      description,
      createdBy: createdBy._id,
    });

    return team;
  }

  /**
   * Update team details
   */
  static async updateTeam(teamId, updates, updatedBy) {
    const team = await Team.findById(teamId);
    if (!team) {
      throw new Error('Team not found');
    }

    // Check permissions
    const hasPermission = await hierarchicalAuthService.canUserManageEntityById(
      updatedBy,
      'church',
      team.churchId,
      'update'
    );

    if (!hasPermission && !leadsTeam(team, updatedBy)) {
      throw new Error('Insufficient permissions to update this team');
    }

    // Update allowed fields
    const allowedUpdates = [
      'name',
      'description',
      'leaderId',
      'location',
      'settings',
      'metadata',
    ];
    const updateFields = {};

    for (const field of allowedUpdates) {
      if (updates[field] !== undefined) {
        updateFields[field] = updates[field];
      }
    }

    // The client sends team type as `type`; it's stored as `category`.
    if (updates.type !== undefined) {
      updateFields.category = updates.type;
    }

    // Handle church reassignment (moving the team within the hierarchy).
    if (
      updates.churchId &&
      updates.churchId.toString() !== team.churchId.toString()
    ) {
      const Church = require('../models/Church');
      const newChurch = await Church.findById(updates.churchId);

      if (!newChurch) {
        throw new Error('Church not found');
      }
      if (!newChurch.isActive) {
        throw new Error('Cannot assign team to inactive church');
      }

      // The destination must be a church the user manages. Being the team's
      // leader is not enough: that let a leader move their team into any church,
      // another union's included.
      const canManageTarget =
        await hierarchicalAuthService.canUserManageEntityById(
          updatedBy,
          'church',
          newChurch._id,
          'update'
        );
      if (!canManageTarget) {
        throw new Error('Insufficient permissions to move team to this church');
      }

      updateFields.churchId = newChurch._id;
      // findByIdAndUpdate bypasses the model's pre-validate hook, so recompute
      // the hierarchy path here to keep it consistent with the new church.
      updateFields.hierarchyPath = `${newChurch.hierarchyPath}/team_${team._id}`;
    }

    updateFields.updatedBy = updatedBy._id;

    // Validate new leader if changing
    if (updateFields.leaderId) {
      const leader = await User.findById(updateFields.leaderId);
      if (!leader) {
        throw new Error('New leader not found');
      }

      const canAccess = await hierarchicalAuthService.canUserManageEntityById(
        leader,
        'church',
        team.churchId,
        'read'
      );

      if (!canAccess) {
        throw new Error('New leader must have access to this church');
      }
    }

    // Convert nested objects to dot-notation to avoid wiping siblings
    const dotFields = {};
    for (const [key, value] of Object.entries(updateFields)) {
      if (
        value !== null &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        !(value instanceof Date) &&
        !isObjectIdHex(value)
      ) {
        // Flatten nested object to dot-notation
        for (const [subKey, subVal] of Object.entries(value)) {
          dotFields[`${key}.${subKey}`] = subVal;
        }
      } else {
        dotFields[key] = value;
      }
    }

    // Update team using $set with dot-notation
    await Team.findByIdAndUpdate(
      teamId,
      { $set: dotFields },
      { runValidators: true }
    );

    // Each service copies its team's church and path when saved
    // (models/Service.js), and the service checks and church lists read the
    // copy. Moving only the team left the old church admin editing and archiving
    // its services, and the new one refused.
    if (updateFields.churchId) {
      const services = await Service.find({ teamId: team._id }).select('_id');
      await Promise.all(
        services.map((service) =>
          Service.updateOne(
            { _id: service._id },
            {
              $set: {
                churchId: updateFields.churchId,
                hierarchyPath: `${updateFields.hierarchyPath}/service_${service._id}`,
              },
            },
            { runValidators: true }
          )
        )
      );
    }
    const updated = await Team.findById(teamId)
      .populate('churchId', 'name hierarchyLevel')
      .populate('leaderId', 'name email avatar')
      .populate('createdBy', 'name email');
    return updated;
  }

  /**
   * Add member to team
   */
  static async addTeamMember(teamId, userId, role = 'member', addedBy) {
    const team = await Team.findById(teamId);
    if (!team) {
      throw new Error('Team not found');
    }

    // Check permissions - team leader or church admin can add members
    const hasChurchPermission =
      await hierarchicalAuthService.canUserManageEntityById(
        addedBy,
        'church',
        team.churchId,
        'update'
      );

    const isTeamLeader = leadsTeam(team, addedBy);

    if (!hasChurchPermission && !isTeamLeader) {
      throw new Error('Insufficient permissions to add members to this team');
    }

    // Managing the team is not a say over the person: a leader put a super
    // admin and other unions' admins in their team.
    const target = await authorizationService.findUserForAuthority(userId);
    if (!target) throw new Error('User not found');
    if (!authorizationService.canAddToTeam(addedBy, target, team)) {
      throw new Error('You cannot add this user to the team');
    }

    const user = await team.addMember(userId, role, addedBy._id);

    return { team, user: memberView(user) };
  }

  /**
   * Remove member from team
   */
  static async removeTeamMember(teamId, userId, removedBy) {
    const team = await Team.findById(teamId);
    if (!team) {
      throw new Error('Team not found');
    }

    // Check permissions
    const hasChurchPermission =
      await hierarchicalAuthService.canUserManageEntityById(
        removedBy,
        'church',
        team.churchId,
        'update'
      );

    const isTeamLeader = leadsTeam(team, removedBy);
    const isSelfRemoval = userId === removedBy._id.toString();

    if (!hasChurchPermission && !isTeamLeader && !isSelfRemoval) {
      throw new Error(
        'Insufficient permissions to remove members from this team'
      );
    }

    // Prevent removing team leader unless by church admin
    if (team.leaderId?.toString() === userId && !hasChurchPermission) {
      throw new Error(
        'Cannot remove team leader without church admin permissions'
      );
    }

    // Remove member
    const user = await team.removeMember(userId);

    return { team, user: memberView(user) };
  }

  /**
   * Get teams for church
   */
  static async getChurchTeams(churchId, user, options = {}) {
    // Check if user can view teams in this church
    const hasPermission = await hierarchicalAuthService.canUserManageEntityById(
      user,
      'church',
      churchId,
      'read'
    );

    if (!hasPermission) {
      // Check if user is member of any team in this church
      const userTeams = await Team.getTeamsByUser(user._id);

      const churchTeams = userTeams.filter(
        (team) => team.churchId.toString() === churchId.toString()
      );

      if (churchTeams.length === 0) {
        throw new Error('No permission to view teams in this church');
      }

      // Return only user's teams
      return churchTeams;
    }

    // Return all teams for church
    const allTeams = await Team.getTeamsByChurch(churchId, options);

    return allTeams;
  }

  /**
   * Get team details
   */
  static async getTeamDetails(teamId, user) {
    const team = await Team.findById(teamId)
      .populate('churchId', 'name hierarchyLevel')
      .populate('leaderId', 'name email avatar')
      .populate('createdBy', 'name email')
      .populate('serviceIds', 'name');

    if (!team) {
      throw new Error('Team not found');
    }

    // Check permissions
    const hasChurchPermission =
      await hierarchicalAuthService.canUserManageEntityById(
        user,
        'church',
        team.churchId._id,
        'read'
      );

    // Check if user is an active member of the team
    const isMember = Boolean(activeMembership(user, teamId));

    if (!hasChurchPermission && !isMember) {
      throw new Error('No permission to view this team');
    }

    // Get members if authorized
    let members = [];
    if (hasChurchPermission || isMember) {
      members = await team.getMembers();
    }

    return {
      ...team.toObject(),
      members,
    };
  }

  /**
   * Get user's teams across all organizations
   */
  static async getUserTeams(userId) {
    return Team.getTeamsByUser(userId);
  }

  /**
   * Update team member role
   */
  static async updateMemberRole(teamId, userId, newRole, updatedBy) {
    const team = await Team.findById(teamId);
    if (!team) {
      throw new Error('Team not found');
    }

    // Check permissions
    const hasChurchPermission =
      await hierarchicalAuthService.canUserManageEntityById(
        updatedBy,
        'church',
        team.churchId,
        'update'
      );

    const isTeamLeader = leadsTeam(team, updatedBy);

    if (!hasChurchPermission && !isTeamLeader) {
      throw new Error('Insufficient permissions to update member roles');
    }

    // Update user's team assignment
    const user = await User.findById(userId);
    if (!user) {
      throw new Error('User not found');
    }

    // Only an active membership's role changes. Any row matched, so a pending
    // invitee was made the team's leader before they had accepted.
    const assignment = activeMembership(user, teamId);
    if (!assignment) {
      throw new Error('User is not an active member of this team');
    }

    // Update role
    assignment.role = newRole;
    await user.save();

    // If promoting to leader, update team leader
    if (newRole === 'leader') {
      team.leaderId = userId;
      await team.save();
    }

    return { team, user: memberView(user) };
  }

  /**
   * Search teams
   */
  static async searchTeams(query, user, options = {}) {
    const { churchId, type, includeInactive = false } = options;

    const searchQuery = {};

    // Add text search if query provided
    if (query) {
      searchQuery.$text = { $search: query };
    }

    // Filter by church if specified
    if (churchId) {
      const hasPermission = await hierarchicalAuthService.canUserManageEntityById(
        user,
        'church',
        churchId,
        'read'
      );

      if (!hasPermission) {
        // Return only user's teams
        const userTeams = await Team.getTeamsByUser(user._id);
        return userTeams.filter((team) => {
          if (churchId && team.churchId.toString() !== churchId) {
            return false;
          }
          if (type && team.category !== type) {
            return false;
          }
          if (!includeInactive && !team.isActive) {
            return false;
          }
          return true;
        });
      }

      searchQuery.churchId = churchId;
    } else {
      // Get accessible teams based on user's hierarchy
      const userHierarchy =
        await hierarchicalAuthService.getUserHierarchyPath(user);
      if (userHierarchy) {
        const accessibleTeams = await Team.getAccessibleTeams(userHierarchy);
        searchQuery._id = {
          $in: accessibleTeams.map((team) => team._id),
        };
      } else if (userHierarchy === null) {
        // No org-level role ('' is a super admin): only the user's own active
        // teams. This used to search every team, leader emails included.
        searchQuery._id = {
          $in: (user.teamAssignments || [])
            .filter((assignment) => assignment.status === 'active')
            .map((assignment) => assignment.teamId?._id ?? assignment.teamId),
        };
      }
    }

    // Add filters
    if (type) {
      searchQuery.category = type;
    }

    if (!includeInactive) {
      searchQuery.isActive = true;
    }

    const teams = await Team.find(searchQuery)
      .populate('churchId', 'name')
      .populate('leaderId', 'name email')
      .limit(options.limit || 50)
      .skip(options.skip || 0);

    return teams;
  }
}

module.exports = TeamService;
