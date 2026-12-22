/* =============================================================================
   Breathing Room – bind.js  (BR.fmt, BR.bind)
   -----------------------------------------------------------------------------
   Fills page elements from the derived numbers (BR.calc.derive). Markup keeps the
   reviewed text as its no-JS default; attributes say what to fill. Copy stays in
   the HTML (content-owned); only numbers, months and labels come from here.

   FORMATTERS (same output as the current pages)
     BR.fmt.money(-1500)      "₪1,500"      absolute value, whole ₪, half away from zero
     BR.fmt.signed(-1500)     "−₪1,500"     true minus (U+2212), no plus sign
     BR.fmt.money2(1031.44)   "₪1,031.44"
     BR.fmt.int(75069.4)      "75,069"
     BR.fmt.pct(37.84, 'dsrTotal')  "37.8%"  1 decimal, 2 if it lands on a band threshold
                                             (kinds: gap, dsrTotal, dsrConsumer; none = plain 1 decimal).
                                             Shows the absolute value: the gap % is written without a sign.
     BR.fmt.pct0(65.09)       "65%"
     BR.fmt.month('2049-03')      "Mar 2049"
     BR.fmt.monthLong('2026-09')  "September 2026"
     BR.fmt.monthName('2026-09')  "September"

   BINDING
     BR.bind(root?, view?)  root defaults to document, view to BR.state.derive().
                            Call it FIRST in a page's inline script (before code that caches DOM HTML).
                            Skips anything inside .ref, #ref, #ref-states and [data-no-bind].
     Attributes:
       data-bind="short.balance"            textContent = formatted value
       data-fmt="signed"                    formatter: money | signed | money2 | int | pct | pct:dsrTotal |
                                            pct0 | month | monthLong | monthName | text
                                            (default: guessed from the key – *Pct / dsr* -> pct, 'YYYY-MM' -> month,
                                            other numbers -> money, strings -> text)
       data-tpl="Based on … of {planningIncome} ({window})."
                                            innerHTML from a template; {path} or {path|fmt}. Values are escaped.
       data-bind-label="Loans, filled: {loansGroup.balance} …"    aria-label from a template
       data-bind-var="--w:consolidation.bars.monthly; --at:bands.dsrTotal.at"
                                            CSS custom properties; numbers get a "%" suffix
       data-show-if="oct" | "!oct" | "mainIssue.rule=2" | "bands.gap.band!=comfortable"
       data-hide-if="…"                     same expressions, inverted
     A path that resolves to undefined leaves the element untouched (its reviewed default stays).

   VIEW HELPERS (BR.ui) – shared by the app pages
     BR.ui.band('stretched')        { key, label: 'Stretched', step: 2 }   (labels: _shared.md 'Band labels')
     BR.ui.chip(el, band)           band chip: Comfortable = blue chip; Stretched / Heavy = amber chip with the diamond
     BR.ui.scale(el, band, at)      three segments: 'on' on the band's segment; marker --at (whole %)
     BR.ui.scaleLabels(el, band)    'on' on the matching label span
     BR.ui.plural(n, 'debt')        '1 debt' / '5 debts'
     BR.ui.esc(s)                   HTML-escape
     BR.ui.editHref(step, from)     'household-step.html?mode=edit&from=debts#step-6' (decision #5)
     BR.ui.addDebtHref(key, from)   'household-step.html?mode=edit&from=plan&credit=cookware#step-7'
                                    (NOA-03: the "Add it as a debt" link carries the review item)
   ========================================================================== */
