'use strict';
const { verifyAccessToken } = require('../lib/security');
const { Errors } = require('../lib/errors');
const User = require('../models/User');

/** Reads the access token from the Authorization header (preferred) or the `nl_access` cookie
 *  (fallback, used by plain <a href> downloads like CSV/PDF exports that can't set a header). */
function readToken(req) {
  const h = req.headers.authorization;
  if (h && h.startsWith('Bearer ')) return h.slice(7);
  if (req.cookies && req.cookies.nl_access) return req.cookies.nl_access;
  return null;
}

/** Populates req.user (a lean, trusted snapshot) when a valid token is present. Never throws —
 *  routes decide whether auth is required via requireAuth/requireAdmin below. */
async function attachUser(req, _res, next) {
  try {
    const token = readToken(req);
    if (!token) return next();
    const payload = verifyAccessToken(token);
    const user = await User.findById(payload.sub).lean();
    if (user) req.user = user;
    next();
  } catch (_err) {
    next(); // an expired/invalid token just means "not logged in", not a hard failure here
  }
}

function requireAuth(req, _res, next) {
  if (!req.user) return next(Errors.unauthorized());
  if (req.user.status === 'suspended') return next(Errors.forbidden('Your account has been suspended. Contact an administrator.'));
  if (req.user.status === 'pending') return next(Errors.forbidden('Your account is still awaiting administrator approval.'));
  if (req.user.status === 'rejected') return next(Errors.forbidden('Your registration was not approved.'));
  if (req.user.status === 'deleted') return next(Errors.forbidden('This account no longer exists. Contact an administrator.'));
  next();
}

/** Strict: the one main administrator role. Used for anything that affects the whole library rather
 *  than one home — Library Policies, Homes/Locations, role changes, deleting a user, Audit Logs. */
function requireAdmin(req, _res, next) {
  if (!req.user) return next(Errors.unauthorized());
  if (req.user.role !== 'admin') return next(Errors.forbidden());
  if (req.user.status !== 'active') return next(Errors.forbidden('Your admin account is not active.'));
  next();
}

/** Admin OR a home-scoped sub-admin. Sets `req.scopeHomeId` — null for a full admin (no filtering),
 *  or the sub-admin's assigned home (a real, valid Home _id) for everyone else, so every route
 *  handler can do `if (req.scopeHomeId) q.homeId = req.scopeHomeId` (or the equivalent join) and
 *  otherwise ignore it entirely. A sub-admin whose `manageHomeId` is somehow unset is refused outright
 *  here, rather than let through with a value every downstream query would need to special-case. */
function requireStaff(req, _res, next) {
  if (!req.user) return next(Errors.unauthorized());
  if (req.user.role !== 'admin' && req.user.role !== 'subadmin') return next(Errors.forbidden());
  if (req.user.status !== 'active') return next(Errors.forbidden('Your admin account is not active.'));
  if (req.user.role === 'subadmin') {
    if (!req.user.manageHomeId) return next(Errors.forbidden('Your sub-administrator account has no home assigned yet. Contact the main administrator.'));
    req.scopeHomeId = String(req.user.manageHomeId);
  } else {
    req.scopeHomeId = null;
  }
  next();
}

module.exports = { attachUser, requireAuth, requireAdmin, requireStaff };
