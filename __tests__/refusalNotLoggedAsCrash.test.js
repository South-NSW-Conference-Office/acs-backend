const request = require('supertest');

// A service refuses with an AppError carrying its status ("You cannot add this
// user to the team", 403) and the route passes it to the global error handler in
// app.js. The handler logged every error it got as
// "[ERROR] Unhandled error in POST ...", the line a crash gets, so the error log
// filled with ordinary refusals. A 4xx is now a warning; a 5xx stays an error.
// The answer is unchanged.

jest.mock('../middleware/auth', () => ({
  ...jest.requireActual('../middleware/auth'),
  authenticateToken: (req, res, next) => {
    req.user = { _id: 'caller', teamAssignments: [] };
    next();
  },
}));
jest.mock('../services/universalAssignmentService', () => ({
  validateAssignmentPermission: async () => true,
  assignUserToTeam: jest.fn(),
  getAssignableTeams: jest.fn(),
}));

const { AppError } = require('../middleware/errorHandler');
const logger = require('../services/loggerService');
const UniversalAssignmentService = require('../services/universalAssignmentService');
const app = require('../app');

const errorLines = () => logger.error.mock.calls.map(([message]) => String(message));

beforeEach(() => {
  jest.spyOn(logger, 'error').mockImplementation(() => {});
  jest.spyOn(logger, 'warn').mockImplementation(() => {});
  jest.spyOn(logger, 'info').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('the global error handler', () => {
  it('logs a refusal as a warning and answers it unchanged', async () => {
    UniversalAssignmentService.assignUserToTeam.mockRejectedValueOnce(new AppError('You cannot add this user to the team', 403));

    const res = await request(app).post('/api/assignments/assign').send({ userId: 'u', teamId: 't' });

    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ success: false, message: 'You cannot add this user to the team' });
    expect(errorLines()).toEqual([]);
    expect(logger.warn.mock.calls.map(([message]) => String(message))).toEqual(
      expect.arrayContaining([expect.stringContaining('You cannot add this user to the team')])
    );
  });

  it('logs a crash as an error and hides its message', async () => {
    UniversalAssignmentService.getAssignableTeams.mockRejectedValueOnce(new Error('boom'));

    const res = await request(app).get('/api/assignments/assignable-teams');

    expect(res.status).toBe(500);
    expect(res.body.message).toBe('Internal server error');
    expect(errorLines()).toEqual([expect.stringContaining('Unhandled error in GET /api/assignments/assignable-teams')]);
  });
});
