const { run } = require('./_harness');
run('13 sign-in answers differently for unknown / known / not-yet-set-up accounts', async (ctx, r) => {
  await ctx.models.User.create({ name: 'Invited', email: 'invited@test.invalid', verified: false });
  const unknown = await ctx.agent.post('/api/auth/signin').send({ email: 'ghost@test.invalid', password: 'wrong-password' });
  const known = await ctx.agent.post('/api/auth/signin').send({ email: ctx.users.superAdmin.email, password: 'wrong-password' });
  const invited = await ctx.agent.post('/api/auth/signin').send({ email: 'invited@test.invalid', password: 'wrong-password' });
  const same = JSON.stringify(unknown.body) === JSON.stringify(known.body) && unknown.status === known.status;
  r.step('wrong password: unknown email vs existing admin',
    `unknown -> ${unknown.status} ${JSON.stringify(unknown.body)} | existing -> ${known.status} ${JSON.stringify(known.body)}`,
    'identical responses', !same);
  r.step('invited account that has no password yet',
    `${invited.status} ${JSON.stringify(invited.body)}`, 'same generic 401 as an unknown email',
    invited.status !== unknown.status);
});
