const User = require('../models/User');
const Team = require('../models/Team');
const authorizationService = require('./authorizationService');
const UniversalAssignmentService = require('./universalAssignmentService');
const {
  AppError,
  NotFoundError,
  ConflictError,
} = require('../middleware/errorHandler');
const emailService = require('./emailService');
const logger = require('./loggerService');
const { emailLookup } = require('../utils/email');

class UserService {
  // Create new user - TEAM-CENTRIC (preserves invitation system)
  static async createUser(userData, createdBy) {
    try {
      const {
        name,
        email,
        password,
        phone,
        address,
        city,
        state,
        country,
        teamAssignments = [], // New: teams instead of organizations
        unionAssignments = [], // Hierarchical assignments
        conferenceAssignments = [],
        churchAssignments = [],
        sendInvitation = true,
      } = userData;

      // Check if user already exists
      const existingUser = await User.findOne({ email: emailLookup(email) });
      if (existingUser) {
        throw new ConflictError('User with this email already exists');
      }

      // Validate team assignments
      const validatedTeamAssignments = [];
      for (const teamAssignment of teamAssignments) {
        const team = await Team.findById(teamAssignment.teamId);
        if (!team) {
          throw new NotFoundError(`Team with ID ${teamAssignment.teamId}`);
        }
        if (!team.isActive) {
          throw new AppError(
            `Cannot assign user to inactive team: ${team.name}`,
            400
          );
        }

        validatedTeamAssignments.push({
          teamId: teamAssignment.teamId,
          role: teamAssignment.role || 'member',
          status: 'active',
          joinedAt: new Date(),
          invitedBy: createdBy,
          permissions: teamAssignment.permissions || [],
        });
      }

      // Process hierarchical assignments
      const processedUnionAssignments = unionAssignments.map((assignment) => ({
        union: assignment.union,
        role: assignment.role,
        assignedAt: assignment.assignedAt || new Date(),
        assignedBy: createdBy,
      }));

      const processedConferenceAssignments = conferenceAssignments.map(
        (assignment) => ({
          conference: assignment.conference,
          role: assignment.role,
          assignedAt: assignment.assignedAt || new Date(),
          assignedBy: createdBy,
        })
      );

      const processedChurchAssignments = churchAssignments.map(
        (assignment) => ({
          church: assignment.church,
          role: assignment.role,
          assignedAt: assignment.assignedAt || new Date(),
          assignedBy: createdBy,
        })
      );

      // Create user with team and hierarchical assignments
      const userFields = {
        name,
        email,
        phone,
        address,
        city,
        state,
        country: country || 'Australia',
        verified: process.env.NODE_ENV === 'development', // Auto-verify in development
        teamAssignments: validatedTeamAssignments,
        primaryTeam:
          validatedTeamAssignments.length > 0
            ? validatedTeamAssignments[0].teamId
            : null,
        unionAssignments: processedUnionAssignments,
        conferenceAssignments: processedConferenceAssignments,
        churchAssignments: processedChurchAssignments,
      };

      // Created without a role: it is its creator's until it has one.
      const hasRole = [
        validatedTeamAssignments,
        processedUnionAssignments,
        processedConferenceAssignments,
        processedChurchAssignments,
      ].some((list) => list.length > 0);
      if (!hasRole) userFields.unassignedBy = createdBy;

      // Only add password if provided (for users who need to set it later)
      if (password) {
        userFields.password = password;
      }

      const user = new User(userFields);

      // Generate verification token for invitation system
      const verificationToken = emailService.generateVerificationToken();
      const expirationTime = emailService.getExpirationTime();

      user.emailVerificationToken = verificationToken;
      user.emailVerificationExpires = expirationTime;

      await user.save();

      // Update team member counts
      for (const assignment of validatedTeamAssignments) {
        await UniversalAssignmentService.updateTeamMemberCount(
          assignment.teamId
        );
      }

      // Populate team details for email
      await user.populate({
        path: 'teamAssignments.teamId',
        populate: { path: 'churchId', select: 'name' },
      });

      // Prepare user details for email (preserving existing invitation system)
      const primaryTeam = user.teamAssignments[0]?.teamId;
      const userWithDetails = {
        ...user.toObject(),
        organizationName:
          primaryTeam?.churchId?.name || 'Adventist Community Services',
        roleName: user.teamAssignments[0]?.role || 'Team Member',
        teamName: primaryTeam?.name,
      };

      // Send the invitation. A failure here must not undo the user, who is
      // already saved — but it must not vanish either. Swallowing it silently is
      // how an invited colleague waited days for an email that never left, while
      // the panel reported "User created successfully" both times.
      let invitationSent = null; // null = not attempted
      let invitationError = null;

      if (sendInvitation) {
        try {
          await emailService.sendVerificationEmail(
            userWithDetails,
            verificationToken
          );
          invitationSent = true;
        } catch (emailError) {
          invitationSent = false;
          invitationError = emailError.message;
          logger.error('Failed to send invitation email for new user', {
            userId: user._id.toString(),
            email: user.email,
            error: emailError.message,
          });
        }
      }

      const userObj = user.toObject();
      delete userObj.password;

      return {
        ...userObj,
        id: userObj._id.toString(),
        // Reported so the caller can tell the admin the invitation did not go
        // out, rather than leaving them to discover it from the person waiting.
        invitationSent,
        invitationError,
      };
    } catch (error) {
      if (error instanceof AppError) throw error;
      if (error.code === 11000) {
        throw new ConflictError('User with this email already exists');
      }
      throw new AppError('Failed to create user', 500);
    }
  }

  // TEAM ASSIGNMENT METHODS - Replacing organizational assignment

  // Assign user to team
  static async assignUserToTeam(
    userId,
    teamId,
    role = 'member',
    assignedBy = null
  ) {
    try {
      return await UniversalAssignmentService.assignUserToTeam(
        userId,
        teamId,
        role,
        assignedBy
      );
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('Failed to assign user to team', 500);
    }
  }

  // Remove user from team
  static async removeUserFromTeam(userId, teamId) {
    try {
      return await UniversalAssignmentService.removeUserFromTeam(
        userId,
        teamId
      );
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('Failed to remove user from team', 500);
    }
  }

  // Get user team assignments with organizational context
  static async getUserAssignments(userId) {
    try {
      return await UniversalAssignmentService.getUserAssignments(userId);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('Failed to fetch user assignments', 500);
    }
  }

  static async sendWelcomeEmail() {
    try {
      // Implementation would depend on your email service
      // await emailService.sendWelcomeEmail(email, name);
    } catch (error) {
      // Failed to send welcome email
      // Don't throw error - user creation should still succeed
    }
  }
}

module.exports = UserService;
