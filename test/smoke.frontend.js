'use strict';
/** Frontend smoke test — loads the real static app.js/styles.css through a real Express server
 *  (no MongoDB required: all /api/* calls are intercepted and answered with canned fixture data),
 *  then drives the hash router through every major view and fails on any console error or
 *  uncaught page exception. This is the closest thing to an end-to-end check available in a sandbox
 *  with no outbound access to download/run a real MongoDB instance. */
const path = require('path');
const http = require('http');
const { chromium } = require('playwright');
const { createApp } = require('../server');

const HOME_ID = '64b000000000000000000001';
const CAT_ID = '64b000000000000000000002';
const ITEM_ID = '64b000000000000000000003';
const USER_ID = '64b000000000000000000004';
const LOAN_ID = '64b000000000000000000005';
const FINE_ID = '64b000000000000000000006';
const PAYMENT_ID = '64b000000000000000000007';
const RESERVATION_ID = '64b000000000000000000009';

const HOME = { _id: HOME_ID, shortCode: 'KPM', name: 'Koppam Nedumpally', address: 'Koppam, Palakkad', contact: '', description: 'Test home', isActive: true };
const CATEGORY = { _id: CAT_ID, name: 'Fiction', isActive: true };
const POLICY = { loanDays: 30, maxActiveLoans: 3, finePerDay: 5, renewalDays: 5, libraryName: 'NeduLib', rulesText: 'Borrow responsibly.',
  upiVpa: 'nedulib-test@okhdfcbank', upiPayeeName: 'NeduLib', registrationFeeAmount: 49 };
const ITEM = { _id: ITEM_ID, itemType: 'book', title: 'Introduction to Algorithms', author: 'Cormen', isActive: true, copyCount: 2, availableCount: 1 };
const COPY = { _id: 'KPM00001', itemId: ITEM_ID, homeId: HOME_ID, status: 'available', condition: 'Good' };
const MEMBER_USER = { id: USER_ID, _id: USER_ID, fullName: 'Test Member', mobile: '+919876543210', email: 't@example.com', role: 'user', status: 'active', libraryUserNumber: 'NEDU_0001', activeLoanCount: 1, homeId: HOME_ID };
const ADMIN_USER = { id: USER_ID, _id: USER_ID, fullName: 'Admin Person', mobile: '+919876500000', email: 'admin@example.com', role: 'admin', status: 'active', libraryUserNumber: 'NEDU_0002', activeLoanCount: 0, manageHomeId: null };
// A sub-admin session — exercises the scoped admin pages (same views as a full admin, minus Audit
// Logs/Library Policies/Homes-Locations, which the sidebar and router both hide for this role).
const SUBADMIN_USER = { id: USER_ID, _id: USER_ID, fullName: 'Sub Admin Person', mobile: '+919876500001', email: 'subadmin@example.com', role: 'subadmin', status: 'active', libraryUserNumber: 'NEDU_0003', activeLoanCount: 0, manageHomeId: HOME_ID };
const LOAN = { _id: LOAN_ID, copyId: 'KPM00001', itemId: { _id: ITEM_ID, title: ITEM.title, itemType: 'book' }, userId: { _id: USER_ID, fullName: 'Test Member', libraryUserNumber: 'NEDU_0001', mobile: '+919876543210' }, status: 'active', issuedDate: '2026-11-01', dueDate: '2026-12-01', renewalCount: 0 };
// A second, already-returned loan with no review yet — exercises the Quick Book Review dropdown
// (GET /api/loans/mine -> status:'returned' && !feedbackGiven is what Views.feedbackForm filters on).
const LOAN2_ID = '64b000000000000000000008';
const LOAN2 = { _id: LOAN2_ID, copyId: 'KPM00002', itemId: { _id: ITEM_ID, title: ITEM.title, itemType: 'book' }, userId: { _id: USER_ID, fullName: 'Test Member', libraryUserNumber: 'NEDU_0001', mobile: '+919876543210' }, status: 'returned', feedbackGiven: false, issuedDate: '2026-10-01', dueDate: '2026-10-31', returnedDate: '2026-10-29', renewalCount: 0 };
const FINE = { _id: FINE_ID, userId: { _id: USER_ID, fullName: 'Test Member', libraryUserNumber: 'NEDU_0001' }, daysOverdue: 3, ratePerDay: 5, amount: 15, status: 'unpaid', createdAt: new Date().toISOString() };
const PAYMENT = { _id: PAYMENT_ID, userId: { _id: USER_ID, fullName: 'Test Member' }, amount: 15, method: 'upi', status: 'awaiting_confirmation', reference: 'UTR123' };
const RESERVATION = { _id: RESERVATION_ID, itemId: { _id: ITEM_ID, title: ITEM.title, itemType: 'book' }, userId: { _id: USER_ID, fullName: 'Test Member', libraryUserNumber: 'NEDU_0001', mobile: '+919876543210' }, status: 'waiting', position: 1, createdAt: new Date().toISOString() };
// Reading history & recommendations: a single recommended title with a `reason` field, exactly the
// shape recommendationsService.getRecommendationsForUser() returns, so the Dashboard/My Books pages'
// "Recommended for you" section actually has something to render during the page-load checks below.
const RECO_ITEM = { _id: '64b00000000000000000000a', itemType: 'book', title: 'The Pragmatic Programmer', author: 'Hunt & Thomas', isActive: true, copyCount: 1, availableCount: 1, reason: 'author' };

