/* ==========================================================================
   MRR Report — backs the dashboard's MRR Report tab.
   --------------------------------------------------------------------------
   Reads the tabs Johnny's Chargebee sync writes (MRR Data sheet + the
   Scheduled Churn sheet), cleans them into one consistent set of events, and
   hands them to the page. Everyone signed in to the dashboard (@lawmatics.com)
   can read it. The only thing it writes is the "Merlin AI Usage" tab (see
   pullAiUsage_).

   One set of rules for every view (the old page used several):
     - Live and historical exports are merged; an event that's in both
       (same subscription, type, month and amount) counts once.
     - A cancel and a reactivation of the same subscription in the same month
       cancel out; several up/downgrades of one subscription in a month are
       netted into one.
     - A cancellation lands in the Pacific month of its cancellation date;
       everything else in its Chargebee change month.
     - New business (NEW, FREE_TO_PAID, FUTURE) is left out.

   Actions (POST, with the viewer's Google access token):
     load → { events, scheduled, sf, retention, snapshots, synced }

   Deploy: Web app · Execute as: Me · Who has access: Anyone.
   Redeploy with `clasp update-deployment <id>` to keep the URL.
   ========================================================================== */

var MRR_SHEET_ID = '1zecFQqzYlxl7JQt1NYE_VgC5ak-UIf5MV01vjOYezgY';
var CHURN_SHEET_ID = '1_L7RujGPupKVNUWwseshAhfB2sz0B7FgU3xWl5GuD_8';
// Tabs by gid, so a rename doesn't break the report.
var GID = {
  live: 1275241620,          // MonthlyMRRImpact (rewritten by every sync)
  historical: 1854593398,    // one-time backfill export
  sf: 332446680,             // Salesforce Detail
  rate: 1332069135,          // Month 13 retention by checkpoint month
  detail: 1173296026,        // Month 13 retention, one row per firm
  am: 1195028226,            // Month 13 retention by AM
  scheduled: 0,              // Scheduled Churn (in CHURN_SHEET_ID)
};
var SNAPSHOT_TAB = 'MRR Snapshot';
var ARCHIVE_TAB = 'MRR Impact Archive';
// Churn reasons, practice area, churn score and lead volume come from ChurnZero, via the
// daily Accounts sync (apps-script/sync-accounts.gs) in the Support Team Report sheet.
var ACCOUNTS_SHEET_ID = '1eqPYnDmD194GREzSIlfceLWmQyaBRW18mptL_uVRKCc';
var ACCOUNTS_TAB = 'Accounts';
var TZ = 'America/Los_Angeles';
var MONTHS_BACK = 16;          // 13 months of charts + 3 trailing months for the forecasts (covers YTD too)
var EXCLUDED_FIRMS = /cardinal law/i;
// warmMrr (a 30-minute trigger) rebuilds the copy, so viewers never wait on the sheets.
// Without the trigger, the first viewer after REBUILD_MS rebuilds it.
var REBUILD_MS = 70 * 60 * 1000;
var STALE_SECONDS = 6 * 3600;
var CHUNK = 90000;

/* ---------- web app ---------- */

function doGet() {
  return HtmlService.createHtmlOutput('MRR Report endpoint is live.');
}

function doPost(e) {
  var b;
  try { b = JSON.parse(e.postData.contents); } catch (err) { return dashJson_({ ok: false, error: 'bad request' }); }
  try {
    var who = dashAuth_(b.token);
    if (!who.ok) return dashJson_(who);
    if (b.action === 'load') return dashJson_(load_(!!b.force));
    if (b.action === 'csm') return dashJson_(loadCsm_(!!b.force));
    return dashJson_({ ok: false, error: 'unknown action' });
  } catch (err) {
    console.error(err && err.stack || err);
    return dashJson_({ ok: false, error: 'Couldn’t read the MRR data — try again in a minute.' });
  }
}

/* ---------- cache (gzipped, split across keys) ---------- */

function load_(force) {
  var cache = CacheService.getScriptCache();
  var cached = readCache_(cache);
  if (!force && cached && Date.now() - (cached.checked || cached.built) < REBUILD_MS) return cached;
  return rebuild_(cache, cached);
}

function rebuild_(cache, cached) {
  var lock = LockService.getScriptLock();
  var locked = lock.tryLock(25000);
  try {
    // Someone else may have rebuilt it while we waited for the lock.
    var fresh = readCache_(cache);
    if (fresh && cached && fresh.built > cached.built) return fresh;
    try {
      var data = build_();
      writeCache_(cache, data);
      return data;
    } catch (err) {
      console.error(err && err.stack || err);
      if (cached) { cached.stale = true; return cached; }
      throw err;
    }
  } finally {
    if (locked) lock.releaseLock();
  }
}

// Trigger target: keeps a ready copy so opening the tab is just a cache read.
// Only rebuilds when the Chargebee sync has written new data since the last build;
// otherwise it just reads one cell and keeps the current copy alive.
function warmMrr() {
  var cache = CacheService.getScriptCache();
  var cached = readCache_(cache);
  var sync = readSyncStatus_(SpreadsheetApp.openById(MRR_SHEET_ID));
  if (cached && sync && cached.sync && sync.lastRun && sync.lastRun === cached.sync.lastRun) {
    cached.checked = Date.now();
    writeCache_(cache, cached);
  } else {
    rebuild_(cache, cached);
    cache.remove(CSM_CACHE + 'n');   // its growth/AI totals come from the MRR copy just rebuilt
  }
  // CSM inputs (the hourly month-end copy, the daily Accounts sync) change at most hourly.
  var csm = readCache_(cache, CSM_CACHE);
  if (!csm || Date.now() - csm.built > 55 * 60 * 1000) {
    // Merlin AI Usage is now refreshed externally, so pullAiUsage_ no longer runs here.
    try { aiQuotas_(false); } catch (e) { console.error('AI credit allowances: ' + (e && e.message || e)); }
    try { writeCache_(cache, buildCsm_(), CSM_CACHE); } catch (e) { console.error(e && e.stack || e); }
  }
}

// Run once from the editor: refreshes the copy every 30 minutes (the Chargebee sync is hourly).
function installMrrTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'warmMrr') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('warmMrr').timeBased().everyMinutes(30).create();
  warmMrr();
  Logger.log('warmMrr runs every 30 minutes.');
}

function writeCache_(cache, data, prefix) {
  prefix = prefix || 'mrr2_';
  var packed = Utilities.base64Encode(Utilities.gzip(Utilities.newBlob(JSON.stringify(data))).getBytes());
  var parts = {};
  var n = Math.ceil(packed.length / CHUNK);
  for (var i = 0; i < n; i++) parts[prefix + i] = packed.slice(i * CHUNK, (i + 1) * CHUNK);
  parts[prefix + 'n'] = String(n);
  cache.putAll(parts, STALE_SECONDS);
}

function readCache_(cache, prefix) {
  prefix = prefix || 'mrr2_';
  try {
    var n = Number(cache.get(prefix + 'n') || 0);
    if (!n) return null;
    var keys = [];
    for (var i = 0; i < n; i++) keys.push(prefix + i);
    var got = cache.getAll(keys);
    var packed = keys.map(function (k) { return got[k] || ''; });
    if (packed.some(function (p) { return !p; })) return null;
    var blob = Utilities.newBlob(Utilities.base64Decode(packed.join('')), 'application/x-gzip');
    return JSON.parse(Utilities.ungzip(blob).getDataAsString());
  } catch (e) { return null; }
}

