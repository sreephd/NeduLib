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

async function disconnectDb() {
  await mongoose.disconnect();
}

module.exports = { connectDb, disconnectDb, mongoose };
