const User = require('../models/User');
const Team = require('../models/Team');
const authorizationService = require('./authorizationService');
const hierarchicalAuthService = require('./hierarchicalAuthService');
const {
  AppError,
  NotFoundError,
  ConflictError,
} = require('../middleware/errorHandler');

// Team roles, lowest first. Assigning never hands out a role above the
// assigner's own.
const TEAM_ROLE_RANK = { member: 1, coordinator: 2, leader: 3 };

const sameId = (a, b) => String(a?._id ?? a) === String(b?._id ?? b);

// The user's active membership of a team, if any. A pending invitee has not
// joined yet.
const activeMembership = (user, teamId) =>
  (user?.teamAssignments || []).find(
    (assignment) => assignment.status === 'active' && sameId(assignment.teamId, teamId)
  );

class UniversalAssignmentService {
  /**
   * Make a user an active member of a team. The routes have checked that
   * `assignedBy` manages the team; this checks they may put this user in it
   * (authorizationService.canAddToTeam).
   * @param {String} userId
   * @param {String} teamId
   * @param {String} role
   * @param {Object} assignedBy - The signed-in user (req.user)
   */
  static async assignUserToTeam(userId, teamId, role = 'member', assignedBy) {
    try {
      // 1. Validate user exists
      const user = await User.findById(userId);
      if (!user) {
        throw new NotFoundError('User');
      }

      // 2. Validate team exists and is active
      const team = await Team.findById(teamId).populate('churchId');
      if (!team) {
        throw new NotFoundError('Team');
      }

      if (!team.isActive) {
        throw new AppError('Cannot assign user to inactive team', 400);
      }

      const target = await authorizationService.findUserForAuthority(userId);
      if (!authorizationService.canAddToTeam(assignedBy, target, team)) {
        throw new AppError('You cannot add this user to the team', 403);
      }

      // 3. Validate role
      const validRoles = ['leader', 'coordinator', 'member'];
      if (!validRoles.includes(role)) {
        throw new AppError('Invalid team role', 400);
      }

      // 4. Check if user is already assigned to this team
      const existingAssignment = user.teamAssignments.find(
        (assignment) => assignment.teamId.toString() === teamId.toString()
      );

      if (existingAssignment) {
        // Update existing assignment
        existingAssignment.role = role;
        existingAssignment.status = 'active';
        existingAssignment.joinedAt = new Date();
        existingAssignment.invitedBy = assignedBy._id;
      } else {
        // Add new team assignment
        user.teamAssignments.push({
          teamId: teamId,
          role: role,
          status: 'active',
          joinedAt: new Date(),
          invitedBy: assignedBy._id,
          permissions: [],
        });
      }

      // 5. Set as primary team if user doesn't have one
      if (!user.primaryTeam) {
        user.primaryTeam = teamId;
      }

      // 6. Save user with new assignment
      await user.save();

      // 7. Update team member count
      await this.updateTeamMemberCount(teamId);

      return {
        success: true,
        assignment: {
          userId: userId,
          teamId: teamId,
          role: role,
          teamName: team.name,
          churchName: team.churchId?.name,
          status: 'active',
        },
      };
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('Failed to assign user to team', 500);
    }
  }

  /**
   * Remove user from team
   */
  static async removeUserFromTeam(userId, teamId) {
    try {
      const user = await User.findById(userId);
      if (!user) {
        throw new NotFoundError('User');
      }

      const team = await Team.findById(teamId);
      if (!team) {
        throw new NotFoundError('Team');
      }

      // Remove team assignment
      const originalLength = user.teamAssignments.length;
      user.teamAssignments = user.teamAssignments.filter(
        (assignment) => assignment.teamId.toString() !== teamId.toString()
      );

      if (user.teamAssignments.length === originalLength) {
        throw new AppError('User is not assigned to this team', 400);
      }

      // Update primary team if it was removed
      if (
        user.primaryTeam &&
        user.primaryTeam.toString() === teamId.toString()
      ) {
        user.primaryTeam =
          user.teamAssignments.length > 0
            ? user.teamAssignments[0].teamId
            : null;
      }

      await user.save();

      // Update team member count
      await this.updateTeamMemberCount(teamId);

      return {
        success: true,
        message: 'User removed from team successfully',
      };
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('Failed to remove user from team', 500);
    }
  }

