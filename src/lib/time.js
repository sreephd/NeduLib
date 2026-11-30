'use strict';
const config = require('../config');

/** All "calendar dates" (issue/due/return dates) are stored as YYYY-MM-DD strings in the library's
 *  own timezone, never as UTC timestamps — this avoids off-by-one-day bugs from browser timezones,
 *  exactly like the previous Firebase build did. Only *event* timestamps (createdAt, etc.) are real
 *  Date objects in UTC. */
function todayLocal(tz = config.timezone) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

function addDays(yyyyMmDd, days) {
  const [y, m, d] = yyyyMmDd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

function diffDays(fromYmd, toYmd) {
  const [fy, fm, fd] = fromYmd.split('-').map(Number);
  const [ty, tm, td] = toYmd.split('-').map(Number);
  const from = Date.UTC(fy, fm - 1, fd);
  const to = Date.UTC(ty, tm - 1, td);
  return Math.round((to - from) / 86400000);
}

function isOnOrBefore(a, b) { return a <= b; } // YYYY-MM-DD strings sort lexically = chronologically

module.exports = { todayLocal, addDays, diffDays, isOnOrBefore };
