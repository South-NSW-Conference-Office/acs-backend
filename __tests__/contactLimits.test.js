const express = require('express');
const request = require('supertest');

// POST /api/contact/submit and /volunteer need no sign-in and had no rate limit,
// and each mails the address the caller typed. Anyone made ACS's mail server
// send 60 mails to one stranger. Now: 3 an hour per address mailed (one bucket
// per mailbox), 10 an hour per client address. These run the real limiters in
// front of routes that accept every form.

const { applyRateLimiters } = require('../middleware/rateLimiter');

const app = express();
app.set('trust proxy', true);
app.use(express.json());
applyRateLimiters(app);
app.post('/api/contact/submit', (req, res) => res.json({ success: true }));
app.post('/api/contact/volunteer', (req, res) => res.json({ success: true }));

const send = (path, email, from) =>
  request(app).post(`/api/contact/${path}`).set('X-Forwarded-For', from).send({ email });

describe('contact form limits', () => {
  it('mails one address at most 3 times an hour, from any client address', async () => {
    const seen = [];
    const spellings = ['someone@gmail.com', 'some.one@gmail.com', 'someone+x@googlemail.com', 'SomeOne@gmail.com'];
    for (let i = 0; i < 4; i++) seen.push((await send(i % 2 ? 'volunteer' : 'submit', spellings[i], `198.51.100.${i + 1}`)).status);

    expect(seen).toEqual([200, 200, 200, 429]);
  });

  it('takes at most 10 forms an hour from one client address', async () => {
    const seen = [];
    for (let i = 0; i < 11; i++) seen.push((await send('submit', `person${i}@example.org`, '203.0.113.9')).status);

    expect(seen.slice(0, 10)).toEqual(Array(10).fill(200));
    expect(seen[10]).toBe(429);
  });
});
