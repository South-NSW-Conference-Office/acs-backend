// Loading app.js mounts every route file. A route that imports middleware a
// module no longer exports (say, authenticateToken from hierarchicalAuth) gets
// undefined, and Express throws "Route.get() requires a callback function" the
// moment the server starts. This finds that here instead of on the server.
// app.js opens no database connection; index.js does.

describe('app.js', () => {
  it('loads every route with defined middleware', () => {
    expect(() => require('../app')).not.toThrow();
  });
});