  /**
   * Move user between teams - no organizational restrictions
   */
  static async moveUserBetweenTeams(
    userId,
    fromTeamId,
    toTeamId,
    newRole = 'member',
    movedBy
  ) {
    try {
      const user = await User.findById(userId).select('teamAssignments');
      if (!user) {
        throw new NotFoundError('User');
      }
      if (!user.teamAssignments.some((a) => sameId(a.teamId, fromTeamId))) {
        throw new AppError('User is not assigned to this team', 400);
      }

      // Join the new team first, while the old one still places the user in
      // the mover's branch. If the mover may not put them there, they stay put.
      const result = await this.assignUserToTeam(
        userId,
        toTeamId,
        newRole,
        movedBy
      );
      if (!sameId(fromTeamId, toTeamId)) {
        await this.removeUserFromTeam(userId, fromTeamId);
      }

      return {
        success: true,
        message: 'User moved between teams successfully',
        assignment: result.assignment,
      };
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('Failed to move user between teams', 500);
    }
  }

  /**
   * Bulk assign multiple users to a team
   */
  static async bulkAssignUsersToTeam(
    userIds,
    teamId,
    role = 'member',
    assignedBy
  ) {
    const results = {
      successful: [],
      failed: [],
    };

    for (const userId of userIds) {
      try {
        const result = await this.assignUserToTeam(
          userId,
          teamId,
          role,
          assignedBy
        );
        results.successful.push({
          userId: userId,
          assignment: result.assignment,
        });
      } catch (error) {
        results.failed.push({
          userId: userId,
          error: error.message,
        });
      }
    }

    return results;
  }

  /**
   * Teams the user may assign people to: every team for a super admin, the
   * teams in their branch for an org admin, and the teams they actively lead.
   * This listed the teams of every church the user had any team assignment in,
   * pending invitations included.
   */
  static async getAssignableTeams(user) {
    try {
      const leading = (user?.teamAssignments || [])
        .filter((assignment) => assignment.status === 'active' && assignment.role === 'leader')
        .map((assignment) => assignment.teamId?._id ?? assignment.teamId);
      return this.findTeamsInScope(user, leading);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('Failed to fetch assignable teams', 500);
    }
  }

  /**
   * Teams the user may see: every team for a super admin, the teams in their
   * branch for an org admin, and the teams they are an active member of.
   */
  static async getAccessibleTeams(user) {
    const memberOf = (user?.teamAssignments || [])
      .filter((assignment) => assignment.status === 'active')
      .map((assignment) => assignment.teamId?._id ?? assignment.teamId);
    return this.findTeamsInScope(user, memberOf);
  }

  static async findTeamsInScope(user, ownTeamIds) {
    const subtree = await hierarchicalAuthService.subtreeFilter(user);
    const branches = [
      ...(subtree ? [subtree] : []),
      ...(ownTeamIds.length > 0 ? [{ _id: { $in: ownTeamIds } }] : []),
    ];
    if (branches.length === 0) return [];
    const scope = subtree && Object.keys(subtree).length === 0 ? {} : { $or: branches };
    return Team.find({ ...scope, isActive: true })
      .populate('churchId', 'name')
      .sort({ name: 1 });
  }

  /**
   * May `user` add people to, or remove them from, this team, and hand out
   * `role`? Only a team's managers may: a super admin, an org admin whose
   * branch holds the team, or an active leader of this very team. A leader never
   * gives a role above their own.
   *
   * This asked only whether the user had any team assignment, of any status, in
   * the team's church. A pending invitee made themselves the team's active
   * leader, and an active member of a sibling team could fill this one.
   *
   * @param {Object} user - The signed-in user (req.user)
   * @param {String} teamId
   * @param {Object} [options]
   * @param {String} [options.role] - The team role being handed out
   */
  static async validateAssignmentPermission(user, teamId, { role } = {}) {
    try {
      if (!user) return false;
      if (authorizationService.isSuperAdmin(user)) {
        return true;
      }

      const team = await Team.findById(teamId);
      if (!team) {
        throw new NotFoundError('Team');
      }

      if (await hierarchicalAuthService.canUserManageEntity(user, team.hierarchyPath, 'manage')) {
        return true;
      }

      const membership = activeMembership(user, teamId);
      if (membership?.role !== 'leader') return false;
      return !role || (TEAM_ROLE_RANK[role] ?? Infinity) <= TEAM_ROLE_RANK[membership.role];
    } catch (error) {
      if (error instanceof AppError) throw error;
      return false; // Default to no permission on error
    }
  }

  /**
   * May `user` read this team's member list? Its managers (above), and its own
   * active members, as GET /api/teams/:teamId/members allows.
   */
  static async canViewTeamMembers(user, teamId) {
    if (activeMembership(user, teamId)) return true;
    return this.validateAssignmentPermission(user, teamId);
  }

