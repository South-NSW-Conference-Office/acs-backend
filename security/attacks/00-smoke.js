const { run } = require('./_harness');
run('smoke: harness boots, everybody can sign in', async (ctx, r) => {
  for (const [name, u] of Object.entries(ctx.users)) {
    const t = await ctx.login(u.email);
    const me = await ctx.as(t).get('/api/auth/is-auth-hierarchical');
    r.info(`${name}: is-auth ${me.status} role=${me.body?.data?.role?.name} level=${me.body?.data?.hierarchyLevel} path=${me.body?.data?.hierarchyPath}`);
  }
});
