/* ==========================================================================
   CSM tab ▸ This week (Johnny's CSM Dashboard Build Spec, Dec 2026)
   Tells each CSM who to contact this week and why. Five lists, each account in exactly one
   (Renewals → At risk → AI at risk → AI upsells → Potential promoters; the rest show as tags),
   a "This week" queue (~25 rows, resets Monday), Done / Snooze (7 days), call rhythm, a data
   cleanup panel and a manager view.

   Data: shown only when a source is plugged in, so the live dashboard is unchanged until then.
     window.CSMA_SOURCE = async () => ({ asOf, bands, accounts: [Account…] })
   Account (fields a source can't fill are simply left out; rules that need them don't fire):
     id, name, csm, mrr, sfUrl, czUrl, agency (bool), onboardingStatus, onboardingSince (date the status was set),
     goLive (Onboarding Completed Date), firstSubStart, renewalDate, subStatus ('active'|'non_renewing'|'paused'|'delinquent'|'cancelled'),
     cancelRequested, health ('good'|'okay'|'bad'), renewalCallBooked, lastContact, nextMeeting,
     loginDaysPerWeek (avg workdays logged in, of 5, over 30 days), leadsPerMonth, leadsPrior3mo,
     nps, npsDate, csat, csatDate, ticketsRecent (30 days), ticketsNormal (avg per 30 days),
     merlinCustomer, merlinUsagePct (of monthly credits, 30 days), merlinUsageChange (% vs prior 30 days),
     merlinAddonNonRenewing, aiTickets60, merlinBoughtDate, setupCallDate,
     demoOutcome, demoDate, qualifyInterest, productsInterested, lastAdvocacyAsk, optedTwiceYear
   Done / Snooze: window.CSMA_STORE = { load: async () => ({ [id]: {status, sig, at, until, note, by} }), save: async (id, rec) }
   (defaults to this browser's storage; the spec's Salesforce fields can plug in here once decided).
   ========================================================================== */
const CSMA = { data: null, loading: null, error: '', store: {}, open: {}, noteFor: null, toast: '', qPage: 0 };
const CSMA_QUEUE_PAGE = 10;
const CSMA_LISTS = [
  { key: 'renew', label: 'Renewals', icon: '🔁', goal: 'Keep accounts through renewal, especially the first one.' },
  { key: 'risk', label: 'At risk', icon: '⚠️', goal: 'Catch accounts sliding toward churn before they ask to cancel.' },
  { key: 'airisk', label: 'AI at risk', icon: '🤖', goal: 'Protect Merlin revenue so AI add-ons never become the reason a firm leaves.' },
  { key: 'upsell', label: 'AI upsells', icon: '✨', goal: 'Convert eligible accounts to Merlin inside the upsell window.' },
  { key: 'promo', label: 'Potential promoters', icon: '⭐', goal: 'Turn happy firms into reviews, referrals, case studies and Advisory Board members.' },
];
const CSMA_SNOOZE_DAYS = 7;
const CSMA_QUEUE_CAP = 25;
const CSMA_KEY = 'cs-csma-actions';

