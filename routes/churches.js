const express = require('express');
const { body, validationResult, query } = require('express-validator');
const Church = require('../models/Church');
const Conference = require('../models/Conference');
const MediaFile = require('../models/MediaFile');
const { authenticateToken } = require('../middleware/auth');
const { authorizeHierarchical } = require('../middleware/hierarchicalAuth');
const { auditLogMiddleware: auditLog } = require('../middleware/auditLog');
const hierarchicalAuthService = require('../services/hierarchicalAuthService');
const storageService = require('../services/storageService');
const {
  upload,
  requireFile,
  validateImageDimensions,
} = require('../middleware/uploadMiddleware');

const {
  formatChurchResponse,
  formatChurchListItem,
  normalizeChurchInput,
} = require('../utils/churchFormatter');

const router = express.Router();

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ── Helper functions ─────────────────────────────────────────────────────────

const { isObjectIdHex } = require('../utils/objectId');

/** Middleware: reject invalid ObjectId params early with a clean 400 */
function validateObjectId(req, res, next) {
  if (!isObjectIdHex(req.params.id)) {
    return res.status(400).json({
      success: false,
      message: 'Invalid Church ID format',
    });
  }
  next();
}

/** Convert nested object to MongoDB dot-notation for safe $set updates */
function toDotNotation(obj, prefix = '') {
  const result = {};
  for (const [key, value] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (
      value !== null &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      !(value instanceof Date)
    ) {
      Object.assign(result, toDotNotation(value, path));
    } else {
      result[path] = value;
    }
  }
  return result;
}

/** Whitelist of fields clients may set via PUT */
const ALLOWED_FIELDS = [
  'name',
  'code',
  'location',
  'contact',
  'leadership',
  'facilities',
  'services',
  'outreach',
  'settings',
];

/** Pick only allowed top-level keys from the request body */
function pickAllowedFields(body) {
  const picked = {};
  for (const key of ALLOWED_FIELDS) {
    if (body[key] !== undefined) picked[key] = body[key];
  }
  return picked;
}

/** Centralised error handler for Church routes */
function handleChurchError(error, res) {
  if (error.code === 11000) {
    const field = Object.keys(error.keyPattern || {})[0] || 'field';
    return res.status(409).json({
      success: false,
      message: `A Church with that ${field} already exists`,
    });
  }
  if (error.name === 'ValidationError') {
    const fields = Object.values(error.errors || {}).map((e) => e.message);
    return res.status(400).json({
      success: false,
      message: 'Validation failed',
      errors: fields,
    });
  }
  return res.status(500).json({
    success: false,
    message: 'Internal server error',
  });
}

// =============================================================================
// Churches list cache
// Keyed by a cache key derived from query params + user hierarchy path.
// Invalidated whenever a church is created, updated, or deleted.
// =============================================================================
const _churchListCache = new Map();
const CHURCH_CACHE_TTL = 60_000; // 60 seconds

function buildCacheKey(query, page, limit) {
  return JSON.stringify({ ...query, page, limit });
}

function getChurchCache(key) {
  const entry = _churchListCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.ts > CHURCH_CACHE_TTL) {
    _churchListCache.delete(key);
    return null;
  }
  return entry.data;
}

function setChurchCache(key, data) {
  _churchListCache.set(key, { data, ts: Date.now() });
}

function invalidateChurchCache() {
  _churchListCache.clear();
}

// ── Routes ───────────────────────────────────────────────────────────────────

// =============================================================================
// PUBLIC routes — NO auth required (must be above router.use(authenticateToken))
// =============================================================================

/**
 * GET /api/churches/public/:id
 * Public single church detail — no token needed.
 * Returns full formatted church data required by ChurchDetails page.
 */
