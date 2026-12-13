'use strict';
const config = require('../config');
const MailLog = require('../models/MailLog');

/* =======================================================================================
   Notification provider adapter. The rest of the app calls Notify.email(...)/Notify.sms(...)
   and never touches the Brevo API directly — swapping Brevo for SendGrid/Mailgun/Twilio/MSG91
   later means rewriting only this file. See SETUP.md for how to configure Brevo.

   This used to be Gmail SMTP via nodemailer. It was replaced because Render's free web-service
   tier blocks ALL outbound SMTP traffic on ports 25, 465, and 587 (confirmed against Render's own
   changelog; in effect since September 2025) — every single send attempt failed with a plain
   connection timeout, which is exactly what the admin Mail Log (System → Mail Log) showed: 9
   failures, every one "Connection timeout", 0 ever sent. That also means every earlier mail-
   reliability fix (connection pooling, timeouts, the mailFrom/From-address fix) was never actually
   wrong — the connection never left the box for any of them to matter. Brevo's transactional email
   API is plain HTTPS (port 443), which Render's free tier does not block, so this needs no Render
   plan upgrade. See SETUP.md for how to sign up, verify a sender address, and get an API key.
   ======================================================================================= */

const BREVO_ENDPOINT = 'https://api.brevo.com/v3/smtp/email';

function brevoConfigured() {
  return !!(config.brevo.apiKey && config.brevo.senderEmail);
}

/** Posts one email through Brevo's transactional email API (https://developers.brevo.com/reference/
 *  sendtransacemail). Throws on any network failure, timeout, or non-2xx response, with enough
 *  detail attached (read by describeMailError below) that the admin Mail Log can show a real,
 *  specific reason — e.g. a bad API key or an unverified sender — instead of a generic "failed". */
async function brevoSend({ to, subject, html }) {
  if (!brevoConfigured()) throw new Error('Brevo is not configured (BREVO_API_KEY/BREVO_SENDER_EMAIL unset)');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12_000);
  let res;
  try {
    res = await fetch(BREVO_ENDPOINT, {
      method: 'POST',
      headers: { 'api-key': config.brevo.apiKey, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        sender: { name: config.brevo.senderName, email: config.brevo.senderEmail },
        to: [{ email: to }],
        subject,
        htmlContent: html,
      }),
      signal: ctrl.signal,
    });
  } finally {
    clearTimeout(timer);
  }
  let body = null;
  try { body = await res.json(); } catch (e) { /* a non-JSON body (e.g. an HTML error page) is fine to ignore */ }
  if (!res.ok) {
    const err = new Error((body && (body.message || body.code)) || `Brevo API returned HTTP ${res.status}`);
    err.httpStatus = res.status;
    err.brevoCode = body && body.code;
    throw err;
  }
  return body || {};
}

function wrapHtml(title, bodyHtml) {
  return `<!doctype html><html><body style="margin:0;background:#f3efe4;font-family:Georgia,'Times New Roman',serif;color:#24302a">
    <div style="max-width:560px;margin:0 auto;padding:28px 24px">
      <div style="font-size:12px;letter-spacing:.14em;text-transform:uppercase;color:#6b7a6f;margin-bottom:4px">NeduLib</div>
      <div style="font-size:13px;color:#8a7b5c;margin-bottom:20px">Nedumpally Family Library</div>
      <div style="background:#ffffff;border:1px solid #e4dcc4;border-radius:10px;padding:24px">
        <h2 style="margin:0 0 14px;font-size:18px;color:#1f3d2e">${title}</h2>
        <div style="font-size:14px;line-height:1.6">${bodyHtml}</div>
      </div>
      <div style="font-size:11px;color:#9a9284;margin-top:16px">This is an automated message from NeduLib. For help, contact Sreekumar Nedumpally at
        <a href="mailto:sreenedumpally@gmail.com" style="color:#1f3d2e">sreenedumpally@gmail.com</a>.</div>
    </div></body></html>`;
}

