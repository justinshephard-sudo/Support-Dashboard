/* CS Dashboard front end. Plain scripts sharing one global scope, loaded in order
   by index.html (all deferred):
     core.js            config, sign-in, Sheets transport, shared helpers
     support.js         Support tab (CS Report Master), incentives, manager mode, celebration, main()
     implementation.js  Implementation tab
     scorecards.js      CS Scorecards (manager page)
     firm-assignment.js New Firm Assignment (manager page)
     loop-tracker.js    Resources ▸ Loop Tracker
     roundup.js         Resources ▸ Product Roundup
     resources.js       Resources ▸ Knowledge Base
     firm-lookup.js     Firm Lookup tab
     boot.js            tabs, theme, Merlin, bootstrap()
   Top-level code may only use things defined in this file or earlier files; anything
   else belongs inside a function. tools/bump-version.sh updates the ?v= cache keys. */

// Don't let other sites embed the dashboard in a frame (clickjacking); GitHub Pages can't send frame-ancestors.
if (!window.CS_DEMO && window.top !== window.self) { try { window.top.location = window.self.location.href; } catch (e) { document.documentElement.innerHTML = ''; } }

// Old "Support Team Report 2026" sheet — kept ONLY for the Accounts tab (firm lookup,
// written by the ChurnZero Apps Script) and the incentive Overrides tab/webapp.
const SHEET_ID = '1eqPYnDmD194GREzSIlfceLWmQyaBRW18mptL_uVRKCc';
// New "CS Report Master" — clean data source for the monthly report (Data - Monthly / Data - Teammates).
const REPORT_SHEET_ID = '1ymoTST_Yl_beQhzIVGyY2uXgQ9OMc5YWn5ZugcfWOik';
// Web app that writes manager cell-corrections to the NEW sheet's Overrides tab.
// Deploy apps-script/data-overrides.gs on CS Report Master and paste its /exec URL here.
/* ---- Local test environment (http://localhost:8197 on Justin's Mac) ----
   Same data and sign-in as the live site, but nothing that writes goes out: any backend call
   that isn't a read is answered with a "dry run" error instead of being sent. A backend that
   supports dry runs itself (DRY_RUN_OK) gets the call with dryRun: true, so it can show what it
   would have written. To really write from local, run in the console:
   localStorage.setItem('cs-live-writes', 'on')   (and remove it after). */
const DEMO_ENV = !!window.CS_DEMO;   // the shareable test site (js/demo.js): made-up data, no sign-in
const LOCAL_ENV = !DEMO_ENV && /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
const DRY_RUN = LOCAL_ENV && (() => { try { return localStorage.getItem('cs-live-writes') !== 'on'; } catch (e) { return true; } })();
const READ_ACTIONS = ['load', 'csm', 'get', 'page', 'handoffStart', 'handoffs', 'handoffHistory', 'handoff', 'prep', 'prepStatus', 'renewalPrep', 'firmContacts', 'nextMeetings', 'calendarMatch', 'partners'];
const DRY_RUN_OK = {};   // backend URL → actions it accepts with dryRun: true (filled in by the tabs that have them)
if (DRY_RUN) {
  const realFetch = window.fetch.bind(window);
  window.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (!/^https:\/\/script\.google\.com\//.test(u) || !opts.body || (opts.method || 'GET').toUpperCase() !== 'POST') return realFetch(url, opts);
    let body = {};
    try { body = JSON.parse(opts.body); } catch (e) { /* not JSON */ }
    const base = u.split('?')[0];
    if (u.startsWith(CONTRACTS_WEBAPP_URL) || READ_ACTIONS.includes(body.action)) return realFetch(url, opts);
    if ((DRY_RUN_OK[base] || []).includes(body.action)) return realFetch(url, { ...opts, body: JSON.stringify({ ...body, dryRun: true }) });
    console.warn('[local] dry run — not sent:', body.action || '(manager edit)', body);
    return new Response(JSON.stringify({ ok: false, error: `Local test: “${body.action || 'save'}” wasn’t sent (dry run).` }), { headers: { 'Content-Type': 'application/json' } });
  };
}
if (LOCAL_ENV) {
  document.addEventListener('DOMContentLoaded', () => {
    const b = document.createElement('div');
    b.className = 'local-banner';
    b.textContent = DRY_RUN ? 'Local test · changes are dry runs — nothing is written' : 'Local test · LIVE WRITES ON';
    if (!DRY_RUN) b.classList.add('live');
    document.body.prepend(b);
  });
}