/* ---------- build ---------- */

function build_() {
  var ss = SpreadsheetApp.openById(MRR_SHEET_ID);
  var cutoff = monthKey_(addMonths_(new Date(), -MONTHS_BACK));

  // Live = Chargebee's last ~90 days (it drops older events); Archive = finished months frozen
  // by the sync before they age out; Historical = the one-time export before the live feed.
  var live = readEvents_(tab_(ss, GID.live), 'l', cutoff);
  var archiveTab = ss.getSheetByName(ARCHIVE_TAB);
  var archive = archiveTab ? readEvents_(archiveTab, 'h', cutoff) : [];
  var hist = readEvents_(tab_(ss, GID.historical), 'h', cutoff);
  // A month the live feed fully covers comes from the live feed only, so an archived copy made
  // with older MRR math can never be counted on top of it.
  var first = live.reduce(function (m, e) { return e.changeYm && (!m || e.changeYm < m) ? e.changeYm : m; }, '');
  if (first) archive = archive.filter(function (e) { return !e.changeYm || e.changeYm <= first; });
  var events = netWithinMonth_(washCancelReactivate_(mergeFeeds_(live, archive.concat(hist))));

  var scheduled = readScheduled_();
  events.concat(scheduled).forEach(function (e) { e.am = csmFor_(e.firm, e.am); });
  var retention = readRetention_(ss);
  var snapshots = readSnapshots_(ss);

  // Salesforce detail, only for firms that churned, are scheduled to, or sit in a retention cohort.
  var want = {};
  events.forEach(function (e) { if (e.cat === 'c') want[e.firm] = 1; });
  scheduled.forEach(function (s) { want[s.firm] = 1; });
  retention.detail.forEach(function (r) { want[r.firm] = 1; });
  var sf = readChurnDetail_(ss, want);

  return {
    ok: true,
    built: Date.now(),
    today: Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd'),
    synced: snapshots.latest || '',
    sync: readSyncStatus_(ss),
    liveFrom: live.reduce(function (m, e) { return e.date && (!m || e.date < m) ? e.date : m; }, ''),
    events: pack_(events, EVENT_FIELDS),
    scheduled: pack_(scheduled, SCHEDULED_FIELDS),
    sf: sf,
    retention: retention,
    snapshots: snapshots.byMonth,
  };
}

var EVENT_FIELDS = ['ym', 'cat', 'amt', 'company', 'am', 'owner', 'firm', 'date', 'created', 'notPaid', 'agency', 'leads', 'src', 'ai'];
var SCHEDULED_FIELDS = ['date', 'company', 'firm', 'mrr', 'agency', 'owner', 'am', 'leads', 'created'];

// Arrays instead of objects: about a third of the size on the wire.
function pack_(rows, fields) {
  return { fields: fields, rows: rows.map(function (r) { return fields.map(function (f) { return r[f] === undefined ? '' : r[f]; }); }) };
}

function tab_(ss, gid) {
  var sh = ss.getSheets().filter(function (s) { return s.getSheetId() === gid; })[0];
  if (!sh) throw new Error('MRR sheet tab ' + gid + ' is missing');
  return sh;
}

// Header-keyed rows. Values come from getValues (real dates, not "#####"), text from display values.
function rows_(sh) {
  var range = sh.getDataRange();
  var vals = range.getValues();
  var shown = range.getDisplayValues();
  var head = shown[0].map(function (h) { return String(h).trim(); });
  var out = [];
  for (var i = 1; i < vals.length; i++) {
    var o = {}, any = false;
    for (var j = 0; j < head.length; j++) {
      o[head[j]] = vals[i][j];
      o[head[j] + '#'] = shown[i][j];
      if (shown[i][j] !== '') any = true;
    }
    if (any) out.push(o);
  }
  return out;
}

var CATEGORY = {
  UPGRADE: 'u', REACTIVE: 'r', PAUSE_TO_PAID: 'r', DOWNGRADE: 'd',
  PAUSE_FROM_PAID: 'd', PAUSE_FROM_CANCEL: 'd', PAUSE_FROM_UNKNOWN: 'd',
  CANCEL_FROM_PAID: 'c', CANCEL_FROM_PAUSE: 'c', CANCEL_FROM_UNKNOWN: 'c',
};

// Internal $1.00 changes (Justin, 2026-12-01): 48 downgrades of exactly $1.00 in September 2026 came from
// an internal change, not the customer. Every up/downgrade of exactly $1.00 is treated as ours: it's left
// out of the change list here, and added back into each firm's monthly MRR history (internalAdjustments_),
// so it never counts against a rep's growth, upsell, NRR or GRR.
function isInternalAdj_(status, amt) {
  return (status === 'DOWNGRADE' || status === 'UPGRADE') && Math.abs(Math.abs(amt) - 1) < 0.005;
}

function readEvents_(sh, src, cutoff) {
  var out = [];
  rows_(sh).forEach(function (r) {
    var status = String(r['Impact Sub status#']).trim().toUpperCase();
    var cat = CATEGORY[status];
    if (!cat) return;   // new business and blanks
    if (isInternalAdj_(status, money_(r['MRR Impact']))) return;
    var company = String(r['Company#']).trim();
    if (EXCLUDED_FIRMS.test(company)) return;
    var changeYm = changeMonth_(r['Change Date#']);
    var cancel = dateKey_(r['Cancellation Date']);
    var ym = cat === 'c' && cancel ? cancel.slice(0, 7) : changeYm;
    if (!ym || ym < cutoff) return;
    out.push({
      ym: ym, changeYm: changeYm, status: status, cat: cat,
      amt: money_(r['MRR Impact']),
      ai: money_(r['AI MRR Impact#'] || 0),   // AI add-on part of an existing firm's up/downgrade
      company: company,
      am: name_(r['Customers.Account Manager#']),
      owner: name_(r['Customers.Owner#']),
      sub: String(r['Subscription ID#']).trim(),
      firm: firmId_(r['Customers.FirmID#']),
      date: cat === 'c' ? cancel : '',
      created: cat === 'c' ? dateKey_(r['Creation Date']) : '',   // only tenure-at-cancel needs it
      notPaid: /^not_paid$/i.test(String(r['Cancel Reason#']).trim()) ? 1 : 0,
      agency: truthy_(r['Customers.Agency Client Firm#']) ? 1 : 0,
      leads: String(r['Customers.Avg Lead Volume#'] || '').trim(),
      src: src,
    });
  });
  return out;
}

// Live wins; a historical event that's also in the live export is dropped.
function mergeFeeds_(live, hist) {
  var key = function (e) { return [e.sub, e.status, e.changeYm, Math.round(e.amt * 100)].join('|'); };
  var seen = {};
  live.forEach(function (e) { seen[key(e)] = 1; });
  return live.concat(hist.filter(function (e) { return !seen[key(e)]; }));
}

// Cancelled and reactivated in the same month: neither counts.
function washCancelReactivate_(events) {
  var groups = {};
  events.forEach(function (e) {
    if (!e.sub) return;
    var k = e.changeYm + '|' + e.sub;
    var g = groups[k] || (groups[k] = { c: 0, r: 0 });
    if (e.cat === 'c') g.c++;
    if (e.status === 'REACTIVE' || e.status === 'PAUSE_TO_PAID') g.r++;
  });
  return events.filter(function (e) {
    var g = e.sub && groups[e.changeYm + '|' + e.sub];
    if (!g || !g.c || !g.r) return true;
    return !(e.cat === 'c' || e.status === 'REACTIVE' || e.status === 'PAUSE_TO_PAID');
  });
}

