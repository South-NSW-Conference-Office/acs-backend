const express = require('express');
const request = require('supertest');

// Resetting a password left every session token already issued working for its
// full 24 hours. Someone who had stolen a token kept it after the victim reset
// their password, and tokenService.revokeAllUserTokens() was an empty TODO.
//
// User now records passwordChangedAt whenever the password is set or changed,
// and authenticateToken refuses a token issued before it. JWT `iat` has whole
// seconds only, so a token also carries the millisecond it was issued: a sign-in
// straight after a reset, in the same second, must keep working.

const mockState = { user: null };

jest.mock('../models/User', () => ({
  findById: () => {
    const chain = { populate: () => chain, then: (resolve) => resolve(mockState.user) };
    return chain;
  },
}));

const tokenService = require('../services/tokenService');
const { authenticateToken } = require('../middleware/auth');

jest.spyOn(tokenService, 'isBlacklisted').mockResolvedValue(false);

const app = express();
app.get('/me', authenticateToken, (req, res) => res.json({ id: req.user._id }));

const asUser = (token) => request(app).get('/me').set('Authorization', `Bearer ${token}`);

function signIn(passwordChangedAt) {
  mockState.user = {
    _id: 'u1',
    email: 'u1@test.invalid',
    isActive: true,
    ...(passwordChangedAt ? { passwordChangedAt } : {}),
  };
  return tokenService.generateSingleToken(mockState.user);
}

describe('a password change ends the sessions started before it', () => {
  it('refuses a token issued before the password changed', async () => {
    const stolen = signIn();
    mockState.user.passwordChangedAt = new Date(Date.now() + 5);
    await new Promise((resolve) => setTimeout(resolve, 10));

    const res = await asUser(stolen);

    expect(res.status).toBe(401);
  });

  it('accepts a token issued just after the change, within the same second', async () => {
    const changedAt = new Date();
    const fresh = signIn(changedAt);

    const res = await asUser(fresh);

    expect(res.status).toBe(200);
  });

  it('leaves users who never changed their password alone', async () => {
    const res = await asUser(signIn());

    expect(res.status).toBe(200);
  });
});
