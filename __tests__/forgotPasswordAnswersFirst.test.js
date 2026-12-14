const express = require('express');
const request = require('supertest');

// POST /api/auth/forgot-password gave the same words for every email, but only a
// real account waited for the reset token to be saved and the mail to be sent
// before the answer. With a 300 ms mail server a real account answered in about
// 300 ms and an unknown email in about 4 ms, so the timing told a stranger who
// has an account.
//
// What must hold: the answer does not wait for the account or the mail, and is
// the same for every email. The mail still goes out, to the stored address.

const mockState = { user: null, mailed: [], release: null };

jest.mock('../services/emailService', () => ({
  sendPasswordResetEmail: (to) => {
    mockState.mailed.push(to);
    return new Promise((done) => {
      mockState.release = done;
    });
  },
}));
jest.mock('../services/tokenService', () => ({}));
jest.mock('../models/User', () => ({
  findOne: async () => mockState.user,
}));

const authRouter = require('../routes/auth');

const app = express();
app.use(express.json());
app.use('/api/auth', authRouter);

// A reply that waits for the mail never comes while the mail hangs.
const forgot = (email) => request(app).post('/api/auth/forgot-password').timeout(2000).send({ email });

afterEach(() => mockState.release?.());

describe('POST /api/auth/forgot-password', () => {
  it('answers a real account before its mail is sent, as it answers an unknown email', async () => {
    mockState.user = null;
    const unknown = await forgot('nobody@example.org');

    mockState.user = { email: 'first.last@gmail.com', save: async () => {} };
    const real = await forgot('First.Last@gmail.com');

    expect(real.status).toBe(200);
    expect([real.status, real.body]).toEqual([unknown.status, unknown.body]);
    await new Promise((done) => setImmediate(done));
    expect(mockState.mailed).toEqual(['first.last@gmail.com']);
  });
});