/** Minimal fixture router: matches method+path(prefix) and returns JSON. */
function fixtureFor(method, url) {
  const u = new URL(url);
  const p = u.pathname;
  const match = (pattern) => p === pattern || p.startsWith(pattern + '/');
  if (p === '/api/homes') return { homes: [HOME] };
  if (p === '/api/categories') return { categories: [CATEGORY] };
  if (p === '/api/policy') return { policy: POLICY };
  if (p === '/api/auth/me') {
    if (global.__asAdmin === 'subadmin') return { user: SUBADMIN_USER };
    if (global.__asAdmin === true) return { user: ADMIN_USER };
    if (global.__asAdmin === false) return { user: MEMBER_USER };
    const e = new Error('unauth'); e.status = 401; throw e;
  }
  if (p === '/api/items' && method === 'GET') return { items: [ITEM], total: 1 };
  if (match('/api/items') && method === 'GET') {
    // __itemFullyIssued (set only by the reservation click-through check below) simulates every copy
    // being checked out, so the item-detail page's "Reserve this title" button actually renders.
    const copy = global.__itemFullyIssued ? { ...COPY, status: 'issued' } : COPY;
    return { item: ITEM, copies: [{ ...copy, homeId: HOME }], waitingCount: 0, myReservation: null };
  }
  if (p.startsWith('/api/copies/') && method === 'GET') return { copy: COPY, item: ITEM, home: HOME };
  if (p === '/api/copies' && method === 'GET') return { copies: [{ ...COPY, itemId: ITEM, homeId: HOME }] };
  if (p === '/api/loans/mine') return { loans: [LOAN, LOAN2] };
  if (p.startsWith('/api/loans/') && p.endsWith('/feedback') && method === 'POST') return { ok: true };
  if (p === '/api/loans' && method === 'GET') return { loans: [LOAN], today: '2026-11-30' };
  if (p === '/api/fines/mine') return { fines: [FINE] };
  if (p === '/api/fines' && method === 'GET') return { fines: [FINE] };
  if (p === '/api/payments' && method === 'GET') return { payments: [PAYMENT] };
  if (p === '/api/payments/mine') return { payments: [PAYMENT] };
  if (p === '/api/users' && method === 'GET') return { users: [MEMBER_USER, ADMIN_USER] };
  if (p === '/api/stats') return {
    totalItems: 12, totalCopies: 20, available: 15, issued: 5, overdue: 1, activeUsers: 8, pendingUsers: 2,
    outstandingFinesTotal: 15, outstandingFinesCount: 1,
    itemsByHome: [{ home: 'Koppam Nedumpally', count: 10 }], itemsByCategory: [{ category: 'Fiction', count: 5 }],
    recentIssues: [LOAN], recentReturns: [], monthly: [{ month: '2026-11', issues: 3, returns: 2 }],
  };
  if (p === '/api/audit') return { logs: [{ createdAt: new Date().toISOString(), actorName: 'Admin', action: 'user.approved', entityType: 'user', entityId: USER_ID }], total: 1 };
  if (p === '/api/mail-log') return { failed: [], summary: { failedOutstanding: 0, failedRecent: 0, sentRecent: 3 } };
  if (p === '/api/reservations/mine') return { reservations: [RESERVATION] };
  if (p === '/api/reservations' && method === 'GET') return { reservations: [RESERVATION] };
  if (p === '/api/reservations' && method === 'POST') return { reservation: RESERVATION, position: 1 };
  if (p.startsWith('/api/reservations/') && method === 'DELETE') return { reservation: RESERVATION, promotion: { promoted: false } };
  if (p === '/api/recommendations/mine') return { recommendations: [RECO_ITEM] };
  if (p === '/api/auth/setup-status') return { available: true };
  if (p === '/api/auth/bootstrap-admin' && method === 'POST') return { ok: true, libraryUserNumber: 'NEDU_0001', message: 'Administrator account created — you can now sign in.' };
  if (p.startsWith('/api/reports/')) return { title: 'Test Report', columns: [{ key: 'a', label: 'A' }], rows: [{ a: 1 }], range: { from: '2026-11-01', to: '2026-11-30' } };
  if (p === '/api/loans/checkout-preview' && method === 'POST') return { item: ITEM, home: HOME, blockers: [], dueDate: '2026-12-30' };
  if (p === '/api/loans/return-preview' && method === 'POST') return { item: ITEM, home: HOME, loan: LOAN, borrower: MEMBER_USER, daysOverdue: 2, fineAmount: 10, ratePerDay: 5 };
  return { ok: true };
}

