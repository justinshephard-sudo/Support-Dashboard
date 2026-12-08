/* ==========================================================================
   CSM — each rep's book: retention (6- and 13-month cohort and all-time NRR / GRR, and a
   cohort-by-age grid), growth this
   month, AI upsells against the $500/mo target, account health, and firms in their first 90 days
   after onboarding.
   Data: the MRR Report backend (apps-script/mrr-report): `csm` for the cards (month-end
   snapshots, ChurnZero health, per-rep monthly totals) and `load` — shared with the MRR
   Report tab — for the firm-level events behind the pop-ups. Reps are the ones on the
   Implementation tab.
   Handoff queue: firms whose onboarding closed with a CSM wait here until that CSM (or a manager)
   clicks Accept; accepted ones stay for 7 days. With the IM's handoff answers
   (apps-script/firm-assignment/handoff.js → `handoffs` / `acceptHandoff`, through faCall).
   ========================================================================== */
const CSM_AI_TARGET = 500;
// rep: whose book is shown. Reps see only their own; managers see the whole team or pick a rep.
const CSM = { data: null, loading: null, ym: '', error: '', rep: null, handoffs: null, hoLoading: null, hoError: '' };
const CSM_NONE = '\u0000none';   // signed in, but not matched to a rep

// Everyone with an active book: each firm counts for its CSM (the backend's csmFor_: the CSM field,
// Support for new firms with no CSM, else the account manager on firms from before the split).
// Support isn't a rep. Until the book has loaded, the Implementation tab's reps stand in.
const CSM_NOT_REPS = new Set(['Support', 'Unassigned', '— Unassigned —']);
function csmReps() {
  let reps = ((CSM.data && CSM.data.health && CSM.data.health.accounts) || []).map((a) => a[1]);
  if (!reps.length) {
    const latest = [...IMPL.months].reverse().find((m) => m.RepStats);
    try { reps = Object.keys(JSON.parse(latest.RepStats)); } catch (e) { /* no stats yet */ }
  }
  return [...new Set(reps)].filter((r) => r && !CSM_NOT_REPS.has(r)).sort((a, b) => a.localeCompare(b));
}

// The last copy lives in this browser tab (sessionStorage): reopening is instant while a
// fresh copy loads behind it. It's also fetched quietly once Support has loaded.
const CSM_STORE = 'cs-csm-cache';

async function loadCsm(force) {
  if (CSM.loading) return CSM.loading;
  CSM.loading = (async () => {
    document.getElementById('csmRefresh')?.classList.add('spin');
    try {
      // One small download: retention, health and per-rep monthly totals. The full MRR
      // event list (only needed inside pop-ups) loads separately in the background.
      const [csm] = await Promise.all([mrrCall({ action: 'csm', force: !!force }), ensureTabData('impl'), loadExclusions(), loadManagerList()]);
      if (force) loadMrr(true); else prefetchMrr();
      const changed = !CSM.data || csm.built !== CSM.data.built || force;
      CSM.data = Object.assign({ history: {}, health: { accounts: [] } }, csm);
      try { sessionStorage.setItem(CSM_STORE, JSON.stringify(csm)); } catch (e) { /* full or private */ }
      CSM.error = '';
      if (!changed && !force) return;
    } catch (e) {
      if (isSessionError(e)) showSessionBanner(true);
      CSM.error = e.message;
    } finally {
      CSM.loading = null;
      document.getElementById('csmRefresh')?.classList.remove('spin');
    }
    renderCsm();
  })();
  return CSM.loading;
}

function prefetchCsm() {
  if (CSM.data || CSM.loading) return;
  try {
    const saved = JSON.parse(sessionStorage.getItem(CSM_STORE) || 'null');
    if (saved && saved.months && saved.history) CSM.data = Object.assign({ history: {}, health: { accounts: [] } }, saved);
  } catch (e) { /* private mode */ }
  loadCsm(false);
}

function openCsm() {
  const root = document.getElementById('csm');
  if (!root.innerHTML) root.innerHTML = '<div class="mrr-hero" id="csmHero"></div><div id="csmError" class="error-banner" hidden></div><section class="section cal-section" id="csmCal" hidden></section><div id="csmBody"><div class="res-loading">Pulling each rep’s book…</div></div>';
  if (!CSM.data) prefetchCsm();
  loadCsmHandoffs(false);
  // Draw straight away from the saved copy (once Implementation's reps are in), then refresh behind it.
  if (CSM.data) Promise.all([ensureTabData('impl'), loadManagerList()]).then(renderCsm);
}

/* ---------- calculations ---------- */
// kind 6 / 13: the firms whose first paid month was 6 / 13 months before last month (they've just
// completed that month), measured at the end of last month. 'bob': every firm the rep has had,
// measured now. NRR = MRR then ÷ starting MRR (expansion counts); GRR = the same with no firm
// counting for more than it started with. Firms: [company, am, signupYm, startMrr, lastMonthMrr, mrrNow].
const CSM_WINDOWS = { 6: '6 mo', 13: '13 mo', bob: 'BoB' };
// The month-end the 6- and 13-month numbers are measured at: the month picked with ‹ › once it has
// ended, else last month (the newest complete month).
function csmCheckpoint() {
  const h = CSM.data.history || {};
  return CSM.ym && h.checkpoint && CSM.ym < h.checkpoint ? CSM.ym : h.checkpoint;
}
function csmRetention(kind, rep) {
  const h = CSM.data.history || {};
  const checkpoint = kind === 'bob' ? null : csmCheckpoint();
  const cohort = kind === 'bob' ? null : checkpoint && mrrAddYm(checkpoint, -kind);
  // Last month: the snapshot's month-end MRR. Earlier months: the firm's monthly history at that age
  // (the same numbers as the cohort grid's M6 / M13).
  const val = kind === 'bob' ? (f) => f[5] : checkpoint === h.checkpoint ? (f) => f[4] : (f) => (f[7] || [])[kind] || 0;
  // A signup month at or before the first snapshot isn't a real cohort (those firms were already paying): no number.
  const tooOld = cohort && checkpoint !== h.checkpoint && h.first && cohort <= h.first;
  const book = tooOld ? [] : (h.firms || []).filter((f) => (!cohort || f[2] === cohort) && (rep == null || f[1] === rep));
  const start = book.reduce((s, f) => s + f[3], 0);
  const now = book.reduce((s, f) => s + val(f), 0);
  const kept = book.reduce((s, f) => s + Math.min(val(f), f[3]), 0);
  return { book, val, cohort, checkpoint, start, now, nrr: start ? (now / start) * 100 : null, grr: start ? (kept / start) * 100 : null };
}
// Colour thresholds [good, okay] per window.
const CSM_TONE = { nrr: { 6: [100, 95], 13: [100, 90], bob: [100, 90] }, grr: { 6: [95, 90], 13: [90, 80], bob: [90, 80] } };
const csmTo = (metric, kind, v) => csmTone(v, ...CSM_TONE[metric][kind]);

// Card totals come pre-summed from the backend: [net, expansion, changes, aiAdded, aiRemoved].
function csmMonth(ym, rep) {
  const t = ((CSM.data.months || {})[rep] || {})[ym] || [0, 0, 0, 0, 0];
  return { net: t[0], expansion: t[1], changes: t[2], aiAdded: t[3], aiRemoved: t[4] };
}

// The firms behind a card's growth / AI numbers (needs the full MRR event list). Firms managers took out
// of the CSM numbers are added at the end, marked _excl: listed struck through, never counted.
function csmMonthRows(ym, rep) {
  const skip = new Set(CSM.data.excluded || []);
  const mine = MRR.all.filter((e) => e.ym === ym && mrrAm(e) === rep);
  const rows = mine.filter((e) => !skip.has(String(e.firm)))
    .concat(mine.filter((e) => skip.has(String(e.firm))).map((e) => Object.assign({}, e, { _excl: true })));
  return { rows, aiRows: rows.filter((e) => e.ai) };
}

// Runs a CSM calculation over ONLY the excluded firms (the backend sends them separately in data.x),
// so a pop-up can list them struck through under the counted ones. Returns null if there are none.
function csmExcluded(fn) {
  const x = CSM.data && CSM.data.x;
  if (!x || !(CSM.data.excluded || []).length) return null;
  const saved = { history: CSM.data.history, health: CSM.data.health, ai: CSM.data.ai };
  CSM.data.history = Object.assign({}, saved.history, { firms: (x.history || {}).firms || [] });
  CSM.data.health = Object.assign({}, saved.health, { accounts: (x.health || {}).accounts || [] });
  CSM.data.ai = Object.assign({}, saved.ai, { firms: (x.ai || {}).firms || [] });
  try { return fn(); } catch (e) { return null; } finally { Object.assign(CSM.data, saved); }
}

