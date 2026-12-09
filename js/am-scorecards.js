/* ==========================================================================
   CS Scorecards ▸ Account Managers (manager mode only; until the 2027-01-01 IM/CSM system).
   History (April 2025 – October 2026) comes from the scorecards Apps Script (am-history.js,
   private). Every month after that is calculated here with the same rubric:
     CSAT            onboarding CSAT responses that month (Implementation tab), average ÷ 5
     Onboarding days average days of the onboardings finished that month
     3/6/13-mo NRR   firms whose first paid month was 3/6/13 months before, MRR at that month ÷
     and GRR         starting MRR (GRR: no firm counts for more than it started with) — CSM tab data
   Firms excluded on the dashboard don't count. Total = average of the scores that have data.
   ========================================================================== */
let SC_TAB = 'support';
try { SC_TAB = localStorage.getItem('cs-sc-tab') === 'am' ? 'am' : 'support'; } catch (e) { /* private mode */ }
const AMS = { hist: null, exclusions: [], comps: [], loading: null, current: null, chart: null, noteOpen: null };
const AM_REVIEW_DOC = 'https://docs.google.com/document/d/1zOdusQopNk5Hy18_fkuLJBdnJ-oFNPScTL4EnWAD13E/edit';
const AM_FIRST_CALC = '2026-11';   // months before this come from the saved history