const DATA_OVERRIDES_WEBAPP_URL = 'https://script.google.com/macros/s/AKfycbxcel6P0QYZm8m3FKYDFtOOBLpRL6_KvrmIcS5ShrAbuTUPFXSrLtQ3SLDhrDeg6-pSww/exec';
// Managers see the Manager-mode toggle and manager pages. The live list is the "Dashboard
// Config" tab of the Support Team Report sheet (the backends read the same tab); this is
// the fallback if that tab can't be read. Each backend enforces it on its own as well.
const MANAGER_EMAILS = [
  'justin.shephard@lawmatics.com',
  'erika@lawmatics.com',
  'johnny@lawmatics.com',
  'clare@lawmatics.com',
];

// Google sign-in gate (restricted to lawmatics.com) + Sheets API read config.
// NOTE: reuses the Merlin OAuth client — its Authorized JavaScript origins must
// include this dashboard's Pages origin (https://justinshephard-sudo.github.io).
const CONFIG = {
  CLIENT_ID: '1056458394718-fk8r113mqg2f55a9il4d4kg2a745d3ns.apps.googleusercontent.com',
  ALLOWED_DOMAIN: 'lawmatics.com',
  SCOPES: 'https://www.googleapis.com/auth/spreadsheets.readonly https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/calendar.readonly',
};
const ACCOUNTS_TAB = 'Accounts';   // tab the ChurnZero sync writes (see apps-script/sync-accounts.gs)
// Signed contracts: metadata in the "Contracts" tab (written by apps-script/contracts), PDFs served
// by that web app only after it verifies the viewer's Google sign-in. No one needs Drive access.
const CONTRACTS_TAB = 'Contracts';
const CONTRACTS_WEBAPP_URL = 'https://script.google.com/macros/s/AKfycbzRJh5DWQxxDmkUAtyjKgvAlr2H0y758VlizVq09SkZ68EAoGEM2M9_m6CZoeVJg-xr9g/exec';

const MONTH_TABS = [
  { name: 'January', gid: '749310542' },
  { name: 'February', gid: '629761774' },
  { name: 'March', gid: '427211915' },
  { name: 'April', gid: '1191771043' },
  { name: 'May', gid: '1345375097' },
  { name: 'June', gid: '180112901' },
  { name: 'July', gid: '2102059487' },
  { name: 'August', gid: '356947838' },
  { name: 'September', gid: '1159895850' },
  { name: 'October', gid: '444084634' },
  { name: 'November', gid: '2021455964' },
  { name: 'December', gid: '142641585' },
];

const QUARTER_NAMES = ['Q1', 'Q2', 'Q3', 'Q4'];
const QUARTER_MONTH_INDEXES = {
  Q1: [0, 1, 2],
  Q2: [3, 4, 5],
  Q3: [6, 7, 8],
  Q4: [9, 10, 11],
};

const EXCLUDED_NAMES = new Set(['justin', 'dakota', 'erika']);
// Still counted in TEAM stats (tiles, CSAT, response times, trends) but not shown
// individually (leaderboard rows, incentive winners, manager-mode options) from the
// given month index on (0 = Jan). Earlier months still show them. Matched on first name.
const TEAM_ONLY_FROM = { adele: 8 };   // September 2026 onward
const isTeamOnly = (m, monthIdx) => {
  const from = TEAM_ONLY_FROM[String(m.name || '').trim().split(/\s+/)[0].toLowerCase()];
  return from != null && monthIdx >= from;
};
const individualsOnly = (members, monthIdx) => (members || []).filter((m) => !isTeamOnly(m, monthIdx));
// New reps in training (started 2026-11-16): shown on the leaderboard with an "In training" tag, but left
// out of team numbers built from reps (overall CSAT %, average assigned per rep), incentives and the mascot.
// Value = the month index (0 = Jan) they start counting; null = still in training. Matched on first name.
const IN_TRAINING = { claire: null, dan: null, chelsea: null };
const isTraining = (m, monthIdx) => {
  const k = String(m.name || '').trim().split(/\s+/)[0].toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(IN_TRAINING, k)) return false;
  return IN_TRAINING[k] == null || monthIdx < IN_TRAINING[k];
};