async function csmWithEvents(fn) {
  if (!MRR.data) {
    mrrModal('Loading…', '', '<div class="res-loading">Pulling the firm-level detail…</div>');
    prefetchMrr();
    await MRR.loading;
    mrrCloseModal();
    if (!MRR.data) return;
  }
  fn();
}

// ChurnZero churn scores run the other way: the lower the score, the healthier the account.
const CSM_HEALTH = { good: 33, bad: 67 };   // good under 33, okay 33–67, bad 67+
function csmHealth(rep) {
  const h = CSM_HEALTH;
  const accts = (CSM.data.health.accounts || []).filter((a) => rep == null || a[1] === rep);
  const grade = (a) => (a[2] == null ? 'none' : a[2] < h.good ? 'good' : a[2] < h.bad ? 'okay' : 'bad');
  const by = { good: [], okay: [], bad: [], none: [] };
  accts.forEach((a) => by[grade(a)].push(a));
  return by;
}

// Renewal radar: annual contracts (a Chargebee contract term) ending in the next 90 days, soonest first.
// accounts: [..., 6 contract end yyyy-mm-dd, 7 flags "cancel,nonrenew,overdue"]. At risk = bad health or any flag.
const CSM_RENEW_DAYS = 90;
const CSM_RISK_LABELS = { health: 'Bad health', cancel: 'Cancellation flagged', nonrenew: 'Set not to renew', overdue: 'Invoice overdue' };
function csmRenewals(rep) {
  const today = Date.parse(new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' }));
  const firms = (CSM.data.health.accounts || []).filter((a) => a[6] && (rep == null || a[1] === rep))
    .map((a) => {
      const risks = (a[7] ? String(a[7]).split(',') : []).filter(Boolean);
      if (a[2] != null && a[2] >= CSM_HEALTH.bad) risks.unshift('health');
      return { a, days: Math.round((Date.parse(a[6]) - today) / 864e5), risks };
    })
    .filter((f) => f.days >= 0 && f.days < CSM_RENEW_DAYS)
    .sort((x, y) => x.days - y.days);
  const risky = firms.filter((f) => f.risks.length);
  return { firms, risky, mrr: firms.reduce((s, f) => s + f.a[3], 0), riskMrr: risky.reduce((s, f) => s + f.a[3], 0) };
}

// First 90 days: active firms whose ChurnZero OnboardingCompletedDate was 0–89 days ago (Pacific),
// split into days 1–30 / 31–60 / 61–90. accounts: [name, am, score, mrr, firmId, completed yyyy-mm-dd].
const CSM_FRESH_DAYS = 90;
function csmFresh(rep) {
  const today = Date.parse(new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' }));
  const firms = (CSM.data.health.accounts || []).filter((a) => a[5] && (rep == null || a[1] === rep))
    .map((a) => ({ a, age: Math.round((today - Date.parse(a[5])) / 864e5) }))
    .filter((f) => f.age >= 0 && f.age < CSM_FRESH_DAYS)
    .sort((x, y) => x.age - y.age);
  const band = (lo, hi) => firms.filter((f) => f.age >= lo && f.age < hi).length;
  return { firms, bands: [band(0, 30), band(30, 60), band(60, 90)], mrr: firms.reduce((t, f) => t + f.a[3], 0) };
}

// Merlin AI Health: add-on firms graded by how much of their monthly AI credit allowance they used
// in the last 30 days (credits used ÷ the add-on's Chargebee quantity). Set false to hide it.
const CSM_AI_HEALTH_ON = true;
function csmAiHealth(rep) {
  const h = CSM.data.ai || {};
  const grade = (f) => (f[2] == null ? 'none' : f[2] >= h.good ? 'good' : f[2] >= h.bad ? 'okay' : 'bad');
  const by = { good: [], okay: [], bad: [], none: [] };
  (h.firms || []).filter((f) => f[1] === rep).forEach((f) => by[grade(f)].push(f));
  return by;
}

// A good/okay/bad/none bar with its legend, shared by both health rows.
function csmHealthBar(h, noneLabel) {
  const total = h.good.length + h.okay.length + h.bad.length + h.none.length;
  const bar = (k) => (total ? `<i class="h-${k}" style="width:${(h[k].length / total) * 100}%"></i>` : '');
  return `<div class="csm-health">${bar('good')}${bar('okay')}${bar('bad')}${bar('none')}</div>
    <small class="csm-legend"><em class="h-good"></em>${h.good.length} good <em class="h-okay"></em>${h.okay.length} okay <em class="h-bad"></em>${h.bad.length} bad${h.none.length ? ` <em class="h-none"></em>${h.none.length} ${noneLabel}` : ''}</small>`;
}

const csmPct = (v) => (v == null ? '—' : `${v.toFixed(1)}%`);
const csmTone = (v, good, ok) => (v == null ? '' : v >= good ? 'up' : v >= ok ? '' : 'down');

// Whose book to show: managers start on the whole team; anyone else gets their own (or none).
function csmViewRep(reps) {
  if (isManager()) return CSM.rep && reps.includes(CSM.rep) ? CSM.rep : '';
  return myRepName(reps.concat((CSM.data.history.firms || []).map((f) => f[1]))) || CSM_NONE;
}

/* ---------- render ---------- */
function renderCsm() {
  const err = document.getElementById('csmError');
  if (!err) return;
  err.hidden = !CSM.error;
  err.textContent = CSM.error ? 'Couldn’t load the CSM page: ' + CSM.error : '';
  if (!CSM.data) { if (CSM.error) document.getElementById('csmBody').innerHTML = ''; return; }
  const cur = mrrCur();
  if (!CSM.ym) CSM.ym = cur;
  const hist = CSM.data.history || {};
  const allReps = csmReps();
  const view = csmViewRep(allReps);
  CSM.rep = view;
  // Managers pick a rep (or the whole team) from the bar at the top of the page, same as Implementation.
  const meta = document.getElementById('csm-meta');
  if (meta) {
    meta.hidden = !isManager();
    if (isManager()) populateSelect('csmRep', [{ k: '', l: 'Whole team' }].concat(allReps.map((r) => ({ k: r, l: r }))), view, 'k', 'l');
  }
  if (view === CSM_NONE) {
    document.getElementById('csmHero').innerHTML = `<div class="fa-hero-text"><div class="loop-eyebrow">Customer Success Managers</div><h2>CSM <span>Scorecard</span></h2>
      <p>This tab shows your own book. We couldn’t match your sign-in to a CSM in ChurnZero yet. Ask a manager to add you.</p></div>`;
    document.getElementById('csmBody').innerHTML = '';
    renderCalendar('csmCal', []);
    return;
  }
  const reps = view ? [view] : allReps;
  const who = view || null;
  renderCalendar('csmCal', reps);
  // The hero always shows the whole team, so everyone sees the team's goals; the cards below are the rep's own.
  const team = { 6: csmRetention(6), 13: csmRetention(13), bob: csmRetention('bob') };
  const tile = (metric, kind, label) => `<button type="button" class="mrr-kpi ${csmTo(metric, kind, team[kind][metric])}" data-csm-ret="${metric}" data-kind="${kind}"><span>${label} ${metric.toUpperCase()}</span><b>${csmPct(team[kind][metric])}</b><small>Team · ${mrrPlural(team[kind].book.length, 'firm')} · how ⓘ</small></button>`;

  document.getElementById('csmHero').innerHTML = `
    <div class="fa-hero-text">
      <div class="loop-eyebrow">Team stats · ${esc(mrrYmLabel(cur))}</div>
      <h2>CSM <span>Scorecard</span></h2>
      <p>Retention, growth, AI upsells and account health for each rep’s book. Click any number for the firms behind it.</p>
      <div class="mrr-kpis csm-kpis">
        ${tile('nrr', 6, '6-month')}${tile('nrr', 13, '13-month')}${tile('nrr', 'bob', 'All-time')}${tile('grr', 6, '6-month')}${tile('grr', 13, '13-month')}${tile('grr', 'bob', 'All-time')}
      </div>
      <div class="loop-actions"><button type="button" class="loop-btn" id="csmRefresh">↻ Refresh</button><button type="button" class="loop-btn" data-csm-cohort="">Team cohort analysis</button>${CSM.data.health.hasDone ? `<button type="button" class="loop-btn" data-csm-fresh="">Team first 90 days · ${csmFresh(null).firms.length}</button>` : ''}${CSM.data.health.hasRenewals ? `<button type="button" class="loop-btn" data-csm-renew="">Team renewals · ${csmRenewals(null).firms.length}</button>` : ''}
        <span class="mrr-sync">${hist.checkpoint ? `6- and 13-month: firms that signed up in ${esc(mrrYmLabel(team[6].cohort))} and ${esc(mrrYmLabel(team[13].cohort))}, as of the end of ${esc(mrrYmLabel(team[6].checkpoint))} (‹ › below picks the month) · All-time: every firm since ${esc(mrrYmLabel(hist.first))}, as of now` : esc(hist.error || '')}</span></div>
    </div>
    <div class="fa-hero-art">
      <div class="loop-bubble">Every rep’s goal: ${mrrMoney(CSM_AI_TARGET)}/mo in new AI upsells.</div>
      <img src="assets/merlin-watering.webp" alt="Merlin watering a growing plant" loading="lazy">
    </div>`;

  const min = mrrAddYm(cur, -12);
  const solo = !!who;   // one rep's book fills the page instead of sitting as one small card
  const cards = reps.map((rep) => {
    const r = { 6: csmRetention(6, rep), 13: csmRetention(13, rep), bob: csmRetention('bob', rep) };
    const cell = (metric, kind) => `<button type="button" data-csm-ret="${metric}" data-kind="${kind}" data-rep="${esc(rep)}" aria-label="${CSM_WINDOWS[kind]} ${metric.toUpperCase()}"><b class="${csmTo(metric, kind, r[kind][metric])}">${csmPct(r[kind][metric])}</b></button>`;
    const m = csmMonth(CSM.ym, rep);
    const h = csmHealth(rep);
    const total = h.good.length + h.okay.length + h.bad.length + h.none.length;
    const pct = Math.min(100, (m.aiAdded / CSM_AI_TARGET) * 100);
    const fresh = csmFresh(rep);
    const ren = csmRenewals(rep);
    const ai = csmAiHealth(rep);
    const aiTotal = ai.good.length + ai.okay.length + ai.bad.length + ai.none.length;
    return `<article class="csm-card${solo ? ' csm-solo' : ''}">
      <header><span class="fa-av">${esc(rep.split(' ').map((w) => w[0]).slice(0, 2).join(''))}</span><h3>${esc(rep)}</h3>
        <button type="button" class="csm-cohort-btn" data-csm-cohort="${esc(rep)}">Cohort analysis</button></header>
      <div class="csm-ret">
        <span></span>${Object.values(CSM_WINDOWS).map((l) => `<span class="csm-ret-h">${l}</span>`).join('')}
        <span class="csm-ret-l">NRR</span>${cell('nrr', 6)}${cell('nrr', 13)}${cell('nrr', 'bob')}
        <span class="csm-ret-l">GRR</span>${cell('grr', 6)}${cell('grr', 13)}${cell('grr', 'bob')}
      </div>
      <button type="button" class="csm-row" data-csm-growth="${esc(rep)}">
        <span>Account growth</span><b class="${m.net >= 0 ? 'pos' : 'neg'}">${mrrMoney(m.net, true)}</b>
        <small>${mrrMoney(m.expansion, true)} expansion · ${mrrPlural(m.changes, 'change')}</small></button>
      <button type="button" class="csm-row" data-csm-ai="${esc(rep)}">
        <span>AI upsells</span><b>${mrrMoney(m.aiAdded)} <small>/ ${mrrMoney(CSM_AI_TARGET)}</small></b>
        <div class="csm-meter${m.aiAdded >= CSM_AI_TARGET ? ' hit' : ''}"><i style="width:${pct}%"></i></div>
        ${m.aiRemoved ? `<small>${mrrMoney(m.aiRemoved, true)} AI removed</small>` : ''}</button>
      <button type="button" class="csm-row" data-csm-health="${esc(rep)}">
        <span>Account health</span><b>${total} <small>accounts</small></b>
        ${csmHealthBar(h, 'unscored')}</button>
      <button type="button" class="csm-row" data-csm-fresh="${esc(rep)}">
        <span>First 90 days</span><b>${CSM.data.health.hasDone ? fresh.firms.length : '—'} <small>${fresh.firms.length === 1 ? 'account' : 'accounts'}</small></b>
        <small>${CSM.data.health.hasDone ? `${fresh.bands[0]} in days 1–30 · ${fresh.bands[1]} in 31–60 · ${fresh.bands[2]} in 61–90${fresh.firms.length ? ` · ${mrrMoney(fresh.mrr)} MRR` : ''}` : 'Fills in after the next ChurnZero sync.'}</small></button>
      <button type="button" class="csm-row" data-csm-renew="${esc(rep)}">
        <span>Renewals · next 90 days</span><b>${CSM.data.health.hasRenewals ? ren.firms.length : '—'} <small>${ren.firms.length === 1 ? 'contract' : 'contracts'}</small></b>
        <small>${CSM.data.health.hasRenewals ? (ren.firms.length ? `${ren.risky.length ? `<span class="neg">${ren.risky.length} at risk</span>` : 'none at risk'} · ${mrrMoney(ren.mrr)} MRR` : 'No annual contracts end in the next 90 days.') : 'Fills in after the next ChurnZero sync.'}</small></button>
      ${CSM_AI_HEALTH_ON ? `<button type="button" class="csm-row" data-csm-aihealth="${esc(rep)}">
        <span>Merlin AI health</span><b>${aiTotal} <small>AI firms</small></b>
        ${!CSM.data.ai ? '<small>Loading…</small>' : CSM.data.ai.error ? `<small>${esc(CSM.data.ai.error)}</small>` : aiTotal ? csmHealthBar(ai, 'no allowance found') : '<small>No firms with the AI credits add-on.</small>'}</button>` : ''}
    </article>`;
  }).join('');

  if (typeof loadCsmActions === 'function' && window.CSMA_SOURCE && !CSMA.data && !CSMA.loading) loadCsmActions();
  document.getElementById('csmBody').innerHTML = `
    <div id="csmActions">${typeof csmActionsHtml === 'function' ? csmActionsHtml() : ''}</div>
    <div id="csmHandoffs">${csmHandoffsHtml()}</div>
    <div class="mrr-panel-head csm-head"><h3>${who && !isManager() ? 'Your book' : 'By rep'} <span id="csmExcl">${exclEntry('CSM')}</span></h3>
      <span class="mrr-step"><button type="button" data-csm-ym="-1" ${CSM.ym <= min ? 'disabled' : ''} aria-label="Previous month">‹</button><b>${esc(mrrYmLabel(CSM.ym))}</b><button type="button" data-csm-ym="1" ${CSM.ym >= cur ? 'disabled' : ''} aria-label="Next month">›</button></span></div>
    ${reps.length ? `<div class="csm-grid${solo ? ' csm-grid-solo' : ''}">${cards}</div>` : '<div class="empty-note">No reps found on the Implementation tab yet.</div>'}
    <p class="mrr-note csm-foot">6- and 13-month retention follow the firms that just completed that month; all-time covers every firm in the rep’s book, including ones that left. Health is ChurnZero’s churn score, where lower is healthier: good is under ${CSM_HEALTH.good}, okay ${CSM_HEALTH.good}–${CSM_HEALTH.bad}, bad ${CSM_HEALTH.bad}+. AI upsells are AI credits add-ons and Merlin Copilot seats added to existing firms. First 90 days counts active accounts whose ChurnZero onboarding completed date was in the last 90 days. Renewals are annual contracts (a Chargebee contract term) ending in the next 90 days; at risk means bad health, a cancellation flag, set not to renew, or an overdue invoice.${CSM_AI_HEALTH_ON && CSM.data.ai && !CSM.data.ai.error ? ` Merlin AI health covers firms with the AI credits add-on: AI credits used in the last 30 days ÷ the credits they pay for each month (the add-on’s quantity in Chargebee). Good is ${CSM.data.ai.good}%+, okay ${CSM.data.ai.bad}–${CSM.data.ai.good}%, bad under ${CSM.data.ai.bad}%. Firms still onboarding (Pre-Kickoff or Open) aren’t included.` : ''}</p>`;
}

/* ---------- handoff queue (handoff answers + Accept) ---------- */
async function loadCsmHandoffs(force) {
  if (CSM.hoLoading || (CSM.handoffs && !force)) return CSM.hoLoading;
  CSM.hoLoading = (async () => {
    try {
      CSM.handoffs = await faCall({ action: 'handoffs' });
      CSM.hoError = '';
    } catch (e) {
      if (isSessionError(e)) showSessionBanner(true);
      CSM.hoError = e.message;
    } finally {
      CSM.hoLoading = null;
    }
    const el = document.getElementById('csmHandoffs');
    if (el) el.innerHTML = csmHandoffsHtml();
  })();
  return CSM.hoLoading;
}

// A rep sees the firms handed to them (their CSM field); managers on the whole team see every firm.
function csmHandoffFirms() {
  const all = (CSM.handoffs && CSM.handoffs.firms) || [];
  const rep = CSM.rep;
  if (!rep) return all;
  if (rep === CSM_NONE) return [];
  return all.filter((f) => f.csm === rep);
}

const csmHoDay = (d) => new Date(d + 'T12:00:00').toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
const CSM_MOOD = { Positive: ['😊', 'good'], Neutral: ['😐', 'okay'], Negative: ['😟', 'bad'] };
function csmMood(v) {
  const m = CSM_MOOD[v];
  return m ? `<span class="csm-pill h-${m[1]}">${m[0]} ${esc(v)}</span>` : '<span class="muted">—</span>';
}
const csmHoFull = (f) => f.outcome === 'Complete';

function csmHandoffsHtml() {
  const d = CSM.handoffs;
  const firms = d ? csmHandoffFirms() : [];
  const waiting = firms.filter((f) => f.waiting), done = firms.filter((f) => !f.waiting);
  const head = `<div class="mrr-panel-head csm-head"><h3>Handoff queue${d ? ` <span class="muted">· ${waiting.length} waiting</span>` : ''}</h3>
    <span class="csm-ho-headbtns"><button type="button" class="loop-btn" id="csmHoHistory" title="Every handoff form, any date">📚 History</button><button type="button" class="loop-btn" id="csmHoRefresh">↻ Refresh</button></span></div>`;
  if (!d) {
    return head + (CSM.hoError ? `<div class="error-banner">Couldn’t load the handoffs: ${esc(CSM.hoError)}</div>` : '<div class="res-loading">Pulling the handoff queue…</div>');
  }
  const mine = CSM.rep && CSM.rep !== CSM_NONE;
  const age = (f) => {
    const n = f.waitDays || 0;
    const cls = n >= d.escalate ? 'bad' : n >= d.remind ? 'okay' : 'good';
    return `<span class="csm-pill h-${cls}">${n === 0 ? 'New today' : `${n} business day${n === 1 ? '' : 's'}`}</span>`;
  };
  const row = (f) => `<tr>
      <td><b>${esc(f.name)}</b><br><small class="muted">${fmtMoney(f.mrr)}/mo · Firm ${esc(f.firmId)}</small></td>
      <td>${esc(csmHoDay(f.completed))}${csmHoFull(f) ? '' : `<br><span class="mrr-badge">${esc(f.outcome.replace(/^Complete - /, '') || '—')}</span>`}</td>
      <td>${esc(f.im || '—')}</td>
      ${mine ? '' : `<td>${esc(f.csm || '—')}</td>`}
      <td>${csmMood(f.answers.sentiment)}</td>
      <td>${f.answers.techSavvy ? `<b>${esc(f.answers.techSavvy)}</b><small class="muted"> / 5</small>` : '<span class="muted">—</span>'}</td>
      <td>${f.waiting ? age(f) : `<span class="csm-ho-accepted">✓ ${esc(csmHoWhen(f.acceptedAt))}</span><br><small class="muted">${esc(f.acceptedBy)}</small>`}</td>
      <td class="csm-ho-actions"><button type="button" class="mgr-btn" data-csm-ho="${esc(f.firmId)}">${csmHoFull(f) ? 'View handoff' : 'Details'}</button>
        ${f.canAccept ? `<button type="button" class="mgr-btn csm-ho-accept" data-csm-accept="${esc(f.firmId)}">✓ Accept</button>` : ''}</td>
    </tr>`;
  const table = (list, last) => `<div class="table-wrap"><table class="drill-table mrr-table csm-ho-table"><thead><tr>
      <th>Firm</th><th>Completed</th><th>IM</th>${mine ? '' : '<th>CSM</th>'}<th>Sentiment</th><th>Tech savvy</th><th>${last}</th><th></th></tr></thead><tbody>
    ${list.map(row).join('')}</tbody></table></div>`;
  return head
    + (waiting.length ? table(waiting, 'Waiting')
      : `<div class="empty-note">${mine ? `Nothing waiting for ${esc(CSM.rep)}.` : 'No handoffs waiting.'} New firms appear here when their IM closes onboarding.</div>`)
    + (done.length ? `<details class="csm-ho-done"><summary>Accepted in the last ${d.days} days · ${done.length}</summary>${table(done, 'Accepted')}</details>` : '')
    + `<p class="mrr-note">Firms with a CSM land here when their IM closes onboarding (the Owner moves to the CSM then). The CSM reads the handoff and clicks Accept. Ops Comms DMs the CSM when a firm arrives, again after ${d.remind} business days, and flags it to Clare and Johnny after ${d.escalate}. Firms with no CSM go to Support and skip the queue.</p>`;
}
const csmHoWhen = (v) => { const t = Date.parse(String(v).replace(' ', 'T')); return Number.isNaN(t) ? v : new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric' }); };

async function csmAcceptHandoff(firmId, btn) {
  const f = (CSM.handoffs && CSM.handoffs.firms || []).find((x) => x.firmId === String(firmId));
  if (!f || !confirm(`Accept the handoff for ${f.name}? This tells everyone you’ve read it and own the firm now.`)) return;
  btn.disabled = true; btn.textContent = 'Accepting…';
  try {
    const r = await faCall({ action: 'acceptHandoff', firmId: f.firmId });
    Object.assign(f, { waiting: false, canAccept: false, acceptedBy: r.acceptedBy, acceptedAt: r.acceptedAt });
    document.getElementById('csmHandoffs').innerHTML = csmHandoffsHtml();
  } catch (e) {
    if (isSessionError(e)) showSessionBanner(true);
    btn.disabled = false; btn.textContent = '✓ Accept';
    alert('Couldn’t accept the handoff: ' + e.message);
  }
}

function csmHandoffDrill(firmId) {
  const d = CSM.handoffs;
  const f = d && d.firms.find((x) => x.firmId === String(firmId));
  if (f) csmHandoffShow(f, d);
}

/* ---------- handoff history: every form ever submitted (CSM page ▸ History, Firm Lookup button) ---------- */
// The list comes from the handoff log (light); opening one fetches that firm's full handoff.
async function csmHandoffHistory() {
  if (!CSM.hoHist) {
    mrrModal('Handoff history', 'Every onboarding closed through the dashboard', '<div class="res-loading">Pulling the handoff history…</div>');
    try { CSM.hoHist = await faCall({ action: 'handoffHistory' }); } catch (e) {
      if (isSessionError(e)) showSessionBanner(true);
      mrrModal('Handoff history', '', `<div class="error-banner">Couldn’t load the history: ${esc(e.message)}</div>`);
      return;
    }
  }
  const rep = CSM.rep && CSM.rep !== CSM_NONE ? CSM.rep : null;
  const all = (CSM.hoHist.firms || []).filter((f) => !rep || f.csm === rep || f.im === rep);
  MRR.drill = null;
  mrrModal(`Handoff history${rep ? ` — ${rep}` : ''}`, `${all.length} handoff form${all.length === 1 ? '' : 's'} · newest first · ${rep ? 'firms handed to or from this rep' : 'whole team'}`,
    `<div class="csm-hist-tools"><input type="search" id="csmHistQ" placeholder="Search firm, Firm ID, IM or CSM" aria-label="Search handoffs" value="${esc(CSM.hoHistQ || '')}"></div>
     <div id="csmHistList">${csmHistTable(all, rep)}</div>`);
  const wrap = document.getElementById('mrrDrill');
  const q = document.getElementById('csmHistQ');
  q.addEventListener('input', () => { CSM.hoHistQ = q.value; document.getElementById('csmHistList').innerHTML = csmHistTable(all, rep); });
  wrap.addEventListener('click', (e) => { const r = e.target.closest('[data-ho-hist]'); if (r) csmHandoffOpen(r.dataset.hoHist, { back: csmHandoffHistory }); });
  wrap.addEventListener('keydown', (e) => { const r = e.key === 'Enter' && e.target.closest('[data-ho-hist]'); if (r) csmHandoffOpen(r.dataset.hoHist, { back: csmHandoffHistory }); });
}
function csmHistTable(all, rep) {
  const q = String(CSM.hoHistQ || '').trim().toLowerCase();
  const list = q ? all.filter((f) => [f.name, f.firmId, f.im, f.csm].join(' ').toLowerCase().includes(q)) : all;
  if (!list.length) return `<div class="empty-note">${q ? 'No handoffs match.' : 'No handoff forms yet. They appear here once IMs close onboardings from the dashboard.'}</div>`;
  return `<div class="table-wrap"><table class="drill-table mrr-table csm-ho-table"><thead><tr><th>Firm</th><th>Completed</th><th>IM</th><th>CSM</th><th>Outcome</th><th>Sentiment</th><th>Tech savvy</th><th>Status</th></tr></thead><tbody>
    ${list.map((f) => `<tr class="csm-hist-row" data-ho-hist="${esc(f.firmId)}" tabindex="0">
      <td><b>${esc(f.name)}</b><br><small class="muted">Firm ${esc(f.firmId)}${f.mrr ? ` · ${fmtMoney(f.mrr)}/mo` : ''}</small></td>
      <td>${f.completed ? esc(csmHoDay(f.completed)) : '—'}</td><td>${esc(f.im || '—')}</td><td>${esc(f.csm || 'Support')}</td>
      <td>${f.outcome === 'Complete' ? 'Complete' : `<span class="mrr-badge">${esc(String(f.outcome || '—').replace(/^Complete - /, ''))}</span>`}</td>
      <td>${csmMood(f.sentiment)}</td><td>${f.techSavvy ? `<b>${esc(f.techSavvy)}</b><small class="muted"> / 5</small>` : '<span class="muted">—</span>'}</td>
      <td>${f.waiting ? '<span class="csm-pill h-okay">Waiting</span>' : f.acceptedAt ? `<span class="csm-ho-accepted">✓ ${esc(csmHoWhen(f.acceptedAt))}</span>` : '<span class="muted">—</span>'}</td></tr>`).join('')}
    </tbody></table></div>`;
}
// One firm's handoff, fetched fresh (history rows, Firm Lookup button).
async function csmHandoffOpen(firmId, opts) {
  MRR.drill = null;
  mrrModal('Onboarding handoff', '', '<div class="res-loading">Opening the handoff…</div>', opts);
  try {
    const r = await faCall({ action: 'handoff', firmId: String(firmId) });
    if (!r.firm) { mrrModal('Onboarding handoff', '', '<div class="empty-note">This firm has no handoff form. Forms exist for onboardings closed from the dashboard.</div>', opts); return; }
    csmHandoffShow(r.firm, r, opts);
  } catch (e) {
    if (isSessionError(e)) showSessionBanner(true);
    mrrModal('Onboarding handoff', '', `<div class="error-banner">Couldn’t open the handoff: ${esc(e.message)}</div>`, opts);
  }
}

function csmHandoffShow(f, d, opts) {
  const a = f.answers;
  const val = (fld) => {
    const v = a[fld.key];
    if (fld.key === 'sentiment') return v ? csmMood(v) : '';
    if (fld.type === 'scale') return v ? `<b>${esc(v)}</b> / 5` : '';
    return v ? esc(v).replace(/\n/g, '<br>') : '';
  };
  const dm = f.decisionMakers.length
    ? f.decisionMakers.map((c) => `${esc(c.name)}${c.title ? ` · ${esc(c.title)}` : ''}${c.email ? ` · <a href="mailto:${esc(c.email)}">${esc(c.email)}</a>` : ''}`).join('<br>')
    : '';
  const row = (fld) => {
    const v = fld.type === 'contact' ? dm : val(fld);
    return `<div class="csm-ho-q"><span>${esc(fld.label)}</span><div>${v || '<span class="muted">Not answered</span>'}</div></div>`;
  };
  const none = !f.closedBy && !Object.keys(a).length
    ? '<div class="empty-note">Closed in ChurnZero, not through the handoff form, so there are no answers.</div>' : '';
  const body = csmHoFull(f)
    ? none + d.sections.map((sec) => `<section class="ho-sec"><h4>${esc(sec.label)}</h4>${d.fields.filter((x) => x.section === sec.key).map(row).join('')}</section>`).join('')
    : `<div class="empty-note">Closed as <b>${esc(f.outcome)}</b>, so there’s no handoff form for this firm.</div>`;
  MRR.drill = null;
  mrrModal(`${f.name} — handoff`,
    `Completed ${esc(csmHoDay(f.completed))} · ${fmtMoney(f.mrr)}/mo · IM ${esc(f.im || '—')}${f.csm ? ` · CSM ${esc(f.csm)}` : ''}${f.owner ? ` · Owner ${esc(f.owner)}` : ''}${f.closedBy ? ` · closed by ${esc(f.closedBy)}` : ''}`,
    `<div class="csm-ho">${body}</div>`, opts);
}

/* ---------- pop-ups ---------- */
function csmRetentionDrill(kind, rep) {
  const h = CSM.data.history || {};
  const r = csmRetention(kind, rep || null);
  const then = (f) => f[3], now = r.val, delta = (f) => now(f) - then(f);
  const rows = r.book.slice().sort((x, y) => delta(x) - delta(y));
  const lost = rows.filter((f) => now(f) === 0).length;
  const xr = csmExcluded(() => csmRetention(kind, rep || null));
  const xs = new Set(xr ? xr.book : []);
  const listed = rows.concat([...xs]);
  const when = r.cohort ? `the end of ${esc(mrrYmLabel(r.checkpoint))}` : 'now';
  const scope = r.cohort
    ? `${mrrPlural(rows.length, 'firm')} that signed up in ${esc(mrrYmLabel(r.cohort))} and just completed month ${kind}`
    : `${mrrPlural(rows.length, 'firm')} ${rep ? 'in the book' : 'in total'}, since ${esc(mrrYmLabel(h.first))}`;
  MRR.drill = null;
  mrrModal(`${rep || 'Team'} — ${kind === 'bob' ? 'all-time (book of business)' : `${kind}-month`} retention`,
    `NRR ${csmPct(r.nrr)} · GRR ${csmPct(r.grr)} · ${scope} · ${lost} since cancelled`,
    `<div class="mrr-method"><p>Each firm starts at its MRR in its <b>first paid month</b> and is compared with its MRR at ${when}.
      <b>NRR</b> = ${mrrMoney(r.now)} ÷ ${mrrMoney(r.start)}; upgrades count, so it can go over 100%.
      <b>GRR</b> counts each firm at no more than its starting MRR, so it only shows what was kept (cancellations and downgrades).
      Firms count for their CSM: the current one, or the one they had when they cancelled.${kind === 'bob' ? ` Firms already paying in ${esc(mrrYmLabel(h.first))}, when the snapshots begin, start from that month.` : ''}</p></div>
    ${listed.length ? `<div class="table-wrap"><table class="drill-table mrr-table"><thead><tr><th>Company</th>${rep ? '' : '<th>CSM</th>'}<th>Signed up</th><th>Starting MRR</th><th>MRR ${r.cohort ? 'end of ' + esc(mrrYmLabel(r.checkpoint)) : 'now'}</th><th>Change</th>${overridesUnlocked ? '<th></th>' : ''}</tr></thead><tbody>
      ${listed.map((f) => `<tr${exclRow(xs.has(f))}><td>${esc(f[0])}${now(f) === 0 ? ' <span class="mrr-badge">cancelled</span>' : ''}${xs.has(f) ? exclTag() : ''}</td>${rep ? '' : `<td>${esc(f[1] || '—')}</td>`}<td>${esc(mrrYmLabel(f[2]))}</td><td>${mrrMoney(then(f))}</td><td>${mrrMoney(now(f))}</td><td><b class="${delta(f) >= 0 ? 'pos' : 'neg'}">${mrrMoney(delta(f), true)}</b></td>${overridesUnlocked ? `<td>${exclButton(f[6], f[0], 'CSM')}</td>` : ''}</tr>`).join('')}
    </tbody></table></div>` : '<div class="empty-note">No firms in this group.</div>'}`);
}

function csmHealthDrill(rep) {
  const h = csmHealth(rep);
  const order = [['bad', 'Bad'], ['okay', 'Okay'], ['good', 'Good'], ['none', 'Unscored']];
  const xh = csmExcluded(() => csmHealth(rep));
  const rows = order.flatMap(([k, l]) => h[k].sort((a, b) => (b[2] ?? -1) - (a[2] ?? -1)).map((a) => ({ a, k, l })))   // highest (worst) score first
    .concat(xh ? order.flatMap(([k, l]) => xh[k].map((a) => ({ a, k, l, x: true }))) : []);
  MRR.drill = null;
  mrrModal(`${rep} — account health`, `${h.good.length} good · ${h.okay.length} okay · ${h.bad.length} bad${h.none.length ? ` · ${h.none.length} unscored` : ''} · worst first`,
    `<div class="table-wrap"><table class="drill-table mrr-table"><thead><tr><th>Account</th><th>Health</th><th>Churn score</th><th>MRR</th>${overridesUnlocked ? '<th></th>' : ''}</tr></thead><tbody>
      ${rows.map(({ a, k, l, x }) => `<tr${exclRow(x)}><td>${esc(a[0])}${x ? exclTag() : ''}</td><td><span class="csm-pill h-${k}">${l}</span></td><td>${a[2] == null ? '—' : Math.round(a[2])}</td><td>${mrrMoney(a[3])}</td>${overridesUnlocked ? `<td>${exclButton(a[4], a[0], 'CSM')}</td>` : ''}</tr>`).join('')}
    </tbody></table></div>`);
}

// Next scheduled call (ChurnZero meetings) for the First 90 days firms, loaded the first time the list opens.
const CSM_NEXT = { map: null, loading: null, rep: null };
function csmNextCalls(redraw, rep) {
  CSM_NEXT.rep = rep;
  if (CSM_NEXT.map || CSM_NEXT.loading) return;
  const ids = csmFresh(null).firms.map((f) => f.a[4]).filter(Boolean);
  CSM_NEXT.loading = fetch(CALL_PREP_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ token: AUTH.token, action: 'nextMeetings', firmIds: ids }) })
    .then((r) => r.json()).then((d) => { CSM_NEXT.map = d.ok ? d.meetings || {} : {}; CSM_NEXT.error = d.ok ? '' : d.error || 'failed'; })
    .catch((e) => { CSM_NEXT.map = {}; CSM_NEXT.error = e.message; })
    .finally(() => { CSM_NEXT.loading = null; if (document.getElementById('mrrDrill') && CSM_NEXT.rep === rep) redraw(); });
}
function csmNextCell(firmId) {
  if (!CSM_NEXT.map) return '<span class="muted">…</span>';
  const m = CSM_NEXT.map[String(firmId)];
  if (!m) return `<span class="${CSM_NEXT.error ? 'muted' : 'neg'}" title="${esc(CSM_NEXT.error || 'No upcoming meeting in ChurnZero')}">${CSM_NEXT.error ? '—' : 'None scheduled'}</span>`;
  const d = new Date(m.date), days = Math.ceil((d - Date.now()) / 864e5);
  return `<span title="${esc(m.subject)}">${esc(d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }))}</span><small class="muted"> · ${days <= 0 ? 'today' : days === 1 ? 'tomorrow' : 'in ' + days + 'd'}</small>`;
}

