// PUT /api/teams/:teamId/banner/media took ANY MediaFile id, and so did the team
// profile photo, church, conference and admin service banner routes. DELETE
// /api/teams/:teamId/banner then called deleteImage(key, true), which deleted the
// bytes AND the MediaFile row. So a team leader in union A wiped a library file
// that belonged to a church admin in union B, and blanked every banner using it.
// A record may show only media the caller may use, and dropping a banner never
// deletes a library file. The S3 client is replaced by a recorder.
const { run } = require('./_harness');
run('33 banner and photo from the media library: only the caller\'s own files, never deleted by removal', async (ctx, r) => {
  const { users: u, orgs: o } = ctx;
  const MediaFile = require('../../models/MediaFile');
  const Team = require('../../models/Team');
  const Service = require('../../models/Service');
  const ServiceType = require('../../models/ServiceType');
  const storageService = require('../../services/storageService');
  const s3Calls = [];
  storageService.client = { send: async (cmd) => { s3Calls.push({ command: cmd.constructor.name, key: cmd.input?.Key }); return {}; } };
  const deletesDuring = async (fn) => {
    const before = s3Calls.length;
    const res = await fn();
    return { res, keys: s3Calls.slice(before).filter((c) => c.command === 'DeleteObjectCommand').map((c) => c.key) };
  };
  const mediaOf = (owner, key) => MediaFile.create({
    originalName: `${key}.jpg`, fileName: `${key}.jpg`, key, url: `https://bucket.invalid/${key}`,
    mimeType: 'image/jpeg', size: 1234, type: 'banner', uploadedBy: owner._id,
  });
  const victim = await mediaOf(u.churchAdminB1x, 'media/b1x/hall.jpg');
  const leaderOwn = await mediaOf(u.teamLeaderA1x, 'media/a1x/leader.jpg');

  const b1x = ctx.as(await ctx.login(u.churchAdminB1x.email));
  const setB = await b1x.put(`/api/churches/${o.churchB1x._id}/banner/media`).send({ mediaFileId: String(victim._id) });
  r.step('control: church admin B1x sets the church B1x banner from their own file', `HTTP ${setB.status}`, 'HTTP 200', setB.status !== 200);

  const leader = ctx.as(await ctx.login(u.teamLeaderA1x.email));
  const view = await leader.get(`/api/media/${victim._id}`);
  r.step('control: team leader A1x GET /api/media/<B1x admin\'s file>', `HTTP ${view.status}`, 'HTTP 403', view.status !== 403);

  // --- every route that puts a library file on a record ---
  await ServiceType.create({ name: 'Food', value: 'food_pantry', createdBy: u.superAdmin._id });
  const svcA = await new Service({ name: 'A1x Pantry', teamId: o.teamA1x._id, type: 'food_pantry', status: 'active', createdBy: u.superAdmin._id }).save();
  const foreign = { mediaFileId: String(victim._id) };
  const attempts = [
    ['team leader A1x', leader, 'put', `/api/teams/${o.teamA1x._id}/banner/media`],
    ['team leader A1x', leader, 'put', `/api/teams/${o.teamA1x._id}/profile-photo/media`],
    ['team leader A1x', leader, 'put', `/api/admin/services/${svcA._id}/banner`],
    ['church admin A1x', ctx.as(await ctx.login(u.churchAdminA1x.email)), 'put', `/api/churches/${o.churchA1x._id}/banner/media`],
    ['conference admin A1', ctx.as(await ctx.login(u.confAdminA1.email)), 'put', `/api/conferences/${o.confA1._id}/banner/media`],
    ['union admin A', ctx.as(await ctx.login(u.unionAdminA.email)), 'put', `/api/unions/${o.unionA._id}/banner/media`],
  ];
  for (const [who, api, verb, url] of attempts) {
    const res = await api[verb](url).send(foreign);
    r.step(`${who}: PUT ${url.replace(/[0-9a-f]{24}/g, '<own>')} {mediaFileId: <file of church admin B1x>}`,
      `HTTP ${res.status}`, 'HTTP 403 or 404', ![403, 404].includes(res.status));
  }

  // --- removing a banner that points at a library file keeps the file ---
  const setOwn = await leader.put(`/api/teams/${o.teamA1x._id}/banner/media`).send({ mediaFileId: String(leaderOwn._id) });
  r.step('control: team leader A1x sets the team banner from their own file', `HTTP ${setOwn.status}`, 'HTTP 200', setOwn.status !== 200);
  const removeOwn = await deletesDuring(() => leader.delete(`/api/teams/${o.teamA1x._id}/banner`));
  r.step('team leader A1x removes that banner',
    `HTTP ${removeOwn.res.status}; S3 DeleteObject for ${JSON.stringify(removeOwn.keys)}; library row kept: ${Boolean(await MediaFile.findById(leaderOwn._id))}`,
    'HTTP 200; the library file and its row untouched',
    removeOwn.res.status !== 200 || removeOwn.keys.length > 0 || !(await MediaFile.findById(leaderOwn._id)));

  // A banner set from a foreign file before the fix: removing it must not delete that file.
  await Team.updateOne({ _id: o.teamA1x._id }, { $set: { banner: { url: victim.url, key: victim.key, alt: '' } } });
  const removeForeign = await deletesDuring(() => leader.delete(`/api/teams/${o.teamA1x._id}/banner`));
  r.step('team leader A1x removes a team banner that names the B1x library file',
    `HTTP ${removeForeign.res.status}; S3 DeleteObject for ${JSON.stringify(removeForeign.keys)}; B1x row kept: ${Boolean(await MediaFile.findById(victim._id))}`,
    'the B1x file and its library row untouched',
    removeForeign.keys.includes(victim.key) || !(await MediaFile.findById(victim._id)));
});
