const express = require('express');
const { body, validationResult, query } = require('express-validator');
const User = require('../models/User');
const Role = require('../models/Role');
// const Organization = require('../models/Organization') // REMOVED - Using hierarchical models
// Models no longer needed for organization-based assignments
// const Union = require('../models/Union');
// const Conference = require('../models/Conference');
// const Church = require('../models/Church');
const UserService = require('../services/userService');
const {
  authenticateToken,
  authorize,
  validateOrganizationContext,
} = require('../middleware/auth');
const { checkRoleQuota } = require('../middleware/quotaCheck');
const authorizationService = require('../services/authorizationService');
const secureQueryBuilder = require('../utils/secureQueryBuilder');
const { AppError } = require('../middleware/errorHandler');

const router = express.Router();

// Helper function to derive hierarchical assignments from teamAssignments
async function deriveHierarchicalAssignments(user) {
  if (!user.teamAssignments || user.teamAssignments.length === 0) {
    return {
      unionAssignments: [],
      conferenceAssignments: [],
      churchAssignments: [],
    };
  }

  const unionAssignments = [];
  const conferenceAssignments = [];
  const churchAssignments = [];

  const processedUnions = new Set();
  const processedConferences = new Set();
  const processedChurches = new Set();

  // Process each team assignment to derive hierarchical assignments
  for (const teamAssignment of user.teamAssignments) {
    if (!teamAssignment.teamId || !teamAssignment.teamId.churchId) continue;

    const church = teamAssignment.teamId.churchId;
    const churchId = typeof church === 'object' ? church._id : church;

    // Add church assignment if not already processed
    if (!processedChurches.has(churchId.toString())) {
      processedChurches.add(churchId.toString());
      churchAssignments.push({
        church: church,
        role: {
          name: teamAssignment.role,
          displayName:
            teamAssignment.role.charAt(0).toUpperCase() +
            teamAssignment.role.slice(1),
        },
        assignedAt: teamAssignment.joinedAt || new Date(),
        assignedBy: teamAssignment.invitedBy,
      });
    }

    // If church has conference info, add conference assignment
    if (church.conferenceId) {
      const conference = church.conferenceId;
      const conferenceId =
        typeof conference === 'object' ? conference._id : conference;

      if (!processedConferences.has(conferenceId.toString())) {
        processedConferences.add(conferenceId.toString());
        conferenceAssignments.push({
          conference: conference,
          role: {
            name: teamAssignment.role,
            displayName:
              teamAssignment.role.charAt(0).toUpperCase() +
              teamAssignment.role.slice(1),
          },
          assignedAt: teamAssignment.joinedAt || new Date(),
          assignedBy: teamAssignment.invitedBy,
        });
      }
    }

    // If conference has union info, add union assignment
    if (church.conferenceId && church.conferenceId.unionId) {
      const union = church.conferenceId.unionId;
      const unionId = typeof union === 'object' ? union._id : union;

      if (!processedUnions.has(unionId.toString())) {
        processedUnions.add(unionId.toString());
        unionAssignments.push({
          union: union,
          role: {
            name: teamAssignment.role,
            displayName:
              teamAssignment.role.charAt(0).toUpperCase() +
              teamAssignment.role.slice(1),
          },
          assignedAt: teamAssignment.joinedAt || new Date(),
          assignedBy: teamAssignment.invitedBy,
        });
      }
    }
  }

  return {
    unionAssignments,
    conferenceAssignments,
    churchAssignments,
  };
}

// Apply authentication to all routes
router.use(authenticateToken);
router.use(validateOrganizationContext);