function csmFreshDrill(rep) {
  csmNextCalls(() => csmFreshDrill(rep), rep);
  const r = csmFresh(rep || null);
  const xf = csmExcluded(() => csmFresh(rep || null));
  const listed = r.firms.concat(xf ? xf.firms.map((e) => Object.assign({ x: true }, e)) : []);
  const team = !rep;
  rep = rep || 'Team';
  const fmt = (d) => new Date(d + 'T12:00:00').toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
  const grade = (a) => (a[2] == null ? ['none', 'Unscored'] : a[2] < CSM_HEALTH.good ? ['good', 'Good'] : a[2] < CSM_HEALTH.bad ? ['okay', 'Okay'] : ['bad', 'Bad']);
  MRR.drill = null;
  mrrModal(`${rep} — first 90 days`, `${mrrPlural(r.firms.length, 'account')} finished onboarding in the last ${CSM_FRESH_DAYS} days · ${r.bands[0]} in days 1–30 · ${r.bands[1]} in 31–60 · ${r.bands[2]} in 61–90 · newest first`,
    listed.length ? `<div class="table-wrap"><table class="drill-table mrr-table"><thead><tr><th>Account</th>${team ? '<th>Rep</th>' : ''}<th>Onboarding completed</th><th>Day</th><th>Days left</th><th>Next call</th><th>Health</th><th>MRR</th>${overridesUnlocked ? '<th></th>' : ''}</tr></thead><tbody>
      ${listed.map(({ a, age, x }) => { const [k, l] = grade(a); return `<tr${exclRow(x)}><td>${esc(a[0])}${x ? exclTag() : ''}</td>${team ? `<td>${esc(a[1])}</td>` : ''}<td>${esc(fmt(a[5]))}</td><td>${age + 1} of ${CSM_FRESH_DAYS}</td><td>${CSM_FRESH_DAYS - age - 1}</td><td class="nowrap">${csmNextCell(a[4])}</td><td><span class="csm-pill h-${k}">${l}</span></td><td>${mrrMoney(a[3])}</td>${overridesUnlocked ? `<td>${exclButton(a[4], a[0], 'CSM')}</td>` : ''}</tr>`; }).join('')}
    </tbody></table></div>` : '<div class="empty-note">No active accounts finished onboarding in the last 90 days.</div>');
}

