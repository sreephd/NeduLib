'use strict';

/** A deliberate, user-facing error. Anything else (a raw exception) is logged but shown generically. */
class AppError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
    this.expose = true;
  }
}

const Errors = {
  badRequest: (msg, code = 'BAD_REQUEST') => new AppError(400, code, msg),
  unauthorized: (msg = 'Please sign in to continue.') => new AppError(401, 'UNAUTHORIZED', msg),
  forbidden: (msg = 'You do not have permission to do that.') => new AppError(403, 'FORBIDDEN', msg),
  notFound: (msg = 'The requested item was not found.') => new AppError(404, 'NOT_FOUND', msg),
  conflict: (msg, code = 'CONFLICT') => new AppError(409, code, msg),
  tooMany: (msg = 'Too many attempts. Please wait and try again.') => new AppError(429, 'RATE_LIMITED', msg),
};

module.exports = { AppError, Errors };