// Several up/downgrades of one subscription in a month become one net change.
function netWithinMonth_(events) {
  var groups = {}, out = [];
  events.forEach(function (e) {
    if (e.sub && (e.status === 'UPGRADE' || e.status === 'DOWNGRADE')) {
      (groups[e.changeYm + '|' + e.sub] = groups[e.changeYm + '|' + e.sub] || []).push(e);
    } else out.push(e);
  });
  Object.keys(groups).forEach(function (k) {
    var g = groups[k];
    if (g.length === 1) { out.push(g[0]); return; }
    var net = g.reduce(function (s, e) { return s + e.amt; }, 0);
    if (Math.abs(net) < 0.005) return;
    var e = Object.assign({}, g[g.length - 1]);
    e.amt = Math.round(net * 100) / 100;
    e.ai = Math.round(g.reduce(function (t, x) { return t + (x.ai || 0); }, 0) * 100) / 100;
    e.cat = net > 0 ? 'u' : 'd';
    out.push(e);
  });
  return out;
}

function readScheduled_() {
  var sh = tab_(SpreadsheetApp.openById(CHURN_SHEET_ID), GID.scheduled);
  var today = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  var out = [];
  rows_(sh).forEach(function (r) {
    var date = dateKey_(r['Cancellation Date']);
    var company = String(r['Company#']).trim();
    if (!date || date < today || EXCLUDED_FIRMS.test(company)) return;
    out.push({
      date: date, company: company,
      firm: firmId_(r['Customers.FirmID#']),
      mrr: Math.abs(money_(r['Current MRR'])),
      agency: truthy_(r['Customers.Agency Client Firm#']) ? 1 : 0,
      owner: name_(r['Customers.Owner#']),
      am: name_(r['Customers.Account Manager#']),
      leads: String(r['Customers.Avg Lead Volume#'] || '').trim(),
      created: dateKey_(r['Creation Date']),
    });
  });
  return out;
}

// firmId → [practice area, churn reason, churn details, churn score, onboarding CSAT, avg monthly leads]
// ChurnZero first; the old Salesforce Detail tab only fills gaps (it stopped updating
// when the Chargebee sync's Salesforce sign-in lapsed, and can be retired).
function readChurnDetail_(ss, want) {
  var out = {};
  try {
    var sh = SpreadsheetApp.openById(ACCOUNTS_SHEET_ID).getSheetByName(ACCOUNTS_TAB);
    var rows = sh ? rows_(sh) : [];
    if (rows.length && 'ChurnCategory#' in rows[0]) {
      rows.forEach(function (r) {
        var id = firmId_(r['FirmId#']);
        if (!id || !want[id]) return;
        out[id] = [
          String(r['PracticeArea#']).trim(), String(r['ChurnCategory#']).trim(),
          String(r['ChurnDetails#']).trim().slice(0, 600), String(r['ChurnScore#']).trim(), '',
          String(r['AvgLeadsMonthly#']).trim(),
        ];
      });
    }
  } catch (e) { console.error('Accounts tab unavailable: ' + e); }
  var legacy = readSalesforce_(tab_(ss, GID.sf), want);
  Object.keys(legacy).forEach(function (id) {
    var cz = out[id];
    if (!cz) { out[id] = legacy[id]; return; }
    for (var i = 0; i < cz.length; i++) if (!cz[i]) cz[i] = legacy[id][i];
  });
  return out;
}

function readSalesforce_(sh, want) {
  var out = {};
  rows_(sh).forEach(function (r) {
    var id = firmId_(r['Firm ID#']);
    if (!id || !want[id]) return;
    var reason = String(r['Churn Reason#']).trim();
    if (out[id] && (out[id][1] || !reason)) return;   // keep the row that has a reason
    out[id] = [
      String(r['Primary Practice Area#']).trim(), reason,
      String(r['Churn Details#']).trim().slice(0, 600),
      String(r['Primary ChurnScore#']).trim(), String(r['Onboarding CSAT#']).trim(),
      String(r['Avg Monthly Volume#']).trim(),
    ];
  });
  return out;
}

function readRetention_(ss) {
  var rate = rows_(tab_(ss, GID.rate)).map(function (r) {
    return { ym: ymNorm_(r['Checkpoint Month#']), signup: ymNorm_(r['Signup Month#']),
      cohort: num_(r['Cohort Size']), retained: num_(r['Retained']), cancelled: num_(r['Cancelled']) };
  }).filter(function (r) { return r.ym; });
  var detail = rows_(tab_(ss, GID.detail)).map(function (r) {
    return { ym: ymNorm_(r['Checkpoint Month#']), kept: /^retained$/i.test(String(r['Outcome#']).trim()) ? 1 : 0,
      date: dateKey_(r['Event Date']), company: String(r['Company#']).trim(),
      am: name_(r['Customers.Account Manager#']), owner: name_(r['Customers.Owner#']),
      firm: firmId_(r['Customers.FirmID#']), mrr: money_(r['Current MRR']), agency: truthy_(r['Agency#']) ? 1 : 0 };
  }).filter(function (r) { return r.ym && !EXCLUDED_FIRMS.test(r.company); });
  var am = rows_(tab_(ss, GID.am)).map(function (r) {
    return { am: name_(r['Account Manager#']), cohort: num_(r['Cohort Size']), retained: num_(r['Retained']) };
  }).filter(function (r) { return r.am && r.cohort; });
  return { rate: rate, detail: detail, am: am };
}

// Active MRR + customers at the start of each month (the earliest snapshot in it).
function readSnapshots_(ss) {
  var sh = ss.getSheetByName(SNAPSHOT_TAB);
  var byMonth = {}, latest = '';
  if (!sh) return { byMonth: byMonth, latest: latest };
  rows_(sh).forEach(function (r) {
    var t = r['Snapshot Time'] instanceof Date ? r['Snapshot Time'] : new Date(r['Snapshot Time']);
    if (isNaN(t)) return;
    var iso = t.toISOString();
    var ym = Utilities.formatDate(t, TZ, 'yyyy-MM');
    if (!byMonth[ym] || iso < byMonth[ym][2]) byMonth[ym] = [money_(r['Active MRR ($)']), num_(r['Active Customers']), iso];
    if (iso > latest) latest = iso;
  });
  Object.keys(byMonth).forEach(function (k) { byMonth[k] = byMonth[k].slice(0, 2); });
  return { byMonth: byMonth, latest: latest };
}

// The Chargebee sync's own status row (written by runDailySync in the MRR sheet's script).
function readSyncStatus_(ss) {
  var sh = ss.getSheetByName('Sync Status');
  if (!sh || sh.getLastRow() < 2) return null;
  var r = sh.getRange(2, 1, 1, 5).getDisplayValues()[0];
  // Only the step names go to the page (e.g. "Salesforce Detail"), not the raw error text.
  // Salesforce Detail was retired (churn detail comes from ChurnZero), so a leftover
  // failure for it isn't a problem worth flagging.
  var steps = String(r[4] || '').split(' | ').map(function (x) { return x.split(':')[0].trim(); })
    .filter(function (x) { return x && x !== 'Salesforce Detail'; });
  var failed = /^FAILED/.test(r[3]) && steps.length > 0;
  var partial = /^PARTIAL/.test(r[3]) && steps.length > 0;
  return { lastSuccess: r[1] || (failed ? '' : r[2]), lastRun: r[2], result: r[3], failed: failed, partial: partial, steps: steps };
}

