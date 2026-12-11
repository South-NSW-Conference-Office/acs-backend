const authorizationService = require('../services/authorizationService');
const hierarchicalAuthService = require('../services/hierarchicalAuthService');
const Team = require('../models/Team');

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Secure Query Builder
 * Provides reusable methods for building secure database queries
 * Follows DRY principle by centralizing query security logic
 */
class SecureQueryBuilder {
  /**
   * Build a secure query for user data
   * @param {Object} user - User making the request
   * @param {Object} baseQuery - Initial query parameters
   * @param {Object} options - Additional options
   * @returns {Promise<Object>} - Secure query object
   */
  async buildUserQuery(user, baseQuery = {}, options = {}) {
    const { includeOwnData = true } = options;

    // Check if user is superadmin - if so, return unrestricted query
    if (authorizationService.isSuperAdmin(user)) {
      return { ...baseQuery }; // No restrictions for superadmin
    }

    // For team-centric system, super admins see all, others see team members
    const conditions = [];

    // Include own data if requested
    if (includeOwnData) {
      conditions.push({ _id: user._id });
    }

    // Scope to the churches within the caller's hierarchy. Without this the
    // only condition was own-data, so any list built with
    // includeOwnData: false (routes/users.js user list) fell through to
    // { _id: null } and returned zero rows for every non-super-admin -
    // regardless of how much hierarchy they legitimately administer.
    try {
      const accessibleChurches =
        await hierarchicalAuthService.getAccessibleEntities(user, 'church');

      if (accessibleChurches && accessibleChurches.length > 0) {
        const churchIds = accessibleChurches.map((church) => church._id);
        const accessibleTeams = await Team.find({
          churchId: { $in: churchIds },
          isActive: true,
        }).select('_id');

        conditions.push({ 'churchAssignments.church': { $in: churchIds } });

        if (accessibleTeams.length > 0) {
          conditions.push({
            'teamAssignments.teamId': {
              $in: accessibleTeams.map((team) => team._id),
            },
          });
        }
      }
    } catch (error) {
      // Fall through to the restrictive conditions below rather than widening
      // access if the hierarchy lookup fails.
    }

    // Combine with base query
    if (conditions.length === 0) {
      return { _id: null }; // No access conditions met
    }

    if (conditions.length === 1) {
      return { ...baseQuery, ...conditions[0] };
    }

    return {
      ...baseQuery,
      $or: conditions,
    };
  }

  /**
   * Build search conditions
   * @param {String} searchTerm - Search term
   * @param {Array} fields - Fields to search in
   * @returns {Object} - Search conditions
   */
  buildSearchConditions(searchTerm, fields = []) {
    if (!searchTerm || fields.length === 0) return {};

    const regex = new RegExp(escapeRegex(searchTerm), 'i');
    const conditions = fields.map((field) => ({ [field]: regex }));

    return conditions.length === 1 ? conditions[0] : { $or: conditions };
  }
}

// Export singleton instance
module.exports = new SecureQueryBuilder();
