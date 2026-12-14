// A document that fails its schema (a link that is not http(s), say) is the
// caller's input, not a crash: 400 with the reason, not "Internal server error".
const asyncHandler = (fn) => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch((error) => {
    if (error.name === 'ValidationError' && !error.statusCode) error.statusCode = 400;
    next(error);
  });
};

module.exports = asyncHandler;
