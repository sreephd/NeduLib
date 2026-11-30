'use strict';
/** Run once after first deploy: `npm run seed` (with MONGODB_URI etc. set in the environment).
 *  Seeds the four family homes + starter categories, and creates/promotes the FIRST administrator
 *  account — there being no admin yet to approve one is the one bootstrap step a script must do,
 *  same as the manual Firestore edit the previous Firebase version needed. See SETUP.md §6. */
require('dotenv').config();
const { connectDb, disconnectDb } = require('./db');
const Home = require('./models/Home');
const Category = require('./models/Category');
const User = require('./models/User');
const { nextSeq } = require('./models/Counter');
const { hashPassword, normalizeMobile } = require('./lib/security');

const HOME_SEED = [
  { shortCode: 'KPM', name: 'Koppam Nedumpally', address: 'Koppam, Palakkad, Kerala', description: 'The ancestral collection at Koppam.' },
  { shortCode: 'VNLY', name: 'Vellinezhy Nedumpally', address: 'Vellinezhy, Palakkad, Kerala', description: 'The Vellinezhy family collection.' },
  { shortCode: 'SKP', name: 'Sreekrishnapuram Nedumpally', address: 'Sreekrishnapuram, Palakkad, Kerala', description: 'The Sreekrishnapuram family collection.' },
  { shortCode: 'DLHY', name: 'Delhi Nedumpally', address: 'Delhi', description: 'The Delhi branch of the family collection.' },
];

const CATEGORY_SEED = [
  'Fiction', 'Non-fiction', 'Literature & Poetry', 'History & Culture', 'Biography & Memoir', 'Religion & Philosophy',
  'Science & Technology', 'Computer Science', 'Mathematics', 'Economics & Management', 'Children & Young Readers',
  'Reference', 'Music', 'Films & Documentaries', 'Discourses & Lectures', 'Family Archive',
];

async function run() {
  await connectDb();

  for (const h of HOME_SEED) {
    await Home.updateOne({ shortCode: h.shortCode }, { $setOnInsert: h }, { upsert: true });
  }
  console.log(`[seed] ${HOME_SEED.length} homes ensured.`);

  for (const name of CATEGORY_SEED) {
    await Category.updateOne({ name }, { $setOnInsert: { name } }, { upsert: true });
  }
  console.log(`[seed] ${CATEGORY_SEED.length} categories ensured.`);

  const fullName = process.env.ADMIN_FULLNAME || 'Sreekumar Nedumpally';
  const mobileRaw = process.env.ADMIN_MOBILE;
  const email = (process.env.ADMIN_EMAIL || 'sreenedumpally@gmail.com').toLowerCase();
  const password = process.env.ADMIN_PASSWORD;

  if (!mobileRaw || !password) {
    console.log('\n[seed] Skipped admin creation — set ADMIN_MOBILE and ADMIN_PASSWORD env vars (plus optionally');
    console.log('       ADMIN_FULLNAME / ADMIN_EMAIL) and re-run `npm run seed` to create the first administrator.');
  } else {
    const mobile = normalizeMobile(mobileRaw);
    if (!mobile) throw new Error(`ADMIN_MOBILE "${mobileRaw}" is not a valid phone number.`);
    let admin = await User.findOne({ mobile });
    if (admin) {
      admin.role = 'admin';
      admin.status = 'active';
      if (!admin.libraryUserNumber) admin.libraryUserNumber = 'NEDU_' + String(await nextSeq('libraryUserNumber')).padStart(4, '0');
      await admin.save();
      console.log(`[seed] Existing user ${mobile} promoted to active admin (${admin.libraryUserNumber}).`);
    } else {
      const passwordHash = await hashPassword(password);
      const libraryUserNumber = 'NEDU_' + String(await nextSeq('libraryUserNumber')).padStart(4, '0');
      admin = await User.create({
        fullName, mobile, email, passwordHash, role: 'admin', status: 'active',
        libraryUserNumber, consentAt: new Date(), approvedAt: new Date(),
      });
      console.log(`[seed] First administrator created: ${mobile} / ${libraryUserNumber}. You can now log in.`);
    }
  }

  await disconnectDb();
}

run().catch((err) => { console.error('[seed] failed:', err); process.exit(1); });
