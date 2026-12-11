// Authorization by place in the hierarchy. Sign-in (authenticateToken), the
// super-admin gate (requireSuperAdmin) and the organization-context check live
// in middleware/auth.js only: this file used to carry its own copies, and its
// requireSuperAdmin let union admins through (see lint/BUG-RULES.md).
const hierarchicalAuthService = require('../services/hierarchicalAuthService');
const authorizationService = require('../services/authorizationService');

/**
 * authorizeHierarchical
 *
 * Improvements over original:
 * - getUserHighestLevel + getUserHierarchyPath resolved in parallel (Promise.all)
 *   instead of sequentially.
 * - Results stored on req so route handlers can read req.userHierarchyLevel /
 *   req.userHierarchyPath directly without redundant re-computation.
 */
const authorizeHierarchical = (requiredAction, targetEntityType) => {
  return async (req, res, next) => {
    try {
      const user = req.user;

      if (!user) {
        return res.status(401).json({
          success: false,
          message: 'Authentication required',
        });
      }

      // 1. Resolve hierarchy context in parallel (single async barrier)
      const [userLevel, userPath] = await Promise.all([
        hierarchicalAuthService.getUserHighestLevel(user),
        hierarchicalAuthService.getUserHierarchyPath(user),
      ]);

      // Store on req so route handlers never need to call these again
      req.userHierarchyLevel = userLevel;
      req.userHierarchyPath = userPath;
      req.hierarchicalAccess = true;

      // 2. Determine target entity (only for routes with :id param)
      const entityId =
        req.params.id ||
        req.params.teamId ||
        req.params.serviceId ||
        req.params.organizationId;
      let targetEntity = null;

      if (entityId && targetEntityType) {
        targetEntity = await hierarchicalAuthService.getEntity(
          targetEntityType,
          entityId
        );

        if (!targetEntity) {
          return res.status(404).json({
            success: false,
            message: `${targetEntityType} not found`,
          });
        }
      }

      req.targetEntity = targetEntity;

      // 3. Check hierarchical access
      if (targetEntity && targetEntity.hierarchyPath) {
        const canAccess = await hierarchicalAuthService.canUserManageEntity(
          user,
          targetEntity.hierarchyPath,
          requiredAction
        );

        if (!canAccess) {
          return res.status(403).json({
            success: false,
            message: 'Insufficient permissions',
          });
        }
      } else if (requiredAction === 'create') {
        // getEntityCreationLevel returns the level of the parent that creates the
        // entity — 'team: 2' means a church (level 2) creates teams. So the test
        // is `userLevel > requiredLevel`, not `>=`. With `>=` a role was refused
        // the very thing its own entry names: a church_admin (2) could not create
        // a team, a conference_admin (1) could not create a church, and a
        // team_leader (3) could not create a service, each despite holding the
        // matching `*.create` permission.
        //
        // Super admin is checked by role rather than by level, because
        // union_admin also sits at level 0 — keying the bypass on `userLevel === 0`
        // would let it create unions, which creationLevels marks -1 to forbid.
        if (!authorizationService.isSuperAdmin(user)) {
          const requiredLevel =
            hierarchicalAuthService.getEntityCreationLevel(targetEntityType);

          if (userLevel > requiredLevel) {
            return res.status(403).json({
              success: false,
              message: 'Insufficient permissions',
            });
          }
        }
      }

      next();
    } catch (error) {
      return res.status(500).json({
        success: false,
        message: 'Hierarchical authorization error',
        error: error.message,
      });
    }
  };
};

/**
 * authorizeTeamAccess
 */
const authorizeTeamAccess = (requiredAction = 'read') => {
  return async (req, res, next) => {
    try {
      if (!req.user) {
        return res.status(401).json({
          success: false,
          message: 'Authentication required',
        });
      }

      const teamId =
        req.headers['x-team-id'] || req.params.teamId || req.body.teamId;

      if (!teamId) {
        return res.status(400).json({
          success: false,
          message: 'Team context required',
        });
      }

      const team = await hierarchicalAuthService.getEntity('team', teamId);

      if (!team) {
        return res.status(404).json({
          success: false,
          message: 'Team not found',
        });
      }

      const canAccess = await hierarchicalAuthService.canUserManageEntity(
        req.user,
        team.hierarchyPath,
        requiredAction
      );

      if (!canAccess) {
        return res.status(403).json({
          success: false,
          message: `Insufficient permissions for ${requiredAction} on team`,
        });
      }

      req.teamContext = team;
      next();
    } catch (error) {
      return res.status(500).json({
        success: false,
        message: 'Team authorization error',
        err: error.message,
      });
    }
  };
};

/**
 * authorizeServiceAccess
 */
const authorizeServiceAccess = (requiredAction = 'read') => {
  return async (req, res, next) => {
    try {
      if (!req.user) {
        return res.status(401).json({
          success: false,
          message: 'Authentication required',
        });
      }

      const serviceId =
        req.params.serviceId || req.params.id || req.body.serviceId;

      if (!serviceId) {
        return res.status(400).json({
          success: false,
          message: 'Service context required',
        });
      }

      const service = await hierarchicalAuthService.getEntity(
        'service',
        serviceId
      );

      if (!service) {
        return res.status(404).json({
          success: false,
          message: 'Service not found',
        });
      }

      const canAccess = await hierarchicalAuthService.canUserManageEntity(
        req.user,
        service.hierarchyPath,
        requiredAction
      );

      if (!canAccess) {
        return res.status(403).json({
          success: false,
          message: `Insufficient permissions for ${requiredAction} on service`,
        });
      }

      req.serviceContext = service;
      next();
    } catch (error) {
      return res.status(500).json({
        success: false,
        message: 'Service authorization error',
        err: error.message,
      });
    }
  };
};

module.exports = {
  authorizeHierarchical,
  authorizeTeamAccess,
  authorizeServiceAccess,
};
