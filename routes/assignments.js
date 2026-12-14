const express = require('express');
const { body, validationResult } = require('express-validator');
const router = express.Router();
const UniversalAssignmentService = require('../services/universalAssignmentService');
const authorizationService = require('../services/authorizationService');
const Team = require('../models/Team');
const { authenticateToken } = require('../middleware/auth');
const { auditLogMiddleware: auditLog } = require('../middleware/auditLog');
const { NotFoundError } = require('../middleware/errorHandler');
const { TEAM_ROLES } = require('../utils/teamRoles');

// Middleware to ensure user is authenticated
router.use(authenticateToken);
// Every write here is audited: who, what, and from which address.
router.use(auditLog());

// Whether the caller may read this user (authorizationService.canActOnUser),
// as GET /api/users/:id decides. These routes called canAccessUser, which does
// not exist, so they answered 500 for everyone.
const mayRead = async (caller, userId) =>
  authorizationService.canActOnUser(
    caller,
    await authorizationService.findUserForAuthority(userId),
    'read'
  );

/**
 * @route   POST /api/assignments/assign
 * @desc    Assign user to team - Universal assignment (no organizational restrictions)
 * @access  Private (requires team management permissions)
 */
router.post('/assign', async (req, res, next) => {
  try {
    const { userId, teamId, role = 'member' } = req.body;

    // Validate required fields
    if (!userId || !teamId) {
      return res.status(400).json({
        success: false,
        error: 'User ID and Team ID are required',
      });
    }

    // Validate role
    if (!TEAM_ROLES.includes(role)) {
      return res.status(400).json({
        success: false,
        error: `Invalid role. Must be one of: ${TEAM_ROLES.join(', ')}`,
      });
    }

    // Check if requesting user has permission to assign to this team
    const hasPermission =
      await UniversalAssignmentService.validateAssignmentPermission(
        req.user,
        teamId,
        { role }
      );

    if (!hasPermission) {
      return res.status(403).json({
        success: false,
        error: 'Insufficient permissions to assign users to this team',
      });
    }

    // Assign user to team
    const result = await UniversalAssignmentService.assignUserToTeam(
      userId,
      teamId,
      role,
      req.user
    );

    res.json({
      success: true,
      message: 'User successfully assigned to team',
      assignment: result.assignment,
    });
  } catch (error) {
    next(error);
  }
});

/**
 * @route   DELETE /api/assignments/remove
 * @desc    Remove user from team
 * @access  Private (requires team management permissions)
 */
router.delete('/remove', async (req, res, next) => {
  try {
    const { userId, teamId } = req.body;

    if (!userId || !teamId) {
      return res.status(400).json({
        success: false,
        error: 'User ID and Team ID are required',
      });
    }

    // Check permission
    const hasPermission =
      await UniversalAssignmentService.validateAssignmentPermission(
        req.user,
        teamId
      );

    if (!hasPermission) {
      return res.status(403).json({
        success: false,
        error: 'Insufficient permissions to remove users from this team',
      });
    }

    await UniversalAssignmentService.removeUserFromTeam(userId, teamId);

    res.json({
      success: true,
      message: 'User successfully removed from team',
    });
  } catch (error) {
    next(error);
  }
});

/**
 * @route   POST /api/assignments/move
 * @desc    Move user between teams
 * @access  Private (requires permissions for both teams)
 */
router.post('/move', async (req, res, next) => {
  try {
    const { userId, fromTeamId, toTeamId, newRole = 'member' } = req.body;

    if (!userId || !fromTeamId || !toTeamId) {
      return res.status(400).json({
        success: false,
        error: 'User ID, from Team ID, and to Team ID are required',
      });
    }

    // Validate permissions for both teams
    const fromPermission =
      await UniversalAssignmentService.validateAssignmentPermission(
        req.user,
        fromTeamId
      );

    const toPermission =
      await UniversalAssignmentService.validateAssignmentPermission(
        req.user,
        toTeamId,
        { role: newRole }
      );

    if (!fromPermission || !toPermission) {
      return res.status(403).json({
        success: false,
        error: 'Insufficient permissions to move user between these teams',
      });
    }

    const result = await UniversalAssignmentService.moveUserBetweenTeams(
      userId,
      fromTeamId,
      toTeamId,
      newRole,
      req.user
    );

    res.json({
      success: true,
      message: 'User successfully moved between teams',
      assignment: result.assignment,
    });
  } catch (error) {
    next(error);
  }
});

/**
 * @route   POST /api/assignments/bulk-assign
 * @desc    Bulk assign multiple users to a team
 * @access  Private (requires team management permissions)
 */