const LEADERBOARD_COLUMNS = [
  { key: 'convAssigned', label: 'Conv Assigned' },
  { key: 'convReplied', label: 'Conv Replied' },
  { key: 'totalCalls', label: 'Total Calls' },
  { key: 'missedCalls', label: 'Missed Calls' },
  { key: 'declinedCalls', label: 'Declined Calls' },
  { key: 'phoneAnswerRate', label: 'Phone Answer %' },
  { key: 'csat', label: 'CSAT' },
  { key: 'csatPct', label: 'CSAT %' },
  { key: 'dsat', label: 'DSAT' },
  { key: 'dsatPct', label: 'DSAT %' },
  { key: 'reviewedPct', label: 'Reviewed %' },
  { key: 'newTickets', label: 'New Tickets' },
  { key: 'avg1stResponse', label: 'Avg 1st Response' },
  { key: 'avgRespTime', label: 'Avg Resp Time' },
  { key: 'closedConv', label: 'Closed Conv' },
  { key: 'closingTime', label: 'Closing Time' },
  { key: 'supportCalls', label: 'Support Calls' },
  { key: 'tbDemos', label: 'TB Demos' },
  { key: 'totalDemos', label: 'Total Demos' },
];

const MONTH_NAMES = MONTH_TABS.map((m) => m.name);

/* --------------------------------------------------------------------------
   Google auth (lawmatics.com gate) + Sheets API transport. Tabs are read by
   title through the Sheets API with the signed-in user's own OAuth token, so
   the spreadsheets stay private to the domain.
   -------------------------------------------------------------------------- */
const AUTH = { token: null, email: null, tokenClient: null, expiresAt: 0 };
window.AUTH = AUTH;   // the embedded Additional Services app (services/) reuses this sign-in

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Links that come from data (ChurnZero, Notion, sheets, Drive) must be http(s); anything
// else (javascript:, data:, …) becomes a dead link. Returns an escaped attribute value.
const safeUrl = (u) => (/^https?:\/\//i.test(String(u || '').trim()) ? esc(String(u).trim()) : '#');

function gateError(msg) {
  const el = document.getElementById('gateError');
  if (el) { el.textContent = msg || ''; el.hidden = !msg; }
}

function setUserChip(info) {
  const chip = document.getElementById('userChip');
  if (!chip) return;
  const email = info.email || '';
  const handle = email.split('@')[0];
  const init = (info.name || handle).split(/[.\s]+/).slice(0, 2).map((s) => s[0] || '').join('').toUpperCase();
  chip.innerHTML = `<span class="av">${esc(init)}</span>${esc(handle)}`;
  chip.classList.remove('hidden');
}

// The sign-in is kept for this browser tab (sessionStorage), so a reload or hard refresh
// doesn't ask again while Google's token still has time left. Closing the tab forgets it.
const AUTH_STORE = 'cs-auth';
function saveAuth(info) {
  try { sessionStorage.setItem(AUTH_STORE, JSON.stringify({ token: AUTH.token, expiresAt: AUTH.expiresAt, email: AUTH.email, name: info && info.name || '' })); } catch (e) { /* private mode */ }
}
function readSavedAuth() {
  try { return JSON.parse(sessionStorage.getItem(AUTH_STORE) || 'null'); } catch (e) { return null; }
}
function forgetAuth() { try { sessionStorage.removeItem(AUTH_STORE); } catch (e) { /* private mode */ } }

function enterApp(info, onReady) {
  gateError('');
  document.getElementById('gate').classList.add('hidden');
  document.getElementById('app').classList.remove('hidden');
  setUserChip(info);
  onReady();
}

function initAuth(onReady) {
  if (DEMO_ENV) {   // test site: no Google sign-in; "View as" in the banner picks who you are
    const p = window.DEMO_PERSONA();
    Object.assign(AUTH, { token: 'test-site', expiresAt: Date.now() + 365 * 864e5, email: p.email });
    enterApp({ email: p.email, name: p.name }, onReady);
    return;
  }
  AUTH.tokenClient = google.accounts.oauth2.initTokenClient({
    client_id: CONFIG.CLIENT_ID,
    scope: CONFIG.SCOPES,
    callback: async (resp) => {
      if (resp.error) { gateError('Sign-in failed — please try again.'); return; }
      AUTH.token = resp.access_token;
      AUTH.expiresAt = Date.now() + (Number(resp.expires_in) || 3600) * 1000;
      // Renewing an expired session: keep the page as it is, just swap the token.
      if (AUTH.email) { hideSessionBanner(); saveAuth(readSavedAuth() || {}); if (AUTH.calPending) { AUTH.calPending = false; refreshCalendars(); } return; }
      let info;
      try {
        info = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
          headers: { Authorization: 'Bearer ' + AUTH.token },
        }).then((r) => r.json());
      } catch (e) { gateError('Could not verify your account. Try again.'); return; }
      const email = (info && info.email ? info.email : '').toLowerCase();
      if (!email.endsWith('@' + CONFIG.ALLOWED_DOMAIN)) {
        AUTH.token = null;
        gateError('Please sign in with your @' + CONFIG.ALLOWED_DOMAIN + ' account.');
        return;
      }
      AUTH.email = email;
      saveAuth(info);
      enterApp(info, onReady);
    },
  });
  const btn = document.getElementById('gateBtn');
  if (btn) btn.addEventListener('click', () => AUTH.tokenClient.requestAccessToken({ prompt: '' }));

  // Same tab, token still good for 2+ minutes: skip the sign-in screen.
  const saved = readSavedAuth();
  if (saved && saved.token && /@lawmatics\.com$/.test(saved.email || '') && saved.expiresAt - Date.now() > 2 * 60000) {
    Object.assign(AUTH, { token: saved.token, expiresAt: saved.expiresAt, email: saved.email });
    enterApp({ email: saved.email, name: saved.name }, onReady);
  } else {
    forgetAuth();
  }
}

