const express = require('express');
const request = require('supertest');

// The audit log was not mounted on the users, roles and assignments routes, so
// creating an admin, deleting a user or writing a role left no entry. The entries
// it did write took the address from the first X-Forwarded-For value as typed, so
// the caller chose the IP the audit trail showed. The address is req.ip: Express
// reads the header only as far as app.js's 'trust proxy' allows.
//
// Each request below is refused before any database call; a refused write is
// audited too.

jest.mock('../middleware/auth', () => ({
  ...jest.requireActual('../middleware/auth'),
  authenticateToken: (req, res, next) => {
    req.user = { _id: '0123456789abcdef01234567' };
    next();
  },
  authorize: () => (req, res) => res.status(403).json({ success: false, message: 'no' }),
}));

const { AuditLog } = require('../middleware/auditLog');

const saved = [];
jest.spyOn(AuditLog.prototype, 'save').mockImplementation(function save() {
  saved.push(this.toObject());
  return Promise.resolve(this);
});

const appWith = (trustProxy) => {
  const app = express();
  if (trustProxy) app.set('trust proxy', 1);
  app.use(express.json());
  app.use('/api/users', require('../routes/users'));
  app.use('/api/roles', require('../routes/roles'));
  app.use('/api/assignments', require('../routes/assignments'));
  return app;
};

const settle = () => new Promise((done) => setImmediate(done));
const FORGED = '203.0.113.99';

beforeEach(() => {
  saved.length = 0;
});

test.each([
  ['delete a user', (agent) => agent.delete('/api/users/0123456789abcdef01234568')],
  ['give a role', (agent) => agent.post('/api/users/0123456789abcdef01234568/roles').send({})],
  ['create a role', (agent) => agent.post('/api/roles').send({ name: 'desk' })],
  ['assign to a team', (agent) => agent.post('/api/assignments/assign').send({})],
])('a request to %s is audited, with the connection address', async (_what, send) => {
  const res = await send(request(appWith(false))).set('X-Forwarded-For', FORGED);
  await settle();

  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({ method: res.req.method, statusCode: res.status });
  expect(saved[0].ipAddress).not.toBe(FORGED);
  expect(saved[0].ipAddress).toMatch(/127\.0\.0\.1|::1/);
});

test('behind one trusted proxy, the address is the one the proxy saw, not what the caller typed', async () => {
  await request(appWith(true))
    .delete('/api/users/0123456789abcdef01234568')
    .set('X-Forwarded-For', `${FORGED}, 198.51.100.7`);
  await settle();

  expect(saved[0].ipAddress).toBe('198.51.100.7');
});