router.post('/bulk-assign', async (req, res, next) => {
  try {
    const { userIds, teamId, role = 'member' } = req.body;

    if (
      !userIds ||
      !Array.isArray(userIds) ||
      userIds.length === 0 ||
      !teamId
    ) {
      return res.status(400).json({
        success: false,
        error: 'User IDs array and Team ID are required',
      });
    }

    // Check permission
    const hasPermission =
      await UniversalAssignmentService.validateAssignmentPermission(
        req.user,
        teamId,
        { role }
      );

    if (!hasPermission) {
      return res.status(403).json({
        success: false,
        error: 'Insufficient permissions to assign users to this team',
      });
    }

    const results = await UniversalAssignmentService.bulkAssignUsersToTeam(
      userIds,
      teamId,
      role,
      req.user
    );

    res.json({
      success: true,
      message: `Bulk assignment completed: ${results.successful.length} successful, ${results.failed.length} failed`,
      results: results,
    });
  } catch (error) {
    next(error);
  }
});

/**
 * @route   GET /api/assignments/assignable-teams
 * @desc    Get teams that the current user can assign people to
 * @access  Private
 */
router.get('/assignable-teams', async (req, res, next) => {
  try {
    const teams = await UniversalAssignmentService.getAssignableTeams(req.user);

    res.json({
      success: true,
      teams: teams,
    });
  } catch (error) {
    next(error);
  }
});

/**
 * @route   GET /api/assignments/user/:userId
 * @desc    Get user's team assignments with organizational context
 * @access  Private
 */
router.get('/user/:userId', async (req, res, next) => {
  try {
    const { userId } = req.params;

    if (!(await mayRead(req.user, userId))) {
      return res.status(403).json({
        success: false,
        error: 'Insufficient permissions to view user assignments',
      });
    }

    const assignments =
      await UniversalAssignmentService.getUserAssignments(userId);

    res.json({
      success: true,
      assignments: assignments,
    });
  } catch (error) {
    next(error);
  }
});

/**
 * @route   GET /api/assignments/team-suggestions/:userId
 * @desc    Get team suggestions for a user
 * @access  Private
 */
router.get('/team-suggestions/:userId', async (req, res, next) => {
  try {
    const { userId } = req.params;
    const { limit = 10, includeCurrentTeams = false } = req.query;

    if (!(await mayRead(req.user, userId))) {
      return res.status(403).json({
        success: false,
        error:
          'Insufficient permissions to view team suggestions for this user',
      });
    }

    const suggestions = await UniversalAssignmentService.getTeamSuggestions(
      userId,
      {
        limit: parseInt(limit),
        includeCurrentTeams: includeCurrentTeams === 'true',
      }
    );

    res.json({
      success: true,
      suggestions: suggestions,
    });
  } catch (error) {
    next(error);
  }
});

/**
 * @route   POST /api/assignments/invite-to-team
 * @desc    Give a pending team invitation to the account with this email, if the
 *          caller may add that person to the team. It never creates an account,
 *          and every well-formed address gets the same answer, so it tells
 *          nobody who has an account.
 * @access  Private
 */
router.post(
  '/invite-to-team',
  // Stored addresses are lowercase (models/User.js).
  body('email').isString().trim().isEmail().toLowerCase(),
  async (req, res, next) => {
    try {
      const { teamId, email, role = 'member', personalMessage = '' } = req.body;

      if (!teamId || !validationResult(req).isEmpty()) {
        return res.status(400).json({
          success: false,
          error: 'A team ID and a valid email address are required',
        });
      }

      // Check permission
      const hasPermission =
        await UniversalAssignmentService.validateAssignmentPermission(
          req.user,
          teamId,
          { role }
        );

      if (!hasPermission) {
        return res.status(403).json({
          success: false,
          error: 'Insufficient permissions to invite users to this team',
        });
      }

      await UniversalAssignmentService.createTeamInvitation(
        teamId,
        email,
        role,
        req.user,
        personalMessage
      );

      res.json({
        success: true,
        message:
          'If this address belongs to someone you may add to this team, they now have a pending invitation.',
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * @route   GET /api/assignments/team/:teamId/members
 * @desc    Get all members of a team with their roles
 * @access  Private
 */
router.get('/team/:teamId/members', async (req, res, next) => {
  try {
    const { teamId } = req.params;

    // Its managers and its own active members may read the list
    const hasPermission = await UniversalAssignmentService.canViewTeamMembers(
      req.user,
      teamId
    );

    if (!hasPermission) {
      return res.status(403).json({
        success: false,
        error: 'Insufficient permissions to view team members',
      });
    }

    const team = await Team.findById(teamId);
    if (!team) {
      throw new NotFoundError('Team');
    }

    const members = await team.getMembers();

    res.json({
      success: true,
      teamId: teamId,
      teamName: team.name,
      members: members,
    });
  } catch (error) {
    next(error);
  }
});

/**
 * @route   GET /api/assignments/accessible-teams
 * @desc    Get teams accessible to current user
 * @access  Private
 */
router.get('/accessible-teams', async (req, res, next) => {
  try {
    const teams = await UniversalAssignmentService.getAccessibleTeams(req.user);

    res.json({
      success: true,
      teams: teams,
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
