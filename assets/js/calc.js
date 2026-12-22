/* =============================================================================
   Breathing Room – calc.js  (BR.calc)
   -----------------------------------------------------------------------------
   Every derived number of the prototype, in one place. Pure functions, no DOM,
   no storage. Mirrors docs/finance/stage4-derived-numbers.md (the spec wins over
   formulas.md for stage 4; section numbers below refer to the spec).
   Runs in the browser (window.BR.calc) and in Node (module.exports) for tests.

   MAIN ENTRY
     BR.calc.derive(state, DATA?)  -> one object with every derived number.
                                      DATA defaults to BR.DATA in the browser.
   STATE HELPERS (used by state.js, also handy in tests)
     BR.calc.defaults(DATA, oct?)  -> the default state (Sep set; Oct set if oct)
     BR.calc.rollForward(state, DATA) -> state after adding October (spec 1.3)
   ENGINES
     BR.calc.simulate(debts, budget, method)  -> snowball / avalanche (spec 3.8)
     BR.calc.payoff(state, DATA?, extra?)     -> both methods for a state
     BR.calc.consolidation(state, DATA?)      -> spec 3.9
   HELPERS
     round0 (half away from zero), round2, pct (display string), monthAdd,
     monthDiff, annuity, monthsLeft, window(DATA, oct)
     rateAboveTypical(rate) -> true above 21% a year (FIN-S10 soft note; non-blocking)
     isBlank(v)             -> true for null / undefined / '' (an empty field)
     creditMatches(state, DATA) -> { reviewKey: cardCreditKey } "with interest" purchases the user
                               has added as a debt (FIN-B2, the one shared matching rule)
     lineCategory(DATA, lineId) -> the statement category of a line id (FIN-S6), or null

   Money values are returned UNROUNDED unless the key says otherwise; format with
   BR.fmt (bind.js), which rounds once for display (spec 0.1 rule 5).
   Month values are 'YYYY-MM' strings; BR.fmt.month() turns them into "Mar 2049".
   ========================================================================== */