(function (root) {
  'use strict';
  var BR = root.BR = root.BR || {};
  var MINUS = '−';
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var MONL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  function r0(x) { return x < 0 ? -Math.round(-x) : Math.round(x); }
  function group(n) { return Math.abs(n).toLocaleString('en-US'); }
  function ym(s) { var p = String(s).split('-'); return { y: p[0], m: +p[1] - 1 }; }
  var calc = BR.calc;

  var fmt = {
    money: function (n) { return n == null || isNaN(n) ? '–' : '₪' + group(r0(n)); },
    signed: function (n) { if (n == null || isNaN(n)) return '–'; var v = r0(n); return (v < 0 ? MINUS : '') + '₪' + group(v); },
    money2: function (n) { return n == null || isNaN(n) ? '–' : '₪' + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); },
    int: function (n) { return n == null || isNaN(n) ? '–' : (r0(n) < 0 ? MINUS : '') + group(r0(n)); },
    pct: function (v, kind) {
      if (v == null || isNaN(v)) return '–';
      var t = calc && calc.PCT_THRESHOLDS[kind];
      var s = calc ? calc.pct(Math.abs(v), t || []) : (Math.round(Math.abs(v) * 10) / 10).toFixed(1);
      return s + '%';
    },
    pct0: function (v) { return v == null || isNaN(v) ? '–' : r0(v) + '%'; },
    month: function (s) { if (!s) return '–'; var d = ym(s); return MON[d.m] + ' ' + d.y; },
    monthLong: function (s) { if (!s) return '–'; var d = ym(s); return MONL[d.m] + ' ' + d.y; },
    monthName: function (s) { if (!s) return '–'; return MONL[ym(s).m]; },
    text: function (v) { return v == null ? '' : String(v); }
  };
  BR.fmt = fmt;

  function get(view, path) {
    var p = String(path).trim().split('.'), o = view;
    for (var i = 0; i < p.length; i++) { if (o == null) return undefined; o = o[p[i]]; }
    return o;
  }
  function format(value, f, path) {
    if (f) {
      var bits = f.split(':'), name = bits[0];
      if (name === 'pct') return fmt.pct(value, bits[1] || lastKey(path));
      return (fmt[name] || fmt.text)(value);
    }
    if (typeof value === 'number') {
      var k = lastKey(path);
      if (/pct$|^dsr/i.test(k) || /^pct\./.test(path)) return fmt.pct(value, k);
      return fmt.money(value);
    }
    if (typeof value === 'string' && /^\d{4}-\d{2}$/.test(value)) return fmt.month(value);
    return fmt.text(value);
  }
  function lastKey(path) { var p = String(path || '').split('.'); return p[p.length - 1]; }
  function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }

  function tpl(str, view, escape) {
    var missing = false;
    var out = str.replace(/\{([\w.]+)(?:\|([\w:]+))?\}/g, function (m, path, f) {
      var v = get(view, path);
      if (v === undefined) { missing = true; return m; }
      var t = format(v, f, path);
      return escape ? esc(t) : t;
    });
    return missing ? null : out;
  }
  function test(expr, view) {
    expr = String(expr).trim();
    var neg = false;
    if (expr.charAt(0) === '!') { neg = true; expr = expr.slice(1); }
    var m = /^([\w.]+)\s*(!=|=)\s*(.*)$/.exec(expr), r;
    if (m) { var v = get(view, m[1]); r = String(v) === m[3].trim(); if (m[2] === '!=') r = !r; }
    else { var x = get(view, expr); r = !!x && !(Array.isArray(x) && !x.length); }
    return neg ? !r : r;
  }

  var SKIP = '.ref, #ref, #ref-states, [data-no-bind]';
  function each(rootEl, sel, fn) {
    var list = rootEl.querySelectorAll(sel);
    for (var i = 0; i < list.length; i++) { if (!list[i].closest(SKIP)) fn(list[i]); }
  }

  function bind(rootEl, view) {
    rootEl = rootEl || root.document;
    view = view || (BR.state ? BR.state.derive() : null);
    if (!rootEl || !view) return view;
    each(rootEl, '[data-bind]', function (el) {
      var path = el.getAttribute('data-bind'), v = get(view, path);
      if (v !== undefined) el.textContent = format(v, el.getAttribute('data-fmt'), path);
    });
    each(rootEl, '[data-tpl]', function (el) {
      var h = tpl(el.getAttribute('data-tpl'), view, true);
      if (h != null) el.innerHTML = h;
    });
    each(rootEl, '[data-bind-label]', function (el) {
      var t = tpl(el.getAttribute('data-bind-label'), view, false);
      if (t != null) el.setAttribute('aria-label', t);
    });
    each(rootEl, '[data-bind-var]', function (el) {
      el.getAttribute('data-bind-var').split(';').forEach(function (pair) {
        var i = pair.indexOf(':'); if (i < 0) return;
        var prop = pair.slice(0, i).trim(), v = get(view, pair.slice(i + 1).trim());
        if (v === undefined || v === null) return;
        el.style.setProperty(prop, typeof v === 'number' ? v + '%' : String(v));
      });
    });
    each(rootEl, '[data-show-if]', function (el) { el.hidden = !test(el.getAttribute('data-show-if'), view); });
    each(rootEl, '[data-hide-if]', function (el) { el.hidden = test(el.getAttribute('data-hide-if'), view); });
    return view;
  }

  var BANDS = { comfortable: { key: 'comfortable', label: 'Comfortable', step: 1 }, stretched: { key: 'stretched', label: 'Stretched', step: 2 }, heavy: { key: 'heavy', label: 'Heavy', step: 3 } };
  BR.ui = {
    band: function (b) { return BANDS[b] || BANDS.stretched; },
    chip: function (el, b) {
      if (!el) return; var B = BR.ui.band(b);
      el.classList.toggle('chip-blue', B.key === 'comfortable'); el.classList.toggle('chip-amber', B.key !== 'comfortable');
      el.innerHTML = (B.key === 'comfortable' ? '' : '<i class="dia"></i>') + B.label;
    },
    scale: function (el, b, at) {
      if (!el) return; var B = BR.ui.band(b), segs = el.querySelectorAll(':scope > i');
      for (var i = 0; i < segs.length; i++) segs[i].classList.toggle('on', i === B.step - 1);
      var mk = el.querySelector('.bubble-mk'); if (mk && at != null) mk.style.setProperty('--at', at + '%');
    },
    scaleLabels: function (el, b) {
      if (!el) return; var B = BR.ui.band(b), sp = el.querySelectorAll(':scope > span');
      if (sp.length === 3) for (var i = 0; i < 3; i++) sp[i].classList.toggle('on', i === B.step - 1);
    },
    plural: function (n, word, many) { return n + ' ' + (n === 1 ? word : (many || word + 's')); },
    esc: esc,
    editHref: function (step, from) { return 'household-step.html?mode=edit' + (from ? '&from=' + from : '') + '#step-' + step; },
    addDebtHref: function (key, from) { return 'household-step.html?mode=edit' + (from ? '&from=' + from : '') + '&credit=' + encodeURIComponent(key) + '#step-7'; }
  };
  BR.bind = bind;
  BR.bind.format = format;
  BR.bind.template = function (str, view) { return tpl(str, view || BR.state.derive(), false); };
  BR.bind.get = get;
})(typeof window !== 'undefined' ? window : this);
