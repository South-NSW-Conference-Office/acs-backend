// Logs name the route a request matched, as the code writes it
// ("/api/users/:userId"), never the URL it came in on: a URL can carry a secret.
// GET /api/auth/check-verification-token/<token> put every invitation token in
// logs/app.log that way.
//
// req.baseUrl alone is not enough. Express resets it to '' when a router passes
// an error back to app.js, and the catch-all 404 (app.use('*')) sets it to the
// whole URL. So app.js marks each mount with markMount(path).

const markMount = (path) => (req, res, next) => {
  req.mountPath = path;
  next();
};

const routeOf = (req) => (req.route ? `${req.mountPath ?? ''}${req.route.path}` : '(no route)');

module.exports = { markMount, routeOf };
