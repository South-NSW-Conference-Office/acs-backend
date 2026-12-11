// - The role editor (GET /api/permissions/available-for-role) offered every
//   permission in the catalogue, but POST and PUT /api/roles refuse a permission
//   the caller does not hold. A delegated role manager ticked what they were
//   shown and the save failed with 403.
// - An ordinary refusal a service throws (AppError 403 "You cannot add this user
//   to the team") reached the global error handler, which logged it as
//   "[ERROR] Unhandled error in POST ...", the line a crash gets.
const { run } = require('./_harness');
run('38 the role editor offers what /api/roles accepts; refusals are not logged as crashes', async (ctx, r) => {
  const logger = require('../../services/loggerService');
  const Permission = require('../../models/Permission');
  const PermissionCategory = require('../../models/PermissionCategory');
  const { orgs, users } = ctx;
  const show = (res) => `HTTP ${res.status} "${res.body?.message ?? res.body?.error ?? ''}"`;

  const catalogue = {
    system: ['system.backup'],
    roles: ['roles.read', 'roles.create', 'roles.update'],
    users: ['users.read', 'users.manage'],
    teams: ['teams.read', 'teams.manage'],
  };
  for (const [name, keys] of Object.entries(catalogue)) {
    const category = await PermissionCategory.create({ name, displayName: name });
    for (const key of keys) {
      await Permission.create({ key, label: key, description: key, category: category._id });
    }
  }

  const sa = ctx.as(await ctx.login(users.superAdmin.email));
  const made = await sa.post('/api/roles').send({
    name: 'church_role_manager', displayName: 'Church Role Manager', level: 'church',
    permissions: ['roles.read', 'roles.create', 'teams.read:own'],
  });
  const give = await sa.post(`/api/users/${users.nobody._id}/roles`).send({ entityId: String(orgs.churchA1x._id), roleName: 'church_role_manager' });
  r.info(`setup: super admin makes a church role manager role -> HTTP ${made.status}; gives it at church A1x -> HTTP ${give.status}`);

  const keys = (res) => Object.values(res.body?.permissions || {}).flat().map((p) => p.key).sort();
  const manager = ctx.as(await ctx.login(users.nobody.email));
  const offered = await manager.get('/api/permissions/available-for-role?roleLevel=conference');
  const save = await manager.post('/api/roles').send({ name: 'conf_helper', displayName: 'Conference Helper', level: 'conference', permissions: keys(offered) });
  r.step('role manager opens the role editor for a conference role, ticks everything offered and saves',
    `offered ${JSON.stringify(keys(offered))}; save ${show(save)}`,
    'offered roles.create, roles.read, teams.read (what they hold); save HTTP 201',
    JSON.stringify(keys(offered)) !== '["roles.create","roles.read","teams.read"]' || save.status !== 201);

  const all = await sa.get('/api/permissions/available-for-role?roleLevel=union');
  r.step('control: super admin is offered every permission', JSON.stringify(keys(all)),
    'all 8, system.backup included', keys(all).length !== 8);

  // A refusal: team leader A1x tries to put the super admin in their team.
  const calls = [];
  for (const level of ['error', 'warn']) {
    const original = logger[level].bind(logger);
    logger[level] = (message, meta) => {
      calls.push({ level, message: String(message) });
      return original(message, meta);
    };
  }
  const leader = ctx.as(await ctx.login(users.teamLeaderA1x.email));
  const refused = await leader.post('/api/assignments/assign').send({ userId: String(users.superAdmin._id), teamId: String(orgs.teamA1x._id) });
  const errors = calls.filter((c) => c.level === 'error').map((c) => c.message);
  r.step('team leader A1x assigns the super admin to their team: response and log',
    `${show(refused)}; error lines ${JSON.stringify(errors)}`,
    'HTTP 403 "You cannot add this user to the team"; no error line (a refusal is a warning)',
    refused.status !== 403 || refused.body?.message !== 'You cannot add this user to the team' || errors.length > 0);
});
