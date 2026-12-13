/* =====================================================================================================
   NeduLib — frontend application shell. Talks to the Express/MongoDB backend via fetch() against
   /api/*; the JWT access token lives in an httpOnly cookie set by the server (see server.js), so
   every call here just needs `credentials:'include'`.
   ===================================================================================================== */
"use strict";

/* ---------------------------------------------------------------------------------------------------
   0. API CLIENT
--------------------------------------------------------------------------------------------------- */
const Api = {
  async _call(method, path, body) {
    const res = await fetch(path, {
      method, credentials: "include",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    let data = null;
    try { data = await res.json(); } catch (e) { /* no body */ }
    // A 401 while we believed we were signed in means the session ended server-side (idle-expired
    // token, or the cookie was cleared by a browser/tab close elsewhere) — tell the user and send them
    // back to sign in, rather than letting the page silently keep failing every call. A 401 on the
    // login call itself (State.user is still null at that point) is just "wrong password", handled
    // normally below.
    if (res.status === 401 && path !== "/api/auth/login") handleSessionExpired();
    if (!res.ok) {
      const msg = data && data.error ? data.error.message : `Request failed (${res.status})`;
      const err = new Error(msg); err.status = res.status; err.code = data && data.error ? data.error.code : null;
      throw err;
    }
    return data;
  },
  get(path) { return this._call("GET", path); },
  post(path, body) { return this._call("POST", path, body || {}); },
  patch(path, body) { return this._call("PATCH", path, body || {}); },
  del(path) { return this._call("DELETE", path); },
};

/* ---------------------------------------------------------------------------------------------------
   1. GLOBAL STATE
--------------------------------------------------------------------------------------------------- */
const State = {
  user: null,          // current session's user, or null if signed out
  homes: [],
  categories: [],
  policy: null,
  booted: false,
};

const isAdmin = () => State.user && State.user.role === "admin" && State.user.status === "active";
// Full admin OR a home-scoped sub-admin — used for every admin-area page except the handful that
// stay main-admin-only (Library Policies, Homes/Locations, Audit Logs, role changes, deleting a user).
const isStaff = () => State.user && (State.user.role === "admin" || State.user.role === "subadmin") && State.user.status === "active";
const isSubadmin = () => State.user && State.user.role === "subadmin" && State.user.status === "active";
const isActiveUser = () => State.user && State.user.status === "active";

function requireAuthRedirect() {
  if (!State.user) { location.hash = "#/login"; return false; }
  return true;
}

/* ---------------------------------------------------------------------------------------------------
   1.5 IDLE TIMEOUT + SLIDING SESSION
   Signs a member out automatically after 10 minutes with no mouse/keyboard/touch activity anywhere on
   the page — "closing the tab" is approximated by making the access-token cookie a session cookie
   (server-side, see auth.routes.js) so it's also cleared once the browser itself is fully closed,
   which is as close as a plain cookie can get to a true per-tab signal. While the user IS active, a
   lightweight "touch" call re-signs the access token every few minutes so a real, continuous work
   session is never interrupted by the token's own shorter absolute expiry.
--------------------------------------------------------------------------------------------------- */
const IDLE_LIMIT_MS = 10 * 60 * 1000;
const TOUCH_INTERVAL_MS = 4 * 60 * 1000;
let _lastActivityAt = Date.now();
let _lastTouchAt = 0;
let _sessionNoticeShown = false;

function markActivity() { _lastActivityAt = Date.now(); }
["mousedown", "mousemove", "keydown", "scroll", "touchstart", "click"].forEach((evt) =>
  document.addEventListener(evt, markActivity, { passive: true })
);

async function signOutForInactivity() {
  if (!State.user) return;
  State.user = null;
  try { await Api.post("/api/auth/logout"); } catch (e) {}
  try { const hr = await Api.get("/api/homes"); State.homes = hr.homes; } catch (e) {}
  Toast.error("You were signed out after 10 minutes of inactivity, to keep your account secure. Please sign in again.");
  location.hash = "#/login";
  Router.resolve();
}

/** Called from Api._call whenever a request comes back 401 while we thought we were signed in — e.g.
 *  the idle timer's own touch call finds the token already expired, or another tab signed out. */
function handleSessionExpired() {
  if (!State.user || _sessionNoticeShown) return;
  _sessionNoticeShown = true;
  State.user = null;
  Toast.error("Your session has ended. Please sign in again.");
  if ((location.hash.slice(1) || "/").split("?")[0] !== "/login") location.hash = "#/login";
  Router.resolve();
  setTimeout(() => { _sessionNoticeShown = false; }, 3000);
}

setInterval(() => {
  if (!State.user) return;
  const idleFor = Date.now() - _lastActivityAt;
  if (idleFor >= IDLE_LIMIT_MS) { signOutForInactivity(); return; }
  if (Date.now() - _lastTouchAt >= TOUCH_INTERVAL_MS) {
    _lastTouchAt = Date.now();
    Api.post("/api/auth/touch").catch(() => {});
  }
}, 30 * 1000);

/* ---------------------------------------------------------------------------------------------------
   2. SMALL HELPERS
--------------------------------------------------------------------------------------------------- */
function esc(s) { return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }
function money(n) { return "₹" + Number(n || 0).toLocaleString("en-IN"); }
function fmtDate(ymd) {
  if (!ymd || ymd === "—") return "—";
  const [y, m, d] = ymd.split("-");
  return `${d} ${["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"][Number(m) - 1]} ${y}`;
}
function fmtDateTime(iso) { return iso ? new Date(iso).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : "—"; }
const TYPE_LABEL = { book: "Book", cd: "CD", dvd: "DVD", cassette: "Audio cassette", other: "Other media" };
const LANGUAGE_OPTIONS = ["English", "Hindi", "Malayalam", "Tamil", "Kannada", "Telugu", "Marathi", "Bengali", "Gujarati", "Punjabi", "Urdu", "Sanskrit", "Other"];

/** Builds a password field with a show/hide eye-icon toggle. Used everywhere a password is entered
 *  (register, login, reset, first-admin-setup) instead of a bare <input type="password">. */
function pwInput(name, { label, required = true, minlength, autocomplete } = {}) {
  return `<div class="form-group">
    <label>${esc(label)}</label>
    <div class="password-wrap">
      <input type="password" name="${esc(name)}" ${required ? "required" : ""} ${minlength ? `minlength="${minlength}"` : ""} ${autocomplete ? `autocomplete="${esc(autocomplete)}"` : ""}>
      <button type="button" class="pw-toggle" aria-label="Show password" tabindex="-1">👁</button>
    </div>
  </div>`;
}

/** Item photo upload — markup + helpers shared by Add Item and the Edit Item modal. The photo is
 *  resized/compressed in the browser (see readImageAsCompressedDataUrl) and stored as a small data:
 *  URI on the item document itself (Item.photoUrl) — there's no separate file storage to wire up,
 *  and it survives a redeploy since nothing touches the (ephemeral) server disk. */
function photoPickerFieldHtml({ previewId, inputId, removeId, existingUrl }) {
  return `<div class="form-group">
    <label>Photo (optional)</label>
    <div class="photo-picker">
      <div class="photo-preview" id="${previewId}">${existingUrl ? `<img src="${existingUrl}" alt="">` : `<span class="photo-preview-empty">No photo</span>`}</div>
      <div class="photo-picker-controls">
        <input type="file" accept="image/*" id="${inputId}">
        <p class="help-text">JPEG or PNG — resized automatically to keep the catalogue light.</p>
        ${removeId ? `<button type="button" class="btn btn-ghost btn-sm" id="${removeId}" ${existingUrl ? "" : "hidden"}>Remove photo</button>` : ""}
      </div>
    </div>
  </div>`;
}
/** Reads an image file, downscales it to at most `maxDim` on its longest edge via a canvas, and
 *  returns a compressed JPEG data: URI — keeping even a large phone photo down to roughly 50-150KB,
 *  well inside the item photo size guard on the server. Resolves to '' if no file is given. */
function readImageAsCompressedDataUrl(file, { maxDim = 900, quality = 0.72 } = {}) {
  return new Promise((resolve, reject) => {
    if (!file) return resolve("");
    if (!file.type || !file.type.startsWith("image/")) return reject(new Error("Please choose an image file."));
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read that file."));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("Could not read that image."));
      img.onload = () => {
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          if (width >= height) { height = Math.round((height * maxDim) / width); width = maxDim; }
          else { width = Math.round((width * maxDim) / height); height = maxDim; }
        }
        const canvas = document.createElement("canvas");
        canvas.width = width; canvas.height = height;
        canvas.getContext("2d").drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL("image/jpeg", quality));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}
/** Wires a photoPickerFieldHtml() block's file input (+ optional remove button) to update a preview
 *  <div> and report the resulting data: URI (or '' once removed) back through onChange. */
function wirePhotoPicker({ inputId, previewId, removeId }, onChange) {
  const input = document.getElementById(inputId);
  const preview = document.getElementById(previewId);
  const removeBtn = removeId ? document.getElementById(removeId) : null;
  if (!input || !preview) return;
  input.addEventListener("change", async () => {
    const file = input.files[0];
    if (!file) return;
    try {
      const dataUrl = await readImageAsCompressedDataUrl(file);
      preview.innerHTML = `<img src="${dataUrl}" alt="">`;
      if (removeBtn) removeBtn.hidden = false;
      onChange(dataUrl);
    } catch (err) { Toast.error(friendlyError(err)); input.value = ""; }
  });
  if (removeBtn) removeBtn.addEventListener("click", () => {
    input.value = "";
    preview.innerHTML = `<span class="photo-preview-empty">No photo</span>`;
    removeBtn.hidden = true;
    onChange("");
  });
}

const Toast = {
  push(msg, kind) {
    const stack = document.getElementById("toast-stack");
    const el = document.createElement("div");
    el.className = "toast" + (kind ? " " + kind : "");
    el.textContent = msg;
    stack.appendChild(el);
    setTimeout(() => el.remove(), 4200);
  },
  ok(msg) { this.push(msg, "ok"); },
  error(msg) { this.push(msg, "error"); },
};
function friendlyError(err) { return (err && err.message) || "Something went wrong. Please try again."; }

const Modal = {
  open(innerHtml, { wide = false } = {}) {
    const root = document.getElementById("modal-root");
    root.innerHTML = `<div class="modal-overlay" id="modal-overlay"><div class="modal${wide ? " modal-wide" : ""}">${innerHtml}</div></div>`;
    document.getElementById("modal-overlay").addEventListener("mousedown", (e) => { if (e.target.id === "modal-overlay") Modal.close(); });
  },
  close() {
    if (window._tourViewer) { try { window._tourViewer.destroy(); } catch (e) {} window._tourViewer = null; }
    document.getElementById("modal-root").innerHTML = "";
  },
};
function confirmDialog(message, { confirmLabel = "Confirm", danger = false } = {}) {
  return new Promise((resolve) => {
    Modal.open(`
      <div class="modal-body"><p style="margin:0">${message}</p></div>
      <div class="modal-foot">
        <button class="btn btn-ghost" id="cd-cancel">Cancel</button>
        <button class="btn ${danger ? "btn-danger" : "btn-primary"}" id="cd-ok">${confirmLabel}</button>
      </div>`);
    document.getElementById("cd-cancel").onclick = () => { Modal.close(); resolve(false); };
    document.getElementById("cd-ok").onclick = () => { Modal.close(); resolve(true); };
  });
}

/* ---------------------------------------------------------------------------------------------------
   3. ROUTER — hash-based, supports :param segments and requireAuth/requireAdmin guards.
--------------------------------------------------------------------------------------------------- */
const Router = {
  routes: [],
  add(path, handler, opts = {}) {
    const paramNames = [];
    const pattern = "^" + path.replace(/:[^/]+/g, (m) => { paramNames.push(m.slice(1)); return "([^/]+)"; }) + "$";
    this.routes.push({ regex: new RegExp(pattern), paramNames, handler, opts });
  },
  async resolve() {
    const hash = location.hash.slice(1) || "/";
    const [rawPath] = hash.split("?");
    for (const r of this.routes) {
      const m = rawPath.match(r.regex);
      if (!m) continue;
      const params = {};
      r.paramNames.forEach((name, i) => (params[name] = decodeURIComponent(m[i + 1])));
      if (r.opts.requireAdmin && !isAdmin()) { location.hash = State.user ? "#/forbidden" : "#/login"; return; }
      if (r.opts.requireStaff && !isStaff()) { location.hash = State.user ? "#/forbidden" : "#/login"; return; }
      if (r.opts.requireAuth && !requireAuthRedirect()) return;
      const app = document.getElementById("app");
      app.innerHTML = UI.shell(await r.handler(params) || "");
      window.scrollTo(0, 0);
      UI.wireHeader();
      UI.wireFooter();
      return;
    }
    document.getElementById("app").innerHTML = UI.shell(Views.notFound());
    UI.wireHeader();
    UI.wireFooter();
  },
};
window.addEventListener("hashchange", () => Router.resolve());

/* ---------------------------------------------------------------------------------------------------
   4. APP BOOT
--------------------------------------------------------------------------------------------------- */
async function boot() {
  try {
    const [homesRes, catRes, policyRes] = await Promise.all([Api.get("/api/homes"), Api.get("/api/categories"), Api.get("/api/policy")]);
    State.homes = homesRes.homes; State.categories = catRes.categories; State.policy = policyRes.policy;
  } catch (e) { console.error("boot data load failed", e); }
  try {
    const me = await Api.get("/api/auth/me");
    State.user = me.user;
  } catch (e) { State.user = null; }
  State.booted = true;
  Router.resolve();
}
document.addEventListener("DOMContentLoaded", boot);

// Single delegated handler for every password show/hide toggle button on the site (.pw-toggle), so
// new password fields work automatically without any per-view wiring.
document.addEventListener("click", (e) => {
  const btn = e.target.closest(".pw-toggle");
  if (!btn) return;
  const input = btn.previousElementSibling;
  if (!input || input.tagName !== "INPUT") return;
  const show = input.type === "password";
  input.type = show ? "text" : "password";
  btn.textContent = show ? "🙈" : "👁";
  btn.setAttribute("aria-label", show ? "Hide password" : "Show password");
});

/* ---------------------------------------------------------------------------------------------------
   5. UI SHELL — header/nav/footer wrap every page; the app-shell (sidebar) wraps dashboard pages.
--------------------------------------------------------------------------------------------------- */
const PUBLIC_NAV = [
  ["#/", "Home"], ["#/about", "About"], ["#/collection", "Collection"], ["#/homes", "Library Homes"], ["#/support", "Support"],
];

const UI = {
  shell(inner) {
    const path = (location.hash.slice(1) || "/").split("?")[0];
    const loggedIn = !!State.user;
    return `
    <div class="utility-bar"><div class="wrap">
      ${loggedIn
        ? `<a href="#/${isAdmin() ? "admin" : "dashboard"}">My Account</a><a href="#/support">Contact Us</a><a href="#" id="util-signout">Sign Out</a>`
        : `<a href="#/login">Sign In</a><a href="#/register">Register</a><a href="#/support">Contact Us</a>`}
    </div></div>
    <header class="site-header"><div class="wrap">
      <a class="brand" href="#/"><span class="brand-mark">N</span><span class="brand-text"><div class="name">NeduLib</div><div class="sub">Nedumpally Family Library</div></span></a>
      <nav class="main-nav" id="main-nav">
        ${PUBLIC_NAV.map(([href, label]) => `<a href="${href}" class="${path === href.slice(1) ? "active" : ""}">${label}</a>`).join("")}
      </nav>
      <div class="nav-actions">
        ${loggedIn
          ? `<a class="btn btn-outline btn-sm" href="#/${isAdmin() ? "admin" : "dashboard"}">Dashboard</a>`
          : `<a class="btn btn-outline btn-sm" href="#/login">Sign In</a><a class="btn btn-primary btn-sm" href="#/register">Register</a>`}
        <button class="nav-toggle" id="nav-toggle" aria-label="Menu">☰</button>
      </div>
    </div></header>
    <main>${inner}</main>
    ${UI.footer()}`;
  },
  footer() {
    return `<footer class="site-footer"><div class="wrap">
      <div><div class="brand" style="color:#fff;margin-bottom:10px"><span class="brand-mark">N</span><span class="brand-text" style="color:#fff"><div class="name" style="color:#fff">NeduLib</div><div class="sub" style="color:#b7c7bc">Nedumpally Family Library</div></span></div>
        <p>Preserving our Family's knowledge — a private catalogue and circulation system for books, CDs, DVDs, and cassettes across every Nedumpally home.</p></div>
      <div><h4>Explore</h4><p><a href="#/collection">Browse Collection</a></p><p><a href="#/homes">Library Homes</a></p><p><a href="#/how-it-works">How It Works</a></p><p><a href="#/about">About NeduLib</a></p></div>
      <div><h4>Account</h4><p><a href="#/login">Sign In</a></p><p><a href="#/register">Register</a></p><p><a href="#/support">Support</a></p></div>
      <div><h4>Contact</h4><p style="color:#e7efe9">Sreekumar Nedumpally</p><p><a href="mailto:sreenedumpally@gmail.com">sreenedumpally@gmail.com</a></p></div>
      <div><h4>Quick Book Review</h4><p style="color:#b7c7bc">Borrowed something recently? <a href="#/feedback">Leave a quick review</a>.</p>
        <div id="footer-feedback-qr" style="background:#fff;padding:5px;border-radius:6px;width:86px;height:86px"></div></div>
    </div><div class="footer-bottom">© <span id="footer-year">${new Date().getFullYear()}</span> NeduLib — Nedumpally Family Library. Built for the family, by the family.</div></footer>`;
  },
  wireHeader() {
    const toggle = document.getElementById("nav-toggle");
    if (toggle) toggle.onclick = () => document.getElementById("main-nav").classList.toggle("open");
    const signout = document.getElementById("util-signout");
    if (signout) signout.onclick = async (e) => {
      e.preventDefault();
      try { await Api.post("/api/auth/logout"); } catch (err) {}
      State.user = null;
      // Library-home phone numbers are only shown to signed-in members (see GET /api/homes) — refetch so
      // the public view immediately reflects that once we're signed out, with no page reload needed.
      try { const hr = await Api.get("/api/homes"); State.homes = hr.homes; } catch (err) {}
      Toast.ok("Signed out.");
      location.hash = "#/";
      Router.resolve();
    };
  },
  /** Renders the small "scan to leave feedback" QR into the shared footer, on every page. */
  wireFooter() {
    const slot = document.getElementById("footer-feedback-qr");
    if (slot && window.QRCode) { slot.innerHTML = ""; new QRCode(slot, { text: `${location.origin}/#/feedback`, width: 76, height: 76, correctLevel: QRCode.CorrectLevel.M }); }
  },

  /** Sidebar + content wrapper for logged-in dashboard pages (user or admin). */
  dashboardShell(navHtml, contentHtml, title) {
    return `<div class="app-shell"><aside class="sidebar">${navHtml}</aside>
      <div class="content"><div class="page-head"><h1>${title}</h1></div>${contentHtml}</div></div>`;
  },
  sidebarLink(href, label) {
    const path = (location.hash.slice(1) || "/").split("?")[0];
    return `<a href="${href}" class="${path === href.slice(1) ? "active" : ""}">${label}</a>`;
  },
};

/* =====================================================================================================
   6. PUBLIC VIEWS
   ===================================================================================================== */
const Views = {};

Views.home = async () => {
  let stats = { totalItems: "—", totalCopies: "—", available: "—" };
  try {
    const items = await Api.get("/api/items?pageSize=1");
    stats.totalItems = items.total;
  } catch (e) {}
  return `
  <section class="hero"><div class="wrap">
    <div class="eyebrow">Nedumpally Family Library</div>
    <h1>Preserving our Family's knowledge.</h1>
    <p class="lead">NeduLib catalogues and responsibly circulates the books, CDs, DVDs, and cassettes our family has gathered across different Branches (Homes).</p>
    <form class="hero-search" onsubmit="event.preventDefault(); location.hash='#/collection?q='+encodeURIComponent(this.q.value)">
      <input name="q" type="text" placeholder="Search the collection — title, author, ISBN…">
      <button type="submit">Search</button>
    </form>
    <div class="hero-actions">
      <a class="btn btn-primary btn-lg" href="#/collection">Explore Collection</a>
      ${State.user ? "" : `<a class="btn btn-outline btn-lg" href="#/register">Register</a>`}
    </div>
  </div></section>

  <section class="section"><div class="wrap">
    <div class="section-head"><div class="kicker">About NeduLib</div><h2>More than a borrowing system</h2>
      <p class="muted">NeduLib is a family initiative to digitally catalogue, preserve, and responsibly share the valuable collections held across every Nedumpally home — books, CDs, DVDs, and audio cassettes alike.</p></div>
    <div class="grid grid-4">
      ${["Preservation","Documentation","Discoverability","Responsible sharing"].map((t,i)=>`
      <div class="step-card card-flat"><div class="step-num">${i+1}</div><h4>${t}</h4></div>`).join("")}
    </div>
  </div></section>

  <section class="section alt"><div class="wrap">
    <div class="section-head"><div class="kicker">How it works</div><h2>Borrowing, the simple way</h2></div>
    <div class="grid grid-3">
      <div class="step-card"><div class="step-num">1</div><h4>Scan</h4><p class="muted small">Open "Scan & Borrow" and point your phone's camera at any item's QR code.</p></div>
      <div class="step-card"><div class="step-num">2</div><h4>Confirm</h4><p class="muted small">NeduLib checks availability and your borrowing limit, then confirms the checkout instantly.</p></div>
      <div class="step-card"><div class="step-num">3</div><h4>Return</h4><p class="muted small">Bring it back to any family home within 30 days — an administrator scans it in and you're done.</p></div>
    </div>
  </div></section>

  <section class="section"><div class="wrap">
    <div class="section-head"><div class="kicker">Collection at a glance</div><h2>Growing every month</h2></div>
    <div class="stat-row">
      <div class="stat-card"><div class="num">${stats.totalItems}</div><div class="label">Catalogued titles</div></div>
      <div class="stat-card"><div class="num">4</div><div class="label">Family library homes</div></div>
      <div class="stat-card"><div class="num">30</div><div class="label">Day loan period</div></div>
      <div class="stat-card"><div class="num">₹5</div><div class="label">Per day, if overdue</div></div>
    </div>
  </div></section>

  <section class="section alt"><div class="wrap"><div class="card" style="text-align:center;padding:40px">
    <h2>Our preservation mission</h2>
    <p class="muted" style="max-width:600px;margin:0 auto 20px">Every physical item is traceable from the moment it's catalogued — who has it, where it belongs, and when it's due back — so the family's shared heritage stays intact for the next generation.</p>
    <a class="btn btn-gold" href="#/about">Read more about NeduLib →</a>
  </div></div></section>`;
};

function homeBlockHtml(h) {
  return `<div class="home-block">
    <div class="chip">${esc(h.shortCode)}</div>
    <div><h4 style="margin-bottom:2px">${esc(h.name)}</h4>
      <dl>
        ${h.address ? `<dt>Address</dt><dd>${esc(h.address)}</dd>` : ""}
        ${h.contact ? `<dt>Contact</dt><dd>${esc(h.contact)}</dd>` : (!State.user ? `<dt>Contact</dt><dd><a href="#/login">Sign in to view</a></dd>` : "")}
      </dl>
      ${h.description ? `<p class="small muted" style="margin-top:8px">${esc(h.description)}</p>` : ""}
      <div style="margin-top:8px;display:flex;gap:14px;flex-wrap:wrap;align-items:center">
        <a class="small" href="#/collection?homeId=${h._id}">Browse this home's collection →</a>
        ${h.tourImages && h.tourImages.length ? `<button type="button" class="small" style="background:none;border:none;padding:0;color:var(--green);font-weight:600;cursor:pointer;text-decoration:underline" onclick="openTourModal('${h._id}')">360° Tour →</button>` : ""}
      </div>
    </div></div>`;
}

/** 360° virtual tour viewer (Pannellum) for a home's tourImages — opened from the Library Homes
 *  listing on the homepage and on #/homes/#/about. Equirectangular photos only; admin-managed via
 *  the Edit Home modal. */
window.openTourModal = (homeId) => {
  const home = State.homes.find((h) => h._id === homeId);
  const images = (home && home.tourImages) || [];
  if (!images.length) return Toast.error("No 360° tour has been added for this home yet.");
  Modal.open(`
    <div class="modal-head"><h3 style="margin:0">360° Tour — ${esc(home.name)}</h3><button class="btn btn-ghost btn-sm" onclick="Modal.close()">✕</button></div>
    <div class="modal-body" style="padding:0">
      <div id="tour-pano" class="tour-pano"></div>
      ${images.length > 1 ? `<div class="toolbar" style="padding:12px 16px 0">${images.map((_, i) => `<button class="btn btn-sm btn-outline" onclick="switchTourImage(${i})">View ${i + 1}</button>`).join("")}</div>` : ""}
    </div>
    <div class="modal-foot"><p class="small muted" style="margin:0">Drag to look around · scroll or pinch to zoom.</p></div>`, { wide: true });
  window._tourImages = images;
  window.switchTourImage(0);
};
window.switchTourImage = (i) => {
  const images = window._tourImages || [];
  const url = images[i];
  if (!url || !window.pannellum) return;
  if (window._tourViewer) { try { window._tourViewer.destroy(); } catch (e) {} }
  window._tourViewer = window.pannellum.viewer("tour-pano", {
    type: "equirectangular", panorama: url, autoLoad: true, showControls: true, compass: false,
  });
};

Views.about = async () => `
  <section class="section"><div class="wrap-narrow">
    <div class="section-head" style="text-align:left;margin:0 0 24px"><div class="kicker">About</div><h1>About NeduLib</h1></div>
    <h2>Story Behind this Initiative</h2>
    <p>Why I started putting all this online goes back to the people who came before us. Our elders believed in reading. They read to learn, and they shared what they learned so others could grow too.</p>
    <p>I often heard my father, his siblings and other elders from our family say that reading changes a person. Many in our family from that generation said the same. What surprised me most was that when they felt bored, they picked up a book. Today, when we're bored, we usually do nothing or scroll on our phones. They found their happiness in books and in the things they collected.</p>
    <p>Here you will find rare and wonderful books, old magazines, CDs, DVDs and more.</p>
    <p>We humbly ask you to make good use of this collection. Please tell us what you think of this effort, and about the book or material you used. Your words will help us keep it going.</p>
  </div></section>`;

Views.howItWorks = async () => `
  <section class="section"><div class="wrap-narrow">
    <div class="section-head" style="text-align:left;margin:0 0 24px"><div class="kicker">Guide</div><h1>How It Works</h1></div>
    <h3>Borrowing</h3>
    <p>Open <strong>Scan & Borrow</strong>, point your camera at any item's QR code (or type its code in), confirm the details shown, and the checkout is recorded instantly. You can hold up to <strong>${State.policy?.maxActiveLoans || 3} items</strong> at a time for <strong>${State.policy?.loanDays || 30} days</strong>.</p>
    <h3>Renewing</h3>
    <p>From "My Books," you may renew an item <strong>once</strong>, for <strong>${State.policy?.renewalDays || 5} extra days</strong> — but only if you ask on or before the original due date.</p>
    <h3>Returning</h3>
    <p>Bring the item to any family home and an administrator will scan it back in. If it's overdue, a fine of <strong>₹${State.policy?.finePerDay || 5}/day</strong> is calculated automatically from the due date to the day it's actually returned.</p>
    <h3>Paying a fine</h3>
    <p>Outstanding fines appear under "Fines & Payments" in your dashboard, with a UPI QR code and link for easy payment. Once an administrator confirms your payment, the fine is marked paid and you'll get a receipt.</p>
  </div></section>`;

Views.homes = async () => `
  <section class="section"><div class="wrap">
    <div class="section-head"><div class="kicker">Library Homes</div><h1>Family Library Homes</h1>
      <p class="muted">Every physical item belongs to one of these homes — its QR code's prefix tells you which.</p></div>
    <div class="grid grid-2">${State.homes.map(homeBlockHtml).join("")}</div>
  </div></section>`;

Views.collection = async (params, query) => {
  const q = new URLSearchParams(location.hash.split("?")[1] || "");
  const filters = { q: q.get("q") || "", itemType: q.get("itemType") || "", categoryId: q.get("categoryId") || "", homeId: q.get("homeId") || "", availability: q.get("availability") || "" };
  const search = new URLSearchParams(Object.entries(filters).filter(([,v]) => v)).toString();
  let result = { items: [], total: 0 };
  try { result = await Api.get("/api/items?" + search); } catch (e) { Toast.error(friendlyError(e)); }
  setTimeout(() => {
    const form = document.getElementById('collection-filters');
    if (!form) return;
    form.addEventListener('submit', function(e){
      e.preventDefault();
      const f = new FormData(this); const p = new URLSearchParams();
      for (const pair of f.entries()) if (pair[1]) p.set(pair[0], pair[1]);
      location.hash = '#/collection?' + p.toString();
    });
  }, 0);
  return `
  <section class="section-tight"><div class="wrap">
    <div class="page-head"><h1>Browse the Collection</h1></div>
    <form class="toolbar" id="collection-filters" style="margin-bottom:24px">
      <input type="text" name="q" placeholder="Search title, author, ISBN…" value="${esc(filters.q)}" style="max-width:260px">
      <select name="itemType"><option value="">All types</option>${Object.entries(TYPE_LABEL).map(([k,v])=>`<option value="${k}" ${filters.itemType===k?"selected":""}>${v}</option>`).join("")}</select>
      <select name="categoryId"><option value="">All categories</option>${State.categories.map((c)=>`<option value="${c._id}" ${filters.categoryId===c._id?"selected":""}>${esc(c.name)}</option>`).join("")}</select>
      <select name="homeId"><option value="">All homes</option>${State.homes.map((h)=>`<option value="${h._id}" ${filters.homeId===h._id?"selected":""}>${esc(h.name)}</option>`).join("")}</select>
      <select name="availability"><option value="">Any availability</option><option value="available" ${filters.availability==="available"?"selected":""}>Available now</option><option value="issued" ${filters.availability==="issued"?"selected":""}>Currently issued</option></select>
      <button class="btn btn-primary" type="submit">Apply</button>
    </form>
    <p class="muted small" style="margin-bottom:14px">${result.total} title(s) found.</p>
    ${result.items.length ? `<div class="grid grid-4">${result.items.map(itemCardHtml).join("")}</div>` : `<div class="empty-state">No items match these filters yet.</div>`}
  </div></section>`;
};

function itemCardHtml(i) {
  const available = i.availableCount > 0;
  return `<a href="#/item/${i._id}" class="item-card" style="text-decoration:none;color:inherit">
    ${i.photoUrl ? `<div class="item-card-photo"><img src="${i.photoUrl}" alt=""></div>` : ""}
    <span class="item-type-badge">${TYPE_LABEL[i.itemType] || i.itemType}</span>
    <div class="item-title">${esc(i.title)}</div>
    <div class="item-meta">${esc(i.author || "Unknown author")}</div>
    <div class="availability ${available ? "ok" : "no"}"><span class="dot"></span>${available ? `${i.availableCount} available` : i.copyCount ? "Currently issued" : "No copies yet"}</div>
  </a>`;
}

Views.itemDetail = async ({ id }) => {
  let data;
  try { data = await Api.get(`/api/items/${id}`); } catch (e) { Toast.error(friendlyError(e)); return Views.notFound(); }
  const { item, copies, feedback = [], waitingCount = 0, myReservation = null } = data;
  const homeGroups = {};
  for (const c of copies) { const hn = c.homeId?.name || "Unknown home"; (homeGroups[hn] ||= []).push(c); }
  const totalAvailable = copies.filter((c) => c.status === "available").length;
  return `<section class="section-tight"><div class="wrap-narrow">
    ${item.photoUrl ? `<div class="item-detail-photo"><img src="${item.photoUrl}" alt=""></div>` : ""}
    <span class="item-type-badge">${TYPE_LABEL[item.itemType] || item.itemType}</span>
    <h1 style="margin-top:8px">${esc(item.title)}</h1>
    <p class="muted">${esc(item.author || "Unknown author")}${item.publicationYear ? " · " + item.publicationYear : ""}${item.language ? " · " + esc(item.language) : ""}</p>
    ${item.description ? `<p>${esc(item.description)}</p>` : ""}
    <h3 style="margin-top:28px">Availability by home</h3>
    ${Object.entries(homeGroups).map(([home, cs]) => `
      <div class="card-flat" style="margin-bottom:10px">
        <strong>${esc(home)}</strong> — ${cs.filter(c=>c.status==="available").length} of ${cs.length} available
        <div class="small muted" style="margin-top:6px">${cs.map(c=>`<span class="badge ${c.status==='available'?'badge-green':'badge-gray'}" style="margin-right:6px">${c._id}: ${c.status}${c.shelfLocation?` · Shelf ${esc(c.shelfLocation)}`:""}</span>`).join("")}</div>
      </div>`).join("") || `<p class="muted">No physical copies catalogued yet.</p>`}
    <div id="item-action-slot" style="margin-top:24px">${itemActionHtml(item, copies, totalAvailable, waitingCount, myReservation)}</div>
    ${feedback.length ? `
    <h3 style="margin-top:28px">Member feedback</h3>
    ${feedback.map((f)=>`<div class="card-flat" style="margin-bottom:10px"><p style="margin:0">${esc(f.comment)}</p><p class="small muted" style="margin:6px 0 0">— ${esc(f.userId?.fullName||"A family member")}, ${fmtDate(String(f.createdAt).slice(0,10))}</p></div>`).join("")}
    ` : ""}
  </div></section>`;
};

/** The main call-to-action under "Availability by home" — either the ordinary Scan & Borrow link, or,
 *  when every copy is currently checked out (or held for someone else), the reservation/waiting-list
 *  UI: a "Reserve this title" button, this member's own queue position, or a "ready to collect" notice
 *  with a deadline, matching whatever Reservation.status GET /api/items/:id reported for them. */
function itemActionHtml(item, copies, totalAvailable, waitingCount, myReservation) {
  if (totalAvailable > 0) {
    return State.user ? `<a class="btn btn-primary" href="#/scan">Scan & Borrow a copy →</a>` : `<a class="btn btn-primary" href="#/login">Sign in to borrow →</a>`;
  }
  if (!copies.length) return ""; // "No physical copies catalogued yet" already covers this above
  if (!State.user) return `<a class="btn btn-primary" href="#/login">Sign in to reserve this title →</a>`;
  if (myReservation) {
    if (myReservation.status === "ready") {
      return `<div class="card-flat" style="border-color:var(--gold)">
        <strong>Ready for you to collect!</strong> Scan it under Scan &amp; Borrow${myReservation.expiresAt ? ` by <strong>${fmtDateTime(myReservation.expiresAt)}</strong>` : ""} — after that it moves to the next member in line.
        <div style="margin-top:10px"><a class="btn btn-sm btn-primary" href="#/scan">Scan & Borrow →</a> <button class="btn btn-sm btn-outline" onclick="cancelMyReservation('${myReservation._id}')">Cancel reservation</button></div>
      </div>`;
    }
    return `<div class="card-flat">
      Every copy of this title is currently out. You're <strong>#${myReservation.position || "?"}</strong> in line — we'll email you the moment one is held just for you.
      <div style="margin-top:10px"><button class="btn btn-sm btn-outline" onclick="cancelMyReservation('${myReservation._id}')">Cancel reservation</button></div>
    </div>`;
  }
  return `<div class="card-flat">
    Every copy of this title is currently out${waitingCount ? ` — ${waitingCount} member(s) already waiting` : ""}.
    <div style="margin-top:10px"><button class="btn btn-primary" onclick="reserveThisItem('${item._id}')">Reserve this title</button></div>
  </div>`;
}
window.reserveThisItem = async (itemId) => {
  try { const r = await Api.post("/api/reservations", { itemId }); Toast.ok(`Reserved — you're #${r.position} in line.`); Router.resolve(); }
  catch (err) { Toast.error(friendlyError(err)); }
};
window.cancelMyReservation = async (id) => {
  if (!(await confirmDialog("Cancel this reservation?"))) return;
  try { await Api.del(`/api/reservations/${id}`); Toast.ok("Reservation cancelled."); Router.resolve(); }
  catch (err) { Toast.error(friendlyError(err)); }
};

Views.support = async () => {
  setTimeout(() => {
    const form = document.getElementById('contact-form');
    if (!form) return;
    form.addEventListener('submit', async function(e){
      e.preventDefault();
      const f = new FormData(this);
      try { await Api.post('/api/contact', { name: f.get('name'), email: f.get('email'), message: f.get('message') }); Toast.ok('Message sent — thank you!'); this.reset(); }
      catch (err) { Toast.error(friendlyError(err)); }
    });
  }, 0);
  return `
  <section class="section"><div class="wrap-narrow">
    <div class="section-head" style="text-align:left;margin:0 0 24px"><div class="kicker">Support</div><h1>Help Improve Our Library</h1></div>
    <p>NeduLib is maintained by <strong>Sreekumar Nedumpally</strong>. Spotted something wrong with an item, have an idea for the catalogue, or just need a hand with your account? Reach out directly or use the form below — every note helps make the family library better.</p>
    <p class="card-flat" style="display:inline-block">📧 <a href="mailto:sreenedumpally@gmail.com">sreenedumpally@gmail.com</a></p>
    <form id="contact-form" style="max-width:480px;margin-top:24px">
      <div class="form-group"><label>Your name</label><input type="text" name="name" required></div>
      <div class="form-group"><label>Your email</label><input type="email" name="email" required></div>
      <div class="form-group"><label>Message</label><textarea name="message" rows="4" required></textarea></div>
      <button class="btn btn-primary" type="submit">Send message</button>
    </form>
  </div></section>`;
};

/** Quick Book Review — reachable from the footer link on every page, or by scanning the QR code next to
 *  it. Signed-in members only (see the /feedback route registration): pick one of your own returned
 *  loans that doesn't have a review yet, and leave a line about it. Backed entirely by the existing
 *  GET /api/loans/mine + POST /api/loans/:id/feedback endpoints — those already enforce that the loan is
 *  yours, is returned, and hasn't been reviewed before. */
Views.feedbackForm = async () => {
  let loans = [];
  try { const r = await Api.get('/api/loans/mine'); loans = r.loans || []; } catch (e) {}
  const reviewable = loans.filter((l) => l.status === 'returned' && !l.feedbackGiven);
  setTimeout(() => {
    const form = document.getElementById('book-review-form');
    if (!form) return;
    form.addEventListener('submit', async function (e) {
      e.preventDefault();
      const f = new FormData(this);
      const loanId = f.get('loanId');
      const comment = (f.get('comment') || '').trim();
      if (!loanId) return Toast.error('Please choose which item you are reviewing.');
      if (!comment) return Toast.error('Please write at least a line about it.');
      try {
        await Api.post(`/api/loans/${loanId}/feedback`, { comment });
        location.hash = '#/feedback-received';
      } catch (err) { Toast.error(friendlyError(err)); }
    });
  }, 0);
  return `
  <section class="section"><div class="wrap-narrow">
    <div class="section-head" style="text-align:left;margin:0 0 24px"><div class="kicker">Quick Book Review</div><h1>Quick Book Review</h1>
      <p class="muted">Choose one of the items you've borrowed and share a quick line about it, for other family members browsing the collection.</p></div>
    ${reviewable.length ? `
    <form id="book-review-form" class="card" style="max-width:480px">
      <div class="form-group"><label>Which item would you like to review?</label>
        <select name="loanId" required><option value="">— Choose —</option>${reviewable.map((l) => `<option value="${l._id}">${esc(l.itemId?.title || "Untitled")} (${esc(l.copyId)}) — returned ${fmtDate(l.returnedDate)}</option>`).join("")}</select></div>
      <div class="form-group"><label>Your review</label><textarea name="comment" rows="4" required placeholder="What did you think of it?"></textarea></div>
      <button class="btn btn-primary btn-block" type="submit">Submit review</button>
    </form>` : `<div class="empty-state">You don't have any returned items waiting for a review yet. Once you return something you've borrowed, it'll show up here.</div>`}
  </div></section>`;
};

Views.feedbackReceived = async () => `
  <div class="auth-shell"><div class="auth-card text-center">
    <h2>Thank you!</h2>
    <p class="muted">Your review has been saved — other family members browsing this item will be able to see it.</p>
    <a class="btn btn-primary" href="#/">Return home</a>
  </div></div>`;

Views.notFound = () => `<section class="section"><div class="wrap text-center"><h1>Page not found</h1><p class="muted">That page doesn't exist.</p><a class="btn btn-primary" href="#/">Go home</a></div></section>`;
Views.forbidden = () => `<section class="section"><div class="wrap text-center"><h1>Access restricted</h1><p class="muted">You don't have permission to view that page.</p><a class="btn btn-primary" href="#/">Go home</a></div></section>`;

/* =====================================================================================================
   7. AUTH VIEWS
   ===================================================================================================== */
Views.register = async () => {
  const feeAmount = Number(State.policy?.registrationFeeAmount) || 0;
  setTimeout(() => {
    const form = document.getElementById('register-form');
    if (!form) return;
    if (feeAmount > 0 && State.policy?.upiVpa) {
      const upiLink = `upi://pay?pa=${encodeURIComponent(State.policy.upiVpa)}&pn=${encodeURIComponent(State.policy.upiPayeeName || "NeduLib")}&am=${feeAmount}&cu=INR&tn=${encodeURIComponent("NeduLib registration fee")}`;
      const qrSlot = document.getElementById('reg-fee-qr');
      if (qrSlot && window.QRCode) new QRCode(qrSlot, { text: upiLink, width: 160, height: 160, correctLevel: QRCode.CorrectLevel.M });
      const linkEl = document.getElementById('reg-fee-upi-link');
      if (linkEl) linkEl.href = upiLink;
    }
    form.addEventListener('submit', async function(e){
      e.preventDefault();
      const f = new FormData(this);
      const body = { fullName:f.get('fullName'), mobile:f.get('mobile'), email:f.get('email'), homeId:f.get('homeId')||null,
        address:f.get('address'), password:f.get('password'), confirmPassword:f.get('confirmPassword'), consent: f.get('consent')==='on',
        paymentReference: f.get('paymentReference') || '' };
      try { const r = await Api.post('/api/auth/register', body); Toast.ok(r.message); location.hash = '#/registration-received'; }
      catch (err) { Toast.error(friendlyError(err)); }
    });
  }, 0);
  return `
  <div class="auth-shell"><div class="auth-card">
    <h2 style="text-align:center">Register for NeduLib</h2>
    <p class="muted small" style="text-align:center;margin-bottom:22px">After you submit, an administrator reviews and approves new members — you'll get an email as soon as access is granted.</p>
    <form id="register-form">
      <div class="form-group"><label>Full name</label><input type="text" name="fullName" required></div>
      <div class="form-group"><label>Mobile number</label><input type="tel" name="mobile" placeholder="98765 43210" required></div>
      <div class="form-group"><label>Email address</label><input type="email" name="email" required></div>
      <div class="form-group"><label>Home / family association</label>
        <select name="homeId" required><option value="">— Choose —</option>${State.homes.map((h)=>`<option value="${h._id}">${esc(h.name)}</option>`).join("")}</select></div>
      <div class="form-group"><label>Address</label><input type="text" name="address" required></div>
      ${pwInput("password", { label: "Password", minlength: 8, autocomplete: "new-password" })}
      ${pwInput("confirmPassword", { label: "Confirm password", minlength: 8, autocomplete: "new-password" })}
      <div class="form-group checkbox-row"><input type="checkbox" name="consent" id="consent" required><label for="consent" style="margin:0">I agree to the library's borrowing rules (${State.policy?.rulesText || "up to 3 items, 30-day loans"}).</label></div>
      ${feeAmount > 0 ? `
      <div class="card-flat" id="reg-fee-section" style="margin:18px 0">
        <strong>Registration fee: ${money(feeAmount)}</strong>
        <p class="small muted" style="margin:6px 0 10px">A one-time fee applies to new members. ${State.policy?.upiVpa
          ? "Scan the QR code below with any UPI app, or tap the link on your phone, then enter the payment reference it gives you."
          : "UPI payment details haven't been configured yet — please contact an administrator for payment instructions, then enter the reference they give you below."}</p>
        ${State.policy?.upiVpa ? `
        <div id="reg-fee-qr" class="text-center" style="margin:8px 0"></div>
        <p class="text-center"><a class="btn btn-outline btn-sm" id="reg-fee-upi-link" href="#">Open UPI app →</a></p>
        <p class="small mono text-center">${esc(State.policy.upiVpa)}</p>` : ""}
        <div class="form-group" style="margin-top:10px"><label>UPI transaction reference / UTR number</label><input type="text" name="paymentReference" required inputmode="numeric" maxlength="12" pattern="[0-9]{12}" title="Enter the 12-digit UTR number from your UPI app" placeholder="e.g. 123456789012">
        <p class="help-text">This is the 12-digit UTR/reference number your UPI app shows after a successful payment — not the phone number or a made-up value.</p></div>
      </div>` : ""}
      <button class="btn btn-primary btn-block btn-lg" type="submit">Submit registration</button>
    </form>
    <p class="small muted" style="text-align:center;margin-top:16px">Already registered? <a href="#/login">Sign in</a></p>
  </div></div>`;
};

Views.registrationReceived = async () => `
  <div class="auth-shell"><div class="auth-card text-center">
    <h2>Registration received</h2>
    <p class="muted">Thank you! An administrator has been notified and will review your request. You'll receive an email at the address you registered with as soon as access is granted — then you can sign in with your mobile number and password.</p>
    <a class="btn btn-primary" href="#/">Return home</a>
  </div></div>`;

Views.login = async () => {
  setTimeout(() => {
    const form = document.getElementById('login-form');
    if (!form) return;
    form.addEventListener('submit', async function(e){
      e.preventDefault();
      const f = new FormData(this);
      try {
        const r = await Api.post('/api/auth/login', { mobile:f.get('mobile'), password:f.get('password') });
        State.user = r.user; Toast.ok('Welcome back, ' + r.user.fullName.split(' ')[0] + '.');
        // Library-home phone numbers become visible once signed in (see GET /api/homes) — refetch now so
        // the Library Homes / About pages show them without needing a full page reload.
        try { const hr = await Api.get('/api/homes'); State.homes = hr.homes; } catch (e) {}
        location.hash = isAdmin() ? '#/admin' : '#/dashboard';
      } catch (err) { Toast.error(friendlyError(err)); }
    });
  }, 0);
  return `
  <div class="auth-shell"><div class="auth-card">
    <h2 style="text-align:center">Sign in</h2>
    <form id="login-form">
      <div class="form-group"><label>Mobile number</label><input type="tel" name="mobile" required></div>
      ${pwInput("password", { label: "Password", autocomplete: "current-password" })}
      <button class="btn btn-primary btn-block btn-lg" type="submit">Sign in</button>
    </form>
    <p class="small" style="text-align:center;margin-top:14px"><a href="#/forgot-password">Forgot your password?</a></p>
    <p class="small muted" style="text-align:center;margin-top:6px">New here? <a href="#/register">Register</a></p>
  </div></div>`;
};

Views.forgotPassword = async () => {
  setTimeout(() => {
    const form = document.getElementById('forgot-form');
    if (!form) return;
    form.addEventListener('submit', async function(e){
      e.preventDefault();
      try { await Api.post('/api/auth/forgot-password', { mobile:new FormData(this).get('mobile') }); Toast.ok('If that number is registered, a reset email is on its way.'); this.reset(); }
      catch (err) { Toast.error(friendlyError(err)); }
    });
  }, 0);
  return `
  <div class="auth-shell"><div class="auth-card">
    <h2 style="text-align:center">Reset your password</h2>
    <p class="muted small" style="text-align:center">Enter your registered mobile number — if it matches an account, we'll email a reset link to the address on file.</p>
    <form id="forgot-form">
      <div class="form-group"><label>Mobile number</label><input type="tel" name="mobile" required></div>
      <button class="btn btn-primary btn-block" type="submit">Send reset link</button>
    </form>
  </div></div>`;
};

Views.resetPassword = async () => {
  const q = new URLSearchParams(location.hash.split("?")[1] || "");
  const token = q.get("token") || ""; const mobile = q.get("m") || "";
  setTimeout(() => {
    const form = document.getElementById('reset-form');
    if (!form) return;
    form.addEventListener('submit', async function(e){
      e.preventDefault(); const f = new FormData(this);
      try { await Api.post('/api/auth/reset-password', { mobile:f.get('mobile'), token:f.get('token'), password:f.get('password'), confirmPassword:f.get('confirmPassword') });
        Toast.ok('Password updated — please sign in.'); location.hash = '#/login'; }
      catch (err) { Toast.error(friendlyError(err)); }
    });
  }, 0);
  return `<div class="auth-shell"><div class="auth-card">
    <h2 style="text-align:center">Set a new password</h2>
    <form id="reset-form">
      <input type="hidden" name="token" value="${esc(token)}"><input type="hidden" name="mobile" value="${esc(mobile)}">
      ${pwInput("password", { label: "New password", minlength: 8, autocomplete: "new-password" })}
      ${pwInput("confirmPassword", { label: "Confirm new password", minlength: 8, autocomplete: "new-password" })}
      <button class="btn btn-primary btn-block" type="submit">Update password</button>
    </form>
  </div></div>`;
};

Views.firstAdminSetup = async () => {
  let status = { available: false };
  try { status = await Api.get("/api/auth/setup-status"); } catch (e) {}
  if (!status.available) {
    return `<div class="auth-shell"><div class="auth-card text-center">
      <h2>One-time setup</h2>
      <p class="muted">This page is only usable once, before any administrator exists, and with the deployment's <code>SETUP_TOKEN</code> environment variable set. It's no longer available${location.search ? "." : " — either an administrator already exists, or SETUP_TOKEN hasn't been set yet (see SETUP.md)."}</p>
      <a class="btn btn-primary" href="#/login">Go to sign in</a>
    </div></div>`;
  }
  setTimeout(() => {
    const form = document.getElementById('bootstrap-form');
    if (!form) return;
    form.addEventListener('submit', async function(e){
      e.preventDefault(); const f = new FormData(this);
      try {
        const r = await Api.post('/api/auth/bootstrap-admin', { setupToken:f.get('setupToken'), fullName:f.get('fullName'), mobile:f.get('mobile'), email:f.get('email'), password:f.get('password'), confirmPassword:f.get('confirmPassword') });
        Toast.ok('Administrator created — library number ' + r.libraryUserNumber + '. Please sign in.');
        location.hash = '#/login';
      } catch (err) { Toast.error(friendlyError(err)); }
    });
  }, 0);
  return `<div class="auth-shell"><div class="auth-card">
    <h2 style="text-align:center">Create the first administrator</h2>
    <p class="muted small" style="text-align:center">This runs once, before anyone else can sign in. Enter the setup key you set as <code>SETUP_TOKEN</code> on your hosting provider.</p>
    <form id="bootstrap-form">
      ${pwInput("setupToken", { label: "Setup key" })}
      <div class="form-group"><label>Your full name</label><input type="text" name="fullName" required></div>
      <div class="form-group"><label>Mobile number</label><input type="tel" name="mobile" required></div>
      <div class="form-group"><label>Email address</label><input type="email" name="email" required></div>
      ${pwInput("password", { label: "Password", minlength: 8, autocomplete: "new-password" })}
      ${pwInput("confirmPassword", { label: "Confirm password", minlength: 8, autocomplete: "new-password" })}
      <button class="btn btn-primary btn-block btn-lg" type="submit">Create administrator account</button>
    </form>
  </div></div>`;
};

/* =====================================================================================================
   8. SCANNER — camera-based QR reading via jsQR, with a manual code-entry fallback. Used by both the
   member "Scan & Borrow" flow and the admin "Scan item" / "Return item" flows.
   ===================================================================================================== */
const Scanner = {
  _stream: null, _raf: null,
  async start(videoEl, canvasEl, onCode) {
    this.stop();
    try {
      this._stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
    } catch (e) {
      Toast.error("Could not access the camera. You can type the code in manually below.");
      return;
    }
    videoEl.srcObject = this._stream;
    await videoEl.play();
    const ctx = canvasEl.getContext("2d", { willReadFrequently: true });
    const tick = () => {
      if (!this._stream) return;
      if (videoEl.readyState === videoEl.HAVE_ENOUGH_DATA) {
        canvasEl.width = videoEl.videoWidth; canvasEl.height = videoEl.videoHeight;
        ctx.drawImage(videoEl, 0, 0, canvasEl.width, canvasEl.height);
        const imageData = ctx.getImageData(0, 0, canvasEl.width, canvasEl.height);
        const code = window.jsQR && jsQR(imageData.data, imageData.width, imageData.height);
        if (code && code.data) { this.stop(); onCode(extractCode(code.data)); return; }
      }
      this._raf = requestAnimationFrame(tick);
    };
    this._raf = requestAnimationFrame(tick);
  },
  stop() {
    if (this._raf) cancelAnimationFrame(this._raf);
    if (this._stream) this._stream.getTracks().forEach((t) => t.stop());
    this._stream = null; this._raf = null;
  },
};
function extractCode(data) {
  const m = data.match(/\/c\/([A-Z0-9]+)/i);
  return (m ? m[1] : data).toUpperCase().trim();
}
function scannerBoxHtml(formId, inputId) {
  return `<div class="scanner-box">
    <div class="scanner-video-wrap" id="${formId}-camwrap">
      <video id="${formId}-video" muted playsinline></video><canvas id="${formId}-canvas" style="display:none"></canvas>
      <div class="scanner-frame"></div>
    </div>
    <p class="small muted" style="margin:12px 0">Point your camera at the item's QR code, or type it in below.</p>
    <form id="${formId}" style="display:flex;gap:8px">
      <input type="text" id="${inputId}" placeholder="e.g. KPM00001" style="text-transform:uppercase">
      <button class="btn btn-primary" type="submit">Go</button>
    </form>
  </div>`;
}
function wireScannerBox(formId, inputId, onCode) {
  const video = document.getElementById(`${formId}-video`), canvas = document.getElementById(`${formId}-canvas`);
  if (video) Scanner.start(video, canvas, (code) => { document.getElementById(inputId).value = code; onCode(code); });
  document.getElementById(formId).addEventListener("submit", (e) => {
    e.preventDefault();
    const code = document.getElementById(inputId).value.trim().toUpperCase();
    if (code) { Scanner.stop(); onCode(code); }
  });
}

/* =====================================================================================================
   9. STICKER — printable QR bookplate: house name + decorative patterns top/bottom, meant to be cut
   out and pasted inside the front cover after printing. This was the feature that originally drove
   NeduLib's single-file/host-anywhere pivot, carried over into the new MongoDB-backed build.
   ===================================================================================================== */
function loadImageEl(src) {
  return new Promise((resolve, reject) => { const img = new Image(); img.onload = () => resolve(img); img.onerror = reject; img.src = src; });
}

const Sticker = {
  async renderInto(containerId, code, meta) {
    const el = document.getElementById(containerId);
    el.innerHTML = "";
    const qrDiv = document.createElement("div");
    // Rendered at a higher native resolution than its 132px display size so it stays crisp on
    // high-DPI (retina/phone) screens instead of looking blurry when the browser upscales it.
    new QRCode(qrDiv, { text: `${location.origin}/#/c/${code}`, width: 320, height: 320, correctLevel: QRCode.CorrectLevel.M });
    el.innerHTML = `<div class="sticker">
      <div class="pattern top"></div>
      <div class="home">${esc(meta.homeName)}</div>
      <div class="lib">Nedumpally Family Library</div>
      <div class="qr-slot" style="margin:2px auto;width:132px;height:132px"></div>
      <div class="code">${esc(code)}</div>
      ${meta.shelfLocation ? `<div class="shelf">Shelf: ${esc(meta.shelfLocation)}</div>` : ""}
      <div class="small" style="font-weight:600;margin-top:2px">${esc((meta.title || "").slice(0, 34))}</div>
      <div class="tag">Please return to the Nedumpally family library</div>
      <div class="pattern bottom"></div>
    </div>`;
    qrDiv.querySelectorAll("img,canvas").forEach((n) => { n.style.width = "132px"; n.style.height = "132px"; });
    el.querySelector(".qr-slot").appendChild(qrDiv);
  },
  tileHtml(code, meta, qrDataUrl) {
    return `<div class="sticker">
      <div class="pattern top"></div>
      <div class="home">${esc(meta.homeName)}</div>
      <div class="lib">Nedumpally Family Library</div>
      <img src="${qrDataUrl}" width="132" height="132" style="margin:2px auto;display:block">
      <div class="code">${esc(code)}</div>
      ${meta.shelfLocation ? `<div class="shelf">Shelf: ${esc(meta.shelfLocation)}</div>` : ""}
      <div class="small" style="font-weight:600;margin-top:2px">${esc((meta.title || "").slice(0, 34))}</div>
      <div class="tag">Please return to the Nedumpally family library</div>
      <div class="pattern bottom"></div>
    </div>`;
  },
  async qrDataUrl(code, size = 320) {
    return new Promise((resolve) => {
      const div = document.createElement("div"); div.style.display = "none"; document.body.appendChild(div);
      new QRCode(div, { text: `${location.origin}/#/c/${code}`, width: size, height: size, correctLevel: QRCode.CorrectLevel.M });
      setTimeout(() => {
        const img = div.querySelector("img"), canvas = div.querySelector("canvas");
        resolve(img && img.src ? img.src : canvas ? canvas.toDataURL() : "");
        div.remove();
      }, 60);
    });
  },
  /** Renders the full bordered label (pattern, home name, QR, code, title, tag) as one flat PNG —
   *  used for "Download PNG" so the file people save matches what gets printed, not a bare QR. */
  async labelCanvasDataUrl(code, meta) {
    const hasShelf = !!meta.shelfLocation;
    const scale = 3, W = 300, H = hasShelf ? 396 : 380;
    const canvas = document.createElement("canvas");
    canvas.width = W * scale; canvas.height = H * scale;
    const ctx = canvas.getContext("2d");
    ctx.scale(scale, scale);
    ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = "#8b9089"; ctx.lineWidth = 1.4; ctx.setLineDash([5, 4]);
    ctx.strokeRect(6, 6, W - 12, H - 12);
    ctx.setLineDash([]);
    ctx.fillStyle = "#b8862f";
    for (let x = 16; x < W - 16; x += 16) { ctx.beginPath(); ctx.moveTo(x, 16); ctx.lineTo(x + 8, 16); ctx.lineTo(x + 4, 24); ctx.closePath(); ctx.fill(); }
    for (let x = 16; x < W - 16; x += 16) { ctx.beginPath(); ctx.moveTo(x, H - 24); ctx.lineTo(x + 8, H - 24); ctx.lineTo(x + 4, H - 16); ctx.closePath(); ctx.fill(); }
    ctx.textAlign = "center";
    ctx.fillStyle = "#1f4d3a"; ctx.font = "bold 11px Georgia, serif";
    ctx.fillText((meta.homeName || "").toUpperCase(), W / 2, 42);
    ctx.fillStyle = "#1c2420"; ctx.font = "bold 15px Georgia, serif";
    ctx.fillText("Nedumpally Family Library", W / 2, 60);
    const qrImg = await loadImageEl(await Sticker.qrDataUrl(code, 320));
    const qrSize = 160;
    ctx.drawImage(qrImg, W / 2 - qrSize / 2, 70, qrSize, qrSize);
    ctx.fillStyle = "#1c2420"; ctx.font = "bold 13px ui-monospace, monospace";
    ctx.fillText(code, W / 2, 70 + qrSize + 20);
    let nextY = 70 + qrSize + 20;
    if (hasShelf) { nextY += 16; ctx.fillStyle = "#b8862f"; ctx.font = "bold 11px Georgia, serif"; ctx.fillText(`Shelf: ${meta.shelfLocation}`, W / 2, nextY); }
    nextY += 18;
    ctx.fillStyle = "#1c2420"; ctx.font = "bold 12px Georgia, serif";
    ctx.fillText((meta.title || "").slice(0, 34), W / 2, nextY);
    ctx.fillStyle = "#8b9089"; ctx.font = "8px Georgia, serif";
    ctx.fillText("Please return to the Nedumpally family library", W / 2, H - 16);
    return canvas.toDataURL("image/png");
  },
  /** Narrow single-column label for a 58mm thermal label/receipt printer (e.g. Posiflow PSF20) —
   *  used as an alternative to the A4 cut-sheet grid when printing or saving one copy's QR label. */
  thermalTileHtml(code, meta, qrDataUrl) {
    return `<div class="sticker-thermal">
      <div class="t-home">${esc(meta.homeName)}</div>
      <div class="t-lib">Nedumpally Family Library</div>
      <img src="${qrDataUrl}" class="t-qr">
      <div class="t-code">${esc(code)}</div>
      ${meta.shelfLocation ? `<div class="t-shelf">Shelf: ${esc(meta.shelfLocation)}</div>` : ""}
      <div class="t-title">${esc((meta.title || "").slice(0, 40))}</div>
      <div class="t-tag">Please return to the Nedumpally family library</div>
    </div>`;
  },
  /** Thermal-roll equivalent of labelCanvasDataUrl — a tall, narrow (58mm-proportioned) PNG so the
   *  saved image prints correctly from a phone/label app on a 58mm thermal printer. */
  async thermalLabelCanvasDataUrl(code, meta) {
    const hasShelf = !!meta.shelfLocation;
    const scale = 2, W = 464, H = hasShelf ? 630 : 590; // ~58mm-wide proportions
    const canvas = document.createElement("canvas");
    canvas.width = W * scale; canvas.height = H * scale;
    const ctx = canvas.getContext("2d");
    ctx.scale(scale, scale);
    ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, W, H);
    ctx.textAlign = "center"; ctx.fillStyle = "#000";
    ctx.font = "bold 15px Georgia, serif"; ctx.fillText((meta.homeName || "").toUpperCase(), W / 2, 26);
    ctx.font = "bold 19px Georgia, serif"; ctx.fillText("Nedumpally Family Library", W / 2, 52);
    const qrImg = await loadImageEl(await Sticker.qrDataUrl(code, 320));
    const qrSize = 300;
    ctx.drawImage(qrImg, W / 2 - qrSize / 2, 64, qrSize, qrSize);
    let y = 64 + qrSize + 30;
    ctx.font = "bold 18px ui-monospace, monospace"; ctx.fillText(code, W / 2, y);
    if (hasShelf) { y += 26; ctx.font = "bold 15px Georgia, serif"; ctx.fillText(`Shelf: ${meta.shelfLocation}`, W / 2, y); }
    y += 26; ctx.font = "bold 16px Georgia, serif"; ctx.fillText((meta.title || "").slice(0, 40), W / 2, y);
    y += 24; ctx.font = "11px Georgia, serif"; ctx.fillText("Please return to the Nedumpally family library", W / 2, y);
    return canvas.toDataURL("image/png");
  },
  /** opts.thermal selects a single-column 58mm label layout (one label per printed page, sized for
   *  a 58mm thermal label/receipt printer) instead of the default A4 cut-sheet grid. */
  async printCodes(list, { thermal = false } = {}) {
    Toast.ok(`Preparing ${list.length} label(s) for printing…`);
    let area = document.getElementById("print-area");
    let pageStyle = document.getElementById("print-page-size");
    if (!pageStyle) { pageStyle = document.createElement("style"); pageStyle.id = "print-page-size"; document.head.appendChild(pageStyle); }
    if (thermal) {
      const tiles = await Promise.all(list.map(async (m) => this.thermalTileHtml(m.code, m, await this.qrDataUrl(m.code, 300))));
      area.innerHTML = `<div class="print-sheet thermal-sheet">${tiles.join("")}</div>`;
      // A 58mm-wide page with no fixed height — the printer's continuous roll feeds exactly as
      // much paper as each label needs, rather than wasting blank paper on a boxed page size.
      pageStyle.textContent = `@page { size: 58mm auto; margin: 2mm; }`;
    } else {
      const tiles = await Promise.all(list.map(async (m) => this.tileHtml(m.code, m, await this.qrDataUrl(m.code))));
      area.innerHTML = `<div class="print-sheet">
        <p class="print-caption">Cut along the dashed border and paste inside the front cover.</p>
        <div class="sticker-sheet">${tiles.join("")}</div></div>`;
      // Size the printed page to the sticker grid itself (not a full A4/Letter sheet), so printing
      // one or two labels doesn't leave most of the page blank.
      const cols = Math.min(3, list.length) || 1;
      const rows = Math.ceil(list.length / cols) || 1;
      const pageW = cols * 72 + 10, pageH = rows * 102 + 18; // mm — tuned to the 260px sticker + gaps/caption
      pageStyle.textContent = `@page { size: ${pageW}mm ${pageH}mm; margin: 5mm; }`;
    }
    await new Promise((r) => setTimeout(r, 120));
    window.print();
    if (list.length) { try { await Api.post("/api/copies/mark-printed", { codes: list.map((m) => m.code) }); } catch (e) {} }
  },
  async previewModal(code, item, home, shelfLocation) {
    Modal.open(`
      <div class="modal-head"><h3 style="margin:0">QR label — ${esc(code)}</h3><button class="btn btn-ghost btn-sm" onclick="Modal.close()">✕</button></div>
      <div class="modal-body text-center" id="qr-preview-body"></div>
      <div class="form-group" style="max-width:280px;margin:0 auto;text-align:left">
        <label>Label size</label>
        <select id="qr-label-size">
          <option value="sheet">Standard (A4 cut-sheet, multiple per page)</option>
          <option value="thermal">Thermal label printer (58mm roll, e.g. Posiflow PSF20)</option>
        </select>
      </div>
      <div class="modal-foot"><button class="btn btn-outline" id="qr-download">Download PNG</button><button class="btn btn-primary" id="qr-print">Print sticker</button></div>`);
    const meta = { homeName: home.name, title: item.title, shelfLocation };
    await Sticker.renderInto("qr-preview-body", code, meta);
    document.getElementById("qr-preview-body").insertAdjacentHTML("beforeend", `<p class="small muted" style="margin-top:12px">Resolves to: <span class="mono">${location.origin}/#/c/${code}</span></p>`);
    const sizeSel = document.getElementById("qr-label-size");
    document.getElementById("qr-download").onclick = async () => {
      const thermal = sizeSel.value === "thermal";
      const url = thermal ? await Sticker.thermalLabelCanvasDataUrl(code, meta) : await Sticker.labelCanvasDataUrl(code, meta);
      const a = document.createElement("a"); a.href = url; a.download = `nedulib-${code}${thermal ? "-58mm" : ""}.png`; a.click();
    };
    document.getElementById("qr-print").onclick = async () => { await Sticker.printCodes([{ code, ...meta }], { thermal: sizeSel.value === "thermal" }); Modal.close(); };
  },
};

/* =====================================================================================================
   10. MEMBER DASHBOARD VIEWS
   ===================================================================================================== */
const MEMBER_NAV = [
  ["#/dashboard", "Dashboard"], ["#/collection", "Browse Collection"], ["#/scan", "Scan & Borrow"],
  ["#/my-books", "My Books"], ["#/my-reservations", "My Reservations"], ["#/fines", "Fines & Payments"], ["#/profile", "Profile"],
];
function memberSidebar() { return `<div class="sidebar-group">${MEMBER_NAV.map(([h, l]) => UI.sidebarLink(h, l)).join("")}</div>`; }

Views.dashboard = async () => {
  const [loansRes, finesRes, recoRes] = await Promise.all([
    Api.get("/api/loans/mine"), Api.get("/api/fines/mine"),
    Api.get("/api/recommendations/mine").catch(() => ({ recommendations: [] })),
  ]);
  const active = loansRes.loans.filter((l) => l.status === "active");
  const unpaidFines = finesRes.fines.filter((f) => f.status === "unpaid");
  const recos = recoRes.recommendations || [];
  const content = `
    <div class="stat-row" style="margin-bottom:24px">
      <div class="stat-card"><div class="num">${active.length}/${State.policy?.maxActiveLoans || 3}</div><div class="label">Active loans</div></div>
      <div class="stat-card"><div class="num">${unpaidFines.length}</div><div class="label">Unpaid fines</div></div>
      <div class="stat-card"><div class="num">${State.user.libraryUserNumber || "—"}</div><div class="label">Library number</div></div>
      <div class="stat-card"><div class="num">${loansRes.loans.length}</div><div class="label">Total borrows ever</div></div>
    </div>
    <div class="toolbar"><a class="btn btn-primary" href="#/scan">Scan & Borrow</a><a class="btn btn-outline" href="#/collection">Browse Collection</a></div>
    <h3>Currently borrowed</h3>
    ${active.length ? loanTableHtml(active, false) : `<div class="empty-state">You have no items checked out right now.</div>`}
    ${unpaidFines.length ? `<h3 style="margin-top:24px">Outstanding fines</h3><div class="card-flat">${unpaidFines.map((f)=>`<p>₹${f.amount} — ${f.daysOverdue} day(s) overdue. <a href="#/fines">Pay now →</a></p>`).join("")}</div>` : ""}
    ${recommendationsSectionHtml(recos)}`;
  return UI.dashboardShell(memberSidebar(), content, `Welcome, ${State.user.fullName.split(" ")[0]}`);
};

/** "Recommended for you" — see src/services/recommendationsService.js for the full scoring rule.
 *  Each card shows a short, honest reason line (never an unexplained black-box suggestion) and reuses
 *  the existing itemCardHtml() collection-card renderer so a recommendation looks and behaves exactly
 *  like any other item card (clicking it opens the item detail page). Returns "" when there's nothing
 *  to recommend, so callers can splice it straight into a template literal with no extra branching. */
const RECO_REASON_LABEL = {
  author: "Because you've borrowed this author before",
  category: "Because you liked this category",
  popular: "Popular in the library",
  new: "Recently added",
};
function recommendationCardHtml(i) {
  return `<div class="reco-card">${itemCardHtml(i)}<div class="small muted" style="margin-top:4px">${esc(RECO_REASON_LABEL[i.reason] || "You might like this")}</div></div>`;
}
function recommendationsSectionHtml(recos) {
  if (!recos || !recos.length) return "";
  return `<h3 style="margin-top:28px">Recommended for you</h3><div class="grid grid-4">${recos.map(recommendationCardHtml).join("")}</div>`;
}

function loanTableHtml(loans, showActions) {
  const today = new Date().toISOString().slice(0, 10);
  return `<div class="table-wrap"><table><thead><tr><th>Title</th><th>Code</th><th>Due date</th><th>Status</th>${showActions ? "<th></th>" : ""}</tr></thead><tbody>
    ${loans.map((l) => {
      const overdue = l.status === "active" && l.dueDate < today;
      const needsFeedback = showActions && l.status === "returned" && !l.feedbackGiven;
      const row = `<tr><td>${esc(l.itemId?.title || "—")}</td><td class="mono">${esc(l.copyId)}</td><td>${fmtDate(l.dueDate)}</td>
        <td>${overdue ? `<span class="badge badge-red">Overdue</span>` : l.status === "active" ? `<span class="badge badge-green">Active</span>` : l.status === "returned" ? `<span class="badge badge-gray">Returned</span>` : `<span class="badge badge-red">Lost</span>`}</td>
        ${showActions ? `<td>${l.status === "active" && l.renewalCount === 0 ? `<button class="btn btn-sm btn-outline" onclick="renewLoan('${l._id}')">Renew</button>` : ""}</td>` : ""}</tr>`;
      const feedbackRow = needsFeedback ? `<tr><td colspan="${showActions ? 5 : 4}" style="background:var(--border-soft)">
        <div style="display:flex;gap:8px;align-items:center;padding:6px 2px;flex-wrap:wrap">
          <span class="small muted" style="white-space:nowrap">How was it?</span>
          <input type="text" id="fb-${l._id}" placeholder="One line about ${esc(l.itemId?.title||"this item")}…" style="flex:1;min-width:160px">
          <button class="btn btn-sm btn-primary" onclick="submitFeedback('${l._id}')">Share feedback</button>
        </div>
      </td></tr>` : "";
      return row + feedbackRow;
    }).join("")}
  </tbody></table></div>`;
}
window.renewLoan = async (loanId) => {
  try { const r = await Api.post(`/api/loans/${loanId}/renew`); Toast.ok(`Renewed "${r.title}" — new due date ${fmtDate(r.dueDate)}.`); Router.resolve(); }
  catch (err) { Toast.error(friendlyError(err)); }
};
window.submitFeedback = async (loanId) => {
  const input = document.getElementById(`fb-${loanId}`);
  const comment = (input?.value || "").trim();
  if (!comment) return Toast.error("Please write at least one line first.");
  try { await Api.post(`/api/loans/${loanId}/feedback`, { comment }); Toast.ok("Thanks for the feedback!"); Router.resolve(); }
  catch (err) { Toast.error(friendlyError(err)); }
};

Views.scan = async () => {
  const content = `
    ${scannerBoxHtml("scan-form", "scan-input")}
    <div id="scan-result" style="max-width:480px;margin:20px auto"></div>`;
  setTimeout(() => wireScannerBox("scan-form", "scan-input", onScanCode), 0);
  return UI.dashboardShell(memberSidebar(), content, "Scan & Borrow");
};
async function onScanCode(code) {
  const resultEl = document.getElementById("scan-result");
  resultEl.innerHTML = `<div class="skeleton" style="height:160px"></div>`;
  try {
    const preview = await Api.post("/api/loans/checkout-preview", { code });
    const { item, home, copy, blockers, dueDate } = preview;
    resultEl.innerHTML = `<div class="card">
      <span class="item-type-badge">${TYPE_LABEL[item.itemType] || item.itemType}</span>
      <h3 style="margin-top:8px">${esc(item.title)}</h3>
      <p class="muted small">${esc(home.name)} · Code ${esc(code)}${copy && copy.shelfLocation ? ` · Shelf: <strong>${esc(copy.shelfLocation)}</strong>` : ""}</p>
      ${blockers.length ? `<p class="error-text">${blockers.map(esc).join("<br>")}</p><button class="btn btn-outline" onclick="document.getElementById('scan-result').innerHTML=''">Scan another</button>`
        : `<p>Due date if borrowed today: <strong>${fmtDate(dueDate)}</strong></p>
           <button class="btn btn-primary btn-block" onclick="confirmCheckout('${code}')">Confirm checkout</button>`}
    </div>`;
  } catch (err) { resultEl.innerHTML = `<div class="card"><p class="error-text">${esc(friendlyError(err))}</p></div>`; }
}
window.confirmCheckout = async (code) => {
  try {
    const r = await Api.post("/api/loans/checkout", { code });
    Toast.ok(`Borrowed "${r.title}" — due back ${fmtDate(r.dueDate)}.`);
    location.hash = "#/my-books";
  } catch (err) { Toast.error(friendlyError(err)); }
};

Views.resolveCode = async ({ code }) => {
  code = code.toUpperCase();
  try {
    const data = await Api.get(`/api/copies/${code}`);
    if (State.user) { location.hash = "#/scan"; setTimeout(() => onScanCode(code), 150); return ""; }
    location.hash = `#/item/${data.item._id}`;
    return "";
  } catch (e) { return Views.notFound(); }
};

Views.myBooks = async () => {
  const [{ loans }, recoRes] = await Promise.all([
    Api.get("/api/loans/mine"), Api.get("/api/recommendations/mine").catch(() => ({ recommendations: [] })),
  ]);
  // Split into "currently borrowed" vs. "reading history" (returned/lost) rather than one flat table —
  // this page already covered the full borrowing history, this just makes that explicit and readable.
  const active = loans.filter((l) => l.status === "active");
  const past = loans.filter((l) => l.status !== "active");
  const recos = recoRes.recommendations || [];
  const content = `
    <h3>Currently borrowed</h3>
    ${active.length ? loanTableHtml(active, true) : `<div class="empty-state">You have no items checked out right now. <a href="#/scan">Scan an item to get started →</a></div>`}
    <h3 style="margin-top:28px">Reading history</h3>
    ${past.length ? loanTableHtml(past, true) : `<div class="empty-state">Nothing returned yet — past reads show up here once something's returned.</div>`}
    ${recommendationsSectionHtml(recos)}`;
  return UI.dashboardShell(memberSidebar(), content, "My Books");
};

/** A member's own reservation queue: waiting (with live position), ready (with the collect-by
 *  deadline), and history (fulfilled/cancelled/expired) — newest first. Cancelling here uses the same
 *  DELETE /api/reservations/:id as the item-detail page's Cancel button. */
const RESERVATION_STATUS_BADGE = {
  waiting: '<span class="badge badge-gray">Waiting</span>',
  ready: '<span class="badge badge-gold">Ready to collect</span>',
  fulfilled: '<span class="badge badge-green">Collected</span>',
  cancelled: '<span class="badge badge-gray">Cancelled</span>',
  expired: '<span class="badge badge-red">Hold expired</span>',
};
Views.myReservations = async () => {
  const { reservations } = await Api.get("/api/reservations/mine");
  const content = `<div class="table-wrap"><table><thead><tr><th>Title</th><th>Placed</th><th>Status</th><th></th></tr></thead><tbody>
    ${reservations.map((r) => {
      const title = r.itemId?.title || "—";
      let statusCell = RESERVATION_STATUS_BADGE[r.status] || r.status;
      if (r.status === "waiting") statusCell += ` <span class="small muted">— #${r.position || "?"} in line</span>`;
      if (r.status === "ready") statusCell += r.expiresAt ? ` <span class="small muted">— by ${fmtDateTime(r.expiresAt)}</span>` : "";
      const canCancel = r.status === "waiting" || r.status === "ready";
      return `<tr><td>${esc(title)}</td><td>${fmtDateTime(r.createdAt)}</td><td>${statusCell}</td>
        <td>${canCancel ? `<button class="btn btn-sm btn-outline" onclick="cancelMyReservation('${r._id}')">Cancel</button>` : ""}
        ${r.status === "ready" && r.itemId ? `<a class="btn btn-sm btn-primary" href="#/scan" style="margin-left:6px">Scan & Borrow</a>` : ""}</td></tr>`;
    }).join("")}
  </tbody></table></div>${reservations.length ? "" : '<div class="empty-state">You have no reservations. Browse the collection and reserve a title that\'s fully checked out.</div>'}`;
  return UI.dashboardShell(memberSidebar(), content, "My Reservations");
};

Views.fines = async () => {
  const { fines } = await Api.get("/api/fines/mine");
  const content = `<div class="table-wrap"><table><thead><tr><th>Date</th><th>Days overdue</th><th>Amount</th><th>Status</th><th></th></tr></thead><tbody>
    ${fines.map((f) => `<tr><td>${fmtDateTime(f.createdAt)}</td><td>${f.daysOverdue}</td><td>${money(f.amount)}</td>
      <td>${f.status === "unpaid" ? '<span class="badge badge-red">Unpaid</span>' : f.status === "paid" ? '<span class="badge badge-green">Paid</span>' : '<span class="badge badge-gray">Waived</span>'}</td>
      <td>${f.status === "unpaid" ? `<button class="btn btn-sm btn-primary" onclick="openPayModal('${f._id}',${f.amount})">Pay</button>` : ""}</td></tr>`).join("")}
  </tbody></table></div>${fines.length ? "" : '<div class="empty-state">No fines on record — thank you for returning items on time!</div>'}`;
  return UI.dashboardShell(memberSidebar(), content, "Fines & Payments");
};
window.openPayModal = async (fineId, amount) => {
  let payment;
  try { const r = await Api.post(`/api/fines/${fineId}/payment-attempt`, { method: "upi" }); payment = r.payment; }
  catch (err) { Toast.error(friendlyError(err)); return; }
  const upiVpa = State.policy?.upiVpa || "";
  const upiLink = upiVpa ? `upi://pay?pa=${encodeURIComponent(upiVpa)}&pn=NeduLib&am=${amount}&cu=INR&tn=${encodeURIComponent("NeduLib fine " + fineId.slice(-6))}` : "";
  Modal.open(`
    <div class="modal-head"><h3 style="margin:0">Pay ${money(amount)}</h3><button class="btn btn-ghost btn-sm" onclick="Modal.close()">✕</button></div>
    <div class="modal-body">
      ${upiVpa ? `<p class="small muted">Scan with any UPI app, or tap the link on your phone:</p>
         <div id="upi-qr-slot" class="text-center" style="margin:4px 0 8px"></div>
         <p class="text-center"><a class="btn btn-outline" href="${upiLink}">Open UPI app →</a></p><p class="small mono text-center">${esc(upiVpa)}</p>`
        : `<p class="small muted">UPI details haven't been configured yet by the administrator — please contact support for payment instructions, then submit your reference below once paid.</p>`}
      <div class="form-group" style="margin-top:14px"><label>Payment reference / UTR number</label><input type="text" id="pay-ref" inputmode="numeric" maxlength="12" placeholder="e.g. 123456789012">
      <p class="help-text">The 12-digit UTR number your UPI app shows after payment.</p></div>
    </div>
    <div class="modal-foot"><button class="btn btn-primary" id="pay-submit">I've paid — submit reference</button></div>`);
  if (upiVpa) {
    const qrSlot = document.getElementById("upi-qr-slot");
    if (qrSlot) new QRCode(qrSlot, { text: upiLink, width: 176, height: 176, correctLevel: QRCode.CorrectLevel.M });
  }
  document.getElementById("pay-submit").onclick = async () => {
    try { await Api.post(`/api/payments/${payment._id}/submit-reference`, { reference: document.getElementById("pay-ref").value, method: "upi" });
      Toast.ok("Thanks — an administrator will confirm your payment shortly."); Modal.close(); Router.resolve(); }
    catch (err) { Toast.error(friendlyError(err)); }
  };
};

Views.profile = async () => {
  const u = State.user;
  const content = `<div class="card" style="max-width:520px">
    <form id="profile-form">
      <div class="form-group"><label>Full name</label><input type="text" name="fullName" value="${esc(u.fullName)}"></div>
      <div class="form-group"><label>Email</label><input type="email" name="email" value="${esc(u.email)}"></div>
      <div class="form-group"><label>Address</label><input type="text" name="address" value="${esc(u.address || "")}"></div>
      <div class="form-group"><label>Home</label><select name="homeId"><option value="">—</option>${State.homes.map((h)=>`<option value="${h._id}" ${String(u.homeId)===h._id?"selected":""}>${esc(h.name)}</option>`).join("")}</select></div>
      <div class="form-group"><label>Mobile number</label><input type="text" value="${esc(u.mobile)}" disabled></div>
      <div class="form-group"><label>Library user number</label><input type="text" value="${esc(u.libraryUserNumber || "Pending approval")}" disabled></div>
      <button class="btn btn-primary" type="submit">Save changes</button>
    </form>
  </div>`;
  setTimeout(() => {
    document.getElementById("profile-form").addEventListener("submit", async (e) => {
      e.preventDefault(); const f = new FormData(e.target);
      try { const r = await Api.patch("/api/users/me/profile", { fullName: f.get("fullName"), email: f.get("email"), address: f.get("address"), homeId: f.get("homeId") || null });
        State.user = { ...State.user, ...r.user }; Toast.ok("Profile updated."); }
      catch (err) { Toast.error(friendlyError(err)); }
    });
  }, 0);
  return UI.dashboardShell(memberSidebar(), content, "My Profile");
};

/* =====================================================================================================
   11. ADMIN VIEWS
   ===================================================================================================== */
const ADMIN_NAV = [
  { label: "Dashboard", links: [["#/admin", "Dashboard"]] },
  { label: "Inventory", links: [["#/admin/inventory/add", "Add Item"], ["#/admin/inventory/items", "Manage Items"], ["#/admin/inventory/copies", "Manage Copies"], ["#/admin/inventory/scan", "Scan Item"], ["#/admin/inventory/categories", "Categories"], ["#/admin/inventory/homes", "Homes/Locations"]] },
  { label: "Circulation", links: [["#/admin/loans/all", "Issue Records"], ["#/admin/return", "Return Item"], ["#/admin/loans/active", "Active Loans"], ["#/admin/loans/overdue", "Overdue Items"], ["#/admin/reservations/all", "Reservations"]] },
  { label: "Users", links: [["#/admin/users/all", "All Users"], ["#/admin/users/pending", "Pending Verification"], ["#/admin/users/active", "Active Users"], ["#/admin/users/suspended", "Suspended Users"]] },
  { label: "Fines & Payments", links: [["#/admin/fines", "Outstanding Fines"], ["#/admin/payments", "Payments"], ["#/admin/payments/history", "Payment History"]] },
  { label: "Reports", links: [["#/admin/reports/issues", "Issues"], ["#/admin/reports/returns", "Returns"], ["#/admin/reports/fine_defaulters", "Fine Defaulters"], ["#/admin/reports/home_inventory", "Home-wise Inventory"], ["#/admin/reports/home_circulation", "Home-wise Circulation"], ["#/admin/reports/inventory", "Inventory"]] },
  { label: "System", links: [["#/admin/policies", "Library Policies"], ["#/admin/site-feedback", "Visitor Feedback"], ["#/admin/audit", "Audit Logs"], ["#/admin/mail-log", "Mail Log"]] },
];
// Links hidden from a home-scoped sub-admin: they affect the whole library (Homes/Locations, Library
// Policies), or are a main-admin-only record (Audit Logs) — see the clarifying decision in delivery notes.
const SUBADMIN_HIDDEN_LINKS = new Set(["#/admin/inventory/homes", "#/admin/policies", "#/admin/audit", "#/admin/mail-log"]);
function adminSidebar() {
  const nav = isSubadmin()
    ? ADMIN_NAV.map((g) => ({ ...g, links: g.links.filter(([h]) => !SUBADMIN_HIDDEN_LINKS.has(h)) })).filter((g) => g.links.length)
    : ADMIN_NAV;
  return nav.map((g) => `<div class="sidebar-group"><div class="sidebar-label">${g.label}</div>${g.links.map(([h, l]) => UI.sidebarLink(h, l)).join("")}</div>`).join("");
}
function adminShell(content, title) {
  let subNote = "";
  if (isSubadmin()) {
    const home = State.homes.find((h) => h._id === State.user.manageHomeId);
    subNote = `<p class="small muted" style="margin:-8px 0 16px">Sub-administrator for <strong>${esc(home ? home.name : "your assigned home")}</strong> — views and actions here are limited to that home.</p>`;
  }
  return UI.dashboardShell(adminSidebar(), subNote + content, title);
}

/* ---- Dashboard ---- */
Views.admin = {};
Views.admin.dashboard = async () => {
  const s = await Api.get("/api/stats");
  const content = `
    <div class="stat-row">
      <div class="stat-card"><div class="num">${s.totalItems}</div><div class="label">Total titles</div></div>
      <div class="stat-card"><div class="num">${s.totalCopies}</div><div class="label">Total copies</div></div>
      <div class="stat-card"><div class="num">${s.available}</div><div class="label">Available</div></div>
      <div class="stat-card"><div class="num">${s.issued}</div><div class="label">Currently issued</div></div>
    </div>
    <div class="stat-row" style="margin-top:16px">
      <div class="stat-card"><div class="num">${s.overdue}</div><div class="label">Overdue</div></div>
      <div class="stat-card"><div class="num">${s.activeUsers}</div><div class="label">Active users</div></div>
      <div class="stat-card"><div class="num">${s.pendingUsers}</div><div class="label">Pending verification</div></div>
      <div class="stat-card"><div class="num">${money(s.outstandingFinesTotal)}</div><div class="label">Outstanding fines (${s.outstandingFinesCount})</div></div>
      <div class="stat-card"><div class="num">${s.activeReservations ?? 0}</div><div class="label">Active reservations</div></div>
    </div>
    ${s.pendingUsers > 0 ? `<div class="card" style="margin-top:20px;border-color:var(--gold)"><strong>${s.pendingUsers} member(s) are waiting for approval.</strong> <a href="#/admin/users/pending">Review now →</a></div>` : ""}
    <div class="grid grid-2" style="margin-top:24px">
      <div class="card"><h4>Issues &amp; returns (last 6 months)</h4><canvas id="chart-trend" height="180"></canvas></div>
      <div class="card"><h4>Copies by home</h4><canvas id="chart-home" height="180"></canvas></div>
      <div class="card"><h4>Titles by category</h4><canvas id="chart-category" height="180"></canvas></div>
      <div class="card"><h4>Recent activity</h4>
        <p class="small" style="font-weight:700;margin-bottom:4px">Recent issues</p>
        ${s.recentIssues.map((l)=>`<p class="small muted" style="margin:2px 0">${esc(l.itemId?.title||"—")} → ${esc(l.userId?.fullName||"—")} (${fmtDate(l.issuedDate)})</p>`).join("") || '<p class="small muted">None yet.</p>'}
        <p class="small" style="font-weight:700;margin:10px 0 4px">Recent returns</p>
        ${s.recentReturns.map((l)=>`<p class="small muted" style="margin:2px 0">${esc(l.itemId?.title||"—")} ← ${esc(l.userId?.fullName||"—")} (${fmtDate(l.returnedDate)})</p>`).join("") || '<p class="small muted">None yet.</p>'}
      </div>
    </div>`;
  setTimeout(() => {
    const months = s.monthly.map((m) => m.month);
    new Chart(document.getElementById("chart-trend"), { type: "line", data: { labels: months, datasets: [
      { label: "Issues", data: s.monthly.map((m) => m.issues), borderColor: "#1f4d3a", backgroundColor: "#1f4d3a22", tension: .3 },
      { label: "Returns", data: s.monthly.map((m) => m.returns), borderColor: "#b8862f", backgroundColor: "#b8862f22", tension: .3 }] },
      options: { plugins: { legend: { position: "bottom" } }, scales: { y: { beginAtZero: true, ticks: { precision: 0 } } } } });
    new Chart(document.getElementById("chart-home"), { type: "bar", data: { labels: s.itemsByHome.map((h) => h.home), datasets: [{ data: s.itemsByHome.map((h) => h.count), backgroundColor: "#1f4d3a" }] },
      options: { plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true, ticks: { precision: 0 } } } } });
    new Chart(document.getElementById("chart-category"), { type: "bar", data: { labels: s.itemsByCategory.map((c) => c.category), datasets: [{ data: s.itemsByCategory.map((c) => c.count), backgroundColor: "#b8862f" }] },
      options: { indexAxis: "y", plugins: { legend: { display: false } }, scales: { x: { beginAtZero: true, ticks: { precision: 0 } } } } });
  }, 0);
  return adminShell(content, "Admin Dashboard");
};

/* ---- Inventory: Add Item ---- */
Views.admin.addItem = async () => {
  const content = `<div class="card" style="max-width:640px">
    <form id="add-item-form">
      <fieldset><legend>Basic information</legend>
        <div class="grid grid-2">
          <div class="form-group"><label>Item type</label><select name="itemType" id="ai-itemType" required>${Object.entries(TYPE_LABEL).map(([k,v])=>`<option value="${k}">${v}</option>`).join("")}</select></div>
          <div class="form-group"><label>Category</label><select name="categoryId" required><option value="">— Choose —</option>${State.categories.map((c)=>`<option value="${c._id}">${esc(c.name)}</option>`).join("")}</select></div>
        </div>
        <div class="form-group"><label>Title</label><input type="text" name="title" required></div>
        <div class="grid grid-2">
          <div class="form-group"><label>Author / Creator</label><input type="text" name="author" required></div>
          <div class="form-group">
            <label>ISBN / identifier</label>
            <div style="display:flex;gap:8px">
              <input type="text" name="isbn" id="ai-isbn" placeholder="e.g. 9788171308424 (ISBN-13)" style="flex:1">
              <button type="button" class="btn btn-outline btn-sm" id="ai-isbn-fetch" style="white-space:nowrap">Fetch details</button>
            </div>
            <p class="help-text" id="ai-isbn-status">Required for books. Prefer the 13-digit ISBN-13 printed above the barcode on the back cover (ISBN-10 also works). Tap "Fetch details" to auto-fill title, author, publisher, year — then review before saving. Auto-fill often can't find Malayalam/regional-language, self-published, or very recently published titles; just enter those details by hand.</p>
          </div>
          <div class="form-group"><label>Publisher</label><input type="text" name="publisher" required></div>
          <div class="form-group"><label>Publication year</label><input type="number" name="publicationYear" required></div>
          <div class="form-group"><label>Edition</label><input type="text" name="edition" required></div>
          <div class="form-group"><label>Language</label><select name="language" required><option value="">— Choose —</option>${LANGUAGE_OPTIONS.map((l)=>`<option value="${l}">${l}</option>`).join("")}</select></div>
        </div>
        <div class="form-group"><label>Description</label><textarea name="description" rows="2" required></textarea></div>
        <div class="form-group"><label>Keywords (comma-separated)</label><input type="text" name="keywords" required></div>
        ${photoPickerFieldHtml({ previewId: "ai-photo-preview", inputId: "ai-photo" })}
      </fieldset>
      <fieldset><legend>Physical information</legend>
        <div class="grid grid-2">
          <div class="form-group"><label>Home / library location (optional)</label><select name="homeId" id="ai-homeId"><option value="">— Not yet assigned —</option>${(isSubadmin() ? State.homes.filter((h) => h._id === State.user.manageHomeId) : State.homes).map((h)=>`<option value="${h._id}">${esc(h.name)} (${h.shortCode})</option>`).join("")}</select>
            <p class="help-text">${isSubadmin() ? "As a sub-administrator, copies you add are always assigned to your own home." : "Leave unassigned to catalogue the title now and add physical copies to a home later."}</p></div>
          <div class="form-group"><label>Number of copies</label><input class="copy-field" type="number" name="count" value="1" min="1" max="100"></div>
          <div class="form-group"><label>Condition</label><input class="copy-field" type="text" name="condition" value="Good"></div>
          <div class="form-group"><label>Acquisition date</label><input class="copy-field" type="date" name="acquisitionDate"></div>
          <div class="form-group"><label>Price / value (₹)</label><input class="copy-field" type="number" name="priceValue"></div>
          <div class="form-group"><label>Storage location / shelf</label><input class="copy-field" type="text" name="shelfLocation"></div>
        </div>
        <div class="form-group"><label>Remarks</label><input class="copy-field" type="text" name="remarks"></div>
      </fieldset>
      <button class="btn btn-primary btn-lg" type="submit">Save item &amp; generate QR codes</button>
    </form>
  </div>`;
  setTimeout(() => {
    const form = document.getElementById("add-item-form");
    const itemTypeSel = document.getElementById("ai-itemType");
    const isbnInput = document.getElementById("ai-isbn");
    const homeSel = document.getElementById("ai-homeId");
    const copyFields = form.querySelectorAll(".copy-field");
    function syncIsbnRequired() { isbnInput.required = itemTypeSel.value === "book"; }
    function syncCopyRequired() { const needed = !!homeSel.value; copyFields.forEach((el) => { el.required = needed; }); }
    itemTypeSel.addEventListener("change", syncIsbnRequired);
    homeSel.addEventListener("change", syncCopyRequired);
    syncIsbnRequired(); syncCopyRequired();

    let aiPhotoDataUrl = "";
    wirePhotoPicker({ inputId: "ai-photo", previewId: "ai-photo-preview" }, (dataUrl) => { aiPhotoDataUrl = dataUrl; });

    document.getElementById("ai-isbn-fetch").addEventListener("click", async () => {
      const isbn = isbnInput.value.trim();
      const statusEl = document.getElementById("ai-isbn-status");
      if (!isbn) return Toast.error("Enter an ISBN first.");
      const prevStatus = statusEl.textContent;
      statusEl.textContent = "Looking up…";
      try {
        const { details } = await Api.get(`/api/lookup/isbn/${encodeURIComponent(isbn)}`);
        if (details.title) form.querySelector('[name="title"]').value = details.title;
        if (details.author) form.querySelector('[name="author"]').value = details.author;
        if (details.publisher) form.querySelector('[name="publisher"]').value = details.publisher;
        if (details.publicationYear) form.querySelector('[name="publicationYear"]').value = details.publicationYear;
        if (details.description) form.querySelector('[name="description"]').value = details.description;
        statusEl.textContent = "Details fetched — please review every field before saving.";
        Toast.ok("Fetched bibliographic details — please double-check them.");
      } catch (err) { statusEl.textContent = prevStatus; Toast.error(friendlyError(err)); }
    });

    form.addEventListener("submit", async (e) => {
      e.preventDefault(); const f = new FormData(e.target);
      try {
        const item = await Api.post("/api/items", {
          itemType: f.get("itemType"), title: f.get("title"), author: f.get("author"), isbn: f.get("isbn"),
          publisher: f.get("publisher"), publicationYear: f.get("publicationYear") ? Number(f.get("publicationYear")) : null,
          edition: f.get("edition"), language: f.get("language"), categoryId: f.get("categoryId") || null,
          description: f.get("description"), keywords: (f.get("keywords")||"").split(",").map(s=>s.trim()).filter(Boolean),
          photoUrl: aiPhotoDataUrl,
        });
        let copiesRes = null;
        if (f.get("homeId")) {
          copiesRes = await Api.post(`/api/items/${item.item._id}/copies`, {
            homeId: f.get("homeId"), count: Number(f.get("count")) || 1, condition: f.get("condition"),
            acquisitionDate: f.get("acquisitionDate") || null, priceValue: f.get("priceValue") ? Number(f.get("priceValue")) : null,
            shelfLocation: f.get("shelfLocation"), remarks: f.get("remarks"),
          });
        }
        Toast.ok(copiesRes
          ? `"${item.item.title}" added with ${copiesRes.count} cop${copiesRes.count===1?"y":"ies"}: ${copiesRes.copies.map(c=>c._id).join(", ")}`
          : `"${item.item.title}" catalogued — add physical copies for it later from Manage Items.`);
        e.target.reset(); syncIsbnRequired(); syncCopyRequired();
        aiPhotoDataUrl = ""; document.getElementById("ai-photo-preview").innerHTML = `<span class="photo-preview-empty">No photo</span>`;
      } catch (err) { Toast.error(friendlyError(err)); }
    });
  }, 0);
  return adminShell(content, "Add Item");
};

/* ---- Inventory: Manage Items ---- */
Views.admin.items = async () => {
  const { items } = await Api.get("/api/items?pageSize=500");
  const content = `<div class="table-wrap"><table><thead><tr><th>Title</th><th>Type</th><th>Copies</th><th>Available</th><th></th></tr></thead><tbody>
    ${items.map((i) => `<tr><td><a href="#/item/${i._id}">${esc(i.title)}</a><div class="small muted">${esc(i.author||"")}</div></td><td>${TYPE_LABEL[i.itemType]}</td><td>${i.copyCount}</td><td>${i.availableCount}</td>
      <td><button class="btn btn-sm btn-outline" onclick="openEditItemModal('${i._id}')">Edit</button></td></tr>`).join("")}
  </tbody></table></div>`;
  return adminShell(content, "Manage Items");
};
window.openEditItemModal = async (itemId) => {
  const { item } = await Api.get(`/api/items/${itemId}`);
  Modal.open(`<div class="modal-head"><h3 style="margin:0">Edit — ${esc(item.title)}</h3><button class="btn btn-ghost btn-sm" onclick="Modal.close()">✕</button></div>
    <div class="modal-body"><form id="edit-item-form">
      <div class="grid grid-2">
        <div class="form-group"><label>Item type</label><select name="itemType">${Object.entries(TYPE_LABEL).map(([k,v])=>`<option value="${k}" ${item.itemType===k?"selected":""}>${v}</option>`).join("")}</select></div>
        <div class="form-group"><label>Category</label><select name="categoryId"><option value="">—</option>${State.categories.map((c)=>`<option value="${c._id}" ${String(item.categoryId)===c._id?"selected":""}>${esc(c.name)}</option>`).join("")}</select></div>
      </div>
      <div class="form-group"><label>Title</label><input type="text" name="title" value="${esc(item.title)}"></div>
      <div class="grid grid-2">
        <div class="form-group"><label>Author / Creator</label><input type="text" name="author" value="${esc(item.author||"")}"></div>
        <div class="form-group"><label>ISBN / identifier</label><input type="text" name="isbn" value="${esc(item.isbn||"")}" placeholder="e.g. 9788171308424 (ISBN-13)"></div>
        <div class="form-group"><label>Publisher</label><input type="text" name="publisher" value="${esc(item.publisher||"")}"></div>
        <div class="form-group"><label>Publication year</label><input type="number" name="publicationYear" value="${item.publicationYear ?? ""}"></div>
        <div class="form-group"><label>Edition</label><input type="text" name="edition" value="${esc(item.edition||"")}"></div>
        <div class="form-group"><label>Language</label><select name="language">${LANGUAGE_OPTIONS.map((l)=>`<option value="${l}" ${item.language===l?"selected":""}>${l}</option>`).join("")}</select></div>
      </div>
      <div class="form-group"><label>Description</label><textarea name="description" rows="3">${esc(item.description||"")}</textarea></div>
      <div class="form-group"><label>Keywords (comma-separated)</label><input type="text" name="keywords" value="${esc((item.keywords||[]).join(", "))}"></div>
      ${photoPickerFieldHtml({ previewId: "ei-photo-preview", inputId: "ei-photo", removeId: "ei-photo-remove", existingUrl: item.photoUrl || "" })}
      <div class="checkbox-row"><input type="checkbox" name="isActive" id="ei-active" ${item.isActive?"checked":""}><label for="ei-active" style="margin:0">Active (available for circulation)</label></div>
    </form></div>
    <div class="modal-foot"><button class="btn btn-primary" id="edit-item-save">Save</button></div>`);
  let eiPhotoDataUrl = item.photoUrl || "";
  wirePhotoPicker({ inputId: "ei-photo", previewId: "ei-photo-preview", removeId: "ei-photo-remove" }, (dataUrl) => { eiPhotoDataUrl = dataUrl; });
  document.getElementById("edit-item-save").onclick = async () => {
    const f = new FormData(document.getElementById("edit-item-form"));
    try {
      await Api.patch(`/api/items/${itemId}`, {
        itemType: f.get("itemType"), categoryId: f.get("categoryId") || null, title: f.get("title"),
        author: f.get("author"), isbn: f.get("isbn"), publisher: f.get("publisher"),
        publicationYear: f.get("publicationYear") ? Number(f.get("publicationYear")) : null,
        edition: f.get("edition"), language: f.get("language"), description: f.get("description"),
        keywords: (f.get("keywords")||"").split(",").map((s)=>s.trim()).filter(Boolean),
        isActive: f.get("isActive")==="on", photoUrl: eiPhotoDataUrl,
      });
      Toast.ok("Item updated."); Modal.close(); Router.resolve();
    } catch (err) { Toast.error(friendlyError(err)); }
  };
};

/* ---- Inventory: Manage Copies ---- */
Views.admin.copies = async () => {
  const { copies } = await Api.get("/api/copies");
  const content = `
    <div class="toolbar">
      <select id="copies-label-size" style="max-width:280px">
        <option value="sheet">Standard (A4 cut-sheet)</option>
        <option value="thermal">Thermal label printer (58mm roll)</option>
      </select>
      <button class="btn btn-outline" id="print-selected">Print selected labels</button>
    </div>
    <div class="table-wrap"><table><thead><tr><th><input type="checkbox" id="copy-select-all"></th><th>Code</th><th>Title</th><th>Home</th><th>Status</th><th>Condition</th><th></th></tr></thead><tbody>
    ${copies.map((c) => `<tr><td><input type="checkbox" class="copy-check" value="${c._id}"></td><td class="mono">${c._id}</td><td>${esc(c.itemId?.title||"—")}</td><td>${esc(c.homeId?.name||"—")}</td>
      <td><span class="badge ${c.status==='available'?'badge-green':c.status==='issued'?'badge-blue':'badge-red'}">${c.status}</span></td><td>${esc(c.condition)}</td>
      <td><button class="btn btn-sm btn-outline" onclick="previewCopyQr('${c._id}')">QR</button> <button class="btn btn-sm btn-ghost" onclick="openEditCopyModal('${c._id}')">Edit</button></td></tr>`).join("")}
  </tbody></table></div>`;
  setTimeout(() => {
    document.getElementById("copy-select-all").addEventListener("change", (e) => document.querySelectorAll(".copy-check").forEach((c) => (c.checked = e.target.checked)));
    document.getElementById("print-selected").addEventListener("click", async () => {
      const codes = [...document.querySelectorAll(".copy-check:checked")].map((c) => c.value);
      if (!codes.length) return Toast.error("Select at least one copy first.");
      const list = await Promise.all(codes.map(async (code) => {
        const { copy, item, home } = await Api.get(`/api/copies/${code}`);
        return { code, homeName: home.name, title: item.title, shelfLocation: copy.shelfLocation };
      }));
      Sticker.printCodes(list, { thermal: document.getElementById("copies-label-size").value === "thermal" });
    });
  }, 0);
  return adminShell(content, "Manage Copies");
};
window.previewCopyQr = async (code) => { const { copy, item, home } = await Api.get(`/api/copies/${code}`); Sticker.previewModal(code, item, home, copy.shelfLocation); };
window.openEditCopyModal = async (code) => {
  const { copy } = await Api.get(`/api/copies/${code}`).then((d) => ({ copy: d.copy }));
  Modal.open(`<div class="modal-head"><h3 style="margin:0">Edit copy ${code}</h3><button class="btn btn-ghost btn-sm" onclick="Modal.close()">✕</button></div>
    <div class="modal-body"><form id="edit-copy-form">
      <div class="form-group"><label>Status</label><select name="status">${["available","issued","lost","damaged","maintenance","archived"].map(s=>`<option value="${s}" ${copy.status===s?"selected":""}>${s}</option>`).join("")}</select></div>
      <div class="form-group"><label>Condition</label><input type="text" name="condition" value="${esc(copy.condition)}"></div>
      <div class="grid grid-2">
        <div class="form-group"><label>Acquisition date</label><input type="date" name="acquisitionDate" value="${copy.acquisitionDate||""}"></div>
        <div class="form-group"><label>Price / value (₹)</label><input type="number" name="priceValue" value="${copy.priceValue ?? ""}"></div>
      </div>
      <div class="form-group"><label>Shelf location</label><input type="text" name="shelfLocation" value="${esc(copy.shelfLocation||"")}"></div>
      <div class="form-group"><label>Remarks</label><input type="text" name="remarks" value="${esc(copy.remarks||"")}"></div>
    </form></div>
    <div class="modal-foot"><button class="btn btn-primary" id="edit-copy-save">Save</button></div>`);
  document.getElementById("edit-copy-save").onclick = async () => {
    const f = new FormData(document.getElementById("edit-copy-form"));
    try {
      const patch = Object.fromEntries(f);
      patch.priceValue = f.get("priceValue") ? Number(f.get("priceValue")) : null;
      await Api.patch(`/api/copies/${code}`, patch);
      Toast.ok("Copy updated."); Modal.close(); Router.resolve();
    } catch (err) { Toast.error(friendlyError(err)); }
  };
};

/* ---- Inventory: Scan Item (lookup only — shows status + relevant action) ---- */
Views.admin.scanItem = async () => {
  const content = `${scannerBoxHtml("admin-scan-form", "admin-scan-input")}<div id="admin-scan-result" style="max-width:480px;margin:20px auto"></div>`;
  setTimeout(() => wireScannerBox("admin-scan-form", "admin-scan-input", async (code) => {
    const resultEl = document.getElementById("admin-scan-result");
    try {
      const { copy, item, home } = await Api.get(`/api/copies/${code}`);
      resultEl.innerHTML = `<div class="card"><h3>${esc(item.title)}</h3><p class="muted small">${esc(home.name)} · ${code} · <span class="badge ${copy.status==='available'?'badge-green':'badge-blue'}">${copy.status}</span>${copy.shelfLocation?` · Shelf: <strong>${esc(copy.shelfLocation)}</strong>`:""}</p>
        <div class="toolbar">
          ${copy.status === "available" ? `<a class="btn btn-outline" href="#/admin/inventory/copies">Manage copy</a>` : ""}
          ${copy.status === "issued" ? `<a class="btn btn-primary" href="#/admin/return">Return this item →</a>` : ""}
          <button class="btn btn-ghost" onclick="previewCopyQr('${code}')">View / print QR</button>
        </div></div>`;
    } catch (err) { resultEl.innerHTML = `<div class="card"><p class="error-text">${esc(friendlyError(err))}</p></div>`; }
  }), 0);
  return adminShell(content, "Scan Item");
};

/* ---- Inventory: Categories ---- */
Views.admin.categories = async () => {
  const content = `
    <form id="add-cat-form" class="toolbar"><input type="text" name="name" placeholder="New category name" required><button class="btn btn-primary" type="submit">Add</button></form>
    <div class="table-wrap"><table><thead><tr><th>Name</th><th></th></tr></thead><tbody>
      ${State.categories.map((c) => `<tr><td>${esc(c.name)}</td><td><button class="btn btn-sm btn-ghost" onclick="deleteCategory('${c._id}')">Delete</button></td></tr>`).join("")}
    </tbody></table></div>`;
  setTimeout(() => document.getElementById("add-cat-form").addEventListener("submit", async (e) => {
    e.preventDefault(); const name = new FormData(e.target).get("name");
    try { const r = await Api.post("/api/categories", { name }); State.categories.push(r.category); Toast.ok("Category added."); Router.resolve(); }
    catch (err) { Toast.error(friendlyError(err)); }
  }), 0);
  return adminShell(content, "Categories");
};
window.deleteCategory = async (id) => {
  if (!(await confirmDialog("Delete this category?"))) return;
  try { await Api.del(`/api/categories/${id}`); State.categories = State.categories.filter((c) => c._id !== id); Toast.ok("Deleted."); Router.resolve(); }
  catch (err) { Toast.error(friendlyError(err)); }
};

/* ---- Inventory: Homes/Locations ---- */
Views.admin.homes = async () => {
  const content = `
    <div class="toolbar"><button class="btn btn-primary" onclick="homeModal()">+ Add home</button></div>
    <div class="grid grid-2">${State.homes.map((h) => `<div class="card-flat"><strong>${esc(h.name)}</strong> <span class="badge badge-gold">${h.shortCode}</span>
      <p class="small muted">${esc(h.address||"")}</p><button class="btn btn-sm btn-outline" onclick='homeModal(${JSON.stringify(h).replace(/'/g,"&apos;")})'>Edit</button></div>`).join("")}</div>`;
  return adminShell(content, "Homes / Locations");
};
window.homeModal = (home) => {
  Modal.open(`<div class="modal-head"><h3 style="margin:0">${home ? "Edit" : "Add"} home</h3><button class="btn btn-ghost btn-sm" onclick="Modal.close()">✕</button></div>
    <div class="modal-body"><form id="home-form">
      <div class="form-group"><label>Short code (2-4 letters, locked once copies are issued)</label><input type="text" name="shortCode" value="${home?esc(home.shortCode):""}" ${home?"disabled":""} required></div>
      <div class="form-group"><label>Full name</label><input type="text" name="name" value="${home?esc(home.name):""}" required></div>
      <div class="form-group"><label>Address</label><input type="text" name="address" value="${home?esc(home.address||""):""}"></div>
      <div class="form-group"><label>Contact</label><input type="text" name="contact" value="${home?esc(home.contact||""):""}"></div>
      <div class="form-group"><label>Description</label><textarea name="description" rows="2">${home?esc(home.description||""):""}</textarea></div>
      <div class="form-group"><label>360° tour images (optional)</label>
        <textarea name="tourImages" rows="3" placeholder="One equirectangular photo URL per line">${home && home.tourImages ? esc(home.tourImages.join("\n")) : ""}</textarea>
        <p class="help-text">Paste the URL of one or more 360° (equirectangular) photos of this home, one per line. A "360° Tour" link appears automatically once at least one is added. Try the sample: ${location.origin}/images/sample-360-placeholder.svg</p></div>
    </form></div>
    <div class="modal-foot"><button class="btn btn-primary" id="home-save">Save</button></div>`);
  document.getElementById("home-save").onclick = async () => {
    const f = Object.fromEntries(new FormData(document.getElementById("home-form")));
    f.tourImages = (f.tourImages || "").split("\n").map((s) => s.trim()).filter(Boolean);
    try {
      if (home) await Api.patch(`/api/homes/${home._id}`, f); else { const r = await Api.post("/api/homes", f); State.homes.push(r.home); }
      Toast.ok("Saved."); Modal.close();
      const hr = await Api.get("/api/homes"); State.homes = hr.homes; Router.resolve();
    } catch (err) { Toast.error(friendlyError(err)); }
  };
};

