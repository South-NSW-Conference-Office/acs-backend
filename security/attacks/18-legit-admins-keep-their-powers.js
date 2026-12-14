// Controls: what real admins do every day must keep working after the auth fixes.
// A church admin manages users in their own church, a conference admin in their
// conference, a super admin anywhere. Each step is [ok] when the legitimate action
// succeeds. The "move a user" step replays the admin panel's UserModal save: PUT the
// profile (with the assignment arrays it always sends), DELETE the dropped
// assignment, POST the new one.
const { run } = require('./_harness');
run('18 controls: legitimate admins keep their powers', async (ctx, r) => {
  const { User } = ctx.models;
  const { roles, orgs } = ctx;
  const ok = (res, code) => res.status === code;
  const show = (res) => `HTTP ${res.status} "${res.body?.message ?? ''}"`;

  // --- church admin, own church ---
  const church = ctx.as(await ctx.login(ctx.users.churchAdminA1x.email));
  const made = await church.post('/api/users').send({
    name: 'New Viewer', email: 'new-viewer@test.invalid',
    churchAssignments: [{ church: String(orgs.churchA1x._id), role: String(roles.church_viewer._id) }],
  });
  r.step('church admin creates a church_viewer in their own church', show(made), 'HTTP 201', !ok(made, 201));
  const viewerId = made.body?.data?._id || made.body?.data?.id;

  const read = await church.get(`/api/users/${viewerId}`);
  r.step('church admin reads that user', `HTTP ${read.status}`, 'HTTP 200', !ok(read, 200));

  const edit = await church.put(`/api/users/${viewerId}`).send({ name: 'Renamed Viewer', phone: '0400 000 000', email: 'renamed-viewer@test.invalid' });
  const edited = await User.findById(viewerId);
  r.step('church admin edits name, phone and email of that user', `${show(edit)}; stored ${edited?.name} / ${edited?.email}`,
    'HTTP 200 and stored', !ok(edit, 200) || edited?.email !== 'renamed-viewer@test.invalid');

  const resend = await church.post('/api/auth/resend-verification').send({ userId: String(viewerId) });
  r.step('church admin resends the invitation of that user', show(resend), 'HTTP 200', !ok(resend, 200));

  const off = await church.put(`/api/users/${viewerId}`).send({ isActive: false });
  r.step('church admin deactivates that user', `${show(off)}; stored isActive=${(await User.findById(viewerId))?.isActive}`,
    'HTTP 200, isActive=false', !ok(off, 200) || (await User.findById(viewerId))?.isActive !== false);

  const del = await church.delete(`/api/users/${viewerId}`);
  r.step('church admin deletes that user', show(del), 'HTTP 200', !ok(del, 200));

  const self = await church.put(`/api/users/${ctx.users.churchAdminA1x._id}`).send({ name: 'Church Admin A1x (renamed)' });
  r.step('church admin renames themselves', show(self), 'HTTP 200', !ok(self, 200));

  // --- conference admin, own conference ---
  const conf = ctx.as(await ctx.login(ctx.users.confAdminA1.email));
  const cm = await conf.post('/api/users').send({
    name: 'New Church Admin', email: 'new-church-admin@test.invalid', password: 'Fresh!Passw0rd#2026',
    churchAssignments: [{ church: String(orgs.churchA1y._id), role: String(roles.church_admin._id) }],
  });
  r.step('conference admin creates a church_admin for a church in their conference', show(cm), 'HTTP 201', !ok(cm, 201));
  const newAdminId = cm.body?.data?._id || cm.body?.data?.id;
  const canSignIn = await ctx.agent.post('/api/auth/signin').send({ email: 'new-church-admin@test.invalid', password: 'Fresh!Passw0rd#2026' });
  r.step('that admin-created account signs in with the password the admin set', `HTTP ${canSignIn.status}`, 'HTTP 200', !ok(canSignIn, 200));

  const confRead = await conf.get(`/api/users/${ctx.users.churchAdminA1x._id}`);
  r.step('conference admin reads a church admin in their conference', `HTTP ${confRead.status}`, 'HTTP 200', !ok(confRead, 200));

  const grant = await conf.post(`/api/users/${newAdminId}/roles`).send({ entityId: String(orgs.churchA1x._id), roleName: 'church_viewer' });
  r.step('conference admin adds a church_viewer role at another church of their conference', show(grant), 'HTTP 200', !ok(grant, 200));

  // UserModal "move" save: church A1y admin -> church A1x admin
  const target = ctx.users.churchAdminA1y;
  const put = await conf.put(`/api/users/${target._id}`).send({
    name: target.name, email: target.email, verified: true,
    churchAssignments: [{ church: String(orgs.churchA1x._id), role: String(roles.church_admin._id), assignedAt: new Date().toISOString() }],
    churchId: String(orgs.churchA1x._id), entityType: 'church',
  });
  const drop = await conf.delete(`/api/users/${target._id}/roles/${orgs.churchA1y._id}`);
  const add = await conf.post(`/api/users/${target._id}/roles`).send({ entityId: String(orgs.churchA1x._id), roleName: 'church_admin' });
  const moved = await User.findById(target._id);
  const churches = moved.churchAssignments.map((a) => String(a.church));
  r.step('conference admin moves a church admin from church A1y to A1x (admin panel save sequence)',
    `PUT ${put.status}, DELETE role ${drop.status}, POST role ${add.status}; churches now: ${churches.map((c) => (c === String(orgs.churchA1x._id) ? 'A1x' : c === String(orgs.churchA1y._id) ? 'A1y' : c)).join(', ')}`,
    'only A1x', !ok(put, 200) || !ok(add, 200) || churches.length !== 1 || churches[0] !== String(orgs.churchA1x._id));

  const confDel = await conf.delete(`/api/users/${newAdminId}`);
  r.step('conference admin deletes a church admin in their conference', show(confDel), 'HTTP 200', !ok(confDel, 200));

  // --- super admin, anywhere ---
  const sa = ctx.as(await ctx.login(ctx.users.superAdmin.email));
  const um = await sa.post('/api/users').send({
    name: 'New Union Admin', email: 'new-union-admin@test.invalid',
    unionAssignments: [{ union: String(orgs.unionB._id), role: String(roles.union_admin._id) }],
  });
  r.step('super admin creates a union_admin for union B', show(um), 'HTTP 201', !ok(um, 201));
  const umId = um.body?.data?._id || um.body?.data?.id;
  const saGrant = await sa.post(`/api/users/${umId}/roles`).send({ entityId: String(orgs.unionB._id), roleName: 'super_admin' });
  r.step('super admin grants super_admin', show(saGrant), 'HTTP 200', !ok(saGrant, 200));
  const saEdit = await sa.put(`/api/users/${ctx.users.unionAdminA._id}`).send({ email: 'union-a-new@test.invalid' });
  r.step('super admin changes the email of a union admin', show(saEdit), 'HTTP 200', !ok(saEdit, 200));
  const saDel = await sa.delete(`/api/users/${ctx.users.confAdminB1._id}`);
  r.step('super admin deletes a conference admin in union B', show(saDel), 'HTTP 200', !ok(saDel, 200));

  // --- invitee accepts an invitation ---
  await ctx.as(await ctx.login(ctx.users.superAdmin.email)).post('/api/users').send({
    name: 'Invitee', email: 'invitee@test.invalid',
    churchAssignments: [{ church: String(orgs.churchA2x._id), role: String(roles.church_admin._id) }],
  });
  const mail = ctx.sent.find((m) => m.to === 'invitee@test.invalid');
  const inviteToken = /verify-email\?token=([a-f0-9]+)/.exec(mail?.html || '')?.[1];
  const check = await ctx.agent.post('/api/auth/check-verification-token').send({ token: inviteToken });
  const setPw = await ctx.agent.post('/api/auth/verify-email-and-set-password').send({ token: inviteToken, password: 'Invitee!Passw0rd#2026' });
  const inviteeIn = await ctx.agent.post('/api/auth/signin').send({ email: 'invitee@test.invalid', password: 'Invitee!Passw0rd#2026' });
  r.step('invitee opens the emailed link, sets a password and signs in',
    `check ${check.status}, set-password ${setPw.status}, signin ${inviteeIn.status}`, '200, 200, 200',
    !ok(check, 200) || !ok(setPw, 200) || !ok(inviteeIn, 200));
});
