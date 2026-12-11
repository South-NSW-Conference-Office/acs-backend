// Refuses a request whose body or query string has a key starting with "$".
//
// Routes pass request values straight into mongoose filters, and such a key
// turns a value into a query operator: {"token": {"$ne": null}} or the form field
// token[$gt]= matched any pending invitation, so anyone could set an invited
// admin's password without the emailed token. No client sends such a key.
//
// mongoose's sanitizeFilter cannot be the default instead: it also wraps the
// operators the code writes itself ({ $gt: Date.now() }, { $in: ids }), and
// those queries then throw CastError.
//
// app.js mounts this after the body parsers and ahead of every route.
// Multipart bodies are parsed later, by multer inside a route, so this does not
// see their fields.

function hasOperatorKey(root) {
  // Iterative, so a deeply nested JSON body cannot overflow the stack.
  const pending = [root];
  while (pending.length > 0) {
    const value = pending.pop();
    if (value === null || typeof value !== 'object') continue;
    for (const key of Object.keys(value)) {
      if (key.startsWith('$')) return true;
      pending.push(value[key]);
    }
  }
  return false;
}

function rejectQueryOperators(req, res, next) {
  if (hasOperatorKey(req.body) || hasOperatorKey(req.query)) {
    return res.status(400).json({
      success: false,
      message: 'Invalid request: field names may not start with "$"',
    });
  }
  next();
}

module.exports = { rejectQueryOperators };
