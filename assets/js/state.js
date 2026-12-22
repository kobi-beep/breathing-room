/* =============================================================================
   Breathing Room – state.js  (BR.state)
   -----------------------------------------------------------------------------
   One shared state for the whole prototype, kept in sessionStorage['br-state']
   (JSON). It lasts until the tab is closed. Nothing leaves the browser.
   Needs data.js and calc.js loaded first (defaults and the October roll-forward
   live in calc.js so they can be unit-tested in Node).

   Load order on every page:
     <script src="assets/js/data.js"></script>
     <script src="assets/js/calc.js"></script>
     <script src="assets/js/state.js"></script>
     <script src="assets/js/bind.js"></script>

   STATE SHAPE (keys as named in docs/finance/stage4-derived-numbers.md §1)
     { v: 1,
       oct: false,                                  // October statement added (sticky, decision #1)
       review: { hotel, cookware },                 // 'interest_free' | 'unsure' | 'credit'
       plan: { extra: 500 },                        // what-if, 0–2,000 step 100
       touched: { 'loans.car.balance': true, … },   // field paths the user changed (vs. the current set's default)
       est: { 'loans.car.rate': true, … },          // "I don't know" estimates
       members: { noa:{name,age,earns}, daniel, maya, itai, p5… },
       income: { noa:{salary:{name,amount,varies}}, daniel:{freelance,teaching}, household:{childAllowance} },
       fixed: { arnona:{name,amount,via:'bank'|'card'}, mortgageInsurance, healthFund, tzaharon, vaad, mobile, internet, subscriptions, chugim },
       mortgage: { tracks:{ prime|kalatz|katz:{name,balance,rate,cpi,payment,months,rateType} }, none:false, combined:null|{balance,payment} },
       loans: { car|personal:{type,name,short,balance,rate,rateType,cpi,payment,months,via,balloon,earlyFee} },
       overdraft: { limit, balance, rate },
       cardCredit: { revolving|kredit:{card,kind:'rev'|'kredit',name,short,balance,rate,payment,months,earlyFee} },
       missed: 'no' | 'yes' | 'skip',              // default 'no' counts as "not answered" until ui.missedAnswered
       spending: { added:[{id,month:'2026-09',date,name,amount,category}], moved:{lineId:category}, removed:[id] },
       reviewCats: { lineId: category },            // category answers from statement review
       ui: { missedAnswered: true }                 // optional; household-step sets it once the user picks a
                                                    // missed-payment answer, so a chosen "no" isn't shown as
                                                    // unanswered. UI memory only: never a number input, never "touched".
     }
     LINE ID (shared by reviewCats, spending.moved and spending.removed): one statement line is
       'YYYY-MM|date|merchant|amount'   e.g. '2026-09|2026-09-03|StreamFlix|60'
       (a summary line without its own merchant: 'YYYY-MM|sum|category|amount')
     = the statement month, the line's ISO date and merchant exactly as listed, and the amount as a
     plain JS number (String(amount): no ₪, no thousands separator, no trailing zeros). Added cash
     expenses use their own `id` instead.
     The user's name stays in sessionStorage['br-name'] (written by sign-up, read by every page).

   API
     BR.state.get()                  -> deep copy of the whole state
     BR.state.get('loans.car')       -> deep copy of one value (undefined if missing)
     BR.state.set(path, value[, {touch:false}])
                                     -> true if it changed. Marks `touched[path]`, or clears it when the
                                        value equals the default of the current set. A whole-number entry
                                        equal to the shown rounded value (38,913 for 38,912.67) is a no-op.
     BR.state.add(path, obj)         -> add an item, e.g. add('loans.p3', {...}); marks touched
     BR.state.remove(path)           -> remove an item, e.g. remove('loans.personal'); marks touched
     BR.state.update(fn)             -> fn(draft) mutates a copy, then it is saved (no touched handling)
     BR.state.touch(path) / untouch(path) / isTouched(prefix)
     BR.state.addOctober()           -> October statement confirmed: roll forward (spec 1.3), idempotent
     BR.state.defaults()             -> default state of the current set (Sep, or Oct once added)
     BR.state.subscribe(fn)          -> fn(state) after every save; returns an unsubscribe function
     BR.state.derive()               -> BR.calc.derive(current state)
     BR.state.name() / setName(n)    -> the 'br-name' value ('' if none; pages fall back to "Noa")
     BR.state.persistent             -> false if sessionStorage is blocked (in-memory only)
     BR.reset([{name:true}])         -> clear the state (and br-name only if asked)
     BR.startOver()                  -> reset, then go to overview.html?reset (the Demo note "Start over" link)
     BR.state.wasReset               -> true on the page load that handled ?reset (Overview shows the
                                        "Started over" toast, content stage4-states §9)

   URL ON LOAD (decision #3: the URL wins, then it is saved)
     ?reset                -> reset first, then `reset` is removed from the address bar
     added=oct | oct=1     -> addOctober()
     unsure=hotel,cookware -> those answers become 'unsure'; other 'unsure' answers go back to
                              'interest_free' ('credit' answers are kept unless listed). October only.
     extra=700             -> plan.extra (clamped 0–2,000, step 100)
     Not stored (navigation or one-off events): toast, added=1, states, from, mode, month, category,
     view, paid, tx, and every #hash.
   ========================================================================== */
