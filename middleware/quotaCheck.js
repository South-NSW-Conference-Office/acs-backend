const Role = require('../models/Role');
const Union = require('../models/Union');
const Conference = require('../models/Conference');
const Church = require('../models/Church');
const hierarchicalAuthService = require('../services/hierarchicalAuthService');
const logger = require('../services/loggerService');
const { isObjectIdHex } = require('../utils/objectId');

const ORGANIZATIONS = { union: Union, conference: Conference, church: Church };

/**
 * Look a role up by either its ObjectId or its name.
 *
 * Deliberately does NOT use mongoose.Types.ObjectId.isValid to decide which:
 * isValid returns true for ANY 12-character string, because 12 bytes is a legal
 * ObjectId encoding. Role names are 11-19 characters, and exactly one of them —
 * 'church_admin' — is 12. It was therefore routed to findById, converted from its
 * bytes into a meaningless id, matched nothing, and reported "Invalid role
 * specified". Every other role name is a different length and worked fine, so
 * creating a church admin was the single broken case.
 *
 * A real ObjectId is 24 hex characters, so test for that instead.
 *
 * @param {String} roleIdOrName - Role ObjectId or role name
 * @returns {Promise<Object|null>} The role document, or null if no match
 */
async function findRoleByIdOrName(roleIdOrName) {
  if (!roleIdOrName) return null;
  const value = String(roleIdOrName);
  return isObjectIdHex(value)
    ? Role.findById(value)
    : Role.findOne({ name: value });
}

/**
 * Middleware to check role quotas before creating users or assigning roles
 */
const checkRoleQuota = async (req, res, next) => {
  try {
    // Extract role and entity info from request
    const roleId = req.body.roleId || req.body.role;

    // Support both new format (entityId/entityType) and legacy format
    // (organizationId). Never the X-Organization-Id header: the caller sets it.
    const entityId =
      req.body.entityId ||
      req.body.conferenceId ||
      req.body.unionId ||
      req.body.churchId ||
      req.body.organizationId;

    const entityType = req.body.entityType || 'church'; // Default to 'church' for backward compatibility

    if (!roleId) {
      // No role specified, proceed without quota check
      return next();
    }

    // Get the role - handle both ObjectId and string role names
    const role = await findRoleByIdOrName(roleId);
    if (!role) {
      return res.status(400).json({
        success: false,
        message: 'Invalid role specified',
      });
    }

    // Check if role has quota limits
    if (!role.quotaLimits || !role.quotaLimits.maxUsers) {
      // No quota limits, proceed
      return next();
    }

    // For conference scope quotas, entityId is required
    if (role.quotaLimits.scope === 'conference' && !entityId) {
      return res.status(400).json({
        success: false,
        message: 'Error checking role quota',
        err: 'Entity ID required for conference scope quota check',
      });
    }

    // Check current quota status with both entityId and entityType
    const quotaStatus = await role.checkQuota(entityId, entityType);

    if (!quotaStatus.allowed) {
      return res.status(403).json({
        success: false,
        message: `Role quota exceeded for ${role.displayName}`,
        quota: {
          current: quotaStatus.current,
          max: quotaStatus.max,
          remaining: 0,
        },
      });
    }

    // Add quota info to request for potential use in response
    req.quotaInfo = {
      role: {
        id: role._id,
        name: role.name,
        displayName: role.displayName,
        category: role.roleCategory,
      },
      quota: quotaStatus,
    };

    // If near limit, add warning to response
    if (quotaStatus.nearLimit) {
      res.setHeader(
        'X-Quota-Warning',
        `Role ${role.displayName} is near quota limit: ${quotaStatus.current}/${quotaStatus.max}`
      );
    }

    next();
  } catch (error) {
    logger.error('Quota check error:', error);
    return res.status(500).json({
      success: false,
      message: 'Error checking role quota',
      err: error.message,
    });
  }
};

/**
 * Middleware to check quotas for bulk operations
 */
const checkBulkQuota = async (req, res, next) => {
  try {
    const { users, organizationId } = req.body;

    if (!users || !Array.isArray(users)) {
      return next();
    }

    // Group users by role
    const roleGroups = {};
    for (const user of users) {
      const roleId = user.roleId || user.role;
      if (roleId) {
        if (!roleGroups[roleId]) {
          roleGroups[roleId] = 0;
        }
        roleGroups[roleId]++;
      }
    }

    // Check quota for each role
    const quotaChecks = [];
    for (const [roleId, count] of Object.entries(roleGroups)) {
      const role = await findRoleByIdOrName(roleId);
      if (!role || !role.quotaLimits || !role.quotaLimits.maxUsers) {
        continue;
      }

      const quotaStatus = await role.checkQuota(organizationId, 'church'); // Default entity type for bulk operations
      const wouldExceed =
        quotaStatus.current + count > role.quotaLimits.maxUsers;

      if (wouldExceed) {
        quotaChecks.push({
          role: role.displayName,
          requested: count,
          available: quotaStatus.remaining,
          wouldExceed: true,
        });
      }
    }

    if (quotaChecks.some((check) => check.wouldExceed)) {
      return res.status(403).json({
        success: false,
        message: 'Bulk operation would exceed role quotas',
        quotaViolations: quotaChecks.filter((check) => check.wouldExceed),
      });
    }

    next();
  } catch (error) {
    logger.error('Bulk quota check error:', error);
    return res.status(500).json({
      success: false,
      message: 'Error checking bulk role quotas',
      err: error.message,
    });
  }
};

/**
 * Get quota status for all roles: system-wide limits, or those at the union,
 * conference or church named by ?organizationId=, which must be in the caller's
 * branch. It used to take the organization from the query or the
 * X-Organization-Id header, unchecked, so a church admin counted the admins of
 * another union's church.
 */
const getQuotaStatus = async (req, res) => {
  try {
    const { organizationId } = req.query;
    let entity = null;
    let entityType;
    if (organizationId) {
      if (!isObjectIdHex(organizationId)) {
        return res.status(400).json({ success: false, message: 'Invalid organizationId' });
      }
      for (const [type, Model] of Object.entries(ORGANIZATIONS)) {
        entity = await Model.findById(organizationId);
        if (entity) {
          entityType = type;
          break;
        }
      }
      if (!entity || !(await hierarchicalAuthService.isInUserBranch(req.user, entity.hierarchyPath))) {
        return res.status(403).json({ success: false, message: 'That organization is outside your branch' });
      }
    }

    const quotaStatuses = await Role.getQuotaStatus(entity?._id ?? null, entityType);

    // Calculate overall system health
    const systemHealth = {
      totalRoles: quotaStatuses.length,
      rolesNearLimit: quotaStatuses.filter((s) => s.quota.nearLimit).length,
      rolesAtLimit: quotaStatuses.filter((s) => !s.quota.allowed).length,
      overallUsage:
        quotaStatuses.reduce((sum, s) => {
          return sum + (s.quota.percentage || 0);
        }, 0) / quotaStatuses.length,
    };

    res.json({
      success: true,
      data: {
        quotaStatuses,
        systemHealth,
        timestamp: new Date(),
      },
    });
  } catch (error) {
    logger.error('Get quota status error:', error);
    res.status(500).json({
      success: false,
      message: 'Error retrieving quota status',
      err: error.message,
    });
  }
};

module.exports = {
  checkRoleQuota,
  checkBulkQuota,
  getQuotaStatus,
  findRoleByIdOrName,
};