/* ---------- parsing ---------- */

function money_(v) {
  if (typeof v === 'number') return v;
  var s = String(v || '').trim();
  var neg = /^-|^\(.*\)$/.test(s);
  var n = parseFloat(s.replace(/[$,()\s-]/g, ''));
  return isNaN(n) ? 0 : (neg ? -n : n);
}
function num_(v) { var n = Number(String(v).replace(/[^0-9.\-]/g, '')); return isNaN(n) ? 0 : n; }
function truthy_(v) { return /^true$/i.test(String(v).trim()); }
// A rep's name. Accents dropped, so Salesforce's "Karamović" and ChurnZero's "Karamovic" are one rep.
function name_(v) {
  return String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().replace(/\s+/g, ' ').replace(/^Swetha Devakuma$/, 'Swetha Devakumar');
}

/* ---------- IM/CSM split: who a firm's MRR counts for ----------
   The Chargebee sheets' "Account Manager" mirrors the ChurnZero owner, which is the IM while a
   new firm onboards. After the split, MRR counts for the firm's CSM instead, from the Accounts
   tab's CustomerSuccessManager / ImplementationManager columns (sync-accounts.gs):
     CSM field set           → that CSM
     IM field set, no CSM    → SPLIT_SUPPORT (firms at $400/mo or under, which Support looks after)
     neither (legacy firms)  → the sheet's Account Manager, as before
   Until the Accounts tab has those columns, or while no firm has them filled in, nothing changes. */
var SPLIT_SUPPORT = 'Support';
var splitOwnerCache_ = null;   // per run
function splitOwners_() {
  if (splitOwnerCache_) return splitOwnerCache_;
  var out = splitOwnerCache_ = {};
  try {
    var sh = SpreadsheetApp.openById(ACCOUNTS_SHEET_ID).getSheetByName(ACCOUNTS_TAB);
    var rows = sh ? rows_(sh) : [];
    if (rows.length && 'CustomerSuccessManager#' in rows[0]) {
      rows.forEach(function (r) {
        var id = firmId_(r['FirmId#']);
        var csm = name_(r['CustomerSuccessManager#']), im = name_(r['ImplementationManager#']);
        if (id && (csm || im)) out[id] = csm || SPLIT_SUPPORT;
      });
    }
  } catch (e) { console.error('Accounts tab unavailable for the IM/CSM split: ' + e); }
  return out;
}
function csmFor_(firm, am) { return splitOwners_()[firm] || am; }

// "$4,864.00" / "4864.0" / 4864 → "4864"
function firmId_(v) {
  var s = String(v == null ? '' : v).trim();
  var n = s.replace(/[$,\s]/g, '');
  if (/^\d+(\.0+)?$/.test(n)) return String(parseInt(n, 10));
  var lead = s.match(/^(\d+)~\|~/);   // ChurnZero ExternalId "4492~|~001Pj…"
  return lead ? lead[1] : s;
}

// A Date, an ISO string, or "M/D/YY H:MM" → "YYYY-MM-DD" in Pacific time.
function dateKey_(v) {
  if (v === '' || v == null) return '';
  var d = v instanceof Date ? v : null;
  if (!d) {
    var s = String(v).trim();
    var m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})(?:\s+(\d{1,2}):(\d{2}))?/);
    if (m) {
      var y = Number(m[3]); if (y < 100) y += 2000;
      d = new Date(Date.UTC(y, Number(m[1]) - 1, Number(m[2]), Number(m[4] || 0), Number(m[5] || 0)));
    } else d = new Date(s);
  }
  return isNaN(d) ? '' : Utilities.formatDate(d, TZ, 'yyyy-MM-dd');
}

// Chargebee's change month: "Jul-26", "Jul 2026", or a date the sheet guessed from it.
var MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
function changeMonth_(v) {
  var m = String(v || '').trim().match(/^([A-Za-z]{3})[a-z]*[-\s](\d{2}|\d{4})$/);
  if (!m || !MON[m[1].toLowerCase()]) return '';
  var y = Number(m[2]); if (y < 100) y += 2000;
  return y + '-' + ('0' + MON[m[1].toLowerCase()]).slice(-2);
}

// "2026-1" → "2026-01"
function ymNorm_(v) {
  var m = String(v || '').trim().match(/^(\d{4})-(\d{1,2})/);
  return m ? m[1] + '-' + ('0' + m[2]).slice(-2) : '';
}

function monthKey_(d) { return Utilities.formatDate(d, TZ, 'yyyy-MM'); }
function addMonths_(d, n) { var x = new Date(d); x.setMonth(x.getMonth() + n); return x; }

/* ---------- CSM: NRR / GRR and account health ---------- */

// Month-end MRR for this month, 6 and 13 months back. Johnny's commission snapshot
// (commission.js, in the MRR sheet's script) copies these three months out of its private
// sheet into this tab every hour, so the dashboard never needs the commission sheet.
var MONTH_END_TAB = 'CSM Retention Months';
var HISTORY_TAB = 'CSM Firm History';
// Bump the version whenever buildCsm_'s shape changes, so an older cached copy is never served.
var CSM_CACHE = 'csm14_';
var HEALTH = { good: 33, bad: 67 };      // churn score: lower is healthier — good under 33, bad 67+
// Merlin AI Health: every firm paying for the AI credits add-on (Johnny's hourly snapshot lists
// them), graded by how much of its credit allowance it used: AI credits used in the last 30 days
// (Merlin AI Usage tab, refreshed externally) ÷ the add-on's monthly credits (its Chargebee quantity;
// a yearly add-on's quantity is the year's credits, so ÷ 12). Needs Script Property CB_API_KEY.
var AI_ADDON_TAB = 'AI Add-on Firms';
// Firms managers took out of the CSM numbers ("Excluded Firms" tab; see apps-script/exclusions.gs).
var EXCLUDED_TAB = 'Excluded Firms';
var AI_USAGE_TAB = 'Merlin AI Usage';
var AI_HEALTH = { bad: 25, good: 75 };   // % of the monthly credit allowance used in the last 30 days
var CB_SITE = 'lawmatics';
var AI_QUOTA_CACHE = 'ai_quota2';
var AI_QUOTA_EVERY_MS = 6 * 3600 * 1000;
var AI_ONBOARDING_STATUSES = ['Pre-Kickoff', 'Open'];
var AI_PULL_EVERY_MS = 6 * 3600 * 1000;  // 30-day usage barely moves hour to hour

// warmMrr keeps this copy under an hour old; a viewer only rebuilds it if the trigger stopped.
function loadCsm_(force) {
  var cache = CacheService.getScriptCache();
  var hit = readCache_(cache, CSM_CACHE);
  if (!force && hit && Date.now() - hit.built < 3 * 3600 * 1000) return hit;
  try {
    var data = buildCsm_(force);
    writeCache_(cache, data, CSM_CACHE);
    return data;
  } catch (err) {
    console.error(err && err.stack || err);
    if (hit) { hit.stale = true; return hit; }
    throw err;
  }
}

