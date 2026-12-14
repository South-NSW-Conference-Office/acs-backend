// Tokens are only revoked one at a time by /logout. Resetting the password
// (the thing a victim does after a compromise) leaves every issued token valid
// for its full 24 hours. tokenService.revokeAllUserTokens() is an empty TODO.
const { run } = require('./_harness');
run('12 an already-issued session token keeps working after the password is reset', async (ctx, r) => {
  const victim = ctx.users.confAdminA1;
  const stolen = await ctx.login(victim.email); // token an attacker already holds

  await ctx.agent.post('/api/auth/forgot-password').send({ email: victim.email });
  const mail = await ctx.mailTo(victim.email);
  const resetToken = /reset-password\?token=([a-f0-9]+)/.exec(mail.html)[1];
  const newPw = 'Brand!New#Passw0rd2026';
  const reset = await ctx.agent.post('/api/auth/reset-password').send({ token: resetToken, password: newPw });
  r.info(`victim resets password: HTTP ${reset.status} "${reset.body.message}"`);

  const oldPw = await ctx.agent.post('/api/auth/signin').send({ email: victim.email, password: ctx.PASSWORD });
  r.step('control: old password after reset', `HTTP ${oldPw.status}`, 'HTTP 401', oldPw.status !== 401);
  const reuse = await ctx.agent.post('/api/auth/reset-password').send({ token: resetToken, password: 'Another!Passw0rd#2026' });
  r.step('control: reset token used a second time', `HTTP ${reuse.status}`, 'HTTP 400', reuse.status !== 400);

  const still = await ctx.as(stolen).get('/api/auth/is-auth');
  r.step('token issued BEFORE the reset, used after it', `HTTP ${still.status} user=${still.body?.data?.user?.email}`,
    'HTTP 401 (password change revokes existing sessions)', still.status === 200);
  const write = await ctx.as(stolen).post('/api/churches').send({ name: 'Made with a stale token', conferenceId: ctx.orgs.confA1._id.toString() });
  r.step('same stale token performs a write', `HTTP ${write.status}`, 'HTTP 401', write.status === 201);

  const out = await ctx.as(stolen).post('/api/auth/logout');
  const afterLogout = await ctx.as(stolen).get('/api/auth/is-auth');
  r.step('control: after /logout the token is refused', `logout HTTP ${out.status}; is-auth HTTP ${afterLogout.status}`, 'HTTP 401', afterLogout.status !== 401);

  const off = await ctx.login(ctx.users.churchAdminA1y.email);
  await ctx.models.User.updateOne({ _id: ctx.users.churchAdminA1y._id }, { isActive: false });
  const inactive = await ctx.as(off).get('/api/auth/is-auth');
  r.step('control: token of a deactivated user', `HTTP ${inactive.status}`, 'HTTP 401', inactive.status !== 401);
});