router.get('/public/:id', async (req, res) => {
  try {
    if (!isObjectIdHex(req.params.id)) {
      return res
        .status(400)
        .json({ success: false, message: 'Invalid Church ID format' });
    }
    const church = await Church.findOne({ _id: req.params.id, isActive: true })
      .populate('conferenceId', 'name code')
      .lean();
    if (!church) {
      return res
        .status(404)
        .json({ success: false, message: 'Church not found' });
    }
    res.json({ success: true, data: formatChurchResponse(church) });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Failed to load church' });
  }
});

/**
 * GET /api/churches/public
 * Public church listing — no token needed.
 * Returns active churches with fields sufficient for ChurchCard rendering.
 * Supports ?search=, ?state=, ?conferenceId= query params.
 */
router.get('/public', async (req, res) => {
  try {
    const { search, state, conferenceId } = req.query;

    const filter = { isActive: true };
    if (conferenceId) filter.conferenceId = conferenceId;
    if (state)
      filter['location.address.state'] = new RegExp(
        `^${escapeRegex(state)}$`,
        'i'
      );
    if (search) {
      const re = new RegExp(escapeRegex(search), 'i');
      filter.$or = [
        { name: re },
        { 'location.address.city': re },
        { 'location.address.state': re },
      ];
    }

    const churches = await Church.find(filter)
      .select(
        'name code location contact leadership primaryImage outreach conferenceId isActive metadata'
      )
      .populate('conferenceId', 'name code')
      .sort({ name: 1 })
      .lean();

    const data = churches.map(formatChurchListItem);

    res.json({ success: true, data, total: data.length });
  } catch (err) {
    res
      .status(500)
      .json({ success: false, message: 'Failed to load churches' });
  }
});

// Apply authentication to all routes below this line
router.use(authenticateToken);

/**
 * The filter for the churches a user may list: every church for a super admin,
 * their own branch for an org-level admin, plus the churches their active teams
 * belong to (the team form needs its own church). Null means none: a signed-in
 * user with no role used to get every church, and conference and union admins
 * every church in the system.
 */
async function churchListScope(user) {
  const subtree = await hierarchicalAuthService.subtreeFilter(user);
  if (subtree && Object.keys(subtree).length === 0) return {};

  const teamChurchIds = await hierarchicalAuthService.getActiveTeamChurchIds(user);
  const branches = [
    ...(subtree ? [subtree] : []),
    ...(teamChurchIds.length > 0 ? [{ _id: { $in: teamChurchIds } }] : []),
  ];
  if (branches.length === 0) return null;
  return { $or: branches };
}

