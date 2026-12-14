// The audit log (middleware/auditLog.js, read at /api/super-admin/audit-logs)
// took the caller's address from the first X-Forwarded-For value as typed, so the
// caller chose the IP the audit trail shows; routes/superAdmin.js did the same. It
// was mounted on the church, conference, union, team, media and service routes
// only: creating an admin, deleting a user, writing a role and inviting to a team
// left no entry. (Sign-in and password-reset auditing belong to routes/auth.js, a
// separate fix.) Adapted from the OWASP review (adv-1 06).
const { run } = require('./_harness');

const FORGED = '203.0.113.99';
const settle = () => new Promise((done) => setTimeout(done, 300));

run('56 the audit trail takes a forged address and misses account and role changes', async (ctx, r) => {
  const { orgs: o, users: u } = ctx;
  const { AuditLog } = require('../../middleware/auditLog');

  const churchAdmin = ctx.as(await ctx.login(u.churchAdminA1x.email));
  await churchAdmin.put(`/api/churches/${o.churchA1x._id}`).set('X-Forwarded-For', FORGED).send({ name: 'Church A1x renamed' });
  const sa = ctx.as(await ctx.login(u.superAdmin.email));
  await sa.post('/api/super-admin/grant').set('X-Forwarded-For', FORGED).send({ userId: String(u.nobody._id), reason: 'test' });
  await settle();
  const church = await AuditLog.findOne({ path: `/api/churches/${o.churchA1x._id}` }).lean();
  const grant = await AuditLog.findOne({ action: 'grant_super_admin' }).lean();
  r.step(`church admin renames their church, and the super admin grants super admin, each sending X-Forwarded-For: ${FORGED}`,
    `audit ipAddress: church edit ${church?.ipAddress}, grant ${grant?.ipAddress}`,
    'the address the connection came from (req.ip), never the header as typed',
    !church || !grant || church.ipAddress === FORGED || grant.ipAddress === FORGED);

  const start = await AuditLog.countDocuments();
  const created = await sa.post('/api/users').send({
    name: 'New Church Admin', email: 'new-admin@test.invalid',
    churchAssignments: [{ church: String(o.churchA1x._id), role: String(ctx.roles.church_admin._id) }],
  });
  const newId = created.body?.data?.id ?? created.body?.data?._id;
  const deleted = await sa.delete(`/api/users/${newId}`);
  const role = await sa.post('/api/roles').send({ name: 'pantry_desk', displayName: 'Pantry desk', level: 'church', permissions: ['services.read'] });
  // POST /api/roles answers with the role itself.
  const roleGone = await sa.delete(`/api/roles/${role.body?._id}`);
  const leader = ctx.as(await ctx.login(u.teamLeaderA1x.email));
  const invite = await leader.post('/api/assignments/invite-to-team').send({ teamId: String(o.teamA1x._id), email: u.churchViewerA1x.email });
  await settle();
  const entries = await AuditLog.find().sort({ createdAt: 1 }).skip(start).lean();
  const paths = entries.map((e) => `${e.method} ${e.path}`);
  const missing = [
    ['POST /api/users', 'admin created'], ['DELETE /api/users/', 'user deleted'], ['POST /api/roles', 'role created'],
    ['DELETE /api/roles/', 'role deleted'], ['POST /api/assignments/invite-to-team', 'team invitation'],
  ].filter(([prefix]) => !paths.some((p) => p.startsWith(prefix))).map(([, what]) => what);
  r.step('super admin creates an admin, deletes them, creates and deletes a role; a team leader invites to their team',
    `HTTP ${created.status}/${deleted.status}/${role.status}/${roleGone.status}/${invite.status}; audit entries: ${paths.join(', ') || 'none'}`,
    'an entry for each', missing.length > 0);
});
