// Create routes check the caller's LEVEL only, never WHERE the new thing goes.
const { run } = require('./_harness');
run('06 conference admin creates a church inside another conference / another union', async (ctx, r) => {
  const { Church } = ctx.models;
  const t = await ctx.login(ctx.users.confAdminA1.email);
  const api = ctx.as(t);

  const own = await api.post('/api/churches').send({ name: 'Legit church', conferenceId: ctx.orgs.confA1._id.toString() });
  r.step('control: conference A1 admin creates a church in conference A1', `HTTP ${own.status}`, 'HTTP 201', own.status !== 201);

  const sibling = await api.post('/api/churches').send({ name: 'Planted in A2', conferenceId: ctx.orgs.confA2._id.toString() });
  r.step('conference A1 admin creates a church in conference A2 (same union, not theirs)',
    `HTTP ${sibling.status} "${sibling.body.message}"`, 'HTTP 403', sibling.status === 201);

  const foreign = await api.post('/api/churches').send({ name: 'Planted in B1', conferenceId: ctx.orgs.confB1._id.toString() });
  const stored = await Church.findOne({ name: 'Planted in B1' });
  r.step('conference A1 admin creates a church in conference B1 (another union)',
    `HTTP ${foreign.status}; stored under path ${stored?.hierarchyPath}`, 'HTTP 403', foreign.status === 201);

  const all = await api.get('/api/churches?limit=100');
  const names = (all.body.data || all.body.churches || []).map((c) => c.name);
  r.step('conference A1 admin: GET /api/churches', `returns ${names.length} churches: ${names.join(' | ')}`,
    'only churches of conference A1', names.some((n) => /B1x|A2x/.test(n)));
});
