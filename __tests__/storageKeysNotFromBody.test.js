const express = require('express');
const request = require('supertest');

// PUT /api/admin/services/:id assigned `gallery` and `primaryImage` wholesale from
// the body, storage keys included, and POST /api/admin/services stored the whole
// body. Another branch's keys are public (GET /api/services/:id/images), so a church
// admin put one in a gallery of their own and removed the entry, and the photo left
// the bucket. Images reach a service through the banner and gallery routes only.
//
// Which body fields hold a storage key is a judgement about the schema no rule can
// see. The removal half is acs/release-owned-images and releaseImage.test.js.

jest.mock('../middleware/auth', () => ({
  authenticateToken: (req, res, next) => {
    req.user = { _id: 'church-admin' };
    next();
  },
}));

// Who may edit the service is serviceAuth's question, covered by its own tests.
jest.mock('../middleware/serviceAuth', () => ({
  ...jest.requireActual('../middleware/serviceAuth'),
  requireServicePermission: () => (req, res, next) => next(),
}));

jest.mock('../models/Service', () => require('./helpers/fakeModel').fakeModel());

const Service = require('../models/Service');
const router = require('../routes/admin-services');

const app = express();
app.use(express.json());
app.use('/api/admin/services', router);

const SERVICE_ID = 'a00000000000000000000001';
const FOREIGN = 'services/a00000000000000000000002/gallery/their-photo.webp';
const planted = {
  gallery: [{ url: 'https://bucket.invalid/x.webp', key: FOREIGN }],
  primaryImage: { url: 'https://bucket.invalid/x.webp', key: FOREIGN },
};

beforeEach(() => {
  Service.reset([{ _id: SERVICE_ID, name: 'Pantry', teamId: 'team-1', gallery: [] }]);
});

it('PUT /:id changes the fields it should and no storage key', async () => {
  const res = await request(app)
    .put(`/api/admin/services/${SERVICE_ID}`)
    .send({ name: 'Food pantry', ...planted });

  const stored = Service.docs.find((s) => s._id === SERVICE_ID);
  expect(res.status).toBe(200);
  expect(stored.name).toBe('Food pantry');
  expect(stored.gallery).toEqual([]);
  expect(stored.primaryImage).toBeUndefined();
});

it('POST / creates the service without the storage keys it was sent', async () => {
  const res = await request(app)
    .post('/api/admin/services')
    .send({ name: 'Soup kitchen', teamId: 'team-1', type: 'food', ...planted });

  const stored = Service.docs.find((s) => s.name === 'Soup kitchen');
  expect(res.status).toBe(201);
  expect(stored.gallery).toBeUndefined();
  expect(stored.primaryImage).toBeUndefined();
});