/** Every attempt — success or failure — is written to MailLog (see that model's comment for why).
 *  That write itself is best-effort: if Mongo is briefly unavailable, the email still gets sent (or
 *  not) exactly as before, it just won't have a retry record for this one attempt. */
async function sendMail({ to, subject, title, bodyHtml }) {
  const html = wrapHtml(title || subject, bodyHtml);
  if (!brevoConfigured()) {
    console.log(`[mailer:DEV] would send to=${to} subject="${subject}"\n${bodyHtml.replace(/<[^>]+>/g, ' ')}`);
    return { delivered: false, dev: true };
  }
  try {
    const info = await brevoSend({ to, subject, html });
    MailLog.create({ to, subject, html, status: 'sent', attempts: 1, sentAt: new Date() }).catch(() => {});
    return { delivered: true, messageId: info.messageId };
  } catch (err) {
    // Full error object (not just .message) to the console — a bad API key, an unverified sender,
    // and a timeout all look identical from .message alone, and distinguishing them is the whole
    // point of being able to diagnose "why is mail slow/failing" from Render's logs.
    console.error('[mailer] send failed:', err);
    MailLog.create({ to, subject, html, status: 'failed', attempts: 1, lastError: describeMailError(err) }).catch(() => {});
    return { delivered: false, error: err.message };
  }
}

/** Brevo errors carry an HTTP status plus a `{code, message}` JSON body — e.g. 401 for a bad/
 *  revoked API key, 400 "invalid_parameter"/"unauthorized sender" for a sender address that was
 *  never verified in the Brevo dashboard. Those are pinned down here so the admin-visible Mail Log
 *  (see misc.routes.js `GET /mail-log`) shows something actionable rather than a generic "failed". */
function describeMailError(err) {
  if (err && err.name === 'AbortError') return 'Request to Brevo timed out after 12s';
  const parts = [String((err && err.message) || err)];
  if (err && err.httpStatus) parts.push(`(HTTP ${err.httpStatus})`);
  if (err && err.brevoCode) parts.push(`[${err.brevoCode}]`);
  return parts.join(' ').slice(0, 500);
}

const MAX_MAIL_ATTEMPTS = 6;

/** Re-attempts every not-yet-sent MailLog row that hasn't already hit the attempt ceiling. Safe to
 *  call as often as you like — a row already `status:'sent'` is never touched again, and each retry
 *  updates the same row rather than creating a new one. Wired into server.js to run automatically
 *  every few minutes, so a mail that failed because of a transient network hiccup gets delivered on
 *  its own without anyone needing to notice or do anything. */
async function retryFailedMail() {
  if (!brevoConfigured()) return { attempted: 0, sent: 0 }; // no Brevo API key configured yet — nothing to retry
  const rows = await MailLog.find({ status: 'failed', attempts: { $lt: MAX_MAIL_ATTEMPTS } }).limit(50);
  let sent = 0;
  for (const row of rows) {
    try {
      await brevoSend({ to: row.to, subject: row.subject, html: row.html });
      row.status = 'sent';
      row.sentAt = new Date();
      row.attempts += 1;
      await row.save();
      sent++;
      console.log(`[mailer] retry succeeded for "${row.subject}" to ${row.to} (attempt ${row.attempts})`);
    } catch (err) {
      row.attempts += 1;
      row.lastError = describeMailError(err);
      await row.save();
    }
  }
  if (rows.length) console.log(`[mailer] retry pass: ${sent}/${rows.length} delivered`);
  return { attempted: rows.length, sent };
}

