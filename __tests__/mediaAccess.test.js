// The banner routes put whatever media file the body named on a team, church,
// conference or service, so a team leader put another union's library file on
// their own team. findUsableMedia is the one rule they now share: the caller's
// own files, or any for a super admin, as GET /api/media/:id decides.

jest.mock('../models/MediaFile', () => require('./helpers/fakeModel').fakeModel());

const MediaFile = require('../models/MediaFile');
const { findUsableMedia } = require('../services/mediaAccess');

const leader = { _id: 'leader-a1x', isSuperAdmin: false };
const superAdmin = { _id: 'super', isSuperAdmin: true };

beforeEach(() => {
  MediaFile.reset([
    { _id: 'own', uploadedBy: 'leader-a1x', isActive: true, key: 'media/a1x/own.jpg' },
    { _id: 'theirs', uploadedBy: 'church-admin-b1x', isActive: true, key: 'media/b1x/hall.jpg' },
    { _id: 'gone', uploadedBy: 'leader-a1x', isActive: false, key: 'media/a1x/gone.jpg' },
  ]);
});

it('gives a caller their own file', async () => {
  const { mediaFile } = await findUsableMedia(leader, 'own');
  expect(mediaFile.key).toBe('media/a1x/own.jpg');
});

it("refuses someone else's file", async () => {
  expect(await findUsableMedia(leader, 'theirs')).toEqual({
    status: 403,
    message: 'You can only use media files you uploaded',
  });
});

it('gives a super admin any file', async () => {
  const { mediaFile } = await findUsableMedia(superAdmin, 'theirs');
  expect(mediaFile.key).toBe('media/b1x/hall.jpg');
});

it('finds no file that was taken out of the library', async () => {
  expect((await findUsableMedia(leader, 'gone')).status).toBe(404);
});
