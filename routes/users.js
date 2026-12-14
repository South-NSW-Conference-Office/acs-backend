const express = require('express');
const { body, validationResult, query } = require('express-validator');
const User = require('../models/User');
const Role = require('../models/Role');
const Union = require('../models/Union');
const Conference = require('../models/Conference');
const Church = require('../models/Church');
const UserService = require('../services/userService');
const { authenticateToken, authorize } = require('../middleware/auth');
const { auditLogMiddleware: auditLog } = require('../middleware/auditLog');
const authorizationService = require('../services/authorizationService');
const secureQueryBuilder = require('../utils/secureQueryBuilder');
const { AppError } = require('../middleware/errorHandler');
const { isObjectIdHex } = require('../utils/objectId');
const { validatePassword } = require('../config/security');
const { TEAM_ROLES, activeMembersOf } = require('../utils/teamRoles');
const { emailLookup } = require('../utils/email');

const router = express.Router();

// What PUT /api/users/:userId may change. Anyone may edit their own profile; an
// admin who manages the user may also change how they sign in.
const PROFILE_FIELDS = ['name', 'phone', 'address', 'city', 'state', 'country'];
const ACCOUNT_FIELDS = ['email', 'isActive', 'verified'];

// Why `caller` may not give `role` at `entity`, a union, conference or church
// (`kind`), or null. It must be a role they may give there
// (authorizationService.canGrantRole), and the role's limit (Settings > Role
// Limits) must have room. `userId` is who gets it, if they exist already. Both
// routes that give a role ask this; the limit used to be checked only by
// checkRoleQuota, which read a body field neither route gives roles by.
async function refuseGrant(caller, role, entity, kind, userId = null) {
  if (!authorizationService.canGrantRole(caller, role, entity)) {
    return { status: 403, message: `You cannot give the role "${role.name}" there` };
  }
  if (!role.quotaLimits?.maxUsers) return null;

  let quota;
  try {
    quota = await role.checkQuota(entity._id, kind, userId);
  } catch (error) {
    // A church-wide limit cannot be counted at a conference, for one.
    return { status: 400, message: `The limit on "${role.name}" cannot be checked at a ${kind}: ${error.message}` };
  }
  if (quota.allowed) return null;
  return {
    status: 403,
    message: `Role quota exceeded for ${role.displayName}`,
    quota: { current: quota.current, max: quota.max, remaining: 0 },
  };
}