// GET /api/users - Get all users with pagination
router.get(
  '/',
  authorize('users.read'),
  [
    query('limit')
      .optional()
      .isInt({ min: 1, max: 100 })
      .withMessage('Limit must be between 1 and 100'),
    query('skip')
      .optional()
      .isInt({ min: 0 })
      .withMessage('Skip must be a non-negative integer'),
    query('search').optional().isString().trim(),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          success: false,
          message: 'Validation failed',
          errors: errors.array(),
        });
      }

      const limit = parseInt(req.query.limit) || 50;
      const skip = parseInt(req.query.skip) || 0;
      const search = req.query.search;

      // Build base query with search
      const searchConditions = search
        ? secureQueryBuilder.buildSearchConditions(search, ['name', 'email'])
        : {};

      // Build secure query with organization filtering
      const query = await secureQueryBuilder.buildUserQuery(
        req.user,
        searchConditions,
        { includeOwnData: false } // Don't include own data in user list
      );

      const users = await User.find(query)
        .populate({
          path: 'teamAssignments.teamId',
          select: 'name churchId',
          populate: {
            path: 'churchId',
            select: 'name conferenceId',
            populate: {
              path: 'conferenceId',
              select: 'name unionId',
              populate: {
                path: 'unionId',
                select: 'name',
              },
            },
          },
        })
        .populate('primaryTeam', 'name')
        // Populate hierarchical assignments
        .populate({
          path: 'unionAssignments.union',
          select: 'name',
        })
        .populate({
          path: 'unionAssignments.role',
          select: 'name displayName level',
        })
        .populate({
          path: 'conferenceAssignments.conference',
          select: 'name',
        })
        .populate({
          path: 'conferenceAssignments.role',
          select: 'name displayName level',
        })
        .populate({
          path: 'churchAssignments.church',
          select: 'name',
        })
        .populate({
          path: 'churchAssignments.role',
          select: 'name displayName level',
        })
        .select('-password')
        .limit(limit)
        .skip(skip)
        .sort({ createdAt: -1 });

      const total = await User.countDocuments(query);

      res.json({
        success: true,
        message: 'Users retrieved successfully',
        users: await Promise.all(
          users.map(async (user) => {
            const userJson = user.toJSON();

            // Check if user has stored hierarchical assignments
            const hasStoredAssignments =
              (userJson.unionAssignments &&
                userJson.unionAssignments.length > 0) ||
              (userJson.conferenceAssignments &&
                userJson.conferenceAssignments.length > 0) ||
              (userJson.churchAssignments &&
                userJson.churchAssignments.length > 0);

            // Use stored assignments if available, otherwise derive from team assignments
            let finalAssignments;
            if (hasStoredAssignments) {
              finalAssignments = {
                unionAssignments: userJson.unionAssignments || [],
                conferenceAssignments: userJson.conferenceAssignments || [],
                churchAssignments: userJson.churchAssignments || [],
              };
            } else {
              // Fall back to deriving from team assignments
              finalAssignments = await deriveHierarchicalAssignments(user);
            }

            // Add backward compatibility fields for frontend
            return {
              ...userJson,
              id: user._id,
              ...finalAssignments,
              organizations: [], // Empty for backward compatibility
            };
          })
        ),
        pagination: {
          total,
          limit,
          skip,
          hasMore: skip + limit < total,
        },
      });
    } catch (error) {
      // Error fetching users
      res.status(500).json({
        success: false,
        message: 'Internal server error',
        ...(process.env.NODE_ENV === 'development'
          ? { err: error.message }
          : {}),
      });
    }
  }
);

// GET /api/users/:userId - Get single user by ID
router.get('/:userId', authorize('users.read'), async (req, res) => {
  try {
    const { userId } = req.params;

    // Check if requesting user can access this user's data
    const canAccess = await authorizationService.canAccessUser(
      req.user,
      userId
    );
    if (!canAccess) {
      return res.status(403).json({
        success: false,
        message: 'You do not have permission to access this user',
      });
    }

    const user = await User.findById(userId)
      .populate({
        path: 'teamAssignments.teamId',
        select: 'name churchId',
        populate: {
          path: 'churchId',
          select: 'name conferenceId',
          populate: {
            path: 'conferenceId',
            select: 'name unionId',
            populate: {
              path: 'unionId',
              select: 'name',
            },
          },
        },
      })
      .populate('primaryTeam', 'name')
      .populate({
        path: 'unionAssignments.union',
        select: 'name',
      })
      .populate({
        path: 'unionAssignments.role',
        select: 'name displayName level',
      })
      .populate({
        path: 'conferenceAssignments.conference',
        select: 'name',
      })
      .populate({
        path: 'conferenceAssignments.role',
        select: 'name displayName level',
      })
      .populate({
        path: 'churchAssignments.church',
        select: 'name',
      })
      .populate({
        path: 'churchAssignments.role',
        select: 'name displayName level',
      })
      .select('-password');

    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found',
      });
    }

    const userJson = user.toJSON();

    // Check if user has stored hierarchical assignments
    const hasStoredAssignments =
      (userJson.unionAssignments && userJson.unionAssignments.length > 0) ||
      (userJson.conferenceAssignments &&
        userJson.conferenceAssignments.length > 0) ||
      (userJson.churchAssignments && userJson.churchAssignments.length > 0);

    // Use stored assignments if available, otherwise derive from team assignments
    let finalAssignments;
    if (hasStoredAssignments) {
      finalAssignments = {
        unionAssignments: userJson.unionAssignments || [],
        conferenceAssignments: userJson.conferenceAssignments || [],
        churchAssignments: userJson.churchAssignments || [],
      };
    } else {
      finalAssignments = await deriveHierarchicalAssignments(user);
    }

    res.json({
      ...userJson,
      id: user._id,
      ...finalAssignments,
      organizations: [],
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Internal server error',
      ...(process.env.NODE_ENV === 'development' ? { err: error.message } : {}),
    });
  }
});

