const express = require('express');
const router = express.Router();
const { isObjectIdHex } = require('../utils/objectId');
const { body, validationResult } = require('express-validator');
const VolunteerRole = require('../models/VolunteerRole');
const Service = require('../models/Service');
const { authenticateToken, authorize } = require('../middleware/auth');
const asyncHandler = require('../utils/asyncHandler');
// An opportunity belongs to a service, so whoever may edit the service may
// manage its opportunities. This used to compare user.organizations with
// opportunity.organization; neither field exists, so everyone but a super admin
// was refused.
const {
  canManageServiceItems,
  getServiceScopeQuery,
} = require('../middleware/serviceAuth');

/** Middleware: reject invalid ObjectId params early with a clean 400 */
function validateObjectId(paramName) {
  return (req, res, next) => {
    const value = req.params[paramName];
    if (value && !isObjectIdHex(value)) {
      return res.status(400).json({
        success: false,
        message: `Invalid ${paramName} format`,
      });
    }
    next();
  };
}

// Validation middleware
const validateOpportunity = [
  body('title')
    .trim()
    .notEmpty()
    .withMessage('Title is required')
    .isLength({ max: 200 }),
  body('description')
    .trim()
    .notEmpty()
    .withMessage('Description is required')
    .isLength({ max: 2000 }),
  body('serviceId').isMongoId().withMessage('Valid service ID is required'),
  body('category').optional().isString().trim().isLength({ max: 100 }),
  body('numberOfPositions')
    .optional()
    .isInt({ min: 1 })
    .withMessage('Number of positions must be at least 1'),
  body('requirements.minimumAge')
    .optional()
    .isInt({ min: 0, max: 100 })
    .withMessage('Minimum age must be between 0 and 100'),
  body('timeCommitment.type')
    .optional()
    .isIn(['one_time', 'occasional', 'regular', 'flexible']),
  body('location.type').optional().isIn(['on_site', 'remote', 'hybrid']),
  body('status')
    .optional()
    .isIn(['draft', 'open', 'closed', 'filled', 'paused']),
  body('visibility').optional().isIn(['public', 'members_only', 'private']),
];

const handleValidationErrors = (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({
      error: 'Validation failed',
      details: errors.array(),
    });
  }
  next();
};

// GET /api/admin/volunteer-opportunities - List all volunteer opportunities with filtering
router.get(
  '/',
  authenticateToken,
  authorize('services.manage'),
  asyncHandler(async (req, res) => {
    const { search, serviceId, status, category } = req.query;

    // Build query
    const query = {};

    // Only the opportunities of services the user may manage (all of them for a
    // super admin), optionally narrowed to one service.
    const serviceFilters = [];
    const scope = await getServiceScopeQuery(req.user);
    if (Object.keys(scope).length > 0) {
      const serviceIds = await Service.find(scope).distinct('_id');
      serviceFilters.push({ service: { $in: serviceIds } });
    }
    if (serviceId) {
      serviceFilters.push({ service: serviceId });
    }
    if (serviceFilters.length > 0) {
      query.$and = serviceFilters;
    }

    // Status filtering
    if (status) {
      query.status = status;
    }

    // Category filtering
    if (category) {
      query.category = category;
    }

    // Search filtering
    if (search) {
      query.$or = [
        { title: { $regex: search, $options: 'i' } },
        { description: { $regex: search, $options: 'i' } },
        { 'requirements.skills': { $regex: search, $options: 'i' } },
      ];
    }

    const opportunities = await VolunteerRole.find(query)
      .populate('service', 'name type churchId')
      .populate('createdBy', 'name email')
      .sort({ createdAt: -1 }) // Sort by newest first
      .limit(1000); // Reasonable limit

    res.json(opportunities);
  })
);

// GET /api/admin/volunteer-opportunities/services - Get services for dropdown
router.get(
  '/services',
  authenticateToken,
  authorize('services.manage'),
  asyncHandler(async (req, res) => {
    const scope = await getServiceScopeQuery(req.user);

    const services = await Service.find({ ...scope, status: 'active' })
      .select('name type churchId')
      .populate('churchId', 'name')
      .sort({ name: 1 });

    res.json(services);
  })
);

// GET /api/admin/volunteer-opportunities/:id - Get single volunteer opportunity
router.get(
  '/:id',
  validateObjectId('id'),
  authenticateToken,
  authorize('services.manage'),
  asyncHandler(async (req, res) => {
    const opportunity = await VolunteerRole.findById(req.params.id)
      .populate('service', 'name type churchId teamId')
      .populate('createdBy', 'name email')
      .populate('updatedBy', 'name email');

    if (!opportunity) {
      return res.status(404).json({ error: 'Volunteer opportunity not found' });
    }

    // The list and every write already asked this; reading one by id did not,
    // so any admin opened another union's private drafts.
    if (!(await canManageServiceItems(req.user, opportunity.service))) {
      return res
        .status(403)
        .json({ error: 'Insufficient permissions for this opportunity' });
    }

    res.json(opportunity);
  })
);

