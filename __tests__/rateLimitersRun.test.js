const request = require('supertest');

// The rate limiters never ran. index.js applied them after require('./app'), and
// app.js had already mounted every route and the catch-all 404, so Express
// answered every request before reaching a limiter. Sign-in, password reset and
// invitation links could be tried without limit.
//
// app.js now mounts them ahead of the routes. These requests go through the real
// app and fail validation, so none touches the database, and a failure counts
// against the limit like a wrong password does.

const app = require('../app');

async function statuses(times, send) {
  const seen = [];
  for (let i = 0; i < times; i++) seen.push((await send()).status);
  return seen;
}

describe('the rate limiters run before the routes', () => {
  it('stops sign-in after 10 failures for one email', async () => {
    const seen = await statuses(11, () =>
      request(app).post('/api/auth/signin').send({ email: 'Not-An-Email', password: 'x' })
    );

    expect(seen.slice(0, 10)).toEqual(Array(10).fill(400));
    expect(seen[10]).toBe(429);
  });

  it('counts sign-in failures per email, so other people can still sign in', async () => {
    const res = await request(app)
      .post('/api/auth/signin')
      .send({ email: 'someone-else', password: 'x' });

    expect(res.status).toBe(400);
    expect(res.headers['ratelimit-limit']).toBe('10');
  });

  it('stops password reset requests after 5 an hour for one email', async () => {
    const seen = await statuses(6, () =>
      request(app).post('/api/auth/forgot-password').send({ email: 'reset-victim' })
    );

    expect(seen.slice(0, 5)).toEqual(Array(5).fill(400));
    expect(seen[5]).toBe(429);
  });

  it('stops retrying one invitation or reset link after 5 failures', async () => {
    const seen = await statuses(6, () =>
      request(app).post('/api/auth/verify-email-and-set-password').send({})
    );

    expect(seen.slice(0, 5)).toEqual(Array(5).fill(400));
    expect(seen[5]).toBe(429);

    const other = await request(app).post('/api/auth/reset-password').send({});
    expect(other.status).toBe(429);
  });

  // Behind the proxies everyone may share one address. A key of the address
  // alone would let five expired links block every invitation in the country.
  it("one link's failures never block another link from the same address", async () => {
    await statuses(6, () =>
      request(app).post('/api/auth/reset-password').send({ token: 'expired-link' })
    );
    const blocked = await request(app)
      .post('/api/auth/reset-password')
      .send({ token: 'expired-link' });
    const someoneElse = await request(app)
      .post('/api/auth/reset-password')
      .send({ token: 'a-different-link' });

    expect(blocked.status).toBe(429);
    expect(someoneElse.status).not.toBe(429);
  });
});
