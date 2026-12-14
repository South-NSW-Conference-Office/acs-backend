// PUT /api/services/:id (routes/servicesHierarchical.js) wrote with
// Service.findByIdAndUpdate(id, { $set }) and no runValidators, so none of the
// schema's limits applied: name <= 100, descriptionLong <= 2000, type must be an
// active service type. GET /api/services/public lists every active service in
// full, with no sign-in, so one church admin made it megabytes for every visitor.
// Adapted from the OWASP review (adv-1 08).
const { run } = require('./_harness');

run('50 a church admin stores a 9 MB service description that every public visitor downloads', async (ctx, r) => {
  const { orgs: o, users: u } = ctx;
  const Service = require('../../models/Service');
  const ServiceType = require('../../models/ServiceType');
  await ServiceType.create({ name: 'Food', value: 'food_pantry', createdBy: u.superAdmin._id });
  const mk = (name, teamId) =>
    new Service({ name, teamId, type: 'food_pantry', status: 'active', createdBy: u.superAdmin._id }).save();
  const mine = await mk('A1x Pantry', o.teamA1x._id);
  await mk('B1x Pantry', o.teamB1x._id);

  const size = async () => JSON.stringify((await ctx.agent.get('/api/services/public')).body).length;
  const before = await size();

  const churchAdmin = ctx.as(await ctx.login(u.churchAdminA1x.email));
  const put = await churchAdmin.put(`/api/services/${mine._id}`).send({
    descriptionLong: 'A'.repeat(9_000_000), name: 'N'.repeat(5000), type: 'no_such_type',
  });
  const stored = await Service.findById(mine._id).lean();
  r.step('church admin A1x: PUT /api/services/<own service> with a 9,000,000-character description, a 5,000-character name and an unknown type',
    `HTTP ${put.status}; stored: descriptionLong ${stored.descriptionLong?.length ?? 0} chars (limit 2000), name ${stored.name.length} chars (limit 100), type "${stored.type}"`,
    'HTTP 400 validation error; nothing stored',
    put.status < 300 || (stored.descriptionLong?.length ?? 0) > 2000 || stored.name.length > 100 || stored.type !== 'food_pantry');

  const after = await size();
  r.step("anonymous GET /api/services/public (the public site's services list)",
    `${before} bytes before -> ${after} bytes after`, 'about the same size', after > before * 10);

  // The legit edit keeps working.
  const ok = await churchAdmin.put(`/api/services/${mine._id}`).send({ descriptionLong: 'Open Tuesdays.', name: 'A1x Food Pantry' });
  const kept = await Service.findById(mine._id).lean();
  r.step('church admin A1x: PUT /api/services/<own service> with a normal name and description',
    `HTTP ${ok.status}; stored name "${kept.name}", description "${kept.descriptionLong}"`,
    'HTTP 200 and stored', ok.status !== 200 || kept.name !== 'A1x Food Pantry');
});
