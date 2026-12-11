const { run } = require('./_harness');
// A malformed id once reached findById and answered 500; it names nobody, so it is refused.
run('21 a malformed user id is refused, not a crash', async (ctx, r) => {
  const api = ctx.as(await ctx.login(ctx.users.churchAdminA1x.email));
  for (const [verb, path] of [
    ['get', '/api/users/not-an-id'],
    ['delete', '/api/users/not-an-id'],
    ['put', '/api/users/not-an-id'],
  ]) {
    const res = await api[verb](path).send({ name: 'x' });
    r.step(`church admin ${verb.toUpperCase()} ${path}`, `HTTP ${res.status}`, 'HTTP 403 or 404',
      res.status >= 500);
  }
});
