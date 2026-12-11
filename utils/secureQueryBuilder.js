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
   * The query for the users `user` may list: exactly those
   * authorizationService.canActOnUser(user, them, 'read') allows, so the list
   * never shows someone GET /api/users/:id refuses.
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

    // Candidates: anyone with a role in the caller's unions, conferences,
    // churches or teams. Without this the only condition was own-data, so any
    // list built with includeOwnData: false (routes/users.js user list) fell
    // through to { _id: null } and returned zero rows for every non-super-admin.
    try {
      const ids = (entities) => entities.map((entity) => entity._id);
      const [unions, conferences, churches] = await Promise.all(
        ['union', 'conference', 'church'].map((type) =>
          hierarchicalAuthService.getAccessibleEntities(user, type)
        )
      );
      const teams = await Team.find({
        churchId: { $in: ids(churches) },
        isActive: true,
      }).select('_id');
      conditions.push(
        { 'unionAssignments.union': { $in: ids(unions) } },
        { 'conferenceAssignments.conference': { $in: ids(conferences) } },
        { 'churchAssignments.church': { $in: ids(churches) } },
        { teamAssignments: { $elemMatch: { teamId: { $in: ids(teams) } } } },
        { unassignedBy: user._id }
      );
    } catch (error) {
      // Fall through to the restrictive conditions below rather than widening
      // access if the hierarchy lookup fails.
    }

    if (conditions.length === 0) {
      return { _id: null }; // No access conditions met
    }

    // Of those, only the users GET /api/users/:id would show the caller. A
    // role in the caller's church listed a super admin, another union's admin
    // and the conference admin above, with all their roles.
    const candidates = await authorizationService.findUsersForAuthority({
      $and: [baseQuery, { $or: conditions }],
    });
    const readable = candidates.filter((candidate) =>
      authorizationService.canActOnUser(user, candidate, 'read')
    );
    return { _id: { $in: readable.map((candidate) => candidate._id) } };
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