function csmRenewDrill(rep) {
  const r = csmRenewals(rep || null);
  const xr = csmExcluded(() => csmRenewals(rep || null));
  const listed = r.firms.concat(xr ? xr.firms.map((f) => Object.assign({ x: true }, f)) : []);
  const team = !rep;
  const fmt = (d) => new Date(d + 'T12:00:00').toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
  const grade = (a) => (a[2] == null ? ['none', 'Unscored'] : a[2] < CSM_HEALTH.good ? ['good', 'Good'] : a[2] < CSM_HEALTH.bad ? ['okay', 'Okay'] : ['bad', 'Bad']);
  MRR.drill = null;
  mrrModal(`${rep || 'Team'} — renewals in the next ${CSM_RENEW_DAYS} days`,
    `${mrrPlural(r.firms.length, 'annual contract')} · ${mrrMoney(r.mrr)} MRR · ${r.risky.length} at risk (${mrrMoney(r.riskMrr)}) · soonest first`,
    listed.length ? `<div class="table-wrap"><table class="drill-table mrr-table"><thead><tr><th>Account</th>${team ? '<th>Rep</th>' : ''}<th>Contract ends</th><th>Days left</th><th>MRR</th><th>Health</th><th>Risk</th>${overridesUnlocked ? '<th></th>' : ''}</tr></thead><tbody>
      ${listed.map(({ a, days, risks, x }) => { const [k, l] = grade(a); return `<tr${exclRow(x)}><td>${esc(a[0])}${x ? exclTag() : ''}${!x && canRenewalPrep(a) ? ` <button type="button" class="cp-btn" data-renew-prep="${esc(a[4])}" data-name="${esc(a[0])}" data-end="${esc(a[6])}">Renewal prep</button>` : ''}</td>${team ? `<td>${esc(a[1])}</td>` : ''}<td>${esc(fmt(a[6]))}</td><td>${days}</td><td>${mrrMoney(a[3])}</td><td><span class="csm-pill h-${k}">${l}</span></td><td class="csm-risk">${risks.length ? risks.map((k2) => `<span class="neg">${esc(CSM_RISK_LABELS[k2] || k2)}</span>`).join(' · ') : '<span class="muted">—</span>'}</td>${overridesUnlocked ? `<td>${exclButton(a[4], a[0], 'CSM')}</td>` : ''}</tr>`; }).join('')}
    </tbody></table></div>` : `<div class="empty-note">No annual contracts end in the next ${CSM_RENEW_DAYS} days.</div>`);
}

