'use strict';
const mongoose = require('mongoose');
const config = require('./config');

mongoose.set('strictQuery', true);

async function connectDb(uriOverride) {
  const uri = uriOverride || config.mongoUri;
  if (!uri) {
    throw new Error('MONGODB_URI is not set. Copy .env.example to .env and fill it in (see SETUP.md).');
  }
  mongoose.connection.on('error', (err) => console.error('[mongo] connection error:', err.message));
  mongoose.connection.on('disconnected', () => console.warn('[mongo] disconnected'));
  await mongoose.connect(uri, { autoIndex: true });
  console.log('[mongo] connected to', mongoose.connection.name);
  return mongoose.connection;
}

/** One-time, idempotent data fix for a registration bug: `User.libraryUserNumber` used to have
 *  `default: null` alongside its sparse unique index. A sparse index only excludes documents where
 *  a field is *missing* — it still enforces uniqueness across documents that explicitly store
 *  `null` — so every pending/rejected/suspended-without-approval user ever created (which never
 *  gets a real library number) wrote an explicit `null` into this field, and the SECOND such user
 *  collided with the first on the unique index. Every registration after that first one then failed
 *  with a "that library user number is already in use" error, even for a genuinely new mobile/
 *  email. The schema no longer sets that default (see models/User.js), so this only matters for
 *  rows written by the old code. This clears the field entirely (rather than leaving it `null`) on
 *  any row where it is explicitly `null`, which the sparse index then correctly ignores — same
 *  effect as if those rows had never set it. Safe to run on every boot: once no row has an explicit
 *  null left, `updateMany` matches nothing and is a no-op. */
async function fixLibraryUserNumberNulls() {
  const User = require('./models/User');
  const result = await User.updateMany({ libraryUserNumber: null }, { $unset: { libraryUserNumber: '' } });
  if (result.modifiedCount) {
    console.log(`[migrate] cleared libraryUserNumber:null on ${result.modifiedCount} user(s) — see src/db.js for why this was needed.`);
  }
  return result;
}

/** One-time, idempotent cleanup for a design change: user deletion used to be a soft-delete (the
 *  document stayed in the database with `status:'deleted'`, visible on a dedicated "Deleted Users"
 *  screen with a Restore option). That was explicitly asked to be replaced with a genuine, permanent
 *  delete with nothing kept separately — `status:'deleted'` is no longer even a valid enum value on
 *  the schema (see models/User.js). This clears out any row left over from before that change, using
 *  a raw string match on the stored field (not the Mongoose model, so it isn't blocked by the schema
 *  no longer declaring that enum value). Safe to run on every boot: once no such row remains, the
 *  query matches nothing and this is a no-op. */
async function hardDeleteSoftDeletedUsers() {
  const User = require('./models/User');
  const result = await User.collection.deleteMany({ status: 'deleted' });
  if (result.deletedCount) {
    console.log(`[migrate] permanently removed ${result.deletedCount} previously soft-deleted user(s) — see src/db.js for why this was needed.`);
  }
  return result;
}

/** One-time cleanup for the Gmail-SMTP → Brevo email-provider swap (see mailer.js's header comment
 *  for the full story: Render's free tier blocks outbound SMTP entirely, so every pre-swap MailLog
 *  failure is a "Connection timeout" that has nothing to do with the recipient or content being
 *  bad — it never got a real chance to send. Those rows maxed out their 6-attempt retry ceiling and
 *  would otherwise sit stuck forever, even once Brevo starts working. This gives them one fresh
 *  attempt cycle under the new provider by resetting their attempt count, scoped to rows created
 *  before this migration shipped (2026-12-13) so it can never affect a genuinely-exhausted Brevo-era
 *  failure — those still stop at 6 attempts as designed. Safe to run on every boot: once no row
 *  predates the cutoff, `updateMany` matches nothing and this is a permanent no-op. */
async function resetPreBrevoMailFailures() {
  const MailLog = require('./models/MailLog');
  const cutoff = new Date('2026-12-13T00:00:00Z');
  const result = await MailLog.updateMany(
    { status: 'failed', attempts: { $gte: 6 }, createdAt: { $lt: cutoff } },
    { $set: { attempts: 0 }, $unset: { lastError: '' } },
  );
  if (result.modifiedCount) {
    console.log(`[migrate] reset ${result.modifiedCount} pre-Brevo mail failure(s) for a fresh retry — see src/db.js for why this was needed.`);
  }
  return result;
}

async function disconnectDb() {
  await mongoose.disconnect();
}

module.exports = { connectDb, disconnectDb, fixLibraryUserNumberNulls, hardDeleteSoftDeletedUsers, resetPreBrevoMailFailures, mongoose };
