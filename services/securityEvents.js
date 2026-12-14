const mongoose = require('mongoose');
const logger = require('./loggerService');
const { AuditLog } = require('../middleware/auditLog');
const { storedEmail } = require('../utils/email');
const { routeOf } = require('../utils/requestRoute');

// Sign-in, account recovery and rate-limit refusals leave a trace naming the
// account and the client address: a WARN log line and an audit entry
// (GET /api/super-admin/audit-logs).
// Until 2026-12-14 a failed sign-in, a rate-limited attempt, a reset request and
// a completed reset left neither, so nobody could tell who was being guessed at,
// from where, or who reset whose password.
//
// Called without await and never throws: a reply, and how long it takes, must not
// depend on it. With no database connected (jest) only the log line is written.

/**
 * @param {import('express').Request} req
 * @param {string} action e.g. 'signin.failed'
 * @param {{ email?: string, user?: { _id: unknown }, statusCode: number, limit?: string }} event
 */
function recordSecurityEvent(req, action, { email, user, statusCode, limit }) {
  const account = email === undefined ? undefined : storedEmail(email);
  logger.security(action, { email: account, ip: req.ip, userId: user?._id, limit });

  if (mongoose.connection.readyState !== 1) return;
  AuditLog.create({
    action,
    method: req.method,
    // A limiter answers before any route matches; its mount is the route.
    path: req.route ? routeOf(req) : req.baseUrl,
    targetResource: 'user',
    targetId: user?._id,
    statusCode,
    ipAddress: req.ip,
    userAgent: req.get('user-agent'),
    metadata: { email: account, limit },
  }).catch((error) => {
    logger.error('Could not write an audit entry', { action, error: error.message });
  });
}

module.exports = { recordSecurityEvent };