// GET /api/users/:userId/roles - Get user roles
router.get('/:userId/roles', authorize('users.read'), async (req, res) => {
  try {
    const { userId } = req.params;

    // Check if requesting user can access this user's data
    const canAccess = await authorizationService.canAccessUser(
      req.user,
      userId
    );
    if (!canAccess) {
      return res.status(403).json({
        success: false,
        message: 'You do not have permission to access this user',
      });
    }

    const user = await User.findById(userId)
      .populate({
        path: 'teamAssignments.teamId',
        populate: {
          path: 'churchId',
          select: 'name',
          populate: {
            path: 'conferenceId',
            select: 'name',
            populate: { path: 'unionId', select: 'name' },
          },
        },
      })
      .populate('unionAssignments.role unionAssignments.union')
      .populate('conferenceAssignments.role conferenceAssignments.conference')
      .populate('churchAssignments.role churchAssignments.church')
      .select('-password');

    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found',
      });
    }

    // This answered with user.organizations, a field the User schema no longer
    // has, so the body was empty.
    res.json({
      unionAssignments: user.unionAssignments,
      conferenceAssignments: user.conferenceAssignments,
      churchAssignments: user.churchAssignments,
      teamAssignments: user.teamAssignments,
    });
  } catch (error) {
    // Error fetching user roles
    res.status(500).json({
      success: false,
      message: 'Internal server error',
      ...(process.env.NODE_ENV === 'development' ? { err: error.message } : {}),
    });
  }
});

