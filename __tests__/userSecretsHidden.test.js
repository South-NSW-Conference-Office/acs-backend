// The user endpoints handed out invitation and password-reset tokens. User's
// toJSON dropped only `password`, and userService.createUser answered with
// toObject(), which dropped nothing. An admin who could list or create users got
// the token of every pending invitation, set that person's password and signed
// in as them. The invitation URL, token included, was also written to the log at
// INFO.
//
// Every way a User document leaves the model now drops the secrets.

const User = require('../models/User');
const emailService = require('../services/emailService');
const logger = require('../services/loggerService');

const SECRETS = ['password', 'emailVerificationToken', 'resetPasswordToken'];

function pendingUser() {
  return new User({
    name: 'Pending',
    email: 'pending@test.invalid',
    password: 'not-yet-hashed',
    emailVerificationToken: 'a'.repeat(64),
    emailVerificationExpires: new Date(Date.now() + 3600e3),
    resetPasswordToken: 'b'.repeat(64),
  });
}

describe('a User document never carries its secrets out', () => {
  it.each(['toJSON', 'toObject'])('%s drops them', (method) => {
    const out = pendingUser()[method]();

    for (const field of SECRETS) expect(out).not.toHaveProperty(field);
    expect(out).toMatchObject({ name: 'Pending', email: 'pending@test.invalid' });
  });

  it('JSON.stringify drops them', () => {
    const text = JSON.stringify({ data: pendingUser() });

    expect(text).not.toContain('a'.repeat(64));
    expect(text).not.toContain('b'.repeat(64));
    expect(text).not.toContain('not-yet-hashed');
  });
});

describe('the invitation email', () => {
  afterEach(() => jest.restoreAllMocks());

  it('is logged without its link', async () => {
    const token = 'c'.repeat(64);
    const info = jest.spyOn(logger, 'info').mockImplementation(() => {});
    emailService.transporter = { sendMail: async () => ({ messageId: 'stub' }) };

    await emailService.sendVerificationEmail(
      { name: 'Pending', email: 'pending@test.invalid', passwordSet: false },
      token
    );

    expect(info).toHaveBeenCalled();
    for (const [message, meta] of info.mock.calls) {
      expect(`${message} ${JSON.stringify(meta ?? '')}`).not.toContain(token);
    }
  });
});