(function (root) {
  'use strict';

  /* ---------------------------------------------------------------- rounding */
  function round0(x) { return x < 0 ? -Math.round(-x) : Math.round(x); }               /* half away from zero */
  function round2(x) { return x < 0 ? -Math.round(-x * 100) / 100 : Math.round(x * 100) / 100; }
  function round1(x) { return x < 0 ? -Math.round(-x * 10) / 10 : Math.round(x * 10) / 10; }
  /* Percent for display: 1 decimal; 2 decimals if the 1-decimal value would land
     exactly on one of the band thresholds (spec 3.1 / 3.2). Returns a string, no sign handling. */
  function pct(v, thresholds) {
    if (v == null || isNaN(v)) return null;
    var one = round1(v);
    if ((thresholds || []).some(function (t) { return Math.abs(Math.abs(one) - t) < 1e-9; })) return round2(v).toFixed(2);
    return one.toFixed(1);
  }
  var PCT_T = { gap: [10], dsrTotal: [30, 40], dsrConsumer: [10, 20] };

  /* ------------------------------------------------------------------ months */
  function mIndex(ym) { var p = ym.split('-'); return (+p[0]) * 12 + (+p[1] - 1); }
  function mFromIndex(i) { var y = Math.floor(i / 12), m = i - y * 12 + 1; return y + '-' + (m < 10 ? '0' : '') + m; }
  function monthAdd(ym, n) { return mFromIndex(mIndex(ym) + n); }
  function monthDiff(a, b) { return mIndex(b) - mIndex(a); }   /* months from a to b */

  /* ------------------------------------------------------------- amortization */
  function annuity(B, rate, n) {
    var r = rate / 1200;
    if (!n) return null;
    if (r === 0) return B / n;
    return B * r / (1 - Math.pow(1 + r, -n));
  }
  /* Months left from balance, rate and payment (formulas §12). null = never amortizes. */
  function derivedMonths(B, rate, P) {
    if (B <= 0) return 0;
    var r = rate / 1200;
    if (!(P > 0)) return null;
    if (r === 0) return Math.ceil(B / P - 1e-9);
    if (P <= r * B) return null;
    return Math.ceil(-Math.log(1 - r * B / P) / Math.log(1 + r) - 1e-9);
  }
  /* spec 3.3: entered months if consistent, else derived; revolving always derived.
     Returns { months, source: 'entered'|'derived'|'none', noCover } */
  function monthsLeft(d) {
    var B = +d.balance || 0, rate = +d.rate || 0, P = +d.payment || 0;
    if (B <= 0) return { months: 0, source: 'entered', noCover: false };
    var revolving = d.kind === 'rev' || d.type === 'revolving';
    if (!revolving && d.months > 0) {
      var calcP = annuity(B, rate, d.months);
      if (Math.abs(calcP - P) <= Math.max(5, 0.01 * P)) return { months: +d.months, source: 'entered', noCover: false };
    }
    var n = derivedMonths(B, rate, P);
    return { months: n, source: n == null ? 'none' : 'derived', noCover: n == null };
  }

  /* --------------------------------------------------------------- the data */
  var IDMAP = {
    members: { 'mem-noa': 'noa', 'mem-daniel': 'daniel', 'mem-maya': 'maya', 'mem-itai': 'itai' },
    income: { 'inc-noa-salary': ['noa', 'salary'], 'inc-daniel-freelance': ['daniel', 'freelance'], 'inc-daniel-teaching': ['daniel', 'teaching'], 'inc-child-allowance': ['household', 'childAllowance'] },
    tracks: { 'trk-prime': 'prime', 'trk-fixed': 'kalatz', 'trk-cpi': 'katz' },
    ifi: { 'ifi-appliances': 'appliances', 'ifi-car-insurance': 'carInsurance', 'ifi-vacation': 'hotel', 'ifi-cookware': 'cookware' }
  };
  /* Names as the reviewed pages show them (household-step inputs; short labels for Plan/Debts lists). */
  var NAMES = {
    income: { salary: "Noa's salary", freelance: "Daniel's freelance work", teaching: "Daniel's evening class", childAllowance: 'Child allowance' },
    fixed: { arnona: 'Arnona (municipal property tax)', mortgageInsurance: 'Mortgage life & building insurance', healthFund: 'Health-fund supplementary plans',
      tzaharon: "Tzaharon (Itai's after-school programme)", vaad: "Building committee (va'ad bayit)", mobile: 'Mobile (2 lines)', internet: 'Home internet',
      subscriptions: 'Subscriptions (6 services)', chugim: "Maya's after-school activities" },
    tracks: { prime: 'Prime track', kalatz: 'Fixed, not linked', katz: 'Fixed, CPI-linked' }
  };
  /* an empty field: never read as ₪0 or 0% (FIN-S2/S3/S10, QA-S9) */
  function isBlank(v) { return v == null || v === ''; }
  /* FIN-S10: soft, non-blocking note above about prime + 15% (Fair Credit Law rule of thumb) */
  var RATE_SOFT_MAX = 21;
  function rateAboveTypical(rate) { return !isBlank(rate) && +rate > RATE_SOFT_MAX; }

  function camel(id) { return id.replace(/^fx-/, '').replace(/-([a-z])/g, function (m, c) { return c.toUpperCase(); }); }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  function getData(DATA) {
    if (DATA) return DATA;
    if (root && root.BR && root.BR.DATA) return root.BR.DATA;
    throw new Error('BR.calc: no DATA (load data.js first)');
  }

  /* Recorded window (spec section 2). addedOut = { 'YYYY-MM': ₪ } cash expenses added in Spending. */
  function window_(DATA, oct, addedOut) {
    var w = oct ? DATA.meta.windowAfterOctober : DATA.meta.historyWindow;
    var from = w.from, to = w.to, months = [];
    DATA.months.forEach(function (m) { if (mIndex(m.month) >= mIndex(from) && mIndex(m.month) <= mIndex(to)) months.push(m); });
    var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    var MONL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    var fm = +from.split('-')[1] - 1, tm = +to.split('-')[1] - 1;
    var free = months.map(function (m) { var l = m.income.filter(function (x) { return x.sourceId === 'inc-daniel-freelance'; })[0]; return l ? l.amount : 0; });
    var leanIdx = 0; free.forEach(function (v, i) { if (v < free[leanIdx]) leanIdx = i; });
    var added = addedOut || {}, addedSum = 0;
    months.forEach(function (m) { addedSum += +added[m.month] || 0; });
    var sumOut = 0, sumCF = 0;
    months.forEach(function (m) { sumOut += m.totals.outflow; sumCF += m.totals.cashFlow; });
    var last = months[months.length - 1], prev = months[months.length - 2];
    return {
      oct: !!oct, from: from, to: to, n: months.length,
      label: MON[fm] + '–' + MON[tm], long: MONL[fm] + '–' + MONL[tm] + ' ' + to.split('-')[0],
      asOfMonth: to, month1: monthAdd(to, 1),
      months: months.map(function (m) { return { month: m.month, in: m.totals.income, out: m.totals.outflow, cashFlow: m.totals.cashFlow, overdraftEnd: m.totals.overdraftEnd, odInterest: m.totals.overdraftInterest }; }),
      avgOutflowRecorded: sumOut / months.length,
      avgOutflow: (sumOut + addedSum) / months.length,          /* decision #6: added cash counts here (see report) */
      recordedAvgGap: sumCF / months.length,
      freelance: { values: free, avg: free.reduce(function (a, b) { return a + b; }, 0) / free.length, lean: free[leanIdx], leanMonth: months[leanIdx].month },
      overdraftEnds: months.map(function (m) { return m.totals.overdraftEnd; }),
      month: { month: last.month, in: last.totals.income, out: last.totals.outflow, cashFlow: last.totals.cashFlow, odCharged: last.totals.overdraftInterest },
      prevMonth: { month: prev.month, cashFlow: prev.totals.cashFlow },
      clearBy: monthDiff(monthAdd(to, 1), '2027-10') + 1                  /* months from month 1 to Oct 2027 inclusive */
    };
  }

  /* Cash expenses added in Spending, by month (formulas §3 rule 8): they come out of that month's
     withdrawn cash first; only the excess adds to money out. Removed ones don't count. */
  function addedByMonth(s, DATA) {
    var sp = s.spending || {}, removed = sp.removed || [], res = {};
    (sp.added || []).forEach(function (e) {
      if (!e || !e.month || removed.indexOf(e.id) >= 0) return;
      var a = res[e.month] = res[e.month] || { total: 0, byCat: {}, out: 0, fromCash: 0 };
      var amt = +e.amount || 0;
      a.total += amt;
      if (e.category) a.byCat[e.category] = (a.byCat[e.category] || 0) + amt;
    });
    Object.keys(res).forEach(function (m) {
      var rec = DATA.months.filter(function (x) { return x.month === m; })[0];
      var cash = rec ? +rec.totals.cash || 0 : 0;
      res[m].fromCash = Math.min(res[m].total, cash);
      res[m].out = Math.max(0, res[m].total - cash);
    });
    return res;
  }

  /* FIN-S6: Spending moves (spending.moved) and statement-review answers (reviewCats) move money
     between categories of that month. Line id = 'YYYY-MM|date|merchant|amount' or
     'YYYY-MM|sum|category|amount' (a '#n' suffix marks a repeat). The "from" category comes from
     data.js (category, or suggestedCategory for lines that wait for review), matched on month + date
     + amount, then on the merchant's first word. spending.moved values may be a category string or
     { from, to }. Money out, Fixed & committed and Flexible don't change. */
  var LINE_IDX = { data: null, idx: null };
  function lineIndex(DATA) {
    if (LINE_IDX.data === DATA) return LINE_IDX.idx;
    var idx = {};
    function add(month, date, amount, merchant, cat) { var k = month + '|' + date + '|' + (+amount); (idx[k] = idx[k] || []).push({ m: String(merchant || ''), cat: cat }); }
    DATA.statements.forEach(function (st) { (st.lines || []).forEach(function (l) { add(st.chargeMonth, l.date, l.amount, l.merchant, l.category || l.suggestedCategory || null); }); });
    DATA.months.forEach(function (m) {
      (m.bankDebits || []).forEach(function (b) { add(m.month, b.date, b.amount, '', b.category || null); });
      (m.cashWithdrawals || []).forEach(function (c) { add(m.month, c.date, c.amount, '', 'cash'); });
      if (m.overdraftInterest && m.overdraftInterest.date) add(m.month, m.overdraftInterest.date, m.overdraftInterest.amount, '', 'debt');
    });
    LINE_IDX = { data: DATA, idx: idx };
    return idx;
  }
  function firstWord(t) { return String(t || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').trim().split(/\s+/)[0] || ''; }
  function parseLineId(id) {
    var p = String(id).replace(/#\d+$/, '').split('|');
    if (p.length < 4) return null;
    return { month: p[0], date: p[1], merchant: p.slice(2, -1).join('|'), amount: +p[p.length - 1] };
  }
  function lineCategory(DATA, id) {
    var p = parseLineId(id); if (!p || !(p.amount > 0)) return null;
    if (p.date === 'sum') return p.merchant || null;
    var c = lineIndex(DATA)[p.month + '|' + p.date + '|' + p.amount];
    if (!c) return null;
    if (c.length === 1) return c[0].cat;
    var w = firstWord(p.merchant), hit = c.filter(function (x) { return firstWord(x.m) === w; });
    return hit.length ? hit[0].cat : null;
  }
  function categoryMoves(s, DATA) {
    var rc = s.reviewCats || {}, mv = (s.spending && s.spending.moved) || {}, res = {}, ids = {};
    Object.keys(rc).forEach(function (k) { ids[k] = 1; }); Object.keys(mv).forEach(function (k) { ids[k] = 1; });
    Object.keys(ids).forEach(function (id) {
      var p = parseLineId(id); if (!p) return;
      var r = res[p.month] = res[p.month] || { delta: {}, applied: 0, unresolved: 0 };
      var m = mv[id], to = m && typeof m === 'object' ? m.to : (m || rc[id]);
      var from = m && typeof m === 'object' && m.from ? m.from : lineCategory(DATA, id);
      if (!to || !(p.amount > 0)) return;
      if (!from) { r.unresolved++; return; }
      if (from === to) return;
      r.delta[from] = (r.delta[from] || 0) - p.amount; r.delta[to] = (r.delta[to] || 0) + p.amount; r.applied++;
    });
    return res;
  }

  /* --------------------------------------------------------- default state */
  function snap(list, asOf) { return list.filter(function (s) { return s.asOf === asOf; })[0]; }

  function defaults(DATA, oct) {
    DATA = getData(DATA);
    var base = DATA.meta.baseAsOf;
    var s = {
      v: 1, oct: false,
      review: { hotel: 'interest_free', cookware: 'interest_free' },
      plan: { extra: DATA.assumptions.defaultExtraToDebt },
      touched: {}, est: {},
      members: {}, income: {}, fixed: {},
      mortgage: { tracks: {}, none: false, combined: null },
      loans: {}, overdraft: {}, cardCredit: {},
      missed: DATA.household.missedPayments ? 'yes' : 'no',
      spending: { added: [], moved: {}, removed: [] },
      reviewCats: {}
    };
    DATA.household.members.forEach(function (m) {
      s.members[IDMAP.members[m.id] || m.id] = { name: m.name, age: m.age, earns: !!m.earner };
    });
    var W = window_(DATA, false);
    DATA.incomeSources.forEach(function (src) {
      var k = IDMAP.income[src.id]; if (!k) return;
      s.income[k[0]] = s.income[k[0]] || {};
      s.income[k[0]][k[1]] = {
        name: NAMES.income[k[1]] || src.name,
        amount: src.netMonthly == null ? W.freelance.avg : src.netMonthly,   /* freelance = window average (spec 1.2) */
        varies: src.variability === 'variable'
      };
    });
    DATA.fixedExpenses.forEach(function (f) {
      var k = camel(f.id);
      s.fixed[k] = { name: NAMES.fixed[k] || f.name, amount: f.monthlyAmount, via: f.paidVia === 'card' ? 'card' : 'bank' };
    });
    DATA.mortgage.tracks.forEach(function (t) {
      var k = IDMAP.tracks[t.id] || t.id, sn = snap(t.snapshots, base);
      s.mortgage.tracks[k] = { name: NAMES.tracks[k] || t.name, balance: sn.balance, rate: t.annualRate, cpi: !!t.cpiLinked, payment: t.monthlyPayment, months: sn.remainingMonths, rateType: t.rateType };
    });
    DATA.loans.forEach(function (l) {
      var sn = snap(l.snapshots, base);
      if (l.type === 'car' || l.type === 'personal') {
        s.loans[l.type] = {
          type: l.type, name: l.type === 'car' ? 'Car loan – Lighthouse Auto Finance' : 'Personal loan – Card One',
          short: l.type === 'car' ? 'Car loan' : 'Personal loan',
          balance: sn.balance, rate: l.annualRate, rateType: l.rateType, cpi: !!l.cpiLinked, payment: l.monthlyPayment,
          months: sn.remainingMonths, via: l.paidVia === 'card' ? 'card' : 'bank', balloon: l.balloonAmount, earlyFee: l.earlyRepaymentFee
        };
      } else {
        var k = l.type === 'revolving' ? 'revolving' : 'kredit';
        s.cardCredit[k] = {
          card: l.cardId, kind: k === 'revolving' ? 'rev' : 'kredit',
          name: k === 'revolving' ? 'Revolving credit' : 'TechZone laptop',
          short: k === 'revolving' ? 'Revolving credit' : 'Laptop credit installments',
          balance: sn.balance, rate: l.annualRate, payment: l.monthlyPayment, months: sn.remainingMonths, earlyFee: l.earlyRepaymentFee || 0
        };
      }
    });
    s.overdraft = { limit: DATA.account.overdraftLimit, balance: snap(DATA.account.snapshots, base).overdraft, rate: DATA.account.overdraftAnnualRate };
    return oct ? rollForward(s, DATA) : s;
  }

  /* spec 1.3 – adding October. Returns a new state; no-op if already October. */
  function rollForward(state, DATA) {
    DATA = getData(DATA);
    var s = clone(state);
    if (s.oct) return s;
    function roll(d) {
      if (!d || !(d.balance > 0)) return;
      var interest = round2(d.balance * (+d.rate || 0) / 1200);
      d.balance = Math.max(0, round2(d.balance + interest - (+d.payment || 0)));
      if (d.months > 0) d.months = d.months - 1;
    }
    Object.keys(s.mortgage.tracks || {}).forEach(function (k) { roll(s.mortgage.tracks[k]); });
    Object.keys(s.loans || {}).forEach(function (k) { roll(s.loans[k]); });
    Object.keys(s.cardCredit || {}).forEach(function (k) { roll(s.cardCredit[k]); });
    if (s.mortgage.combined && s.mortgage.combined.balance === 1060000) s.mortgage.combined.balance = 1057725;   /* spec 1.2 step 5 default pair */
    var oct = DATA.months.filter(function (m) { return m.month === DATA.meta.heldBackMonth; })[0];
    var CF_OCT = oct.totals.cashFlow;                                                                       /* −800 */
    if (s.overdraft) s.overdraft.balance = Math.max(0, (+s.overdraft.balance || 0) - CF_OCT);
    var t = s.touched || {};
    var fl = s.income && s.income.daniel && s.income.daniel.freelance;
    if (fl && !isTouched(t, 'income.daniel.freelance.amount')) fl.amount = window_(DATA, true).freelance.avg;
    Object.keys(t).forEach(function (k) {
      if (/^(mortgage\.tracks|loans|cardCredit)\.[^.]+\.(balance|months)$/.test(k) || k === 'overdraft.balance' || k === 'mortgage.combined.balance') delete t[k];
    });
    s.touched = t;
    s.oct = true;
    return s;
  }

  function isTouched(t, prefix) {
    t = t || {};
    if (t[prefix]) return true;
    return Object.keys(t).some(function (k) { return k.indexOf(prefix + '.') === 0 || prefix.indexOf(k + '.') === 0; });
  }

  /* --------------------------------------------- interest-free installments */
  function ifiRecords(DATA, oct) {
    var list = DATA.interestFreeInstallments.slice();
    if (oct) {
      DATA.statements.forEach(function (st) {
        (st.lines || []).forEach(function (l) { if (l.createsRecordOnConfirm) list.push(l.createsRecordOnConfirm); });
      });
    }
    return list.map(function (r) {
      var mm = /\(([^)]+)\)\s*$/.exec(r.name || '');
      return { key: IDMAP.ifi[r.id] || r.id, id: r.id, name: r.name, merchant: mm ? mm[1] : r.name, card: r.cardId, monthly: r.monthlyAmount, total: r.totalPayments, first: r.firstChargeMonth, last: r.lastChargeMonth, renews: !!r.renewsAnnually };
    });
  }

  /* FIN-B2 (fix round 1): a review item answered "credit" is RESOLVED once the user has added a
     credit-installments debt for it: a cardCredit item that isn't in the defaults of the current
     set, with kind 'kredit' and a payment equal to the item's monthly amount. Each added debt
     resolves one item. Every page reads this (Debts, Plan, Household, Overview). */
  function creditMatches(s, DATA) {
    DATA = getData(DATA);
    var out = {}, review = s.review || {}, cc = s.cardCredit || {};
    if (!s.oct) return out;
    var dflt = defaults(DATA, true).cardCredit || {}, used = {};
    var recs = {}; ifiRecords(DATA, true).forEach(function (r) { recs[r.key] = r; });
    Object.keys(review).sort().forEach(function (key) {
      if (review[key] !== 'credit' || !recs[key]) return;
      Object.keys(cc).some(function (c) {
        var x = cc[c];
        if (used[c] || dflt[c] || !x || x.kind !== 'kredit' || isBlank(x.payment) || +x.payment !== recs[key].monthly) return false;
        used[c] = 1; out[key] = c; return true;
      });
    });
    return out;
  }

  /* ------------------------------------------------------------- payoff engine
     Port of plan.html simulate() (formulas §13.3), fed from the state (spec 3.8).
     debts: [{ k, name, bal, rate, pay, left, od }] – left = entered months or null.  */
  function simulate(debts, budget, method, opts) {
    opts = opts || {};
    var maxM = opts.maxMonths || 600;
    var ds = debts.map(function (d) { return { k: d.k, name: d.name, bal: d.bal, bal0: d.bal, rate: d.rate, pay: d.pay, left: d.left, od: !!d.od, done: 0, targeted: false }; });
    var order = ds.slice().sort(method === 'snow'
      ? function (a, b) { return (a.bal - b.bal) || (b.rate - a.rate); }
      : function (a, b) { return (b.rate - a.rate) || (a.bal - b.bal); });
    var paidTotal = 0, startTotal = 0, interestTotal = 0, months = 0;
    ds.forEach(function (d) { startTotal += d.bal; });
    for (var m = 1; m <= maxM; m++) {
      var open = ds.filter(function (d) { return d.bal > 0; });
      if (!open.length) break;
      months = m;
      open.forEach(function (d) { d.int = round2(d.bal * d.rate / 1200); d.bal = round2(d.bal + d.int); interestTotal = round2(interestTotal + d.int); });
      var target = order.filter(function (d) { return d.bal > 0; })[0];
      target.targeted = true;
      var paid = 0;
      open.forEach(function (d) {
        if (d === target) return;
        var p = d.od ? d.int : (d.left === 1 ? d.bal : Math.min(d.pay, d.bal));
        p = Math.min(p, d.bal); d.bal = round2(d.bal - p); paid = round2(paid + p);
      });
      var avail = round2(budget - paid);
      order.forEach(function (d) {
        if (avail <= 0 || d.bal <= 0) return;
        var x = Math.min(avail, d.bal);
        d.bal = round2(d.bal - x); avail = round2(avail - x); paid = round2(paid + x);
        if (x > 0) d.targeted = true;
      });
      paidTotal = round2(paidTotal + paid);
      ds.forEach(function (d) {
        if (d.left) d.left--;
        if (!d.done && d.bal <= 0.004) { d.bal = 0; d.done = m; }
      });
    }
    var all = ds.every(function (d) { return d.done; });
    var last = ds.length ? Math.max.apply(null, ds.map(function (d) { return d.done; })) : 0;
    var first = ds.length ? Math.min.apply(null, ds.map(function (d) { return d.done || 9999; })) : 0;
    var payoff = ds.slice().sort(function (a, b) { return a.done - b.done || order.indexOf(a) - order.indexOf(b); });
    return {
      ok: all, free: all ? last : null, first: first === 9999 ? null : first,
      totalPaid: paidTotal, totalInterestExact: round2(paidTotal - startTotal), interest: round0(paidTotal - startTotal),
      startTotal: round2(startTotal),
      focus: order.map(function (d) { return d.k; }),
      payoff: payoff.map(function (d) { return { k: d.k, name: d.name, bal0: d.bal0, rate: d.rate, done: d.done || null, targeted: d.targeted }; }),
      months: months,
      cleared: function (by) { return ds.filter(function (d) { return d.done && d.done <= by; }).length; }
    };
  }

  /* ------------------------------------------------------------ the debts */
  /* FIN-S2/S10 + QA-S9 (fix round 1): an empty required payment never counts as ₪0. It falls back
     to the value of the current set's defaults (d.needsPayment = true); a debt the user added has
     no fallback, so it is left out of every number until it's filled (d.excluded = true).
     An empty rate: d.needsRate = true; the engines use the default rate if there is one, else 0,
     and Consolidation leaves the debt out with reason 'needsRate'. dflt = defaults of the set. */
  function shortDebts(s, dflt) {
    var out = [];
    var od = s.overdraft || {}, dod = (dflt && dflt.overdraft) || {};
    if (od.balance > 0) out.push({ k: 'overdraft', group: 'odcc', name: 'Overdraft', short: 'Overdraft', balance: +od.balance, rate: isBlank(od.rate) ? +dod.rate || 0 : +od.rate, needsRate: isBlank(od.rate), rateFromDefault: isBlank(od.rate) && !isBlank(dod.rate), rateAboveTypical: rateAboveTypical(od.rate), od: true, path: 'overdraft' });
    function item(k, d, base, extra) {
      var bal = +d.balance || 0, needsPay = bal > 0 && isBlank(d.payment), needsRate = isBlank(d.rate);
      var excluded = needsPay && !(base && !isBlank(base.payment));
      var o = { k: k, name: d.name, short: d.short || d.name, balance: excluded ? 0 : bal, enteredBalance: bal,
        rate: needsRate ? (base && !isBlank(base.rate) ? +base.rate : 0) : +d.rate,
        payment: needsPay ? (excluded ? 0 : +base.payment) : +d.payment || 0,
        needsPayment: needsPay, needsRate: needsRate, rateFromDefault: needsRate && !!base && !isBlank(base.rate), excluded: excluded, rateAboveTypical: rateAboveTypical(d.rate), months: d.months, src: d };
      Object.keys(extra).forEach(function (x) { o[x] = extra[x]; });
      out.push(o);
    }
    Object.keys(s.loans || {}).forEach(function (k) {
      var d = s.loans[k]; if (!d) return;
      item(k, d, dflt && dflt.loans && dflt.loans[k], { group: 'loans', type: d.type, earlyFee: d.earlyFee, path: 'loans.' + k });
    });
    Object.keys(s.cardCredit || {}).forEach(function (k) {
      var d = s.cardCredit[k]; if (!d) return;
      item(k, d, dflt && dflt.cardCredit && dflt.cardCredit[k], { group: 'odcc', kind: d.kind, earlyFee: d.earlyFee || 0, path: 'cardCredit.' + k });
    });
    return out;
  }

  function payoffFor(s, DATA, extra, ctx) {
    DATA = getData(DATA);
    ctx = ctx || deriveCore(s, DATA);
    if (extra == null) extra = s.plan && s.plan.extra != null ? s.plan.extra : DATA.assumptions.defaultExtraToDebt;
    var debts = ctx.debts.filter(function (d) { return d.balance > 0; }).map(function (d) {
      return { k: d.k, name: d.short, bal: d.balance, rate: d.rate, pay: d.od ? 0 : d.payment, left: d.od ? null : (d.monthsSource === 'entered' && d.kind !== 'rev' ? d.monthsLeft : null), od: !!d.od };
    });
    var minimums = round0(ctx.consumerDebtPayments);
    var budget = minimums + extra;
    var snow = simulate(debts, budget, 'snow'), aval = simulate(debts, budget, 'aval');
    var W = ctx.W, m1 = W.month1;
    function finish(r) {
      return {
        ok: r.ok, interest: r.ok ? r.interest : null, interestExact: r.totalInterestExact, totalPaid: r.totalPaid,
        free: r.free, freeMonth: r.ok && r.free ? monthAdd(m1, r.free - 1) : null,
        first: r.first, firstMonth: r.first ? monthAdd(m1, r.first - 1) : null,
        cleared: r.cleared(W.clearBy), focus: r.focus, months: r.months,
        payoff: r.payoff.map(function (d) { d.doneMonth = d.done ? monthAdd(m1, d.done - 1) : null; return d; })
      };
    }
    var S = finish(snow), A = finish(aval);
    var ok = S.ok && A.ok;
    var diff = ok ? S.interest - A.interest : null;
    var compare = null;
    if (ok && debts.length) {
      /* otherSooner: the other method clears a first debt sooner OR more debts by clearBy (finance §3.8).
         firstSooner (CON-F9/R4): only the first payoff, for sentences that quote its date.
         soonerMethod: whose first payoff is earlier ('snowball' | 'avalanche' | null), for kind 'same'. */
      var sooner = S.first < A.first ? 'snowball' : A.first < S.first ? 'avalanche' : null;
      if (diff > 0) compare = { kind: 'avalancheCheaper', diff: diff, otherSooner: (S.first < A.first) || (S.cleared > A.cleared), firstSooner: S.first < A.first, soonerMethod: sooner };
      else if (diff < 0) compare = { kind: 'snowballCheaper', diff: -diff, otherSooner: (A.first < S.first) || (A.cleared > S.cleared), firstSooner: A.first < S.first, soonerMethod: sooner };
      else compare = { kind: 'same', diff: 0, otherSooner: false, firstSooner: false, soonerMethod: sooner };
    }
    return {
      extra: extra, minimums: minimums, budget: budget, month1: m1, clearBy: W.clearBy, count: debts.length,
      startingBalances: round2(debts.reduce(function (a, d) { return a + d.bal; }, 0)),
      ok: ok, notWithin: !ok, snow: S, aval: A,
      both: ok && S.free === A.free, freeMonth: ok && S.free === A.free ? S.freeMonth : null,
      diff: diff, compare: compare
    };
  }

  /* ------------------------------------------------------------ consolidation */
  function scheduleCost(B, rate, P, left) {
    var r = rate / 1200, interest = 0, m = 0;
    while (B > 0.004 && m < 600) {
      m++;
      var i = round2(B * r); B = round2(B + i); interest = round2(interest + i);
      var pay = (left && m >= left) ? B : Math.min(P, B);
      B = round2(B - pay);
    }
    return { interest: interest, months: m, ok: B <= 0.004 };
  }

  function consolidationFor(s, DATA, ctx) {
    DATA = getData(DATA);
    ctx = ctx || deriveCore(s, DATA);
    var C = DATA.assumptions.consolidationScenario, W = ctx.W;
    var NEW_RATE = C.newAnnualRate, TERM = C.newTermMonths, OPEN = C.openingFee;
    var included = [], stays = [];
    ctx.debts.forEach(function (d) {
      if (!(d.balance > 0)) return;
      if (d.od) { stays.push({ k: d.k, name: d.short, reason: 'overdraft' }); return; }
      if (d.needsRate) { stays.push({ k: d.k, name: d.short, reason: 'needsRate' }); return; }   /* QA-S9 */
      /* FIN-N8 / CON-R1: sameRate (exactly the example rate) and noInterest (0%) get their own copy */
      if (!(d.rate > NEW_RATE)) { stays.push({ k: d.k, name: d.short, reason: 'rate', rate: d.rate, sameRate: d.rate === NEW_RATE, noInterest: d.rate === 0 }); return; }
      if (!(d.monthsLeft > 6)) { stays.push({ k: d.k, name: d.short, reason: d.monthsLeft == null ? 'noCover' : 'endsSoon', endMonth: d.endMonth }); return; }
      included.push(d);
    });
    stays.push({ k: 'mortgage', name: 'Mortgage', reason: 'mortgage' });
    if (ctx.ifi.count) stays.push({ k: 'ifi', name: 'Interest-free installments', reason: 'interestFree' });
    var res = { included: included.map(function (d) { return { k: d.k, name: d.short, balance: d.balance, rate: d.rate, payment: d.payment, earlyFee: +d.earlyFee || 0, endMonth: d.endMonth }; }), stays: stays, newRate: NEW_RATE, term: TERM, openingFee: OPEN, extra: s.plan && s.plan.extra != null ? s.plan.extra : DATA.assumptions.defaultExtraToDebt };
    if (included.length < 2) { res.nothingToCombine = true; return res; }                                   /* D4 / decision #8 */
    res.nothingToCombine = false;
    var principal = 0, wsum = 0, bMonthly = 0, bInterest = 0, bLast = null, fees = OPEN, feeList = [{ k: 'opening', amount: OPEN }];
    var bMonths = 0;
    included.forEach(function (d) {
      principal += d.balance; wsum += d.balance * d.rate; bMonthly += d.payment;
      var left = d.kind === 'rev' || d.monthsSource !== 'entered' ? null : d.monthsLeft;
      bInterest = round2(bInterest + scheduleCost(d.balance, d.rate, d.payment, left).interest);
      if (!bLast || mIndex(d.endMonth) > mIndex(bLast)) bLast = d.endMonth;
      if (d.monthsLeft > bMonths) bMonths = d.monthsLeft;
      if (+d.earlyFee > 0) { fees += +d.earlyFee; feeList.push({ k: d.k, name: d.short, amount: +d.earlyFee }); }
    });
    var aMonthly = annuity(principal, NEW_RATE, TERM);
    var aInterest = aMonthly * TERM - principal;
    var aCost = aInterest + fees;
    var aLast = monthAdd(W.asOfMonth, TERM);
    var D = { bMonthly: round0(bMonthly), aMonthly: round0(aMonthly), bCost: round0(bInterest), aCost: round0(aCost) };
    var monthlyDiff = D.bMonthly - D.aMonthly;   /* > 0 = less a month */
    var costDiff = D.aCost - D.bCost;            /* > 0 = more in total */
    /* FIN-B1 (fix round 1), on the displayed differences:
       mixed  = lower monthly, higher total cost   helps = monthly not higher, total cost not higher
       faster = higher monthly, lower total cost   hurts = monthly not lower, total cost not lower */
    var verdict = monthlyDiff > 0 && costDiff > 0 ? 'mixed'
      : monthlyDiff >= 0 && costDiff <= 0 ? 'helps'
      : monthlyDiff < 0 && costDiff < 0 ? 'faster'
      : 'hurts';
    /* variant: keep paying before.monthly into the new loan */
    var vN = derivedMonths(principal, NEW_RATE, bMonthly);
    var v = vN == null ? null : scheduleCost(principal, NEW_RATE, bMonthly, vN);
    var variant = v ? { monthly: bMonthly, months: vN, lastMonth: monthAdd(W.asOfMonth, vN), interest: v.interest, total: v.interest + fees, totalDisplayed: round0(v.interest + fees) } : null;
    if (variant) { variant.saving = D.bCost - variant.totalDisplayed; variant.less = variant.saving > 0; }
    res.principal = principal; res.weightedRate = wsum / principal;
    res.before = { monthly: bMonthly, interest: bInterest, cost: bInterest, last: bLast, months: bMonths };
    res.after = { monthly: aMonthly, interest: aInterest, cost: aCost, last: aLast, months: TERM };
    res.fees = fees; res.feeList = feeList;
    res.displayed = D; res.monthlyDiff = monthlyDiff; res.costDiff = costDiff; res.monthsLater = monthDiff(bLast, aLast);
    res.verdict = verdict; res.variant = variant;
    res.sameMonthly = monthlyDiff === 0;   /* 'hurts' copy: "for the same monthly payment" */
    res.bars = {                                                                     /* visual only, ±0.2 pp */
      monthly: round1(aMonthly / bMonthly * 100),
      cost: round1(bInterest / aCost * 100),
      feeShare: round1(fees / aCost * 100),
      months: round1(bMonths / TERM * 100)
    };
    return res;
  }

  /* ------------------------------------------------------------ bands (3.5) */
  var A1 = 33.33, A2 = 66.67;
  function clampAt(x) { return Math.max(2, Math.min(98, round0(x))); }
  function bandGap(p) {
    if (p == null) return { band: null, at: null };
    if (p >= 0) return { band: 'comfortable', at: clampAt(A1 * (1 - Math.min(p, 10) / 10)) };
    if (p >= -10) return { band: 'stretched', at: clampAt(A1 + (-p) / 10 * A1) };
    return { band: 'heavy', at: clampAt(A2 + Math.min(-p - 10, 5) / 5 * A1) };
  }
  function bandRatio(v, lo, hi) {
    if (v == null) return { band: null, at: null };
    if (v < lo) return { band: 'comfortable', at: clampAt(v / lo * A1) };
    if (v < hi) return { band: 'stretched', at: clampAt(A1 + (v - lo) / (hi - lo) * A1) };
    return { band: 'heavy', at: clampAt(A2 + Math.min(v - hi, 10) / 10 * A1) };
  }
  function bandOverdraft(months, avgUse, atLimit, bands) {
    var heavyUse = bands.heavyAvgUsePct;
    if (atLimit >= 1 || avgUse >= heavyUse) {
      if (avgUse < heavyUse) return { band: 'heavy', at: 70 };
      return { band: 'heavy', at: clampAt(A2 + Math.min(avgUse - heavyUse, 25) / 25 * A1) };
    }
    if (months <= bands.comfortableMaxMonths) return { band: 'comfortable', at: clampAt(16.67) };
    return { band: 'stretched', at: clampAt(A1 + avgUse / heavyUse * A1) };
  }

  /* ------------------------------------------------------------ core derive */
  function deriveCore(s, DATA) {
    var oct = !!s.oct;
    var added = addedByMonth(s, DATA), addedOut = {};
    Object.keys(added).forEach(function (m) { if (added[m].out) addedOut[m] = added[m].out; });
    var W = window_(DATA, oct, addedOut);
    var DFLT = defaults(DATA, oct), moves = categoryMoves(s, DATA);
    var o = { oct: oct, W: W, window: W.label, windowLong: W.long, asOfMonth: W.asOfMonth, month1: W.month1, addedOut: addedOut, added: added };
    /* Recorded months of the window as the pages show them (decision #6/#14): money out = recorded
       + cash added in Spending above that month's withdrawn cash. Nothing else is recalculated. */
    o.months = W.months.map(function (m) {
      var a = added[m.month] || { out: 0, total: 0, byCat: {}, fromCash: 0 };
      var rec = DATA.months.filter(function (x) { return x.month === m.month; })[0];
      var cat = clone(rec.categoryTotals || {});
      Object.keys(a.byCat).forEach(function (k) { cat[k] = (cat[k] || 0) + a.byCat[k]; });
      if (a.fromCash) cat.cash = (cat.cash || 0) - a.fromCash;
      var mv = moves[m.month];                                    /* FIN-S6 */
      if (mv) Object.keys(mv.delta).forEach(function (k) { cat[k] = (cat[k] || 0) + mv.delta[k]; });
      return { month: m.month, in: m.in, out: m.out + a.out, cashFlow: m.cashFlow - a.out, overdraftEnd: m.overdraftEnd, odInterest: m.odInterest,
        fixed: rec.totals.fixedCommitted, flex: rec.totals.flexible + a.out, cat: cat, added: a.total, addedOut: a.out,
        catMoves: mv ? mv.applied : 0, catMovesUnresolved: mv ? mv.unresolved : 0 };
    });
    o.current = o.months[o.months.length - 1];
    o.previous = o.months[o.months.length - 2];
    o.trendAvgGap = o.months.reduce(function (x, m) { return x + m.cashFlow; }, 0) / o.months.length;
    o.monthsShort = o.months.filter(function (m) { return m.cashFlow < 0; }).length;

    /* 3.1 income */
    var members = s.members || {}, income = s.income || {}, planningIncome = 0, sources = 0;
    Object.keys(income).forEach(function (mid) {
      var group = income[mid] || {};
      var counts = mid === 'household' || !members[mid] || members[mid].earns !== false;
      if (mid !== 'household' && members[mid] && members[mid].earns === false) counts = false;
      Object.keys(group).forEach(function (k) {
        var src = group[k]; if (!src) return;
        var amt = src.amount;   /* FIN-S3: an empty amount counts as 0, like every other source (the default already stores the average) */
        if (counts) { planningIncome += +amt || 0; sources++; }
      });
    });
    o.planningIncome = planningIncome; o.incomeSources = sources;

    var fixedTotal = 0, fixedCount = 0;
    Object.keys(s.fixed || {}).forEach(function (k) { var f = s.fixed[k]; if (!f) return; fixedTotal += +f.amount || 0; fixedCount++; });
    o.fixedTotal = fixedTotal; o.fixedCount = fixedCount;
    var BASE_FIXED = DATA.fixedExpenses.reduce(function (a, f) { return a + f.monthlyAmount; }, 0);
    o.deltaFixed = fixedTotal - BASE_FIXED;

    /* 3.2 payments */
    var mg = s.mortgage || {}, tracks = mg.tracks || {};
    var needsInput = [];
    var mortgagePayment = 0, homeBalance = 0, trackCount = 0, fixedBal = 0, unknownTrack = false, maxMonths = 0;
    if (mg.none) { mortgagePayment = 0; }
    else if (mg.combined) { mortgagePayment = +mg.combined.payment || 0; homeBalance = +mg.combined.balance || 0; }
    else {
      Object.keys(tracks).forEach(function (k) {
        var t = tracks[k]; if (!t) return;
        var dt = DFLT.mortgage && DFLT.mortgage.tracks && DFLT.mortgage.tracks[k];
        var tPay = isBlank(t.payment) && +t.balance > 0 && dt ? +dt.payment || 0 : +t.payment || 0;   /* FIN-S10: never ₪0 */
        if (isBlank(t.payment) && +t.balance > 0) needsInput.push({ path: 'mortgage.tracks.' + k + '.payment', fallback: !!dt });
        if (isBlank(t.rate)) needsInput.push({ path: 'mortgage.tracks.' + k + '.rate', fallback: !!dt });
        trackCount++; mortgagePayment += tPay; homeBalance += +t.balance || 0;
        if (t.rateType === 'fixed') fixedBal += +t.balance || 0;
        if (!t.rateType || t.rateType === 'unknown') unknownTrack = true;
        if (t.months > maxMonths) maxMonths = +t.months;
      });
    }
    o.mortgagePayment = mortgagePayment;
    var od = s.overdraft || {};
    o.odInterest = round0((+od.balance || 0) * (isBlank(od.rate) ? +DFLT.overdraft.rate || 0 : +od.rate) / 1200);    /* whole ₪ before use (formulas §9.1) */

    var debts = shortDebts(s, DFLT);
    var consumer = o.odInterest, loansG = { balance: 0, count: 0, monthly: 0 }, odccG = { balance: 0, count: 0, monthly: 0 };
    var shortBal = 0, shortCount = 0;
    var t = s.touched || {};
    debts.forEach(function (d) {
      if (d.od) {
        odccG.balance += d.balance; odccG.count++; odccG.monthly += o.odInterest;
        d.monthsLeft = null; d.monthsSource = 'none'; d.endMonth = null; d.interestMonthly = o.odInterest;
      } else {
        consumer += d.payment;
        var ml = monthsLeft(d);
        d.monthsLeft = ml.months; d.monthsSource = ml.source; d.noCover = ml.noCover;
        d.endMonth = ml.months == null ? null : monthAdd(W.asOfMonth, ml.months);
        var g = d.group === 'loans' ? loansG : odccG;
        g.balance += d.balance; g.count += d.balance > 0 ? 1 : 0; g.monthly += d.payment;
      }
      d.touched = isTouched(t, d.path);
      if (d.needsPayment) needsInput.push({ path: d.path + '.payment', fallback: !d.excluded });
      if (d.needsRate) needsInput.push({ path: d.path + '.rate', fallback: !!d.rateFromDefault });
      shortBal += d.balance; if (d.balance > 0) shortCount++;
    });
    o.debts = debts;
    o.needsInput = needsInput;   /* [{ path, fallback }] empty required fields (FIN-S2/S10, QA-S9) */
    o.consumerDebtPayments = consumer;
    o.totalDebtPayments = mortgagePayment + consumer;

    /* BASE.totalDebtPayments of this set = the default state's payments (8,964 / 8,972) */
    o.baseTotalDebtPayments = baseDebtPayments(DATA, oct);
    /* FIN-B2: a "with interest" purchase the user added as a debt is already inside recorded money
       out, so its payment doesn't move the gap (spec §3.1 debtPaymentsForGap) */
    var matched = creditMatches(s, DATA), recByKey = {};
    ifiRecords(DATA, oct).forEach(function (r) { recByKey[r.key] = r; });
    o.creditMatched = matched;
    var matchedMonthly = Object.keys(matched).reduce(function (a, k) {
      var c = s.cardCredit[matched[k]]; return a + ((+(c && c.balance) > 0) ? recByKey[k].monthly : 0);
    }, 0);
    o.debtPaymentsForGap = o.totalDebtPayments - matchedMonthly;
    o.deltaDebt = o.debtPaymentsForGap - o.baseTotalDebtPayments;

    o.gap = planningIncome - (W.avgOutflow + o.deltaFixed + o.deltaDebt);
    o.gapPct = planningIncome > 0 ? o.gap / planningIncome * 100 : null;
    o.withoutDebt = o.gap + consumer;
    o.recordedAvgGap = W.recordedAvgGap;

    o.dsrTotal = planningIncome > 0 ? o.totalDebtPayments / planningIncome * 100 : null;
    o.dsrConsumer = planningIncome > 0 ? consumer / planningIncome * 100 : null;

    /* interest-free installments (decision #7: every review answer keeps the interest-free numbers) */
    var matchedItems = [];
    var asOf = W.asOfMonth, items = [], ifiLeft = 0, ifiMonthly = 0, endingSoon = 0, endingItems = [];
    ifiRecords(DATA, oct).forEach(function (r) {
      if (mIndex(r.first) > mIndex(asOf) || mIndex(r.last) < mIndex(asOf)) return;
      var n = monthDiff(r.first, asOf) + 1;
      var it = { key: r.key, id: r.id, name: r.name, merchant: r.merchant, card: r.card, monthly: r.monthly, n: n, of: r.total, left: r.monthly * (r.total - n), ends: r.last, answer: s.review && s.review[r.key] || null };
      if (matched[r.key]) { it.matched = matched[r.key]; matchedItems.push(it); return; }   /* FIN-B2: it's a debt now */
      items.push(it); ifiLeft += it.left; ifiMonthly += it.monthly;
      if (mIndex(r.last) <= mIndex('2027-02')) { endingSoon += r.monthly; endingItems.push(it); }
    });
    o.ifi = { items: items, left: ifiLeft, monthly: ifiMonthly, count: items.length, matched: matchedItems };
    o.committedMonthly = ifiMonthly;
    o.endingSoon = endingSoon; o.endingItems = endingItems;

    /* 3.3 groups */
    o.home = {
      balance: homeBalance, tracks: mg.combined ? 0 : trackCount, monthly: mortgagePayment, none: !!mg.none, combined: !!mg.combined,
      endMonth: !mg.none && !mg.combined && maxMonths > 0 ? monthAdd(asOf, maxMonths) : null,
      fixedSharePct: !mg.none && !mg.combined && !unknownTrack && homeBalance > 0 ? fixedBal / homeBalance * 100 : null
    };
    o.short = { balance: shortBal, monthly: consumer, count: shortCount };
    o.loansGroup = loansG; o.odccGroup = odccG;
    /* FIN-S4: an empty or 0 limit with a balance = limit unknown; no balance and no limit = no overdraft */
    var limKnown = +od.limit > 0, noFacility = !limKnown && !(+od.balance > 0);
    o.overdraft = { balance: +od.balance || 0, limit: +od.limit || 0, rate: +od.rate || 0, interest: o.odInterest,
      limitUnknown: !limKnown && !noFacility, none: noFacility };
    o.odUsePct = od.limit > 0 ? (+od.balance || 0) / od.limit * 100 : null;

    /* 3.4 pattern */
    var ends = W.overdraftEnds, lim = +od.limit || 0;
    o.odMonths = ends.filter(function (x) { return x > 0; }).length;
    o.odAvg = ends.reduce(function (a, b) { return a + b; }, 0) / ends.length;
    o.odAvgUsePct = lim > 0 ? o.odAvg / lim * 100 : null;
    o.odAtOrOverLimit = lim > 0 ? ends.filter(function (x) { return x >= lim; }).length : 0;   /* FIN-S4: no limit rules without a limit */
    o.odMax = Math.max.apply(null, ends);

    /* 3.5 bands */
    var B = DATA.assumptions.bands;
    o.bands = {
      gap: bandGap(o.gapPct),
      dsrTotal: bandRatio(o.dsrTotal, B.dsrTotal.comfortableBelow, B.dsrTotal.heavyFrom),
      dsrConsumer: bandRatio(o.dsrConsumer, B.dsrConsumer.comfortableBelow, B.dsrConsumer.heavyFrom),
      overdraft: o.overdraft.none ? { band: 'comfortable', at: clampAt(16.67) }                       /* FIN-S4 */
        : o.odAvgUsePct == null ? (o.odMonths <= B.overdraftPattern.comfortableMaxMonths ? { band: 'comfortable', at: clampAt(16.67) } : { band: 'stretched', at: 50 })
        : bandOverdraft(o.odMonths, o.odAvgUsePct, o.odAtOrOverLimit, B.overdraftPattern)            /* FIN-N3: unrounded */
    };
    o.pct = {
      gap: o.gapPct == null ? null : pct(Math.abs(o.gapPct), PCT_T.gap),
      dsrTotal: pct(o.dsrTotal, PCT_T.dsrTotal),
      dsrConsumer: pct(o.dsrConsumer, PCT_T.dsrConsumer),
      odAvgUse: o.odAvgUsePct == null ? null : round1(o.odAvgUsePct).toFixed(1),
      odUse: o.odUsePct == null ? null : String(round0(o.odUsePct)),
      fixedShare: o.home.fixedSharePct == null ? null : String(round0(o.home.fixedSharePct))
    };

    /* 3.6 severe + main issue */
    var SR = DATA.assumptions.severeRoute;
    o.severeReasons = [];
    if (s.missed === 'yes') o.severeReasons.push('missed');
    if (o.dsrTotal != null && o.dsrTotal >= SR.dsrTotalFrom) o.severeReasons.push('dsrTotal');
    if (o.gapPct != null && o.gapPct < SR.avgCashFlowPctBelow) o.severeReasons.push('gap');
    if (o.odAtOrOverLimit >= SR.monthsAtOrOverLimitFrom) o.severeReasons.push('overdraftLimit');
    if (planningIncome <= 0 && o.totalDebtPayments > 0) o.severeReasons.push('noIncome');
    o.severe = o.severeReasons.length > 0;
    o.route = o.severe ? 'person' : 'steps';

    var gapR = round0(o.gap);
    o.gapShort = gapR < 0;   /* FIN-N1: every "short" decision uses the displayed gap */
    var mi;
    if (o.severe) mi = { rule: 1 };
    else if (gapR < 0 && o.dsrConsumer != null && o.dsrConsumer >= B.dsrConsumer.comfortableBelow && o.withoutDebt > 0)
      mi = { rule: 2, amount: consumer, support: { up: o.withoutDebt, short: Math.abs(o.gap) } };
    else if (gapR < 0) mi = { rule: 3, amount: Math.abs(o.gap) };
    else if (o.odMonths >= 4) mi = { rule: 4 };
    else if (planningIncome > 0 && o.committedMonthly >= DATA.assumptions.mainIssueCommittedInstallmentsPct / 100 * planningIncome) mi = { rule: 5, amount: o.committedMonthly };
    else mi = { rule: 6 };
    /* rule 4 split (content §2.2/2.3, FIN-S8): 4a = some counted income varies, 4b = none does */
    var variesAny = Object.keys(income).some(function (mid) {
      if (mid !== 'household' && members[mid] && members[mid].earns === false) return false;
      return Object.keys(income[mid] || {}).some(function (k) { return income[mid][k] && income[mid][k].varies; });
    });
    if (mi.rule === 4) mi.sub = variesAny ? '4a' : '4b';
    o.mainIssue = mi;

    /* 3.7 plan steps */
    var F = s.fixed || {};
    var phoneSubs = ['mobile', 'internet', 'subscriptions'].reduce(function (a, k) { return a + (F[k] ? +F[k].amount || 0 : 0); }, 0);
    var extra = s.plan && s.plan.extra != null ? +s.plan.extra : DATA.assumptions.defaultExtraToDebt;
    o.extra = extra;
    var step1;
    if (gapR < 0) step1 = { mode: phoneSubs > 0 ? 'phoneSubs' : 'reviewFixed', amount: phoneSubs > 0 ? phoneSubs : fixedTotal };
    else if (mi.rule === 4) step1 = { mode: 'buffer' };
    else step1 = { mode: 'steady' };
    var trim = gapR < 0 ? Math.max(0, Math.abs(gapR) + extra - endingSoon) : Math.max(0, extra - gapR - endingSoon);
    var freelanceSrc = s.income && s.income.daniel && s.income.daniel.freelance;
    /* Buffer = spec §3.7 (recorded average vs leanest recorded month; scenario A keeps ₪6,000).
       NOA-08: usual = the user changed Daniel's usual month, entered = that amount, so the page can
       say the buffer uses the RECORDED average instead of quoting a number the user just replaced. */
    function buffer4() {
      var usual = isTouched(t, 'income.daniel.freelance.amount') && freelanceSrc && !isBlank(freelanceSrc.amount);
      var avg = W.freelance.avg;
      var buf = Math.max(0, Math.ceil(2 * (avg - W.freelance.lean) / 500 - 1e-9) * 500);
      return { buffer: buf, avg: avg, usual: !!usual, entered: usual ? +freelanceSrc.amount : null, lean: W.freelance.lean, leanMonth: W.freelance.leanMonth,
        shown: !!(freelanceSrc && freelanceSrc.varies && members.daniel && members.daniel.earns !== false) && buf > 0 };
    }
    o.steps = {
      phoneSubs: phoneSubs,
      step1: step1,
      step2: { budget: round0(consumer) + extra, minimums: round0(consumer), extra: extra, hidden: !(shortBal > 0) },
      whereFrom: { endingSoon: endingSoon, items: endingItems.map(function (i) { return i.key; }), trim: trim, mode: endingSoon === 0 ? 'trimOnly' : trim > 0 ? 'rest' : 'covers' },
      step3: { balance: +od.balance || 0, interest: o.odInterest, hidden: !(od.balance > 0) },
      step4: buffer4()
    };
    o.buffer = o.steps.step4.buffer;

    /* wins (top 2, in order) */
    var wins = [];
    if (oct && o.current.cashFlow > o.previous.cashFlow) wins.push('betterMonth');   /* FIN-S2: derived months (o.current / o.previous) */
    if (o.odAtOrOverLimit === 0) wins.push('overdraftBelowLimit');
    if (s.missed === 'no') wins.push('noMissed');
    if (o.home.fixedSharePct != null && o.home.fixedSharePct >= 33.3) wins.push('fixedRate');
    var noaSal = s.income && s.income.noa && s.income.noa.salary;   /* FIN-N4 */
    if (members.noa && members.noa.earns !== false && noaSal && +noaSal.amount > 0) wins.push('steadyIncome');
    o.winsAll = wins; o.wins = wins.slice(0, 2);

    /* section 4 labels: what the user changed */
    var keys = Object.keys(t);
    function any(re) { return keys.some(function (k) { return re.test(k); }); }
    var debtsTouched = any(/^(loans|cardCredit|overdraft|mortgage)(\.|$)/);
    var spendingOut = Object.keys(addedOut).length > 0;
    var householdGap = any(/^(income|members|fixed)(\.|$)/) || any(/\.payment$/) || any(/^(loans|cardCredit|mortgage\.tracks)\.[^.]+$/) || any(/^overdraft\.(balance|rate)$/) || any(/^mortgage\.(none|combined)/);
    o.changes = {
      any: keys.length > 0 || Object.keys(addedOut).length > 0,
      income: any(/^(income|members)(\.|$)/),
      fixed: any(/^fixed(\.|$)/),
      debts: debtsTouched,
      spending: spendingOut,
      gapInputs: householdGap || spendingOut,
      /* C1/C2/C6 labels ("with your changes", "as recorded"): only edits in Household details.
         Cash added in Spending changes the recorded months themselves (decision #14), so no label. */
      labels: householdGap,
      shortDebts: debts.some(function (d) { return d.touched && !(d.od && !isTouched(t, 'overdraft.balance') && !isTouched(t, 'overdraft.rate')); }) || any(/^(loans|cardCredit)\.[^.]+$/),
      mortgage: any(/^mortgage(\.|$)/)
    };
    o.est = s.est || {};
    o.missed = s.missed;
    o.review = s.review || {};
    o.reviewTodo = oct ? Object.keys(o.review).filter(function (k) { return (o.review[k] === 'unsure' || o.review[k] === 'credit') && !matched[k]; }).map(function (k) { return { key: k, answer: o.review[k] }; }) : [];
    return o;
  }

  var BASE_CACHE = {};
  function baseDebtPayments(DATA, oct) {
    var key = oct ? 'oct' : 'sep';
    if (BASE_CACHE[key] && BASE_CACHE[key].data === DATA) return BASE_CACHE[key].v;
    var d = defaults(DATA, oct);
    var p = 0;
    Object.keys(d.mortgage.tracks).forEach(function (k) { p += d.mortgage.tracks[k].payment; });
    Object.keys(d.loans).forEach(function (k) { p += d.loans[k].payment; });
    Object.keys(d.cardCredit).forEach(function (k) { p += d.cardCredit[k].payment; });
    p += round0(d.overdraft.balance * d.overdraft.rate / 1200);
    BASE_CACHE[key] = { data: DATA, v: p };
    return p;
  }

  function derive(state, DATA) {
    DATA = getData(DATA);
    var s = state || defaults(DATA, false);
    var o = deriveCore(s, DATA);
    o.payoff = o.short.balance > 0 ? payoffFor(s, DATA, null, o) : null;   /* computed even when severe; the page decides what to show */
    o.consolidation = consolidationFor(s, DATA, o);
    return o;
  }

  var api = {
    derive: derive,
    defaults: defaults,
    rollForward: rollForward,
    isTouched: isTouched,
    window: window_,
    simulate: simulate,
    payoff: function (state, DATA, extra) { DATA = getData(DATA); return payoffFor(state, DATA, extra); },
    consolidation: function (state, DATA) { DATA = getData(DATA); return consolidationFor(state, DATA); },
    scheduleCost: scheduleCost,
    creditMatches: creditMatches, lineCategory: function (DATA, id) { return lineCategory(getData(DATA), id); },
    isBlank: isBlank, rateAboveTypical: rateAboveTypical, RATE_SOFT_MAX: RATE_SOFT_MAX,
    monthsLeft: monthsLeft,
    derivedMonths: derivedMonths,
    annuity: annuity,
    round0: round0, round1: round1, round2: round2, pct: pct, PCT_THRESHOLDS: PCT_T,
    monthAdd: monthAdd, monthDiff: monthDiff, mIndex: mIndex,
    bands: { gap: bandGap, ratio: bandRatio, overdraft: bandOverdraft }
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else { root.BR = root.BR || {}; root.BR.calc = api; }
})(typeof window !== 'undefined' ? window : this);