/* ---- Circulation: Return Item ---- */
Views.admin.returnItem = async () => {
  const content = `${scannerBoxHtml("return-form", "return-input")}<div id="return-result" style="max-width:480px;margin:20px auto"></div>`;
  setTimeout(() => wireScannerBox("return-form", "return-input", async (code) => {
    const resultEl = document.getElementById("return-result");
    resultEl.innerHTML = `<div class="skeleton" style="height:160px"></div>`;
    try {
      const p = await Api.post("/api/loans/return-preview", { code });
      resultEl.innerHTML = `<div class="card">
        <h3>${esc(p.item.title)}</h3>
        <p class="muted small">Borrower: <strong>${esc(p.borrower.fullName)}</strong> (${esc(p.borrower.libraryUserNumber||p.borrower.mobile)})</p>
        ${p.copy && p.copy.shelfLocation ? `<p class="small">Shelf: <strong>${esc(p.copy.shelfLocation)}</strong></p>` : ""}
        <p class="small">Issued: ${fmtDate(p.loan.issuedDate)} · Due: ${fmtDate(p.loan.dueDate)}${p.loan.renewalCount?" (renewed)":""}</p>
        ${p.daysOverdue > 0 ? `<p class="error-text">${p.daysOverdue} day(s) overdue — fine of ${money(p.fineAmount)} will be recorded.</p>` : `<p style="color:var(--green)">Returned on time — no fine.</p>`}
        <button class="btn btn-primary btn-block" onclick="confirmReturn('${code}')">Confirm return</button>
      </div>`;
    } catch (err) { resultEl.innerHTML = `<div class="card"><p class="error-text">${esc(friendlyError(err))}</p></div>`; }
  }), 0);
  return adminShell(content, "Return Item");
};
window.confirmReturn = async (code) => {
  try { const r = await Api.post("/api/loans/return", { code }); Toast.ok(`"${r.item.title}" returned.${r.fine ? " Fine: " + money(r.fine.amount) : ""}`); location.hash = "#/admin"; }
  catch (err) { Toast.error(friendlyError(err)); }
};

