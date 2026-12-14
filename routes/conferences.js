const express = require('express');
const { isObjectIdHex } = require('../utils/objectId');
const { body, validationResult, query } = require('express-validator');
const Conference = require('../models/Conference');
const Union = require('../models/Union');
const {
  authenticateToken,
  requireSuperAdmin,
} = require('../middleware/auth');
const { authorizeHierarchical } = require('../middleware/hierarchicalAuth');
const { auditLogMiddleware: auditLog } = require('../middleware/auditLog');
const hierarchicalAuthService = require('../services/hierarchicalAuthService');
const { findUsableMedia } = require('../services/mediaAccess');

const router = express.Router();

// ─── Helper: Validate ObjectId param ──────────────────────────────
function validateObjectId(req, res, next) {
  if (!isObjectIdHex(req.params.id)) {
    return res.status(400).json({
      success: false,
      message: 'Invalid conference ID format',
    });
  }
  next();
}

// ─── Helper: Convert nested object to dot-notation for safe $set ──
function toDotNotation(obj, prefix = '') {
  const result = {};
  for (const [key, value] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (
      value &&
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

// ─── Helper: Whitelist allowed fields ─────────────────────────────
const ALLOWED_FIELDS = [
  'name',
  'territory',
  'headquarters',
  'contact',
  'programs',
  'budget',
  'settings',
];

function pickAllowedFields(body) {
  const cleaned = {};
  for (const key of ALLOWED_FIELDS) {
    if (body[key] !== undefined) cleaned[key] = body[key];
  }
  return cleaned;
}

// ─── Helper: Build safe update payload with dot-notation ──────────
function buildUpdatePayload(body) {
  const allowed = pickAllowedFields(body);
  return toDotNotation(allowed);
}

// ─── Helper: Centralised error handler ────────────────────────────
function handleConferenceError(res, error) {
  // Duplicate key (name + unionId compound unique)
  if (error.code === 11000) {
    return res.status(409).json({
      success: false,
      message:
        'A conference with this name already exists in the selected union',
    });
  }
  // Mongoose validation
  if (error.name === 'ValidationError') {
    const errors = Object.entries(error.errors).map(([field, err]) => ({
      field,
      message: err.message,
    }));
    return res.status(400).json({
      success: false,
      message: 'Validation failed',
      errors,
    });
  }
  // Generic
  return res.status(500).json({
    success: false,
    message: 'An unexpected error occurred',
  });
}

// Apply authentication to all routes
router.use(authenticateToken);

// GET /api/conferences - Get all conferences
router.get(
  '/',
  authorizeHierarchical('read', 'conference'),
  [
    query('unionId')
      .optional()
      .isMongoId()
      .withMessage('Valid union ID required'),
    query('includeInactive')
      .optional()
      .isBoolean()
      .withMessage('includeInactive must be a boolean'),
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

      const { unionId, includeInactive } = req.query;

      // Only the user's own branch. A user with no hierarchy path skipped the
      // filter and got every conference, inactive ones included.
      const scope = await hierarchicalAuthService.subtreeFilter(req.user);
      if (!scope) {
        return res.json({
          success: true,
          message: 'Conferences retrieved successfully',
          data: [],
          count: 0,
        });
      }

      const query = { ...scope };
      if (unionId) query.unionId = unionId;
      if (!includeInactive || includeInactive !== 'true') {
        query.isActive = true;
      }

      const conferences = await Conference.find(query)
        .populate('unionId', 'name')
        .select(
          'name territory headquarters contact isActive unionId primaryImage'
        )
        .sort('name');

      res.json({
        success: true,
        message: 'Conferences retrieved successfully',
        data: conferences,
        count: conferences.length,
      });
    } catch (error) {
      res.status(500).json({
        success: false,
        message: 'Failed to fetch conferences',
        error:
          process.env.NODE_ENV === 'development'
            ? error.message
            : 'Internal server error',
      });
    }
  }
);

// GET /api/conferences/:id - Get specific conference
router.get(
  '/:id',
  validateObjectId,
  authorizeHierarchical('read', 'conference'),
  async (req, res) => {
    try {
      const { id } = req.params;

      // Verify user has access to this conference. Pass a hierarchy path, not an
      // id: canUserManageEntity compares paths, so an id parses as level 0 and
      // fails the subtree test for everyone but a super admin.
      const hasAccess = await hierarchicalAuthService.canUserManageEntityById(
        req.user,
        'conference',
        id,
        'read'
      );

      if (!hasAccess) {
        return res.status(403).json({
          success: false,
          message: 'You do not have access to this conference',
        });
      }

      const conference = await Conference.findById(id)
        .populate('unionId', 'name')
        .populate('churches');

      if (!conference) {
        return res.status(404).json({
          success: false,
          message: 'Conference not found',
        });
      }

      res.json({
        success: true,
        message: 'Conference retrieved successfully',
        data: conference,
      });
    } catch (error) {
      handleConferenceError(res, error);
    }
  }
);

// POST /api/conferences - Create new conference
router.post(
  '/',
  authorizeHierarchical('create', 'conference'),
  auditLog('conference.create'),
  [
    body('name')
      .trim()
      .isLength({ min: 2 })
      .withMessage('Conference name must be at least 2 characters'),
    body('unionId').isMongoId().withMessage('Valid union ID required'),
    body('contact.email')
      .optional({ nullable: true, checkFalsy: true })
      .isEmail()
      .withMessage('Valid email required'),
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

      // Verify union exists
      const union = await Union.findById(req.body.unionId);
      if (!union || !union.isActive) {
        return res.status(404).json({
          success: false,
          message: 'Union not found or inactive',
        });
      }

      const conferenceData = {
        ...pickAllowedFields(req.body),
        unionId: req.body.unionId,
        createdBy: req.user.id,
      };

      const conference = await Conference.create(conferenceData);
      await conference.populate('unionId', 'name');

      res.status(201).json({
        success: true,
        message: 'Conference created successfully',
        data: conference,
      });
    } catch (error) {
      handleConferenceError(res, error);
    }
  }
);

// PUT /api/conferences/:id - Update conference
router.put(
  '/:id',
  validateObjectId,
  authorizeHierarchical('update', 'conference'),
  auditLog('conference.update'),
  [
    body('name')
      .optional()
      .trim()
      .isLength({ min: 2 })
      .withMessage('Conference name must be at least 2 characters'),
    body('contact.email')
      .optional({ nullable: true, checkFalsy: true })
      .isEmail()
      .withMessage('Valid email required'),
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

      // Get current conference for validation
      const currentConference = await Conference.findById(id);
      if (!currentConference) {
        return res.status(404).json({
          success: false,
          message: 'Conference not found',
        });
      }

      // Verify user has access to update this conference. Path, not id — see the
      // note on the read route above.
      const hasAccess = await hierarchicalAuthService.canUserManageEntity(
        req.user,
        currentConference.hierarchyPath,
        'update'
      );

      if (!hasAccess) {
        return res.status(403).json({
          success: false,
          message: 'You do not have permission to update this conference',
        });
      }

      const updatePayload = buildUpdatePayload(req.body);
      updatePayload['metadata.lastUpdated'] = new Date();

      const conference = await Conference.findByIdAndUpdate(
        id,
        { $set: updatePayload },
        { new: true, runValidators: true }
      ).populate('unionId', 'name');

      res.json({
        success: true,
        message: 'Conference updated successfully',
        data: conference,
      });
    } catch (error) {
      handleConferenceError(res, error);
    }
  }
);

