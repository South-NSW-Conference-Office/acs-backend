const jwt = require('jsonwebtoken');
const User = require('../models/User');
const Role = require('../models/Role');
const authorizationService = require('../services/authorizationService');
const hierarchicalAuthService = require('../services/hierarchicalAuthService');
const tokenService = require('../services/tokenService');

const authenticateToken = async (req, res, next) => {
  try {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1]; // Bearer TOKEN

    if (!token) {
      return res.status(401).json({
        success: false,
        message: 'Access token required',
        err: 'No token provided',
      });
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET, {
      algorithms: ['HS256'],
    });

    // Check if token is blacklisted
    const isBlacklisted = await tokenService.isBlacklisted(token);
    if (isBlacklisted) {
      return res.status(401).json({
        success: false,
        message: 'Token has been revoked',
        err: 'Token blacklisted',
      });
    }

    const user = await User.findById(decoded.userId)
      .populate({
        path: 'teamAssignments.teamId',
        populate: {
          path: 'churchId',
          populate: {
            path: 'conferenceId',
            populate: { path: 'unionId' },
          },
        },
      })
      // Hierarchical assignments must be populated too: authorization reads
      // `assignment.role.name` (authorizationService.isSuperAdmin) and
      // `org.hierarchyPath` (hierarchicalAuthService.getUserHierarchyPath).
      // Left as raw ObjectIds, both reads are undefined and every permission
      // check fails for anyone without the isSuperAdmin flag.
      .populate('unionAssignments.role unionAssignments.union')
      .populate('conferenceAssignments.role conferenceAssignments.conference')
      .populate('churchAssignments.role churchAssignments.church');

    if (!user || !user.isActive) {
      return res.status(401).json({
        success: false,
        message: 'Invalid token or user not found',
        err: 'User not found or inactive',
      });
    }

    // A password change ends every session started before it. `iat` has whole
    // seconds only; tokens issued since 2026-12-11 also carry the millisecond.
    const issuedAt = decoded.issuedAtMs ?? decoded.iat * 1000;
    if (user.passwordChangedAt && issuedAt < user.passwordChangedAt.getTime()) {
      return res.status(401).json({
        success: false,
        message: 'Your password was changed. Please sign in again.',
        err: 'Token issued before the password changed',
      });
    }

    req.user = user;
    req.token = token;
    req.decoded = decoded;
    next();
  } catch (error) {
    if (error.name === 'JsonWebTokenError') {
      return res.status(401).json({
        success: false,
        message: 'Invalid token',
        err: 'Token verification failed',
      });
    }

    if (error.name === 'TokenExpiredError') {
      return res.status(401).json({
        success: false,
        message: 'Token expired',
        err: 'Token has expired',
      });
    }

    return res.status(500).json({
      success: false,
      message: 'Authentication error',
      err: error.message,
    });
  }
};

// Walk a user's org-level assignments (union/conference/church), pick the
// highest-ranked role (lowest hierarchyLevel number), and return a permissions
// bundle in the same shape authorize() expects. Role.permissions is a string
// array; we union it with the level-based implicit permissions from
// hierarchicalAuthService. Returns { role: null, permissions: [] } when the
// user has no org-level assignments or the referenced roles can't be resolved.
const resolveOrgLevelPermissions = async (user) => {
  const allAssignments = [
    ...(user.unionAssignments || []),
    ...(user.conferenceAssignments || []),
    ...(user.churchAssignments || []),
  ];

  if (allAssignments.length === 0) {
    return { role: null, permissions: [] };
  }

  let bestRole = null;
  let bestLevel = 999;

  for (const assignment of allAssignments) {
    const roleRef = assignment.role;
    if (!roleRef) continue;

    let roleObj = roleRef;
    if (typeof roleRef !== 'object' || roleObj.hierarchyLevel === undefined) {
      const roleId = roleRef._id || roleRef;
      roleObj = await Role.findById(roleId);
    }
    if (!roleObj || roleObj.hierarchyLevel === undefined) continue;

    if (roleObj.hierarchyLevel < bestLevel) {
      bestLevel = roleObj.hierarchyLevel;
      bestRole = roleObj;
    }
  }

  if (!bestRole) {
    return { role: null, permissions: [] };
  }

  const permissions = new Set();
  (bestRole.permissions || []).forEach((p) => {
    if (typeof p === 'string') permissions.add(p);
  });
  hierarchicalAuthService
    .getImplicitPermissions(bestLevel)
    .forEach((p) => permissions.add(p));

  return {
    role: {
      id: bestRole._id,
      name: bestRole.name,
      displayName: bestRole.displayName,
      level: bestRole.level,
    },
    permissions: Array.from(permissions),
  };
};