/* ---- Circulation: loan lists (Issue Records / Active / Overdue / Renewals share one view) ---- */
const LOAN_STATUS_TITLES = { all: "Issue Records", active: "Active Loans", overdue: "Overdue Items", due_soon: "Renewals", returned: "Returned", lost: "Lost Items" };
Views.admin.loans = async ({ status }) => {
  const { loans, today } = await Api.get(`/api/loans?status=${status}`);
  const content = `<div class="table-wrap"><table><thead><tr><th>Title</th><th>Copy</th><th>Member</th><th>Issued</th><th>Due</th><th>Status</th></tr></thead><tbody>
    ${loans.map((l) => { const overdue = l.status === "active" && l.dueDate < today;
      return `<tr><td>${esc(l.itemId?.title||"—")}</td><td class="mono">${l.copyId}</td><td>${esc(l.userId?.fullName||"—")}<div class="small muted">${esc(l.userId?.libraryUserNumber||"")}</div></td>
        <td>${fmtDate(l.issuedDate)}</td><td>${fmtDate(l.dueDate)}</td>
        <td>${overdue?'<span class="badge badge-red">Overdue</span>':l.status==='active'?'<span class="badge badge-green">Active</span>':l.status==='returned'?'<span class="badge badge-gray">Returned</span>':'<span class="badge badge-red">Lost</span>'}${l.renewalCount?' <span class="badge badge-gold">Renewed</span>':''}</td></tr>`;
    }).join("")}
  </tbody></table></div>${loans.length ? "" : '<div class="empty-state">Nothing to show here.</div>'}`;
  return adminShell(content, LOAN_STATUS_TITLES[status] || "Loans");
};