// GET /api/churches - Get paginated churches
router.get(
  '/',
  authorizeHierarchical('read', 'church'),
  [
    query('conferenceId')
      .optional()
      .isMongoId()
      .withMessage('Valid conference ID required'),
    query('city').optional().isString().withMessage('City must be a string'),
    query('state').optional().isString().withMessage('State must be a string'),
    query('search')
      .optional()
      .isString()
      .withMessage('Search must be a string'),
    query('includeInactive')
      .optional()
      .isBoolean()
      .withMessage('includeInactive must be a boolean'),
    query('page')
      .optional()
      .isInt({ min: 1 })
      .withMessage('Page must be a positive integer'),
    query('limit')
      .optional()
      .isInt({ min: 1, max: 1000 })
      .withMessage('Limit must be 1–1000'),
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

      const { conferenceId, city, state, search, includeInactive } = req.query;
      const page = Math.max(1, parseInt(req.query.page || '1', 10));
      const limit = Math.min(
        100,
        Math.max(1, parseInt(req.query.limit || '25', 10))
      );
      const skip = (page - 1) * limit;

      const scope = await churchListScope(req.user);
      if (!scope) {
        return res.json({
          success: true,
          message: 'Churches retrieved successfully',
          data: [],
          pagination: { page, limit, total: 0, totalPages: 1 },
        });
      }

      const filter = { ...scope };
      if (!includeInactive || includeInactive !== 'true')
        filter.isActive = true;
      if (conferenceId) filter.conferenceId = conferenceId;
      if (city)
        filter['location.address.city'] = new RegExp(escapeRegex(city), 'i');
      if (state)
        filter['location.address.state'] = new RegExp(escapeRegex(state), 'i');
      if (search) {
        const re = new RegExp(escapeRegex(search), 'i');
        filter.$and = [
          {
            $or: [
              { name: re },
              { 'location.address.city': re },
              { 'location.address.state': re },
            ],
          },
        ];
      }

      // Serve from cache when available
      const cacheKey = buildCacheKey(filter, page, limit);
      const cached = getChurchCache(cacheKey);
      if (cached) {
        res.set('Cache-Control', 'private, max-age=60');
        return res.json(cached);
      }

      // Run count + page query in parallel
      const [total, churches] = await Promise.all([
        Church.countDocuments(filter),
        Church.find(filter)
          .populate('conferenceId', 'name code')
          .select('name code location contact isActive conferenceId metadata leadership primaryImage')
          .sort({ name: 1 })
          .skip(skip)
          .limit(limit)
          .lean(),
      ]);

      const totalPages = Math.max(1, Math.ceil(total / limit));

      const payload = {
        success: true,
        message: 'Churches retrieved successfully',
        data: churches.map(formatChurchListItem),
        pagination: { page, limit, total, totalPages },
      };

      setChurchCache(cacheKey, payload);
      res.set('Cache-Control', 'private, max-age=60');
      res.json(payload);
    } catch (error) {
      res.status(500).json({
        success: false,
        message: 'Failed to fetch churches',
        error:
          process.env.NODE_ENV === 'development'
            ? error.message
            : 'Internal server error',
      });
    }
  }
);

// GET /api/churches/search - Search churches by location
router.get(
  '/search',
  authorizeHierarchical('read', 'church'),
  [
    query('lat').optional().isFloat().withMessage('Latitude must be a number'),
    query('lng').optional().isFloat().withMessage('Longitude must be a number'),
    query('radius')
      .optional()
      .isInt({ min: 1 })
      .withMessage('Radius must be a positive integer'),
    query('city').optional().isString().withMessage('City must be a string'),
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

      const { lat, lng, radius = 50, city } = req.query;
      let churches = [];

      if (lat && lng) {
        // Geographic search
        churches = await Church.findNearLocation(
          parseFloat(lat),
          parseFloat(lng),
          parseInt(radius)
        );
      } else if (city) {
        // City search
        churches = await Church.findByLocation(city);
      } else {
        return res.status(400).json({
          success: false,
          message: 'Either coordinates (lat, lng) or city must be provided',
        });
      }

      // Only the user's own branch. `userLevel > 1` left conference and union
      // admins, and users with no role, unfiltered.
      const teamChurchIds = await hierarchicalAuthService.getActiveTeamChurchIds(req.user);
      const visible = await Promise.all(
        churches.map(
          async (church) =>
            teamChurchIds.includes(String(church._id)) ||
            (await hierarchicalAuthService.isInUserBranch(req.user, church.hierarchyPath))
        )
      );
      churches = churches.filter((church, i) => visible[i]);

      res.json({
        success: true,
        message: 'Church search completed successfully',
        data: churches,
        count: churches.length,
      });
    } catch (error) {
      res.status(500).json({
        success: false,
        message: 'Failed to search churches',
        error:
          process.env.NODE_ENV === 'development'
            ? error.message
            : 'Internal server error',
      });
    }
  }
);

// GET /api/churches/:id - Get specific church
router.get(
  '/:id',
  validateObjectId,
  authorizeHierarchical('read', 'church'),
  async (req, res) => {
    try {
      const { id } = req.params;

      const church = await Church.findById(id)
        .populate('conferenceId', 'name code unionId')
        .lean();

      if (!church) {
        return res.status(404).json({
          success: false,
          message: 'Church not found',
        });
      }

      res.json({
        success: true,
        message: 'Church retrieved successfully',
        data: formatChurchResponse(church),
      });
    } catch (error) {
      res.status(500).json({
        success: false,
        message: 'Failed to fetch church',
        error:
          process.env.NODE_ENV === 'development'
            ? error.message
            : 'Internal server error',
      });
    }
  }
);