  /**
   * Get user assignments with organizational context
   */
  static async getUserAssignments(userId) {
    try {
      const user = await User.findById(userId).populate({
        path: 'teamAssignments.teamId',
        populate: {
          path: 'churchId',
          populate: {
            path: 'conferenceId',
            populate: { path: 'unionId' },
          },
        },
      });

      if (!user) {
        throw new NotFoundError('User');
      }

      const assignments = user.teamAssignments
        .filter((assignment) => assignment.status === 'active')
        .map((assignment) => {
          const team = assignment.teamId;
          const church = team?.churchId;
          const conference = church?.conferenceId;
          const union = conference?.unionId;

          return {
            teamId: team?._id,
            teamName: team?.name,
            teamCategory: team?.category,
            teamTags: team?.tags,
            role: assignment.role,
            status: assignment.status,
            joinedAt: assignment.joinedAt,
            church: {
              id: church?._id,
              name: church?.name,
            },
            conference: {
              id: conference?._id,
              name: conference?.name,
            },
            union: {
              id: union?._id,
              name: union?.name,
            },
          };
        });

      return {
        userId: userId,
        primaryTeam: user.primaryTeam,
        assignments: assignments,
        organizationalScope: await user.getOrganizationalScope(),
      };
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('Failed to fetch user assignments', 500);
    }
  }

  /**
   * Update team member count
   */
  static async updateTeamMemberCount(teamId) {
    try {
      const memberCount = await User.countDocuments({
        'teamAssignments.teamId': teamId,
        'teamAssignments.status': 'active',
      });

      await Team.findByIdAndUpdate(teamId, { memberCount });

      return memberCount;
    } catch (error) {
      // Don't throw error - this is a background operation
      // Silently handle error for background operation
    }
  }

  /**
   * Get team assignment suggestions for user based on their interests/location
   */
  static async getTeamSuggestions(userId, options = {}) {
    try {
      const user = await User.findById(userId);
      if (!user) {
        throw new NotFoundError('User');
      }

      const { limit = 10, includeCurrentTeams = false } = options;

      // Build suggestion query
      const query = {
        isActive: true,
        'settings.isPubliclyVisible': true,
      };

      // Exclude teams user is already part of unless specifically requested
      if (!includeCurrentTeams && user.teamAssignments.length > 0) {
        const currentTeamIds = user.teamAssignments.map((a) => a.teamId);
        query._id = { $nin: currentTeamIds };
      }

      const suggestedTeams = await Team.find(query)
        .populate('churchId', 'name')
        .populate('leaderId', 'name email')
        .limit(limit)
        .lean();

      return suggestedTeams.map((team) => ({
        teamId: team._id,
        teamName: team.name,
        category: team.category,
        tags: team.tags,
        description: team.description,
        church: team.churchId?.name,
        memberCount: team.memberCount,
        canJoin: !team.settings?.requireApproval,
        leader: team.leaderId?.name,
      }));
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('Failed to fetch team suggestions', 500);
    }
  }

  /**
   * Create team invitation for user
   */
  static async createTeamInvitation(
    teamId,
    email,
    role = 'member',
    invitedBy
  ) {
    try {
      const team = await Team.findById(teamId).populate('churchId');
      if (!team) {
        throw new NotFoundError('Team');
      }

      // Check if user already exists
      let user = await User.findOne({ email });

      if (user) {
        // An invitation is a row on the user's account too: only for someone
        // the inviter may add (see assignUserToTeam).
        const target = await authorizationService.findUserForAuthority(user._id);
        if (!authorizationService.canAddToTeam(invitedBy, target, team)) {
          throw new AppError('You cannot add this user to the team', 403);
        }

        // User exists - add team assignment with pending status
        const existingAssignment = user.teamAssignments.find(
          (assignment) => assignment.teamId.toString() === teamId.toString()
        );

        if (existingAssignment) {
          throw new ConflictError('User is already assigned to this team');
        }

        user.teamAssignments.push({
          teamId: teamId,
          role: role,
          status: 'pending',
          joinedAt: new Date(),
          invitedBy: invitedBy._id,
          permissions: [],
        });

        await user.save();
      } else {
        // User doesn't exist - create with team invitation
        user = new User({
          email: email,
          name: email.split('@')[0], // Temporary name
          verified: false,
          teamAssignments: [
            {
              teamId: teamId,
              role: role,
              status: 'pending',
              joinedAt: new Date(),
              invitedBy: invitedBy._id,
              permissions: [],
            },
          ],
        });

        await user.save();
      }

      // TODO: Send team invitation email
      // await emailService.sendTeamInvitationEmail(user, team, personalMessage);

      return {
        success: true,
        userId: user._id,
        teamId: teamId,
        teamName: team.name,
        invitationStatus: 'sent',
      };
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('Failed to create team invitation', 500);
    }
  }
}

module.exports = UniversalAssignmentService;
