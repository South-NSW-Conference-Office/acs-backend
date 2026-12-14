// OWASP A07 / A04, review of 2026-12-14. POST /api/auth/forgot-password gave the
// same words for every email, but only a real account waited for the reset
// token to be saved and the mail to be sent before the answer. With a mail
// server that takes 300 ms, a real account answered in about 300 ms and an
// unknown one in about 4 ms, so the timing told a stranger who has an account.
//
// Required: the same answer at the same moment for every email; the mail goes
// out after the answer.
const { run } = require('./_harness');

run('42 forgot-password response time tells who has an account', async (ctx, r) => {
  const sent = ctx.sent;
  const emailService = require('../../services/emailService');
  emailService.transporter = {
    sendMail: async (mail) => {
      await new Promise((done) => setTimeout(done, 300));
      sent.push(mail);
      return { messageId: 'stub' };
    },
  };
  const time = async (email) => {
    const start = process.hrtime.bigint();
    const res = await ctx.agent.post('/api/auth/forgot-password').send({ email });
    return { ms: Number(process.hrtime.bigint() - start) / 1e6, status: res.status, body: JSON.stringify(res.body) };
  };

  const known = [];
  const unknown = [];
  for (let round = 0; round < 4; round++) {
    for (const user of Object.values(ctx.users)) known.push(await time(user.email));
    for (let i = 0; i < 11; i++) unknown.push(await time(`ghost${round}-${i}@test.invalid`));
  }
  const median = (list) => list.map((x) => x.ms).sort((a, b) => a - b)[Math.floor(list.length / 2)].toFixed(1);
  const minKnown = Math.min(...known.map((x) => x.ms));
  const maxUnknown = Math.max(...unknown.map((x) => x.ms));
  r.info(`answers identical: ${known.every((x) => x.body === unknown[0].body)} (${known[0].status} ${known[0].body})`);
  r.step(`${known.length} requests for real accounts vs ${unknown.length} for unknown emails, mail server stubbed at 300 ms`,
    `real median ${median(known)} ms (fastest ${minKnown.toFixed(1)}) | unknown median ${median(unknown)} ms (slowest ${maxUnknown.toFixed(1)})`,
    'the same times for both: every real account slower than every unknown email gives it away',
    minKnown > maxUnknown);

  const mail = await ctx.mailTo(ctx.users.confAdminA1.email);
  r.step('the reset mail still reaches a real account', mail ? `sent: "${mail.subject}"` : 'no mail',
    'a reset mail, sent after the answer', !mail);
});
