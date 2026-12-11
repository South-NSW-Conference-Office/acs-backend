const mongoose = require('mongoose');

// Custom error classes
class AppError extends Error {
  constructor(message, statusCode, errorCode = null) {
    super(message);
    this.statusCode = statusCode;
    this.status = `${statusCode}`.startsWith('4') ? 'fail' : 'error';
    this.isOperational = true;
    this.errorCode = errorCode;

    Error.captureStackTrace(this, this.constructor);
  }
}

class ValidationError extends AppError {
  constructor(message, errors = []) {
    super(message, 400, 'VALIDATION_ERROR');
    this.errors = errors;
  }
}

class AuthenticationError extends AppError {
  constructor(message = 'Authentication required') {
    super(message, 401, 'AUTHENTICATION_ERROR');
  }
}

class AuthorizationError extends AppError {
  constructor(message = 'Insufficient permissions') {
    super(message, 403, 'AUTHORIZATION_ERROR');
  }
}

class NotFoundError extends AppError {
  constructor(resource = 'Resource') {
    super(`${resource} not found`, 404, 'NOT_FOUND_ERROR');
  }
}

class ConflictError extends AppError {
  constructor(message) {
    super(message, 409, 'CONFLICT_ERROR');
  }
}

// Async error wrapper
const catchAsync = (fn) => {
  return (req, res, next) => {
    fn(req, res, next).catch(next);
  };
};

// 404 handler for undefined routes
const notFoundHandler = (req, res, next) => {
  const err = new NotFoundError(`Route ${req.originalUrl} not found`);
  next(err);
};

// Graceful shutdown handler
const gracefulShutdown = (server) => {
  return () => {
    // Starting graceful shutdown

    server.close(() => {
      // HTTP server closed

      // Close database connections
      mongoose.connection.close(false, () => {
        // MongoDB connection closed
        process.exit(0);
      });
    });

    // Force close after 30 seconds
    setTimeout(() => {
      // Could not close connections in time, forcefully shutting down
      process.exit(1);
    }, 30000);
  };
};

// Unhandled promise rejection handler
process.on('unhandledRejection', () => {
  // Unhandled Promise Rejection

  // Close server & exit process
  process.exit(1);
});

// Uncaught exception handler
process.on('uncaughtException', () => {
  // Uncaught Exception

  process.exit(1);
});

module.exports = {
  AppError,
  ValidationError,
  AuthenticationError,
  AuthorizationError,
  NotFoundError,
  ConflictError,
  catchAsync,
  notFoundHandler,
  gracefulShutdown,
};