/* Google access tokens last an hour. Browsers block sign-in popups that open on their own,
   so in the last 15 minutes the next click anywhere on the page renews the token quietly
   (Google's popup flashes and closes; no account picker). Only if the hour runs out with no
   click, or a request comes back "session expired", does a banner ask for a click. */
function showSessionBanner(expired) {
  let b = document.getElementById('sessionBanner');
  if (!b) {
    b = document.createElement('div');
    b.id = 'sessionBanner';
    b.className = 'session-banner';
    b.innerHTML = '<span></span><button type="button">Stay signed in</button>';
    b.querySelector('button').addEventListener('click', renewSignIn);
    document.body.appendChild(b);
  }
  b.querySelector('span').textContent = 'Your Google sign-in expired.';
}
function hideSessionBanner() { document.getElementById('sessionBanner')?.remove(); }
function renewSignIn() {
  AUTH.renewAsked = Date.now();
  AUTH.tokenClient.requestAccessToken({ prompt: '', hint: AUTH.email });
}
document.addEventListener('pointerdown', (e) => {
  if (!AUTH.email || !AUTH.tokenClient || !AUTH.expiresAt || e.target.closest('#sessionBanner')) return;
  if (AUTH.expiresAt - Date.now() > 15 * 60000 || Date.now() - (AUTH.renewAsked || 0) < 2 * 60000) return;
  renewSignIn();
}, true);
setInterval(() => {
  if (AUTH.email && AUTH.expiresAt && Date.now() > AUTH.expiresAt) showSessionBanner(true);
}, 30000);
const isSessionError = (e) => /session expired|not signed in/i.test(String(e && e.message));

// Signed-in email → which of these rep names is theirs. Emails are mostly first@ or first.last@;
// add an entry to REP_EMAILS for anyone who doesn't follow that pattern.
const REP_EMAILS = {};   // e.g. 'kwickham@lawmatics.com': 'Kennedy Wickham'
function myRepName(names) {
  const email = (AUTH.email || '').toLowerCase();
  if (REP_EMAILS[email]) return REP_EMAILS[email];
  const local = email.split('@')[0];
  return names.filter((r) => r && r !== 'Unassigned').find((rep) => {
    // Accents dropped first, so "Karamović" still matches admir.karamovic@.
    const parts = rep.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z\s-]/g, '').split(/[\s-]+/).filter(Boolean);
    const first = parts[0], last = parts[parts.length - 1];
    if ([first, `${first}.${last}`, `${first}${last}`, `${first[0]}${last}`, `${first}_${last}`].includes(local)) return true;
    // First-name-only rows (e.g. "Claire", "Dan"): claire.ortiz@ → claire.
    const head = local.split(/[._]/)[0];
    return parts.length === 1 && (head === first || (head.length >= 3 && first.startsWith(head)));
  }) || null;
}

// Loads once; the Implementation and CSM tabs wait on it to decide whose numbers to show.
let managerListLoad = null;
function loadManagerList() {
  return managerListLoad || (managerListLoad = (async () => {
    try {
      const rows = await fetchTitleFrom(SHEET_ID, 'Dashboard Config');
      const list = rows.slice(1).map((r) => String(r[0] || '').trim().toLowerCase()).filter((e) => /@lawmatics\.com$/.test(e));
      if (list.length) MANAGER_EMAILS.splice(0, MANAGER_EMAILS.length, ...list);
    } catch (e) { /* keep the built-in list */ }
  })());
}