// Why POST /api/users refuses the roles in its body, or null if it may give
// them all (refuseGrant, for each).
async function refuseRolesBeyondCaller(caller, body) {
  for (const [list, key, Entity] of [
    ['unionAssignments', 'union', Union],
    ['conferenceAssignments', 'conference', Conference],
    ['churchAssignments', 'church', Church],
  ]) {
    const assignments = body[list] ?? [];
    if (!Array.isArray(assignments)) {
      return { status: 400, message: `${list} must be an array` };
    }
    for (const assignment of assignments) {
      const [role, entity] = await Promise.all([
        isObjectIdHex(assignment?.role) ? Role.findById(assignment.role) : null,
        isObjectIdHex(assignment?.[key]) ? Entity.findById(assignment[key]) : null,
      ]);
      if (!role || !entity) {
        return { status: 400, message: `Unknown role or ${key} in ${list}` };
      }
      const refusal = await refuseGrant(caller, role, entity, key);
      if (refusal) return refusal;
    }
  }
  return null;
}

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
// Every write here is audited: who, what, and from which address.
router.use(auditLog());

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

    const target = await authorizationService.findUserForAuthority(userId);
    if (!authorizationService.canActOnUser(req.user, target, 'read')) {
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

    const target = await authorizationService.findUserForAuthority(userId);
    if (!authorizationService.canActOnUser(req.user, target, 'read')) {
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

      const user = await authorizationService.findUserForAuthority(userId);
      if (!authorizationService.canActOnUser(req.user, user, 'assign')) {
        return res.status(403).json({
          success: false,
          message: "You do not have permission to change this user's roles",
        });
      }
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

      const refusal = await refuseGrant(req.user, role, entity, entityType, user._id);
      if (refusal) {
        const { status, ...body } = refusal;
        return res.status(status).json({ success: false, ...body });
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

      // Check if assignment already exists. The entity is populated, so compare
      // its _id: a document's toString() is not its id.
      const existingAssignments = user[updateField] || [];
      const alreadyExists = existingAssignments.some(
        (a) => String(a[entityType]?._id ?? a[entityType]) === targetEntityId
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
          },
          { runValidators: true }
        );
      } else {
        // Add new assignment
        await User.findByIdAndUpdate(
          userId,
          { $push: { [updateField]: assignment } },
          { runValidators: true }
        );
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

// DELETE /api/users/:userId/roles/:organizationId - Remove the user's role at a
// union, conference or church. The admin panel calls this for each role it drops
// before it adds the new ones. It used to answer 400 and the panel relied on
// PUT /api/users/:userId overwriting the role arrays, which PUT no longer does.
router.delete(
  '/:userId/roles/:organizationId',
  authorize('users.assign_role'),
  async (req, res) => {
    try {
      const { userId, organizationId } = req.params;

      const user = await authorizationService.findUserForAuthority(userId);
      if (!authorizationService.canActOnUser(req.user, user, 'manage')) {
        return res.status(403).json({
          success: false,
          message: "You do not have permission to change this user's roles",
        });
      }
      if (!user) {
        return res.status(404).json({
          success: false,
          message: 'User not found',
        });
      }

      const held = [
        ['unionAssignments', 'union'],
        ['conferenceAssignments', 'conference'],
        ['churchAssignments', 'church'],
      ].find(([list, entity]) =>
        (user[list] || []).some(
          (a) => String(a[entity]?._id ?? a[entity]) === organizationId
        )
      );
      if (!held) {
        return res.status(404).json({
          success: false,
          message: 'The user holds no role there',
        });
      }

      const [list, entity] = held;
      // unassignedBy: if that was their last role, they stay this admin's (the
      // panel's "move" sends this DELETE, then the POST of the new role).
      await User.updateOne(
        { _id: user._id },
        {
          $pull: { [list]: { [entity]: organizationId } },
          $set: { unassignedBy: req.user._id },
        },
        { runValidators: true }
      );

      res.json({ success: true, message: 'Role removed' });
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

      // The same rules as setting or resetting a password. Accounts created
      // here with "123456" could sign in.
      if (req.body.password) {
        const passwordCheck = validatePassword(req.body.password);
        if (!passwordCheck.valid) {
          return res.status(400).json({
            success: false,
            message: 'Password does not meet requirements',
            errors: passwordCheck.errors,
          });
        }
      }

      const refusal = await refuseRolesBeyondCaller(req.user, req.body);
      if (refusal) {
        const { status, ...body } = refusal;
        return res.status(status).json({ success: false, ...body });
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

      // Named fields only: never tokens, roles or flags. This used to $set the
      // whole body, so an admin could plant a reset token on a super admin or
      // write their own role arrays. Roles change through /:userId/roles.
      const target = await authorizationService.findUserForAuthority(userId);
      const isSelf = target && String(target._id) === String(req.user._id);
      const editable = authorizationService.canActOnUser(
        req.user,
        target,
        'manage'
      )
        ? [...PROFILE_FIELDS, ...ACCOUNT_FIELDS]
        : isSelf
          ? PROFILE_FIELDS
          : null;
      if (!editable) {
        return res.status(403).json({
          success: false,
          message: 'You do not have permission to edit this user',
        });
      }
      const updates = {};
      for (const field of editable) {
        if (req.body[field] !== undefined) updates[field] = req.body[field];
      }

      // If email is being updated, check if it's already taken
      if (updates.email) {
        const existingUser = await User.findOne({
          email: emailLookup(updates.email),
          _id: { $ne: userId },
        });
        if (existingUser) {
          return res.status(400).json({
            success: false,
            message: 'Email is already in use by another user',
          });
        }
      }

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
      const { organizationId } = req.query;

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
        const target = await authorizationService.findUserForAuthority(userId);
        if (!authorizationService.canActOnUser(req.user, target, 'read')) {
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

    const user = await authorizationService.findUserForAuthority(userId);
    if (user && String(user._id) === String(req.user._id)) {
      return res.status(403).json({
        success: false,
        message: 'Cannot delete your own account',
      });
    }

    // Only someone below the caller, in their branch. A super admin is out of
    // reach of everyone but another super admin.
    if (!authorizationService.canActOnUser(req.user, user, 'manage')) {
      return res.status(403).json({
        success: false,
        message: 'You do not have permission to delete this user',
      });
    }
    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found',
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
      .isIn(TEAM_ROLES)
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

      const query = activeMembersOf(teamId, role);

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

    const target = await authorizationService.findUserForAuthority(userId);
    if (!authorizationService.canActOnUser(req.user, target, 'read')) {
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

      // Their own primary team, or that of someone they manage.
      const target = await authorizationService.findUserForAuthority(userId);
      const isSelf = target && String(target._id) === String(req.user._id);
      if (
        !isSelf &&
        !authorizationService.canActOnUser(req.user, target, 'manage')
      ) {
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
