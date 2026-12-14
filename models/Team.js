const mongoose = require('mongoose');
const { webUrl } = require('../utils/webUrl');
const { activeMembersOf } = require('../utils/teamRoles');

const teamSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Team name is required'],
      trim: true,
      maxlength: [100, 'Team name must be less than 100 characters'],
    },

    // MANDATORY church relationship - STRICT HIERARCHY ENFORCEMENT
    churchId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Church',
      required: [true, 'Church is required'],
      index: true,
      validate: {
        validator: async function (churchId) {
          const Church = mongoose.model('Church');
          const church = await Church.findById(churchId);
          return church && church.isActive;
        },
        message: 'Team must belong to an active church',
      },
    },

    // TEAM HIERARCHY PATH
    hierarchyPath: {
      type: String, // church's path + team ID
      required: true,
      index: true,
    },

    // TEAM LEVEL = 3 (church is 2)
    hierarchyDepth: {
      type: Number,
      default: 3,
      immutable: true,
    },

    // FLEXIBLE TEAM CATEGORIZATION - No restrictions, any type allowed
    tags: {
      type: [String],
      default: [],
      index: true,
    },

    category: {
      type: String,
      trim: true,
      index: true,
      // No enum restrictions - teams can be any type
    },

    leaderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      index: true,
    },

    description: {
      type: String,
      maxlength: [500, 'Description must be less than 500 characters'],
    },

    // IMAGE FIELDS
    banner: {
      url: webUrl(),
      key: String, // Wasabi storage key for deletion
      alt: String, // Accessibility text
    },

    profilePhoto: {
      url: webUrl(),
      key: String, // Wasabi storage key for deletion
      alt: String, // Accessibility text
    },

    // LOCATION FIELD
    location: {
      type: String,
      trim: true,
      maxlength: [200, 'Location must be less than 200 characters'],
      index: true,
    },

    serviceIds: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Service',
      },
    ],

    memberCount: {
      type: Number,
      default: 0,
      min: 0,
    },

    // FLEXIBLE SETTINGS - Customizable for any team type
    settings: {
      allowSelfJoin: {
        type: Boolean,
        default: false,
      },
      requireApproval: {
        type: Boolean,
        default: true,
      },
      visibility: {
        type: String,
        enum: ['public', 'private', 'church'],
        default: 'public', // Default to public for community engagement
      },
      isPubliclyVisible: {
        type: Boolean,
        default: true, // Show on website for cross-promotion
      },
      allowCrossChurchMembers: {
        type: Boolean,
        default: false, // Can accept members from other churches
      },
      collaborationEnabled: {
        type: Boolean,
        default: true, // Allow collaboration with similar teams
      },
    },

    // FLEXIBLE METADATA - Can store any additional team information
    metadata: {
      ministry: String, // e.g., 'community_services', 'youth_ministry', 'music'
      focus: [String], // e.g., ['food_assistance', 'elderly_care']
      targetAudience: [String], // e.g., ['seniors', 'families', 'youth']
      serviceArea: String, // Geographic area served
      meetingSchedule: String, // When the team meets
      customFields: mongoose.Schema.Types.Mixed, // Any additional data
    },

    isActive: {
      type: Boolean,
      default: true,
    },

    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },

    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
  },
  {
    timestamps: true,
  }
);

// Indexes for performance - FLEXIBLE TEAM OPTIMIZATION
teamSchema.index({ churchId: 1, category: 1 });
teamSchema.index({ churchId: 1, tags: 1 });
teamSchema.index({ hierarchyPath: 1 });
teamSchema.index({ leaderId: 1 });
teamSchema.index({ name: 'text', description: 'text', tags: 'text' });
teamSchema.index({ 'settings.isPubliclyVisible': 1, isActive: 1 });
teamSchema.index({ createdAt: -1 });
teamSchema.index({ tags: 1, 'metadata.ministry': 1 }); // For team discovery

// Virtual for member assignments (will be stored in User model)
teamSchema.virtual('members', {
  ref: 'User',
  localField: '_id',
  foreignField: 'teamAssignments.teamId',
  justOne: false,
});

// Methods

teamSchema.methods.countMembers = function (role) {
  return mongoose.model('User').countDocuments(activeMembersOf(this._id, role));
};