/* ---- Circulation: Reservations (not home-scoped — see reservationsService.listAll for why) ---- */
const RESERVATION_ADMIN_TABS = [["all", "All"], ["waiting", "Waiting"], ["ready", "Ready to collect"], ["history", "History"]];
Views.admin.reservations = async ({ status }) => {
  const filter = status || "all";
  const { reservations: all } = await Api.get("/api/reservations");
  const reservations = filter === "all" ? all
    : filter === "history" ? all.filter((r) => ["fulfilled", "cancelled", "expired"].includes(r.status))
    : all.filter((r) => r.status === filter);
  const content = `
    <div class="toolbar" style="margin-bottom:14px">${RESERVATION_ADMIN_TABS.map(([v, l]) => `<a class="btn btn-sm ${filter === v ? "btn-primary" : "btn-outline"}" href="#/admin/reservations/${v}">${l}</a>`).join("")}</div>
    <div class="table-wrap"><table><thead><tr><th>Title</th><th>Member</th><th>Placed</th><th>Status</th><th></th></tr></thead><tbody>
    ${reservations.map((r) => {
      let statusCell = RESERVATION_STATUS_BADGE[r.status] || r.status;
      if (r.status === "ready" && r.expiresAt) statusCell += ` <span class="small muted">— by ${fmtDateTime(r.expiresAt)}</span>`;
      const canCancel = r.status === "waiting" || r.status === "ready";
      return `<tr><td>${esc(r.itemId?.title || "—")}</td><td>${esc(r.userId?.fullName || "—")}<div class="small muted">${esc(r.userId?.libraryUserNumber || "")}</div></td>
        <td>${fmtDateTime(r.createdAt)}</td><td>${statusCell}</td>
        <td>${canCancel ? `<button class="btn btn-sm btn-outline" onclick="adminCancelReservation('${r._id}')">Cancel</button>` : ""}</td></tr>`;
    }).join("")}
    </tbody></table></div>${reservations.length ? "" : '<div class="empty-state">Nothing to show here.</div>'}`;
  return adminShell(content, "Reservations");
};
window.adminCancelReservation = async (id) => {
  if (!(await confirmDialog("Cancel this member's reservation? If a copy is currently being held for them, it will move on to the next member in line."))) return;
  try { await Api.del(`/api/reservations/${id}`); Toast.ok("Reservation cancelled."); Router.resolve(); }
  catch (err) { Toast.error(friendlyError(err)); }
};