// force (the page's Refresh) also rebuilds the MRR copy, so a sync that just ran shows up.
function buildCsm_(force) {
  var skip = readExcluded_();
  var ai;
  try { ai = readAiHealth_(skip); } catch (e) { console.error(e && e.stack || e); ai = { error: 'Couldn’t read Merlin AI usage.' }; }
  // The excluded firms on their own (same row shapes), so the page can list them struck through in the
  // pop-ups without counting them anywhere.
  var only = { __only: skip }, x = {};
  try {
    x = { history: { firms: (readFirmHistory_(only).firms || []) }, health: { accounts: (readHealth_(only).accounts || []) } };
    x.ai = { firms: ((ai && !ai.error) ? (readAiHealth_(only).firms || []) : []) };
  } catch (e) { console.error(e && e.stack || e); x = {}; }
  return { ok: true, built: Date.now(), history: readFirmHistory_(skip), health: readHealth_(skip), months: repMonths_(force, skip), ai: ai,
    excluded: Object.keys(skip), x: x };
}

// Per-rep totals for the last 13 months, from the MRR copy already in the cache, so the CSM
// tab doesn't need the full event list just to draw its cards.
// months[am][ym] = [net, expansion, changes, aiAdded, aiRemoved]
function repMonths_(force, skip) {
  skip = skip || {};
  var d = load_(!!force);
  var f = d.events.fields, sf = d.scheduled.fields;
  var at = function (row, fields, k) { return row[fields.indexOf(k)]; };
  var from = Utilities.formatDate(addMonths_(new Date(), -13), TZ, 'yyyy-MM');
  var out = {};
  var add = function (am, ym, amt, cat, ai) {
    if (ym < from) return;
    am = String(am || '').trim() || '— Unassigned —';
    var m = (out[am] = out[am] || {});
    var t = (m[ym] = m[ym] || [0, 0, 0, 0, 0]);
    t[0] += amt; t[2]++;
    if (cat === 'u' || cat === 'r') t[1] += amt;
    if (ai > 0) t[3] += ai; else if (ai < 0) t[4] += ai;
  };
  d.events.rows.forEach(function (r) { if (!skip[at(r, f, 'firm')]) add(at(r, f, 'am'), at(r, f, 'ym'), at(r, f, 'amt'), at(r, f, 'cat'), at(r, f, 'ai') || 0); });
  // Firms scheduled to cancel count in the month they leave, as on the MRR Report.
  d.scheduled.rows.forEach(function (r) { var dt = at(r, sf, 'date'); if (dt >= d.today && !skip[at(r, sf, 'firm')]) add(at(r, sf, 'am'), dt.slice(0, 7), -Math.abs(at(r, sf, 'mrr')), 'c', 0); });
  Object.keys(out).forEach(function (am) { Object.keys(out[am]).forEach(function (ym) { out[am][ym] = out[am][ym].map(function (v) { return Math.round(v * 100) / 100; }); }); });
  return out;
}

// Cohort and all-time retention, from the CSM Firm History tab Johnny's hourly snapshot writes
// (one row per customer). Last month is the checkpoint: the 6-month cohort is firms whose first
// paid month was 6 months before it, the 13-month cohort 13 months before (Johnny's Month 13
// convention). Credit goes to each firm's latest AM: its current AM, or its AM when it cancelled
// (its CSM, for firms set up after the IM/CSM split: csmFor_).
// firms: [company, am, signupYm, startMrr, lastMonthMrr, mrrNow, firmId, monthly] — monthly is the
// firm's MRR for each month from its signup month through this one (the cohort analysis grid).
function readFirmHistory_(skip) {
  skip = skip || {};
  var sh = SpreadsheetApp.openById(MRR_SHEET_ID).getSheetByName(HISTORY_TAB);
  if (!sh) return { error: 'Waiting for the first firm history — it arrives with the next hourly snapshot.' };
  var rows = rows_(sh);
  // Mid-month dates, so the script's time zone can't tip a month boundary.
  var shift = function (ym, n) { return monthKey_(new Date(+ym.slice(0, 4), +ym.slice(5) - 1 + n, 15)); };
  var now = monthKey_(new Date()), checkpoint = shift(now, -1);
  var first = rows.length ? ymNorm_(rows[0]['First Snapshot#']) : '';
  var firms = rows.filter(function (r) {
    return ymNorm_(r['Signup Month#']) && money_(r['Start MRR#']) > 0 && !dropFirm_(skip, firmId_(r['Firm ID#']));
  }).map(function (r) {
    return [String(r['Company#']).trim(), csmFor_(firmId_(r['Firm ID#']), name_(r['Account Manager#'])), ymNorm_(r['Signup Month#']), money_(r['Start MRR#']),
      money_(r['Last Month MRR#']), money_(r['MRR Now#']), firmId_(r['Firm ID#']),
      String(r['Monthly MRR#'] || '').split('|').filter(String).map(Number)];
  });
  // Put the internal $1.00 changes back: from the month of each one, the firm's MRR is what it would have been.
  var adj = {};
  try { adj = internalAdjustments_(); } catch (e) { console.error('internal $1 adjustments: ' + (e && e.message)); }
  var r2 = function (v) { return Math.round(v * 100) / 100; };
  // Drops of $1.00 or less (Justin, 2026-12-03): the same September 2026 change took 50¢–$1.00 off firms whose price
  // had cents (e.g. $2,237.75 → $2,237.00), and other months have 1–25¢ rounding drops. None of these are the customer's,
  // so in every month a firm's drop of $1.00 or less (to a price still above $0) is put back from that month on, and the
  // feed's $1.00 for that firm and month isn't added a second time.
  firms.forEach(function (f) {
    f.small = {};
    for (var k = 1; k < f[7].length; k++) {
      var drop = r2(f[7][k - 1] - f[7][k]);
      if (!(f[7][k] > 0 && drop > 0 && drop <= 1)) continue;
      var ym = shift(f[2], k);
      for (var j = k; j < f[7].length; j++) if (f[7][j] > 0) f[7][j] = r2(f[7][j] + drop);
      if (f[4] > 0 && checkpoint >= ym) f[4] = r2(f[4] + drop);
      if (f[5] > 0 && now >= ym) f[5] = r2(f[5] + drop);
      f.small[ym] = 1;
    }
    (adj[f[6]] || []).forEach(function (a) {
      if (f.small[a[0]]) return;
      var ym = a[0], fix = -a[1];
      f[7] = f[7].map(function (v, i) { return v > 0 && shift(f[2], i) >= ym ? r2(v + fix) : v; });
      if (f[4] > 0 && checkpoint >= ym) f[4] = r2(f[4] + fix);
      if (f[5] > 0 && now >= ym) f[5] = r2(f[5] + fix);
    });
  });
  return { now: now, checkpoint: checkpoint, cohort6: shift(checkpoint, -6), cohort13: shift(checkpoint, -13), first: first, firms: firms };
}