// DELETE /api/conferences/:id - Soft delete conference
router.delete(
  '/:id',
  validateObjectId,
  authorizeHierarchical('delete', 'conference'),
  auditLog('conference.delete'),
  async (req, res) => {
    try {
      const { id } = req.params;

      const conference = await Conference.findById(id);
      if (!conference || !conference.isActive) {
        return res.status(404).json({
          success: false,
          message: 'Conference not found',
        });
      }

      // Verify user has access to delete this conference. Path, not id.
      const hasAccess = await hierarchicalAuthService.canUserManageEntity(
        req.user,
        conference.hierarchyPath,
        'delete'
      );

      if (!hasAccess) {
        return res.status(403).json({
          success: false,
          message: 'You do not have permission to delete this conference',
        });
      }

      // Check if conference has churches
      const Church = require('../models/Church');
      const churchCount = await Church.countDocuments({
        conferenceId: id,
        isActive: true,
      });

      if (churchCount > 0) {
        return res.status(409).json({
          success: false,
          message: `Cannot delete conference: ${churchCount} active churches still exist`,
        });
      }

      // Soft delete
      conference.isActive = false;
      conference.metadata.lastUpdated = new Date();
      await conference.save();

      res.json({
        success: true,
        message: `Conference "${conference.name}" has been successfully deleted.`,
        data: { conference },
      });
    } catch (error) {
      handleConferenceError(res, error);
    }
  }
);

// GET /api/conferences/:id/statistics - Get conference statistics
router.get(
  '/:id/statistics',
  validateObjectId,
  authorizeHierarchical('read', 'conference'),
  async (req, res) => {
    try {
      const { id } = req.params;

      const conference = await Conference.findById(id).populate(
        'unionId',
        'name'
      );
      if (!conference) {
        return res.status(404).json({
          success: false,
          message: 'Conference not found',
        });
      }

      const statistics = await conference.getStatistics();

      res.json({
        success: true,
        message: 'Conference statistics retrieved successfully',
        data: {
          conference: {
            id: conference._id,
            name: conference.name,
            union: conference.unionId,
          },
          statistics,
        },
      });
    } catch (error) {
      handleConferenceError(res, error);
    }
  }
);

// GET /api/conferences/:id/hierarchy - Get conference hierarchy
router.get(
  '/:id/hierarchy',
  validateObjectId,
  authorizeHierarchical('read', 'conference'),
  async (req, res) => {
    try {
      const { id } = req.params;

      const conference = await Conference.findById(id);
      if (!conference) {
        return res.status(404).json({
          success: false,
          message: 'Conference not found',
        });
      }

      const hierarchy = await conference.getFullHierarchy();

      res.json({
        success: true,
        message: 'Conference hierarchy retrieved successfully',
        data: hierarchy,
      });
    } catch (error) {
      handleConferenceError(res, error);
    }
  }
);