const authorize = (requiredPermission = {}) => {
  return async (req, res, next) => {
    try {
      if (!req.user) {
        return res.status(401).json({
          success: false,
          message: 'Authentication required',
        });
      }

      // Check if user is super admin first
      if (authorizationService.isSuperAdmin(req.user)) {
        // Super admins have all permissions regardless of hierarchical entity
        req.userPermissions = {
          role: {
            id: 'super_admin',
            name: 'super_admin',
            displayName: 'Super Administrator',
            level: 'system',
          },
          permissions: ['*'],
        };
        req.unionId = req.headers['x-union-id'] || null;
        req.conferenceId = req.headers['x-conference-id'] || null;
        req.churchId = req.headers['x-church-id'] || null;
        return next();
      }

      // For hierarchical context, try to get from headers
      const unionId = req.headers['x-union-id'];
      const conferenceId = req.headers['x-conference-id'];
      const churchId = req.headers['x-church-id'];

      // Determine the most specific context provided

      let userPermissions = { role: null, permissions: [] };

      // TEAM-CENTRIC AUTHORIZATION - Get permissions from team assignments
      if (req.user.teamAssignments && req.user.teamAssignments.length > 0) {
        // Use primary team or first active team for permissions
        const primaryTeamAssignment = req.user.teamAssignments.find(
          (assignment) => assignment.teamId && assignment.status === 'active'
        );

        if (primaryTeamAssignment) {
          const teamPermissions = await req.user.getPermissionsForTeam(
            primaryTeamAssignment.teamId._id || primaryTeamAssignment.teamId
          );

          if (teamPermissions && teamPermissions.teamRole) {
            userPermissions = {
              role: {
                id: teamPermissions.teamRole,
                name: teamPermissions.teamRole,
                displayName:
                  teamPermissions.teamRole.charAt(0).toUpperCase() +
                  teamPermissions.teamRole.slice(1),
                level: 'team',
              },
              permissions: teamPermissions.permissions,
              teamId:
                primaryTeamAssignment.teamId._id ||
                primaryTeamAssignment.teamId,
            };
          }
        }
      }

      // ORG-LEVEL FALLBACK - Resolve role from union/conference/church assignments
      // when the user has no team assignments (e.g. a newly granted Church Admin
      // who has not yet joined a team). Without this fallback, any org-level
      // admin with zero team memberships gets 403 "No role assigned" from every
      // route that uses authorize(), even if their org role grants the permission.
      if (!userPermissions.role) {
        const orgPermissions = await resolveOrgLevelPermissions(req.user);
        if (orgPermissions.role) {
          userPermissions = orgPermissions;
        }
      }

      if (!userPermissions.role) {
        return res.status(403).json({
          success: false,
          message: 'No role assigned in any team or organisation',
        });
      }

      // Check if user has the required permission
      const hasPermission = checkPermission(
        userPermissions.permissions,
        requiredPermission
      );

      if (!hasPermission) {
        return res.status(403).json({
          success: false,
          message: 'Insufficient permissions',
        });
      }

      req.userPermissions = userPermissions;
      req.unionId = unionId;
      req.conferenceId = conferenceId;
      req.churchId = churchId;
      next();
    } catch (error) {
      return res.status(500).json({
        success: false,
        message: 'Authorization error',
        err: error.message,
      });
    }
  };
};

const checkPermission = (userPermissions, requiredPermission) => {
  if (!userPermissions || userPermissions.length === 0) {
    return false;
  }

  // Check for wildcard permissions
  if (userPermissions.includes('*') || userPermissions.includes('all')) {
    return true;
  }

  // Check exact match
  if (userPermissions.includes(requiredPermission)) {
    return true;
  }

  // Check resource wildcard (e.g., 'users.*' matches 'users.create')
  const [resource, action] = requiredPermission.split('.');
  if (userPermissions.includes(`${resource}.*`)) {
    return true;
  }

  // `<resource>.manage` covers every action on that resource, scoped or not.
  //
  // hierarchicalAuthService.roleAllowsWrite already reads it that way
  // ("verb === action || verb === 'manage'"), and the two layers disagreeing is
  // what broke the media gallery: every admin role grants media.upload and
  // media.manage, no role anywhere grants media.read, and routes/media.js asks
  // authorize('media.read') — so listing media answered 403 for everyone except a
  // super admin.
  //
  // This grants nothing the seeds withhold on purpose. church_admin has no
  // churches.manage — it holds churches.read:own and churches.update:own, with
  // deleting a church deliberately left to conference_admin — and team_leader and
  // church_viewer carry no .manage at all.
  const grantsManageOnResource = userPermissions.some((permission) => {
    const [permResource, permActionWithScope] = String(permission).split('.');
    if (permResource !== resource || !permActionWithScope) {
      return false;
    }

    const [permAction] = permActionWithScope.split(':');
    return permAction === 'manage';
  });

  if (grantsManageOnResource) {
    return true;
  }

  // Check for scoped permissions (e.g., 'organizations.create:subordinate' matches 'organizations.create')
  const matchesScoped = userPermissions.some((permission) => {
    const [permResource, permActionWithScope] = permission.split('.');
    if (!permActionWithScope || !permActionWithScope.includes(':')) {
      return false;
    }

    const [permAction] = permActionWithScope.split(':');
    return permResource === resource && permAction === action;
  });

  return matchesScoped;
};