// POST /api/users/:userId/roles - Assign role to user
router.post(
  '/:userId/roles',
  authorize('users.assign_role'),
  [
    body('entityId')
      .optional()
      .isMongoId()
      .withMessage('Valid entity ID is required'),
    body('organizationId')
      .optional()
      .isMongoId()
      .withMessage('Valid organization ID is required'),
    body('roleName').isString().trim().withMessage('Role name is required'),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          success: false,
          message: 'Validation failed',
          errors: errors.array(),
        });
      }

      const { userId } = req.params;
      const { entityId, organizationId, roleName } = req.body;
      const targetEntityId = entityId || organizationId;

      if (!targetEntityId) {
        return res.status(400).json({
          success: false,
          message: 'Entity ID is required',
        });
      }

      // Find the user
      const user = await User.findById(userId);
      if (!user) {
        return res.status(404).json({
          success: false,
          message: 'User not found',
        });
      }

      // Find the role by name
      const role = await Role.findOne({ name: roleName });
      if (!role) {
        return res.status(400).json({
          success: false,
          message: `Role "${roleName}" not found`,
        });
      }

      // Determine the entity type by checking each collection
      const Union = require('../models/Union');
      const Conference = require('../models/Conference');
      const Church = require('../models/Church');

      let entityType = null;
      let entity = null;

      // Check if it's a union
      entity = await Union.findById(targetEntityId);
      if (entity) {
        entityType = 'union';
      }

      // Check if it's a conference
      if (!entityType) {
        entity = await Conference.findById(targetEntityId);
        if (entity) {
          entityType = 'conference';
        }
      }

      // Check if it's a church
      if (!entityType) {
        entity = await Church.findById(targetEntityId);
        if (entity) {
          entityType = 'church';
        }
      }

      if (!entityType) {
        return res.status(400).json({
          success: false,
          message: 'Entity not found in unions, conferences, or churches',
        });
      }

      // Create the assignment
      const assignment = {
        [entityType]: targetEntityId,
        role: role._id,
        assignedAt: new Date(),
        assignedBy: req.user._id,
      };

      // Add to the appropriate assignment array
      const updateField = `${entityType}Assignments`;

      // Check if assignment already exists
      const existingAssignments = user[updateField] || [];
      const alreadyExists = existingAssignments.some(
        (a) => a[entityType]?.toString() === targetEntityId
      );

      if (alreadyExists) {
        // Update existing assignment
        await User.findOneAndUpdate(
          { _id: userId, [`${updateField}.${entityType}`]: targetEntityId },
          {
            $set: {
              [`${updateField}.$.role`]: role._id,
              [`${updateField}.$.assignedAt`]: new Date(),
              [`${updateField}.$.assignedBy`]: req.user._id,
            },
          }
        );
      } else {
        // Add new assignment
        await User.findByIdAndUpdate(userId, {
          $push: { [updateField]: assignment },
        });
      }

      // Fetch updated user with populated assignments
      const updatedUser = await User.findById(userId)
        .populate({
          path: 'unionAssignments.union',
          select: 'name',
        })
        .populate({
          path: 'unionAssignments.role',
          select: 'name displayName level',
        })
        .populate({
          path: 'conferenceAssignments.conference',
          select: 'name',
        })
        .populate({
          path: 'conferenceAssignments.role',
          select: 'name displayName level',
        })
        .populate({
          path: 'churchAssignments.church',
          select: 'name',
        })
        .populate({
          path: 'churchAssignments.role',
          select: 'name displayName level',
        })
        .select('-password');

      res.json({
        success: true,
        message: 'Role assigned successfully',
        data: updatedUser,
      });
    } catch (error) {
      // Error assigning role
      res.status(500).json({
        success: false,
        message: 'Internal server error',
        ...(process.env.NODE_ENV === 'development'
          ? { err: error.message }
          : {}),
      });
    }
  }
);

// DELETE /api/users/:userId/roles/:organizationId - Revoke user role
router.delete(
  '/:userId/roles/:organizationId',
  authorize('users.assign_role'),
  async (req, res) => {
    try {
      // Note: Organization-based role revocation is deprecated in the new team-centric system
      return res.status(400).json({
        success: false,
        message:
          'Direct organization role revocation is deprecated. Please manage team assignments instead.',
        details:
          'The system has migrated to a team-centric model where users are assigned to teams rather than directly to organizations.',
      });
    } catch (error) {
      // Error revoking role
      res.status(500).json({
        success: false,
        message: 'Internal server error',
        ...(process.env.NODE_ENV === 'development'
          ? { err: error.message }
          : {}),
      });
    }
  }
);