function csmAiHealthDrill(rep) {
  moEnsureLog(rep, () => csmAiHealthDrill(rep));
  const d = CSM.data.ai || {};
  const h = csmAiHealth(rep);
  const order = [['bad', 'Bad'], ['okay', 'Okay'], ['good', 'Good'], ['none', 'No allowance']];
  const xh = csmExcluded(() => csmAiHealth(rep));
  const rows = order.flatMap(([k, l]) => h[k].sort((a, b) => (a[2] ?? 999) - (b[2] ?? 999)).map((f) => ({ f, k, l })))
    .concat(xh ? order.flatMap(([k, l]) => xh[k].map((f) => ({ f, k, l, x: true }))) : []);
  const when = (t) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const asOf = d.asOf ? `usage as of ${when(d.asOf)}` : '';
  const n = (v) => Number(v || 0).toLocaleString();
  MRR.drill = null;
  mrrModal(`${rep} — Merlin AI health`, `${h.good.length} good · ${h.okay.length} okay · ${h.bad.length} bad${h.none.length ? ` · ${h.none.length} with no allowance found` : ''}${asOf ? ` · ${asOf}` : ''}`,
    `<div class="mrr-method"><p><b>Usage</b> = AI credits used in the last 30 days ÷ the credits the firm pays for each month (the AI credits add-on’s quantity in Chargebee; a yearly add-on’s quantity is divided by 12). Over 100% means they’re into overage.
      Good is ${d.good}%+, okay ${d.bad}–${d.good}%, bad under ${d.bad}%. “No allowance” means Chargebee shows no live AI credits add-on for the firm (it may have just been removed). Firms still onboarding (ChurnZero Onboarding Status Pre-Kickoff or Open) aren’t included.</p></div>
    <div class="table-wrap"><table class="drill-table mrr-table"><thead><tr><th>Company</th><th>Health</th><th>Usage</th><th>Credits used (30 days)</th><th>Monthly credits</th><th>New leads</th><th>Leads scored</th><th>Add-on MRR</th><th>Last Merlin email</th>${overridesUnlocked ? '<th></th>' : ''}</tr></thead><tbody>
      ${rows.map(({ f, k, l, x }) => `<tr${exclRow(x)}><td>${esc(f[0])}${x ? exclTag() : ''}${!x && canMerlinEmail(f) ? ` <button type="button" class="cp-btn" data-merlin-email="${esc(f[8])}">✉️ Email</button>` : ''}</td><td><span class="csm-pill h-${k}">${l}</span></td><td>${f[2] == null ? '—' : f[2] + '%'}</td><td>${n(f[6])}</td><td>${f[9] ? n(f[9]) : '—'}</td><td>${n(f[3])}</td><td>${n(f[4])}</td><td>${mrrMoney(f[7])}</td><td class="nowrap">${moLastCell(f[8])}</td>${overridesUnlocked ? `<td>${exclButton(f[8], f[0], 'CSM')}</td>` : ''}</tr>`).join('')}
    </tbody></table></div>`);
}

