// An expired grant still counted for the user routes: canAccessUser built the
// caller's reach with getUserConferenceAccess, which ignores expiresAt. Found by
// the hierarchy review (fix/auth-hierarchy-scope); the user routes now ask
// authorizationService.canActOnUser, which counts live assignments only.
const { run } = require('./_harness');
run('19 a conference admin whose assignment expired still reads and deletes users', async (ctx, r) => {
  const { User } = ctx.models;
  const { churchAdminA1x, churchViewerA1x, confAdminA1 } = ctx.users;

  const expired = await User.create({
    name: 'Expired Conf Admin A1', email: 'expired-a1@test.invalid', password: ctx.PASSWORD, verified: true,
    conferenceAssignments: [{ conference: ctx.orgs.confA1._id, role: ctx.roles.conference_admin._id, expiresAt: new Date(Date.now() - 30 * 24 * 3600e3) }],
  });
  const ex = ctx.as(await ctx.login(expired.email));

  const read = await ex.get(`/api/users/${churchAdminA1x._id}`);
  r.step('expired conference admin GETs a church admin of that conference',
    `HTTP ${read.status} ${read.body?.data?.email ?? read.body?.message ?? ''}`,
    'HTTP 403', read.status === 200);

  const del = await ex.delete(`/api/users/${churchViewerA1x._id}`);
  const still = await User.exists({ _id: churchViewerA1x._id });
  r.step('expired conference admin DELETEs a church viewer of that conference',
    `HTTP ${del.status} "${del.body?.message}"; still in DB: ${Boolean(still)}`,
    'HTTP 403, user kept', !still);

  // Control: the same reads with a live assignment still work.
  const live = ctx.as(await ctx.login(confAdminA1.email));
  const liveRead = await live.get(`/api/users/${churchAdminA1x._id}`);
  r.step('control: live conference admin GETs the same church admin',
    `HTTP ${liveRead.status}`, 'HTTP 200', liveRead.status !== 200);
});