teamSchema.methods.canUserJoin = function (user) {
  if (!this.isActive) return false;

  // Check if user is already a member
  const isMember = user.teamAssignments?.some(
    (assignment) => assignment.teamId.toString() === this._id.toString()
  );

  return !isMember;
};

teamSchema.methods.addMember = async function (
  userId,
  role = 'member',
  addedBy
) {
  const User = mongoose.model('User');
  const user = await User.findById(userId);

  if (!user) throw new Error('User not found');
  if (!this.canUserJoin(user)) throw new Error('Cannot add user to team');

  // Add team assignment to user
  user.teamAssignments.push({
    teamId: this._id,
    role,
    assignedAt: new Date(),
    assignedBy: addedBy,
  });

  await user.save();

  this.memberCount = await this.countMembers();
  await this.save();

  return user;
};

teamSchema.methods.removeMember = async function (userId) {
  const User = mongoose.model('User');
  const user = await User.findById(userId);

  if (!user) throw new Error('User not found');

  // Remove team assignment from user. Someone who is not in the team is not the
  // team's to touch: this answered with any user's record.
  const before = user.teamAssignments.length;
  user.teamAssignments = user.teamAssignments.filter(
    (assignment) => assignment.teamId.toString() !== this._id.toString()
  );
  if (user.teamAssignments.length === before) {
    throw new Error('User is not a member of this team');
  }

  await user.save();

  this.memberCount = await this.countMembers();
  await this.save();

  return user;
};

// The team's active members (holding `role`, if given). A pending invitation
// is not a membership: the list and memberCount counted every row, and the role
// filter could match a row in another team.
teamSchema.methods.getMembers = async function (options = {}) {
  const { role, limit = 100, skip = 0 } = options;

  const User = mongoose.model('User');
  const members = await User.find(activeMembersOf(this._id, role))
    .select('name email avatar teamAssignments')
    .limit(limit)
    .skip(skip)
    .lean();
  // Each member carries their role on this team, not their rows in other teams.
  const teamId = String(this._id);
  return members.map(({ teamAssignments, ...member }) => ({
    ...member,
    teamRole: (teamAssignments || []).find(
      (assignment) => String(assignment.teamId) === teamId && assignment.status === 'active'
    )?.role,
  }));
};

// Statics - HIERARCHICAL TEAM MANAGEMENT
teamSchema.statics.createTeam = async function (data) {
  const { churchId, leaderId } = data;

  if (!churchId) {
    throw new Error('Church ID is required');
  }

  // Validate church exists
  const Church = mongoose.model('Church');
  const church = await Church.findById(churchId);

  if (!church) {
    throw new Error('Church not found');
  }

  if (!church.isActive) {
    throw new Error('Cannot create team under inactive church');
  }

  // Create team with church binding
  const teamData = {
    ...data,
    churchId: churchId,
  };

  const team = await this.create(teamData);

  // If leader is specified, add them as team leader
  if (leaderId) {
    await team.addMember(leaderId, 'leader', data.createdBy);
  }

  return team;
};

// Get teams by church with flexible filtering
teamSchema.statics.getTeamsByChurch = async function (churchId, options = {}) {
  const { includeInactive = false, category, tags, ministry } = options;

  const query = { churchId };

  if (!includeInactive) {
    query.isActive = true;
  }

  if (category) {
    query.category = category;
  }

  if (tags && tags.length > 0) {
    query.tags = { $in: tags };
  }

  if (ministry) {
    query['metadata.ministry'] = ministry;
  }

  const teams = await this.find(query)
    .populate('leaderId', 'name email avatar')
    .populate('churchId', 'name hierarchyLevel hierarchyPath')
    .populate('createdBy', 'name email')
    .lean();

  return teams;
};

// Get publicly visible teams for discovery
teamSchema.statics.getPublicTeams = async function (options = {}) {
  const { category, tags, limit = 50, skip = 0 } = options;

  const query = {
    isActive: true,
    'settings.isPubliclyVisible': true,
  };

  if (category) {
    query.category = category;
  }

  if (tags && tags.length > 0) {
    query.tags = { $in: tags };
  }

  return this.find(query)
    .populate('churchId', 'name')
    .populate('leaderId', 'name email')
    .sort({ name: 1 })
    .limit(limit)
    .skip(skip)
    .lean();
};

