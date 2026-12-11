// A team's members are its active memberships. An invitation is a pending row on
// the invitee's account, and the team code read any row:
//
// - Team.getMembers matched { 'teamAssignments.teamId': team, 'teamAssignments.role':
//   role }: a pending invitee or someone who had left was listed, and ?role=leader
//   listed a plain member who led another team (each key matched its own row).
// - addMember and removeMember stored the count of every row, pending included.
// - TeamService.updateMemberRole changed whichever row the user had, so a church
//   admin or team leader made a pending invitee the team's leader.
// - The User schema refused the team role communications, which the admin panel
//   offers ("Herald").
//
// The real Team and User models and TeamService run with User's database calls
// answered from an in-memory list, filtered by sift as MongoDB would.

const mongoose = require('mongoose');
const sift = require('sift').default;
const Team = require('../models/Team');
const User = require('../models/User');
const TeamService = require('../services/teamService');
const hierarchicalAuthService = require('../services/hierarchicalAuthService');

const id = () => new mongoose.Types.ObjectId();
const TEAM = id();
const OTHER_TEAM = id();
const row = (teamId, role, status) => ({ teamId, role, status });
const PEOPLE = [
  { name: 'Active Leader', rows: [row(TEAM, 'leader', 'active')] },
  { name: 'Active Member', rows: [row(TEAM, 'member', 'active')] },
  { name: 'Pending Invitee', rows: [row(TEAM, 'member', 'pending')] },
  { name: 'Left The Team', rows: [row(TEAM, 'leader', 'inactive')] },
  { name: 'Leads Another', rows: [row(OTHER_TEAM, 'leader', 'active'), row(TEAM, 'member', 'active')] },
  { name: 'Outsider', rows: [] },
].map(({ name, rows }) => ({ _id: id(), name, email: `${name.replace(/ /g, '.')}@test.invalid`, teamAssignments: rows }));
const idOf = (name) => PEOPLE.find((p) => p.name === name)._id;

let store;
const query = (docs) => {
  const chain = {
    select: () => chain,
    limit: () => chain,
    skip: () => chain,
    sort: () => chain,
    lean: () => chain,
    then: (resolve, reject) => Promise.resolve(docs).then(resolve, reject),
  };
  return chain;
};

beforeEach(() => {
  store = PEOPLE.map((p) => ({ ...p, teamAssignments: p.teamAssignments.map((r) => ({ ...r })) }));
  jest.spyOn(User, 'find').mockImplementation((filter) => query(store.filter(sift(filter))));
  jest.spyOn(User, 'countDocuments').mockImplementation(async (filter) => store.filter(sift(filter)).length);
  jest.spyOn(User, 'findById').mockImplementation(async (userId) => {
    const stored = store.find((p) => String(p._id) === String(userId));
    return stored ? new User(stored) : null;
  });
  jest.spyOn(User.prototype, 'save').mockImplementation(async function () {
    const saved = this.toObject();
    store = store.map((p) => (String(p._id) === String(saved._id) ? saved : p));
    return this;
  });
  jest.spyOn(Team.prototype, 'save').mockImplementation(async function () {
    return this;
  });
});

afterEach(() => jest.restoreAllMocks());

const team = () => new Team({ _id: TEAM, name: 'Team', churchId: id(), createdBy: id() });
const names = (users) => users.map((u) => u.name).sort();

describe('a team lists and counts its active members only', () => {
  it('lists the active members, not a pending invitee or someone who left', async () => {
    expect(names(await team().getMembers())).toEqual(['Active Leader', 'Active Member', 'Leads Another']);
  });

  it('filters by role on this team’s row, not a row in another team', async () => {
    expect(names(await team().getMembers({ role: 'leader' }))).toEqual(['Active Leader']);
  });

  it('gives each member their role on this team, and not their other teams', async () => {
    // The admin team page counts leaders and heralds from teamRole, which the
    // list never sent, so both counts showed 0. It sent every team row instead,
    // so a reader of this team saw each member's other teams.
    const byName = Object.fromEntries((await team().getMembers()).map((u) => [u.name, u]));
    expect(byName['Active Leader'].teamRole).toBe('leader');
    expect(byName['Leads Another'].teamRole).toBe('member');
    expect(Object.values(byName).map((u) => u.teamAssignments)).toEqual([undefined, undefined, undefined]);
  });

  it('counts the active members after adding and removing one', async () => {
    const t = team();
    await t.addMember(idOf('Outsider'), 'member', id());
    expect(t.memberCount).toBe(4);
    await t.removeMember(idOf('Active Member'));
    expect(t.memberCount).toBe(3);
  });
});

describe('only an active member’s team role changes', () => {
  beforeEach(() => {
    jest.spyOn(Team, 'findById').mockImplementation(async () => team());
    jest.spyOn(hierarchicalAuthService, 'canUserManageEntityById').mockResolvedValue(true);
  });
  const churchAdmin = { _id: id(), teamAssignments: [] };
  const stored = (name) => store.find((p) => p.name === name).teamAssignments.find((r) => String(r.teamId) === String(TEAM));

  it('refuses to make a pending invitee the team’s leader', async () => {
    await expect(
      TeamService.updateMemberRole(String(TEAM), String(idOf('Pending Invitee')), 'leader', churchAdmin)
    ).rejects.toThrow(/not an active member/);
    expect(stored('Pending Invitee')).toMatchObject({ role: 'member', status: 'pending' });
    expect(Team.prototype.save).not.toHaveBeenCalled();
  });

  it('refuses someone who left the team', async () => {
    await expect(
      TeamService.updateMemberRole(String(TEAM), String(idOf('Left The Team')), 'member', churchAdmin)
    ).rejects.toThrow(/not an active member/);
  });

  it('changes an active member’s role on this team’s row', async () => {
    const result = await TeamService.updateMemberRole(String(TEAM), String(idOf('Leads Another')), 'communications', churchAdmin);
    expect(result.user.name).toBe('Leads Another');
    expect(stored('Leads Another')).toMatchObject({ role: 'communications', status: 'active' });
    const otherRow = store.find((p) => p.name === 'Leads Another').teamAssignments.find((r) => String(r.teamId) === String(OTHER_TEAM));
    expect(otherRow.role).toBe('leader');
  });
});

describe('the User schema takes every team role the admin panel offers', () => {
  it.each(['leader', 'communications', 'member'])('%s', (role) => {
    const error = new User({ name: 'x', email: 'x@test.invalid', teamAssignments: [{ teamId: TEAM, role }] }).validateSync();
    expect(error?.errors?.['teamAssignments.0.role']).toBeUndefined();
  });
});