function csmAiDrill(rep) {
  const m = Object.assign(csmMonth(CSM.ym, rep), csmMonthRows(CSM.ym, rep));
  MRR.drill = null;
  mrrModal(`${rep} — AI upsells, ${mrrYmLabel(CSM.ym)}`, `${mrrMoney(m.aiAdded)} added of the ${mrrMoney(CSM_AI_TARGET)} target${m.aiRemoved ? ` · ${mrrMoney(m.aiRemoved, true)} removed` : ''}`,
    m.aiRows.length ? `<div class="table-wrap"><table class="drill-table mrr-table"><thead><tr><th>Company</th><th>AI MRR change</th><th>Total change</th>${overridesUnlocked ? '<th></th>' : ''}</tr></thead><tbody>
      ${m.aiRows.sort((a, b) => (!!a._excl - !!b._excl) || b.ai - a.ai).map((e) => `<tr${exclRow(e._excl)}><td>${esc(e.company)}${e._excl ? exclTag() : ''}</td><td><b class="${e.ai >= 0 ? 'pos' : 'neg'}">${mrrMoney(e.ai, true)}</b></td><td>${mrrMoney(e.amt, true)}</td>${overridesUnlocked ? `<td>${exclButton(e.firm, e.company, 'CSM')}</td>` : ''}</tr>`).join('')}
    </tbody></table></div>` : '<div class="empty-note">No AI credits add-ons or Copilot seats added to existing firms this month yet.</div>');
}

