// const Organization = require('../models/Organization'); // REMOVED - Using hierarchical models
const Service = require('../models/Service');
const Team = require('../models/Team');
// const ServiceEvent = require('../models/ServiceEvent');
// const VolunteerRole = require('../models/VolunteerRole');
const hierarchicalAuthService = require('../services/hierarchicalAuthService');
const authorizationService = require('../services/authorizationService');
const { SERVICE_TEAM_ROLES } = require('../utils/teamRoles');

function getTeamIdValue(teamId) {
  if (!teamId) return null;
  if (typeof teamId === 'object' && teamId._id) return teamId._id.toString();
  return teamId.toString();
}

function userHasTeamAssignment(user, teamId, permission) {
  const targetTeamId = getTeamIdValue(teamId);
  if (!targetTeamId || !Array.isArray(user.teamAssignments)) return false;

  const assignment = user.teamAssignments.find(
    (teamAssignment) =>
      getTeamIdValue(teamAssignment.teamId) === targetTeamId &&
      teamAssignment.status === 'active'
  );

  if (!assignment) return false;

  const explicitPermissions = assignment.permissions || [];
  if (
    explicitPermissions.includes(permission) ||
    explicitPermissions.includes('*')
  ) {
    return true;
  }

  if (permission.endsWith('.read')) return true;

  return SERVICE_TEAM_ROLES.includes(assignment.role);
}

function assignmentCanManageServices(assignment) {
  if (!assignment || assignment.status !== 'active') return false;

  const explicitPermissions = assignment.permissions || [];
  return (
    SERVICE_TEAM_ROLES.includes(assignment.role) ||
    explicitPermissions.includes('*') ||
    explicitPermissions.some(
      (permission) =>
        permission === 'services.manage' ||
        permission === 'services.create' ||
        permission === 'services.update' ||
        permission === 'services.delete' ||
        permission === 'team.services.manage' ||
        permission === 'team.services.create'
    )
  );
}

/**
 * Check if user has permission to manage services for a given team
 * @param {Object} user - The user object
 * @param {ObjectId|String} teamId - The team ID that owns the service
 * @param {String} permission - The permission to check (e.g., 'services.manage', 'services.create')
 * @returns {Boolean} Whether the user has the permission
 */
async function canManageService(user, teamId, permission = 'services.manage') {
  if (!user || !teamId) {
    return false;
  }

  // Check if user is super admin (flag or an assigned super_admin role)
  if (authorizationService.isSuperAdmin(user)) {
    return true;
  }

  if (userHasTeamAssignment(user, teamId, permission)) {
    return true;
  }

  const team = await Team.findById(teamId).select('hierarchyPath isActive');
  if (!team || !team.isActive || !team.hierarchyPath) {
    return false;
  }

  // Services and stories hang off the team at level 4, so the decision belongs to
  // that level rather than the team's own.
  //
  // This used to be `team.hierarchyPath.startsWith(userHierarchyPath)`, which was
  // wrong twice over. A bare startsWith treats 'u1/c1/ch10' as inside 'u1/c1/ch1',
  // so a neighbouring church whose id merely shares a prefix passed. And comparing
  // paths ignores `permission` entirely — every caller passed one and it changed
  // nothing, so a read-only church_viewer, which sits at the same level as a
  // church_admin, would have been granted service edit and delete alongside it.
  const [, verb] = String(permission).split('.');
  const action = verb || 'manage';

  return hierarchicalAuthService.canUserActOnChildLevel(
    user,
    team.hierarchyPath,
    4,
    action
  );
}

/**
 * Whoever may edit a service manages what belongs to it, its events and its
 * volunteer opportunities, and reads them one by one. A super admin may also
 * clean up one whose service is gone. Events used to be scoped by the churches of
 * every team row on the caller, pending invitations included, and read by id with
 * no check at all.
 */
async function canManageServiceItems(user, service) {
  return (
    authorizationService.isSuperAdmin(user) ||
    canManageService(user, service?.teamId, 'services.update')
  );
}

/**
 * Check if user can create content for a specific team
 */
async function canCreateForTeam(user, teamId, contentType = 'services') {
  return canManageService(user, teamId, `${contentType}.create`);
}