/* ---- Users ---- */
const USER_STATUS_TITLES = { all: "All Users", pending: "Pending Verification", active: "Active Users", suspended: "Suspended Users" };
function homeNameById(id) { const h = State.homes.find((x) => x._id === id); return h ? h.name : ""; }
Views.admin.users = async ({ status }) => {
  const q = status === "all" ? "" : `?status=${status}`;
  const { users } = await Api.get(`/api/users${q}`);
  // Bulk checkbox selection (Delete / Edit email / Edit library ID from one toolbar) is a main-admin
  // tool only — a sub-admin never gets to delete or hand-edit these fields, same restriction as the
  // individual Delete/Make-admin buttons in userRowActions() below.
  const canBulk = isAdmin();
  const content = `
    ${canBulk ? `<div class="toolbar" id="users-bulk-toolbar">
      <span class="small muted" id="users-bulk-count">0 selected</span>
      <button class="btn btn-outline btn-sm" type="button" id="users-bulk-delete">Delete</button>
      <button class="btn btn-outline btn-sm" type="button" id="users-bulk-edit-email">Edit email</button>
      <button class="btn btn-outline btn-sm" type="button" id="users-bulk-edit-libnum">Edit library ID</button>
    </div>` : ""}
    <div class="table-wrap"><table><thead><tr>
      ${canBulk ? `<th><input type="checkbox" id="users-select-all"></th>` : ""}
      <th>Name</th><th>Mobile</th><th>Email</th><th>Library #</th><th>Home</th><th>Role</th><th>Status</th><th>Registration fee</th><th></th></tr></thead><tbody>
    ${users.map((u) => `<tr data-user-row="${u._id}">
      ${canBulk ? `<td><input type="checkbox" class="user-check" value="${u._id}" data-name="${esc(u.fullName)}" data-email="${esc(u.email)}" data-libnum="${esc(u.libraryUserNumber||"")}"></td>` : ""}
      <td>${esc(u.fullName)}</td><td class="mono">${esc(u.mobile)}</td><td class="mono user-email-cell">${esc(u.email)}</td><td class="mono user-libnum-cell">${esc(u.libraryUserNumber||"—")}</td>
      <td class="small">${esc(homeNameById(u.homeId) || "—")}</td>
      <td>${roleBadgeHtml(u)}</td>
      <td>${statusBadgeHtml(u.status)}</td>
      <td>${registrationFeeCellHtml(u.registrationPayment)}</td>
      <td>${userRowActions(u)}</td></tr>`).join("")}
  </tbody></table></div>${users.length ? "" : '<div class="empty-state">No users in this view.</div>'}`;
  if (canBulk) setTimeout(() => wireUsersBulkToolbar(), 0);
  return adminShell(content, USER_STATUS_TITLES[status] || "Users");
};
function wireUsersBulkToolbar() {
  const selectAll = document.getElementById("users-select-all");
  const countEl = document.getElementById("users-bulk-count");
  const checks = () => [...document.querySelectorAll(".user-check")];
  const checked = () => checks().filter((c) => c.checked);
  function updateCount() {
    const n = checked().length;
    countEl.textContent = n === 1 ? "1 selected" : `${n} selected`;
  }
  selectAll.addEventListener("change", (e) => { checks().forEach((c) => { if (!c.disabled) c.checked = e.target.checked; }); updateCount(); });
  document.querySelectorAll(".user-check").forEach((c) => c.addEventListener("change", updateCount));
  document.getElementById("users-bulk-delete").addEventListener("click", async () => {
    const rows = checked();
    if (!rows.length) return Toast.error("Select at least one user first.");
    const names = rows.map((c) => c.dataset.name).join(", ");
    const plural = rows.length > 1;
    const subject = plural ? `these ${rows.length} members` : names;
    const pronoun = plural ? "Their accounts will" : "Their account will";
    if (!(await confirmDialog(`Permanently delete ${subject}? ${pronoun} be removed completely and this cannot be undone. Their past loan/fine/payment history is kept for reports, but the account itself is gone for good.`, { danger: true, confirmLabel: "Delete permanently" }))) return;
    let okCount = 0;
    for (const c of rows) {
      try {
        await Api.del(`/api/users/${c.value}`);
        const row = document.querySelector(`tr[data-user-row="${c.value}"]`);
        if (row) row.remove();
        okCount++;
      } catch (err) { Toast.error(`${c.dataset.name}: ${friendlyError(err)}`); }
    }
    if (okCount) Toast.ok(okCount === 1 ? "Member deleted." : `${okCount} members deleted.`);
    updateCount();
    const tbody = document.querySelector(".table-wrap tbody");
    if (tbody && !tbody.querySelector("tr")) Router.resolve();
  });
  document.getElementById("users-bulk-edit-email").addEventListener("click", () => {
    const rows = checked();
    if (rows.length !== 1) return Toast.error("Please select exactly one user to edit their email.");
    openUserFieldEditModal(rows[0].value, rows[0].dataset.name, "email", rows[0].dataset.email);
  });
  document.getElementById("users-bulk-edit-libnum").addEventListener("click", () => {
    const rows = checked();
    if (rows.length !== 1) return Toast.error("Please select exactly one user to edit their library ID.");
    openUserFieldEditModal(rows[0].value, rows[0].dataset.name, "libraryUserNumber", rows[0].dataset.libnum);
  });
}
window.openUserFieldEditModal = (userId, fullName, field, currentValue) => {
  const label = field === "email" ? "Email address" : "Library user number";
  const inputType = field === "email" ? "email" : "text";
  Modal.open(`
    <div class="modal-head"><h3 style="margin:0">Edit ${esc(label.toLowerCase())}</h3><button class="btn btn-ghost btn-sm" onclick="Modal.close()">✕</button></div>
    <div class="modal-body">
      <p class="small muted">${esc(fullName)}</p>
      <div class="form-group"><label>${label}</label><input type="${inputType}" id="edit-field-value" value="${esc(currentValue||"")}" required></div>
    </div>
    <div class="modal-foot"><button class="btn btn-ghost" onclick="Modal.close()">Cancel</button><button class="btn btn-primary" id="user-field-edit-save" onclick="confirmUserFieldEdit('${userId}','${field}')">Save</button></div>`);
};
window.confirmUserFieldEdit = async (userId, field) => {
  const value = document.getElementById("edit-field-value").value.trim();
  if (!value) { Toast.error("This field can't be blank."); return; }
  try {
    await Api.patch(`/api/users/${userId}/admin-edit`, { [field]: value });
    Modal.close(); Toast.ok("Updated."); Router.resolve();
  } catch (err) { Toast.error(friendlyError(err)); }
};
function roleBadgeHtml(u) {
  if (u.role === "admin") return `<span class="badge badge-gold">admin</span>`;
  if (u.role === "subadmin") return `<span class="badge badge-gold">sub-admin</span><div class="small muted">${esc(homeNameById(u.manageHomeId) || "no home set")}</div>`;
  return `<span class="badge badge-gray">user</span>`;
}
function statusBadgeHtml(status) {
  if (status === "active") return '<span class="badge badge-green">active</span>';
  if (status === "pending") return '<span class="badge badge-blue">pending</span>';
  return '<span class="badge badge-red">' + esc(status) + '</span>';
}
function registrationFeeCellHtml(p) {
  if (!p) return '<span class="badge badge-gray">—</span>';
  if (p.status === "paid") return `<span class="badge badge-green">${money(p.amount)} paid</span>`;
  return `<span class="badge badge-gold">${money(p.amount)} pending</span><div class="small muted mono" style="margin-top:4px">${esc(p.reference||"—")}</div><button class="btn btn-sm btn-outline" style="margin-top:4px" onclick="confirmPayment('${p._id}')">Confirm fee</button>`;
}
function userRowActions(u) {
  const btns = [];
  if (u.status === "pending") { btns.push(`<button class="btn btn-sm btn-primary" onclick="approveUser('${u._id}')">Approve</button>`); btns.push(`<button class="btn btn-sm btn-outline" onclick="rejectUser('${u._id}')">Reject</button>`); }
  if (u.status === "active") btns.push(`<button class="btn btn-sm btn-outline" onclick="suspendUser('${u._id}')">Suspend</button>`);
  if (u.status === "suspended") btns.push(`<button class="btn btn-sm btn-outline" onclick="reactivateUser('${u._id}')">Reactivate</button>`);
  btns.push(`<button class="btn btn-sm btn-ghost" onclick="resendNotification('${u._id}')">Resend email</button>`);
  // Role changes and deletion are main-admin-only (see src/routes/users.routes.js) — a sub-admin
  // viewing their own home's members never sees these, only the status actions above. Delete and
  // Make admin/Demote are grouped into their own vertically-stacked pair (below, not inline with the
  // row's other buttons) so the two most consequential actions stay visually aligned together.
  let stack = "";
  if (isAdmin()) {
    if (u.role === "user" || u.role === "subadmin") btns.push(`<button class="btn btn-sm btn-ghost" onclick="openPromoteModal('${u._id}','${esc(u.fullName)}','${u.role}','${u.manageHomeId||""}')">${u.role==="subadmin"?"Change sub-admin home":"Make sub-admin"}</button>`);
    if (u.role === "subadmin") btns.push(`<button class="btn btn-sm btn-ghost" onclick="toggleRole('${u._id}','user')">Remove sub-admin</button>`);
    const deleteBtn = `<button class="btn btn-sm btn-danger" onclick="deleteUser('${u._id}','${esc(u.fullName)}')">Delete</button>`;
    const makeAdminBtn = (u.status === "active" && u.role !== "subadmin")
      ? `<button class="btn btn-sm btn-ghost" onclick="toggleRole('${u._id}','${u.role==='admin'?'user':'admin'}')">${u.role==='admin'?"Demote":"Make admin"}</button>`
      : "";
    stack = `<div class="row-actions-stack">${deleteBtn}${makeAdminBtn}</div>`;
  }
  return `<div class="row-actions">${btns.join(" ")}</div>${stack}`;
}
window.approveUser = async (id) => { try { const r = await Api.post(`/api/users/${id}/approve`); Toast.ok(`Approved — assigned ${r.user.libraryUserNumber}.`); Router.resolve(); } catch (err) { Toast.error(friendlyError(err)); } };
window.rejectUser = async (id) => {
  if (!(await confirmDialog("Reject this registration?", { danger: true, confirmLabel: "Reject" }))) return;
  try { await Api.post(`/api/users/${id}/reject`, {}); Toast.ok("Registration rejected."); Router.resolve(); } catch (err) { Toast.error(friendlyError(err)); }
};
window.suspendUser = async (id) => {
  if (!(await confirmDialog("Suspend this member? They won't be able to sign in or borrow.", { danger: true, confirmLabel: "Suspend" }))) return;
  try { await Api.post(`/api/users/${id}/suspend`); Toast.ok("Suspended."); Router.resolve(); } catch (err) { Toast.error(friendlyError(err)); }
};
window.reactivateUser = async (id) => { try { await Api.post(`/api/users/${id}/reactivate`); Toast.ok("Reactivated."); Router.resolve(); } catch (err) { Toast.error(friendlyError(err)); } };
window.toggleRole = async (id, role) => { try { await Api.patch(`/api/users/${id}/role`, { role }); Toast.ok("Role updated."); Router.resolve(); } catch (err) { Toast.error(friendlyError(err)); } };
window.resendNotification = async (id) => {
  try { const r = await Api.post(`/api/users/${id}/resend-notification`); Toast.ok(r.sent === "nothing to resend for this status" ? "Nothing to resend for this member's current status." : `Resent: ${r.sent}.`); }
  catch (err) { Toast.error(friendlyError(err)); }
};
window.deleteUser = async (id, name) => {
  if (!(await confirmDialog(`Permanently delete ${esc(name)}? Their account will be removed completely and this cannot be undone. Their past loan/fine/payment history is kept for reports, but the account itself is gone for good.`, { danger: true, confirmLabel: "Delete permanently" }))) return;
  try {
    await Api.del(`/api/users/${id}`);
    Toast.ok("Member permanently deleted.");
    // Removed straight from the current view rather than re-fetched — the account no longer exists
    // in the database at all (a real delete, not a status flag), so there's nothing to re-fetch.
    const row = document.querySelector(`tr[data-user-row="${id}"]`);
    if (row) row.remove(); else Router.resolve();
    const tbody = document.querySelector(".table-wrap tbody");
    if (tbody && !tbody.querySelector("tr")) Router.resolve();
  } catch (err) { Toast.error(friendlyError(err)); }
};