/* ---------- cohort analysis ---------- */
// Firms grouped by signup month (or quarter); each cell is the cohort's running NRR / GRR that many
// months (quarters) after signup, against its MRR in the signup month. Same firms, credit and
// GRR rule as the retention cells, so a cohort's M6 / M13 matches the 6- and 13-month numbers.
// Firms already paying when the snapshots begin aren't a real cohort, so they're left out.
const CSM_COH = { rep: '', period: 'month', metric: 'nrr', cohorts: 24, maxAge: 24 };
const csmYmDiff = (a, b) => (+b.slice(0, 4) - +a.slice(0, 4)) * 12 + (+b.slice(5) - +a.slice(5));

function csmCohortGrid() {
  const h = CSM.data.history || {};
  const o = CSM_COH, step = o.period === 'quarter' ? 3 : 1;
  const key = (ym) => (step === 3 ? `${ym.slice(0, 4)}-Q${Math.ceil(+ym.slice(5) / 3)}` : ym);
  const label = (k) => (step === 3 ? `${k.slice(5)} ${k.slice(0, 4)}` : mrrYmLabel(k));
  const oldest = key(mrrAddYm(h.checkpoint, -(o.cohorts - 1)));
  const groups = {};
  (h.firms || []).forEach((f) => {
    if ((o.rep && f[1] !== o.rep) || !f[7] || !f[7].length || f[2] <= h.first || f[2] > h.checkpoint || key(f[2]) < oldest) return;
    (groups[key(f[2])] = groups[key(f[2])] || []).push(f);
  });
  const ages = Math.floor(o.maxAge / step);
  const rows = Object.keys(groups).sort().map((k) => {
    const firms = groups[k];
    const start = firms.reduce((s, f) => s + f[3], 0);
    const cells = [];
    for (let a = 1; a <= ages; a++) {
      const m = a * step;
      // Only once every firm in the cohort has finished that month.
      if (firms.some((f) => csmYmDiff(f[2], h.checkpoint) < m)) { cells.push(null); continue; }
      const at = (f) => f[7][m] || 0;
      const now = firms.reduce((s, f) => s + at(f), 0);
      const kept = firms.reduce((s, f) => s + Math.min(at(f), f[3]), 0);
      const paying = firms.filter((f) => at(f) > 0).length;
      cells.push({ age: a, v: start ? ((o.metric === 'nrr' ? now : kept) / start) * 100 : null, mrr: o.metric === 'nrr' ? now : kept, paying });
    }
    return { k, label: label(k), firms, start, cells };
  });
  return { rows, ages, step, customers: rows.reduce((s, r) => s + r.firms.length, 0) };
}

function csmCohortCell(c, r) {
  if (!c) return '<td class="coh-na">–</td>';
  if (c.v == null) return '<td>—</td>';
  const v = c.v;
  const bg = v >= 100 ? `rgba(20,184,166,${(0.14 + Math.min((v - 100) / 50, 1) * 0.5).toFixed(2)})` : `rgba(244,63,94,${(0.16 + Math.min((100 - v) / 60, 1) * 0.56).toFixed(2)})`;
  const tip = `${mrrMoney(c.mrr)} of ${mrrMoney(r.start)} starting MRR · ${c.paying} of ${r.firms.length} still paying`;
  return `<td class="coh-cell" style="background:${bg}" title="${esc(tip)} · click for the firms" data-coh-k="${esc(r.k)}" data-coh-age="${c.age}" tabindex="0" role="button">${Math.round(v * 10) / 10}%</td>`;
}

