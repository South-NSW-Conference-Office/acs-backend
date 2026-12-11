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