/** Promote-to-sub-admin modal: a dropdown of every registered home, so the main admin picks exactly
 *  which home this person will administer (defaulting to their own, if they have one, but always
 *  overridable — the two are deliberately independent, see User.js's manageHomeId comment). */
window.openPromoteModal = (userId, fullName, currentRole, currentHomeId) => {
  const options = State.homes.map((h) => `<option value="${h._id}" ${h._id===currentHomeId?"selected":""}>${esc(h.name)}</option>`).join("");
  Modal.open(`
    <div class="modal-head"><h3 style="margin:0">${currentRole==="subadmin"?"Change":"Make"} sub-administrator</h3><button class="btn btn-ghost btn-sm" onclick="Modal.close()">✕</button></div>
    <div class="modal-body">
      <p class="small muted">${esc(fullName)} will be able to manage inventory, circulation, members, fines, and reports for one home only — the same as a full administrator, except Library Policies, Homes/Locations, and Audit Logs.</p>
      <div class="form-group"><label>Home to manage</label>
        <select id="promote-home">${options || '<option value="">No homes registered yet</option>'}</select>
      </div>
    </div>
    <div class="modal-foot"><button class="btn btn-ghost" onclick="Modal.close()">Cancel</button><button class="btn btn-primary" onclick="confirmPromote('${userId}')">Save</button></div>`);
};
window.confirmPromote = async (userId) => {
  const homeId = document.getElementById("promote-home").value;
  if (!homeId) { Toast.error("Please choose a home."); return; }
  try { await Api.patch(`/api/users/${userId}/role`, { role: "subadmin", homeId }); Modal.close(); Toast.ok("Sub-administrator assigned."); Router.resolve(); }
  catch (err) { Toast.error(friendlyError(err)); }
};