async function run() {
  const app = createApp();
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium', args: ['--use-fake-ui-for-media-stream'] });
  const errors = [];
  let failures = 0;

  async function checkPage(label, hash, { asAdmin = null } = {}) {
    global.__asAdmin = asAdmin;
    const context = await browser.newContext();
    const page = await context.newPage();
    const pageErrors = [];
    // Real bugs only: uncaught JS exceptions, and console.error calls that aren't just the sandbox
    // blocking outbound CDN requests (Google Fonts / cdnjs are unreachable here but will work on a
    // real host with normal internet access — that's a sandbox network limitation, not an app bug).
    page.on('pageerror', (err) => pageErrors.push(String(err)));
    page.on('console', (msg) => {
      if (msg.type() !== 'error') return;
      const text = msg.text();
      if (/Failed to load resource|ERR_TUNNEL_CONNECTION_FAILED|net::ERR_/.test(text)) return;
      pageErrors.push(text);
    });
    // Stub out the CDN libraries (unreachable in this sandbox's network) with minimal fakes so the
    // app code that calls them still runs and can be checked for its OWN bugs, rather than every
    // page failing on "Chart is not defined" etc. A real deployment reaches the real CDNs fine.
    await page.route('**/fonts.googleapis.com/**', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
    await page.route('**cdnjs.cloudflare.com/ajax/libs/qrcodejs/**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript',
      body: `window.QRCode=function(el,opts){var img=document.createElement('img');img.width=opts.width;img.height=opts.height;img.src='data:image/png;base64,iVBORw0KGgo=';el.appendChild(img);};window.QRCode.CorrectLevel={L:1,M:0,Q:3,H:2};` }));
    await page.route('**cdnjs.cloudflare.com/ajax/libs/jsqr/**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: `window.jsQR=function(){return null;};` }));
    await page.route('**cdnjs.cloudflare.com/ajax/libs/Chart.js/**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript',
      body: `window.Chart=function(ctx,cfg){this.ctx=ctx;this.cfg=cfg;};` }));
    await page.route('**cdnjs.cloudflare.com/ajax/libs/jspdf/**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript',
      body: `window.jspdf={jsPDF:function(){this.text=function(){return this;};this.autoTable=function(){return this;};this.save=function(){};}};` }));
    await page.route('**cdnjs.cloudflare.com/ajax/libs/jspdf-autotable/**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript', body: `` }));
    await page.route('**cdnjs.cloudflare.com/ajax/libs/xlsx/**', (route) => route.fulfill({ status: 200, contentType: 'application/javascript',
      body: `window.XLSX={utils:{json_to_sheet:function(){return {};},book_new:function(){return {};},book_append_sheet:function(){}},writeFile:function(){}};` }));
    await page.route('**/api/**', async (route) => {
      const req = route.request();
      try {
        const body = fixtureFor(req.method(), req.url());
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
      } catch (e) {
        await route.fulfill({ status: e.status || 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'ERR', message: e.message } }) });
      }
    });
    await page.goto(`${base}/#${hash}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(300);
    const bodyText = await page.textContent('body').catch(() => '');
    const hasContent = bodyText && bodyText.trim().length > 20;
    if (pageErrors.length || !hasContent) {
      failures++;
      console.log(`FAIL [${label}] hash=${hash}`);
      pageErrors.forEach((e) => console.log('   console/page error:', e));
      if (!hasContent) console.log('   page appears empty');
    } else {
      console.log(`ok   [${label}] hash=${hash} (${bodyText.trim().length} chars rendered)`);
    }
    await context.close();
  }

  const publicPages = ['/', '/about', '/how-it-works', '/homes', '/collection', `/item/${ITEM_ID}`, '/support', '/login', '/register', '/forgot-password', '/setup'];
  for (const hash of publicPages) await checkPage('public', hash, { asAdmin: null });

  const memberPages = ['/dashboard', '/scan', '/my-books', '/my-reservations', '/fines', '/profile', '/feedback'];
  for (const hash of memberPages) await checkPage('member', hash, { asAdmin: false });

  const adminPages = [
    '/admin', '/admin/inventory/add', '/admin/inventory/items', '/admin/inventory/copies', '/admin/inventory/scan',
    '/admin/inventory/categories', '/admin/inventory/homes', '/admin/return', '/admin/loans/all', '/admin/loans/active',
    '/admin/loans/overdue', '/admin/reservations/all', '/admin/users/all', '/admin/users/pending', '/admin/fines', '/admin/payments',
    '/admin/payments/history', '/admin/reports/issues', '/admin/reports/home_inventory', '/admin/policies', '/admin/audit', '/admin/mail-log',
  ];
  for (const hash of adminPages) await checkPage('admin', hash, { asAdmin: true });

  // A sub-admin sees the same scoped pages (never the main-admin-only ones — those are covered by a
  // router/sidebar guard, not re-tested here) with no console errors. Reservations IS shown to a
  // sub-admin (it's intentionally not home-scoped — see reservationsService.listAll).
  const subadminPages = [
    '/admin', '/admin/inventory/add', '/admin/inventory/items', '/admin/inventory/copies', '/admin/inventory/scan',
    '/admin/return', '/admin/loans/all', '/admin/reservations/all', '/admin/users/all', '/admin/users/pending', '/admin/fines', '/admin/payments',
    '/admin/reports/issues',
  ];
  for (const hash of subadminPages) await checkPage('subadmin', hash, { asAdmin: 'subadmin' });

  /* ---------------------------------------------------------------------------------------------
     REAL FORM SUBMISSION CHECKS. The page-load checks above only prove each view renders without
     throwing — they never click Submit, so a form whose JS never actually wires up (e.g. a
     <script> tag injected via innerHTML, which the DOM spec never executes) passes them anyway and
     silently falls back to a native HTML form submission instead of calling the API. That exact bug
     shipped once already (the /setup page) and was only caught by a human hitting it in production.
     These checks click Submit for real and assert (a) the matching API endpoint was actually called,
     and (b) the browser did not perform a native navigation (which would leak the field values,
     passwords included, into the URL as a query string). */
  async function checkFormSubmits(label, hash, { asAdmin = null, fill = {}, selects = {}, checkboxes = [], submitSelector = 'button[type="submit"]', apiPathSubstring }) {
    global.__asAdmin = asAdmin;
    const context = await browser.newContext();
    const page = await context.newPage();
    let apiCalled = false;
    page.on('request', (req) => { if (req.url().includes(apiPathSubstring)) apiCalled = true; });
    await page.route('**/fonts.googleapis.com/**', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
    await page.route('**/api/**', async (route) => {
      const req = route.request();
      try { const body = fixtureFor(req.method(), req.url()); await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) }); }
      catch (e) { await route.fulfill({ status: e.status || 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'ERR', message: e.message } }) }); }
    });
    await page.goto(`${base}/#${hash}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(300);
    for (const [name, value] of Object.entries(fill)) {
      await page.fill(`[name="${name}"]`, value).catch(() => {});
    }
    for (const [name, value] of Object.entries(selects)) {
      await page.selectOption(`[name="${name}"]`, value).catch(() => {});
    }
    for (const name of checkboxes) {
      await page.check(`[name="${name}"]`).catch(() => {});
    }
    await page.click(submitSelector).catch(() => {});
    await page.waitForTimeout(300);
    const urlAfter = page.url();
    const leaked = /[?&](password|confirmPassword|setupToken)=/.test(urlAfter);
    if (!apiCalled || leaked) {
      failures++;
      console.log(`FAIL [${label}] hash=${hash} (form submit) — apiCalled=${apiCalled} leaked=${leaked} url=${urlAfter}`);
    } else {
      console.log(`ok   [${label}] hash=${hash} (form submit reaches ${apiPathSubstring}, no leak)`);
    }
    await context.close();
  }

  const formChecks = [
    { label: 'public', hash: '/login', fill: { mobile: '9876543210', password: 'testpass123' }, apiPathSubstring: '/api/auth/login' },
    { label: 'public', hash: '/register', fill: { fullName: 'Test User', mobile: '9876543211', email: 't2@example.com', address: '12 Test Lane', password: 'testpass123', confirmPassword: 'testpass123', paymentReference: '123456789012' }, selects: { homeId: HOME_ID }, checkboxes: ['consent'], apiPathSubstring: '/api/auth/register' },
    { label: 'public', hash: '/forgot-password', fill: { mobile: '9876543210' }, apiPathSubstring: '/api/auth/forgot-password' },
    { label: 'public', hash: '/setup', fill: { setupToken: 'x', fullName: 'Admin', mobile: '9876543212', email: 'a@example.com', password: 'testpass123', confirmPassword: 'testpass123' }, apiPathSubstring: '/api/auth/bootstrap-admin' },
    { label: 'public', hash: '/support', fill: { name: 'Test', email: 't3@example.com', message: 'hello' }, apiPathSubstring: '/api/contact' },
    { label: 'member', hash: '/feedback', asAdmin: false, fill: { comment: 'Really enjoyed this one, well worth the read.' }, selects: { loanId: LOAN2_ID }, apiPathSubstring: `/api/loans/${LOAN2_ID}/feedback` },
  ];
  for (const c of formChecks) await checkFormSubmits(c.label, c.hash, c);

  /* ---------------------------------------------------------------------------------------------
     USERS BULK-SELECTION TOOLBAR CHECK. Confirms the checkbox + top-toolbar flow added for admin
     "Edit email" actually wires up and reaches the real endpoint — not just that the page renders
     (checkPage above already proves that), the same "click it for real" reasoning as the form-submit
     checks above. */
  async function checkUsersBulkEditEmail() {
    global.__asAdmin = true;
    const context = await browser.newContext();
    const page = await context.newPage();
    let apiCalled = false;
    page.on('request', (req) => { if (req.url().includes('/admin-edit') && req.method() === 'PATCH') apiCalled = true; });
    await page.route('**/fonts.googleapis.com/**', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
    await page.route('**/api/**', async (route) => {
      const req = route.request();
      try { const body = fixtureFor(req.method(), req.url()); await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) }); }
      catch (e) { await route.fulfill({ status: e.status || 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'ERR', message: e.message } }) }); }
    });
    await page.goto(`${base}/#/admin/users/all`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(300);
    await page.check('.user-check >> nth=0').catch(() => {});
    await page.click('#users-bulk-edit-email').catch(() => {});
    await page.waitForTimeout(150);
    await page.fill('#edit-field-value', 'updated@example.com').catch(() => {});
    await page.click('#user-field-edit-save').catch(() => {});
    await page.waitForTimeout(300);
    if (!apiCalled) {
      failures++;
      console.log('FAIL [admin] users bulk "Edit email" — the admin-edit endpoint was never called');
    } else {
      console.log('ok   [admin] users bulk "Edit email" reaches PATCH /api/users/:id/admin-edit');
    }
    await context.close();
  }
  await checkUsersBulkEditEmail();

  /* ---------------------------------------------------------------------------------------------
     RESERVE-A-TITLE CLICK-THROUGH. Same "click it for real" reasoning: checkPage above only proves
     the item-detail page renders without throwing, not that clicking "Reserve this title" (a plain
     <button onclick=...>, not a <form> submit, so it isn't covered by checkFormSubmits) actually
     reaches the real POST /api/reservations endpoint. */
  async function checkReserveClickThrough() {
    global.__asAdmin = false;
    global.__itemFullyIssued = true; // makes the item-detail fixture report zero available copies
    const context = await browser.newContext();
    const page = await context.newPage();
    let apiCalled = false;
    page.on('request', (req) => { if (req.url().includes('/api/reservations') && req.method() === 'POST') apiCalled = true; });
    await page.route('**/fonts.googleapis.com/**', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
    await page.route('**/api/**', async (route) => {
      const req = route.request();
      try { const body = fixtureFor(req.method(), req.url()); await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) }); }
      catch (e) { await route.fulfill({ status: e.status || 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'ERR', message: e.message } }) }); }
    });
    await page.goto(`${base}/#/item/${ITEM_ID}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(300);
    await page.click('button:has-text("Reserve this title")').catch(() => {});
    await page.waitForTimeout(300);
    if (!apiCalled) {
      failures++;
      console.log('FAIL [member] "Reserve this title" — POST /api/reservations was never called');
    } else {
      console.log('ok   [member] "Reserve this title" reaches POST /api/reservations');
    }
    await context.close();
    global.__itemFullyIssued = false;
  }
  await checkReserveClickThrough();

  const totalChecks = publicPages.length + memberPages.length + adminPages.length + subadminPages.length + formChecks.length + 2;
  await browser.close();
  server.close();
  console.log(`\n${failures ? 'FAILED' : 'ALL PASSED'}: ${totalChecks - failures}/${totalChecks} checks clean`);
  process.exit(failures ? 1 : 0);
}

run().catch((e) => { console.error('smoke test crashed:', e); process.exit(1); });