// PUT /api/conferences/:id/banner - Upload/update conference banner image
router.put(
  '/:id/banner',
  validateObjectId,
  authorizeHierarchical('update', 'conference'),
  auditLog('conference.banner.update'),
  async (req, res) => {
    try {
      const { id } = req.params;

      // Verify user has access to update this conference. No conference document
      // is in scope here, so resolve by id rather than passing the id as a path.
      const hasAccess = await hierarchicalAuthService.canUserManageEntityById(
        req.user,
        'conference',
        id,
        'update'
      );

      if (!hasAccess) {
        return res.status(403).json({
          success: false,
          message:
            'You do not have permission to update this conference banner',
        });
      }

      const conference = await Conference.findById(id);
      if (!conference) {
        return res.status(404).json({
          success: false,
          message: 'Conference not found',
        });
      }

      // Implementation would be similar to union banner upload
      // For now, return a placeholder response
      res.json({
        success: true,
        message: 'Banner upload endpoint ready for implementation',
        data: {
          image: {
            url: 'placeholder-url',
            key: 'placeholder-key',
            alt: req.body.alt || '',
          },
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

// PUT /api/conferences/:id/banner/media - Set conference banner from existing media file
router.put(
  '/:id/banner/media',
  validateObjectId,
  authorizeHierarchical('update', 'conference'),
  auditLog('conference.banner.update_from_media'),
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

      // Verify user has access to update this conference. Resolve by id — no
      // conference document is in scope here.
      const hasAccess = await hierarchicalAuthService.canUserManageEntityById(
        req.user,
        'conference',
        id,
        'update'
      );

      if (!hasAccess) {
        return res.status(403).json({
          success: false,
          message:
            'You do not have permission to update this conference banner',
        });
      }

      const conference = await Conference.findById(id);
      if (!conference) {
        return res.status(404).json({
          success: false,
          message: 'Conference not found',
        });
      }

      const MediaFile = require('../models/MediaFile');
      const { mediaFile, status, message } = await findUsableMedia(
        req.user,
        mediaFileId
      );
      if (!mediaFile) {
        return res.status(status).json({ success: false, message });
      }

      // Update conference banner
      conference.primaryImage = {
        url: mediaFile.url,
        key: mediaFile.key,
        alt: alt || mediaFile.alt || '',
        mediaFileId: mediaFile._id,
      };
      conference.metadata.lastUpdated = new Date();
      await conference.save();

      // Increment usage count for the media file
      await MediaFile.findByIdAndUpdate(
        mediaFileId,
        {
          $inc: { 'usage.total': 1 },
          $set: { 'usage.lastUsed': new Date() },
        },
        { runValidators: true }
      );

      res.json({
        success: true,
        message: 'Conference banner updated successfully',
        data: {
          image: conference.primaryImage,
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

// DELETE /api/conferences/:id/permanent - Hard delete conference (cascade)
router.delete(
  '/:id/permanent',
  validateObjectId,
  requireSuperAdmin,
  auditLog('conference.hard_delete'),
  async (req, res) => {
    try {
      const { id } = req.params;
      const conference = await Conference.findById(id);

      if (!conference) {
        return res.status(404).json({ success: false, message: 'Conference not found' });
      }

      const Church = require('../models/Church');
      const Team = require('../models/Team');
      const Service = require('../models/Service');
      const storageService = require('../services/storageService');

      const hierarchyRegex = { $regex: `^${conference.hierarchyPath}/` };

      const deleted = {
        churches: await Church.countDocuments({ hierarchyPath: hierarchyRegex }),
        teams: await Team.countDocuments({ hierarchyPath: hierarchyRegex }),
        services: await Service.countDocuments({ hierarchyPath: hierarchyRegex }),
      };

      await Service.deleteMany({ hierarchyPath: hierarchyRegex });
      await Team.deleteMany({ hierarchyPath: hierarchyRegex });
      await Church.deleteMany({ hierarchyPath: hierarchyRegex });

      if (conference.primaryImage?.key) {
        try { await storageService.releaseImage(conference.primaryImage.key, conference._id); }
        catch (err) { console.error(`Failed to delete banner for conference ${id}:`, err); }
      }

      const conferenceName = conference.name;
      await Conference.findByIdAndDelete(id);

      const parts = [];
      if (deleted.churches) parts.push(`${deleted.churches} church(es)`);
      if (deleted.teams) parts.push(`${deleted.teams} team(s)`);
      if (deleted.services) parts.push(`${deleted.services} service(s)`);
      const cascade = parts.length ? ` Also removed ${parts.join(', ')}.` : '';

      res.json({
        success: true,
        message: `Conference "${conferenceName}" has been permanently deleted.${cascade}`,
        data: { deleted },
      });
    } catch (error) {
      console.error('Error permanently deleting conference:', error);
      res.status(500).json({ success: false, message: 'Failed to permanently delete conference' });
    }
  }
);

module.exports = router;