/* ---- Fines & Payments ---- */
Views.admin.fines = async () => {
  const { fines } = await Api.get("/api/fines?status=unpaid");
  const content = `<div class="table-wrap"><table><thead><tr><th>Member</th><th>Days overdue</th><th>Amount</th><th></th></tr></thead><tbody>
    ${fines.map((f) => `<tr><td>${esc(f.userId?.fullName||"—")}<div class="small muted">${esc(f.userId?.libraryUserNumber||"")}</div></td><td>${f.daysOverdue}</td><td>${money(f.amount)}</td>
      <td><button class="btn btn-sm btn-outline" onclick="recordOffline('${f._id}')">Record offline payment</button> <button class="btn btn-sm btn-ghost" onclick="waiveFine('${f._id}')">Waive</button></td></tr>`).join("")}
  </tbody></table></div>${fines.length ? "" : '<div class="empty-state">No outstanding fines.</div>'}`;
  return adminShell(content, "Outstanding Fines");
};
window.waiveFine = async (id) => {
  if (!(await confirmDialog("Waive this fine?"))) return;
  try { await Api.post(`/api/fines/${id}/waive`, { reason: "Waived by admin" }); Toast.ok("Fine waived."); Router.resolve(); } catch (err) { Toast.error(friendlyError(err)); }
};
window.recordOffline = (fineId) => {
  Modal.open(`<div class="modal-head"><h3 style="margin:0">Record offline payment</h3><button class="btn btn-ghost btn-sm" onclick="Modal.close()">✕</button></div>
    <div class="modal-body"><form id="offline-form">
      <div class="form-group"><label>Method</label><select name="method"><option value="cash">Cash</option><option value="other">Other</option></select></div>
      <div class="form-group"><label>Reference (optional)</label><input type="text" name="reference"></div>
    </form></div><div class="modal-foot"><button class="btn btn-primary" id="offline-save">Confirm</button></div>`);
  document.getElementById("offline-save").onclick = async () => {
    const f = Object.fromEntries(new FormData(document.getElementById("offline-form")));
    try { await Api.post(`/api/fines/${fineId}/record-offline`, f); Toast.ok("Payment recorded."); Modal.close(); Router.resolve(); } catch (err) { Toast.error(friendlyError(err)); }
  };
};
function paymentPurposeLabel(p) { return p.purpose === "registration" ? "Registration fee" : "Fine"; }
Views.admin.payments = async () => {
  const { payments } = await Api.get("/api/payments?status=awaiting_confirmation");
  const content = `<div class="table-wrap"><table><thead><tr><th>Member</th><th>For</th><th>Amount</th><th>Method</th><th>Reference</th><th></th></tr></thead><tbody>
    ${payments.map((p) => `<tr><td>${esc(p.userId?.fullName||"—")}</td><td>${paymentPurposeLabel(p)}</td><td>${money(p.amount)}</td><td>${p.method}</td><td class="mono">${esc(p.reference||"—")}</td>
      <td><button class="btn btn-sm btn-primary" onclick="confirmPayment('${p._id}')">Confirm</button> <button class="btn btn-sm btn-ghost" onclick="rejectPayment('${p._id}')">Reject</button></td></tr>`).join("")}
  </tbody></table></div>${payments.length ? "" : '<div class="empty-state">No payments awaiting confirmation.</div>'}`;
  return adminShell(content, "Payments");
};
window.confirmPayment = async (id) => { try { const r = await Api.post(`/api/payments/${id}/confirm`); Toast.ok(`Confirmed — receipt ${r.payment.receiptNo}.`); Router.resolve(); } catch (err) { Toast.error(friendlyError(err)); } };
window.rejectPayment = async (id) => { try { await Api.post(`/api/payments/${id}/reject`, {}); Toast.ok("Payment rejected."); Router.resolve(); } catch (err) { Toast.error(friendlyError(err)); } };
Views.admin.paymentHistory = async () => {
  const { payments } = await Api.get("/api/payments?status=paid");
  const content = `<div class="table-wrap"><table><thead><tr><th>Member</th><th>For</th><th>Amount</th><th>Method</th><th>Receipt</th><th>Confirmed</th></tr></thead><tbody>
    ${payments.map((p) => `<tr><td>${esc(p.userId?.fullName||"—")}</td><td>${paymentPurposeLabel(p)}</td><td>${money(p.amount)}</td><td>${p.method}</td><td class="mono">${esc(p.receiptNo||"—")}</td><td>${fmtDateTime(p.confirmedAt)}</td></tr>`).join("")}
  </tbody></table></div>${payments.length ? "" : '<div class="empty-state">No payment history yet.</div>'}`;
  return adminShell(content, "Payment History");
};

