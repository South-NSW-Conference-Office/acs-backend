// Authorization by place in the hierarchy. Sign-in (authenticateToken), the
// super-admin gate (requireSuperAdmin) and the organization-context check live
// in middleware/auth.js only: this file used to carry its own copies, and its
// requireSuperAdmin let union admins through (see lint/BUG-RULES.md).
const hierarchicalAuthService = require('../services/hierarchicalAuthService');
const authorizationService = require('../services/authorizationService');
const { isObjectIdHex } = require('../utils/objectId');

// Where each entity type is created: the request-body field naming the parent,
// the parent's type, and the level of the new entity.
const CREATED_UNDER = {
  conference: { field: 'unionId', parentType: 'union', level: 1 },
  church: { field: 'conferenceId', parentType: 'conference', level: 2 },
  team: { field: 'churchId', parentType: 'church', level: 3 },
  service: { field: 'teamId', parentType: 'team', level: 4 },
};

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

      // 2. Determine target entity, from the URL only. Without :churchId here,
      // /teams/church/:churchId and /services/church/:churchId had no target, so
      // any signed-in user read any church's teams and archived services.
      const entityId =
        req.params.id ||
        req.params.teamId ||
        req.params.serviceId ||
        req.params.churchId ||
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
      } else if (
        requiredAction === 'create' &&
        !authorizationService.isSuperAdmin(user) &&
        CREATED_UNDER[targetEntityType] &&
        req.body?.[CREATED_UNDER[targetEntityType].field]
      ) {
        // Creating under a named parent: the parent must be in the user's branch
        // and the role must create that kind of child. The level check below
        // never looked at the destination, so a conference A1 admin created
        // churches in conference A2 and in another union.
        const { field, parentType, level } = CREATED_UNDER[targetEntityType];
        const parentId = String(req.body[field]);
        if (!isObjectIdHex(parentId)) {
          return res.status(400).json({ success: false, message: `Invalid ${field}` });
        }

        const parent = await hierarchicalAuthService.getEntity(parentType, parentId);
        if (!parent || !parent.hierarchyPath) {
          return res.status(404).json({ success: false, message: `${parentType} not found` });
        }

        const canCreate = await hierarchicalAuthService.canUserCreateUnder(
          user,
          parent.hierarchyPath,
          level
        );
        if (!canCreate) {
          return res.status(403).json({
            success: false,
            message: `Insufficient permissions to create a ${targetEntityType} there`,
          });
        }
      } else if (requiredAction === 'create') {
        // No parent named (a team defaults to the user's own church in the route).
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
  authorizeServiceAccess,
};