// POST /api/churches - Create new church
router.post(
  '/',
  authorizeHierarchical('create', 'church'),
  auditLog('church.create'),
  [
    body('name')
      .trim()
      .isLength({ min: 2 })
      .withMessage('Church name must be at least 2 characters'),
    body('conferenceId')
      .isMongoId()
      .withMessage('Valid conference ID required'),
    body('code')
      .optional()
      .trim()
      .isLength({ min: 2, max: 20 })
      .withMessage('Church code must be 2-20 characters')
      .matches(/^[A-Z0-9]+$/)
      .withMessage('Church code must be uppercase letters/numbers only'),
    body('contact.email')
      .optional()
      .isEmail()
      .withMessage('Valid email required'),
    body('location.address.city')
      .optional()
      .isString()
      .withMessage('City must be a string'),
    body('location.coordinates.latitude')
      .optional()
      .isFloat({ min: -90, max: 90 })
      .withMessage('Latitude must be between -90 and 90'),
    body('location.coordinates.longitude')
      .optional()
      .isFloat({ min: -180, max: 180 })
      .withMessage('Longitude must be between -180 and 180'),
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

      // Verify conference exists
      const conference = await Conference.findById(req.body.conferenceId);
      if (!conference || !conference.isActive) {
        return res.status(404).json({
          success: false,
          message: 'Conference not found or inactive',
        });
      }

      // Auto-generate church code if not provided
      let churchCode = req.body.code;
      let isAutoGenerated = false;

      if (!churchCode) {
        // Generate code based on conference code + sequential number
        const conferenceCode = conference.code || 'CONF';
        const existingChurches = await Church.find({
          conferenceId: req.body.conferenceId,
        }).countDocuments();

        let codeNumber = existingChurches + 1;
        let attempts = 0;
        const maxAttempts = 100;

        // Try to find a unique code
        while (attempts < maxAttempts) {
          churchCode = `${conferenceCode}CH${codeNumber.toString().padStart(3, '0')}`;

          const existingChurch = await Church.findOne({
            conferenceId: req.body.conferenceId,
            code: churchCode,
          });

          if (!existingChurch) {
            isAutoGenerated = true;
            break;
          }

          codeNumber++;
          attempts++;
        }

        if (attempts >= maxAttempts) {
          return res.status(500).json({
            success: false,
            message:
              'Unable to generate unique church code. Please provide a custom code.',
          });
        }
      } else {
        // Check if provided code already exists within the conference
        const existingChurch = await Church.findOne({
          conferenceId: req.body.conferenceId,
          code: churchCode.toUpperCase(),
        });
        if (existingChurch) {
          return res.status(409).json({
            success: false,
            message: 'Church code already exists in this conference',
          });
        }
        churchCode = churchCode.toUpperCase();
      }

      // Generate temporary hierarchyPath for creation
      const tempHierarchyPath = `${conference.hierarchyPath}/temp-${Date.now()}`;

      const churchData = {
        ...normalizeChurchInput(req.body),
        code: churchCode,
        hierarchyPath: tempHierarchyPath,
        hierarchyLevel: 2,
        createdBy: req.user.id,
      };
      // The banner routes set the image; a storage key from the body could name
      // another branch's file.
      delete churchData.primaryImage;

      const church = await Church.create(churchData);

      // Update with proper hierarchyPath using the actual church _id
      church.hierarchyPath = `${conference.hierarchyPath}/${church._id}`;
      await church.save();
      await church.populate('conferenceId', 'name code');
      invalidateChurchCache();

      res.status(201).json({
        success: true,
        message: isAutoGenerated
          ? `Church created successfully with auto-generated code: ${churchCode}`
          : 'Church created successfully',
        data: church,
        codeAutoGenerated: isAutoGenerated,
        generatedCode: isAutoGenerated ? churchCode : undefined,
      });
    } catch (error) {
      handleChurchError(error, res);
    }
  }
);