const Notify = {
  /** New member registered — tell every admin so one of them can approve. `registrationFee`, when
   *  given, is the { amount, reference } the member submitted alongside their UPI QR payment. */
  async adminNewRegistration(user, registrationFee) {
    const approveUrl = `${config.publicAppUrl}/#/admin/users/pending`;
    return Promise.all(config.adminNotifyEmails.map((to) => sendMail({
      to, subject: `NeduLib — new member awaiting approval: ${user.fullName}`,
      title: 'A new member is waiting for approval',
      bodyHtml: `<p><strong>${esc(user.fullName)}</strong> just registered with mobile ${esc(user.mobile)} and email ${esc(user.email)}.</p>
        <p>They cannot sign in or borrow anything until an administrator grants access.</p>
        ${registrationFee ? `<p>Registration fee: <strong>₹${registrationFee.amount}</strong> — reference <strong>${esc(registrationFee.reference || '(none given)')}</strong>. Confirm it under Fines &amp; Payments → Payments once you've checked it arrived.</p>` : ''}
        <p><a href="${approveUrl}" style="color:#1f3d2e;font-weight:bold">Review pending members →</a></p>`,
    })));
  },
  /** Admin approved — tell the member they can now log in, with their new library number. */
  async userApproved(user) {
    return sendMail({
      to: user.email, subject: 'NeduLib — your account is approved',
      title: `Welcome to NeduLib, ${user.fullName.split(' ')[0]}`,
      bodyHtml: `<p>Your account has been reviewed and approved. You can now sign in with your mobile number and password.</p>
        <p>Your library user number is <strong style="font-family:monospace;font-size:15px">${esc(user.libraryUserNumber)}</strong> — you can quote this at any family home's library.</p>
        <p><a href="${config.publicAppUrl}/#/login" style="color:#1f3d2e;font-weight:bold">Sign in →</a></p>`,
    });
  },
  async userRejected(user, reason) {
    return sendMail({
      to: user.email, subject: 'NeduLib — registration not approved',
      title: 'Your registration was not approved',
      bodyHtml: `<p>An administrator reviewed your NeduLib registration and did not approve it${reason ? `: <em>${esc(reason)}</em>` : '.'}</p>
        <p>If you believe this is a mistake, please contact Sreekumar Nedumpally at sreenedumpally@gmail.com.</p>`,
    });
  },
  async checkoutConfirmation(user, { title, code, dueDate, issuedAt }) {
    const stamp = fmtStamp(issuedAt);
    return sendMail({ to: user.email, subject: `NeduLib — you borrowed "${title}"`, title: 'Checkout confirmed',
      bodyHtml: `<p>You borrowed <strong>${esc(title)}</strong> (${esc(code)})${stamp ? ` on <strong>${stamp}</strong>` : ''}. Please return it by <strong>${dueDate}</strong>.</p>
        <p>You may renew once for 5 extra days, if requested on or before the due date.</p>` });
  },
  async dueSoonReminder(user, { title, code, dueDate }) {
    return sendMail({ to: user.email, subject: `NeduLib — "${title}" is due soon`, title: 'A due date is approaching',
      bodyHtml: `<p><strong>${esc(title)}</strong> (${esc(code)}) is due back on <strong>${dueDate}</strong>.</p>` });
  },
  async overdueNotice(user, { title, code, dueDate }) {
    return sendMail({ to: user.email, subject: `NeduLib — "${title}" is overdue`, title: 'An item is overdue',
      bodyHtml: `<p><strong>${esc(title)}</strong> (${esc(code)}) was due on <strong>${dueDate}</strong> and is now overdue. A fine of ₹5/day is accruing.</p>` });
  },
  async returnConfirmation(user, { title, code, fineAmount, returnedAt }) {
    const stamp = fmtStamp(returnedAt);
    return sendMail({ to: user.email, subject: `NeduLib — "${title}" returned`, title: 'Return confirmed',
      bodyHtml: `<p><strong>${esc(title)}</strong> (${esc(code)}) was marked as returned${stamp ? ` on <strong>${stamp}</strong>` : ''}. ${fineAmount > 0 ? `An overdue fine of ₹${fineAmount} has been recorded.` : 'No fine is due — thank you for returning it on time.'}</p>` });
  },
  /** Sent right after a return is processed — invites the member to leave at least one line about
   *  the material, for the item's "member feedback" section. */
  async feedbackRequest(user, { title, code, loanId }) {
    const url = `${config.publicAppUrl}/#/my-books`;
    return sendMail({ to: user.email, subject: `NeduLib — how was "${title}"?`, title: 'Tell us what you thought',
      bodyHtml: `<p>Thanks for returning <strong>${esc(title)}</strong> (${esc(code)}). Could you leave at least one line about it for other family members browsing the collection?</p>
        <p><a href="${url}" style="color:#1f3d2e;font-weight:bold">Leave feedback →</a></p>` });
  },
  async renewalConfirmation(user, { title, code, newDueDate }) {
    return sendMail({ to: user.email, subject: `NeduLib — "${title}" renewed`, title: 'Renewal confirmed',
      bodyHtml: `<p><strong>${esc(title)}</strong> (${esc(code)}) has been renewed. New due date: <strong>${newDueDate}</strong>.</p>` });
  },
  async fineGenerated(user, { title, amount }) {
    return sendMail({ to: user.email, subject: `NeduLib — outstanding fine of ₹${amount}`, title: 'A fine is due',
      bodyHtml: `<p>An overdue fine of <strong>₹${amount}</strong> was recorded for <strong>${esc(title)}</strong>. You can view payment options under Fines & Payments in your dashboard.</p>` });
  },
  async passwordReset(user, resetUrl) {
    return sendMail({
      to: user.email, subject: 'NeduLib — reset your password', title: 'Reset your password',
      bodyHtml: `<p>We received a request to reset the password for your NeduLib account.</p>
        <p><a href="${resetUrl}" style="color:#1f3d2e;font-weight:bold">Reset your password →</a> (this link expires in 30 minutes)</p>
        <p>If you didn't request this, you can safely ignore this email.</p>` });
  },
  async paymentConfirmation(user, { amount, receiptNo }) {
    return sendMail({ to: user.email, subject: `NeduLib — payment received (₹${amount})`, title: 'Payment confirmed',
      bodyHtml: `<p>We've recorded your payment of <strong>₹${amount}</strong>. Receipt number: <strong>${esc(receiptNo)}</strong>.</p>` });
  },
  /** Reservation placed — confirms their place in line. See Reservation.js for the full lifecycle. */
  async reservationPlaced(user, { title, position }) {
    return sendMail({ to: user.email, subject: `NeduLib — reserved "${title}"`, title: 'Reservation confirmed',
      bodyHtml: `<p>You're <strong>#${position}</strong> in line for <strong>${esc(title)}</strong>. We'll email you the moment a copy is held just for you.</p>
        <p>You can check your place in line, or cancel, from My Reservations in your dashboard.</p>` });
  },
  /** A copy just became available and is being held just for this member until `expiresAt`. */
  async reservationReady(user, { title, code, expiresAt }) {
    const deadline = fmtStamp(expiresAt);
    return sendMail({ to: user.email, subject: `NeduLib — "${title}" is ready for you`, title: 'Your reservation is ready',
      bodyHtml: `<p>A copy of <strong>${esc(title)}</strong> (${esc(code)}) is now being held just for you.</p>
        <p>Please scan it under Scan &amp; Borrow${deadline ? ` by <strong>${deadline}</strong>` : ' soon'} — after that, the hold moves to the next member in line.</p>` });
  },
  /** The hold lapsed before they collected it — the copy has moved on to the next person in line
   *  (or back to general availability if nobody else was waiting). */
  async reservationExpired(user, { title }) {
    return sendMail({ to: user.email, subject: `NeduLib — your hold on "${title}" has expired`, title: 'Reservation hold expired',
      bodyHtml: `<p>The hold on your reserved copy of <strong>${esc(title)}</strong> expired before it was collected, so it has moved on to the next member waiting (or become available to everyone, if no one else was in line).</p>
        <p>You're welcome to place a new reservation any time from the title's page.</p>` });
  },
};

function esc(s) { return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function fmtStamp(d) {
  if (!d) return '';
  try { return new Date(d).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: config.timezone }); }
  catch (e) { return ''; }
}

module.exports = { Notify, sendMail, retryFailedMail };
