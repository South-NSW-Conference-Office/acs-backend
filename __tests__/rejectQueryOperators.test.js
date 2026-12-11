const request = require('supertest');

// Anyone could set the password of an invited admin without the emailed token:
// POST /api/auth/verify-email-and-set-password with {"token": {"$ne": null}}
// passed the object into User.findOne, which matched the first pending invitation.
// The form-encoded token[$gt]= did the same on /api/auth/verify-email.
//
// app.js now refuses any body or query key that starts with "$" before a route
// runs. These requests go through the real app. None reaches the database: the
// refusal comes first.

const app = require('../app');

const REFUSED = 'Invalid request: field names may not start with "$"';

describe('a "$" key in the request never reaches a route', () => {
  it('refuses an operator object in a JSON body', async () => {
    const res = await request(app)
      .post('/api/auth/verify-email-and-set-password')
      .send({ token: { $ne: null }, password: 'Attacker!Owns#This2026' });

    expect(res.status).toBe(400);
    expect(res.body.message).toBe(REFUSED);
  });

  it('refuses an operator in a form-encoded body', async () => {
    const res = await request(app)
      .post('/api/auth/verify-email')
      .type('form')
      .send('token[$gt]=');

    expect(res.status).toBe(400);
    expect(res.body.message).toBe(REFUSED);
  });

  it('refuses an operator nested deep in the body', async () => {
    const res = await request(app)
      .post('/api/auth/signin')
      .send({ email: 'a@test.invalid', password: { deep: [{ $gt: '' }] } });

    expect(res.status).toBe(400);
    expect(res.body.message).toBe(REFUSED);
  });

  it('refuses an operator in the query string, before sign-in is checked', async () => {
    const res = await request(app).get('/api/users?search[$ne]=x');

    expect(res.status).toBe(400);
    expect(res.body.message).toBe(REFUSED);
  });

  it('lets an ordinary request through to its route', async () => {
    const res = await request(app)
      .post('/api/auth/signin')
      .send({ email: 'not-an-email', password: 'whatever' });

    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Validation failed');
  });
});
