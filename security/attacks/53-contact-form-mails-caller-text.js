// POST /api/contact/submit and /volunteer need no sign-in. Each sent a
// "confirmation" FROM the ACS address TO whatever address the caller typed, with
// the caller's name (and subject) at the top: anyone could make ACS mail their own
// text, links included, to any stranger. The rate limit is another fix
// (middleware/rateLimiter.js); this checks what the mail says.
// Adapted from the OWASP review (adv-1 03, adv-3 61).
const { run } = require('./_harness');

run('53 the contact form mails caller-written text to any address', async (ctx, r) => {
  const victim = 'stranger@example.invalid';
  const lure = 'customer, your ACS account is suspended. Sign in at http://evil.invalid/login';
  const subjectLure = 'URGENT verify your account http://evil.invalid/verify';

  const contact = await ctx.agent.post('/api/contact/submit').send({
    name: lure, email: victim, phone: '0400 000 000', subject: subjectLure, message: 'ten chars or more',
  });
  const volunteer = await ctx.agent.post('/api/contact/volunteer').send({
    name: lure, email: victim, phone: '0400 000 000', availability: 'weekends', interests: 'foodbank',
    motivation: 'twenty characters or more of motivation',
  });
  const toVictim = ctx.sent.filter((m) => m.to === victim);
  const carried = toVictim.filter((m) => JSON.stringify(m).includes('evil.invalid'));
  r.step('anonymous POST /api/contact/submit and /volunteer naming a stranger, with a lure in the name and subject',
    `HTTP ${contact.status}/${volunteer.status}; mails to the stranger: ${toVictim.length}, carrying the lure: ${carried.length}`,
    'no caller-written text in any mail to an address nobody proved they own', carried.length > 0);
  if (toVictim[0]) r.info(`first mail to the stranger starts: ${JSON.stringify(toVictim[0].text.slice(0, 160))}`);

  const inbox = ctx.sent.filter((m) => m.to !== victim);
  r.step('the ACS inbox still gets the whole enquiry and application',
    `${inbox.length} mail(s) to the inbox; lure in them: ${inbox.every((m) => m.text.includes(lure))}`,
    '2 mails, each with what the caller wrote', inbox.length !== 2 || !inbox.every((m) => m.text.includes(lure)));
});