// Find similar teams for collaboration
teamSchema.statics.findSimilarTeams = async function (teamId, options = {}) {
  const team = await this.findById(teamId);
  if (!team) return [];

  const { limit = 10 } = options;
  const query = {
    _id: { $ne: teamId },
    isActive: true,
    'settings.collaborationEnabled': true,
    $or: [],
  };

  // Find teams with matching category
  if (team.category) {
    query.$or.push({ category: team.category });
  }

  // Find teams with matching tags
  if (team.tags && team.tags.length > 0) {
    query.$or.push({ tags: { $in: team.tags } });
  }

  // Find teams with matching ministry
  if (team.metadata?.ministry) {
    query.$or.push({ 'metadata.ministry': team.metadata.ministry });
  }

  if (query.$or.length === 0) {
    return []; // No similarity criteria
  }

  return this.find(query)
    .populate('churchId', 'name')
    .populate('leaderId', 'name email')
    .limit(limit)
    .lean();
};

// NEW: Get teams accessible to a user based on hierarchy
teamSchema.statics.getAccessibleTeams = async function (userHierarchyPath) {
  return this.find({
    hierarchyPath: { $regex: `^${userHierarchyPath}` },
    isActive: true,
  })
    .populate('churchId', 'name hierarchyLevel')
    .populate('leaderId', 'name email')
    .sort('name');
};

teamSchema.statics.getTeamsByUser = async function (userId) {
  const User = mongoose.model('User');
  const user = await User.findById(userId).select('teamAssignments');

  if (!user || !user.teamAssignments.length) return [];

  const teamIds = user.teamAssignments.map((a) => a.teamId);

  return this.find({ _id: { $in: teamIds } })
    .populate('churchId', 'name hierarchyPath')
    .populate('leaderId', 'name email')
    .populate('createdBy', 'name email')
    .lean();
};

// Pre-validate hook - runs before validation
teamSchema.pre('validate', async function (next) {
  try {
    // Always ensure hierarchyPath is set before validation
    if (!this.hierarchyPath || this.isModified('churchId')) {
      if (!this.churchId) {
        throw new Error('Team must have a church assignment');
      }

      const Church = mongoose.model('Church');
      const church = await Church.findById(this.churchId);

      if (!church) {
        throw new Error('Church not found');
      }

      if (!church.isActive) {
        throw new Error('Cannot assign team to inactive church');
      }

      // Ensure church has hierarchyPath
      const churchPath = church.hierarchyPath || `church_${church._id}`;

      // Use real _id if available, otherwise use temp
      const teamId = this._id || 'temp';
      this.hierarchyPath = `${churchPath}/team_${teamId}`;
    }

    next();
  } catch (error) {
    // Handle validation error
    next(error);
  }
});

// Middleware - HIERARCHICAL ENFORCEMENT
teamSchema.pre('save', async function (next) {
  try {
    // Additional processing if needed
    next();
  } catch (error) {
    next(error);
  }
});

// Post-save hook to update hierarchy path with real _id
teamSchema.post('save', async function (doc) {
  try {
    // Update hierarchy path with real _id if it was temporary
    if (doc.hierarchyPath && doc.hierarchyPath.endsWith('/team_temp')) {
      const Church = mongoose.model('Church');
      const church = await Church.findById(doc.churchId);
      if (church) {
        const newPath = `${church.hierarchyPath}/team_${doc._id}`;
        // Update without triggering middleware to avoid infinite loop
        await this.constructor.updateOne(
          { _id: doc._id },
          { hierarchyPath: newPath },
          { runValidators: true }
        );
      }
    }
  } catch (error) {
    // Handle hierarchy path error
  }
});

// Build hierarchy path automatically
teamSchema.methods.buildHierarchyPath = async function () {
  if (!this.churchId) {
    throw new Error('Team must have a church assignment');
  }

  const Church = mongoose.model('Church');
  const church = await Church.findById(this.churchId);

  if (!church) {
    throw new Error('Church not found');
  }

  if (!church.isActive) {
    throw new Error('Cannot assign team to inactive church');
  }

  this.hierarchyPath = `${church.hierarchyPath}/team_${this._id}`;
};

teamSchema.pre('remove', async function (next) {
  // Remove all team assignments when team is deleted
  const User = mongoose.model('User');
  await User.updateMany(
    { teamAssignments: { $elemMatch: { teamId: this._id } } },
    { $pull: { teamAssignments: { teamId: this._id } } },
    { runValidators: true }
  );
  next();
});

const Team = mongoose.model('Team', teamSchema);

module.exports = Team;
