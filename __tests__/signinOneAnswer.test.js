const express = require('express');
const request = require('supertest');

// Sign-in told a stranger which emails have an account. An unknown email got
// 401 "User not found or inactive", a wrong password 401 "Incorrect password",
// and an invited account with no password yet 400 "Please complete your account
// setup". Anyone could test a list of emails and learn who works where, and
// which invitations were still open.
//
// Now all three get the same 401 and the same body. The account lock (423 after
// five wrong passwords) is unchanged.

const mockState = { user: null };

jest.mock('../services/emailService', () => ({}));
jest.mock('../services/tokenService', () => ({
  isBlacklisted: jest.fn().mockResolvedValue(false),
}));
jest.mock('../models/User', () => ({
  findOne: () => ({ populate: async () => mockState.user }),
}));

const authRouter = require('../routes/auth');

const app = express();
app.use(express.json());
app.use('/api/auth', authRouter);

const signIn = () =>
  request(app)
    .post('/api/auth/signin')
    .send({ email: 'someone@example.com', password: 'Some!Passw0rd' });

function account(fields = {}) {
  return {
    _id: 'user-1',
    email: 'someone@example.com',
    password: '$2a$12$stored-hash',
    failedLoginAttempts: 0,
    comparePassword: async () => false,
    save: async () => {},
    ...fields,
  };
}

describe('POST /api/auth/signin refusals', () => {
  it('answers an unknown email, an unset password and a wrong password alike', async () => {
    mockState.user = null;
    const unknown = await signIn();

    mockState.user = account({ password: undefined });
    const invited = await signIn();

    mockState.user = account();
    const wrong = await signIn();

    for (const res of [unknown, invited, wrong]) {
      expect(res.status).toBe(401);
      expect(res.body).toEqual({
        success: false,
        message:
          'Invalid email or password. If you were invited, use the link in your invitation email.',
      });
    }
  });

  it('still counts wrong passwords towards the lock', async () => {
    const user = account({ failedLoginAttempts: 4 });
    mockState.user = user;

    const res = await signIn();

    expect(res.status).toBe(401);
    expect(user.failedLoginAttempts).toBe(5);
    expect(user.lockUntil).toBeInstanceOf(Date);
  });

  it('still answers 423 while the account is locked', async () => {
    mockState.user = account({ lockUntil: new Date(Date.now() + 60000) });

    const res = await signIn();

    expect(res.status).toBe(423);
  });
});
