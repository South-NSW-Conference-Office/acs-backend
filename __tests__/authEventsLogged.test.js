const express = require('express');
const request = require('supertest');

// A failed sign-in, a rate-limited attempt, a password-reset request and a
// completed reset left nothing that named the account and the client address:
// the request log held only "POST /signin - 401". Nobody could tell who was being
// guessed at, from where, or who reset whose password.
//
// What must hold: each writes a WARN log line with the email (as stored) and the
// client address. (The audit-log entry needs a database: attack 44 checks it.)

const mockState = { user: null };

jest.mock('../services/emailService', () => ({ sendPasswordResetEmail: async () => {} }));
jest.mock('../services/tokenService', () => ({}));
jest.mock('../models/User', () => ({
  findOne: () => {
    const found = Promise.resolve(mockState.user);
    found.populate = async () => mockState.user;
    return found;
  },
}));

const logger = require('../services/loggerService');
const { applyRateLimiters } = require('../middleware/rateLimiter');
const authRouter = require('../routes/auth');

const app = express();
app.set('trust proxy', true);
app.use(express.json());
applyRateLimiters(app);
app.use('/api/auth', authRouter);

const FROM = '203.0.113.50';
const post = (url, body) => request(app).post(url).set('X-Forwarded-For', FROM).send(body);

// [message, metadata] of every WARN line written.
const warnings = () =>
  logger.log.mock.calls.filter(([level]) => level === logger.LOG_LEVELS.WARN).map(([, message, metadata]) => [message, metadata]);
const tracesOf = (email) => warnings().filter(([, metadata]) => metadata?.email === email && metadata?.ip === FROM);

beforeEach(() => {
  mockState.user = null;
  jest.spyOn(logger, 'log').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('sign-in and password reset leave a trace', () => {
  it('a failed sign-in, for an unknown email and for an account', async () => {
    await post('/api/auth/signin', { email: 'Nobody@Example.org', password: 'Wrong!Passw0rd1' });
    mockState.user = { _id: 'u1', email: 'someone@example.org', password: 'hash', comparePassword: async () => false };
    await post('/api/auth/signin', { email: 'someone@example.org', password: 'Wrong!Passw0rd1' });

    expect(tracesOf('nobody@example.org')).toHaveLength(1);
    expect(tracesOf('someone@example.org')).toHaveLength(1);
  });

  it('a sign-in the rate limit refuses', async () => {
    for (let i = 0; i < 11; i++) await post('/api/auth/signin', { email: 'guessed@example.org', password: 'Wrong!Passw0rd1' });

    const refused = tracesOf('guessed@example.org').filter(([, metadata]) => metadata.limit === 'signin');
    expect(refused).toHaveLength(1);
  });

  it('a password-reset request and a completed reset', async () => {
    await post('/api/auth/forgot-password', { email: 'Reset.Me@example.org' });
    await new Promise((done) => setImmediate(done));
    mockState.user = { _id: 'u2', email: 'reset.me@example.org', save: async () => {} };
    await post('/api/auth/reset-password', { token: 'a'.repeat(64), password: 'N3w!Passw0rd#2026' });

    expect(tracesOf('reset.me@example.org')).toHaveLength(2);
  });
});
