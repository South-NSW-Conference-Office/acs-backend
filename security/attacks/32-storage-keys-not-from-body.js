// PUT /api/admin/services/:id took `gallery` and `primaryImage` wholesale from the
// body, storage keys included, and so did POST /api/admin/services and POST
// /api/churches. Removing a gallery entry then deleted whatever key it named, and
// a banner swap deleted any key the media library did not list. Another branch's
// keys are public (GET /api/services/:id/images needs no sign-in), so a church
// admin deleted another union's photos through a service of their own.
// The S3 client is replaced by a recorder: no bucket is touched.
const { run } = require('./_harness');
run('32 storage keys: never from the body, and removal deletes only the record\'s own uploads', async (ctx, r) => {
  const { users: u, orgs: o } = ctx;
  const Service = require('../../models/Service');
  const ServiceType = require('../../models/ServiceType');
  const MediaFile = require('../../models/MediaFile');
  const Church = require('../../models/Church');
  const storageService = require('../../services/storageService');
  const s3Calls = [];
  storageService.client = { send: async (cmd) => { s3Calls.push({ command: cmd.constructor.name, key: cmd.input?.Key }); return {}; } };
  const deletesDuring = async (fn) => {
    const before = s3Calls.length;
    const res = await fn();
    return { res, keys: s3Calls.slice(before).filter((c) => c.command === 'DeleteObjectCommand').map((c) => c.key) };
  };

  await ServiceType.create({ name: 'Food', value: 'food_pantry', createdBy: u.superAdmin._id });
  const service = (name, teamId, extra = {}) =>
    new Service({ name, teamId, type: 'food_pantry', status: 'active', createdBy: u.superAdmin._id, ...extra }).save();
  const svcB = await service('B1x Pantry', o.teamB1x._id);
  const victimKey = `services/${svcB._id}/gallery/b1x-pantry-volunteers.webp`;
  const victimBanner = `services/${svcB._id}/banner/b1x-pantry-banner.webp`;
  await Service.updateOne({ _id: svcB._id }, {
    $set: {
      gallery: [{ url: `https://bucket.invalid/${victimKey}`, key: victimKey }],
      primaryImage: { url: `https://bucket.invalid/${victimBanner}`, key: victimBanner },
    },
  });
  const svcA = await service('A1x Pantry', o.teamA1x._id);

  const pub = await ctx.agent.get(`/api/services/${svcB._id}/images`);
  r.info(`anonymous GET /api/services/<B1x service>/images -> HTTP ${pub.status}, gallery[0].key=${pub.body.gallery?.[0]?.key}`);

  const a1x = ctx.as(await ctx.login(u.churchAdminA1x.email));
  const direct = await a1x.delete(`/api/services/${svcB._id}/gallery/${(await Service.findById(svcB._id)).gallery[0]._id}`);
  r.step('control: church admin A1x deletes the image on the B1x service directly', `HTTP ${direct.status}`, 'HTTP 403', direct.status !== 403);

  // --- 1. the body never sets a storage key ---
  const plant = await a1x.put(`/api/admin/services/${svcA._id}`)
    .send({ name: 'A1x Pantry', gallery: [{ url: 'https://x.invalid/a.jpg', key: victimKey }], primaryImage: { url: 'https://x.invalid/p.jpg', key: victimBanner } });
  const afterPlant = await Service.findById(svcA._id);
  r.step('church admin A1x: PUT /api/admin/services/<own> with gallery and primaryImage keys of church B1x',
    `HTTP ${plant.status}; stored gallery keys ${JSON.stringify(afterPlant.gallery.map((g) => g.key))}, primaryImage.key=${afterPlant.primaryImage?.key}`,
    'neither key stored', afterPlant.gallery.length > 0 || afterPlant.primaryImage?.key === victimBanner);

  const create = await a1x.post('/api/admin/services').send({
    name: 'Planted Pantry', teamId: String(o.teamA1x._id), type: 'food_pantry',
    gallery: [{ url: 'https://x.invalid/a.jpg', key: victimKey }], primaryImage: { url: 'https://x.invalid/p.jpg', key: victimBanner },
  });
  const createdWithKey = await Service.findOne({ _id: { $ne: svcB._id }, $or: [{ 'gallery.key': victimKey }, { 'primaryImage.key': victimBanner }] });
  r.step('church admin A1x: POST /api/admin/services with gallery and primaryImage keys of church B1x',
    `HTTP ${create.status}; a new service holds a B1x key: ${Boolean(createdWithKey)}`, 'service created without either key',
    create.status !== 201 || Boolean(createdWithKey));

  const conf = ctx.as(await ctx.login(u.confAdminA1.email));
  const church = await conf.post('/api/churches').send({
    name: 'Planted Church', conferenceId: String(o.confA1._id), primaryImage: { url: 'https://x.invalid/p.jpg', key: victimBanner },
  });
  const plantedChurch = await Church.findOne({ name: 'Planted Church' });
  r.step('conference admin A1: POST /api/churches with a primaryImage key of church B1x',
    `HTTP ${church.status}; stored primaryImage.key=${plantedChurch?.primaryImage?.key}`, 'church created without the key',
    church.status !== 201 || plantedChurch?.primaryImage?.key === victimBanner);

  // --- 2. removing deletes only what the record uploaded (keys planted before the fix included) ---
  await Service.updateOne({ _id: svcA._id }, { $push: { gallery: { url: 'https://x.invalid/a.jpg', key: victimKey } } });
  const planted = (await Service.findById(svcA._id)).gallery.find((g) => g.key === victimKey);
  const removeForeign = await deletesDuring(() => a1x.delete(`/api/services/${svcA._id}/gallery/${planted._id}`));
  r.step('church admin A1x removes an entry naming a B1x key from their own gallery',
    `HTTP ${removeForeign.res.status}; S3 DeleteObject for ${JSON.stringify(removeForeign.keys)}`,
    'HTTP 200, entry gone, no delete of the B1x key', removeForeign.res.status !== 200 || removeForeign.keys.includes(victimKey));

  const leader = ctx.as(await ctx.login(u.teamLeaderA1x.email));
  const svcLeader = await service('Leader A1x Service', o.teamA1x._id, { primaryImage: { url: 'https://x.invalid/p.jpg', key: victimBanner } });
  const mine = await MediaFile.create({ originalName: 'm.jpg', fileName: 'm.jpg', key: 'media/leader-own.jpg', url: 'https://x.invalid/m.jpg', mimeType: 'image/jpeg', size: 1, type: 'banner', uploadedBy: u.teamLeaderA1x._id });
  const swap = await deletesDuring(() => leader.put(`/api/admin/services/${svcLeader._id}/banner`).send({ mediaFileId: String(mine._id) }));
  r.step('team leader A1x swaps the banner of a service whose primaryImage names a B1x key',
    `HTTP ${swap.res.status}; S3 DeleteObject for ${JSON.stringify(swap.keys)}`, 'HTTP 200, no delete of the B1x key',
    swap.res.status !== 200 || swap.keys.includes(victimBanner));

  // --- control: an image the service uploaded itself still goes ---
  const ownKey = `services/${svcA._id}/gallery/own.webp`;
  const ownThumb = `services/${svcA._id}/thumbnails/own.webp`;
  await Service.updateOne({ _id: svcA._id }, { $push: { gallery: { url: 'https://x.invalid/o.webp', key: ownKey, thumbnailKey: ownThumb } } });
  const ownEntry = (await Service.findById(svcA._id)).gallery.find((g) => g.key === ownKey);
  const removeOwn = await deletesDuring(() => a1x.delete(`/api/services/${svcA._id}/gallery/${ownEntry._id}`));
  r.step('control: church admin A1x removes an image their service uploaded',
    `HTTP ${removeOwn.res.status}; S3 DeleteObject for ${JSON.stringify(removeOwn.keys)}`, 'HTTP 200, both the image and its thumbnail deleted',
    removeOwn.res.status !== 200 || !removeOwn.keys.includes(ownKey) || !removeOwn.keys.includes(ownThumb));
});
