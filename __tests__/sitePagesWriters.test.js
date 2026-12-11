const express = require('express');
const request = require('supertest');

// Page content is the public site's, one set for every union. church_admin holds
// page_content.manage so church admins can read the drafts, and the admin routes
// asked only for that permission, so the admin of one church rewrote and
// published the national home page. Changing a page needs a super admin, or
// page_content.manage held through a union or conference assignment.
//
// The real routes and authorize() run over in-memory models; sign-in is stubbed
// to set the caller.

let mockCaller;

jest.mock('../middleware/auth', () => ({
  ...jest.requireActual('../middleware/auth'),
  authenticateToken: (req, res, next) => {
    req.user = mockCaller;
    next();
  },
}));
jest.mock('../models/PageContent', () => require('./helpers/fakeModel').fakeModel());
jest.mock('../models/PageContentVersion', () => {
  const model = require('./helpers/fakeModel').fakeModel();
  model.createSnapshot = async () => {};
  return model;
});

const PageContent = require('../models/PageContent');

// Roles as authenticateToken populates them.
const role = (name, hierarchyLevel) => ({ _id: `r-${name}`, name, hierarchyLevel, permissions: ['page_content.manage'] });
const person = (assignments, extra = {}) => ({
  _id: `u-${Object.keys(assignments)[0] ?? 'super'}`,
  unionAssignments: [],
  conferenceAssignments: [],
  churchAssignments: [],
  teamAssignments: [],
  ...assignments,
  ...extra,
});
const people = {
  superAdmin: person({}, { isSuperAdmin: true }),
  unionAdmin: person({ unionAssignments: [{ union: { _id: 'uA' }, role: role('union_admin', 0) }] }),
  confAdmin: person({ conferenceAssignments: [{ conference: { _id: 'cA' }, role: role('conference_admin', 1) }] }),
  churchAdmin: person({ churchAssignments: [{ church: { _id: 'chA' }, role: role('church_admin', 2) }] }),
  expiredConfAdmin: person({
    conferenceAssignments: [{ conference: { _id: 'cA' }, role: role('conference_admin', 1), expiresAt: new Date(Date.now() - 1000) }],
    churchAssignments: [{ church: { _id: 'chA' }, role: role('church_admin', 2) }],
  }),
};

const app = express();
app.use(express.json());
app.use('/api/admin/page-content', require('../routes/admin/page-content'));

const as = (who) => {
  mockCaller = people[who];
  return request(app);
};

beforeEach(() => {
  PageContent.reset([{ _id: 'p1', pageId: 'home', pageName: 'Home', status: 'published', version: 1, sections: [] }]);
});

describe('site pages: who changes them', () => {
  it('a church admin reads a page but cannot change, publish or delete it', async () => {
    expect((await as('churchAdmin').get('/api/admin/page-content/home')).status).toBe(200);
    expect((await as('churchAdmin').put('/api/admin/page-content/home').send({ pageName: 'Defaced' })).status).toBe(403);
    expect((await as('churchAdmin').post('/api/admin/page-content/home/publish')).status).toBe(403);
    expect((await as('churchAdmin').post('/api/admin/page-content/home/unpublish')).status).toBe(403);
    expect((await as('churchAdmin').delete('/api/admin/page-content/home')).status).toBe(403);
    expect((await as('churchAdmin').post('/api/admin/page-content').send({ pageId: 'x', pageName: 'X', slug: 'x' })).status).toBe(403);
    expect(PageContent.docs).toEqual([expect.objectContaining({ pageId: 'home', pageName: 'Home', status: 'published' })]);
  });

  it('an expired conference assignment does not lift a church admin', async () => {
    expect((await as('expiredConfAdmin').put('/api/admin/page-content/home').send({ pageName: 'Defaced' })).status).toBe(403);
  });

  it.each(['confAdmin', 'unionAdmin', 'superAdmin'])('a %s changes and publishes a page', async (who) => {
    expect((await as(who).put('/api/admin/page-content/home').send({ pageName: `By ${who}` })).status).toBe(200);
    expect((await as(who).post('/api/admin/page-content/home/publish')).status).toBe(200);
    expect(PageContent.docs[0]).toMatchObject({ pageName: `By ${who}`, status: 'published' });
  });
});