// PUT /api/churches/:id - Update church
router.put(
  '/:id',
  validateObjectId,
  authorizeHierarchical('update', 'church'),
  auditLog('church.update'),
  [
    body('name')
      .optional()
      .trim()
      .isLength({ min: 2 })
      .withMessage('Church name must be at least 2 characters'),
    body('code')
      .optional()
      .trim()
      .isLength({ min: 2, max: 20 })
      .withMessage('Church code must be 2-20 characters')
      .matches(/^[A-Z0-9]+$/)
      .withMessage('Church code must be uppercase letters/numbers only'),
    body('contact.email')
      .optional()
      .isEmail()
      .withMessage('Valid email required'),
    body('location.coordinates.latitude')
      .optional()
      .isFloat({ min: -90, max: 90 })
      .withMessage('Latitude must be between -90 and 90'),
    body('location.coordinates.longitude')
      .optional()
      .isFloat({ min: -180, max: 180 })
      .withMessage('Longitude must be between -180 and 180'),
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

      const { id } = req.params;

      // Get current church for validation
      const currentChurch = await Church.findById(id);
      if (!currentChurch) {
        return res.status(404).json({
          success: false,
          message: 'Church not found',
        });
      }

      // Verify user has access to update this church. Pass the hierarchy path,
      // not the id: canUserManageEntity compares paths, so an id parses as level
      // 0 and fails the subtree test for everyone but a super admin.
      const hasAccess = await hierarchicalAuthService.canUserManageEntity(
        req.user,
        currentChurch.hierarchyPath,
        'update'
      );

      if (!hasAccess) {
        return res.status(403).json({
          success: false,
          message: 'You do not have permission to update this church',
        });
      }

      // Check if code already exists in conference (if being updated)
      if (req.body.code) {
        const existingChurch = await Church.findOne({
          conferenceId: currentChurch.conferenceId,
          code: req.body.code.toUpperCase(),
          _id: { $ne: id },
        });
        if (existingChurch) {
          return res.status(409).json({
            success: false,
            message: 'Church code already exists in this conference',
          });
        }
        req.body.code = req.body.code.toUpperCase();
      }

      // Build safe update payload: whitelist → normalise → dot-notation
      const safeFields = pickAllowedFields(req.body);
      const normalised = normalizeChurchInput(safeFields);
      const normalisedDot = toDotNotation(normalised);
      normalisedDot['metadata.lastUpdated'] = new Date();

      const church = await Church.findByIdAndUpdate(
        id,
        { $set: normalisedDot },
        { new: true, runValidators: true }
      )
        .populate('conferenceId', 'name code')
        .lean();

      invalidateChurchCache();
      res.json({
        success: true,
        message: 'Church updated successfully',
        data: formatChurchResponse(church),
      });
    } catch (error) {
      handleChurchError(error, res);
    }
  }
);

