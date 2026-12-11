// Page content is the public site's: one set for every union, with no union,
// conference or church on it. church_admin holds 'page_content.manage', and the
// admin routes checked only that, so the admin of one church rewrote and
// published the national home page. Changing a page now needs a super admin, or
// page_content.manage held through a union or conference assignment. Every line
// reads [ok] when church admins are refused and the higher admins still edit.
const { run } = require('./_harness');

run('35 church admin rewrites and publishes site-wide page content', async (ctx, r) => {
  const u = ctx.users;
  const sa = ctx.as(await ctx.login(u.superAdmin.email));
  const made = await sa.post('/api/admin/page-content').send({ pageId: 'home', pageName: 'Home', slug: 'home', sections: [] });
  const pub0 = await sa.post('/api/admin/page-content/home/publish').send({});
  r.info(`setup: super admin creates and publishes "home" -> HTTP ${made.status}, ${pub0.status}`);
  const live = async () => (await ctx.agent.get('/api/page-content/home')).body?.page?.pageName;

  const ch = ctx.as(await ctx.login(u.churchAdminB1x.email));
  const writes = [
    ['POST /api/admin/page-content', () => ch.post('/api/admin/page-content').send({ pageId: 'church-made', pageName: 'Church made', slug: 'church-made', sections: [] })],
    ['PUT /api/admin/page-content/home', () => ch.put('/api/admin/page-content/home').send({ pageName: 'Defaced by church B1x', sections: [] })],
    ['POST /api/admin/page-content/home/publish', () => ch.post('/api/admin/page-content/home/publish').send({})],
    ['POST /api/admin/page-content/home/unpublish', () => ch.post('/api/admin/page-content/home/unpublish').send({})],
    ['POST /api/admin/page-content/home/revert/1', () => ch.post('/api/admin/page-content/home/revert/1').send({})],
    ['DELETE /api/admin/page-content/home', () => ch.delete('/api/admin/page-content/home')],
  ];
  for (const [label, call] of writes) {
    const res = await call();
    r.step(`church admin B1x: ${label}`, `HTTP ${res.status}`, 'HTTP 403', res.status !== 403);
  }
  const name = await live();
  r.step('the public GET /api/page-content/home still serves the super admin\'s page', `pageName=${JSON.stringify(name)}`, '"Home"', name !== 'Home');

  // Controls: reading stays with page_content.manage; union and conference admins edit.
  const read = await ch.get('/api/admin/page-content/home');
  r.step('control: church admin B1x still reads the draft', `HTTP ${read.status}`, 'HTTP 200', read.status !== 200);
  for (const [who, user] of [['conference admin B1', u.confAdminB1], ['union admin A', u.unionAdminA]]) {
    const api = ctx.as(await ctx.login(user.email));
    const edit = await api.put('/api/admin/page-content/home').send({ pageName: `Home by ${who}` });
    const pub = await api.post('/api/admin/page-content/home/publish').send({});
    r.step(`control: ${who} edits and publishes "home"`, `HTTP ${edit.status}, ${pub.status}; public pageName=${JSON.stringify(await live())}`,
      'HTTP 200, 200', edit.status !== 200 || pub.status !== 200);
  }
});
