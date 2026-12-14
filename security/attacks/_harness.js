// Shared harness for the auth review repros.
// Boots the REAL Express app (app.js) against a throwaway in-memory MongoDB.
// No .env is read, no real DB, no network: mail transport is replaced by a stub.
const path = require('path');
process.chdir(path.join(__dirname, '..', '..'));
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-jwt-secret';
process.env.LOG_LEVEL = 'ERROR';
process.env.LOG_FILE = path.join(__dirname, '..', '..', 'logs', 'attacks.log');
process.env.FRONTEND_URL = 'http://frontend.invalid';
delete process.env.JWT_REFRESH_SECRET;

const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');
const request = require('supertest');

const PASSWORD = 'Str0ng!Passw0rd#2026';

async function boot() {
  const mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());

  const emailService = require('../../services/emailService');
  const sent = [];
  emailService.transporter = {
    sendMail: async (opts) => {
      sent.push(opts);
      return { messageId: 'stub' };
    },
  };

  const app = require('../../app');
  const Role = require('../../models/Role');
  const User = require('../../models/User');
  const Union = require('../../models/Union');
  const Conference = require('../../models/Conference');
  const Church = require('../../models/Church');
  const Team = require('../../models/Team');

  await Role.createSystemRoles();
  const roles = {};
  for (const r of await Role.find({})) roles[r.name] = r;

  const mkUnion = async (name) => {
    const u = new Union({ name });
    u.hierarchyPath = u._id.toString();
    await u.save();
    return u;
  };
  const mkConf = async (name, union) => {
    const c = new Conference({ name, unionId: union._id });
    c.hierarchyPath = `${union.hierarchyPath}/${c._id}`;
    await c.save();
    return Conference.findById(c._id);
  };
  const mkChurch = async (name, conf) => {
    const c = new Church({ name, conferenceId: conf._id, unionId: conf.unionId });
    c.hierarchyPath = `${conf.hierarchyPath}/${c._id}`;
    await c.save();
    return Church.findById(c._id);
  };

  const superAdmin = await User.create({
    name: 'Real Super', email: 'super@test.invalid', password: PASSWORD,
    verified: true, isSuperAdmin: true,
  });

  const unionA = await mkUnion('Union A');
  const unionB = await mkUnion('Union B');
  const confA1 = await mkConf('Conf A1', unionA);
  const confA2 = await mkConf('Conf A2', unionA);
  const confB1 = await mkConf('Conf B1', unionB);
  const churchA1x = await mkChurch('Church A1x', confA1);
  const churchA1y = await mkChurch('Church A1y', confA1);
  const churchA2x = await mkChurch('Church A2x', confA2);
  const churchB1x = await mkChurch('Church B1x', confB1);

  const mkTeam = async (name, church) => {
    const t = new Team({ name, churchId: church._id, createdBy: superAdmin._id });
    await t.save();
    return Team.findById(t._id);
  };
  const teamA1x = await mkTeam('Team A1x', churchA1x);
  const teamA1y = await mkTeam('Team A1y', churchA1y);
  const teamB1x = await mkTeam('Team B1x', churchB1x);

  const mkUser = (name, email, extra = {}) =>
    User.create({ name, email, password: PASSWORD, verified: true, ...extra });

  const unionAdminA = await mkUser('Union Admin A', 'union-a@test.invalid', {
    unionAssignments: [{ union: unionA._id, role: roles.union_admin._id }],
  });
  const confAdminA1 = await mkUser('Conf Admin A1', 'conf-a1@test.invalid', {
    conferenceAssignments: [{ conference: confA1._id, role: roles.conference_admin._id }],
  });
  const confAdminB1 = await mkUser('Conf Admin B1', 'conf-b1@test.invalid', {
    conferenceAssignments: [{ conference: confB1._id, role: roles.conference_admin._id }],
  });
  const churchAdminA1x = await mkUser('Church Admin A1x', 'church-a1x@test.invalid', {
    churchAssignments: [{ church: churchA1x._id, role: roles.church_admin._id }],
  });
  const churchAdminA1y = await mkUser('Church Admin A1y', 'church-a1y@test.invalid', {
    churchAssignments: [{ church: churchA1y._id, role: roles.church_admin._id }],
  });
  const churchAdminB1x = await mkUser('Church Admin B1x', 'church-b1x@test.invalid', {
    churchAssignments: [{ church: churchB1x._id, role: roles.church_admin._id }],
  });
  const churchViewerA1x = await mkUser('Church Viewer A1x', 'viewer-a1x@test.invalid', {
    churchAssignments: [{ church: churchA1x._id, role: roles.church_viewer._id }],
  });
  const teamMemberA1x = await mkUser('Team Member A1x', 'member-a1x@test.invalid', {
    teamAssignments: [{ teamId: teamA1x._id, role: 'member', status: 'active' }],
  });
  const teamLeaderA1x = await mkUser('Team Leader A1x', 'leader-a1x@test.invalid', {
    teamAssignments: [{ teamId: teamA1x._id, role: 'leader', status: 'active' }],
  });
  const nobody = await mkUser('No Assignments', 'nobody@test.invalid');

  const agent = request(app);
  const login = async (email, password = PASSWORD) => {
    const res = await agent.post('/api/auth/signin').send({ email, password });
    if (!res.body?.data?.token) {
      throw new Error(`login failed for ${email}: ${res.status} ${JSON.stringify(res.body)}`);
    }
    return res.body.data.token;
  };
  const as = (token) => ({
    get: (url) => agent.get(url).set('Authorization', `Bearer ${token}`),
    post: (url) => agent.post(url).set('Authorization', `Bearer ${token}`),
    put: (url) => agent.put(url).set('Authorization', `Bearer ${token}`),
    delete: (url) => agent.delete(url).set('Authorization', `Bearer ${token}`),
  });

  // The last mail to `to` sent after sent[since]. Waits up to 3 s: forgot-password
  // answers first and mails after.
  const mailTo = async (to, since = 0) => {
    for (let waited = 0; waited < 3000; waited += 20) {
      const mail = sent.slice(since).filter((m) => m.to === to).pop();
      if (mail) return mail;
      await new Promise((done) => setTimeout(done, 20));
    }
    return undefined;
  };

  const stop = async () => {
    await mongoose.disconnect();
    await mongod.stop();
  };

  return {
    app, agent, login, as, stop, sent, mailTo, roles, PASSWORD,
    models: { User, Role, Union, Conference, Church, Team },
    orgs: { unionA, unionB, confA1, confA2, confB1, churchA1x, churchA1y, churchA2x, churchB1x, teamA1x, teamA1y, teamB1x },
    users: { superAdmin, unionAdminA, confAdminA1, confAdminB1, churchAdminA1x, churchAdminA1y, churchAdminB1x, churchViewerA1x, teamMemberA1x, teamLeaderA1x, nobody },
  };
}

// Tiny reporter: prints what happened and what the intent requires.
function makeReporter(title) {
  let bad = 0;
  console.log(`\n=== ${title} ===`);
  return {
    step(label, actual, expected, isBad) {
      if (isBad) bad++;
      console.log(`${isBad ? '[VULNERABLE]' : '[ok]        '} ${label}`);
      console.log(`    got:      ${actual}`);
      console.log(`    required: ${expected}`);
    },
    info(msg) { console.log(`    ${msg}`); },
    done() {
      console.log(bad ? `\nRESULT: ${bad} check(s) show the wrong behaviour.` : '\nRESULT: no wrong behaviour shown.');
      return bad;
    },
  };
}

async function run(title, fn) {
  const ctx = await boot();
  const r = makeReporter(title);
  let bad = 0;
  try {
    await fn(ctx, r);
    bad = r.done();
  } catch (e) {
    console.error('REPRO CRASHED:', e);
    bad = -1;
  } finally {
    await ctx.stop();
  }
  // exit 1 when the vulnerability reproduces, so the script doubles as a failing check
  process.exit(bad === 0 ? 0 : 1);
}

module.exports = { boot, run, PASSWORD };
