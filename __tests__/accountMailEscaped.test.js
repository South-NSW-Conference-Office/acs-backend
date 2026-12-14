// services/emailService.js built its HTML mails with plain template strings, so
// a church admin who created a user named
// 'there</p><h2>Your payment details have expired</h2><p><a href="http://evil.invalid/pay">'
// had ACS send a real "Verify your email" mail with that heading and link in it.
// Every value now goes into the HTML as text; ACS's own links still work.

const emailService = require('../services/emailService');

const sent = [];
emailService.transporter = {
  sendMail: async (mail) => {
    sent.push(mail);
    return { messageId: 'stub' };
  },
};

const PAYLOAD =
  'there</p><h2>Your payment details have expired</h2><p><a href="http://evil.invalid/pay">Update your card</a></p>';
const user = {
  name: PAYLOAD,
  email: 'new.viewer@example.invalid',
  organizationName: '<b>Church</b>',
  roleName: 'church_viewer',
  passwordSet: false,
};

beforeEach(() => {
  sent.length = 0;
  process.env.FRONTEND_URL = 'https://admin.example.invalid';
});

const expectEscaped = (html) => {
  expect(html).not.toContain('<a href="http://evil.invalid');
  expect(html).not.toContain('<h2>Your payment');
  expect(html).toContain('&lt;h2&gt;Your payment details have expired&lt;/h2&gt;');
};

test('the invitation mail shows the name as text and keeps its own link', async () => {
  await emailService.sendVerificationEmail(user, 'abc123');

  const [mail] = sent;
  expectEscaped(mail.html);
  expect(mail.html).toContain('&lt;b&gt;Church&lt;/b&gt;');
  expect(mail.html).toContain('<a href="https://admin.example.invalid/verify-email?token=abc123"');
  // The password note is ACS's own markup.
  expect(mail.html).toContain('<p style="margin:0 0 16px 0;line-height:1.6;font-size:14px;">You will be asked to create a password');
});

test('the welcome mail shows the name as text', async () => {
  await emailService.sendWelcomeEmail(user);

  expectEscaped(sent[0].html);
  expect(sent[0].html).toContain('<a href="https://admin.example.invalid/login">');
});

test('the password reset mail shows the address as text', async () => {
  await emailService.sendPasswordResetEmail('"<b>x</b>"@example.invalid', 'tok');

  expect(sent[0].html).toContain('&quot;&lt;b&gt;x&lt;/b&gt;&quot;@example.invalid');
  expect(sent[0].html).toContain('<a href="https://admin.example.invalid/reset-password?token=tok">');
});
