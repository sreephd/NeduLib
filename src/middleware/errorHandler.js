'use strict';
const { AppError } = require('../lib/errors');

function notFoundHandler(req, res) {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: 'No such API route.' } });
}

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, _next) {
  if (err instanceof AppError) {
    return res.status(err.status).json({ error: { code: err.code, message: err.message } });
  }
  if (err && err.code === 11000) {
    // Mongo duplicate key — translate to a friendly, specific-enough message without leaking internals.
    const field = Object.keys(err.keyPattern || {})[0] || 'value';
    const friendly = {
      mobile: 'That mobile number is already registered.',
      email: 'That email address is already registered.',
      libraryUserNumber: 'That library user number is already in use.',
      copyId: 'This copy already has an active loan — it cannot be issued twice at once.',
      _id: 'That code already exists. Please use a different one.',
    }[field] || `That ${field} is already in use.`;
    return res.status(409).json({ error: { code: 'DUPLICATE', message: friendly } });
  }
  if (err && err.name === 'ValidationError') {
    return res.status(400).json({ error: { code: 'VALIDATION', message: err.message } });
  }
  console.error('[unhandled]', err);
  res.status(500).json({ error: { code: 'INTERNAL', message: 'Something went wrong on our end. Please try again.' } });
}

module.exports = { notFoundHandler, errorHandler };
