const express = require('express');
const Role = require('../../models/Role');
const User = require('../../models/User');
const {
  authenticateToken,
  requireSuperAdmin,
} = require('../../middleware/auth');
const logger = require('../../services/loggerService');
const authorizationService = require('../../services/authorizationService');

const router = express.Router();

// Active users who hold the role through any hierarchical assignment, the way
// Role.checkQuota counts a system-wide role. This used to count
// organizations.role, which the User schema no longer has, so every role
// showed 0 users.
const countActiveHolders = (roleId) =>
  User.countDocuments({
    $or: [
      { 'unionAssignments.role': roleId },
      { 'conferenceAssignments.role': roleId },
      { 'churchAssignments.role': roleId },
    ],
    isActive: { $ne: false },
  });

router.get('/', authenticateToken, requireSuperAdmin, async (req, res) => {
  try {
    const roles = await Role.find({
      'quotaLimits.maxUsers': { $exists: true },
    }).select('name displayName quotaLimits description isSystem');

    const roleLimitsWithCounts = await Promise.all(
      roles.map(async (role) => {
        const currentCount = await countActiveHolders(role._id);

        return {
          role: role.name,
          displayName: role.displayName,
          currentLimit: role.quotaLimits.maxUsers,
          currentCount,
          description: role.description,
          isSystem: role.isSystem || authorizationService.isSuperAdminRole(role),
        };
      })
    );

    roleLimitsWithCounts.sort((a, b) => {
      if (a.isSystem && !b.isSystem) return -1;
      if (!a.isSystem && b.isSystem) return 1;
      return a.displayName.localeCompare(b.displayName);
    });

    res.json(roleLimitsWithCounts);
  } catch (error) {
    logger.error('Error fetching role limits:', error);
    res.status(500).json({
      message: 'Failed to fetch role limits',
      error: error.message,
    });
  }
});

router.put('/', authenticateToken, requireSuperAdmin, async (req, res) => {
  try {
    const { role, maxUsers } = req.body;

    if (!role || !maxUsers || maxUsers < 1) {
      return res.status(400).json({
        message: 'Invalid input. Role and maxUsers (minimum 1) are required.',
      });
    }

    const roleDoc = await Role.findOne({ name: role });
    if (!roleDoc) {
      return res.status(404).json({ message: 'Role not found' });
    }

    const currentUserCount = await countActiveHolders(roleDoc._id);

    if (maxUsers < currentUserCount) {
      return res.status(400).json({
        message: `Cannot set limit (${maxUsers}) below current user count (${currentUserCount})`,
      });
    }

    await Role.updateOne(
      { name: role },
      {
        $set: {
          'quotaLimits.maxUsers': maxUsers,
          updatedAt: new Date(),
          updatedBy: req.user.id,
        },
      },
      { runValidators: true }
    );

    res.json({
      message: 'Role limit updated successfully',
      role,
      maxUsers,
      previousLimit: roleDoc.quotaLimits.maxUsers,
    });
  } catch (error) {
    logger.error('Error updating role limit:', error);
    res.status(500).json({
      message: 'Failed to update role limit',
      error: error.message,
    });
  }
});

module.exports = router;
