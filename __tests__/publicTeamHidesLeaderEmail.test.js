const express = require('express');
const request = require('supertest');

// GET /api/teams/public/:id needs no sign-in, and it sent the team leader's
// personal email to anyone who asked. The public list already sent only the
// leader's name, and the website shows nothing more.

jest.mock('../middleware/auth', () => ({
  authenticateToken: (req, res, next) => next(),
  authorize: () => (req, res, next) => next(),
  authorizeWithTeam: () => (req, res, next) => next(),
}));

jest.mock('../models/Team', () =>
  require('./helpers/fakeModel').fakeModel()
);
jest.mock('../models/User', () =>
  require('./helpers/fakeModel').fakeModel()
);
jest.mock('../models/Church', () =>
  require('./helpers/fakeModel').fakeModel()
);

const Team = require('../models/Team');
const User = require('../models/User');
const Church = require('../models/Church');
const teamRoutes = require('../routes/teams');

const TEAM_ID = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const LEADER_ID = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const CHURCH_ID = 'cccccccccccccccccccccccc';

const app = express();
app.use(express.json());
app.use('/api/teams', teamRoutes);

beforeEach(() => {
  User.reset([
    { _id: LEADER_ID, name: 'Pat Leader', email: 'pat.private@example.com' },
  ]);
  Church.reset([{ _id: CHURCH_ID, name: 'Wodonga' }]);
  Team.reset([
    {
      _id: TEAM_ID,
      name: 'Op Shop',
      isActive: true,
      leaderId: LEADER_ID,
      churchId: CHURCH_ID,
    },
  ]);
  Team.refs = { leaderId: User, churchId: Church };
});

test('the public team page names the leader without their email', async () => {
  const res = await request(app).get(`/api/teams/public/${TEAM_ID}`);

  expect(res.status).toBe(200);
  expect(res.body.data.leaderId.name).toBe('Pat Leader');
  expect(JSON.stringify(res.body)).not.toContain('pat.private@example.com');
});
