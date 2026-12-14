const express = require('express');
const request = require('supertest');

// GET /api/teams/public and /api/teams/public/:id need no sign-in. The list
// filtered on isActive only and the single read on nothing: a team set to private
// was listed with its description, served whole by id, and a deleted team still
// answered 200. Only a team that is switched on and set to show on the website is
// public, and only with the fields the public pages show.

jest.mock('../middleware/auth', () => ({
  authenticateToken: (req, res, next) => next(),
  authorize: () => (req, res, next) => next(),
  authorizeWithTeam: () => (req, res, next) => next(),
}));
jest.mock('../models/Team', () => require('./helpers/fakeModel').fakeModel());
jest.mock('../models/User', () => require('./helpers/fakeModel').fakeModel());
jest.mock('../models/Church', () => require('./helpers/fakeModel').fakeModel());

const Team = require('../models/Team');
const User = require('../models/User');
const Church = require('../models/Church');
const teamRoutes = require('../routes/teams');

const app = express();
app.use(express.json());
app.use('/api/teams', teamRoutes);

const CHURCH = 'cccccccccccccccccccccccc';
const LEADER = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const id = (n) => `aaaaaaaaaaaaaaaaaaaaaaa${n}`;
const team = (n, name, extra) => ({
  _id: id(n),
  name,
  churchId: CHURCH,
  leaderId: LEADER,
  isActive: true,
  hierarchyPath: `u/c/${CHURCH}/team_${id(n)}`,
  createdBy: LEADER,
  serviceIds: ['dddddddddddddddddddddddd'],
  banner: { url: 'https://bucket.invalid/b.webp', key: 'teams/b.webp', alt: 'Banner' },
  metadata: { focus: ['food'], meetingSchedule: 'Tuesdays', customFields: { roster: 'private notes' } },
  ...extra,
});

beforeEach(() => {
  User.reset([{ _id: LEADER, name: 'Pat Leader', email: 'pat@example.invalid' }]);
  Church.reset([{ _id: CHURCH, name: 'Wodonga' }]);
  Team.reset([
    team(1, 'Open', { settings: { visibility: 'public', isPubliclyVisible: true } }),
    // Stored before settings existed: the schema's defaults make it public.
    team(2, 'Legacy'),
    team(3, 'Private', { settings: { visibility: 'private', isPubliclyVisible: false }, description: 'Safe-house roster' }),
    team(4, 'Church only', { settings: { visibility: 'church', isPubliclyVisible: true } }),
    team(5, 'Hidden', { settings: { visibility: 'public', isPubliclyVisible: false } }),
    team(6, 'Deleted', { isActive: false, settings: { visibility: 'public', isPubliclyVisible: true } }),
  ]);
  Team.refs = { leaderId: User, churchId: Church };
});

test('the public list shows only active teams set to show on the website', async () => {
  const res = await request(app).get('/api/teams/public');

  expect(res.status).toBe(200);
  expect(res.body.data.map((t) => t.name).sort()).toEqual(['Legacy', 'Open']);
});

test.each([
  ['private', 3],
  ['visible to its church only', 4],
  ['hidden from the website', 5],
  ['deleted', 6],
])('a team that is %s is not found by id', async (_state, n) => {
  const res = await request(app).get(`/api/teams/public/${id(n)}`);

  expect(res.status).toBe(404);
  expect(JSON.stringify(res.body)).not.toContain('Safe-house');
});

test('a public team is served with the fields the public pages show, nothing more', async () => {
  const res = await request(app).get(`/api/teams/public/${id(1)}`);

  expect(res.status).toBe(200);
  const data = res.body.data;
  expect(data).toMatchObject({
    name: 'Open',
    isActive: true,
    banner: { url: 'https://bucket.invalid/b.webp', alt: 'Banner' },
    metadata: { focus: ['food'], meetingSchedule: 'Tuesdays' },
    leaderId: { name: 'Pat Leader' },
  });
  for (const hidden of ['hierarchyPath', 'settings', 'createdBy', 'serviceIds']) {
    expect(data).not.toHaveProperty(hidden);
  }
  expect(data.banner).not.toHaveProperty('key');
  expect(data.metadata).not.toHaveProperty('customFields');
});
