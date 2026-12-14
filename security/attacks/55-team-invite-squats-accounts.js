// POST /api/assignments/invite-to-team let whoever manages one team "invite" any
// text. With no account behind it, an account was created on the spot: no check
// that the text was an email, no mail sent, and no role, so only a super admin
// could ever act on it. An address with an account out of reach answered 403, a
// new one 200, so a team leader learned who has an account anywhere. A leader
// could take an address first, and its real admin in another union was then told
// the user already exists and could not clear it.
// Adapted from the OWASP review (adv-1 07).
const { run } = require('./_harness');

run('55 a team leader creates accounts for any text, blocks other admins and learns who has an account', async (ctx, r) => {
  const { User } = ctx.models;
  const { orgs: o, users: u } = ctx;
  const leader = ctx.as(await ctx.login(u.teamLeaderA1x.email));
  const invite = (email) => leader.post('/api/assignments/invite-to-team').send({ teamId: String(o.teamA1x._id), email });
  const answer = (res) => `HTTP ${res.status} ${JSON.stringify(res.body)}`;

  const exists = await invite(u.churchAdminB1x.email);
  const absent = await invite('new.pastor@church-b.example');
  r.step('team leader A1x invites an email that has an account in union B, then one that has none',
    `existing -> ${answer(exists)} | none -> ${answer(absent)}`,
    'the same answer for both', answer(exists) !== answer(absent));

  const junk = await invite('<b>not an email</b>');
  const junkUser = await User.findOne({ email: '<b>not an email</b>' });
  r.step('team leader A1x "invites" the text <b>not an email</b>',
    `HTTP ${junk.status}; account created: ${Boolean(junkUser)}`,
    'HTTP 400: not an email address; no account', junk.status !== 400 || Boolean(junkUser));

  const squat = await User.findOne({ email: 'new.pastor@church-b.example' });
  r.step('after the invite of new.pastor@church-b.example, is there an account?',
    `account: ${Boolean(squat)}${squat ? ` (roles: none, created by a team leader in union A)` : ''}`,
    'no account: an invitation does not create one', Boolean(squat));

  const adminB = ctx.as(await ctx.login(u.churchAdminB1x.email));
  const add = await adminB.post('/api/users').send({
    name: 'New Pastor', email: 'new.pastor@church-b.example',
    churchAssignments: [{ church: String(o.churchB1x._id), role: String(ctx.roles.church_viewer._id) }],
  });
  r.step('church admin B1x (other union) then adds their real new pastor',
    `POST /api/users -> HTTP ${add.status} "${add.body.message}"`,
    'HTTP 201: a team leader elsewhere cannot reserve the address', add.status !== 201);

  // A legit invite still lands: someone the leader may add, in the leader's own church.
  const member = await User.create({ name: 'Viewer A1x', email: 'viewer2-a1x@test.invalid', password: ctx.PASSWORD, verified: true,
    churchAssignments: [{ church: o.churchA1x._id, role: ctx.roles.church_viewer._id }] });
  const ok = await invite(member.email);
  const row = (await User.findById(member._id).lean()).teamAssignments.find((a) => String(a.teamId) === String(o.teamA1x._id));
  r.step('team leader A1x invites a church viewer of their own church',
    `${answer(ok)}; pending row on their account: ${row?.status}`,
    'HTTP 200 and a pending row', ok.status !== 200 || row?.status !== 'pending');
});