// POST /api/users - Create new user
router.post(
  '/',
  authorize('users.create'),
  checkRoleQuota, // Check role quota before creating user
  [
    body('name')
      .isString()
      .trim()
      .isLength({ min: 1 })
      .withMessage('Name is required'),
    body('email').isEmail().withMessage('Valid email is required'),
    body('password')
      .optional()
      .isString()
      .isLength({ min: 6 })
      .withMessage('Password must be at least 6 characters'),
    body('requirePasswordSetup')
      .optional()
      .isBoolean()
      .withMessage('requirePasswordSetup must be boolean'),
    body('phone')
      .optional()
      .isString()
      .trim()
      .withMessage('Phone must be a string'),
    body('address')
      .optional()
      .isString()
      .trim()
      .withMessage('Address must be a string'),
    body('city')
      .optional()
      .isString()
      .trim()
      .withMessage('City must be a string'),
    body('state')
      .optional()
      .isString()
      .trim()
      .withMessage('State must be a string'),
    body('country')
      .optional()
      .isString()
      .trim()
      .withMessage('Country must be a string'),
    body('verified')
      .optional()
      .isBoolean()
      .withMessage('Verified must be boolean'),
    body('primaryTeam')
      .optional()
      .isMongoId()
      .withMessage('Valid team ID required'),
    body('organizations')
      .optional()
      .isArray()
      .withMessage('Organizations must be an array'),
    body('organizationId')
      .optional()
      .isMongoId()
      .withMessage('Valid organization ID required'),
    body('role')
      .optional()
      .isString()
      .trim()
      .withMessage('Role must be a string'),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          success: false,
          message: 'Validation failed',
          errors: errors.array(),
        });
      }

      const {
        name,
        email,
        password,
        requirePasswordSetup,
        phone,
        address,
        city,
        state,
        country,
        verified,
        organizations,
        organizationId,
        role,
        // Hierarchical assignments
        unionAssignments,
        conferenceAssignments,
        churchAssignments,
      } = req.body;

      // Prepare organizations array if role assignment is provided
      let organizationsArray = organizations || [];

      // If organizationId and role are provided, add to organizations array
      if (organizationId && role) {
        // Verify the role exists
        const roleDoc = await Role.findOne({ name: role });
        if (!roleDoc) {
          return res.status(400).json({
            success: false,
            message: 'Invalid role specified',
          });
        }

        // Add to organizations array
        organizationsArray = [
          {
            organizationId,
            roleName: role,
          },
        ];
      }

      // Create user data object
      const userData = {
        name,
        email,
        requirePasswordSetup,
        phone,
        address,
        city,
        state,
        country,
        verified: verified ?? false,
        organizations: organizationsArray,
        // Include hierarchical assignments
        unionAssignments: unionAssignments || [],
        conferenceAssignments: conferenceAssignments || [],
        churchAssignments: churchAssignments || [],
      };

      // Only add password if explicitly provided
      // Users created without passwords will need to set them via email verification
      if (password) {
        userData.password = password;
      }

      // Use UserService to create user with proper validation and role assignment
      const user = await UserService.createUser(userData, req.user._id);

      // Say so when the invitation did not go out. The account exists either
      // way, but an admin told only "User created successfully" has no way to
      // know the person will never receive anything — which is exactly how an
      // invited colleague ended up waiting on an email that never left.
      const invitationFailed = user.invitationSent === false;

      // The raw transport error stays out of the response. It reads like
      // `connect ECONNREFUSED mail.internal:587` — naming the mail host and
      // port — and an admin can act on none of it; the message below already
      // tells them what to do instead. userService has already logged it, which
      // is where that detail belongs.
      const userForResponse = { ...user };
      delete userForResponse.invitationError;

      res.status(201).json({
        success: true,
        message: invitationFailed
          ? 'User created, but the invitation email could not be sent. Use Resend Invitation, or send them a password reset instead.'
          : 'User created successfully',
        invitationSent: user.invitationSent,
        data: userForResponse,
      });
    } catch (error) {
      if (error instanceof AppError) {
        return res.status(error.statusCode).json({
          success: false,
          message: error.message,
          ...(error.errors ? { errors: error.errors } : {}),
        });
      }
      res.status(500).json({
        success: false,
        message: 'Internal server error',
        ...(process.env.NODE_ENV === 'development'
          ? { err: error.message }
          : {}),
      });
    }
  }
);