async function sheetsApi(path, sheetId = SHEET_ID) {
  const res = await fetch('https://sheets.googleapis.com/v4/spreadsheets/' + sheetId + path, {
    headers: { Authorization: 'Bearer ' + AUTH.token },
  });
  if (res.status === 401) { forgetAuth(); showSessionBanner(true); throw new Error('session expired (Sheets API HTTP 401)'); }
  if (!res.ok) throw new Error('Sheets API HTTP ' + res.status);
  return res.json();
}

function rangeForTitle(title) {
  return encodeURIComponent("'" + String(title).replace(/'/g, "''") + "'");
}

async function fetchSheetByTitle(title) {
  return fetchTitleFrom(SHEET_ID, title);
}

async function fetchTitleFrom(sheetId, title) {
  let values;
  try {
    values = (await sheetsApi('/values/' + rangeForTitle(title), sheetId)).values || [];
  } catch (e) {
    // Google sometimes stops serving a file's cell values (HTTP 5xx) while its raw cell contents still
    // load (seen on CS Report Master, 2026-11-30). Fall back to the raw contents, formatted here.
    if (!/HTTP 5\d\d/.test(e.message)) throw e;
    console.warn(`Sheets values read failed for "${title}" (${e.message}); using the raw-contents fallback.`);
    values = await fetchRawFormatted(sheetId, title);
  }
  return values.filter((r) => r.some((cell) => String(cell).trim() !== ''));
}

/* ---- Raw-contents fallback: rebuild what the values API returns (formatted text, trailing blanks trimmed) ---- */
async function fetchRawFormatted(sheetId, title) {
  const fields = 'sheets.data.rowData.values(userEnteredValue,userEnteredFormat.numberFormat)';
  const data = await sheetsApi('?includeGridData=true&ranges=' + rangeForTitle(title) + '&fields=' + encodeURIComponent(fields), sheetId);
  const rows = (((data.sheets || [])[0] || {}).data || [])[0]?.rowData || [];
  const out = rows.map((row) => {
    const cells = (row.values || []).map((c) => formatRawCell(c.userEnteredValue, (c.userEnteredFormat || {}).numberFormat));
    while (cells.length && cells[cells.length - 1] === '') cells.pop();
    return cells;
  });
  while (out.length && !out[out.length - 1].length) out.pop();
  return out;
}

const RAW_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
function formatRawCell(v, nf) {
  if (!v) return '';
  if ('stringValue' in v) return v.stringValue;
  if ('boolValue' in v) return v.boolValue ? 'TRUE' : 'FALSE';
  if ('errorValue' in v) return '#ERROR!';
  if ('formulaValue' in v) return '';   // can't calculate here; the sheets the dashboard reads hold values, not formulas
  const n = v.numberValue;
  if (typeof n !== 'number') return '';
  const type = nf && nf.type, pat = (nf && nf.pattern) || '';
  const decimals = (p) => { const m = p.match(/\.(0+)/); return m ? m[1].length : 0; };
  if (type === 'PERCENT') return (n * 100).toFixed(decimals(pat)) + '%';
  if (type === 'TIME') {
    const secs = Math.round((/\[h\]/.test(pat) ? n : n - Math.floor(n)) * 86400);
    const h = Math.floor(secs / 3600), m = Math.floor((secs % 3600) / 60), s = secs % 60;
    return `${h}:${String(m).padStart(2, '0')}${/:ss/.test(pat) ? ':' + String(s).padStart(2, '0') : ''}`;
  }
  if (type === 'DATE' || type === 'DATE_TIME') {
    const d = new Date(Date.UTC(1899, 11, 30) + Math.round(n * 86400000));
    if (/mmmm/.test(pat)) return `${RAW_MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
    return `${d.getUTCMonth() + 1}/${d.getUTCDate()}/${d.getUTCFullYear()}`;
  }
  const grouped = (x, dp) => x.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
  if (type === 'CURRENCY') return (n < 0 ? '-$' : '$') + grouped(Math.abs(n), decimals(pat));
  if (type === 'NUMBER' && pat) return /,/.test(pat) ? grouped(n, decimals(pat)) : n.toFixed(decimals(pat));
  return String(Math.round(n * 1e10) / 1e10);   // "General": plain number
}
