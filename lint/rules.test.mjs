// Each rule must fail on the code its fix commit removed and pass on the code it added.
import { after, describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import { plugin } from './rules.mjs';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;
RuleTester.afterAll = after;

const tester = new RuleTester({ languageOptions: { ecmaVersion: 'latest', sourceType: 'commonjs' } });

const run = (name, valid, invalid) =>
  tester.run(name, plugin.rules[name], {
    valid: valid.map((code) => ({ code })),
    invalid: invalid.map(([code, errors]) => ({ code, errors })),
  });

run(
  'no-user-organizations',
  [
    // fc378f6, 81cdf62
    'const isSuperAdmin = authorizationService.isSuperAdmin(req.user);',
    "User.find({ $or: [{ isSuperAdmin: true }, { 'churchAssignments.role': roleId }] }).populate('unionAssignments.role conferenceAssignments.role');",
    // The response field is built from assignments, and stripping the field from updates is fine.
    'res.json({ organizations: assignmentSummary(user) });',
    'delete updates.organizations;',
    // Permission keys are not schema paths.
    "const keys = ['organizations.create', 'organizations.*']; checkPermission(perms, 'organizations.read');",
  ],
  [
    // fc378f6 routes/teams.js
    ["const isSuperAdmin = req.user.isSuperAdmin || (req.user.organizations && req.user.organizations.some((org) => org.role));", 2],
    // 6284d4b routes/auth.js
    ['if (user.organizations.length > 0) { const primary = user.organizations[0]; }', 2],
    // 81cdf62 routes/superAdmin.js
    ["User.find({ $or: [{ isSuperAdmin: true }, { 'organizations.role': { $exists: true } }] });", 1],
    ["User.find(query).populate('organizations.organization').populate('organizations.role');", 2],
    ["user.populate('organizations.organization organizations.role primaryOrganization');", 1],
    ["User.findById(id).populate({ path: 'organizations.role' });", 1],
    ['const roles = targetUser.organizations.map((org) => org.role);', 1],
  ]
);

run(
  'no-objectid-isvalid',
  [
    // 6c9e95e middleware/quotaCheck.js
    'const role = isObjectIdHex(value) ? Role.findById(value) : Role.findOne({ name: value });',
  ],
  [
    ['const role = mongoose.Types.ObjectId.isValid(roleId) ? Role.findById(roleId) : Role.findOne({ name: roleId });', 1],
    ['if (!ObjectId.isValid(id)) return;', 1],
    ['if (!mongoose.isValidObjectId(id)) return;', 1],
  ]
);

run(
  'no-request-body-as-update',
  [
    // routes/users.js PUT /:userId after the fix: named fields only.
    'const updates = {}; for (const field of editable) { if (req.body[field] !== undefined) updates[field] = req.body[field]; } User.findByIdAndUpdate(userId, { $set: updates });',
    'const { name, email } = req.body; User.findByIdAndUpdate(id, { $set: { name, email } });',
    'const data = { name: req.body.name }; const doc = new Service(data); Service.create({ title: req.body.title });',
    'Object.assign({}, defaults, options); map.set(key, req.body); res.set(header, value);',
    'const updates = req.body; const keys = Object.keys(updates);',
  ],
  [
    // routes/users.js PUT /:userId before the fix: the body, minus a short deny-list.
    ['const updates = req.body; delete updates.password; User.findByIdAndUpdate(userId, { $set: updates }, { new: true });', 1],
    ['User.findByIdAndUpdate(id, { $set: req.body });', 1],
    ['User.findOneAndUpdate({ _id: id }, req.body);', 1],
    ['const data = { ...req.body, updatedBy: req.user._id }; Team.updateOne({ _id: id }, { $set: data });', 1],
    ['const data = Object.assign({}, req.body); User.updateMany(filter, data);', 1],
    // routes/roles.js PUT /:id before the fix.
    ['const updates = req.body; Object.assign(role, updates); role.save();', 1],
    ['user.set(req.body); user.save();', 1],
    ['const user = new User(req.body); Church.create(req.body);', 2],
  ]
);

run(
  'password-policy-on-write',
  [
    // routes/users.js POST / after the fix.
    "router.post('/', async (req, res) => { if (req.body.password) { const check = validatePassword(req.body.password); if (!check.valid) return; } const { name, email, password } = req.body; UserService.createUser({ name, email, password }); });",
    // routes/auth.js signin compares, it does not store.
    "router.post('/signin', async (req, res) => { const { email, password } = req.body; const user = User.findOne({ email }); user.comparePassword(password); });",
    // A password field that does not come from the request.
    'const { password } = config; const pw = options.password;',
  ],
  [
    // routes/users.js POST / before the fix.
    ["router.post('/', async (req, res) => { const { name, email, password } = req.body; const userData = { name, email }; if (password) userData.password = password; UserService.createUser(userData); });", 1],
    ["router.post('/x', (req, res) => { User.create({ email: req.body.email, password: req.body.password }); });", 1],
    // A check in another function does not count.
    ["function check(p) { return validatePassword(p); } router.post('/y', (req, res) => { const { password } = req.body; save(password); });", 1],
  ]
);

run(
  'authorize-before-user-permissions',
  [
    // c18349d routes/auth.js
    `router.post('/resend-verification', authenticateToken, authorize('users.update'), [body('userId').isMongoId()], async (req, res) => {
      res.json(req.userPermissions.permissions);
    });`,
    `router.get('/', authenticateToken, [authorizeWithTeam('users.read')], asyncHandler(async (req, res) => {
      res.json(req.userPermissions?.permissions);
    }));`,
    // A map lookup inside an authorized handler is not a route.
    `router.get('/x', authorize('a'), (req, res) => res.json(cache.get(req.userPermissions.role)));`,
  ],
  [
    [
      `router.post('/resend-verification', authenticateToken, [body('userId').isMongoId()], async (req, res) => {
        const hasPermission = checkPermission(req.userPermissions.permissions, 'users.update');
      });`,
      1,
    ],
    [`router.get('/x', authenticateToken, (req, res) => res.json(cache.get(req.userPermissions.role)));`, 1],
  ]
);

run(
  'error-handler-has-four-params',
  [
    // 3a1f3bc index.js
    "app.use((error, req, res, next) => { res.status(500).json({ message: 'Internal server error' }); });",
    'const handleUploadError = (err, req, res, next) => next(err); module.exports = { handleUploadError };',
    // Not exported and not passed to use(): a private helper.
    'const sendErrorDev = (err, req, res) => res.json(err); module.exports = { other };',
    'app.use((req, res) => res.status(404).end());',
  ],
  [
    ["app.use((error, req, res) => { res.status(500).json({ message: 'Internal server error' }); });", 1],
    ['router.use(function (err, req, res) { res.end(); });', 1],
    ['const globalErrorHandler = (err, req, res) => res.end(); module.exports = { globalErrorHandler };', 1],
    ['module.exports.onError = (err, req, res) => res.end();', 1],
  ]
);

const TEAM = "const Team = require('../models/Team');\n";
const model = (name) => `const ${name} = require('../models/${name}');\n`;
run(
  'mongoose-paths',
  [
    // 6b9dd0f routes/teams.js (with the leftover 'type' dropped), 77cfda5
    TEAM + "Team.find({}).populate('churchId', 'name').select('name description category churchId leaderId location memberCount banner profilePhoto tags createdAt');",
    TEAM + "Team.findById(id).populate('churchId', 'name').populate('leaderId', 'name email');",
    TEAM + "Team.findOne(q).select('-hierarchyPath +settings.visibility banner.url');",
    // Not a query on a known model: nothing to check.
    "user.populate('anything'); Unknown.find().select('whatever');",
    // 7663391: a loaded document's populate is checked against its model.
    model('PageContent') + "async function f(id) { const page = await PageContent.findById(id); await page.populate('createdBy', 'name email'); }",
    model('Story') + "async function f(data) { const story = new Story(data); await story.populate({ path: 'service', select: 'name teamId', populate: { path: 'teamId', select: 'name' } }); }",
    // A reassigned variable could hold anything: not checked.
    model('PageContent') + "async function f(id, other) { let page = await PageContent.findById(id); page = other; await page.populate('anything'); }",
    // Nested populates are checked against the model the outer path refers to.
    model('User') + "User.findById(id).populate({ path: 'teamAssignments.teamId', populate: { path: 'churchId', select: 'name' } });",
  ],
  [
    [TEAM + "Team.find({}).populate('churchId', 'name').select('name description churchId members services coverImage profileImage createdAt');", 3],
    [TEAM + "Team.findById(id).populate('churchId', 'name').populate('members.userId', 'name email');", 1],
    [TEAM + "Team.findById(id).populate({ path: 'leaderId', select: 'firstName lastName' });", 2],
    // 7663391 routes/admin/page-content.js
    [model('PageContent') + "async function f(id) { const page = await PageContent.findById(id); await page.populate('createdBy', 'firstName lastName email'); }", 2],
    // The removed routes/services.js: Story has no teamId.
    [model('Story') + "async function f(data) { const story = new Story(data); await story.populate('teamId', 'name category'); }", 1],
    // routes/admin-volunteer-opportunities.js before cdbaa6a
    [model('VolunteerRole') + "async function f(id) { const opportunity = await VolunteerRole.findById(id).populate('service'); await opportunity.populate('organization', 'name type'); }", 1],
    [model('VolunteerRole') + "VolunteerRole.find(q).populate({ path: 'service', select: 'name type organization', populate: { path: 'organization', select: 'name type' } });", 2],
    // c4c5f8e routes/users.js: Team has no organizationId.
    [model('User') + "User.findById(id).populate({ path: 'teamAssignments.teamId', populate: { path: 'organizationId', select: 'name type' } });", 1],
  ]
);

run(
  'super-admin-via-service',
  [
    'if (authorizationService.isSuperAdmin(req.user)) next();',
    'const isSuperAdmin = authorizationService.isSuperAdmin(user);',
    // Managing the stored flag itself.
    'if (authorizationService.hasSuperAdminFlag(user)) return; user.isSuperAdmin = true;',
    'delete updates.isSuperAdmin;',
    'User.countDocuments({ isSuperAdmin: true }); res.json({ isSuperAdmin: false });',
    // Naming the role, not deciding who holds it.
    "Role.findOne({ name: 'super_admin' }); res.json({ role: { id: 'super_admin', name: 'super_admin' } });",
    'const isSystem = role.isSystem || authorizationService.isSuperAdminRole(role);',
    // Levels other than 0, and a 0 that is not a level.
    'if (userLevel > requiredLevel) return; if (count === 0) return;',
    'switch (level) { case 1: break; } switch (count) { case 0: break; } if (!count) {}',
    // A per-level table and an explicit missing-level test.
    'const perms = IMPLICIT_PERMISSIONS_BY_LEVEL[level]; if (role.hierarchyLevel === undefined) {}',
  ],
  [
    // routes/superAdmin.js, routes/media.js, middleware/auth.js before the fix
    ['if (!req.user || !req.user.isSuperAdmin) return res.status(403).end();', 1],
    ['const isCurrentUserSuperAdmin = req.user.isSuperAdmin === true;', 1],
    ['const hasSuperAdminRole = req.user.isSuperAdmin;', 1],
    // Other spellings of the same read.
    ["if (user['isSuperAdmin']) {}", 1],
    ['if (user[`isSuperAdmin`]) {}', 1],
    ['const { isSuperAdmin } = req.user;', 1],
    ['const canManage = ({ isSuperAdmin }) => Boolean(isSuperAdmin);', 1],
    ['const { user: { isSuperAdmin } } = req;', 1],
    ['if (req.user?.isSuperAdmin) {}', 1],
    ['req.user.isSuperAdmin?.();', 1],
    ["if (req.user.get('isSuperAdmin')) {}", 1],
    ['const ok = !!admin.isSuperAdmin || admin.isSuperAdmin == true;', 2],
    // services/hierarchicalAuthService.js and routes/users.js before the fix
    ["if (roleName === 'super_admin') return 0;", 1],
    ["const higher = user.organizations?.some((org) => org.role?.name === 'super_admin');", 1],
    ["assignments.some(({ role }) => role?.name === 'super_admin');", 1],
    ["if (['super_admin'].includes(a.role?.name)) {}", 1],
    ["switch (assignment.role.name) { case 'super_admin': break; }", 1],
    // middleware/hierarchicalAuth.js requireSuperAdmin and routes/auth.js before the fix:
    // union_admin is level 0 too.
    ['if (userLevel !== 0) return res.status(403).end();', 1],
    ['if (hierarchyLevel === 0) { permissions = ["*"]; }', 1],
    ['async function gate(req, next) { if (await hierarchicalAuthService.getUserHighestLevel(req.user) === 0) next(); }', 1],
    ['if (level > 0 && userPath) query.hierarchyPath = userPath;', 1],
    // services/hierarchicalAuthService.js getImplicitPermissions before the fix: the
    // suppressed `userLevel === 0` hits were found, this one was not.
    ["switch (level) { case 0: perms.push('*'); break; case 1: break; }", 1],
    ['if (!userLevel) return next();', 1],
    ['if (!role.hierarchyLevel && role._id) {}', 1],
  ]
);

run(
  'auth-middleware-from-auth-js',
  [
    "const { authenticateToken, requireSuperAdmin } = require('../middleware/auth');",
    "const { authenticateToken } = require('../../middleware/auth.js');",
    "const requireSuperAdmin = require('../middleware/auth').requireSuperAdmin;",
    "const auth = require('../middleware/auth'); const requireSuperAdmin = auth.requireSuperAdmin; router.use(auth.authenticateToken);",
    "const { authorizeHierarchical } = require('../middleware/hierarchicalAuth');",
    // Booleans and other helpers are not gates.
    'const isSuperAdmin = authorizationService.isSuperAdmin(user); const logSuperAdminAction = async () => {};',
  ],
  [
    // middleware/hierarchicalAuth.js and routes/superAdmin.js before the fix
    ['const authenticateToken = async (req, res, next) => { next(); };', 1],
    ['const requireSuperAdmin = async (req, res, next) => { if (req.userLevel !== 0) return res.status(403).end(); next(); };', 1],
    ['async function requireSuperAdmin(req, res, next) { next(); }', 1],
    // routes/unions.js before the fix
    ["const { authenticateToken, authorizeHierarchical, requireSuperAdmin } = require('../middleware/hierarchicalAuth');", 2],
    ["const { authenticateToken: auth } = require('../middleware/hierarchicalAuth');", 1],
    // Renamed gates and other ways to write a copy.
    ['const requireSuperAdminRole = async (req, res, next) => next();', 1],
    ['function ensureSuperAdmin(req, res, next) { next(); }', 1],
    ['const isSuperAdmin = async (user) => (await hierarchicalAuthService.getUserHighestLevel(user)) === 0;', 1],
    ['exports.requireSuperAdmin = async (req, res, next) => next();', 1],
    ['module.exports = { authenticateToken: (req, res, next) => next() };', 1],
    ['router.use(function requireSuperAdmin(req, res, next) { next(); });', 1],
    ['class Gate { static authenticateToken(req, res, next) {} }', 1],
    // Reaching the gate through another module's object.
    ["const hierarchicalAuth = require('../middleware/hierarchicalAuth'); router.get('/x', hierarchicalAuth.requireSuperAdmin);", 1],
    ["router.get('/x', require('../middleware/hierarchicalAuth').authenticateToken);", 1],
  ]
);

run(
  'org-assignments-via-service',
  [
    'const live = authorizationService.liveOrgAssignments(user);',
    // One array on its own, or other spreads.
    'for (const a of user.churchAssignments || []) {} const all = [...teams, ...services];',
    'const merged = [...(user.unionAssignments || []), ...extra];',
  ],
  [
    // services/hierarchicalAuthService.js and middleware/auth.js before the fix
    ['const all = [...(user.unionAssignments || []), ...(user.conferenceAssignments || []), ...(user.churchAssignments || [])];', 1],
    ['const all = [...user.conferenceAssignments, ...user.churchAssignments];', 1],
    ['const all = [...(user?.unionAssignments ?? []), ...(user?.churchAssignments ?? [])];', 1],
  ]
);

run(
  'hierarchical-auth-reads-param',
  [
    "router.get('/church/:churchId', validateObjectId('churchId'), authenticateToken, authorizeHierarchical('read', 'organization'), handler);",
    "router.put('/:id', authorizeHierarchical('update', 'church'), handler);",
    // Lists and creates have no target in the URL.
    "router.get('/', authorizeHierarchical('read', 'church'), handler); router.post('/', authorizeHierarchical('create', 'church'), handler);",
    "router.get('/:slug', authorize('teams.read'), handler);",
  ],
  [
    // routes/teams.js and routes/servicesHierarchical.js, had churchId not been read
    ["router.get('/conference/:conferenceId', authenticateToken, authorizeHierarchical('read', 'conference'), handler);", 1],
    ["router.delete('/by-church/:church', authorizeHierarchical('delete', 'church'), handler);", 1],
  ]
);

run(
  'no-context-header',
  [
    'const teamId = req.params.teamId;',
    "const agent = req.get('User-Agent'); const forwarded = req.headers['x-forwarded-for'];",
    "res.set('X-Team-Id', teamId);",
  ],
  [
    // middleware/auth.js authorizeWithTeam and authorize() before the fix
    ["const teamId = req.headers['x-team-id'] || req.params.teamId || req.body.teamId;", 1],
    ["req.unionId = req.headers['x-union-id'] || null; req.churchId = req.headers['X-Church-Id'];", 2],
    ["const conferenceId = req.get('X-Conference-Id'); const teamId = req.header('x-team-id');", 2],
    // middleware/auth.js validateOrganizationContext, routes/users.js, middleware/auditLog.js before the fix
    ["const organizationId = req.headers['x-organization-id']; const id = req.query.organizationId || req.get('X-Organization-Id');", 2],
  ]
);

run(
  'level-default-nullish',
  [
    // pending (fix/rbac-roles) models/Role.js, and the two earlier fixes
    'const level = levelMap[this.level] ?? 2;',
    'return creationLevels[entityType.toLowerCase()] ?? 4;',
    'const hierarchyLevel = assignment.role.hierarchyLevel ?? 4;',
    // Not a level: a missing count or a string is fine with ||.
    "const days = retentionDays[category] || 90; const name = role.level || 'church';",
  ],
  [
    // models/Role.js before the fix: union's 0 became 2
    ['const levelMap = { union: 0, church: 2 }; return levelMap[this.level] || 2;', 1],
    // hierarchicalAuthService.getEntityCreationLevel and routes/auth.js, before their fixes
    ['return creationLevels[entityType.toLowerCase()] || 4;', 1],
    ['const hierarchyLevel = assignment.role.hierarchyLevel || 4; const lvl = userLevel || 3;', 2],
  ]
);

run(
  'release-owned-images',
  [
    // routes/servicesHierarchical.js and services/teamImageService.js after the fix
    'storageService.releaseImage(image.key, service._id); storageService.releaseImage(image.thumbnailKey, service._id);',
    'this.storageService.releaseImage(team.banner.key, team._id);',
    'MediaFile.deleteOne({ key }); Service.findByIdAndDelete(id);',
  ],
  [
    // routes/servicesHierarchical.js: removing a gallery entry deleted whatever key it named
    ['if (image.key) { storageService.deleteImage(image.key); } if (image.thumbnailKey) { storageService.deleteImage(image.thumbnailKey); }', 2],
    // services/teamImageService.js: removing a team banner deleted the library file and its row
    ['this.storageService.deleteImage(team.banner.key, true);', 1],
    // routes/admin-services.js: the banner swap released a key the body had planted
    ['storageService.releaseImage(service.primaryImage.key);', 1],
    // routes/profile.js
    ['storageService.deleteFile(user.avatar.key); storageService.deleteImages(keys);', 2],
  ]
);

run(
  'no-user-permissions',
  [
    // pending (fix/rbac-roles) routes/roles.js, routes/permissions.js
    'if (!authorizationService.isSuperAdmin(req.user)) { return deny(); }',
    // The caller's permissions from authorize(), a team's, a role's: all real.
    "const ok = req.userPermissions.permissions.includes('users.manage') || teamPermissions.permissions.length || assignment.role.permissions;",
  ],
  [
    // routes/roles.js before the fix
    ["const { user } = req; const isSuperAdmin = user.permissions?.includes('*') || user.permissions?.includes('all');", 2],
    // routes/permissions.js before the fix
    ["const isSuperAdmin = req.user.permissions && req.user.permissions.includes('*');", 2],
  ]
);

run(
  'media-usable-by-caller',
  [
    // routes/teams.js after the fix, and services/mediaAccess.js itself
    "const { mediaFileId } = req.body; const found = findUsableMedia(req.user, mediaFileId);",
    'async function findUsableMedia(user, mediaFileId) { return MediaFile.findOne({ _id: mediaFileId, isActive: true }); }',
    // routes/unions.js reads the file a stored banner names, not one from the request
    'const mediaFile = MediaFile.findById(unionObj.primaryImage.mediaFileId);',
  ],
  [
    // routes/teams.js PUT /:teamId/banner/media before the fix
    ["const { mediaFileId, alt = '' } = req.body; const mediaFile = MediaFile.findById(mediaFileId);", 1],
    // routes/admin-services.js PUT /:id/banner
    ['const mediaFile = MediaFile.findById(req.body.mediaFileId);', 1],
    ['const id = req.params.id; MediaFile.findOne({ _id: id, isActive: true });', 1],
  ]
);

run(
  'catalogue-write-not-branch-scoped',
  [
    // routes/teamTypes.js after the fix
    "const TeamType = require('../models/TeamType'); router.put('/:id', authenticateToken, requireSuperAdmin, async (req, res) => { await TeamType.findById(req.params.id); });",
    // Reads stay with the scoped permission.
    "const TeamType = require('../models/TeamType'); router.get('/all', authorize('teams.read'), async (req, res) => TeamType.find({}));",
    // A team belongs to a church, so a branch-scoped grant is the right gate.
    "const Team = require('../models/Team'); router.put('/:teamId', authorize('teams.manage'), async (req, res) => Team.findById(req.params.teamId));",
    // A catalogue permission no role holds scoped.
    "const PageContent = require('../../models/PageContent'); router.put('/:pageId', authorize('page_content.manage'), changesSitePages, async (req, res) => PageContent.findOne({}));",
    // A write in the same file that does not touch the catalogue.
    "const TeamType = require('../models/TeamType'); const Team = require('../models/Team'); router.post('/teams', authorize('teams.create'), async (req, res) => Team.create(req.body));",
  ],
  [
    // routes/teamTypes.js before the fix
    ["const TeamType = require('../models/TeamType'); router.put('/:id', validateObjectId('id'), authenticateToken, authorize('teams.manage'), async (req, res) => { const teamType = await TeamType.findById(req.params.id); });", 1],
    ["const TeamType = require('../models/TeamType'); router.delete('/:id', authenticateToken, authorize('teams.manage'), async (req, res) => { await TeamType.findByIdAndDelete(req.params.id); });", 1],
    ["const serviceTypeService = require('../services/serviceTypeService'); router.post('/', authorize('services.manage'), asyncHandler(async (req, res) => serviceTypeService.create(req.body)));", 1],
  ]
);

run(
  'team-row-needs-can-add-to-team',
  [
    // services/teamService.js addTeamMember after the fix
    "async function addTeamMember(teamId, userId, role, addedBy) { const target = await authorizationService.findUserForAuthority(userId); if (!authorizationService.canAddToTeam(addedBy, target, team)) throw new Error('no'); return team.addMember(userId, role, addedBy._id); }",
    // services/universalAssignmentService.js assignUserToTeam after the fix
    "async function assignUserToTeam(userId, teamId, role, assignedBy) { if (!authorizationService.canAddToTeam(assignedBy, target, team)) throw new AppError('no', 403); user.teamAssignments.push({ teamId, role, status: 'active' }); }",
    // Removing a row is not adding one.
    'function remove(user, teamId) { user.teamAssignments = user.teamAssignments.filter((a) => a.teamId !== teamId); }',
    "User.updateOne({ _id: id }, { $pull: { teamAssignments: { teamId } } });",
  ],
  [
    // services/teamService.js addTeamMember before the fix
    ['async function addTeamMember(teamId, userId, role, addedBy) { const team = await Team.findById(teamId); const user = await team.addMember(userId, role, addedBy._id); return { team, user }; }', 1],
    // services/universalAssignmentService.js assignUserToTeam and createTeamInvitation before the fix
    ["async function assignUserToTeam(userId, teamId, role, assignedBy) { const user = await User.findById(userId); user.teamAssignments.push({ teamId, role, status: 'active', invitedBy: assignedBy }); await user.save(); }", 1],
    ["async function invite(teamId, email) { const user = await User.findOne({ email }); user.teamAssignments.push({ teamId, status: 'pending' }); }", 1],
    ["router.post('/x', async (req, res) => { await User.updateOne({ _id: req.body.userId }, { $addToSet: { teamAssignments: { teamId: req.params.teamId } } }); });", 1],
    // A check in another function does not count.
    ["function check(a, b, c) { return authorizationService.canAddToTeam(a, b, c); } async function add(team, userId) { return team.addMember(userId); }", 1],
  ]
);

run(
  'team-row-elem-match',
  [
    // models/Team.js getMembers after the fix
    'User.find(activeMembersOf(this._id, role)).select("name email avatar teamAssignments");',
    "User.countDocuments({ teamAssignments: { $elemMatch: { teamId, status: 'active', role } } });",
    // Positional updates, $pull of a row, and sorting are not filters.
    "User.updateOne({ _id: id }, { $set: { 'teamAssignments.$.role': role } });",
    'User.updateMany({ teamAssignments: { $elemMatch: { teamId } } }, { $pull: { teamAssignments: { teamId } } });',
    "User.find(filter).sort({ 'teamAssignments.joinedAt': -1 }).select({ 'teamAssignments.role': 1 });",
    // An index is not a row field: anyone with a team row at all.
    "User.countDocuments({ 'teamAssignments.0': { $exists: true } });",
  ],
  [
    // models/Team.js getMembers and addMember before the fix
    ["const query = { 'teamAssignments.teamId': this._id }; if (role) { query['teamAssignments.role'] = role; }", 2],
    ["async function count() { this.memberCount = await User.countDocuments({ 'teamAssignments.teamId': this._id }); }", 1],
    // services/universalAssignmentService.js updateTeamMemberCount before the fix
    ["User.countDocuments({ 'teamAssignments.teamId': teamId, 'teamAssignments.status': 'active' });", 2],
  ]
);

run(
  'team-roles-one-list',
  [
    "const { TEAM_ROLES } = require('../utils/teamRoles'); query('role').optional().isIn(TEAM_ROLES);",
    "const roles = ['church_admin', 'church_viewer']; const one = ['member'];",
    "const categories = ['team_leader', 'team_member', 'communications'];",
  ],
  [
    // models/User.js and routes/users.js before the fix
    ["const role = { type: String, enum: ['leader', 'coordinator', 'member'], default: 'member' };", 1],
    ["query('role').optional().isIn(['leader', 'member', 'communications']);", 1],
    // middleware/serviceAuth.js and services/universalAssignmentService.js before the fix
    ["return ['leader', 'coordinator', 'communications'].includes(assignment.role);", 1],
    ['const TEAM_ROLE_RANK = { member: 1, coordinator: 2, leader: 3 };', 1],
  ]
);

run(
  'member-exists',
  [
    "const authorizationService = require('../services/authorizationService'); authorizationService.canActOnUser(a, b, 'read');",
    "const Role = require('../models/Role'); Role.createSystemRoles(); Role.findById(id); Role.schema.path('name');",
    "const hierarchicalAuthService = require('../services/hierarchicalAuthService'); hierarchicalAuthService.canUserManageEntity(u, p);",
    // A name bound to something else, and a write, are not reads of the module.
    "function f(Role) { return Role.defaultRoles; } const Team = require('../models/Team'); Team.findByIdAndUpdate = jest.fn();",
  ],
  [
    // routes/assignments.js, middleware/auth.js and routes/roles.js before the fix
    ["const authorizationService = require('../services/authorizationService'); authorizationService.canAccessUser(req.user, userId);", 1],
    ["const authorizationService = require('../services/authorizationService'); authorizationService.validateOrganizationContext(req.user, id);", 1],
    ["const Role = require('../models/Role'); const def = Role.defaultRoles.find((d) => d.name === name);", 1],
  ]
);

run(
  'secret-not-in-url',
  [
    // routes/auth.js after the fix
    "router.post('/check-verification-token', [body('token').isString().notEmpty()], handler);",
    "router.get('/:userId', handler); router.put('/:teamId/members/:userId', handler);",
    'const { token } = req.body; const page = req.query.page;',
  ],
  [
    // routes/auth.js before the fix
    ["router.get('/check-verification-token/:token', async (req, res) => {});", 1],
    ["router.post('/reset/:resetToken', handler);", 1],
    ['const token = req.query.token;', 1],
  ]
);

run(
  'log-route-not-url',
  [
    // app.js after the fix
    'logger[logLevel](`[REQUEST] ${req.method} ${routeOf(req)} - ${res.statusCode}`, { route: routeOf(req) });',
    "logger.warn(`[REFUSED] ${req.method} ${routeOf(req)} ${statusCode}`);",
    // An answer to the caller is not a log line.
    "res.status(404).json({ success: false, message: 'Route not found', path: req.path });",
    "if (req.path.startsWith('/api/health')) return next();",
  ],
  [
    // app.js before the fix
    ['logger[logLevel](`[REQUEST] ${req.method} ${req.path} - ${res.statusCode}`, { method: req.method, path: req.path });', 2],
    ['logger.error(`[ERROR] Unhandled error in ${req.method} ${req.path}:`, { error: error.message });', 1],
    // services/loggerService.js request() before the fix
    ['this.log(level, `${req.method} ${req.originalUrl} ${res.statusCode}`, metadata);', 1],
    ['console.log(req.url);', 1],
  ]
);

run(
  'email-one-form',
  [
    // routes/auth.js and services/userService.js after the fix
    "body('email').isEmail().withMessage('Valid email is required');",
    'const user = User.findOne({ email: emailLookup(email), isActive: true });',
    'const taken = User.findOne({ email: emailLookup(updates.email), _id: { $ne: userId } });',
    // Not a User query.
    'const contact = Church.findOne({ email });',
  ],
  [
    // routes/auth.js before the fix
    ["body('email').isEmail().normalizeEmail().withMessage('Valid email is required');", 1],
    ['const user = User.findOne({ email, isActive: true }).populate(path);', 1],
    // routes/users.js and services/userService.js before the fix
    ['const existingUser = User.findOne({ email: updates.email, _id: { $ne: userId } });', 1],
    ['const twin = User.exists({ email: req.body.email.toLowerCase() });', 1],
  ]
);

run(
  'update-runs-validators',
  [
    // routes/servicesHierarchical.js PUT /:id after the fix
    'Service.findByIdAndUpdate(service._id, { $set: dotUpdates }, { runValidators: true });',
    // routes/conferences.js, already right
    'Conference.findByIdAndUpdate(id, { $set: updatePayload }, { new: true, runValidators: true });',
    // A document's own updateOne takes its options second.
    "doc.updateOne({ $set: { name } }, { runValidators: true });",
    'Role.findOneAndUpdate({ name }, data, { upsert: true, new: true, runValidators: true });',
    // Not an update call.
    'Service.findById(id); updateOne(filter, update);',
  ],
  [
    // routes/servicesHierarchical.js PUT /:id before the fix
    ['Service.findByIdAndUpdate(service._id, { $set: dotUpdates });', 1],
    ['User.updateOne({ _id: id }, { $pull: { teamAssignments: { teamId } } });', 1],
    ['Team.updateMany(filter, { $set: { isActive: false } }, { new: true });', 1],
    ["User.findOneAndUpdate({ _id: id }, { $set: { 'churchAssignments.$.role': role } });", 1],
    // Set to anything but true, or passed in a variable the rule cannot read.
    ['Service.updateOne(filter, update, { runValidators: false });', 1],
    ['Service.updateOne(filter, update, options);', 1],
  ]
);

run(
  'web-url-paths',
  [
    // models/Service.js after the fix
    "const { webUrl } = require('../utils/webUrl'); const s = { contactInfo: { phone: String, email: String, website: webUrl() } };",
    "const s = { featuredImage: { url: webUrl({ required: true }), alt: String } };",
    // Not a link, or not a string.
    'const s = { imageKey: String, linkCount: Number, banner: { url: webUrl(), key: String } };',
    'const s = { image: { url: webUrl(), alt: String }, thumbnail: { url: webUrl(), key: String } };',
  ],
  [
    // models/Service.js, Church.js and VolunteerRole.js before the fix
    ['const s = { contactInfo: { phone: String, email: String, website: String } };', 1],
    ['const s = { applicationProcess: { contactEmail: String, applicationLink: String } };', 1],
    ['const s = { primaryImage: { url: { type: String, default: null }, key: String } };', 1],
    ['const s = { gallery: [{ url: { type: String, required: true }, thumbnailUrl: { type: String } }] };', 2],
    ["const s = { seo: { ogImage: String }, testimonials: [{ quote: String, image: String }], 'href': String };", 3],
  ]
);

run(
  'html-mail-escaped',
  [
    // services/emailService.js after the fix
    "const { html } = require('../utils/html'); const mail = { to, subject: 'Welcome', html: html`<p>Hello ${user.name},</p>`, text: `Hello ${user.name},` };",
    "const mail = { html: html`<p>${needsPasswordSetup ? raw('<p>Choose a password.</p>') : ''}</p>` };",
    // Fixed markup needs no tag.
    "const mail = { html: '<p>Thank you.</p>' }; const other = { html: `<p>Thank you.</p>` };",
    // utils/html.js hands the tag out.
    'module.exports = { html, raw };',
  ],
  [
    // services/emailService.js before the fix
    ['const mail = { to: user.email, html: `<p>Hello ${user.name},</p>` };', 1],
    ["const mail = { html: '<p>Hello ' + user.name + '</p>' };", 1],
    ['const mail = { html: body };', 1],
    ['const html = `<p>${user.name}</p>`; send({ to, html });', 1],
    // Another tag escapes nothing.
    ['const mail = { html: String.raw`<p>${user.name}</p>` };', 1],
    // raw() of anything but fixed markup.
    ['const mail = { html: html`<p>${raw(user.name)}</p>` };', 1],
    ['const mail = { html: html`${raw(`<p>${note}</p>`)}` };', 1],
  ]
);

run(
  'client-ip-from-req-ip',
  [
    // middleware/auditLog.js after the fix
    'const entry = { ipAddress: req.ip, userAgent: req.get("user-agent") };',
    "const agent = req.headers['user-agent'];",
  ],
  [
    // middleware/auditLog.js getClientIp and routes/superAdmin.js before the fix
    ["const ip = req.headers['x-forwarded-for']?.split(',')[0] || req.headers['x-real-ip'] || req.ip;", 2],
    ["const ip = req.get('X-Forwarded-For') || req.header('X-Real-IP');", 2],
  ]
);