(function (root) {
  'use strict';
  var BR = root.BR = root.BR || {};
  if (!BR.DATA || !BR.calc) { if (root.console) console.error('state.js: load data.js and calc.js first'); return; }
  var KEY = 'br-state', NAME_KEY = 'br-name', VERSION = 1;
  var calc = BR.calc, DATA = BR.DATA;

  /* ---------------------------------------------------------- storage */
  var memory = {}, persistent = true;
  function sget(k) { try { return root.sessionStorage.getItem(k); } catch (e) { persistent = false; return memory[k] == null ? null : memory[k]; } }
  function sset(k, v) { try { root.sessionStorage.setItem(k, v); } catch (e) { persistent = false; memory[k] = v; } }
  function sdel(k) { try { root.sessionStorage.removeItem(k); } catch (e) { persistent = false; } delete memory[k]; }

  function clone(o) { return o === undefined ? undefined : JSON.parse(JSON.stringify(o)); }
  function equal(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
  function parts(path) { return String(path).split('.'); }
  function getPath(o, path) { var p = parts(path); for (var i = 0; i < p.length; i++) { if (o == null) return undefined; o = o[p[i]]; } return o; }
  function setPath(o, path, v) { var p = parts(path); for (var i = 0; i < p.length - 1; i++) { if (o[p[i]] == null || typeof o[p[i]] !== 'object') o[p[i]] = {}; o = o[p[i]]; } o[p[p.length - 1]] = v; }
  function delPath(o, path) { var p = parts(path); for (var i = 0; i < p.length - 1; i++) { o = o && o[p[i]]; } if (o) delete o[p[p.length - 1]]; }

  var cur = null, subs = [];
  function load() {
    var raw = sget(KEY), s = null;
    if (raw) { try { s = JSON.parse(raw); } catch (e) { s = null; } }
    if (!s || s.v !== VERSION || !s.members) s = calc.defaults(DATA, false);   /* missing / unreadable / old = defaults */
    return s;
  }
  function save() {
    sset(KEY, JSON.stringify(cur));
    var snap = clone(cur);
    subs.slice().forEach(function (fn) { try { fn(snap); } catch (e) { if (root.console) console.error(e); } });
  }
  function defaultsNow() { return calc.defaults(DATA, !!cur.oct); }

  /* ---------------------------------------------------------- API */
  var api = {
    KEY: KEY, NAME_KEY: NAME_KEY,
    get persistent() { return persistent; },
    get: function (path) { return path == null ? clone(cur) : clone(getPath(cur, path)); },
    defaults: function () { return defaultsNow(); },
    set: function (path, value, opts) {
      opts = opts || {};
      var old = getPath(cur, path);
      if (typeof value === 'number' && typeof old === 'number' &&
          (value === old || (value === Math.round(value) && calc.round0(old) === value && old !== Math.round(old)))) return false;   /* spec 1.1 no-op */
      if (equal(old, value)) return false;
      setPath(cur, path, clone(value));
      if (opts.touch !== false && !/^(oct|review|plan|touched|est|spending|reviewCats|ui)(\.|$)/.test(path)) {
        if (equal(getPath(defaultsNow(), path), value)) delete cur.touched[path]; else cur.touched[path] = true;
      }
      save(); return true;
    },
    add: function (path, obj) { setPath(cur, path, clone(obj)); cur.touched[path] = true; save(); return true; },
    remove: function (path) {
      if (getPath(cur, path) === undefined) return false;
      delPath(cur, path);
      Object.keys(cur.touched).forEach(function (k) { if (k.indexOf(path + '.') === 0) delete cur.touched[k]; });
      cur.touched[path] = true; save(); return true;
    },
    update: function (fn) { var d = clone(cur); var r = fn(d); cur = r && typeof r === 'object' ? r : d; save(); return clone(cur); },
    touch: function (path) { cur.touched[path] = true; save(); },
    untouch: function (path) { delete cur.touched[path]; save(); },
    isTouched: function (prefix) { return calc.isTouched(cur.touched, prefix); },
    addOctober: function () { if (cur.oct) return false; cur = calc.rollForward(cur, DATA); save(); return true; },
    subscribe: function (fn) { subs.push(fn); return function () { subs = subs.filter(function (f) { return f !== fn; }); }; },
    derive: function () { return calc.derive(cur, DATA); },
    name: function () { return (sget(NAME_KEY) || '').trim(); },
    setName: function (n) { sset(NAME_KEY, (n || '').trim() || 'Noa'); },
    reset: function (opts) {
      sdel(KEY);
      if (opts && opts.name) sdel(NAME_KEY);
      cur = calc.defaults(DATA, false);
      save();
    }
  };
  BR.state = api;
  BR.reset = api.reset;
  BR.startOver = function () { api.reset(); root.location.href = 'overview.html?reset'; };
  api.wasReset = false;

  /* ---------------------------------------------------------- load + URL migration */
  cur = load();
  (function fromUrl() {
    var q;
    try { q = new URLSearchParams(root.location.search); } catch (e) { return; }
    var changed = false;
    if (q.has('reset')) {
      sdel(KEY); cur = calc.defaults(DATA, false); changed = true; api.wasReset = true;
      q.delete('reset');
      try {
        var qs = q.toString();
        root.history.replaceState(root.history.state, '', root.location.pathname + (qs ? '?' + qs : '') + root.location.hash);
      } catch (e) { /* file:// in some browsers: leave the address as is */ }
    }
    if (q.get('added') === 'oct' || q.get('oct') === '1') {
      if (!cur.oct) { cur = calc.rollForward(cur, DATA); changed = true; }
    }
    if (q.has('unsure') && cur.oct) {
      var list = (q.get('unsure') || '').split(',').map(function (x) { return x.trim(); }).filter(Boolean);
      Object.keys(cur.review).forEach(function (k) {
        var want = list.indexOf(k) >= 0 ? 'unsure' : (cur.review[k] === 'unsure' ? 'interest_free' : cur.review[k]);
        if (cur.review[k] !== want) { cur.review[k] = want; changed = true; }
      });
    }
    if (q.has('extra')) {
      var x = Math.max(0, Math.min(2000, Math.round((+q.get('extra') || 0) / 100) * 100));
      if (cur.plan.extra !== x) { cur.plan.extra = x; changed = true; }
    }
    if (changed || !sget(KEY)) sset(KEY, JSON.stringify(cur));
  })();

  /* "Start over" link in the Demo note (decision #2). The href (overview.html?reset) works on its own;
     the click handler also clears the state before leaving, for browsers that don't share
     sessionStorage between file:// pages. */
  if (root.document) {
    root.document.addEventListener('click', function (e) {
      var a = e.target && e.target.closest && e.target.closest('[data-start-over]');
      if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      BR.startOver();
    });
  }
})(typeof window !== 'undefined' ? window : this);