// PUT /api/users/:userId - Update user
router.put(
  '/:userId',
  authorize('users.update'),
  [
    body('name')
      .optional()
      .isString()
      .trim()
      .isLength({ min: 1 })
      .withMessage('Name must be valid'),
    body('email').optional().isEmail().withMessage('Valid email is required'),
    body('phone')
      .optional()
      .isString()
      .trim()
      .withMessage('Phone must be a string'),
    body('address')
      .optional()
      .isString()
      .trim()
      .withMessage('Address must be a string'),
    body('city')
      .optional()
      .isString()
      .trim()
      .withMessage('City must be a string'),
    body('state')
      .optional()
      .isString()
      .trim()
      .withMessage('State must be a string'),
    body('country')
      .optional()
      .isString()
      .trim()
      .withMessage('Country must be a string'),
    body('verified')
      .optional()
      .isBoolean()
      .withMessage('Verified must be boolean'),
    body('isActive')
      .optional()
      .isBoolean()
      .withMessage('isActive must be boolean'),
    body('primaryTeam')
      .optional()
      .isMongoId()
      .withMessage('Valid team ID required'),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          success: false,
          message: 'Validation failed',
          errors: errors.array(),
        });
      }

      const { userId } = req.params;
      const updates = req.body;

      // If email is being updated, check if it's already taken
      if (updates.email) {
        const existingUser = await User.findOne({
          email: updates.email,
          _id: { $ne: userId },
        });
        if (existingUser) {
          return res.status(400).json({
            success: false,
            message: 'Email is already in use by another user',
          });
        }
      }

      // Remove fields that shouldn't be updated directly
      delete updates.password;
      delete updates.organizations;
      delete updates._id;
      delete updates.id;
      delete updates.isSuperAdmin;
      delete updates.role;
      delete updates.permissions;

      // Add update metadata
      updates.updatedAt = new Date();
      updates.updatedBy = req.user._id;

      const user = await User.findByIdAndUpdate(
        userId,
        { $set: updates },
        { new: true, runValidators: true }
      )
        .populate({
          path: 'teamAssignments.teamId',
          select: 'name churchId',
          populate: {
            path: 'churchId',
            select: 'name conferenceId',
            populate: {
              path: 'conferenceId',
              select: 'name unionId',
              populate: {
                path: 'unionId',
                select: 'name',
              },
            },
          },
        })
        .populate('primaryTeam', 'name')
        // Populate hierarchical assignments
        .populate({
          path: 'unionAssignments.union',
          select: 'name',
        })
        .populate({
          path: 'unionAssignments.role',
          select: 'name displayName level',
        })
        .populate({
          path: 'conferenceAssignments.conference',
          select: 'name',
        })
        .populate({
          path: 'conferenceAssignments.role',
          select: 'name displayName level',
        })
        .populate({
          path: 'churchAssignments.church',
          select: 'name',
        })
        .populate({
          path: 'churchAssignments.role',
          select: 'name displayName level',
        })
        .select('-password');

      if (!user) {
        return res.status(404).json({
          success: false,
          message: 'User not found',
        });
      }

      const userJson = user.toJSON();

      // Check if user has stored hierarchical assignments
      const hasStoredAssignments =
        (userJson.unionAssignments && userJson.unionAssignments.length > 0) ||
        (userJson.conferenceAssignments &&
          userJson.conferenceAssignments.length > 0) ||
        (userJson.churchAssignments && userJson.churchAssignments.length > 0);

      // Use stored assignments if available, otherwise derive from team assignments
      let finalAssignments;
      if (hasStoredAssignments) {
        finalAssignments = {
          unionAssignments: userJson.unionAssignments || [],
          conferenceAssignments: userJson.conferenceAssignments || [],
          churchAssignments: userJson.churchAssignments || [],
        };
      } else {
        finalAssignments = await deriveHierarchicalAssignments(user);
      }

      res.json({
        success: true,
        message: 'User updated successfully',
        data: {
          ...userJson,
          id: user._id,
          ...finalAssignments,
          organizations: [], // Empty for backward compatibility
        },
      });
    } catch (error) {
      if (error instanceof AppError) {
        return res.status(error.statusCode).json({
          success: false,
          message: error.message,
          ...(error.errors ? { errors: error.errors } : {}),
        });
      }
      res.status(500).json({
        success: false,
        message: 'Internal server error',
        ...(process.env.NODE_ENV === 'development'
          ? { err: error.message }
          : {}),
      });
    }
  }
);