// The firms behind one cell: each one's starting MRR and its MRR at that age.
function csmCohortDrill(k, age) {
  const o = CSM_COH, g = csmCohortGrid(), r = g.rows.find((x) => x.k === k);
  if (!r) return;
  const m = age * g.step, at = (f) => f[7][m] || 0, c = r.cells[age - 1];
  const rows = r.firms.slice().sort((x, y) => (at(x) - x[3]) - (at(y) - y[3]));
  const lost = rows.filter((f) => at(f) === 0).length;
  const xg = csmExcluded(() => csmCohortGrid());
  const xr = xg && xg.rows.find((x) => x.k === k);
  const xs = new Set(xr ? xr.firms.filter((f) => f[7] && f[7].length > m) : []);
  const listed = rows.concat([...xs]);
  const p = g.step === 3 ? `Q${age}` : `M${age}`;
  MRR.drill = null;
  mrrModal(`${o.rep || 'Team'} — ${r.label} cohort, ${p}`,
    `${o.metric.toUpperCase()} ${csmPct(c && c.v)} · ${mrrPlural(rows.length, 'firm')} · ${lost} cancelled by then · ${m} month${m === 1 ? '' : 's'} after signup`,
    `<div class="coh-back"><button type="button" class="csm-cohort-btn" data-coh-back>‹ Back to cohort analysis</button></div>
    <div class="table-wrap"><table class="drill-table mrr-table"><thead><tr><th>Company</th>${o.rep ? '' : '<th>CSM</th>'}<th>Signed up</th><th>Starting MRR</th><th>MRR at ${p}</th><th>Change</th>${overridesUnlocked ? '<th></th>' : ''}</tr></thead><tbody>
      ${listed.map((f) => { const d = at(f) - f[3]; return `<tr${exclRow(xs.has(f))}><td>${esc(f[0])}${at(f) === 0 ? ' <span class="mrr-badge">cancelled</span>' : ''}${xs.has(f) ? exclTag() : ''}</td>${o.rep ? '' : `<td>${esc(f[1] || '—')}</td>`}<td>${esc(mrrYmLabel(f[2]))}</td><td>${mrrMoney(f[3])}</td><td>${mrrMoney(at(f))}</td><td><b class="${d >= 0 ? 'pos' : 'neg'}">${mrrMoney(d, true)}</b></td>${overridesUnlocked ? `<td>${exclButton(f[6], f[0], 'CSM')}</td>` : ''}</tr>`; }).join('')}
    </tbody></table></div>`, { back: () => csmCohortOpen(o.rep) });
  document.getElementById('mrrDrill').addEventListener('click', (e) => { if (e.target.closest('[data-coh-back]')) mrrCloseModal(); });
}

function csmCohortBody() {
  const o = CSM_COH, g = csmCohortGrid(), h = CSM.data.history || {};
  const seg = (k, opts) => `<div class="mrr-seg">${opts.map(([v, l]) => `<button type="button" data-coh-${k}="${v}" aria-pressed="${o[k] === v}">${l}</button>`).join('')}</div>`;
  const pick = (k, label) => `<label class="coh-pick">${label} <select class="fb-select" data-coh-sel="${k}">${[6, 12, 24, 36].map((n) => `<option value="${n}" ${o[k] === n ? 'selected' : ''}>${n}</option>`).join('')}</select></label>`;
  const p = g.step === 3 ? 'Q' : 'M';
  return `<div class="coh-bar">${pick('cohorts', 'Cohorts (months)')}${pick('maxAge', 'Max age (months)')}
      <span class="coh-gap"></span>${seg('period', [['month', 'Monthly'], ['quarter', 'Quarterly']])}${seg('metric', [['nrr', 'NRR'], ['grr', 'GRR']])}</div>
    <div class="coh-totals">Total cohorts: <b>${g.rows.length}</b> <span>Total customers: <b>${g.customers}</b></span></div>
    ${g.rows.length ? `<div class="table-wrap coh-wrap"><table class="csm-cohort"><thead><tr><th>Cohort</th><th>#</th>${Array.from({ length: g.ages }, (_, i) => `<th>${p}${i + 1}</th>`).join('')}</tr></thead><tbody>
      ${g.rows.map((r) => `<tr><td title="${esc(mrrMoney(r.start))} starting MRR">${esc(r.label)}</td><td>${r.firms.length}</td>${r.cells.map((c) => csmCohortCell(c, r)).join('')}</tr>`).join('')}
    </tbody></table></div>` : `<div class="empty-note">${(h.firms || []).some((f) => f[7] && f[7].length) ? 'No firms signed up in this window.' : 'The month-by-month MRR arrives with the next hourly snapshot.'}</div>`}
    <div class="mrr-method"><p>Each row is the firms that signed up (first paid) in that ${g.step === 3 ? 'quarter' : 'month'}. ${p}${g.step === 3 ? '2 is 6 months' : '6 is 6 months'} after signup, measured at that month’s end against the cohort’s MRR in its signup month.
      <b>NRR</b> counts upgrades, so it can go over 100%; <b>GRR</b> counts each firm at no more than it started with. Firms count for their CSM: the current one, or the one they had when they cancelled.
      Months run through ${esc(mrrYmLabel(h.checkpoint))} (the last full month); “–” is a month the cohort hasn’t reached yet. Hover a cell for the dollars behind it; click it for the firms.</p></div>`;
}

function csmCohortOpen(rep) {
  CSM_COH.rep = rep || '';
  MRR.drill = null;
  mrrModal(`${rep || 'Team'} — cohort analysis`, `Running ${CSM_COH.metric.toUpperCase()} by signup cohort and age`, csmCohortBody());
  const wrap = document.getElementById('mrrDrill');
  wrap.querySelector('.drill').classList.add('drill-wide');
  const redraw = () => {
    wrap.querySelector('.drill-body').innerHTML = csmCohortBody();
    wrap.querySelector('.drill-note').textContent = `Running ${CSM_COH.metric.toUpperCase()} by signup cohort and age`;
  };
  const cell = (e) => { const td = e.target.closest('[data-coh-age]'); if (td) csmCohortDrill(td.dataset.cohK, Number(td.dataset.cohAge)); return !!td; };
  wrap.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target.closest('[data-coh-age]')) { e.preventDefault(); cell(e); } });
  wrap.addEventListener('click', (e) => {
    if (cell(e)) return;
    const b = e.target.closest('[data-coh-period],[data-coh-metric]');
    if (!b) return;
    if (b.dataset.cohPeriod) CSM_COH.period = b.dataset.cohPeriod;
    if (b.dataset.cohMetric) CSM_COH.metric = b.dataset.cohMetric;
    redraw();
  });
  wrap.addEventListener('change', (e) => {
    const s = e.target.closest('[data-coh-sel]');
    if (s) { CSM_COH[s.dataset.cohSel] = Number(s.value); redraw(); }
  });
}

function setupCsm() {
  const root = document.getElementById('csm');
  if (!root) return;
  const repSel = document.getElementById('csmRep');
  if (repSel) repSel.addEventListener('change', () => { CSM.rep = repSel.value; if (typeof CSMA !== 'undefined') CSMA.qPage = 0; renderCsm(); });   // a different book starts on page 1 of This week
  root.addEventListener('click', (e) => {
    const t = e.target;
    if (t.closest('#csmRefresh')) { loadCsm(true); loadCsmHandoffs(true); return; }
    if (t.closest('#csmHoHistory')) { csmHandoffHistory(); return; }
    if (t.closest('#csmHoRefresh')) { CSM.hoHist = null; CSM.handoffs = null; document.getElementById('csmHandoffs').innerHTML = csmHandoffsHtml(); loadCsmHandoffs(true); return; }
    const ho = t.closest('[data-csm-ho]');
    if (ho) { csmHandoffDrill(ho.dataset.csmHo); return; }
    const acc = t.closest('[data-csm-accept]');
    if (acc) { csmAcceptHandoff(acc.dataset.csmAccept, acc); return; }
    const co = t.closest('[data-csm-cohort]');
    if (co) { csmCohortOpen(co.dataset.csmCohort); return; }
    const ym = t.closest('[data-csm-ym]');
    if (ym) { CSM.ym = mrrAddYm(CSM.ym, Number(ym.dataset.csmYm)); renderCsm(); return; }
    const r = t.closest('[data-csm-ret]');
    if (r) { csmRetentionDrill(r.dataset.kind === 'bob' ? 'bob' : Number(r.dataset.kind), r.dataset.rep); return; }
    const g = t.closest('[data-csm-growth]');
    if (g) { const rep = g.dataset.csmGrowth; csmWithEvents(() => mrrOpenDrill(`${rep} — account growth`, mrrYmLabel(CSM.ym), csmMonthRows(CSM.ym, rep).rows, 'move')); return; }
    const a = t.closest('[data-csm-ai]');
    if (a) { csmWithEvents(() => csmAiDrill(a.dataset.csmAi)); return; }
    const h = t.closest('[data-csm-health]');
    if (h) { csmHealthDrill(h.dataset.csmHealth); return; }
    const rn = t.closest('[data-csm-renew]');
    if (rn) { if (CSM.data.health.hasRenewals) csmRenewDrill(rn.dataset.csmRenew); return; }
    const fr = t.closest('[data-csm-fresh]');
    if (fr) { if (CSM.data.health.hasDone) csmFreshDrill(fr.dataset.csmFresh); return; }
    const ah = t.closest('[data-csm-aihealth]');
    if (ah && CSM_AI_HEALTH_ON && CSM.data.ai && !CSM.data.ai.error) csmAiHealthDrill(ah.dataset.csmAihealth);
  });
}