// The internal $1.00 changes per firm: { firmId: [[changeYm, amt], …] }, from the live feed and the archive
// (they're from September 2026, after the one-time historical export). Cached 6 hours.
function internalAdjustments_() {
  var cache = CacheService.getScriptCache(), hit = cache.get('intadj1');
  if (hit) return JSON.parse(hit);
  var ss = SpreadsheetApp.openById(MRR_SHEET_ID), out = {}, seen = {};
  [tab_(ss, GID.live), ss.getSheetByName(ARCHIVE_TAB)].filter(Boolean).forEach(function (sh) {
    rows_(sh).forEach(function (r) {
      var status = String(r['Impact Sub status#']).trim().toUpperCase(), amt = money_(r['MRR Impact']);
      if (!isInternalAdj_(status, amt)) return;
      var firm = firmId_(r['Customers.FirmID#']), ym = changeMonth_(r['Change Date#']);
      if (!firm || !ym) return;
      var k = [String(r['Subscription ID#']).trim(), status, ym, Math.round(amt * 100)].join('|');
      if (seen[k]) return;
      seen[k] = 1;
      (out[firm] = out[firm] || []).push([ym, amt]);
    });
  });
  try { cache.put('intadj1', JSON.stringify(out), 21600); } catch (e) { /* too big to cache: rebuilt next time */ }
  return out;
}

// Editor check: the internal $1.00 changes found, per firm.
function checkInternalAdjustments() {
  CacheService.getScriptCache().remove('intadj1');
  var a = internalAdjustments_();
  var n = Object.keys(a).reduce(function (t, k) { return t + a[k].length; }, 0);
  console.log(n + ' internal $1.00 changes on ' + Object.keys(a).length + ' firms: ' + JSON.stringify(a));
}

// Each firm's MRR at month-ends: the latest month (this month, refreshed hourly) vs. 6 and
// 13 months earlier. The rep is whoever owned the firm at the start of the window.
// firms: [company, am6, start6, am13, start13, now]
function readMonthEnd_() {
  var sh = SpreadsheetApp.openById(MRR_SHEET_ID).getSheetByName(MONTH_END_TAB);
  if (!sh) return { error: 'Waiting for the first month-end copy — it arrives with the next hourly snapshot.' };
  // Only the columns we use (the tab holds every customer for every month since 2023).
  var last = sh.getLastRow();
  var h = sh.getRange(1, 1, 1, sh.getLastColumn()).getDisplayValues()[0].map(function (x) { return String(x).trim(); });
  var col = function (n) { var i = h.indexOf(n); if (i < 0) throw new Error(MONTH_END_TAB + ' has no "' + n + '" column'); return sh.getRange(2, i + 1, Math.max(1, last - 1), 1).getDisplayValues(); };
  var M = col('Month'), ID = col('Customer ID'), CO = col('Company'), AM = col('Account Manager'), MRR = col('MRR'), AG = col('Agency Firm');
  var all = {};
  M.forEach(function (r) { var ym = ymNorm_(r[0]); if (ym) all[ym] = 1; });
  var end = Object.keys(all).sort().pop();
  if (!end) return { error: 'No month-end snapshots yet.' };
  var shift = function (ym, n) { var y = +ym.slice(0, 4), m = +ym.slice(5) - 1 + n; y += Math.floor(m / 12); m = ((m % 12) + 12) % 12; return y + '-' + ('0' + (m + 1)).slice(-2); };
  var s6 = shift(end, -6), s13 = shift(end, -13), want = {};
  want[end] = want[s6] = want[s13] = 1;
  var by = {}, months = {};
  for (var i = 0; i < M.length; i++) {
    var ym = ymNorm_(M[i][0]);
    if (!want[ym] || !ID[i][0] || truthy_(AG[i][0])) continue;   // agency partner records aren't customers
    months[ym] = 1;
    (by[ym] = by[ym] || {})[ID[i][0]] = { co: String(CO[i][0]).trim(), am: name_(AM[i][0]), mrr: money_(MRR[i][0]) };
  }
  var now = by[end] || {}, a6 = by[s6] || {}, a13 = by[s13] || {};
  var ids = {};
  [a6, a13].forEach(function (m) { Object.keys(m).forEach(function (id) { if (m[id].mrr > 0) ids[id] = 1; }); });
  var firms = Object.keys(ids).map(function (id) {
    var x6 = a6[id], x13 = a13[id], n = now[id];
    return [(n || x6 || x13).co, x6 && x6.mrr > 0 ? x6.am : '', x6 && x6.mrr > 0 ? x6.mrr : 0,
      x13 && x13.mrr > 0 ? x13.am : '', x13 && x13.mrr > 0 ? x13.mrr : 0, n ? n.mrr : 0];
  });
  return { end: end, start6: by[s6] ? s6 : '', start13: by[s13] ? s13 : '', firms: firms };
}

// Active accounts by AM (CSM after the split: csmFor_) with ChurnZero's churn score, from the daily Accounts sync.
// accounts: [name, am, score, mrr, firmId]
function readHealth_(skip) {
  skip = skip || {};
  var sh = SpreadsheetApp.openById(ACCOUNTS_SHEET_ID).getSheetByName(ACCOUNTS_TAB);
  if (!sh) return { error: 'Accounts tab missing' };
  var rows = rows_(sh);
  // Credit goes to the firm's CSM (IM/CSM split), else its account manager.
  var repOf = function (r) { return csmFor_(firmId_(r['FirmId#']), name_(r['AccountManager#'])); };
  var accounts = rows.filter(function (r) {
    return String(r['ContractStatus#']).trim() !== 'Inactive' && money_(r['MRR#']) > 0 && repOf(r)
      && !dropFirm_(skip, firmId_(r['FirmId#']));
  }).map(function (r) {
    var sc = String(r['ChurnScore#']).trim();
    var done = String(r['OnboardingCompletedDate#'] || '').trim();
    var end = String(r['ContractEnd#'] || '').trim();
    // Renewal-risk flags besides health: cancellation flagged in ChurnZero, set not to renew, invoice overdue.
    var flags = [/^yes$/i.test(String(r['CancellationRequested#'])) || /^yes$/i.test(String(r['DangerZone#'])) ? 'cancel' : '',
      /^yes$/i.test(String(r['NonRenewing#'])) ? 'nonrenew' : '', String(r['Overdue#'] || '').trim() ? 'overdue' : ''].filter(Boolean).join(',');
    return [String(r['Name#']).trim(), repOf(r), sc === '' ? null : Number(sc), money_(r['MRR#']), firmId_(r['FirmId#']),
      /^\d{4}-\d{2}-\d{2}$/.test(done) ? done : '', /^\d{4}-\d{2}-\d{2}$/.test(end) ? end : '', flags];
  });
  // hasDone: the Accounts sync has started copying OnboardingCompletedDate (the CSM tab says "after the next sync" until then).
  var hasDone = rows.length > 0 && 'OnboardingCompletedDate#' in rows[0];
  var hasRenewals = rows.length > 0 && 'ContractEnd#' in rows[0];
  return { bad: HEALTH.bad, good: HEALTH.good, accounts: accounts, hasDone: hasDone, hasRenewals: hasRenewals };
}