/* ---------- dates ---------- */
const csmaToday = () => new Date(new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' }) + 'T12:00:00');
const csmaD = (s) => (s ? new Date(String(s).slice(0, 10) + 'T12:00:00') : null);
const csmaDays = (a, b) => Math.round((b - a) / 864e5);
const csmaAgo = (s) => (s ? csmaDays(csmaD(s), csmaToday()) : null);
const csmaUntil = (s) => (s ? csmaDays(csmaToday(), csmaD(s)) : null);
const csmaDay = (s) => { const d = csmaD(s); return d ? d.toLocaleDateString([], { month: 'short', day: 'numeric', year: d.getFullYear() !== csmaToday().getFullYear() ? 'numeric' : undefined }) : '—'; };
const csmaAddDays = (s, n) => { const d = csmaD(s); if (!d) return null; d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
function csmaMonday() { const d = csmaToday(); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d.toISOString().slice(0, 10); }
const csmaSunday = () => csmaAddDays(csmaMonday(), 6);
const csmaMonths = (days) => (days >= 60 ? `${Math.round(days / 30)} months` : `${days} days`);

/* ---------- call rhythm ---------- */
function csmaRhythm(a) {
  if (/^(pre-kickoff|open)$/i.test(a.onboardingStatus || '')) return { key: 'onb', label: 'Finishing onboarding', due: null };
  const live = csmaAgo(a.goLive);
  const last = a.lastContact || a.goLive;
  if (live != null && live < 90) return { key: 'new', label: 'New: every 2 weeks', due: csmaAddDays(last, 14) };
  if (live != null && live < 365) return { key: 'y1', label: 'Year 1: every quarter', due: csmaAddDays(last, 90) };
  if ((a.mrr || 0) >= 750 && a.optedTwiceYear) return { key: 'twice', label: 'Twice a year', due: csmaAddDays(last, 180) };
  return { key: 'none', label: 'No standing meeting', due: null };
}

/* ---------- list rules: each returns { why: [...], reasons: [...codes], extra } or null ---------- */
function csmaRenew(a) {
  const left = csmaUntil(a.renewalDate);
  const soon = left != null && left >= 0 && left <= 90;
  const nonRenew = a.subStatus === 'non_renewing';
  if (!soon && !nonRenew && !a.cancelRequested) return null;
  const first = a.firstSubStart ? (() => { const m = csmaAgo(a.firstSubStart) / 30.4; return m >= 9 && m <= 12.5; })() : false;
  const why = [];
  if (soon) why.push(`Renews ${csmaDay(a.renewalDate)} (${left} day${left === 1 ? '' : 's'})`);
  if (first) why.push('first renewal');
  if (nonRenew) why.push('set to Non-Renewing');
  if (a.cancelRequested) why.push('cancellation requested');
  const lc = csmaAgo(a.lastContact);
  if (lc == null || lc > 60) why.push(lc == null ? 'no call on record' : `no call in ${csmaMonths(lc)}`);
  return { why, reasons: ['renew', nonRenew && 'nonrenew', a.cancelRequested && 'cancel'].filter(Boolean), hot: nonRenew || a.cancelRequested,
    next: nonRenew || a.cancelRequested ? 'Save call this week.' : 'Book a renewal check-in. Show proof of value.',
    sort: [nonRenew || a.cancelRequested ? 0 : 1, left == null ? 999 : left], extra: { left, first } };
}
function csmaRisk(a) {
  const t = [];
  if (a.loginDaysPerWeek != null && a.loginDaysPerWeek < 4) t.push(['logins', `logged in ${a.loginDaysPerWeek.toFixed(1)} of 5 workdays`]);
  if (a.leadsPerMonth != null && a.leadsPrior3mo > 0 && a.leadsPerMonth <= a.leadsPrior3mo * 0.7) t.push(['leads', `leads down ${Math.round((1 - a.leadsPerMonth / a.leadsPrior3mo) * 100)}% (${a.leadsPerMonth}/mo vs ${Math.round(a.leadsPrior3mo)})`]);
  if (a.nps != null && a.nps <= 6 && csmaAgo(a.npsDate) != null && csmaAgo(a.npsDate) <= 183) t.push(['nps', `NPS ${a.nps} on ${csmaDay(a.npsDate)}`]);
  if (a.csat != null && a.csat <= 6 && csmaAgo(a.csatDate) != null && csmaAgo(a.csatDate) <= 183) t.push(['csat', `CSAT ${a.csat} on ${csmaDay(a.csatDate)}`]);
  if (a.subStatus === 'paused' || a.subStatus === 'delinquent') t.push(['billing', a.subStatus === 'paused' ? 'paused in Chargebee' : 'delinquent in Chargebee']);
  if (/never engaged/i.test(a.onboardingStatus || '')) t.push(['never', 'onboarding closed as Never Engaged']);
  const lc = csmaAgo(a.lastContact);
  if (a.goLive && (lc == null || lc >= 180)) t.push(['silent', lc == null ? 'no contact on record' : `no contact in ${csmaMonths(lc)}`]);
  if (a.ticketsNormal > 0 && a.ticketsRecent >= a.ticketsNormal * 2 && a.ticketsRecent >= 3) t.push(['tickets', `${a.ticketsRecent} support conversations in 30 days (usually ${Math.round(a.ticketsNormal)})`]);
  if (!t.length) return null;
  return { why: t.map((x) => x[1]), reasons: t.map((x) => x[0]), next: t[0][0] === 'billing' ? 'Check billing with the firm, then book a call.' : 'Call this week: find out what changed.',
    sort: [-t.length, -(a.mrr || 0)], extra: { score: t.length, top: t[0][1] } };
}
function csmaAiRisk(a) {
  if (!a.merlinCustomer) return null;
  const t = [];
  if (a.merlinAddonNonRenewing) t.push(['nonrenew', 'Merlin add-on set to Non-Renewing']);
  if (a.merlinUsagePct === 0) t.push(['zero', 'no Merlin credits used in 30 days']);
  else if (a.merlinUsageChange != null && a.merlinUsageChange <= -50) t.push(['drop', `Merlin usage down ${Math.abs(Math.round(a.merlinUsageChange))}% vs the prior 30 days`]);
  if (a.aiTickets60 > 0) t.push(['frustration', `${a.aiTickets60} AI-frustration ticket${a.aiTickets60 === 1 ? '' : 's'} in 60 days`]);
  const bought = csmaAgo(a.merlinBoughtDate);
  if (bought != null && bought >= 30 && !a.setupCallDate) t.push(['nosetup', `bought Merlin ${bought} days ago, no setup call`]);
  if (!t.length) return null;
  return { why: t.map((x) => x[1]), reasons: t.map((x) => x[0]), next: t.some((x) => x[0] === 'nosetup') ? 'Book the Merlin setup call.' : 'Merlin check-in: what’s getting in the way?',
    sort: [a.merlinAddonNonRenewing ? 0 : 1, a.merlinUsageChange == null ? 0 : a.merlinUsageChange], extra: {} };
}
function csmaUpsell(a) {
  if (a.merlinCustomer) return null;
  const notInt = /not interested/i.test(a.demoOutcome || '') && csmaAgo(a.demoDate) != null && csmaAgo(a.demoDate) <= 90;
  if (notInt) return null;
  const live = csmaAgo(a.goLive);
  const windowLeft = live != null && live <= 182 ? 182 - live : null;
  const t = [];
  if (windowLeft != null) t.push(['window', `${windowLeft} days left in the upsell window`]);
  if ((a.leadsPerMonth || 0) >= 50) t.push(['icp', `${a.leadsPerMonth} leads a month`]);
  const interested = /interested: send quote/i.test(a.demoOutcome || '');
  if (interested) t.push(['quote', 'demo outcome: send quote']);
  else if (a.qualifyInterest) t.push(['interest', 'interested in QualifyAI']);
  if (a.productsInterested) t.push(['products', `interested in ${a.productsInterested}`]);
  if (!t.length) return null;
  return { why: t.map((x) => x[1]), reasons: t.map((x) => x[0]), next: interested ? 'Send quote follow-up.' : 'Book an AI demo.',
    sort: [windowLeft == null ? 999 : windowLeft, -(a.leadsPerMonth || 0)], extra: { windowLeft } };
}
function csmaPromo(a) {
  const npsOk = a.nps >= 9 && csmaAgo(a.npsDate) != null && csmaAgo(a.npsDate) <= 365;
  if (!npsOk && a.health !== 'good') return null;
  const asked = csmaAgo(a.lastAdvocacyAsk);
  if (asked != null && asked < 90) return null;
  const tenureY = a.firstSubStart ? csmaAgo(a.firstSubStart) / 365 : 0;
  const ask = a.nps === 10 && tenureY >= 2 ? 'Case study or Advisory Board' : npsOk ? 'Review' : (a.leadsPerMonth || 0) >= 50 ? 'Referral' : 'Review';
  return { why: [npsOk ? `NPS ${a.nps} on ${csmaDay(a.npsDate)}` : 'healthy account', tenureY >= 1 ? `customer ${tenureY.toFixed(1)} years` : ''].filter(Boolean),
    reasons: [npsOk ? 'nps' : 'healthy'], next: `Ask for a ${ask.toLowerCase()}.`, sort: [-(a.nps || 0), -(a.mrr || 0)], extra: { ask, tenureY } };
}
const CSMA_RULES = { renew: csmaRenew, risk: csmaRisk, airisk: csmaAiRisk, upsell: csmaUpsell, promo: csmaPromo };

// Every account goes to the first list it qualifies for; other lists show as tags. Done/Snooze apply per row.
function csmaBuild(accounts) {
  const out = { lists: {}, all: [] };
  CSMA_LISTS.forEach((l) => { out.lists[l.key] = []; });
  accounts.forEach((a) => {
    const hits = {};
    CSMA_LISTS.forEach((l) => { const h = CSMA_RULES[l.key](a); if (h) hits[l.key] = h; });
    if (hits.promo && Object.keys(hits).length > 1) delete hits.promo;   // promoters: no trigger from any list above
    const keys = CSMA_LISTS.map((l) => l.key).filter((k) => hits[k]);
    const rhythm = csmaRhythm(a);
    const overdue = rhythm.due && rhythm.due < csmaToday().toISOString().slice(0, 10) && !/^(pre-kickoff|open)$/i.test(a.onboardingStatus || '');
    const row = { a, rhythm, overdue, list: keys[0] || null, hit: keys[0] ? hits[keys[0]] : null, tags: keys.slice(1), hits };
    if (row.list) {
      row.sig = row.list + ':' + row.hit.reasons.join(',');
      row.state = csmaState(row);
      out.lists[row.list].push(row);
    }
    out.all.push(row);
  });
  Object.values(out.lists).forEach((rows) => rows.sort((x, y) => { for (let i = 0; i < 2; i++) { if (x.hit.sort[i] !== y.hit.sort[i]) return x.hit.sort[i] - y.hit.sort[i]; } return (y.a.mrr || 0) - (x.a.mrr || 0); }));
  return out;
}
// Done hides a row until its trigger changes; Snooze hides it for 7 days. Done this week stays visible in the queue, struck through.
function csmaState(row) {
  const r = CSMA.store[row.a.id];
  if (!r) return 'open';
  if (r.status === 'snoozed' && r.until && r.until >= csmaToday().toISOString().slice(0, 10)) return 'snoozed';
  if (r.status === 'done' && r.sig === row.sig) return 'done';
  return 'open';
}
const csmaHandledThisWeek = (row) => { const r = CSMA.store[row.a.id]; return r && (r.status === 'done' || r.status === 'snoozed') && String(r.at || '') >= csmaMonday(); };

/* ---------- This week queue ---------- */
function csmaQueue(built) {
  const today = csmaToday().toISOString().slice(0, 10), sunday = csmaSunday();
  const pick = new Map();
  const add = (row, why) => { if (row && row.list && !pick.has(row.a.id)) pick.set(row.a.id, Object.assign({ qwhy: why }, row)); };
  built.all.filter((r) => r.rhythm.due && r.rhythm.due <= sunday).forEach((r) => add(r.list ? r : Object.assign({}, r, { list: 'call', hit: { why: [r.rhythm.due < today ? `call overdue since ${csmaDay(r.rhythm.due)}` : `call due ${csmaDay(r.rhythm.due)}`], reasons: ['call'], next: 'Book the next call.', sort: [0, 0] }, sig: 'call:' + r.rhythm.due, state: 'open' }), 'Call due'));
  built.lists.renew.filter((r) => r.hit.hot || (r.hit.extra.left != null && r.hit.extra.left <= 30)).forEach((r) => add(r, 'Renewal'));
  ['risk', 'airisk', 'upsell'].forEach((k) => built.lists[k].filter((r) => r.state !== 'snoozed').slice(0, 5).forEach((r) => add(r, CSMA_LISTS.find((l) => l.key === k).label)));
  built.lists.promo.filter((r) => r.state !== 'snoozed').slice(0, 3).forEach((r) => add(r, 'Promoter'));
  const order = ['call', 'renew', 'risk', 'airisk', 'upsell', 'promo'];
  const rows = [...pick.values()].filter((r) => r.state !== 'snoozed' && (r.state !== 'done' || csmaHandledThisWeek(r)))
    .sort((x, y) => (order.indexOf(x.qwhy === 'Call due' ? 'call' : x.list) - order.indexOf(y.qwhy === 'Call due' ? 'call' : y.list)) || String(x.rhythm.due || '9').localeCompare(String(y.rhythm.due || '9')));
  return rows.slice(0, CSMA_QUEUE_CAP);
}

/* ---------- data cleanup ---------- */
function csmaExpectedCsm(a, bands) {
  if (a.agency) return 'Kennedy Wickham';
  const m = a.mrr || 0, b = bands || { top: 850, mid: 550, min: 400 };
  if (m <= b.min) return 'Support';
  return m >= b.top ? 'Elliott Jones' : m >= b.mid ? 'Julio Ortiz' : 'Jessie Hobbs';
}
function csmaCleanup(accounts, bands) {
  const out = [];
  accounts.forEach((a) => {
    const want = csmaExpectedCsm(a, bands);
    if (!a.csm) out.push([a, 'Customer Success Manager is blank', `Set to ${want}`]);
    else if (want !== 'Support' && a.csm !== want && !a.agency) out.push([a, `CSM ${a.csm} doesn’t match the MRR band`, `Band says ${want}`]);
    const since = csmaAgo(a.onboardingSince);
    if (/^(pre-kickoff|open)$/i.test(a.onboardingStatus || '') && since != null && since >= 90) out.push([a, `Onboarding status ${a.onboardingStatus} for ${since} days`, 'Close or update the onboarding']);
    if (a.goLive && !a.lastContact) out.push([a, 'No meeting date on record', 'Log the last call']);
    if (a.agency && (!(a.mrr > 0) || a.subStatus === 'cancelled')) out.push([a, 'Agency firm with $0 MRR or no active subscription', 'Check the agency record']);
    if (a.npsDate && csmaAgo(a.npsDate) > 365) out.push([a, `NPS is from ${csmaDay(a.npsDate)}`, 'Due for a new NPS']);
  });
  return out;
}

/* ---------- loading ---------- */
async function loadCsmActions(force) {
  if (typeof window.CSMA_SOURCE !== 'function') return null;
  if (CSMA.loading && !force) return CSMA.loading;
  CSMA.loading = (async () => {
    try {
      const [d, st] = await Promise.all([window.CSMA_SOURCE(), csmaStore().load()]);
      CSMA.data = d; CSMA.store = st || {}; CSMA.error = '';
    } catch (e) { CSMA.error = e.message || String(e); }
    const host = document.getElementById('csmActions');
    if (host) host.innerHTML = csmActionsHtml();
  })();
  return CSMA.loading;
}
// Where Done / Snooze / notes live: a plugged-in store (Salesforce fields, Supabase…) or this browser.
const csmaLocal = () => { try { return JSON.parse(localStorage.getItem(CSMA_KEY) || '{}') || {}; } catch (e) { return {}; } };
const CSMA_LOCAL_STORE = {
  load: async () => csmaLocal(),
  save: async (id, rec) => { const all = csmaLocal(); if (rec) all[id] = rec; else delete all[id]; try { localStorage.setItem(CSMA_KEY, JSON.stringify(all)); } catch (e) { /* private mode */ } },
};
const csmaStore = () => window.CSMA_STORE || CSMA_LOCAL_STORE;

/* ---------- render ---------- */
function csmActionsHtml() {
  if (typeof window.CSMA_SOURCE !== 'function') return '';
  if (!CSMA.data) return CSMA.error ? `<div class="error-banner">Couldn’t load This week: ${esc(CSMA.error)}</div>` : '<div class="res-loading">Building this week’s lists…</div>';
  const rep = CSM.rep && CSM.rep !== CSM_NONE ? CSM.rep : null;
  const accounts = (CSMA.data.accounts || []).filter((a) => !rep || a.csm === rep);
  const built = csmaBuild(accounts);
  const queue = csmaQueue(built);
  const mrr = accounts.reduce((t, a) => t + (a.mrr || 0), 0);
  const cleanup = csmaCleanup(accounts, CSMA.data.bands);
  const openOf = (k) => built.lists[k].filter((r) => r.state === 'open').length;
  const handledOf = (k) => built.lists[k].filter(csmaHandledThisWeek).length;
  const cards = CSMA_LISTS.map((l) => `<button type="button" class="csma-card" data-csma-goto="${l.key}"><span>${l.icon} ${l.label}</span><b>${openOf(l.key)}</b><small>${handledOf(l.key)} handled this week</small></button>`).join('')
    + `<button type="button" class="csma-card cleanup" data-csma-goto="cleanup"><span>🧹 Data cleanup</span><b>${cleanup.length}</b><small>records to fix in Salesforce</small></button>`;
  const qDone = queue.filter((r) => r.state === 'done' || csmaHandledThisWeek(r)).length;
  const manager = !rep && isManager() ? csmaManagerHtml(CSMA.data.accounts || []) : '';
  return `<section class="csma">
    <div class="csma-head"><div><div class="loop-eyebrow">This week · ${esc(new Date(csmaMonday() + 'T12:00:00').toLocaleDateString([], { month: 'short', day: 'numeric' }))}–${esc(csmaDay(csmaSunday()))}</div>
      <h3>${rep ? esc(rep) : 'Whole team'} <small>${accounts.length.toLocaleString()} accounts · ${mrrMoney(mrr)} MRR</small></h3></div>
      <button type="button" class="loop-btn" data-csma-refresh>↻ Refresh</button></div>
    <div class="csma-cards">${cards}</div>
    ${manager}
    <details class="csma-sec" open><summary><b>📋 This week</b> <span class="muted">${queue.length} to do · ${qDone} done</span></summary>
      ${queue.length ? (() => {
        const pages = Math.ceil(queue.length / CSMA_QUEUE_PAGE);
        CSMA.qPage = Math.min(CSMA.qPage, pages - 1);
        const from = CSMA.qPage * CSMA_QUEUE_PAGE;
        return csmaTable(queue.slice(from, from + CSMA_QUEUE_PAGE), 'queue') + (pages > 1 ? `<div class="csma-pager">
          <button type="button" class="mgr-btn" data-csma-page="-1" ${CSMA.qPage ? '' : 'disabled'}>‹ Prev</button>
          <span>${from + 1}–${Math.min(queue.length, from + CSMA_QUEUE_PAGE)} of ${queue.length}</span>
          <button type="button" class="mgr-btn" data-csma-page="1" ${CSMA.qPage < pages - 1 ? '' : 'disabled'}>Next ›</button></div>` : '');
      })() : '<div class="empty-note">Nothing due this week. 🎉</div>'}
      <p class="mrr-note">Calls due under each account’s call rhythm, every Non-Renewing account and renewal in the next 30 days, the top 5 At risk, AI at risk and AI upsells, and the top 3 promoters. Capped at ${CSMA_QUEUE_CAP}; resets each Monday. Done rows stay struck through until then.</p></details>
    ${CSMA_LISTS.map((l) => { const rows = built.lists[l.key].filter((r) => r.state !== 'snoozed' && r.state !== 'done'); const hidden = built.lists[l.key].length - rows.length;
      return `<details class="csma-sec" id="csma-${l.key}" ${CSMA.open[l.key] ? 'open' : ''} data-csma-sec="${l.key}"><summary><b>${l.icon} ${l.label}</b> <span class="muted">${rows.length}${hidden ? ` · ${hidden} done or snoozed` : ''}</span></summary>
        <p class="csma-goal">${esc(l.goal)}</p>${rows.length ? csmaTable(rows, l.key) : '<div class="empty-note">No accounts in this list.</div>'}</details>`; }).join('')}
    <details class="csma-sec" id="csma-cleanup" ${CSMA.open.cleanup ? 'open' : ''} data-csma-sec="cleanup"><summary><b>🧹 Data cleanup</b> <span class="muted">${cleanup.length}</span></summary>
      ${cleanup.length ? `<div class="table-wrap"><table class="drill-table mrr-table csma-table"><thead><tr><th>Account</th><th>CSM</th><th>Problem</th><th>Fix</th></tr></thead><tbody>
        ${cleanup.map(([a, p, f]) => `<tr><td>${csmaAcct(a)}</td><td>${esc(a.csm || '—')}</td><td>${esc(p)}</td><td>${esc(f)}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty-note">Nothing to clean up.</div>'}</details>
    ${CSMA.toast ? `<div class="csma-toast">${esc(CSMA.toast)}</div>` : ''}
  </section>`;
}
const csmaAcct = (a) => `<button type="button" class="csma-acct" data-csma-firm="${esc(a.id)}">${esc(a.name)}</button>${a.sfUrl ? ` <a class="csma-ext" href="${esc(a.sfUrl)}" target="_blank" rel="noopener" title="Open in Salesforce">SF↗</a>` : ''}`;
const CSMA_TAG = { renew: 'Renewal', risk: 'At risk', airisk: 'AI at risk', upsell: 'AI upsell', promo: 'Promoter' };
function csmaTable(rows, key) {
  const extraHead = { renew: ['Renews', 'Days', '1st', 'Health', 'Call booked'], risk: ['Risk', 'Top reason'], airisk: ['Merlin usage'], upsell: ['Window', 'Leads/mo', 'Demo'], promo: ['NPS', 'Tenure', 'Suggested ask'] }[key] || [];
  const extra = (r) => {
    const a = r.a, x = r.hit.extra || {};
    if (key === 'renew') return [csmaDay(a.renewalDate), x.left == null ? '—' : x.left, x.first ? 'Yes' : 'No', a.health ? `<span class="csm-pill h-${a.health}">${a.health}</span>` : '—', a.renewalCallBooked ? '✓' : '—'];
    if (key === 'risk') return [`<b>${x.score}</b>`, esc(x.top)];
    if (key === 'airisk') return [a.merlinUsagePct == null ? '—' : `${a.merlinUsagePct}%${a.merlinUsageChange != null ? ` <small class="${a.merlinUsageChange < 0 ? 'neg' : 'pos'}">${a.merlinUsageChange > 0 ? '+' : ''}${Math.round(a.merlinUsageChange)}%</small>` : ''}`];
    if (key === 'upsell') return [x.windowLeft == null ? '—' : `${x.windowLeft} days`, a.leadsPerMonth ?? '—', esc(a.demoOutcome || '—')];
    if (key === 'promo') return [a.nps ?? '—', x.tenureY ? `${x.tenureY.toFixed(1)} yrs` : '—', esc(x.ask)];
    return [];
  };
  return `<div class="table-wrap"><table class="drill-table mrr-table csma-table"><thead><tr><th>Account</th><th>MRR</th>${key === 'queue' ? '<th>List</th>' : ''}<th>Why it’s here</th><th>Next step</th>${extraHead.map((h) => `<th>${h}</th>`).join('')}<th>Call rhythm</th><th>Last contact</th><th>Tags</th><th></th></tr></thead><tbody>
    ${rows.map((r) => { const done = r.state === 'done' || (key === 'queue' && csmaHandledThisWeek(r)); const st = CSMA.store[r.a.id] || {};
      return `<tr class="${done ? 'csma-done' : ''}"><td>${csmaAcct(r.a)}${st.note ? ` <span class="csma-note" title="${esc(st.note)}">📝</span>` : ''}</td><td>${mrrMoney(r.a.mrr || 0)}</td>
        ${key === 'queue' ? `<td><span class="csma-list">${esc(r.qwhy)}</span></td>` : ''}
        <td class="csma-why">${esc(r.hit.why.join(' · '))}</td><td>${esc(r.hit.next)}</td>${extra(r).map((v) => `<td>${v}</td>`).join('')}
        <td><small>${esc(r.rhythm.label)}${r.rhythm.due ? `<br>next ${esc(csmaDay(r.rhythm.due))}` : ''}</small></td>
        <td>${r.a.lastContact ? esc(csmaDay(r.a.lastContact)) : '<span class="muted">—</span>'}</td>
        <td>${r.overdue ? '<span class="csma-tag over">Overdue</span>' : ''}${r.tags.map((t) => `<span class="csma-tag">${CSMA_TAG[t]}</span>`).join('')}</td>
        <td class="csma-acts">${done ? `<button type="button" class="mgr-btn" data-csma-undo="${esc(r.a.id)}">Undo</button>` : `<button type="button" class="mgr-btn" data-csma-done="${esc(r.a.id)}" data-sig="${esc(r.sig)}">✓ Done</button><button type="button" class="mgr-btn" data-csma-snooze="${esc(r.a.id)}" data-sig="${esc(r.sig)}" title="Hide for ${CSMA_SNOOZE_DAYS} days">💤 Snooze</button>`}<button type="button" class="mgr-btn" data-csma-note="${esc(r.a.id)}">📝</button>
          ${CSMA.noteFor === r.a.id ? `<div class="csma-noteform"><textarea data-csma-notetext rows="2" placeholder="Quick note for this account">${esc(st.note || '')}</textarea><button type="button" class="mgr-btn primary" data-csma-notesave="${esc(r.a.id)}">Save note</button></div>` : ''}</td></tr>`; }).join('')}
  </tbody></table></div>`;
}
function csmaManagerHtml(all) {
  const reps = [...new Set(all.map((a) => a.csm).filter(Boolean))].sort();
  const rows = reps.map((rep) => {
    const mine = all.filter((a) => a.csm === rep), b = csmaBuild(mine), q = csmaQueue(b);
    const handled = q.filter((r) => r.state === 'done' || csmaHandledThisWeek(r)).length;
    const wrong = mine.filter((a) => { const w = csmaExpectedCsm(a, CSMA.data.bands); return w !== 'Support' && w !== rep && !a.agency; }).length;
    return `<tr><td><b>${esc(rep)}</b></td>${CSMA_LISTS.map((l) => `<td>${b.lists[l.key].filter((r) => r.state === 'open').length}</td>`).join('')}<td>${q.length ? Math.round(handled / q.length * 100) + '%' : '—'}</td><td>${b.all.filter((r) => r.overdue).length}</td><td>${wrong}</td></tr>`;
  }).join('');
  return `<details class="csma-sec" open><summary><b>👥 By CSM</b> <span class="muted">manager view</span></summary><div class="table-wrap"><table class="drill-table mrr-table"><thead><tr><th>CSM</th>${CSMA_LISTS.map((l) => `<th>${l.label}</th>`).join('')}<th>This week handled</th><th>Overdue calls</th><th>Wrong book</th></tr></thead><tbody>${rows}</tbody></table></div>
    <p class="mrr-note">Pick a CSM in the bar above to see their lists. Handoffs waiting for an intro call are in the Handoff queue below.</p></details>`;
}

/* ---------- actions ---------- */
async function csmaSet(id, rec) {
  if (rec) CSMA.store[id] = rec; else delete CSMA.store[id];
  try { await csmaStore().save(id, rec); } catch (e) { CSMA.toast = 'Couldn’t save: ' + e.message; }
  csmaRedraw();
}
function csmaRedraw() { const host = document.getElementById('csmActions'); if (host) host.innerHTML = csmActionsHtml(); }
function csmaFlash(t) { CSMA.toast = t; csmaRedraw(); clearTimeout(csmaFlash.t); csmaFlash.t = setTimeout(() => { CSMA.toast = ''; csmaRedraw(); }, 3000); }
function setupCsmActions() {
  document.addEventListener('click', (e) => {
    const t = e.target;
    if (!t.closest('#csmActions')) return;
    const now = new Date().toISOString().slice(0, 10), by = (typeof AUTH !== 'undefined' && AUTH.email) || '';
    let el;
    if ((el = t.closest('[data-csma-goto]'))) { const k = el.dataset.csmaGoto; CSMA.open[k] = true; csmaRedraw(); document.getElementById('csma-' + k)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
    if ((el = t.closest('[data-csma-done]'))) { csmaSet(el.dataset.csmaDone, Object.assign({}, CSMA.store[el.dataset.csmaDone], { status: 'done', sig: el.dataset.sig, at: now, by })); csmaFlash('Marked done.'); return; }
    if ((el = t.closest('[data-csma-snooze]'))) { csmaSet(el.dataset.csmaSnooze, Object.assign({}, CSMA.store[el.dataset.csmaSnooze], { status: 'snoozed', sig: el.dataset.sig, at: now, until: csmaAddDays(now, CSMA_SNOOZE_DAYS), by })); csmaFlash(`Snoozed until ${csmaDay(csmaAddDays(now, CSMA_SNOOZE_DAYS))}.`); return; }
    if ((el = t.closest('[data-csma-undo]'))) { const r = Object.assign({}, CSMA.store[el.dataset.csmaUndo]); delete r.status; delete r.until; delete r.sig; csmaSet(el.dataset.csmaUndo, r.note ? r : null); return; }
    if ((el = t.closest('[data-csma-note]'))) { CSMA.noteFor = CSMA.noteFor === el.dataset.csmaNote ? null : el.dataset.csmaNote; csmaRedraw(); document.querySelector('#csmActions [data-csma-notetext]')?.focus(); return; }
    if ((el = t.closest('[data-csma-notesave]'))) { const id = el.dataset.csmaNotesave, txt = document.querySelector('#csmActions [data-csma-notetext]').value.trim(); CSMA.noteFor = null; csmaSet(id, Object.assign({}, CSMA.store[id], { note: txt, noteAt: now, by })); return; }
    if ((el = t.closest('[data-csma-firm]'))) {
      if (typeof window.DEMO_OPEN_FIRM === 'function') { window.DEMO_OPEN_FIRM(el.dataset.csmaFirm); return; }
      document.querySelector('.tab[data-tab="resources"]')?.click();
      document.querySelector('#view-resources [data-res-view="firm"]')?.click();
      setTimeout(() => { if (typeof openFirm === 'function') openFirm(el.dataset.csmaFirm); }, 150);
      return;
    }
    if ((el = t.closest('[data-csma-page]'))) { CSMA.qPage = Math.max(0, CSMA.qPage + Number(el.dataset.csmaPage)); csmaRedraw(); return; }
    if (t.closest('[data-csma-refresh]')) { CSMA.data = null; csmaRedraw(); loadCsmActions(true); }
  });
  document.addEventListener('toggle', (e) => { const d = e.target; if (d.matches && d.matches('#csmActions [data-csma-sec]')) CSMA.open[d.dataset.csmaSec] = d.open; }, true);
}
setupCsmActions();