// Rubric bands (AM_Scorecard_Rubric.xlsx). Ratios are rounded to 3 places so 0.9999 reads as 100%.
const AM_METRICS = [
  { key: 'csat', label: 'CSAT', kind: 'pct', score: (v) => (v < 0.8 ? 1 : v < 0.88 ? 2 : v < 0.91 ? 3 : v < 0.95 ? 4 : 5) },
  { key: 'onb', label: 'Onboarding days', kind: 'days', score: (v) => (v >= 90 ? 1 : v >= 80 ? 2 : v >= 70 ? 3 : v >= 60 ? 4 : 5) },
  { key: 'nrr3', label: '3-mo NRR', kind: 'pct', score: (v) => (v < 0.95 ? 1 : v < 1 ? 2 : v === 1 ? 3 : v < 1.05 ? 4 : 5) },
  { key: 'grr3', label: '3-mo GRR', kind: 'pct', score: (v) => (v < 0.94 ? 1 : v < 1 ? 2 : 5) },
  { key: 'nrr6', label: '6-mo NRR', kind: 'pct', score: (v) => (v < 0.95 ? 1 : v < 1 ? 2 : v === 1 ? 3 : v < 1.05 ? 4 : 5) },
  { key: 'grr6', label: '6-mo GRR', kind: 'pct', score: (v) => (v < 0.94 ? 1 : v < 1 ? 2 : 5) },
  { key: 'nrr13', label: '13-mo NRR', kind: 'pct', score: (v) => (v < 0.81 ? 1 : v < 0.93 ? 2 : v <= 1 ? 3 : v < 1.05 ? 4 : 5) },
  { key: 'grr13', label: '13-mo GRR', kind: 'pct', score: (v) => (v < 0.75 ? 1 : v < 0.86 ? 2 : v < 0.94 ? 3 : v < 0.98 ? 4 : 5) },
];
const amR3 = (v) => Math.round(v * 1000) / 1000;
const amYmLabel = (ym) => new Date(+ym.slice(0, 4), +ym.slice(5) - 1, 15).toLocaleDateString([], { month: 'short', year: 'numeric' });
const amAddYm = (ym, n) => { const d = new Date(+ym.slice(0, 4), +ym.slice(5) - 1 + n, 15); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
function amYm(v) {
  const s = String(v || '').trim();
  if (/^\d{4}-\d{2}/.test(s)) return s.slice(0, 7);
  const d = new Date(s + ' 15');
  return Number.isNaN(d.getTime()) ? '' : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/* ---- data ---- */
async function amLoad(force) {
  if (AMS.loading && !force) return AMS.loading;
  AMS.loading = (async () => {
    const [h] = await Promise.all([
      scCall({ action: 'amHistory' }),
      CSM.data && !force ? null : loadCsm(!!force),
      ensureTabData('impl'),
    ]);
    AMS.histSets = { current: { rows: h.rows || [], ex: h.exclusions || [] },
      corrected: h.rowsCorrected ? { rows: h.rowsCorrected, ex: h.exclusionsCorrected || [] } : null };
    amUseHist(AM_HIST_MODE);
    AMS.comps = h.comps || [];
  })();
  try { await AMS.loading; } catch (e) { AMS.loading = null; throw e; }
  return AMS.loading;
}

/* ---- current vs corrected history (2026-12-08) ----
   am-history.js carries two versions of the saved history: AM_HISTORY (what the dashboard has shown so far) and
   AM_HISTORY_CORRECTED. In the corrected one, the old scorecard's January–April 2026 tabs, which were labeled by the
   month the commission was paid, sit under the month they measure, re-measured at that month's end. Managers can
   switch between the two to spot-check; changed cells show the current value as "was …". Once checked, set
   AM_HIST_DEFAULT to 'corrected' (and later fold AM_HISTORY_CORRECTED into AM_HISTORY). */
const AM_HIST_DEFAULT = 'current';
const AM_HIST_KEY = 'cs-am-hist';
let AM_HIST_MODE = AM_HIST_DEFAULT;
try { const v = localStorage.getItem(AM_HIST_KEY); if (v === 'current' || v === 'corrected') AM_HIST_MODE = v; } catch (e) { /* private mode */ }
// In the corrected history these are blank and come from the dashboard's own calculation: April 2026 NRR/GRR were
// never calculated by the old scorecard, and May 2026's saved onboarding days repeated April's.
const AM_HIST_FROM_CALC = { '2026-04': ['nrr3', 'grr3', 'nrr6', 'grr6', 'nrr13', 'grr13'], '2026-05': ['onb'] };
function amUseHist(mode) {
  const sets = AMS.histSets || {};
  // The preview is for managers only; everyone else always sees the default.
  const want = isManager() ? mode : AM_HIST_DEFAULT;
  AM_HIST_MODE = want === 'corrected' && sets.corrected ? 'corrected' : 'current';
  const set = sets[AM_HIST_MODE] || { rows: [], ex: [] };
  AMS.hist = set.rows;
  AMS.exclusions = set.ex;
}
function amHistSwitchHtml() {
  if (!isManager() || !AMS.histSets || !AMS.histSets.corrected) return '';
  const b = (mode, label) => `<button type="button" class="res-switch-btn" data-am-hist="${mode}" aria-selected="${AM_HIST_MODE === mode}">${label}</button>`;
  return `<div class="am-hist-switch"><span class="am-sub">Saved history:</span><span class="res-switch">${b('current', 'Current')}${b('corrected', 'Corrected (preview)')}</span>
    ${AM_HIST_MODE === 'corrected' ? '<span class="am-sub">Changed cells show the current value as “was …”. Jan–Apr 2026 NRR/GRR moved to the month they measure; Apr 2026 NRR/GRR and May 2026 onboarding come from the dashboard.</span>' : ''}</div>`;
}
// The current version of a row, for the "was" values shown in the corrected preview.
function amWas(r, v, s, total) {
  if (AM_HIST_MODE !== 'corrected') return null;
  const cur = ((AMS.histSets && AMS.histSets.current.rows) || []).find((x) => x[0] === r[0] && x[1] === r[1]);
  const was = {};
  AM_METRICS.forEach((m, i) => {
    const ov = cur ? cur[2 + i * 2] : null, os = cur ? cur[3 + i * 2] : null;
    const same = (ov == null && v[m.key] == null) || (ov != null && v[m.key] != null && Math.abs(ov - v[m.key]) < 1e-6);
    if (!same || (os ?? null) !== (s[m.key] ?? null)) was[m.key] = { value: ov, score: os };
  });
  const ot = cur ? cur[18] : null;
  if ((ot == null) !== (total == null) || (ot != null && total != null && Math.abs(ot - total) > 1e-6)) was.total = ot;
  return Object.keys(was).length ? was : null;
}

// History row → { ym, am, values, scores, total, upsell, source, adj }
// Internal $1.00 downgrades (Sept 2026, our change, not the customer's) are taken back out of the saved numbers so they
// don't count against the AM: a GRR a hair under 100% (≥ 99.9%) goes back to 100%, and the same cohort's NRR gets the
// same amount back. Those metrics are re-scored with the rubric and the total recalculated; adj keeps the saved values.
const AM_INTERNAL_FROM = '2026-09';
function amFromHistory(r) {
  const v = {}, s = {}, adj = {};
  AM_METRICS.forEach((m, i) => { v[m.key] = r[2 + i * 2]; s[m.key] = r[3 + i * 2]; });
  let total = r[18];
  const fromCalc = AM_HIST_MODE === 'corrected' ? AM_HIST_FROM_CALC[r[0]] : null;
  if (fromCalc) {
    const c = amCalc(r[1], r[0]);
    fromCalc.forEach((key) => { v[key] = c.values[key]; s[key] = c.scores[key]; });
    const present = AM_METRICS.map((m) => s[m.key]).filter((x) => x != null);
    total = present.length ? present.reduce((a2, b2) => a2 + b2, 0) / present.length : null;
  }
  if (r[0] >= AM_INTERNAL_FROM) {
    [3, 6, 13].forEach((w) => {
      const g = v['grr' + w];
      if (g == null || g >= 1 || g < 0.999) return;
      const gap = 1 - g;
      [['grr' + w, 1], ['nrr' + w, v['nrr' + w] == null ? null : v['nrr' + w] + gap]].forEach(([k, nv]) => {
        if (nv == null) return;
        adj[k] = { value: v[k], score: s[k] };
        v[k] = nv;
        s[k] = AM_METRICS.find((m) => m.key === k).score(amR3(nv));
      });
    });
    if (Object.keys(adj).length) {
      const present = AM_METRICS.map((m) => s[m.key]).filter((x) => x != null);
      total = present.length ? present.reduce((a2, b2) => a2 + b2, 0) / present.length : null;
    }
  }
  return { ym: r[0], am: r[1], values: v, scores: s, total, upsell: r[19], source: 'history', adj, savedTotal: r[18], was: amWas(r, v, s, total) };
}

// Implementation events for one AM and month; excluded firms (synced, or excluded on the page just now) are flagged.
const amEvExcluded = (e) => String(e.Excluded) === '1' || !!e._excl || (typeof isExcludedFrom === 'function' && isExcludedFrom(e.FirmId, 'IM'));
function amEvents(am, ym) {
  return (IMPL.events || []).filter((e) => amYm(e.Month || e.Date) === ym && (e.AccountManager || '').trim() === am);
}
// The firms in one AM's W-month cohort for a month, and each firm's MRR at month W.
// Excluded firms come from the CSM data's excluded copy (x), so the drill can list them struck through.
function amBook(am, ym, w, excluded) {
  const h = (CSM.data && CSM.data.history) || {};
  const src = excluded ? (((CSM.data && CSM.data.x) || {}).history || {}).firms || [] : h.firms || [];
  const cohort = amAddYm(ym, -w);
  const tooOld = h.first && cohort <= h.first;
  const book = tooOld ? [] : src.filter((f) => f[1] === am && f[2] === cohort);
  const val = (f) => { const m = f[7] || []; return m[w] != null ? m[w] : (ym === h.now ? f[5] : ym === h.checkpoint ? f[4] : 0); };
  return { book, val, cohort };
}

// One AM's numbers for one month, from the dashboard's own data.
// histX: also leave out the firms the saved history left out (to compare with a saved month, like the drill-in does).
function amCalc(am, ym, histX) {
  const v = {}, s = {};
  const hx = (key) => (histX ? new Set(amHistExcluded(am, ym, key).map(amNameKey)) : new Set());
  const hxCsat = hx('csat'), hxOnb = hx('onb');
  const ev = amEvents(am, ym).filter((e) => !amEvExcluded(e));
  const csat = ev.filter((e) => e.Type === 'csat' && toNumber(e.Score) && !hxCsat.has(amNameKey(e.Name))).map((e) => toNumber(e.Score));
  v.csat = csat.length ? csat.reduce((a, b) => a + b, 0) / csat.length / 5 : null;
  const days = ev.filter((e) => e.Type === 'closed' && toNumber(e.Days) > 0 && !hxOnb.has(amNameKey(e.Name))).map((e) => toNumber(e.Days));
  v.onb = days.length ? days.reduce((a, b) => a + b, 0) / days.length : null;
  [3, 6, 13].forEach((w) => {
    const hxW = hx('nrr' + w);
    const { val } = amBook(am, ym, w);
    const book = amBook(am, ym, w).book.filter((f) => !hxW.has(amNameKey(f[0])));
    const start = book.reduce((t, f) => t + f[3], 0);
    v['nrr' + w] = start ? book.reduce((t, f) => t + val(f), 0) / start : null;
    v['grr' + w] = start ? book.reduce((t, f) => t + Math.min(val(f), f[3]), 0) / start : null;
    v['book' + w] = book.length;
  });
  AM_METRICS.forEach((m) => { s[m.key] = v[m.key] == null ? null : m.score(m.kind === 'pct' ? amR3(v[m.key]) : v[m.key]); });
  const present = AM_METRICS.map((m) => s[m.key]).filter((x) => x != null);
  const months = (CSM.data && CSM.data.months && CSM.data.months[am]) || {};
  const upsell = months[ym] ? months[ym][1] : null;
  return { ym, am, values: v, scores: s, total: present.length ? present.reduce((a, b) => a + b, 0) / present.length : null, upsell,
    source: ym === ((CSM.data && CSM.data.history && CSM.data.history.now) || '') ? 'partial' : 'calc' };
}

function amNames() {
  const set = new Set((AMS.hist || []).map((r) => r[1]));
  return [...set].sort();
}

function amMonths(am) {
  const rows = (AMS.hist || []).filter((r) => r[1] === am).map(amFromHistory);
  const now = (CSM.data && CSM.data.history && CSM.data.history.now) || '';
  for (let ym = AM_FIRST_CALC; now && ym <= now; ym = amAddYm(ym, 1)) rows.push(amCalc(am, ym));
  return rows.sort((a, b) => (a.ym < b.ym ? 1 : -1));
}

/* ---- render ---- */
function amFmt(m, v) {
  if (v == null || v === '') return '–';
  return m.kind === 'pct' ? `${(v * 100).toFixed(1)}%` : `${Math.round(v * 10) / 10}`;
}
const amChip = (sc) => (sc == null ? '<span class="am-sc none">–</span>' : `<span class="am-sc s${Math.round(sc)}">${Math.round(sc)}</span>`);

function renderAmList() {
  const sheetLink = document.getElementById('scSheetLink');
  if (sheetLink) sheetLink.hidden = true;
  SC.current = null;
  AMS.current = null;
  document.getElementById('scBack').hidden = true;
  document.getElementById('scTitle').textContent = 'CS Scorecards';
  document.getElementById('scSub').textContent = 'Account Managers: monthly scores from CSAT, onboarding time and 3/6/13-month NRR and GRR.';
  const body = document.getElementById('scBody');
  if (!AMS.hist) { body.innerHTML = '<div class="res-loading">Loading the AM scorecards…</div>'; amLoad().then(() => SC_TAB === 'am' && !AMS.current && renderAmList()).catch((e) => { body.innerHTML = `<div class="error-banner">Couldn’t load: ${esc(e.message)}</div>`; }); return; }
  const cards = amNames().map((am) => `<div class="sc-rep am-rep am-card" data-am="${esc(am)}" role="button" tabindex="0" aria-label="Open ${esc(am)}’s scorecard">${amCardInner(am)}</div>`).join('');
  body.innerHTML = `${amHistSwitchHtml()}<div class="sc-grid am-grid">${cards}</div>${amCheckHtml()}${amRubricHtml()}`;
}

/* ---- the all-reps cards: each card has its own period (latest month, a month, a quarter, YTD or a year) ---- */
const AM_PERIOD_KEY = 'cs-am-card-period';
function amPeriodOf(am) { try { return (JSON.parse(localStorage.getItem(AM_PERIOD_KEY) || '{}') || {})[am] || 'latest'; } catch (e) { return 'latest'; } }
function amSetPeriod(am, key) {
  try { const all = JSON.parse(localStorage.getItem(AM_PERIOD_KEY) || '{}') || {}; all[am] = key; localStorage.setItem(AM_PERIOD_KEY, JSON.stringify(all)); } catch (e) { /* private mode */ }
}
function amPeriodOptions(ms) {
  const yms = ms.map((m) => m.ym).sort().reverse();
  const qs = [...new Set(yms.map((ym) => `${ym.slice(0, 4)}-Q${Math.ceil(+ym.slice(5) / 3)}`))];
  const ys = [...new Set(yms.map((ym) => ym.slice(0, 4)))];
  const thisYear = String(new Date().getFullYear());
  return [['Quick', [['latest', 'Latest full month'], ...(ys.includes(thisYear) ? [['ytd', `Year to date (${thisYear})`]] : [])]],
    ['Quarters', qs.map((q) => ['q:' + q, q.replace(/(\d{4})-(Q\d)/, '$2 $1')])],
    ['Years', ys.map((y) => ['y:' + y, y])],
    ['Months', yms.map((ym) => ['m:' + ym, amYmLabel(ym)])]];
}
// The months a period covers. Quarters and years use full months; YTD includes the current month, except for
// NRR and GRR, which count full months only (Justin, 2026-12-08: see amYtdRow).
function amPeriodRows(ms, key) {
  const full = ms.filter((m) => m.source !== 'partial');
  const thisYear = String(new Date().getFullYear());
  if (key === 'latest') { const l = full.find((m) => m.total != null) || ms[0]; return l ? [l] : []; }
  if (key === 'ytd') return ms.filter((m) => m.ym.startsWith(thisYear)).map((m) => (m.source === 'partial' ? amYtdRow(m) : m));
  if (key.startsWith('m:')) return ms.filter((m) => m.ym === key.slice(2));
  if (key.startsWith('q:')) { const [y, q] = key.slice(2).split('-Q'); return full.filter((m) => m.ym.startsWith(y) && Math.ceil(+m.ym.slice(5) / 3) === +q); }
  if (key.startsWith('y:')) return full.filter((m) => m.ym.startsWith(key.slice(2)));
  return [];
}
// The current month inside YTD: NRR and GRR left out (they only make sense on full months), total from the rest.
function amYtdRow(m) {
  const scores = Object.assign({}, m.scores);
  AM_METRICS.forEach((x) => { if (/^(nrr|grr)/.test(x.key)) scores[x.key] = null; });
  const present = AM_METRICS.map((x) => scores[x.key]).filter((v) => v != null);
  return Object.assign({}, m, { scores, total: present.length ? present.reduce((a, b) => a + b, 0) / present.length : null });
}
function amCardInner(am) {
  const ms = amMonths(am);
  let key = amPeriodOf(am);
  const opts = amPeriodOptions(ms);
  if (!opts.some(([, list]) => list.some(([k]) => k === key))) key = 'latest';
  const rows = amPeriodRows(ms, key);
  const avg = (xs) => { const v = xs.filter((x) => x != null && !Number.isNaN(x)); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  const total = avg(rows.map((m) => m.total));
  const fam = (keys) => avg(rows.flatMap((m) => keys.map((k) => m.scores[k])));
  const parts = [['CSAT', fam(['csat'])], ['Onboarding', fam(['onb'])], ['NRR', fam(['nrr3', 'nrr6', 'nrr13'])], ['GRR', fam(['grr3', 'grr6', 'grr13'])]];
  const upsellRows = rows.filter((m) => m.upsell != null);
  const upsell = upsellRows.reduce((t, m) => t + m.upsell, 0);
  const lvl = scLevel(total);
  const year = key === 'ytd' ? String(new Date().getFullYear()) : key.startsWith('y:') ? key.slice(2) : null;
  const al = year ? amAnnualLevel(am, year) : null;
  const span = rows.length === 1 ? amYmLabel(rows[0].ym) + (rows[0].source === 'partial' ? ' (to date)' : '') : `${rows.length} months`;
  return `<span class="sc-rep-head"><span class="sc-rep-name">${esc(am)}</span>
      <select class="am-period" data-am-period="${esc(am)}" aria-label="Period for ${esc(am)}">${opts.filter(([, l]) => l.length).map(([g, list]) => `<optgroup label="${g}">${list.map(([k, l]) => `<option value="${esc(k)}"${k === key ? ' selected' : ''}>${esc(l)}</option>`).join('')}</optgroup>`).join('')}</select></span>
    <span class="sc-rep-total">${total == null ? '–' : total.toFixed(2)} <small class="am-sub">KPI score · ${esc(span)}</small></span>
    ${al ? (al.rated ? `<span class="sc-level l${al.level}">${year} level ${al.level} – ${AM_LEVEL_NAMES[al.level]}</span>` : `<span class="sc-level l${al.kpiLevel}">${year} KPIs: level ${al.kpiLevel} – ${AM_LEVEL_NAMES[al.kpiLevel]}</span>`)
      : lvl ? `<span class="sc-level l${lvl[0]}">${esc(lvl[1])}</span>` : '<span class="sc-level l3">No scores in this period</span>'}
    <span class="am-card-parts">${parts.map(([l, v]) => `<span><small>${l}</small>${v == null ? amChip(null) : `<span class="am-sc s${Math.round(v)}">${Number.isInteger(v) ? v : v.toFixed(1)}</span>`}</span>`).join('')}</span>
    <span class="am-sub">${upsellRows.length ? `Upsell ${fmtMoney(upsell)}` : 'Upsell –'}${al && !al.rated ? ' · competencies not rated yet' : ''}</span>`;
}

function renderAmCard(am) {
  const sheetLink = document.getElementById('scSheetLink');
  if (sheetLink) sheetLink.hidden = true;
  AMS.current = am;
  document.getElementById('scBack').hidden = false;
  document.getElementById('scTitle').textContent = am;
  document.getElementById('scSub').textContent = 'Account Manager scorecard · newest month first';
  const ms = amMonths(am);
  const head = `<tr><th class="txt">Month</th>${AM_METRICS.map((m) => `<th>${esc(m.label)}</th>`).join('')}<th>Total</th><th>Upsell MRR</th></tr>`;
  // Saved (Johnny's) months also show the dashboard's own calculation in parentheses; orange = a different score.
  const calcOf = (m, val, sc) => (m.source !== 'history' ? '' : `<small class="am-calc${sc ? ' am-diff' : ''}" title="The dashboard’s calculation from its own data">(${val})</small>`);
  const rows = ms.map((m) => {
    const lvl = scLevel(m.total);
    const c = m.source === 'history' ? amCalc(am, m.ym, true) : null;
    return `<tr class="${m.source}"><td class="txt">${esc(amYmLabel(m.ym))}${m.source === 'partial' ? ' <small>to date</small>' : m.source === 'calc' ? ' <small>calculated</small>' : ''}</td>
      ${AM_METRICS.map((x) => `<td><button type="button" class="am-v am-drill" data-ym="${m.ym}" data-k="${x.key}" title="${m.source === 'history' ? 'See the firms the dashboard finds for this saved number' : 'See the firms behind this number'}">${amFmt(x, m.values[x.key])}${m.adj && m.adj[x.key] ? `<sup class="am-adj" title="Internal $1.00 change taken out. Saved: ${amFmt(x, m.adj[x.key].value)}, score ${m.adj[x.key].score}">$1</sup>` : ''}</button>${m.was && m.was[x.key] ? `<small class="am-was" title="Value and score in the current saved history">was ${amFmt(x, m.was[x.key].value)} · ${m.was[x.key].score == null ? '–' : Math.round(m.was[x.key].score)}</small>` : ''}${c ? calcOf(m, amFmt(x, c.values[x.key]), (m.scores[x.key] ?? null) !== (c.scores[x.key] ?? null)) : ''}${amChip(m.scores[x.key])}</td>`).join('')}
      <td>${m.was && 'total' in m.was ? `<small class="am-was" title="Total in the current saved history">was ${m.was.total == null ? '–' : m.was.total.toFixed(2)}</small>` : ''}<b class="am-total"${m.adj && Object.keys(m.adj).length ? ` title="Saved total ${m.savedTotal == null ? '–' : m.savedTotal.toFixed(2)} before the internal $1.00 changes were taken out"` : ''}>${m.total == null ? '–' : m.total.toFixed(2)}</b>${c ? calcOf(m, c.total == null ? '–' : c.total.toFixed(2), false) : ''}${lvl ? `<span class="am-lvl l${lvl[0]}">${lvl[0]}</span>` : ''}</td>
      <td>${m.upsell == null ? '–' : `<button type="button" class="am-v am-drill" data-ym="${m.ym}" data-k="upsell" title="See the upgrades behind this number">${fmtMoney(m.upsell)}</button>`}${c ? calcOf(m, c.upsell == null ? '–' : fmtMoney(c.upsell), false) : ''}</td></tr>`;
  }).join('');
  const year = String(new Date().getFullYear());
  const lv = amAnnualLevel(am, year);
  document.getElementById('scBody').innerHTML = `
    ${amHistSwitchHtml()}
    ${amLevelHtml(lv, year)}
    <div class="am-chart-wrap"><canvas id="amChart" height="90"></canvas></div>
    <div class="table-wrap am-table-wrap"><table class="am-table"><thead>${head}</thead><tbody>${rows}</tbody></table></div>
    <p class="mrr-note">Each metric is scored 1–5 with the rubric below; the total is the average of the scores that have data. Months through October 2026 are the saved history (with its exclusions), with the dashboard’s own calculation for the same month in (parentheses), highlighted orange where it would give a different score. The internal $1.00 downgrades of September 2026 don’t count against anyone: saved numbers they lowered are corrected and marked $1 (hover to see the saved value); later months are calculated from the dashboard’s CSM and Implementation data, leaving out firms excluded on the dashboard. The current month is “to date”. Click any number to see the firms behind it${overridesUnlocked ? ' and exclude any that shouldn’t count' : ''}; for saved months the firms come from the dashboard’s own data, so they can differ a little from the saved number.</p>
    <section class="res-section"><div class="section-head"><h2>Competencies</h2><span class="rule"></span><span class="note">Rated each quarter · <a href="${AM_REVIEW_DOC}" target="_blank" rel="noopener">what each level means ↗</a></span></div>
      <div class="panel" id="amComps">${amCompsHtml(am, year)}</div></section>
    ${amRubricHtml(true)}`;
  const pts = ms.slice().reverse().filter((m) => m.total != null);
  if (window.Chart && pts.length) {
    if (AMS.chart) AMS.chart.destroy();
    AMS.chart = new Chart(document.getElementById('amChart'), {
      type: 'line',
      data: { labels: pts.map((m) => amYmLabel(m.ym)), datasets: [{ label: 'Total score', data: pts.map((m) => Math.round(m.total * 100) / 100), borderColor: '#3b82f6', backgroundColor: 'rgba(59,130,246,.12)', fill: true, tension: 0.3, pointRadius: 3 }] },
      options: { plugins: { legend: { display: false } }, scales: { y: { min: 1, max: 5, ticks: { stepSize: 1 } }, x: { ticks: { maxRotation: 0, autoSkip: true } } } },
    });
  }
}

/* ---- drill-in: the firms behind a calculated number (Exclude for managers in Manager mode) ---- */
// A saved-history month: the official number, and the firms Johnny's history left out of it.
function amSaved(am, ym) {
  const r = (AMS.hist || []).find((x) => x[0] === ym && x[1] === am);
  return r ? amFromHistory(r) : null;
}
function amHistExcluded(am, ym, key) {
  const type = key === 'csat' ? 'csat' : key === 'onb' ? 'onboarding' : 'cohort';
  const w = Number(String(key).replace(/\D/g, '')) || null;
  return (AMS.exclusions || []).filter((r) => r[0] === ym && r[1] === am && r[2] === type && (type !== 'cohort' || Number(r[3]) === w)).map((r) => String(r[4] || ''));
}
const amNameKey = (n) => String(n || '').toLowerCase().replace(/[^a-z0-9]/g, '');
function amSavedNote(am, ym, key, calcText, savedText) {
  const saved = amSaved(am, ym);
  if (!saved) return { sub: '', note: '', histX: new Set() };
  const names = amHistExcluded(am, ym, key);
  return {
    sub: `Saved: ${savedText} · from these firms: ${calcText} · `,
    histX: new Set(names.map(amNameKey)),
    note: `<p class="mrr-note">This month comes from the saved history (Johnny’s scorecard). The firm list is rebuilt from the dashboard’s data, which credits each firm to its current or latest AM, so it can differ a little from the saved number.${names.length ? ` The saved history left out: ${names.map(esc).join(', ')}.` : ''}</p>`,
  };
}

function amDrill(am, ym, key) {
  if (key === 'upsell') { csmWithEvents(() => amUpsellDrill(am, ym)); return; }
  const m = AM_METRICS.find((x) => x.key === key);
  const saved = amSaved(am, ym);
  let sv = saved ? amSavedNote(am, ym, key, '', amFmt(m, saved.values[key]) + (saved.adj[key] ? ` (${amFmt(m, saved.adj[key].value)} before the internal $1.00 change was taken out)` : "")) : { sub: '', note: '', histX: new Set() };
  const histOut = (name) => sv.histX.has(amNameKey(name));   // left out of the saved history: struck through, not counted
  const svSub = (calcText) => (saved ? amSavedNote(am, ym, key, calcText, amFmt(m, saved.values[key]) + (saved.adj[key] ? ` (${amFmt(m, saved.adj[key].value)} before the internal $1.00 change was taken out)` : "")).sub : '');
  const histTag = (name) => (sv.histX.has(amNameKey(name)) ? ' <span class="excl-tag" title="Left out of the saved history">Excluded in saved history</span>' : '');
  const head = `${am} — ${m.label}, ${amYmLabel(ym)}`;
  const excl = (id, name, area) => (overridesUnlocked ? `<td>${exclButton(id, name, area)}</td>` : '');
  const exclTh = overridesUnlocked ? '<th></th>' : '';
  const shortDate = (d) => { const t = new Date(/^\d{4}-\d{2}-\d{2}$/.test(String(d)) ? d + 'T12:00:00' : d); return Number.isNaN(t.getTime()) ? esc(d || '—') : t.toLocaleDateString([], { month: 'short', day: 'numeric' }); };
  let sub = '', body = '';
  if (key === 'csat' || key === 'onb') {
    const type = key === 'csat' ? 'csat' : 'closed';
    const rows = amEvents(am, ym).filter((e) => e.Type === type && toNumber(key === 'csat' ? e.Score : e.Days) > 0)
      .sort((a, b) => (amEvExcluded(a) - amEvExcluded(b)) || String(b.Date).localeCompare(String(a.Date)));
    const counted = rows.filter((e) => !amEvExcluded(e) && !histOut(e.Name));
    const nums = counted.map((e) => toNumber(key === 'csat' ? e.Score : e.Days));
    const avgV = nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length / (key === 'csat' ? 5 : 1) : null;
    sub = svSub(amFmt(m, avgV)) + (key === 'csat'
      ? `${counted.length} onboarding CSAT response${counted.length === 1 ? '' : 's'} · average ${amFmt(m, avgV)} (score ÷ 5)`
      : `${counted.length} onboarding${counted.length === 1 ? '' : 's'} finished · average ${amFmt(m, avgV)} days`);
    body = rows.length ? `<div class="table-wrap"><table class="drill-table mrr-table"><thead><tr><th>Firm</th><th>Date</th><th>${key === 'csat' ? 'Score' : 'Days'}</th>${key === 'csat' ? '<th>Comment</th>' : ''}${exclTh}</tr></thead><tbody>
      ${rows.map((e) => { const x = amEvExcluded(e); return `<tr${exclRow(x || sv.histX.has(amNameKey(e.Name)))}><td>${esc(e.Name || '—')}${x ? exclTag() : histTag(e.Name)}</td><td>${shortDate(e.Date)}</td>
        <td>${key === 'csat' ? `${esc(e.Score)} / 5` : esc(e.Days)}</td>${key === 'csat' ? `<td>${e.Comment ? `<span class="drill-comment">${esc(e.Comment)}</span>` : '<span class="muted">–</span>'}</td>` : ''}
        ${x ? (overridesUnlocked ? '<td></td>' : '') : excl(e.FirmId, e.Name, 'IM')}</tr>`; }).join('')}</tbody></table></div>`
      : `<div class="empty-note">No ${key === 'csat' ? 'onboarding CSAT responses' : 'finished onboardings'} for ${esc(am)} in ${esc(amYmLabel(ym))}.</div>`;
  } else {
    const w = Number(key.replace(/\D/g, ''));
    const all = amBook(am, ym, w);
    const { val, cohort } = all;
    const book = all.book.filter((f) => !histOut(f[0]));
    const xb = amBook(am, ym, w, true).book;
    const start = book.reduce((t, f) => t + f[3], 0);
    const nrr = start ? book.reduce((t, f) => t + val(f), 0) / start : null, grr = start ? book.reduce((t, f) => t + Math.min(val(f), f[3]), 0) / start : null;
    sub = svSub(amFmt(m, key.startsWith('nrr') ? nrr : grr)) + `${book.length} firm${book.length === 1 ? '' : 's'} whose first paid month was ${amYmLabel(cohort)} · NRR ${amFmt(m, nrr)} · GRR ${amFmt(m, grr)} · starting MRR ${fmtMoney(start)}`;
    book.push(...all.book.filter((f) => histOut(f[0])));   // listed (struck through) but not counted
    const list = book.map((f) => ({ f, x: false })).concat(xb.map((f) => ({ f, x: true })))
      .sort((a, b) => (a.x - b.x) || ((val(a.f) - a.f[3]) - (val(b.f) - b.f[3])));
    body = list.length ? `<div class="table-wrap"><table class="drill-table mrr-table"><thead><tr><th>Firm</th><th>Starting MRR</th><th>MRR at month ${w}</th><th>Change</th><th>Counts for GRR</th>${exclTh}</tr></thead><tbody>
      ${list.map(({ f, x }) => { const now = val(f), d = now - f[3]; return `<tr${exclRow(x || sv.histX.has(amNameKey(f[0])))}><td>${esc(f[0])}${now === 0 ? ' <span class="mrr-badge">cancelled</span>' : ''}${x ? exclTag() : histTag(f[0])}</td>
        <td>${fmtMoney(f[3])}</td><td>${fmtMoney(now)}</td><td><b class="${d >= 0 ? 'pos' : 'neg'}">${d >= 0 ? '+' : '−'}${fmtMoney(Math.abs(d))}</b></td><td>${fmtMoney(Math.min(now, f[3]))}</td>
        ${x ? (overridesUnlocked ? '<td></td>' : '') : excl(f[6], f[0], 'CSM')}</tr>`; }).join('')}</tbody></table></div>
      <p class="mrr-note">NRR = MRR at month ${w} ÷ starting MRR. GRR counts each firm at no more than it started with, so it only shows what was kept.</p>`
      : `<div class="empty-note">No firms in ${esc(am)}’s ${esc(amYmLabel(cohort))} cohort.</div>`;
  }
  MRR.drill = null;
  mrrModal(head, sub, body + sv.note + (overridesUnlocked ? '' : '<p class="mrr-note">Managers in Manager mode can exclude a firm from here.</p>'));
}

// Upsell MRR = the AM's upgrades and reactivations that month (same events as the CSM tab's account growth).
function amUpsellDrill(am, ym) {
  const rows = csmMonthRows(ym, am).rows.filter((e) => e.cat === 'u' || e.cat === 'r')
    .sort((a, b) => (!!a._excl - !!b._excl) || (b.amt - a.amt));
  const counted = rows.filter((e) => !e._excl);
  const total = counted.reduce((t, e) => t + e.amt, 0);
  const day = (d) => { const t = new Date(/^\d{4}-\d{2}-\d{2}$/.test(String(d)) ? d + 'T12:00:00' : d); return Number.isNaN(t.getTime()) ? esc(d || '—') : t.toLocaleDateString([], { month: 'short', day: 'numeric' }); };
  const saved = amSaved(am, ym);
  MRR.drill = null;
  mrrModal(`${am} — Upsell MRR, ${amYmLabel(ym)}`, `${saved && saved.upsell != null ? `Saved: ${fmtMoney(saved.upsell)} · from these firms: ${fmtMoney(total)} · ` : ''}${counted.length} upgrade${counted.length === 1 ? '' : 's'} and reactivation${counted.length === 1 ? '' : 's'} · ${fmtMoney(total)} added`,
    rows.length ? `<div class="table-wrap"><table class="drill-table mrr-table"><thead><tr><th>Firm</th><th>Date</th><th>Type</th><th>MRR added</th>${overridesUnlocked ? '<th></th>' : ''}</tr></thead><tbody>
      ${rows.map((e) => `<tr${exclRow(e._excl)}><td>${esc(e.company || '—')}${e._excl ? exclTag() : ''}</td><td>${day(e.date)}</td><td>${e.cat === 'r' ? 'Reactivated' : e.ai ? 'Upgrade (AI)' : 'Upgrade'}</td>
        <td><b class="pos">+${fmtMoney(e.amt)}</b></td>${overridesUnlocked ? `<td>${e._excl ? '' : exclButton(e.firm, e.company, 'CSM')}</td>` : ''}</tr>`).join('')}</tbody></table></div>`
      : `<div class="empty-note">No upgrades or reactivations for ${esc(am)} in ${esc(amYmLabel(ym))}.</div>`);
}

// After a firm is excluded from a scorecard drill: the CSM numbers rebuild, then the card redraws.
async function amAfterExclusion() {
  if (SC_TAB !== 'am' || !AMS.current) return;
  try { await (CSM.loading || Promise.resolve()); } catch (e) { /* keep the old numbers */ }
  if (AMS.current && SC_TAB === 'am') renderAmCard(AMS.current);
}

// Side-by-side for the last saved months, so the calculation can be trusted before it takes over.
function amCheckHtml() {
  const last = [...new Set((AMS.hist || []).map((r) => r[0]))].sort().slice(-2);
  if (!last.length || !CSM.data) return '';
  const rows = [];
  last.forEach((ym) => amNames().forEach((am) => {
    const h = (AMS.hist || []).filter((r) => r[0] === ym && r[1] === am).map(amFromHistory)[0];
    if (!h) return;
    const c = amCalc(am, ym);
    rows.push(`<tr><td class="txt">${esc(amYmLabel(ym))}</td><td class="txt">${esc(am)}</td>${AM_METRICS.map((m) => {
      const same = h.scores[m.key] == null && c.scores[m.key] == null ? true : h.scores[m.key] === c.scores[m.key];
      return `<td class="${same ? '' : 'am-diff'}">${amFmt(m, h.values[m.key])} → ${amFmt(m, c.values[m.key])}</td>`;
    }).join('')}<td>${h.total == null ? '–' : h.total.toFixed(2)} → ${c.total == null ? '–' : c.total.toFixed(2)}</td></tr>`);
  }));
  return `<details class="sc-former am-check"><summary>Check the calculation against the saved history (${last.map(amYmLabel).join(', ')})</summary>
    <p class="mrr-note">Saved value → what the dashboard calculates today. Highlighted cells score differently. Differences come from exclusions made in the old dashboard, later MRR corrections, or firms that changed AM.</p>
    <div class="table-wrap"><table class="am-table"><thead><tr><th class="txt">Month</th><th class="txt">AM</th>${AM_METRICS.map((m) => `<th>${esc(m.label)}</th>`).join('')}<th>Total</th></tr></thead><tbody>${rows.join('')}</tbody></table></div></details>`;
}

function amRubricHtml(open) {
  const r = [
    ['CSAT (avg ÷ 5)', '< 80%', '80% – < 88%', '88% – < 91%', '91% – < 95%', '≥ 95%'],
    ['Onboarding time (days)', '≥ 90', '80 – < 90', '70 – < 80', '60 – < 70', '< 60'],
    ['3-mo & 6-mo NRR', '< 95%', '95% – < 100%', '100%', '> 100% – < 105%', '≥ 105%'],
    ['13-mo NRR', '< 81%', '81% – < 93%', '93% – 100%', '> 100% – < 105%', '≥ 105%'],
    ['3-mo & 6-mo GRR', '< 94%', '94% – < 100%', '—', '—', '100%'],
    ['13-mo GRR', '< 75%', '75% – < 86%', '86% – < 94%', '94% – < 98%', '≥ 98%'],
  ];
  return `<details class="sc-rubric-wrap am-rubric"><summary>AM rubric</summary><div class="table-wrap"><table><thead><tr><th class="txt">Metric</th><th>1</th><th>2</th><th>3</th><th>4</th><th>5</th></tr></thead>
    <tbody>${r.map((x) => `<tr><td class="txt">${esc(x[0])}</td>${x.slice(1).map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
    <p class="mrr-note">Total = average of the sub-scores that have data; blank metrics are skipped. Levels: 4.5+ Excellent, 3.5+ Exceeds, 2.5+ Meets, 1.5+ Needs Improvement.</p></details>`;
}

/* ---- annual level: exactly the AM Annual Performance Scoring System doc ---- */
// The doc's 4 metrics are its rubric headings: CSAT, Onboarding Time, GRR, NRR. GRR and NRR each have a
// 3&6-month and a 13-month column, so a month's GRR (NRR) score is the average of its 3/6/13-month scores.
// "Reached target" (levels 1–2) = score 3+; "Target or Grace" (levels 3–5) also counts the band just below
// target (score 2+); "Exceeds benchmark" = score 4+. Metrics with no data that month aren't counted against
// the AM (3/4 = at least three-quarters of the metrics that have data; "all 4" = every metric with data).
// Year-end competencies = Q4 ratings (until Q4 is rated, each competency's latest quarter).
// Each level needs ALL its conditions; the AM gets the highest level fully met. Competencies rated Poor in
// 3+ quarters cap the level at 1; Needs Improvement or Poor in 3+ quarters caps it at 2.
function amFamilies(m) {
  const avg = (keys) => { const v = keys.map((k) => m.scores[k]).filter((x) => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  return [m.scores.csat, m.scores.onb, avg(['grr3', 'grr6', 'grr13']), avg(['nrr3', 'nrr6', 'nrr13'])].filter((x) => x != null);
}
function amAnnualLevel(am, year) {
  const months = amMonths(am).filter((m) => m.ym.startsWith(year) && m.source !== 'partial');
  const qOf = (ym) => `${ym.slice(0, 4)}-Q${Math.floor((+ym.slice(5) - 1) / 3) + 1}`;
  const compsIn = (q) => SC_COMPETENCIES.map((c) => { const r = amComp(am, q, c); return r ? r[3] : null; });
  let target = 0, targetGrace = 0, allGrace = 0, exceeds = 0;
  months.forEach((m) => {
    const f = amFamilies(m);
    if (f.length < 2) return;
    const need = Math.ceil(f.length * 0.75);
    if (f.filter((x) => x >= 3).length >= need) target++;
    if (f.filter((x) => x >= 2).length >= need) targetGrace++;
    if (f.every((x) => x >= 2)) allGrace++;
    const compEx = compsIn(qOf(m.ym)).filter((x) => x != null && x >= 4).length >= 4;
    if (f.every((x) => x >= 4) || compEx) exceeds++;
  });
  // Year-end competency ratings.
  const qs = [1, 2, 3, 4].map((q) => `${year}-Q${q}`);
  const yearEnd = SC_COMPETENCIES.map((c) => { for (let i = 3; i >= 0; i--) { const r = amComp(am, qs[i], c); if (r && r[3] != null) return r[3]; } return null; });
  const rated = yearEnd.filter((x) => x != null).length;
  const atLeast = (n) => yearEnd.filter((x) => x != null && x >= n).length;
  const quartersAt = (pred) => SC_COMPETENCIES.some((c) => qs.filter((q) => { const r = amComp(am, q, c); return r && r[3] != null && pred(r[3]); }).length >= 3);
  const poor3 = quartersAt((x) => x < 1.5), ni3 = quartersAt((x) => x < 2.5);
  const checks = {
    5: [[allGrace >= 10, `All 4 metrics at Target or Grace in 10+ months (${allGrace})`], [exceeds >= 7, `Exceeds benchmarks in 7+ months (${exceeds})`], [atLeast(5) >= 5, `Year-end: 5 of 6 competencies Excellent (${atLeast(5)})`]],
    4: [[targetGrace >= 10, `3/4 metrics at Target or Grace in 10+ months (${targetGrace})`], [exceeds >= 4, `Exceeds benchmarks in 4+ months (${exceeds})`], [atLeast(4) >= 5, `Year-end: 5 of 6 competencies Exceeds or better (${atLeast(4)})`]],
    3: [[targetGrace >= 7, `3/4 metrics at Target or Grace in 7+ months (${targetGrace})`], [atLeast(3) >= 4, `Year-end: 4 of 6 competencies Meets or better (${atLeast(3)})`]],
    2: [[target >= 4, `3/4 target metrics reached in 4+ months (${target})`]],
  };
  let level = 1, kpiLevel = 1;
  for (const L of [5, 4, 3, 2]) { if (checks[L].every((c) => c[0])) { level = L; break; } }
  // What the KPI conditions alone support (for before any competencies are rated).
  for (const L of [5, 4, 3, 2]) { if (checks[L].filter((c) => !/competenc/i.test(c[1])).every((c) => c[0])) { kpiLevel = L; break; } }
  if (poor3) level = 1; else if (ni3) level = Math.min(level, 2);
  return { level, kpiLevel, checks, months: months.length, target, targetGrace, allGrace, exceeds, rated, yearEnd, poor3, ni3 };
}
const AM_LEVEL_NAMES = { 1: 'Poor', 2: 'Needs Improvement', 3: 'Meets Expectations', 4: 'Exceeds Expectations', 5: 'Excellent' };
function amLevelHtml(lv, year) {
  const row = (L) => `<div class="am-lv-row${lv.level === L ? ' on' : ''}"><b>${L} – ${AM_LEVEL_NAMES[L]}</b>${(lv.checks[L] || []).map((c) => `<span class="${c[0] ? 'ok' : 'no'}">${c[0] ? '✓' : '○'} ${esc(c[1])}</span>`).join('')}</div>`;
  return `<div class="sc-summary am-annual">
      ${lv.rated ? `<div class="sc-total"><span class="lbl">${year} level so far</span><span class="val">${lv.level}</span><span class="sc-level l${lv.level}">${lv.level} – ${AM_LEVEL_NAMES[lv.level]}</span></div>`
        : `<div class="sc-total"><span class="lbl">${year} KPIs support</span><span class="val">${lv.kpiLevel}</span><span class="sc-level l${lv.kpiLevel}">${lv.kpiLevel} – ${AM_LEVEL_NAMES[lv.kpiLevel]}</span><span class="am-sub">Rate competencies below to set the level</span></div>`}
      <div class="sc-split"><span><b>${lv.months}</b> of 12 months scored</span><span><b>${lv.rated}</b> of 6 competencies rated</span></div>
    </div>
    <details class="am-lv"><summary>How this level is decided (AM annual review rules)</summary>
      ${[5, 4, 3, 2].map(row).join('')}
      <div class="am-lv-row${lv.level === 1 ? ' on' : ''}"><b>1 – Poor</b><span>Anything below level 2</span></div>
      ${lv.poor3 ? '<p class="loop-note">A competency was rated Poor in 3+ quarters, so the level is capped at 1.</p>' : lv.ni3 ? '<p class="loop-note">A competency was rated Needs Improvement or Poor in 3+ quarters, so the level is capped at 2.</p>' : ''}
      <p class="mrr-note">Annual rules: counts are months of ${year} so far, and the final level is set at year-end. Year-end competencies are the Q4 ratings (until then, each competency's latest quarter). The 4 metrics are CSAT, Onboarding Time, GRR (avg of 3/6/13-mo) and NRR (avg of 3/6/13-mo); “reached target” = score 3+, “Target or Grace” = 2+, “Exceeds” = 4+ (or 4 of 6 competencies at 4+ that quarter).</p>
    </details>`;
}

/* ---- competencies (quarterly) ---- */
function amQuarters(year) {
  const now = new Date(), curQ = Math.floor(now.getMonth() / 3) + 1;
  const last = String(now.getFullYear()) === year ? curQ : 4;
  return [1, 2, 3, 4].filter((q) => q <= last).map((q) => `${year}-Q${q}`);
}
function amComp(am, q, comp) { return (AMS.comps || []).find((r) => r[0] === am && r[1] === q && r[2] === comp) || null; }
function amCompAvg(am, year) {
  const v = (AMS.comps || []).filter((r) => r[0] === am && r[1].startsWith(year) && r[3] != null).map((r) => r[3]);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
}
function amCompsHtml(am, year) {
  const qs = amQuarters(year);
  const opts = (v) => ['', 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5].map((o) => `<option value="${o}"${String(o) === String(v == null ? '' : v) ? ' selected' : ''}>${o === '' ? '—' : o}</option>`).join('');
  const rows = SC_COMPETENCIES.map((c) => {
    const cells = qs.map((q) => {
      const r = amComp(am, q, c);
      const key = `${q}|${c}`;
      return `<td><span class="am-qcell"><select class="am-qsel" data-q="${q}" data-comp="${esc(c)}" aria-label="${esc(c)} ${q}">${opts(r ? r[3] : null)}</select>
        <button type="button" class="am-qnote${r && r[4] ? ' has' : ''}" data-q="${q}" data-comp="${esc(c)}" title="${esc(r && r[4] ? r[4] : 'Add a note')}">✎</button></span>
        ${AMS.noteOpen === key ? `<textarea class="am-qnote-edit" data-q="${q}" data-comp="${esc(c)}" rows="3" placeholder="Why this score…">${esc(r ? r[4] : '')}</textarea>` : ''}</td>`;
    }).join('');
    const sc = qs.map((q) => amComp(am, q, c)).filter((r) => r && r[3] != null).map((r) => r[3]);
    return `<tr><td class="txt am-cname">${esc(c)}</td>${cells}<td><b>${sc.length ? (sc.reduce((a, b) => a + b, 0) / sc.length).toFixed(2) : '–'}</b></td></tr>`;
  }).join('');
  return `<div class="table-wrap"><table class="am-table am-comps"><thead><tr><th class="txt">Competency</th>${qs.map((q) => `<th>${q.slice(5)}</th>`).join('')}<th>Avg</th></tr></thead><tbody>${rows}</tbody></table></div>
    <p class="mrr-note">Pick a 1–5 score for each competency each quarter (½ steps allowed); ✎ adds a note. <span class="am-saved" aria-live="polite"></span></p>`;
}
async function amCompSave(q, comp, field, value) {
  const flag = document.querySelector('#amComps .am-saved');
  if (flag) flag.textContent = 'Saving…';
  try {
    const res = await scCall({ action: 'amCompSet', am: AMS.current, quarter: q, competency: comp, [field]: value });
    AMS.comps = res.comps || AMS.comps;
    renderAmCard(AMS.current);
    const f2 = document.querySelector('#amComps .am-saved');
    if (f2) f2.textContent = 'Saved ✓';
  } catch (e) {
    if (isSessionError(e)) showSessionBanner(true);
    if (flag) flag.textContent = 'Couldn’t save: ' + e.message;
  }
}

function setScTab(tab) {
  SC_TAB = tab;
  try { localStorage.setItem('cs-sc-tab', tab); } catch (e) { /* private mode */ }
  document.querySelectorAll('[data-sc-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.scTab === tab)));
  const link = document.getElementById('scSheetLink');
  if (link) link.hidden = tab === 'am';
  if (tab === 'am') renderAmList(); else if (SC.loaded) renderScorecardList(); else loadScorecards();
}

function setupAmScorecards() {
  document.getElementById('scRefresh')?.addEventListener('click', () => {
    if (SC_TAB !== 'am') return;
    AMS.hist = null;
    amLoad(true).then(() => (AMS.current ? renderAmCard(AMS.current) : renderAmList())).catch(() => {});
  });
  document.querySelectorAll('[data-sc-tab]').forEach((b) => b.addEventListener('click', () => setScTab(b.dataset.scTab)));
  document.querySelectorAll('[data-sc-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.scTab === SC_TAB)));
  const body = document.getElementById('scBody');
  body.addEventListener('change', (e) => {
    const sel = e.target.closest('.am-qsel');
    if (sel) amCompSave(sel.dataset.q, sel.dataset.comp, 'score', sel.value);
  });
  body.addEventListener('focusout', (e) => {
    const t = e.target.closest('.am-qnote-edit');
    if (!t) return;
    const r = amComp(AMS.current, t.dataset.q, t.dataset.comp);
    AMS.noteOpen = null;
    if ((r ? r[4] : '') === t.value) { renderAmCard(AMS.current); return; }
    amCompSave(t.dataset.q, t.dataset.comp, 'note', t.value);
  });
  body.addEventListener('click', (e) => {
    const hs = e.target.closest('[data-am-hist]');
    if (hs) {
      amUseHist(hs.dataset.amHist);
      try { localStorage.setItem(AM_HIST_KEY, AM_HIST_MODE); } catch (err) { /* private mode */ }
      if (AMS.current) renderAmCard(AMS.current); else renderAmList();
      return;
    }
    const dr = e.target.closest('.am-drill');
    if (dr && AMS.current) { amDrill(AMS.current, dr.dataset.ym, dr.dataset.k); return; }
    const nb = e.target.closest('.am-qnote');
    if (nb) {
      const key = `${nb.dataset.q}|${nb.dataset.comp}`;
      AMS.noteOpen = AMS.noteOpen === key ? null : key;
      renderAmCard(AMS.current);
      document.querySelector('.am-qnote-edit')?.focus();
    }
  });
  const openCard = (card) => { renderAmCard(card.dataset.am); window.scrollTo({ top: document.getElementById('view-scorecards').offsetTop - 70 }); };
  document.getElementById('scBody').addEventListener('click', (e) => {
    if (e.target.closest('.am-period')) { e.stopPropagation(); return; }   // picking a period doesn't open the card
    const card = e.target.closest('.am-rep');
    if (card) { e.stopPropagation(); openCard(card); }
  }, true);
  document.getElementById('scBody').addEventListener('change', (e) => {
    const sel = e.target.closest('.am-period');
    if (!sel) return;
    amSetPeriod(sel.dataset.amPeriod, sel.value);
    const card = sel.closest('.am-card');
    card.innerHTML = amCardInner(sel.dataset.amPeriod);
    card.querySelector('.am-period')?.focus();
  });
  document.getElementById('scBody').addEventListener('keydown', (e) => {
    const card = e.target.closest('.am-card');
    if (card && e.target === card && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openCard(card); }
  });
}
