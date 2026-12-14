// GET /api/teams/public and /api/teams/public/:id need no sign-in. The list
// filtered on isActive only, and the single read on nothing: a team set to
// private (settings.visibility "private", settings.isPubliclyVisible false) was
// listed with its description, its whole document was served by id, and a
// deleted (isActive false) team still answered 200.
// Adapted from the OWASP review (adv-1 04).
const { run } = require('./_harness');

// What the public site's team pages read (frontend TeamCard, Teams, TeamDetails).
const PUBLIC_FIELDS = ['_id', 'id', 'name', 'description', 'category', 'churchId', 'leaderId', 'location', 'memberCount', 'banner', 'profilePhoto', 'tags', 'metadata', 'isActive', 'createdAt'];

run('52 teams marked private, and deleted teams, are served to the public', async (ctx, r) => {
  const { Team } = ctx.models;
  const { orgs: o } = ctx;
  await Team.updateOne({ _id: o.teamB1x._id }, {
    $set: { 'settings.visibility': 'private', 'settings.isPubliclyVisible': false, description: 'Confidential: safe-house roster' },
  });
  await Team.updateOne({ _id: o.teamA1y._id }, { $set: { 'settings.isPubliclyVisible': false } });

  const list = await ctx.agent.get('/api/teams/public');
  const names = (list.body.data || []).map((t) => t.name);
  r.step('anonymous GET /api/teams/public; team B1x is private, team A1y is hidden from the website',
    `HTTP ${list.status}; teams: ${names.join(', ')}`,
    'only Team A1x', names.includes('Team B1x') || names.includes('Team A1y'));

  const one = await ctx.agent.get(`/api/teams/public/${o.teamB1x._id}`);
  r.step('anonymous GET /api/teams/public/<private team>',
    `HTTP ${one.status} name=${JSON.stringify(one.body.data?.name)} description=${JSON.stringify(one.body.data?.description)}`,
    'HTTP 404', one.status !== 404);

  await Team.updateOne({ _id: o.teamB1x._id }, { $set: { isActive: false, 'settings.visibility': 'public', 'settings.isPubliclyVisible': true } });
  const gone = await ctx.agent.get(`/api/teams/public/${o.teamB1x._id}`);
  r.step('the same team after it was deleted (isActive false), visibility back to public',
    `HTTP ${gone.status} name=${JSON.stringify(gone.body.data?.name)}`, 'HTTP 404', gone.status !== 404);

  const open = await ctx.agent.get(`/api/teams/public/${o.teamA1x._id}`);
  const extra = Object.keys(open.body.data || {}).filter((key) => !PUBLIC_FIELDS.includes(key));
  r.step('anonymous GET /api/teams/public/<public team>: fields beyond what the public page shows',
    `HTTP ${open.status}; extra fields: ${extra.join(', ') || 'none'}`,
    'HTTP 200 and none (no hierarchyPath, settings, createdBy, serviceIds ...)', open.status !== 200 || extra.length > 0);
});