// GET /api/users/:userId/permissions - Get user permissions for organization
router.get(
  '/:userId/permissions',
  authorize('users.read'),
  [
    query('organizationId')
      .optional()
      .isMongoId()
      .withMessage('Valid organization ID required'),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          success: false,
          message: 'Validation failed',
          errors: errors.array(),
        });
      }

      const { userId } = req.params;
      const organizationId =
        req.query.organizationId || req.headers['x-organization-id'];

      if (!organizationId) {
        return res.status(400).json({
          success: false,
          message: 'Organization context required',
        });
      }

      // Only allow users to query their own permissions or if they have user.manage permission
      if (userId !== req.user._id.toString()) {
        const hasPermission =
          req.userPermissions?.permissions?.includes('users.manage') ||
          req.userPermissions?.permissions?.includes('users.*') ||
          req.userPermissions?.permissions?.includes('*');

        if (!hasPermission) {
          return res.status(403).json({
            success: false,
            message: 'You can only view your own permissions',
          });
        }

        // Even with permission, verify they can access this user
        const canAccess = await authorizationService.canAccessUser(
          req.user,
          userId
        );
        if (!canAccess) {
          return res.status(403).json({
            success: false,
            message:
              "You do not have permission to view this user's permissions",
          });
        }
      }

      const user = await User.findById(userId);
      if (!user) {
        return res.status(404).json({
          success: false,
          message: 'User not found',
        });
      }

      // Check if user is super admin
      if (authorizationService.isSuperAdmin(user)) {
        return res.json({
          role: {
            id: 'super_admin',
            name: 'super_admin',
            displayName: 'Super Administrator',
            level: 'system',
          },
          permissions: ['*'],
          organization: organizationId,
        });
      }

      const permissions =
        await user.getPermissionsForOrganization(organizationId);

      res.json(permissions);
    } catch (error) {
      // Error fetching user permissions
      res.status(500).json({
        success: false,
        message: 'Internal server error',
        ...(process.env.NODE_ENV === 'development'
          ? { err: error.message }
          : {}),
      });
    }
  }
);

// DELETE /api/users/:userId - Delete user (soft delete)
router.delete('/:userId', authorize('users.delete'), async (req, res) => {
  try {
    const { userId } = req.params;

    // Check if requesting user can delete this user
    const canAccess = await authorizationService.canAccessUser(
      req.user,
      userId
    );
    if (!canAccess) {
      return res.status(403).json({
        success: false,
        message: 'You do not have permission to delete this user',
      });
    }

    // Find user. Roles are populated so a super admin by role assignment counts.
    const user = await User.findById(userId).populate(
      'unionAssignments.role conferenceAssignments.role churchAssignments.role'
    );
    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found',
      });
    }

    // Prevent self-deletion
    if (user._id.toString() === req.user._id.toString()) {
      return res.status(403).json({
        success: false,
        message: 'Cannot delete your own account',
      });
    }

    // Prevent deletion of users with higher-level roles. This read the removed
    // `organizations` field, so it never fired and anyone with users.delete
    // could delete a super admin.
    const userHasHigherRole =
      authorizationService.isSuperAdmin(user) &&
      !authorizationService.isSuperAdmin(req.user);

    if (userHasHigherRole) {
      return res.status(403).json({
        success: false,
        message: 'Cannot delete users with higher-level roles',
      });
    }

    // Hard delete the user (permanent removal)
    await User.findByIdAndDelete(userId);

    res.json({
      success: true,
      message: 'User deleted successfully',
      data: {
        id: userId,
        name: user.name,
        email: user.email,
        deleted: true,
      },
    });
  } catch (error) {
    // Error deleting user
    res.status(500).json({
      success: false,
      message: 'Internal server error',
      ...(process.env.NODE_ENV === 'development' ? { err: error.message } : {}),
    });
  }
});

