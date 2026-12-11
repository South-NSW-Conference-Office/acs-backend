// authorizeWithTeam authorises against the X-Team-Id HEADER, the handler acts on
// the :teamId in the URL. Send your own team in the header, someone else's in the URL.
const { run } = require('./_harness');
run('08 authorizeWithTeam: X-Team-Id header overrides the :teamId being acted on', async (ctx, r) => {
  const { Team } = ctx.models;
  const t = await ctx.login(ctx.users.teamLeaderA1x.email);
  const mine = ctx.orgs.teamA1x._id.toString();
  const theirs = ctx.orgs.teamB1x._id.toString(); // other union
  await ctx.models.User.updateOne({ _id: ctx.users.churchAdminB1x._id },
    { $push: { teamAssignments: { teamId: theirs, role: 'leader', status: 'active' } } });
  await Team.updateOne({ _id: theirs }, { $set: { banner: { url: 'https://img.invalid/b.jpg', key: null, alt: 'banner' } } });

  const plain = await ctx.as(t).get(`/api/teams/${theirs}/members`);
  r.step('control: team A1x leader GETs members of team B1x (other union)', `HTTP ${plain.status}`, 'HTTP 403', plain.status !== 403);

  const read = await ctx.as(t).get(`/api/teams/${theirs}/members`).set('X-Team-Id', mine);
  r.step('same request plus header X-Team-Id: <own team>',
    `HTTP ${read.status} members=${JSON.stringify((read.body.data || []).map((m) => m.email))}`,
    'HTTP 403', read.status === 200);

  const del = await ctx.as(t).delete(`/api/teams/${theirs}/banner`).set('X-Team-Id', mine);
  const after = await Team.findById(theirs);
  r.step('DELETE /api/teams/<team B1x>/banner with X-Team-Id: <own team>',
    `HTTP ${del.status} "${del.body.message}"; stored banner.url=${after.banner?.url}`,
    'HTTP 403; banner untouched', del.status === 200);

  const member = await ctx.login(ctx.users.teamMemberA1x.email);
  const read2 = await ctx.as(member).get(`/api/teams/${theirs}/members`).set('X-Team-Id', mine);
  r.step('a plain team MEMBER does the same read',
    `HTTP ${read2.status} members=${JSON.stringify((read2.body.data || []).map((m) => m.email))}`, 'HTTP 403', read2.status === 200);
});