// firms: [company, am, usage % (null = no allowance found), leads, scored, engaged, credits used, add-on MRR, firmId, monthly credits]
function readAiHealth_(skip) {
  skip = skip || {};
  var ss = SpreadsheetApp.openById(MRR_SHEET_ID);
  var list = ss.getSheetByName(AI_ADDON_TAB);
  if (!list) return { error: 'Waiting for the AI add-on list — it arrives with the next hourly snapshot.' };
  var use = ss.getSheetByName(AI_USAGE_TAB);
  if (!use) return { error: 'Waiting for Merlin AI usage.' };
  var quota;
  try { quota = aiQuotas_(false); } catch (e) { return { error: 'Couldn’t read the AI credit allowances from Chargebee: ' + (e && e.message || e) }; }
  var byCustomer = {}, byFirm = {}, asOf = '';
  rows_(use).forEach(function (r) {
    var u = { leads: num_(r['leads_30d#']), scored: num_(r['leads_scored_30d#']), engaged: num_(r['leads_engaged_30d#']), credits: num_(r['ai_credits_30d#']) };
    var cid = String(r['billing_customer_id#'] || '').trim();
    // One Chargebee customer can own several firms (e.g. an old and a new firm): add them up.
    if (cid) { var c = byCustomer[cid] || (byCustomer[cid] = { leads: 0, scored: 0, engaged: 0, credits: 0 }); c.leads += u.leads; c.scored += u.scored; c.engaged += u.engaged; c.credits += u.credits; }
    byFirm[firmId_(r['firm_id#'])] = u;
    if (r['pulled_at#'] && String(r['pulled_at#']) > asOf) asOf = String(r['pulled_at#']);
  });
  var none = { leads: 0, scored: 0, engaged: 0, credits: 0 };   // not in the usage tab = no AI use
  // Firms still onboarding aren't graded yet — same rule as the Implementation tab's open onboardings
  // (ChurnZero OnboardingStatus "Pre-Kickoff" or "Open", from the daily Accounts sync).
  var onboarding = {};
  var acc = SpreadsheetApp.openById(ACCOUNTS_SHEET_ID).getSheetByName(ACCOUNTS_TAB);
  if (acc) rows_(acc).forEach(function (r) {
    if (AI_ONBOARDING_STATUSES.indexOf(String(r['OnboardingStatus#']).trim()) !== -1) onboarding[firmId_(r['FirmId#'])] = true;
  });
  var inOnboarding = 0;
  var firms = rows_(list).filter(function (r) {
    var id = firmId_(r['Firm ID#']);
    if (id && onboarding[id]) { inOnboarding++; return false; }
    return !dropFirm_(skip, id);
  }).map(function (r) {
    var cid = String(r['Customer ID#']).trim();
    var u = byFirm[firmId_(r['Firm ID#'])] || byCustomer[cid] || none;   // the firm's own row first
    var q = quota.byCustomer[cid] || 0;
    var pct = q > 0 ? Math.round(u.credits / q * 100) : null;
    return [String(r['Company#']).trim(), csmFor_(firmId_(r['Firm ID#']), name_(r['Account Manager#'])), pct, u.leads, u.scored, u.engaged, u.credits, money_(r['AI Add-on MRR#']), firmId_(r['Firm ID#']), Math.round(q)];
  });
  return { bad: AI_HEALTH.bad, good: AI_HEALTH.good, asOf: asOf, quotaAt: quota.at, onboarding: inOnboarding, firms: firms };
}

function cbGet_(path, params) {
  var key = PropertiesService.getScriptProperties().getProperty('CB_API_KEY');
  if (!key) throw new Error('CB_API_KEY isn’t set in Script Properties');
  var qs = Object.keys(params || {}).map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(params[k]); }).join('&');
  var r = UrlFetchApp.fetch('https://' + CB_SITE + '.chargebee.com/api/v2' + path + (qs ? '?' + qs : ''),
    { headers: { Authorization: 'Basic ' + Utilities.base64Encode(key + ':') }, muteHttpExceptions: true });
  if (r.getResponseCode() >= 300) throw new Error('Chargebee HTTP ' + r.getResponseCode() + ': ' + r.getContentText().slice(0, 200));
  return JSON.parse(r.getContentText());
}

// Monthly AI credits each customer pays for: the AI credits add-on's quantity on every live
// subscription (monthly add-on = credits a month; yearly = credits a year, so ÷ 12). Kept for 6 hours.
function aiQuotas_(force) {
  var cache = CacheService.getScriptCache();
  var hit = cache.get(AI_QUOTA_CACHE);
  if (hit) {
    var h = JSON.parse(hit);
    if (!force && Date.now() - h.at < AI_QUOTA_EVERY_MS) return h;
  }
  var by = {}, offset = null, guard = 0;
  do {
    var p = { limit: 100, 'status[in]': '["active","non_renewing","in_trial","future"]' };
    if (offset) p.offset = offset;
    var res = cbGet_('/subscriptions', p);
    (res.list || []).forEach(function (x) {
      var s = x.subscription || {};
      (s.subscription_items || []).forEach(function (it) {
        var id = String(it.item_price_id || '');
        if (!/^ai-credits-addon/i.test(id)) return;
        var qty = Number(it.quantity || 0);
        var yearly = /yearly/i.test(id) || (s.billing_period_unit === 'year');
        by[s.customer_id] = (by[s.customer_id] || 0) + (yearly ? qty / 12 : qty / Math.max(1, s.billing_period_unit === 'month' ? (s.billing_period || 1) : 1));
      });
    });
    offset = res.next_offset;
  } while (offset && ++guard < 200);
  var out = { at: Date.now(), byCustomer: by };
  cache.put(AI_QUOTA_CACHE, JSON.stringify(out), 21600);
  return out;
}

// Editor check: logs a few firms' allowance and usage (run after adding CB_API_KEY).
function checkAiHealth() {
  var q = aiQuotas_(true);
  console.log(Object.keys(q.byCustomer).length + ' customers with the AI credits add-on in Chargebee');
  var h = readAiHealth_({});
  if (h.error) { console.log(h.error); return; }
  var g = { good: 0, okay: 0, bad: 0, none: 0 };
  h.firms.forEach(function (f) { g[f[2] == null ? 'none' : f[2] >= h.good ? 'good' : f[2] >= h.bad ? 'okay' : 'bad']++; });
  console.log(JSON.stringify(g) + ' · ' + h.onboarding + ' still onboarding (left out) · usage as of ' + h.asOf);
  h.firms.slice(0, 8).forEach(function (f) { console.log(f[0] + ': ' + f[6] + ' of ' + f[9] + ' credits = ' + f[2] + '%'); });
  writeCache_(CacheService.getScriptCache(), buildCsm_(), CSM_CACHE);   // the CSM tab shows it right away
}