/* ---- Reports ---- */
const REPORT_TITLES = { issues: "Issue Report", returns: "Return Report", fine_defaulters: "Fine Defaulters", home_inventory: "Home-wise Inventory", home_circulation: "Home-wise Circulation", inventory: "Inventory Report" };
Views.admin.report = async ({ type }) => {
  const q = new URLSearchParams(location.hash.split("?")[1] || "");
  const from = q.get("from") || ""; const to = q.get("to") || "";
  const data = await Api.get(`/api/reports/${type}?from=${from}&to=${to}`);
  const needsRange = !["home_inventory", "inventory"].includes(type);
  const content = `
    ${needsRange ? `<form class="toolbar" id="report-filters">
      <label class="small muted" style="margin:0">From <input type="date" name="from" value="${data.range.from}" style="width:auto;display:inline-block"></label>
      <label class="small muted" style="margin:0">To <input type="date" name="to" value="${data.range.to}" style="width:auto;display:inline-block"></label>
      <button class="btn btn-outline btn-sm" type="submit">Apply</button>
    </form>` : ""}
    <div class="toolbar"><button class="btn btn-outline btn-sm" id="export-csv">Export CSV</button><button class="btn btn-outline btn-sm" id="export-xlsx">Export Excel</button><button class="btn btn-outline btn-sm" id="export-pdf">Export PDF</button></div>
    <p class="small muted">${data.rows.length} row(s)</p>
    <div class="table-wrap"><table><thead><tr>${data.columns.map((c)=>`<th>${esc(c.label)}</th>`).join("")}</tr></thead><tbody>
      ${data.rows.map((r)=>`<tr>${data.columns.map((c)=>`<td>${c.type==="money"?money(r[c.key]):esc(r[c.key])}</td>`).join("")}</tr>`).join("")}
    </tbody></table></div>${data.rows.length?"":'<div class="empty-state">No data for this range.</div>'}`;
  setTimeout(() => {
    const filtersForm = document.getElementById("report-filters");
    if (filtersForm) filtersForm.addEventListener("submit", (e) => { e.preventDefault(); const f = new FormData(e.target); location.hash = `#/admin/reports/${type}?from=${f.get("from")}&to=${f.get("to")}`; });
    document.getElementById("export-csv").onclick = () => exportCsv(data);
    document.getElementById("export-xlsx").onclick = () => exportXlsx(data);
    document.getElementById("export-pdf").onclick = () => exportPdf(data);
  }, 0);
  return adminShell(content, REPORT_TITLES[type] || "Report");
};
function reportAdminName() { return (State.user && State.user.fullName) || "Administrator"; }
function reportStamp() { return new Date().toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }); }

function exportCsv(data) {
  const lines = [
    `"NeduLib — Nedumpally Family Library"`, `"Preserving our Family's knowledge."`, `"${data.title}"`, "",
    data.columns.map((c) => c.label).join(","),
  ];
  for (const r of data.rows) lines.push(data.columns.map((c) => `"${String(r[c.key] ?? "").replace(/"/g,'""')}"`).join(","));
  lines.push("", `"Generated ${reportStamp()} by ${reportAdminName()}"`);
  downloadBlob(new Blob(["﻿" + lines.join("\r\n")], { type: "text/csv" }), `nedulib-${data.title.replace(/\s+/g,"-").toLowerCase()}.csv`);
}
function exportXlsx(data) {
  const colCount = Math.max(1, data.columns.length);
  const aoa = [
    ["NeduLib — Nedumpally Family Library"], ["Preserving our Family's knowledge."], [data.title], [],
    data.columns.map((c) => c.label),
    ...data.rows.map((r) => data.columns.map((c) => r[c.key])),
    [], [`Generated ${reportStamp()} by ${reportAdminName()}`],
  ];
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws["!merges"] = [0, 1, 2].map((r) => ({ s: { r, c: 0 }, e: { r, c: colCount - 1 } }));
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, data.title.slice(0, 31));
  XLSX.writeFile(wb, `nedulib-${data.title.replace(/\s+/g,"-").toLowerCase()}.xlsx`);
}
function pdfBrandHeader(doc, title) {
  doc.setFillColor(31, 77, 58); doc.roundedRect(14, 9, 9, 9, 2, 2, "F");
  doc.setTextColor(255, 255, 255); doc.setFont(undefined, "bold"); doc.setFontSize(10);
  doc.text("N", 18.5, 15.6, { align: "center" });
  doc.setTextColor(31, 77, 58); doc.setFontSize(13); doc.text("NeduLib", 27, 14);
  doc.setFont(undefined, "normal"); doc.setFontSize(8.5); doc.setTextColor(139, 144, 137);
  doc.text("Nedumpally Family Library — Preserving our Family's knowledge.", 27, 18.6);
  doc.setFontSize(11); doc.setTextColor(28, 36, 32); doc.setFont(undefined, "bold");
  doc.text(title, 14, 28);
  doc.setDrawColor(228, 220, 196); doc.line(14, 31, doc.internal.pageSize.getWidth() - 14, 31);
}
function pdfBrandFooter(doc) {
  const pageCount = doc.internal.getNumberOfPages();
  const stamp = reportStamp(), admin = reportAdminName();
  for (let p = 1; p <= pageCount; p++) {
    doc.setPage(p);
    const w = doc.internal.pageSize.getWidth(), h = doc.internal.pageSize.getHeight();
    doc.setDrawColor(228, 220, 196); doc.line(14, h - 12, w - 14, h - 12);
    doc.setFont(undefined, "normal"); doc.setFontSize(7.5); doc.setTextColor(139, 144, 137);
    doc.text(`Generated ${stamp} by ${admin}`, 14, h - 7);
    doc.text(`Page ${p} of ${pageCount}`, w - 14, h - 7, { align: "right" });
  }
}
function exportPdf(data) {
  const doc = new window.jspdf.jsPDF({ orientation: "landscape" });
  pdfBrandHeader(doc, data.title);
  doc.autoTable({ head: [data.columns.map((c) => c.label)], body: data.rows.map((r) => data.columns.map((c) => String(r[c.key] ?? ""))), startY: 35, styles: { fontSize: 8 }, margin: { top: 35, bottom: 16 } });
  pdfBrandFooter(doc);
  doc.save(`nedulib-${data.title.replace(/\s+/g,"-").toLowerCase()}.pdf`);
}
function downloadBlob(blob, filename) { const url = URL.createObjectURL(blob); const a = document.createElement("a"); a.href = url; a.download = filename; a.click(); URL.revokeObjectURL(url); }

/* ---- System: Policies ---- */
Views.admin.policies = async () => {
  const p = State.policy;
  const content = `<div class="card" style="max-width:520px"><form id="policy-form">
    <div class="grid grid-2">
      <div class="form-group"><label>Loan period (days)</label><input type="number" name="loanDays" value="${p.loanDays}"></div>
      <div class="form-group"><label>Max active loans</label><input type="number" name="maxActiveLoans" value="${p.maxActiveLoans}"></div>
      <div class="form-group"><label>Fine per day (₹)</label><input type="number" name="finePerDay" value="${p.finePerDay}"></div>
      <div class="form-group"><label>Renewal days</label><input type="number" name="renewalDays" value="${p.renewalDays}"></div>
    </div>
    <div class="form-group"><label>Borrowing rules text (shown at registration)</label><textarea name="rulesText" rows="3">${esc(p.rulesText)}</textarea></div>
    <fieldset><legend>UPI payment (optional)</legend>
      <div class="grid grid-2">
        <div class="form-group"><label>UPI VPA</label><input type="text" name="upiVpa" value="${esc(p.upiVpa||"")}" placeholder="nedulib@okhdfcbank"></div>
        <div class="form-group"><label>Payee name</label><input type="text" name="upiPayeeName" value="${esc(p.upiPayeeName||"NeduLib")}"></div>
      </div>
      <p class="help-text">Leave the VPA blank to hide the "Pay by UPI" option until you're ready to configure it.</p>
    </fieldset>
    <fieldset><legend>Registration fee</legend>
      <div class="form-group"><label>Amount (₹)</label><input type="number" name="registrationFeeAmount" value="${p.registrationFeeAmount ?? 49}" min="0"></div>
      <p class="help-text">Charged once at sign-up via the UPI QR above — new members must enter a payment reference before they can register. Set to 0 to stop requiring it.</p>
    </fieldset>
    <fieldset><legend>Reservations / waiting list</legend>
      <div class="grid grid-2">
        <div class="form-group"><label>Max active reservations per member</label><input type="number" name="maxActiveReservations" value="${p.maxActiveReservations ?? 3}" min="1"></div>
        <div class="form-group"><label>Hold period once ready (hours)</label><input type="number" name="reservationHoldHours" value="${p.reservationHoldHours ?? 48}" min="1"></div>
      </div>
      <p class="help-text">When a copy of a reserved title is returned, it's held just for the next member in line for this many hours before it moves on to whoever's next.</p>
    </fieldset>
    <button class="btn btn-primary" type="submit">Save policy</button>
  </form></div>`;
  setTimeout(() => document.getElementById("policy-form").addEventListener("submit", async (e) => {
    e.preventDefault(); const f = Object.fromEntries(new FormData(e.target));
    try { const r = await Api.patch("/api/policy", { loanDays:+f.loanDays, maxActiveLoans:+f.maxActiveLoans, finePerDay:+f.finePerDay, renewalDays:+f.renewalDays, rulesText:f.rulesText, upiVpa:f.upiVpa, upiPayeeName:f.upiPayeeName, registrationFeeAmount:+f.registrationFeeAmount, maxActiveReservations:+f.maxActiveReservations, reservationHoldHours:+f.reservationHoldHours });
      State.policy = r.policy; Toast.ok("Policy saved."); } catch (err) { Toast.error(friendlyError(err)); }
  }), 0);
  return adminShell(content, "Library Policies");
};

/* ---- System: Audit Logs (read-only) ---- */
Views.admin.auditLogs = async () => {
  const { logs } = await Api.get("/api/audit?pageSize=100");
  const content = `<div class="table-wrap"><table><thead><tr><th>When</th><th>Actor</th><th>Action</th><th>Entity</th></tr></thead><tbody>
    ${logs.map((l) => `<tr><td>${fmtDateTime(l.createdAt)}</td><td>${esc(l.actorName)}</td><td class="mono small">${esc(l.action)}</td><td class="small">${esc(l.entityType)} ${esc(l.entityId||"")}</td></tr>`).join("")}
  </tbody></table></div>`;
  return adminShell(content, "Audit Logs");
};

/* ---- System: Mail Log (read-only diagnostics for failed outgoing email) ----
   Replaces the old dashboard "Email delivery trouble" warning card: a bare count wasn't actionable,
   and the dashboard isn't the right place for a growing list of error text. Shows each failed
   attempt's real error message (see mailer.js's describeMailError) so the admin can actually tell
   whether it's a bad/revoked Brevo API key, an unverified sender address, a timeout, or something
   else — instead of only knowing "mail isn't going out" without a reason. */
Views.admin.mailLog = async () => {
  const { failed, summary } = await Api.get("/api/mail-log");
  const content = `
    <div class="stat-row">
      <div class="stat-card"><div class="num">${summary.failedOutstanding}</div><div class="label">Still failing (being retried)</div></div>
      <div class="stat-card"><div class="num">${summary.failedRecent}</div><div class="label">Failed in last 24h</div></div>
      <div class="stat-card"><div class="num">${summary.sentRecent}</div><div class="label">Sent in last 24h</div></div>
    </div>
    <p class="small muted" style="margin-top:16px">Failed sends are retried automatically every 10 minutes. If the same error keeps recurring below, that's the actual reason to fix (e.g. a wrong or revoked Brevo API key, or an unverified sender address) — the per-member "Resend email" button won't help until the underlying cause is fixed.</p>
    <div class="table-wrap" style="margin-top:12px"><table><thead><tr><th>When</th><th>To</th><th>Subject</th><th>Attempts</th><th>Last error</th></tr></thead><tbody>
      ${failed.map((m) => `<tr><td class="small">${fmtDateTime(m.updatedAt)}</td><td class="mono small">${esc(m.to)}</td><td class="small">${esc(m.subject)}</td><td>${m.attempts}</td><td class="small" style="max-width:420px">${esc(m.lastError || "—")}</td></tr>`).join("")}
    </tbody></table></div>${failed.length ? "" : '<div class="empty-state">No failed emails right now.</div>'}`;
  return adminShell(content, "Mail Log");
};

/* ---- System: Visitor Feedback (read-only list of public suggestion-form submissions) ---- */
Views.admin.siteFeedback = async () => {
  const { items } = await Api.get("/api/site-feedback");
  const content = `<div class="table-wrap"><table><thead><tr><th>When</th><th>Name</th><th>Home</th><th>Suggestion</th></tr></thead><tbody>
    ${items.map((f) => `<tr><td>${fmtDateTime(f.createdAt)}</td><td>${esc(f.name)}</td><td>${esc(f.homeLabel || "—")}</td><td>${esc(f.suggestion)}</td></tr>`).join("")}
  </tbody></table></div>${items.length ? "" : '<div class="empty-state">No feedback submitted yet.</div>'}`;
  return adminShell(content, "Visitor Feedback");
};

/* =====================================================================================================
   12. ROUTE REGISTRATION
   ===================================================================================================== */
Router.add("/", Views.home);
Router.add("/about", Views.about);
Router.add("/how-it-works", Views.howItWorks);
Router.add("/homes", Views.homes);
Router.add("/collection", Views.collection);
Router.add("/item/:id", Views.itemDetail);
Router.add("/support", Views.support);
Router.add("/feedback", Views.feedbackForm, { requireAuth: true });
Router.add("/feedback-received", Views.feedbackReceived);
Router.add("/c/:code", Views.resolveCode);

Router.add("/register", Views.register);
Router.add("/registration-received", Views.registrationReceived);
Router.add("/login", Views.login);
Router.add("/forgot-password", Views.forgotPassword);
Router.add("/reset-password", Views.resetPassword);
Router.add("/setup", Views.firstAdminSetup);

Router.add("/dashboard", Views.dashboard, { requireAuth: true });
Router.add("/scan", Views.scan, { requireAuth: true });
Router.add("/my-books", Views.myBooks, { requireAuth: true });
Router.add("/my-reservations", Views.myReservations, { requireAuth: true });
Router.add("/fines", Views.fines, { requireAuth: true });
Router.add("/profile", Views.profile, { requireAuth: true });

// Open to a home-scoped sub-admin as well as a full admin — the API itself filters every list/action
// down to their one home, so the same views work unmodified for both.
Router.add("/admin", Views.admin.dashboard, { requireStaff: true });
Router.add("/admin/inventory/add", Views.admin.addItem, { requireStaff: true });
Router.add("/admin/inventory/items", Views.admin.items, { requireStaff: true });
Router.add("/admin/inventory/copies", Views.admin.copies, { requireStaff: true });
Router.add("/admin/inventory/scan", Views.admin.scanItem, { requireStaff: true });
Router.add("/admin/inventory/categories", Views.admin.categories, { requireStaff: true });
Router.add("/admin/return", Views.admin.returnItem, { requireStaff: true });
Router.add("/admin/loans/:status", Views.admin.loans, { requireStaff: true });
Router.add("/admin/reservations/:status", Views.admin.reservations, { requireStaff: true });
Router.add("/admin/users/:status", Views.admin.users, { requireStaff: true });
Router.add("/admin/fines", Views.admin.fines, { requireStaff: true });
Router.add("/admin/payments", Views.admin.payments, { requireStaff: true });
Router.add("/admin/payments/history", Views.admin.paymentHistory, { requireStaff: true });
Router.add("/admin/reports/:type", Views.admin.report, { requireStaff: true });
// Main-admin only: these affect the whole library, not one home.
Router.add("/admin/inventory/homes", Views.admin.homes, { requireAdmin: true });
Router.add("/admin/policies", Views.admin.policies, { requireAdmin: true });
Router.add("/admin/site-feedback", Views.admin.siteFeedback, { requireAdmin: true });
Router.add("/admin/audit", Views.admin.auditLogs, { requireAdmin: true });
Router.add("/admin/mail-log", Views.admin.mailLog, { requireAdmin: true });

Router.add("/forbidden", async () => Views.forbidden());
