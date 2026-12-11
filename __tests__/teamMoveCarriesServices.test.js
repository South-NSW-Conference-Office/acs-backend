// Moving a team to another church (PUT /api/teams/:teamId {churchId}) rewrote the
// team's hierarchyPath but not the churchId and hierarchyPath each of its services
// copies from it when saved (models/Service.js). authorizeServiceAccess decides on
// the service's own path and GET /api/services/church/:churchId filters on its
// churchId, so the OLD church admin kept editing and archiving the moved team's
// services and the new church admin was refused.
//
// Which copies hang off a team is a judgement about the schema no rule can see.

jest.mock('../models/Team', () => require('./helpers/fakeModel').fakeModel());
jest.mock('../models/Service', () => require('./helpers/fakeModel').fakeModel());
jest.mock('../models/Church', () => require('./helpers/fakeModel').fakeModel());

const Team = require('../models/Team');
const Service = require('../models/Service');
const Church = require('../models/Church');
const hierarchicalAuthService = require('../services/hierarchicalAuthService');
const TeamService = require('../services/teamService');

const OLD_CHURCH = { _id: 'ch1', isActive: true, hierarchyPath: 'u1/c1/ch1' };
const NEW_CHURCH = { _id: 'ch2', isActive: true, hierarchyPath: 'u1/c1/ch2' };
const conferenceAdmin = { _id: 'conference-admin', teamAssignments: [] };

beforeEach(() => {
  Church.reset([OLD_CHURCH, NEW_CHURCH]);
  Team.reset([
    { _id: 't1', name: 'Pantry team', churchId: 'ch1', hierarchyPath: 'u1/c1/ch1/team_t1' },
    { _id: 't2', name: 'Shed team', churchId: 'ch1', hierarchyPath: 'u1/c1/ch1/team_t2' },
  ]);
  Service.reset([
    { _id: 's1', teamId: 't1', churchId: 'ch1', hierarchyPath: 'u1/c1/ch1/team_t1/service_s1' },
    { _id: 's2', teamId: 't1', churchId: 'ch1', hierarchyPath: 'u1/c1/ch1/team_t1/service_s2' },
    { _id: 's3', teamId: 't2', churchId: 'ch1', hierarchyPath: 'u1/c1/ch1/team_t2/service_s3' },
  ]);
  // The caller manages both churches.
  jest
    .spyOn(hierarchicalAuthService, 'canUserManageEntityById')
    .mockResolvedValue(true);
});

afterEach(() => jest.restoreAllMocks());

const placeOf = (id) => {
  const { churchId, hierarchyPath } = Service.docs.find((s) => s._id === id);
  return { churchId, hierarchyPath };
};

it('moves the team\'s services to the new church with it', async () => {
  await TeamService.updateTeam('t1', { churchId: 'ch2' }, conferenceAdmin);

  expect(Team.docs.find((t) => t._id === 't1').hierarchyPath).toBe('u1/c1/ch2/team_t1');
  expect(placeOf('s1')).toEqual({ churchId: 'ch2', hierarchyPath: 'u1/c1/ch2/team_t1/service_s1' });
  expect(placeOf('s2')).toEqual({ churchId: 'ch2', hierarchyPath: 'u1/c1/ch2/team_t1/service_s2' });
});

it('leaves the services of other teams where they are', async () => {
  await TeamService.updateTeam('t1', { churchId: 'ch2' }, conferenceAdmin);

  expect(placeOf('s3')).toEqual({ churchId: 'ch1', hierarchyPath: 'u1/c1/ch1/team_t2/service_s3' });
});

it('touches no service when the team stays in its church', async () => {
  await TeamService.updateTeam('t1', { name: 'Food team' }, conferenceAdmin);

  expect(placeOf('s1')).toEqual({ churchId: 'ch1', hierarchyPath: 'u1/c1/ch1/team_t1/service_s1' });
});