// Runs the saved Metabase question (production data) into the Merlin AI Usage tab, at most every
// AI_PULL_EVERY_MS (force: now). Needs Script Properties METABASE_URL, METABASE_KEY and
// METABASE_CARD (the question's number); until they're set, the tab keeps what was imported by hand.
// The question takes the AI add-on firms' Chargebee IDs as {{customer_ids}}, so the live database
// only counts those firms; a question without that filter still works (it's just slower).
function pullAiUsage_(force) {
  var p = PropertiesService.getScriptProperties();
  var url = p.getProperty('METABASE_URL'), key = p.getProperty('METABASE_KEY'), card = p.getProperty('METABASE_CARD');
  if (!url || !key || !card) return false;
  if (!force && Date.now() - Number(p.getProperty('AI_USAGE_PULLED') || 0) < AI_PULL_EVERY_MS) return false;
  var endpoint = url.replace(/\/+$/, '') + '/api/card/' + encodeURIComponent(card) + '/query/json';
  var ids = aiAddonCustomerIds_();
  var call = function (withIds) {
    var opts = { method: 'post', headers: { 'x-api-key': key }, muteHttpExceptions: true };
    if (withIds) {
      opts.contentType = 'application/json';
      opts.payload = JSON.stringify({ parameters: [{ type: 'category', target: ['variable', ['template-tag', 'customer_ids']], value: ids.join(',') }] });
    }
    return UrlFetchApp.fetch(endpoint, opts);
  };
  var t = Date.now(), filtered = ids.length > 0;
  var res = filtered ? call(true) : call(false);
  if (filtered && res.getResponseCode() !== 200 && res.getResponseCode() !== 202) {   // question not filtered yet
    console.warn('Metabase rejected the customer_ids filter (' + res.getResponseCode() + '): ' + res.getContentText().slice(0, 300));
    filtered = false;
    res = call(false);
  }
  var queryMs = Date.now() - t;
  if (res.getResponseCode() !== 200 && res.getResponseCode() !== 202) throw new Error('Metabase returned ' + res.getResponseCode());
  var rows = JSON.parse(res.getContentText());
  // An empty answer means something went wrong; keep the last good copy.
  if (!Array.isArray(rows) || !rows.length) throw new Error('Metabase returned no rows');
  var head = Object.keys(rows[0]).concat('pulled_at'), at = new Date().toISOString();
  writeAiUsage_(head, rows.map(function (r) { return head.map(function (h) { return h === 'pulled_at' ? at : r[h]; }); }));
  p.setProperty('AI_USAGE_PULLED', String(Date.now()));
  Logger.log('Metabase query %s s · %s rows · %s', (queryMs / 1000).toFixed(1), rows.length,
    filtered ? 'filtered to ' + ids.length + ' AI add-on firms' : 'NOT filtered (all firms)');
  return true;
}

// Chargebee customer IDs of the firms with the AI credits add-on (Johnny's hourly list).
function aiAddonCustomerIds_() {
  var sh = SpreadsheetApp.openById(MRR_SHEET_ID).getSheetByName(AI_ADDON_TAB);
  if (!sh || sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, 1).getDisplayValues()
    .map(function (r) { return String(r[0]).trim(); })
    .filter(function (id) { return /^[A-Za-z0-9_-]+$/.test(id); });
}

function writeAiUsage_(head, rows) {
  var cell = function (v) { return String(v == null ? '' : v).replace(/^([=+@])/, "'$1"); };
  var out = [head].concat(rows.map(function (r) { return r.map(cell); }));
  var ss = SpreadsheetApp.openById(MRR_SHEET_ID);
  var sh = ss.getSheetByName(AI_USAGE_TAB) || ss.insertSheet(AI_USAGE_TAB);
  sh.clearContents();
  sh.getRange(1, 1, out.length, head.length).setNumberFormat('@').setValues(out);
}

// skip = { firmId: true } leaves those firms out; { __only: { firmId: true } } keeps ONLY those firms
// (used to list the excluded ones on their own).
function dropFirm_(skip, id) {
  if (skip && skip.__only) return !skip.__only[id];
  return !!(skip && skip[id]);
}

// { firmId: true } for firms managers excluded from CSM (scope "CSM" or "Both").
function readExcluded_() {
  var out = {};
  var sh = SpreadsheetApp.openById(ACCOUNTS_SHEET_ID).getSheetByName(EXCLUDED_TAB);
  if (!sh || sh.getLastRow() < 2) return out;
  sh.getRange(2, 1, sh.getLastRow() - 1, 3).getDisplayValues().forEach(function (r) {
    var id = firmId_(String(r[0]).replace(/~.*$/, ''));
    if (id && (r[2] === 'CSM' || r[2] === 'Both')) out[id] = true;
  });
  return out;
}

/* ---------- editor helpers ---------- */

// Run once from the editor: approves sheet + cache access and logs what the page will get.
// Run from the editor: shows what the CSM tab will get.
function checkCsm() {
  var t = Date.now();
  var d = buildCsm_();
  Logger.log('built in %s s', ((Date.now() - t) / 1000).toFixed(1));
  var hi = d.history;
  Logger.log('retention: %s', hi.error || ('checkpoint ' + hi.checkpoint + ' · 6m cohort ' + hi.cohort6 + ' (' +
    hi.firms.filter(function (f) { return f[2] === hi.cohort6; }).length + ' firms) · 13m cohort ' + hi.cohort13 + ' (' +
    hi.firms.filter(function (f) { return f[2] === hi.cohort13; }).length + ' firms) · all-time ' + hi.firms.length + ' firms since ' + hi.first));
  Logger.log('health: %s', d.health.error || (d.health.accounts.length + ' active accounts, ' + d.health.accounts.filter(function (a) { return a[2] == null; }).length + ' unscored'));
  Logger.log('AI upsell events: %s', mrrUnpackAi_());
  var h = d.ai;
  Logger.log('Merlin AI health: %s', h.error || (h.firms.length + ' add-on firms · usage ' + (h.asOf || 'from a manual import') + ' · ' +
    h.firms.filter(function (f) { return f[2] != null && f[2] >= h.good; }).length + ' good, ' +
    h.firms.filter(function (f) { return f[2] != null && f[2] < h.bad; }).length + ' bad'));
}
// Run from the editor after setting METABASE_URL / METABASE_KEY / METABASE_CARD: pulls the
// Merlin AI usage question now and logs what the CSM tab will show.
function checkMetabase() {
  var p = PropertiesService.getScriptProperties();
  ['METABASE_URL', 'METABASE_KEY', 'METABASE_CARD'].forEach(function (k) {
    Logger.log('%s: %s', k, p.getProperty(k) ? (k === 'METABASE_KEY' ? 'set' : p.getProperty(k)) : 'MISSING');
  });
  var t = Date.now();
  if (!pullAiUsage_(true)) { Logger.log('Not pulled: a Metabase property is missing.'); return; }
  Logger.log('Pulled from Metabase in %s s.', ((Date.now() - t) / 1000).toFixed(1));
  var h = readAiHealth_();
  Logger.log('Merlin AI health: %s', h.error || (h.firms.length + ' add-on firms · usage ' + h.asOf + ' · ' +
    h.firms.filter(function (f) { return f[2] != null && f[2] >= h.good; }).length + ' good, ' +
    h.firms.filter(function (f) { return f[2] != null && f[2] < h.bad; }).length + ' bad'));
  CacheService.getScriptCache().remove(CSM_CACHE + 'n');   // the CSM tab rebuilds with these numbers
}

function mrrUnpackAi_() {
  var d = load_(true), i = d.events.fields.indexOf('ai'), n = 0, sum = 0;
  d.events.rows.forEach(function (r) { if (r[i]) { n++; sum += r[i]; } });
  return n + ' events, net $' + Math.round(sum);
}

function checkMrr() {
  var t = Date.now();
  var d = build_();
  Logger.log('built in %s s', ((Date.now() - t) / 1000).toFixed(1));
  writeCache_(CacheService.getScriptCache(), d);
  Logger.log('events %s · scheduled %s · sf %s · retention %s/%s/%s · snapshot months %s · synced %s · live from %s',
    d.events.rows.length, d.scheduled.rows.length, Object.keys(d.sf).length,
    d.retention.rate.length, d.retention.detail.length, d.retention.am.length,
    Object.keys(d.snapshots).length, d.synced, d.liveFrom);
  Logger.log('payload %s KB', Math.round(JSON.stringify(d).length / 1024));
}