// POST /api/admin/volunteer-opportunities - Create new volunteer opportunity
router.post(
  '/',
  authenticateToken,
  authorize('services.manage'),
  validateOpportunity,
  handleValidationErrors,
  asyncHandler(async (req, res) => {
    const opportunityData = req.body;
    const { serviceId } = req.body;

    // Verify service exists and user has access
    const service = await Service.findById(serviceId);
    if (!service) {
      return res.status(404).json({ error: 'Service not found' });
    }

    // Check if user has permission to manage this service
    const user = req.user;
    if (!(await canManageServiceItems(user, service))) {
      return res
        .status(403)
        .json({ error: 'Insufficient permissions for this service' });
    }

    // Create volunteer opportunity — pick allowed fields (no mass assignment)
    const opportunity = new VolunteerRole({
      title: opportunityData.title,
      description: opportunityData.description,
      category: opportunityData.category,
      requirements: opportunityData.requirements,
      training: opportunityData.training,
      timeCommitment: opportunityData.timeCommitment,
      location: opportunityData.location,
      benefits: opportunityData.benefits,
      numberOfPositions: opportunityData.numberOfPositions,
      status: opportunityData.status,
      visibility: opportunityData.visibility,
      applicationProcess: opportunityData.applicationProcess,
      startDate: opportunityData.startDate,
      endDate: opportunityData.endDate,
      tags: opportunityData.tags,
      service: service._id,
      createdBy: user._id,
      updatedBy: user._id,
    });

    await opportunity.save();

    // Populate the created opportunity for response
    await opportunity.populate('service', 'name type churchId');
    await opportunity.populate('createdBy', 'name email');

    res.status(201).json(opportunity);
  })
);

// PUT /api/admin/volunteer-opportunities/:id - Update volunteer opportunity
router.put(
  '/:id',
  validateObjectId('id'),
  authenticateToken,
  authorize('services.manage'),
  validateOpportunity,
  handleValidationErrors,
  asyncHandler(async (req, res) => {
    const opportunityData = req.body;

    // Find existing opportunity
    const opportunity = await VolunteerRole.findById(req.params.id).populate(
      'service',
      'name type churchId teamId'
    );

    if (!opportunity) {
      return res.status(404).json({ error: 'Volunteer opportunity not found' });
    }

    // Check permissions
    const user = req.user;
    if (!(await canManageServiceItems(user, opportunity.service))) {
      return res
        .status(403)
        .json({ error: 'Insufficient permissions for this opportunity' });
    }

    // Update opportunity (service cannot be changed)
    Object.assign(opportunity, {
      title: opportunityData.title,
      description: opportunityData.description,
      category: opportunityData.category,
      requirements: opportunityData.requirements,
      training: opportunityData.training,
      timeCommitment: opportunityData.timeCommitment,
      location: opportunityData.location,
      benefits: opportunityData.benefits,
      numberOfPositions: opportunityData.numberOfPositions,
      status: opportunityData.status,
      visibility: opportunityData.visibility,
      applicationProcess: opportunityData.applicationProcess,
      startDate: opportunityData.startDate,
      endDate: opportunityData.endDate,
      tags: opportunityData.tags,
      updatedBy: user._id,
    });

    await opportunity.save();

    // Populate the updated opportunity for response
    await opportunity.populate('updatedBy', 'name email');

    res.json(opportunity);
  })
);

// DELETE /api/admin/volunteer-opportunities/:id - Delete volunteer opportunity (hard delete)
router.delete(
  '/:id',
  validateObjectId('id'),
  authenticateToken,
  authorize('services.manage'),
  asyncHandler(async (req, res) => {
    const opportunity = await VolunteerRole.findById(req.params.id).populate(
      'service',
      'teamId'
    );

    if (!opportunity) {
      return res.status(404).json({ error: 'Volunteer opportunity not found' });
    }

    // Check permissions
    if (!(await canManageServiceItems(req.user, opportunity.service))) {
      return res
        .status(403)
        .json({ error: 'Insufficient permissions for this opportunity' });
    }

    // Hard delete - permanently remove from database
    await VolunteerRole.findByIdAndDelete(req.params.id);

    res.json({ message: 'Volunteer opportunity deleted successfully' });
  })
);

module.exports = router;