// DELETE /api/churches/:id - Soft delete church
router.delete(
  '/:id',
  validateObjectId,
  authorizeHierarchical('delete', 'church'),
  auditLog('church.delete'),
  async (req, res) => {
    try {
      const { id } = req.params;

      const church = await Church.findById(id);
      if (!church || !church.isActive) {
        return res.status(404).json({
          success: false,
          message: 'Church not found',
        });
      }

      // Verify user has access to delete this church. Path, not id — see the
      // note on the update route above.
      const hasAccess = await hierarchicalAuthService.canUserManageEntity(
        req.user,
        church.hierarchyPath,
        'delete'
      );

      if (!hasAccess) {
        return res.status(403).json({
          success: false,
          message: 'You do not have permission to delete this church',
        });
      }

      // Check if church has teams
      const Team = require('../models/Team');
      const teamCount = await Team.countDocuments({
        churchId: id,
        isActive: true,
      });

      if (teamCount > 0) {
        return res.status(409).json({
          success: false,
          message: `Cannot delete church: ${teamCount} active teams still exist`,
        });
      }

      // Soft delete
      church.isActive = false;
      church.metadata.lastUpdated = new Date();
      await church.save();

      invalidateChurchCache();
      res.json({
        success: true,
        message: 'Church deactivated successfully',
        data: church,
      });
    } catch (error) {
      res.status(500).json({
        success: false,
        message: 'Failed to delete church',
        error:
          process.env.NODE_ENV === 'development'
            ? error.message
            : 'Internal server error',
      });
    }
  }
);

// GET /api/churches/:id/statistics - Get church statistics
router.get(
  '/:id/statistics',
  validateObjectId,
  authorizeHierarchical('read', 'church'),
  async (req, res) => {
    try {
      const { id } = req.params;

      const church = await Church.findById(id).populate(
        'conferenceId',
        'name code'
      );
      if (!church) {
        return res.status(404).json({
          success: false,
          message: 'Church not found',
        });
      }

      const statistics = await church.getStatistics();

      res.json({
        success: true,
        message: 'Church statistics retrieved successfully',
        data: {
          church: {
            id: church._id,
            name: church.name,
            code: church.code,
            conference: church.conferenceId,
          },
          statistics,
        },
      });
    } catch (error) {
      res.status(500).json({
        success: false,
        message: 'Failed to get church statistics',
        error:
          process.env.NODE_ENV === 'development'
            ? error.message
            : 'Internal server error',
      });
    }
  }
);

// GET /api/churches/:id/hierarchy - Get church hierarchy
router.get(
  '/:id/hierarchy',
  validateObjectId,
  authorizeHierarchical('read', 'church'),
  async (req, res) => {
    try {
      const { id } = req.params;

      const church = await Church.findById(id);
      if (!church) {
        return res.status(404).json({
          success: false,
          message: 'Church not found',
        });
      }

      const hierarchy = await church.getFullHierarchy();

      res.json({
        success: true,
        message: 'Church hierarchy retrieved successfully',
        data: hierarchy,
      });
    } catch (error) {
      res.status(500).json({
        success: false,
        message: 'Failed to get church hierarchy',
        error:
          process.env.NODE_ENV === 'development'
            ? error.message
            : 'Internal server error',
      });
    }
  }
);

// PUT /api/churches/:id/banner - Upload/update church banner image
router.put(
  '/:id/banner',
  validateObjectId,
  authorizeHierarchical('update', 'church'),
  auditLog('church.banner.update'),
  upload.banner,
  requireFile('banner'),
  validateImageDimensions({ minWidth: 800, minHeight: 200 }),
  async (req, res) => {
    try {
      const { id } = req.params;

      // Verify user has access to update this church. No church document is in
      // scope here, so resolve by id rather than passing the id as a path.
      const hasAccess = await hierarchicalAuthService.canUserManageEntityById(
        req.user,
        'church',
        id,
        'update'
      );

      if (!hasAccess) {
        return res.status(403).json({
          success: false,
          message: 'You do not have permission to update this church banner',
        });
      }

      const church = await Church.findById(id);
      if (!church) {
        return res.status(404).json({
          success: false,
          message: 'Church not found',
        });
      }

      // Delete old banner if exists
      if (church.primaryImage?.key) {
        await storageService.releaseImage(church.primaryImage.key, church._id);
      }

      // Upload new banner with tracking
      const uploadResult = await storageService.uploadImageWithTracking(
        req.file.buffer,
        {
          originalName: req.file.originalname,
          type: 'banner',
          entityId: church._id,
          entityType: 'church',
          uploadedBy: req.user.id,
          alt: req.body.alt || '',
          mimeType: req.file.mimetype,
          dimensions: await storageService.getImageDimensions(req.file.buffer),
          userAgent: req.get('User-Agent'),
          uploadedFrom: req.ip,
        }
      );

      // Update church
      church.primaryImage = {
        url: uploadResult.url,
        key: uploadResult.key,
        alt: req.body.alt || '',
      };
      church.metadata.lastUpdated = new Date();
      await church.save();

      res.json({
        success: true,
        message: 'Church banner uploaded successfully',
        data: {
          image: church.primaryImage,
        },
      });
    } catch (error) {
      res.status(500).json({
        success: false,
        message: 'Failed to upload banner image',
        error:
          process.env.NODE_ENV === 'development'
            ? error.message
            : 'Internal server error',
      });
    }
  }
);