/**
 * Check if user can update content
 */
async function canUpdateContent(user, content, contentType = 'services') {
  const teamId = content.teamId;
  return canManageService(user, teamId, `${contentType}.update`);
}

/**
 * Check if user can delete content
 */
async function canDeleteContent(user, content, contentType = 'services') {
  const teamId = content.teamId;
  return canManageService(user, teamId, `${contentType}.delete`);
}

/**
 * Filter services based on user permissions
 */
async function filterServicesByPermission(
  user,
  services,
  permission = 'services.read'
) {
  if (!user) return services.filter((s) => s.status === 'active');

  const allowedServices = [];

  for (const service of services) {
    const canRead = await canManageService(user, service.teamId, permission);
    if (canRead || service.status === 'active') {
      allowedServices.push(service);
    }
  }

  return allowedServices;
}

/**
 * Get teams where user can manage services
 */
async function getManageableTeams(user) {
  if (!user) return [];

  // Check if user is a super admin
  if (authorizationService.isSuperAdmin(user)) {
    return Team.find({ isActive: true }).select('_id name category churchId');
  }

  const assignedTeamIds = (user.teamAssignments || [])
    .filter(assignmentCanManageServices)
    .map((assignment) => getTeamIdValue(assignment.teamId))
    .filter(Boolean);

  const userHierarchyPath =
    await hierarchicalAuthService.getUserHierarchyPath(user);
  const or = [];

  if (assignedTeamIds.length > 0) {
    or.push({ _id: { $in: assignedTeamIds } });
  }

  if (userHierarchyPath) {
    or.push({
      hierarchyPath: new RegExp(
        `^${userHierarchyPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`
      ),
    });
  }

  if (or.length === 0) return [];

  return Team.find({ isActive: true, $or: or }).select(
    '_id name category churchId'
  );
}

/**
 * Express middleware to check service permissions
 */
function requireServicePermission(permission) {
  return async (req, res, next) => {
    try {
      const { user } = req;
      const serviceId = req.params.serviceId || req.params.id;

      if (!user) {
        return res.status(401).json({ error: 'Authentication required' });
      }

      // Check if user is super admin - bypass all checks
      if (authorizationService.isSuperAdmin(user)) {
        return next();
      }

      // A service in the URL is checked against the team that owns it. A teamId
      // in the body used to win, so a leader of one team edited and deleted any
      // service by adding "teamId": <own team>. No route here moves a service to
      // another team, so a body teamId is ignored. Creating names no service: the
      // body's teamId is where the new one will belong.
      let teamIdToCheck = req.body?.teamId;
      if (serviceId) {
        const service = await Service.findById(serviceId).select('teamId');
        if (!service) {
          return res.status(404).json({ error: 'Service not found' });
        }
        teamIdToCheck = service.teamId;
      }

      if (!teamIdToCheck) {
        // Allow service creation without team ID for now
        return next();
      }

      const hasPermission = await canManageService(
        user,
        teamIdToCheck,
        permission
      );

      if (!hasPermission) {
        return res.status(403).json({
          error: 'Insufficient permissions',
          required: permission,
          teamId: teamIdToCheck,
        });
      }

      // Store the team ID for use in the route handler
      req.authorizedTeamId = teamIdToCheck;
      next();
    } catch (error) {
      // Permission check error
      res
        .status(500)
        .json({ error: 'Permission check failed', details: error.message });
    }
  };
}

/**
 * A Service filter for the services a user may manage: every service for a
 * super admin, otherwise the services of the teams getManageableTeams returns.
 * Anything that belongs to a service (volunteer opportunities, stories) is
 * scoped through this too.
 */
async function getServiceScopeQuery(user) {
  if (authorizationService.isSuperAdmin(user)) return {};

  const teams = await getManageableTeams(user);
  const teamIds = teams.map((team) => team._id);

  if (teamIds.length === 0) {
    return { _id: { $in: [] } };
  }

  return { teamId: { $in: teamIds } };
}

module.exports = {
  canManageService,
  canManageServiceItems,
  canCreateForTeam,
  canUpdateContent,
  canDeleteContent,
  filterServicesByPermission,
  getManageableTeams,
  getServiceScopeQuery,
  requireServicePermission,
};
