const express = require('express');
const request = require('supertest');

// Sign-in guessing was limited by a per-account lock in routes/auth.js: 423 after
// five wrong passwords. Only a real account could answer 423, so it told a
// stranger who has an account; anyone could lock an admin out; and the count was
// read, increased and saved per request, so 40 guesses sent at once were all
// checked. The limiter keyed on the address as typed, so Gmail spellings of one
// account were 40 keys.
//
// Now the limiter alone limits guessing. It counts failed attempts only, keys the
// same whether or not the account exists, and counts before the route runs:
// 10 per client address and email, 20 per email. A completed reset clears both.
// These run the real limiters in front of a route that refuses every password.

const { applyRateLimiters, clearSigninLimits } = require('../middleware/rateLimiter');

const app = express();
app.set('trust proxy', true);
app.use(express.json());
applyRateLimiters(app);
let reached = 0;
// Answers what the test asks: 401 for a wrong password, 200 for the right one.
app.post('/api/auth/signin', (req, res) => {
  reached++;
  res.status(req.body.answer).json({});
});

const signIn = (email, from = '192.0.2.1', answer = 401) =>
  request(app).post('/api/auth/signin').set('X-Forwarded-For', from).send({ email, answer });

describe('sign-in limits', () => {
  it('counts Gmail spellings of one address as one email', async () => {
    const spellings = ['first.last@gmail.com', 'firstlast@gmail.com', 'First.Last+x@googlemail.com', 'f.irstlast+y@gmail.com'];
    const seen = [];
    for (let i = 0; i < 11; i++) seen.push((await signIn(spellings[i % spellings.length])).status);

    expect(seen.slice(0, 10)).toEqual(Array(10).fill(401));
    expect(seen[10]).toBe(429);
  });

  it('lets at most 10 of 40 guesses sent at once reach the password check', async () => {
    reached = 0;
    const all = await Promise.all(
      Array.from({ length: 40 }, (_, i) => signIn(`burst.target+${i}@gmail.com`, '192.0.2.2', i === 39 ? 200 : 401))
    );

    expect(reached).toBe(10);
    expect(all[39].status).toBe(429);
  });

  it('caps one email at 20 failures, however many addresses the guesses come from', async () => {
    const seen = [];
    for (const from of ['198.51.100.1', '198.51.100.2', '198.51.100.3']) {
      for (let i = 0; i < 7; i++) seen.push((await signIn('spread@example.org', from)).status);
    }

    expect(seen.slice(0, 20)).toEqual(Array(20).fill(401));
    expect(seen[20]).toBe(429);
  });

  it('a completed password reset lets the email sign in again', async () => {
    for (let i = 0; i < 20; i++) await signIn('locked.out@example.org', `198.51.100.${10 + i}`);
    expect((await signIn('locked.out@example.org', '203.0.113.5', 200)).status).toBe(429);

    await clearSigninLimits({ ip: '203.0.113.5' }, 'Locked.Out@example.org');

    expect((await signIn('locked.out@example.org', '203.0.113.5', 200)).status).toBe(200);
  });
});