/**
 * PUT /api/churches/:id/banner/media
 * Set church banner from existing media file in the media library
 *
 * @route PUT /api/churches/:id/banner/media
 * @param {string} id - Church ID
 * @body {string} mediaFileId - ID of the media file to use as banner
 * @body {string} [alt] - Optional alt text for the image
 * @access Church Update Permission Required
 * @returns {Object} Success response with updated banner information
 */
router.put(
  '/:id/banner/media',
  validateObjectId,
  authorizeHierarchical('update', 'church'),
  auditLog('church.banner.update_from_media'),
  [
    body('mediaFileId')
      .isMongoId()
      .withMessage('Valid media file ID is required'),
    body('alt')
      .optional()
      .isString()
      .trim()
      .isLength({ max: 255 })
      .withMessage('Alt text must be a string with max 255 characters'),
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

      const { id } = req.params;
      const { mediaFileId, alt } = req.body;

      // Verify user has access to update this church. Resolve by id — no church
      // document is in scope here.
      const hasAccess = await hierarchicalAuthService.canUserManageEntityById(
        req.user,
        'church',
        id,
        'update'
      );

      if (!hasAccess) {
        return res.status(403).json({
          success: false,
          message: 'You do not have permission to update this church banner',
        });
      }

      const church = await Church.findById(id);
      if (!church) {
        return res.status(404).json({
          success: false,
          message: 'Church not found',
        });
      }

      // Verify media file exists and is accessible
      const mediaFile = await MediaFile.findById(mediaFileId);
      if (!mediaFile || !mediaFile.isActive) {
        return res.status(404).json({
          success: false,
          message: 'Media file not found or inactive',
        });
      }

      // Verify media file is an image
      if (!mediaFile.mimeType?.startsWith('image/')) {
        return res.status(400).json({
          success: false,
          message: 'Media file must be an image',
        });
      }

      // Update church with media file information
      church.primaryImage = {
        url: mediaFile.url,
        key: mediaFile.key,
        alt: alt || mediaFile.alt || '',
        mediaFileId: mediaFileId,
      };
      church.metadata.lastUpdated = new Date();
      await church.save();

      // Update media file usage tracking
      if (!mediaFile.usage) {
        mediaFile.usage = [];
      }

      // Remove any existing usage for this entity to avoid duplicates
      mediaFile.usage = mediaFile.usage.filter(
        (usage) =>
          !(usage.entityId?.toString() === id && usage.entityType === 'church')
      );

      // Add new usage record
      mediaFile.usage.push({
        entityType: 'church',
        entityId: church._id,
        usageType: 'banner',
        createdAt: new Date(),
        createdBy: req.user.id,
      });

      await mediaFile.save();

      res.json({
        success: true,
        message: 'Church banner updated successfully',
        data: {
          image: church.primaryImage,
        },
      });
    } catch (error) {
      res.status(500).json({
        success: false,
        message: 'Failed to set banner image from media',
        error:
          process.env.NODE_ENV === 'development'
            ? error.message
            : 'Internal server error',
      });
    }
  }
);

module.exports = router;
