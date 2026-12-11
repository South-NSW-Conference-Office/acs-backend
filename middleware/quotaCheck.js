const Role = require('../models/Role');
const Union = require('../models/Union');
const Conference = require('../models/Conference');
const Church = require('../models/Church');
const hierarchicalAuthService = require('../services/hierarchicalAuthService');
const logger = require('../services/loggerService');
const { isObjectIdHex } = require('../utils/objectId');

const ORGANIZATIONS = { union: Union, conference: Conference, church: Church };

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

module.exports = { getQuotaStatus };