// GET /api/users/team/:teamId - Get users by team
router.get(
  '/team/:teamId',
  authorize('teams.read'),
  [
    query('limit')
      .optional()
      .isInt({ min: 1, max: 100 })
      .withMessage('Limit must be between 1 and 100'),
    query('skip')
      .optional()
      .isInt({ min: 0 })
      .withMessage('Skip must be a non-negative integer'),
    query('role')
      .optional()
      .isIn(['leader', 'member', 'communications'])
      .withMessage('Invalid team role'),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          success: false,
          message: 'Validation failed',
          errors: errors.array(),
        });
      }

      const { teamId } = req.params;
      const { role, limit = 50, skip = 0 } = req.query;

      // Verify team exists and user has access
      const Team = require('../models/Team');
      const team = await Team.findById(teamId);

      if (!team) {
        return res.status(404).json({
          success: false,
          message: 'Team not found',
        });
      }

      // Check if user can access this team
      const hasAccess = await authorizationService.canAccessOrganization(
        req.user,
        team.organizationId,
        'teams.read'
      );

      const isMember = req.user.teamAssignments?.some(
        (assignment) => assignment.teamId.toString() === teamId
      );

      if (!hasAccess && !isMember) {
        return res.status(403).json({
          success: false,
          message: 'No permission to view team members',
        });
      }

      // Build query for team members
      const query = { 'teamAssignments.teamId': teamId };
      if (role) {
        query['teamAssignments.role'] = role;
      }

      const users = await User.find(query)
        .populate({
          path: 'teamAssignments.teamId',
          populate: {
            path: 'churchId',
            select: 'name',
            populate: {
              path: 'conferenceId',
              select: 'name',
              populate: { path: 'unionId', select: 'name' },
            },
          },
        })
        .select('-password')
        .limit(parseInt(limit))
        .skip(parseInt(skip))
        .sort({ 'teamAssignments.assignedAt': -1 });

      const total = await User.countDocuments(query);

      // Add team role to each user
      const usersWithTeamRole = users.map((user) => {
        const teamAssignment = user.teamAssignments.find(
          (a) => a.teamId.toString() === teamId
        );
        return {
          ...user.toJSON(),
          teamRole: teamAssignment?.role || 'member',
          teamAssignedAt: teamAssignment?.assignedAt,
        };
      });

      res.json({
        success: true,
        message: 'Team members retrieved successfully',
        data: usersWithTeamRole,
        pagination: {
          total,
          limit: parseInt(limit),
          skip: parseInt(skip),
          hasMore: parseInt(skip) + parseInt(limit) < total,
        },
      });
    } catch (error) {
      res.status(500).json({
        success: false,
        message: 'Internal server error',
        ...(process.env.NODE_ENV === 'development'
          ? { err: error.message }
          : {}),
      });
    }
  }
);

// GET /api/users/:userId/teams - Get user's team assignments
router.get('/:userId/teams', authorize('users.read'), async (req, res) => {
  try {
    const { userId } = req.params;

    // Check if requester can access this user's data
    const canAccess = await authorizationService.canAccessUser(
      req.user,
      userId
    );

    if (!canAccess) {
      return res.status(403).json({
        success: false,
        message: "Insufficient permissions to view this user's teams",
      });
    }

    // A team belongs to a church. This populated the team's organizationId,
    // which Team does not have, so mongoose threw for anyone in a team.
    const user = await User.findById(userId).populate({
      path: 'teamAssignments.teamId',
      populate: {
        path: 'churchId',
        select: 'name',
      },
    });

    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found',
      });
    }

    const teams = user.teamAssignments.map((assignment) => ({
      team: assignment.teamId,
      role: assignment.role,
      assignedAt: assignment.assignedAt,
      assignedBy: assignment.assignedBy,
      permissions: assignment.permissions,
    }));

    res.json({
      success: true,
      message: 'User teams retrieved successfully',
      data: teams,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Internal server error',
      ...(process.env.NODE_ENV === 'development' ? { err: error.message } : {}),
    });
  }
});

// PUT /api/users/:userId/primary-team - Update user's primary team
router.put(
  '/:userId/primary-team',
  authorize('users.update'),
  [body('teamId').isMongoId().withMessage('Valid team ID is required')],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          success: false,
          message: 'Validation failed',
          errors: errors.array(),
        });
      }

      const { userId } = req.params;
      const { teamId } = req.body;

      // Check if requester can update this user
      const canAccess = await authorizationService.canAccessUser(
        req.user,
        userId
      );

      if (!canAccess) {
        return res.status(403).json({
          success: false,
          message: 'Insufficient permissions to update this user',
        });
      }

      const user = await User.findById(userId);
      if (!user) {
        return res.status(404).json({
          success: false,
          message: 'User not found',
        });
      }

      // Verify user is member of the team
      const isMember = user.teamAssignments.some(
        (assignment) => assignment.teamId.toString() === teamId
      );

      if (!isMember) {
        return res.status(400).json({
          success: false,
          message: 'User is not a member of this team',
        });
      }

      // Update primary team
      user.primaryTeam = teamId;
      await user.save();

      res.json({
        success: true,
        message: 'Primary team updated successfully',
        data: {
          userId: user._id,
          primaryTeam: teamId,
        },
      });
    } catch (error) {
      res.status(500).json({
        success: false,
        message: 'Internal server error',
        ...(process.env.NODE_ENV === 'development'
          ? { err: error.message }
          : {}),
      });
    }
  }
);

module.exports = router;
