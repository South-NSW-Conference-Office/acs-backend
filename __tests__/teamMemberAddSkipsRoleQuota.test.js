const express = require('express');
const request = require('supertest');

// Adding anyone to a team failed with 400 "Invalid role specified".
//
// POST /api/teams/:teamId/members ran checkRoleQuota, which reads body.role and
// looks it up as a Role document. A team role is a plain word on the team row
// ('leader', 'coordinator', 'member'); no Role document carries those names (the
// seeded ones are team_leader and team_member), so every add the admin panel
// sends, { userId, role }, was refused. Team roles have no quota to check.
//
// The real route runs over in-memory models; sign-in is stubbed to set the
// caller. Reaching the audit log means the request got past every check.

jest.mock('../middleware/auth', () => ({
  authenticateToken: (req, res, next) => {
    req.user = { _id: 'caller', isSuperAdmin: true };
    next();
  },
  authorize: () => (req, res, next) => next(),
  authorizeWithTeam: () => (req, res, next) => next(),
  requireSuperAdmin: (req, res, next) => next(),
}));
jest.mock('../middleware/auditLog', () => ({
  auditLogMiddleware: (action) => (req, res) => res.status(299).json({ reached: action }),
}));
jest.mock('../models/Role', () => require('./helpers/fakeModel').fakeModel());
jest.mock('../models/Team', () => require('./helpers/fakeModel').fakeModel());

const Role = require('../models/Role');

Role.reset([
  { _id: 'r-tl', name: 'team_leader', quotaLimits: { maxUsers: 1, scope: 'system' } },
  { _id: 'r-tm', name: 'team_member' },
  { _id: 'r-ca', name: 'church_admin' },
]);

const app = express();
app.use(express.json());
app.use('/api/teams', require('../routes/teams'));

const TEAM = 'a'.repeat(24);
const USER = 'b'.repeat(24);

describe('adding a team member does not look the team role up as a Role', () => {
  it.each(['member', 'leader', 'coordinator'])('accepts role %s as the admin panel sends it', async (role) => {
    const res = await request(app).post(`/api/teams/${TEAM}/members`).send({ userId: USER, role });

    expect(res.body).toEqual({ reached: 'team.member.add' });
    expect(res.status).toBe(299);
  });
});