// The one super-admin gate. A super admin holds the isSuperAdmin flag or a
// super_admin role assignment (authorizationService.isSuperAdmin). Never gate on
// hierarchy level 0: union_admin sits at level 0 too.
const requireSuperAdmin = async (req, res, next) => {
  try {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required',
      });
    }

    if (!authorizationService.isSuperAdmin(req.user)) {
      return res.status(403).json({
        success: false,
        message: 'Super admin access required',
      });
    }

    next();
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Authorization error',
      err: error.message,
    });
  }
};

// Middleware to validate organization context
const validateOrganizationContext = async (req, res, next) => {
  try {
    const organizationId = req.headers['x-organization-id'];

    if (!organizationId) {
      return next(); // No organization context is valid
    }

    if (!req.user) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required',
      });
    }

    const validation = await authorizationService.validateOrganizationContext(
      req.user,
      organizationId
    );

    if (!validation.valid) {
      return res.status(403).json({
        success: false,
        message: validation.error,
      });
    }

    req.organizationId = organizationId;
    next();
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Organization validation error',
      err: error.message,
    });
  }
};

// New middleware to authorize with team context
const authorizeWithTeam = (requiredPermission = {}) => {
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

      // If team context is provided
      if (teamId) {
        const teamPermissions = await req.user.getPermissionsForTeam(teamId);

        if (!teamPermissions.teamRole) {
          // No team assignment — but that is membership, not authority.
          // getPermissionsForTeam only ever reports whether the user belongs to
          // the team, and a church admin governs every team in their church
          // without being a member of any of them. Without this fallback,
          // creating a team in your own church and then opening it answered 403
          // "No access to this team", which the panel renders as "Team Not Found".
          //
          // Anything that is not a plain read is treated as a write, so a verb
          // this middleware has not seen before ('teams.manage_members') is gated
          // tightly rather than waved through.
          const [, verb] = String(requiredPermission).split('.');
          const action = verb === 'read' ? 'read' : 'manage';

          const allowedByHierarchy =
            await hierarchicalAuthService.canUserManageEntityById(
              req.user,
              'team',
              teamId,
              action
            );

          if (!allowedByHierarchy) {
            return res.status(403).json({
              success: false,
              message: 'No access to this team',
            });
          }

          // Authorized by hierarchy rather than membership, so there is no team
          // role or team-scoped permission set to attach.
          req.teamId = teamId;
          return next();
        }

        // Check team-scoped permissions
        const hasPermission = checkPermissionWithScope(
          teamPermissions.permissions,
          requiredPermission,
          'team',
          { teamId, teamRole: teamPermissions.teamRole }
        );

        if (!hasPermission) {
          return res.status(403).json({
            success: false,
            message: 'Insufficient permissions',
          });
        }

        req.teamPermissions = teamPermissions;
        req.teamId = teamId;
        req.churchId = teamPermissions.church; // Set church context from team
        next();
      } else {
        // Fall back to standard authorization
        return authorize(requiredPermission)(req, res, next);
      }
    } catch (error) {
      return res.status(500).json({
        success: false,
        message: 'Team authorization error',
        err: error.message,
      });
    }
  };
};

// Enhanced permission check with scope support
const checkPermissionWithScope = (
  userPermissions,
  requiredPermission,
  scope,
  context = {}
) => {
  if (!userPermissions || userPermissions.length === 0) {
    return false;
  }

  // Check for wildcard permissions
  if (userPermissions.includes('*') || userPermissions.includes('all')) {
    return true;
  }

  // Parse required permission
  const [reqResource, reqAction] = requiredPermission.split('.');

  // Check each user permission
  for (const permission of userPermissions) {
    const [permResource, permActionWithScope] = permission.split('.');

    if (!permActionWithScope) continue;

    // Check resource match or wildcard
    if (permResource !== reqResource && permResource !== '*') continue;

    // Parse action and scope
    let permAction, permScope;
    if (permActionWithScope.includes(':')) {
      [permAction, permScope] = permActionWithScope.split(':');
    } else {
      permAction = permActionWithScope;
      permScope = null;
    }

    // Check action match or wildcard
    if (permAction !== reqAction && permAction !== '*') continue;

    // Check scope compatibility
    if (scope && permScope) {
      // Team scope checks
      if (scope === 'team') {
        if (permScope === 'team' || permScope === 'all') return true;
        if (permScope === 'team_subordinate' && context.teamRole === 'leader')
          return true;
      }
      // Region scope checks
      else if (scope === 'region') {
        if (
          permScope === 'region' ||
          permScope === 'all' ||
          permScope === 'subordinate'
        )
          return true;
      }
    } else if (!permScope) {
      // Permission has no scope restriction
      return true;
    }
  }

  return false;
};

module.exports = {
  authenticateToken,
  authorize,
  authorizeWithTeam,
  checkPermission,
  checkPermissionWithScope,
  requireSuperAdmin,
  validateOrganizationContext,
};
