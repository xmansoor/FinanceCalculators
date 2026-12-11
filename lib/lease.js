/* lib/lease.js - lessee lease accounting under IFRS 16, US GAAP ASC 842 and FRS 102 Section 20.
   Pure functions, no network. The AI only reads the agreement (api/lease.js); every decision rule
   and every number here is ordinary code, so the same inputs always give the same answer.

   Time runs in whole months from the commencement date. Month j is the interval [C+j, C+j+1).
   A payment "in advance" for month j is paid at its start; "in arrears" at its end.
   The rate given is an annual effective rate (e.g. 0.065 = 6.5% a year), converted to a monthly rate. */
(function (root) {
  'use strict';

  // ---------- dates (ISO yyyy-mm-dd, worked in UTC)
  function pd(s) { var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '')); if (!m) return null; var d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])); return isNaN(d) ? null : d; }
  function fd(d) { return d.toISOString().slice(0, 10); }
  function dim(y, m) { return new Date(Date.UTC(y, m + 1, 0)).getUTCDate(); }
  function addMonths(s, n) { var d = pd(s), y = d.getUTCFullYear(), m = d.getUTCMonth() + n, day = d.getUTCDate();
    var Y = y + Math.floor(m / 12), M = ((m % 12) + 12) % 12; return fd(new Date(Date.UTC(Y, M, Math.min(day, dim(Y, M))))); }
  function addDays(s, n) { return fd(new Date(pd(s).getTime() + n * 864e5)); }
  // whole months from a to b, to the nearest month
  function months(a, b) { var A = pd(a), B = pd(b); if (!A || !B) return null;
    var n = (B.getUTCFullYear() - A.getUTCFullYear()) * 12 + B.getUTCMonth() - A.getUTCMonth();
    var base = addMonths(a, n), diff = (B - pd(base)) / 864e5; // days past the whole-month point
    if (diff >= 15) n++; else if (diff <= -15) n--; return n; }
  function monthEnd(d) { return fd(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0))); }
  // the reporting period a date falls in. yem = year-end month 1..12
  function periodEnd(s, freq, yem) { var d = pd(s), y = d.getUTCFullYear(), m = d.getUTCMonth() + 1;
    if (freq === 'month') return monthEnd(d);
    var step = freq === 'quarter' ? 3 : 12;
    for (var k = 0; k < 24; k++) { var em = ((yem - 1 + k) % 12) + 1, ey = y + Math.floor((yem - 1 + k) / 12);
      if ((em - yem + 120) % step !== 0) continue; var e = new Date(Date.UTC(ey, em, 0)); if (e >= d) return fd(e); }
    return monthEnd(d); }

  var FREQ = { monthly: 1, quarterly: 3, half: 6, annual: 12, once: 0 };
  var STD = { ifrs: 'IFRS 16', asc: 'ASC 842', frs: 'FRS 102 Section 20' };

  // Paragraph references by standard. FRS 102 references are to the section only: check the paragraph
  // numbers against the 2024 periodic review text before relying on them.
  var R = {
    lease:     { ifrs: 'IFRS 16.9, B9–B31', asc: 'ASC 842-10-15-3 to 15-16', frs: 'FRS 102 Section 20 (definition of a lease)' },
    comp:      { ifrs: 'IFRS 16.12–16', asc: 'ASC 842-10-15-28 to 15-42C', frs: 'FRS 102 Section 20 (separating components)' },
    term:      { ifrs: 'IFRS 16.18–21, B34–B41', asc: 'ASC 842-10-30-1 to 30-3, 842-10-55-23 to 55-28', frs: 'FRS 102 Section 20 (lease term)' },
    rate:      { ifrs: 'IFRS 16.26', asc: 'ASC 842-20-30-2 to 30-3', frs: 'FRS 102 Section 20 (discount rate: implicit rate, else obtainable borrowing rate)' },
    fixed:     { ifrs: 'IFRS 16.27(a)', asc: 'ASC 842-10-30-5(a)', frs: 'FRS 102 Section 20 (lease payments: fixed)' },
    index:     { ifrs: 'IFRS 16.27(b), 28', asc: 'ASC 842-10-30-5(b)', frs: 'FRS 102 Section 20 (variable payments that depend on an index or rate)' },
    variable:  { ifrs: 'IFRS 16.38(b)', asc: 'ASC 842-10-30-5, 842-20-25-6(b)', frs: 'FRS 102 Section 20 (variable payments not in the liability)' },
    rvg:       { ifrs: 'IFRS 16.27(c)', asc: 'ASC 842-10-30-5(f)', frs: 'FRS 102 Section 20 (residual value guarantees)' },
    purchase:  { ifrs: 'IFRS 16.27(d)', asc: 'ASC 842-10-30-5(c)', frs: 'FRS 102 Section 20 (purchase options)' },
    penalty:   { ifrs: 'IFRS 16.27(e)', asc: 'ASC 842-10-30-5(d)', frs: 'FRS 102 Section 20 (termination penalties)' },
    rou:       { ifrs: 'IFRS 16.23–24', asc: 'ASC 842-20-30-5', frs: 'FRS 102 Section 20 (cost of the right-of-use asset)' },
    short:     { ifrs: 'IFRS 16.5–8, B34', asc: 'ASC 842-20-25-2', frs: 'FRS 102 Section 20 (short-term leases)' },
    low:       { ifrs: 'IFRS 16.5–8, B3–B8', asc: 'not available under ASC 842', frs: 'FRS 102 Section 20 (leases of low-value assets)' },
    classify:  { ifrs: 'not applicable: one lessee model', asc: 'ASC 842-10-25-2 to 25-3', frs: 'not applicable: one lessee model' },
    dep:       { ifrs: 'IFRS 16.31–32', asc: 'ASC 842-20-35-7 to 35-8 (finance); 842-20-35-3 (operating)', frs: 'FRS 102 Section 20 (depreciation of the right-of-use asset)' },
    remeasure: { ifrs: 'IFRS 16.39–43', asc: 'ASC 842-10-35-4 to 35-5, 842-20-35-4', frs: 'FRS 102 Section 20 (reassessment of the lease liability)' },
    deposit:   { ifrs: 'IFRS 9 (financial asset, outside IFRS 16)', asc: 'ASC 310 (outside ASC 842)', frs: 'FRS 102 Section 11 (financial asset)' }
  };
  function ref(k, std) { return (R[k] || {})[std] || ''; }

  var NATURES = {
    fixed: 'Fixed rent', isf: 'In-substance fixed payment', index: 'Index-linked rent (e.g. CPI, RPI)', rate: 'Rate-linked payment (e.g. SONIA, SOFR)',
    review: 'Rent subject to open-market review', turnover: 'Turnover or sales-linked rent', usage: 'Usage or performance-linked payment',
    service: 'Service charge or maintenance', insurance: 'Insurance recharged by the lessor', tax: 'Property tax or business rates recharged',
    rvg: 'Residual value guarantee', purchase: 'Purchase option price', penalty: 'Termination penalty', incentive: 'Lease incentive from the lessor',
    deposit: 'Refundable deposit', vat: 'VAT or sales tax', idc: 'Initial direct cost', restoration: 'Reinstatement or dilapidations', other: 'Other payment'
  };

  // ---------- Step 3: is each payment a lease payment?
  function classify(l, s, ctx) {
    var std = s.std, out = function (cat, inL, why, k) { return { cat: cat, inLiab: inL, why: why, ref: k ? ref(k, std) : '', by: 'analyser' }; };
    var c;
    switch (l.nature) {
      case 'fixed': c = out('fixed', true, l.escalation && +l.escalation.pct && Math.round(+l.escalation.every) >= 1 ? 'Fixed rent with fixed uplifts of ' + (l.escalation.pct * 100).toFixed(2).replace(/\.?0+$/, '') + '% every ' + Math.round(+l.escalation.every) + ' months: every amount is known now, so all are in the liability.' : 'Fixed amounts payable for the right to use the asset.', 'fixed'); break;
      case 'isf': c = out('isf', true, 'Variable in form but unavoidable in substance, so treated as fixed.', 'fixed'); break;
      case 'index': case 'rate':
        c = out('index', true, 'Depends on an index or rate, so it is in the liability at the ' + (l.nature === 'rate' ? 'rate' : 'index') + ' level at commencement. Future changes are not anticipated' +
          (l.floorPct && s.floorAsFixed ? '; the minimum uplift of ' + (l.floorPct * 100) + '% (the floor) is unavoidable, so it is treated as an in-substance fixed increase' : '') + '.', 'index'); break;
      case 'review': c = out('review', true, 'The current rent is fixed until the next open-market review; the outcome of a future review is not anticipated.', 'fixed'); break;
      case 'turnover': case 'usage': c = out('variable', false, 'Depends on the lessee’s future sales or use, not on an index or rate, so it is not in the liability. It is expensed when incurred.', 'variable'); break;
      case 'service':
        if (l.variable) c = out('nonlease', false, 'A non-lease service that varies with actual costs, so it is expensed as incurred.', 'comp');
        else if (s.components === 'combine') c = out('fixed', true, 'Non-lease service combined with the lease component under the practical expedient, so the fixed amount is a lease payment.', 'comp');
        else c = out('nonlease', false, 'A separate non-lease service (it transfers a service, not the right to use the asset), so it is kept out of the liability and expensed as the service is received.', 'comp');
        break;
      case 'insurance': case 'tax':
        c = l.variable ? out('variable', false, 'A recharge of the lessor’s actual costs that varies, so it is a variable payment expensed when incurred.', 'variable')
          : out('fixed', true, 'A fixed recharge of the lessor’s costs. It does not transfer a separate good or service, so it is part of the consideration for the lease.', 'comp');
        break;
      case 'rvg': c = out('rvg', true, 'Only the amount expected to be payable under the guarantee is included' + (ctx.rvgExpected == null ? ' (enter it: until then nothing is included).' : '.'), 'rvg'); break;
      case 'purchase': c = s.purchaseRC ? out('purchase', true, 'The lessee is reasonably certain to exercise the purchase option, so its price is included.', 'purchase') : out('excluded', false, 'The purchase option is not reasonably certain to be exercised, so its price is excluded.', 'purchase'); break;
      case 'penalty': c = l.optionId && ctx.breakUsed === l.optionId ? out('penalty', true, 'The lease term assumes this break is exercised, so the penalty is included.', 'penalty') : out('excluded', false, 'The lease term does not assume the break is exercised, so the penalty is excluded.', 'penalty'); break;
      case 'incentive': c = out('incentive', true, 'A payment from the lessor to the lessee: it reduces the lease payments (or the cost of the right-of-use asset if received at commencement).', 'fixed'); break;
      case 'deposit': c = out('excluded', false, 'A refundable deposit is a financial asset, not a lease payment.', 'deposit'); break;
      case 'vat': c = s.vatIrrecoverable ? out('fixed', true, 'Irrecoverable VAT treated as part of the lease payments (policy selected).', 'fixed') : out('excluded', false, 'Recoverable VAT or sales tax is not a lease payment.', ''); break;
      case 'idc': c = out('idc', false, 'An initial direct cost: added to the right-of-use asset, not to the liability.', 'rou'); break;
      case 'restoration': c = out('restoration', false, 'A reinstatement obligation: a provision is recognised and added to the right-of-use asset.', 'rou'); break;
      default: c = out('excluded', false, 'Not recognised as a lease payment: review this line.', '');
    }
    if (l.override === 'in' || l.override === 'out') { var inL = l.override === 'in'; if (inL !== c.inLiab) { c.inLiab = inL; c.by = 'reviewer'; c.why = 'Reviewer override: ' + (inL ? 'included in' : 'excluded from') + ' the liability. (The analyser’s view: ' + c.why + ')'; if (inL && c.cat === 'excluded') c.cat = 'fixed'; } }
    return c;
  }

  // ---------- Step 2: lease term
  function term(s) {
    var C = s.commencement, base = s.endDate, end = base, why = [], purchaseRC = false, breakUsed = null, ext = [];
    var opts = (s.options || []).slice().sort(function (a, b) { return String(a.date || '').localeCompare(String(b.date || '')); });
    opts.forEach(function (o) {
      if (o.type === 'purchase') { purchaseRC = !!o.include; why.push({ o: o, t: (o.include ? 'Reasonably certain to be exercised' : 'Not reasonably certain to be exercised') + ': purchase option' + (o.price ? ' at ' + o.price : '') + '.' }); return; }
      if (o.type === 'extend') {
        if (o.who === 'lessor') { why.push({ o: o, t: 'Extension option held by the lessor only: it is ignored, because the lessee cannot choose to extend.' }); return; }
        if (o.include && pd(o.newEnd)) { if (o.newEnd > end) end = o.newEnd; ext.push(o); why.push({ o: o, t: 'Extension to ' + o.newEnd + ' is reasonably certain to be exercised, so it is in the lease term.' }); }
        else why.push({ o: o, t: 'Extension' + (o.newEnd ? ' to ' + o.newEnd : '') + ' is not reasonably certain to be exercised, so it is excluded.' });
        return;
      }
      if (o.type === 'break') {
        if (o.who === 'lessor') { why.push({ o: o, t: 'Break option held by the lessor only: it does not shorten the lease term.' }); return; }
        var both = o.who === 'both' && o.insignificantPenalty;
        if ((o.include || both) && pd(o.date)) {
          var bEnd = addDays(o.date, -1);
          if (bEnd < end) { end = bEnd; breakUsed = o.id; }
          why.push({ o: o, t: both ? 'Both parties can end the lease at ' + o.date + ' with no more than an insignificant penalty, so the lease is not enforceable after that date.' : 'The lessee is reasonably certain to exercise the break on ' + o.date + ', so the lease term ends there.' });
        } else why.push({ o: o, t: 'The lessee is reasonably certain not to exercise the break' + (o.date ? ' on ' + o.date : '') + ', so the term runs past it.' });
      }
    });
    // an extension beyond a break that ends the lease earlier does not apply
    ext = ext.filter(function (o) { return o.newEnd <= end || !breakUsed; });
    var N = months(C, addDays(end, 1));
    return { start: C, base: base, end: end, months: N, why: why, purchaseRC: purchaseRC || !!s.purchaseRC, breakUsed: breakUsed, ext: ext };
  }

  // ---------- turn a payment line into dated amounts
  function expand(l, s, T, cat, events) {
    var C = s.commencement, out = [], N = T.months;
    var f = FREQ[l.freq] != null ? FREQ[l.freq] : 1, adv = l.timing !== 'arrears';
    var amt = isFinite(+l.amount) ? +l.amount || 0 : 0;
    if (cat.cat === 'rvg') amt = isFinite(+s.rvgExpected) && s.rvgExpected != null ? +s.rvgExpected : 0;
    if (cat.cat === 'incentive') amt = -Math.abs(amt);
    var evs = (events || []).filter(function (e) { return e.type === 'rent' && e.lineId === l.id && pd(e.date); });
    function at(t, a, advance, date) { if (a) out.push({ t: t, adv: advance, amount: a, id: l.id, date: date }); }
    if (cat.cat === 'purchase' || cat.cat === 'rvg' || cat.cat === 'penalty') { at(N, amt, false, T.end); return out; }
    if (f === 0) {
      var t = months(C, l.start && pd(l.start) ? l.start : C);
      if (t <= 0) at(t, amt, true, l.start || C); else if (t >= N) at(N, amt, false, T.end); else at(t, amt, adv, l.start);
      return out;
    }
    var start = l.start && pd(l.start) ? l.start : C;
    var end = l.end && pd(l.end) ? l.end : T.end;
    // lines that ran to the non-cancellable end carry on through an extension that is in the term (unless the option sets its own rent)
    if (T.ext.length && l.end && l.end === T.base && !T.ext.some(function (o) { return o.rent && +o.rent.amount; })) end = T.end;
    if (end > T.end) end = T.end;
    var k0 = months(C, start), kEnd = months(C, addDays(end, 1));
    var esc = l.escalation && isFinite(+l.escalation.pct) && +l.escalation.pct > -1 && Math.round(+l.escalation.every) >= 1 ? { pct: +l.escalation.pct, every: Math.round(+l.escalation.every), from: l.escalation.from } : null;
    // a floor is a minimum annual uplift, compounded over the review interval
    if (!esc && cat.cat === 'index' && +l.floorPct > 0 && s.floorAsFixed && Math.round(+l.reviewEvery) >= 1) esc = { pct: Math.pow(1 + (+l.floorPct), (+l.reviewEvery) / 12) - 1, every: Math.round(+l.reviewEvery), from: l.reviewFrom };
    var kf = esc ? (esc.from && pd(esc.from) ? months(C, esc.from) : k0 + (+esc.every)) : 0;
    for (var k = k0; k < kEnd; k += f) {
      var a = amt;
      if (esc && k >= kf) a = amt * Math.pow(1 + (+esc.pct), Math.floor((k - kf) / (+esc.every)) + 1);
      var date = addMonths(C, k);
      for (var i = 0; i < evs.length; i++) if (evs[i].date <= date) a = +evs[i].amount;
      var len = Math.min(f, kEnd - k); // a short last period is pro-rated
      if (len < f) a = a * len / f;
      if (adv) at(k, a, true, date); else at(k + len, a, false, addDays(addMonths(C, k + len), -1));
    }
    return out;
  }

  // ---------- ASC 842 classification
  function ascClass(s, T, pvAll) {
    var a = s.asc || {}, tests = [], unknown = [];
    tests.push({ k: 'a', t: 'Ownership transfers to the lessee by the end of the term', r: !!s.ownershipTransfer });
    tests.push({ k: 'b', t: 'Purchase option the lessee is reasonably certain to exercise', r: !!T.purchaseRC });
    if (+a.econLife > 0) tests.push({ k: 'c', t: 'Lease term is a major part of the remaining economic life (75% or more used as the benchmark)', r: T.months >= 0.75 * a.econLife, d: T.months + ' of ' + a.econLife + ' months = ' + (100 * T.months / a.econLife).toFixed(1) + '%' });
    else { tests.push({ k: 'c', t: 'Lease term is a major part of the remaining economic life', r: null, d: 'Enter the asset’s remaining economic life' }); unknown.push('c'); }
    if (+a.fairValue > 0) tests.push({ k: 'd', t: 'Present value of the lease payments and any guaranteed residual is substantially all of the fair value (90% or more used as the benchmark)', r: pvAll >= 0.9 * a.fairValue, d: fmt(pvAll) + ' of ' + fmt(+a.fairValue) + ' = ' + (100 * pvAll / a.fairValue).toFixed(1) + '%' });
    else { tests.push({ k: 'd', t: 'Present value of the lease payments is substantially all of the fair value', r: null, d: 'Enter the asset’s fair value' }); unknown.push('d'); }
    tests.push({ k: 'e', t: 'The asset is so specialised it has no alternative use to the lessor', r: !!a.specialised });
    var fin = tests.some(function (x) { return x.r === true; });
    var cls = s.ascClass === 'finance' || s.ascClass === 'operating' ? s.ascClass : fin ? 'finance' : 'operating';
    return { cls: cls, tests: tests, unknown: unknown, by: s.ascClass && s.ascClass !== (fin ? 'finance' : 'operating') ? 'reviewer' : 'analyser' };
  }
  function fmt(n) { return (Math.round(n * 100) / 100).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }

  // ---------- the whole analysis
  function analyse(s) {
    var std = s.std || 'ifrs', warn = [], memo = [];
    if (!pd(s.commencement)) throw new Error('Enter the commencement date.');
    if (!pd(s.endDate)) throw new Error('Enter the end of the non-cancellable period.');
    if (s.endDate < s.commencement) throw new Error('The end date is before the commencement date.');
    var T = term(s);
    if (!(T.months > 0)) throw new Error('The lease term is less than a month.');
    if (T.months > 1200) throw new Error('The lease term is over 100 years: check the dates.');
    var annual = +(s.rate && s.rate.annual);
    if (!(annual >= 0) || annual > 1) throw new Error('Enter a discount rate between 0% and 100% a year.');
    var rm = Math.pow(1 + annual, 1 / 12) - 1;
    var ctx = { rvgExpected: s.rvgExpected, breakUsed: T.breakUsed };
    var s2 = Object.assign({}, s, { purchaseRC: T.purchaseRC });

    // extension options with their own rent become payment lines for the extension period
    var lines = (s.lines || []).slice();
    T.ext.forEach(function (o) { if (o.rent && +o.rent.amount) lines.push({ id: 'ext-' + o.id, desc: 'Rent in the extension period (' + (o.clause || 'option') + ')', nature: 'fixed', amount: +o.rent.amount, freq: o.rent.freq || 'monthly', timing: o.rent.timing || 'advance', start: addDays(T.base, 1), end: o.newEnd, clause: o.clause, quote: o.quote, synthetic: true }); });
    // the purchase price, penalty and RVG from options/inputs, if not already listed as lines
    (s.options || []).forEach(function (o) {
      if (o.type === 'purchase' && +o.price && !lines.some(function (l) { return l.nature === 'purchase'; })) lines.push({ id: 'opt-' + o.id, desc: 'Purchase option price', nature: 'purchase', amount: +o.price, freq: 'once', clause: o.clause, quote: o.quote, synthetic: true });
      if (o.type === 'break' && +o.penalty && !lines.some(function (l) { return l.nature === 'penalty' && l.optionId === o.id; })) lines.push({ id: 'pen-' + o.id, desc: 'Break penalty', nature: 'penalty', amount: +o.penalty, freq: 'once', optionId: o.id, clause: o.clause, quote: o.quote, synthetic: true });
    });

    var events = (s.events || []).filter(function (e) { return pd(e.date); }).sort(function (a, b) { return a.date.localeCompare(b.date); });
    var classed = lines.map(function (l) { var c = classify(l, s2, ctx); return Object.assign({}, l, { cls: c, label: NATURES[l.nature] || NATURES.other }); });

    function buildFlows(Tx, evs) {
      var fl = [];
      classed.forEach(function (l) { if (!l.cls.inLiab) return; expand(l, s2, Tx, l.cls, evs).forEach(function (x) { fl.push(x); }); });
      return fl;
    }
    function toArrays(fl, N) { var adv = new Float64Array(N + 1), arr = new Float64Array(N + 1), pre = 0, outside = 0;
      fl.forEach(function (x) { if (x.t <= 0 && x.adv) pre += x.amount; else if (x.t > N) outside += x.amount; else if (x.adv) adv[x.t] += x.amount; else arr[Math.max(1, x.t)] += x.amount; });
      return { adv: adv, arr: arr, pre: pre, outside: outside }; }
    function pv(A, N, r, from) { var v = 0, d = 1; for (var t = from; t <= N; t++) { var p = (t === from ? A.adv[t] : A.adv[t] + A.arr[t]); v += p / d; d *= (1 + r); } return v; }

    var flows = buildFlows(T, []);
    var A = toArrays(flows, T.months), N = T.months;
    var L0 = 0; { var d = 1; for (var t = 1; t <= N; t++) { d *= 1 + rm; L0 += (A.adv[t] + A.arr[t]) / d; } }
    var idc = classed.filter(function (l) { return l.cls.cat === 'idc'; }).reduce(function (a, l) { return a + (+l.amount || 0); }, 0) + (isFinite(+s.idc) ? +s.idc || 0 : 0);
    var restoration = isFinite(+s.restorationPV) && s.restorationPV !== null && s.restorationPV !== '' ? +s.restorationPV : 0;
    var hasRest = classed.some(function (l) { return l.cls.cat === 'restoration'; });
    var pre = A.pre; // paid at or before commencement (net of incentives received then)
    var rou0 = L0 + pre + idc + restoration;
    if (rou0 < 0) warn.push('The incentives received exceed the other amounts, so the right-of-use asset would be negative: check the incentive lines.');

    // exemptions
    var anyPurchase = (s.options || []).some(function (o) { return o.type === 'purchase'; });
    var shortOK = N <= 12 && !(std === 'asc' ? T.purchaseRC : anyPurchase);
    var shortT = s.shortTerm === 'off' ? false : s.shortTerm === 'on' ? true : shortOK;
    var lowT = std !== 'asc' && s.lowValue === 'on';
    var exempt = shortT ? 'short' : lowT ? 'low' : null;

    // ASC classification
    var pvAll = L0 + pre;
    var ac = std === 'asc' ? ascClass(s, T, pvAll) : null;
    var model = exempt ? 'exempt' : std === 'asc' && ac.cls === 'operating' ? 'operating' : 'finance';

    // depreciation period
    var life = +s.usefulLife >= 1 && +s.usefulLife <= 2400 ? Math.round(+s.usefulLife) : null;
    var toLife = !!s.ownershipTransfer || T.purchaseRC;
    var depM = toLife ? (life || N) : Math.min(N, life || N);
    if (toLife && !life) warn.push('Ownership transfers or the purchase option is reasonably certain, so the asset is depreciated over its useful life: enter the useful life (the lease term is used until then).');

    // ---------- run the schedule month by month
    var rows = [], remeas = [], L = L0, rou = rou0, r = rm, cost = 0, Ncur = N, Tcur = T, cash = A;
    var depEnd = depM, depPer = depM > 0 ? rou0 / depM : 0;
    if (model === 'operating') cost = (remain(A, 0, N) + rou0 - L0) / N;
    var totalPaid = remain(A, 0, N) + pre, varExtra = {}, ei = 0;
    for (var j = 0; j < Ncur; j++) {
      var date = addMonths(s.commencement, j);
      while (ei < events.length && model !== 'exempt') {
        var e = events[ei], ej = months(s.commencement, e.date);
        if (ej > j) break; ei++;
        if (ej < 1 || ej >= Ncur) { warn.push('The ' + (e.type === 'term' ? 'term change' : 'rent change') + ' on ' + e.date + ' is outside the lease term and was ignored.'); continue; }
        var Tn = Tcur;
        if (e.type === 'term') {
          if (!pd(e.newEnd) || e.newEnd <= date) { warn.push('The term change on ' + e.date + ' needs a new end date after it: ignored.'); continue; }
          Tn = Object.assign({}, Tcur, { end: e.newEnd, months: months(s.commencement, addDays(e.newEnd, 1)) });
        }
        var B = toArrays(buildFlows(Tn, events.slice(0, ei)), Tn.months);
        if (std === 'asc' && e.type === 'rent' && !e.resolvesContingency) {
          // ASC 842: a change in an index alone does not remeasure the liability; the extra rent is variable lease cost
          for (var q = j; q < Ncur; q++) varExtra[q] = (varExtra[q] || 0) + (B.adv[q] - cash.adv[q]) + ((B.arr[q + 1] || 0) - (cash.arr[q + 1] || 0));
          cash = B;
          remeas.push({ date: e.date, j: j, type: e.type, delta: 0, gain: 0, rate: Math.pow(1 + r, 12) - 1, note: 'Index change: under ASC 842 the liability is not remeasured for this alone; the change in rent is variable lease cost when incurred.' });
          continue;
        }
        var revised = e.type === 'term' && e.newRate != null && e.newRate !== '';
        if (e.type === 'term' && !revised) warn.push('A change in the lease term needs a revised discount rate at ' + e.date + ': enter it (the original rate is used until then).');
        var rn = revised ? Math.pow(1 + (+e.newRate), 1 / 12) - 1 : r;
        var Ln = pv(B, Tn.months, rn, j), delta = Ln - L, gain = 0;
        rou += delta; if (rou < 0) { gain = -rou; rou = 0; }
        L = Ln; r = rn; A = B; cash = B; Ncur = Tn.months; Tcur = Tn;
        for (var q2 = j; q2 < Ncur; q2++) delete varExtra[q2];
        if (model === 'finance') { depEnd = Math.max(j + 1, toLife ? (life || Ncur) : Math.min(Ncur, life || Ncur)); depPer = rou / (depEnd - j); }
        else cost = (remain(A, j, Ncur) + rou - L) / (Ncur - j);
        remeas.push({ date: e.date, j: j, type: e.type, delta: delta, gain: gain, rate: Math.pow(1 + r, 12) - 1, newL: Ln });
      }
      var pa = j === 0 ? 0 : A.adv[j], open = L, intr = (open - pa) * r, pr = A.arr[j + 1] || 0, close = open - pa + intr - pr;
      var row = { j: j, date: date, open: open, payAdv: pa, interest: intr, payArr: pr, pay: pa + pr, close: close, variable: varExtra[j] || 0 };
      if (model === 'finance') { var dep = j < depEnd ? Math.min(depPer, rou) : 0; row.rouOpen = rou; row.dep = dep; rou -= dep; row.rouClose = rou; row.cost = intr + dep; }
      else if (model === 'operating') { var am = cost - intr; row.rouOpen = rou; row.amort = am; rou -= am; row.rouClose = rou; row.cost = cost; }
      rows.push(row); L = close;
    }
    if (Math.abs(L) > 0.01 && model !== 'exempt') warn.push('The liability does not run to zero at the end (' + fmt(L) + '): check the payment dates.');
    if (model === 'finance' && rou > 0.01 && !toLife) warn.push('The right-of-use asset is not fully depreciated by the end of the term: check the useful life.');

    // exempt leases: straight-line expense, no asset or liability
    if (model === 'exempt') {
      var tot = totalPaid, per = tot / N;
      rows = rows.map(function (rw) { return { j: rw.j, date: rw.date, pay: rw.j === 0 ? (rw.pay + pre) : rw.pay, cost: per, open: 0, interest: 0, close: 0, variable: 0 }; });
      L0 = 0; rou0 = 0;
    }

    var res = { std: std, stdName: STD[std], model: model, term: T, months: Ncur, rate: { annual: annual, monthly: rm, source: (s.rate && s.rate.source) || 'ibr' },
      lines: classed, flows: flows, L0: L0, rou0: rou0, pre: pre, idc: idc, restoration: restoration, asc: ac, exempt: exempt, shortOK: shortOK,
      depMonths: depM, rows: rows, remeas: remeas, warn: warn, totalPaid: totalPaid };
    res.periods = periods(res, s.freq || 'year', +s.yem || 12);
    res.maturity = maturity(res, s, A);
    res.journals = journals(res, s);
    res.memo = memoOf(res, s, hasRest);
    return res;
  }
  // payments still to be made at the start of month j: the advance payment at j, then everything after
  function remain(A, j, N) { var x = A.adv[j] || 0; for (var t = j + 1; t <= N; t++) x += (A.adv[t] || 0) + (A.arr[t] || 0); return x; }

  // ---------- reporting periods
  function periods(res, freq, yem) {
    var out = [], cur = null;
    res.rows.forEach(function (r, i) {
      var pe = periodEnd(r.date, freq, yem);
      if (!cur || cur.end !== pe) { cur = { end: pe, from: r.date, open: r.open, interest: 0, pay: 0, dep: 0, amort: 0, cost: 0, variable: 0, rouOpen: r.rouOpen, last: i }; out.push(cur); }
      cur.interest += r.interest || 0; cur.pay += r.pay || 0; cur.dep += r.dep || 0; cur.amort += r.amort || 0; cur.cost += r.cost || 0; cur.variable += r.variable || 0;
      cur.close = r.close; cur.rouClose = r.rouClose; cur.last = i;
    });
    out.forEach(function (p) { var k = p.last + 12; var later = k < res.rows.length ? res.rows[k].close : 0; p.current = Math.max(0, p.close - later); p.nonCurrent = p.close - p.current; });
    res.remeas.forEach(function (m) { var p = out.find(function (x) { return x.from <= m.date && m.date <= x.end; }) || out.find(function (x) { return m.date <= x.end; }); if (p) { p.remeas = (p.remeas || 0) + m.delta; p.gain = (p.gain || 0) + m.gain; } });
    return out;
  }

  // undiscounted lease payments after each year end, by time band (disclosure)
  function maturity(res, s, A) {
    if (res.model === 'exempt') return [];
    var yem = +s.yem || 12, ends = [], seen = {};
    res.rows.forEach(function (r) { var e = periodEnd(r.date, 'year', yem); if (!seen[e]) { seen[e] = 1; ends.push(e); } });
    var pays = []; for (var t = 1; t < A.adv.length; t++) { if (A.adv[t]) pays.push({ d: addMonths(s.commencement, t), a: A.adv[t] }); if (A.arr[t]) pays.push({ d: addDays(addMonths(s.commencement, t), -1), a: A.arr[t] }); }
    return ends.map(function (e) {
      var b = [0, 0, 0, 0, 0, 0];
      pays.forEach(function (p) { if (p.d <= e) return; var y = 0; while (y < 5 && p.d > addMonths(e, 12 * (y + 1))) y++; b[y] += p.a; });
      return { end: e, bands: b, total: b.reduce(function (x, y) { return x + y; }, 0) };
    });
  }

  // ---------- suggested journals
  function journals(res, s) {
    var J = [], C = s.commencement, op = res.model === 'operating';
    function j(date, label, lines, note) { J.push({ date: date, label: label, lines: lines.filter(function (l) { return Math.abs(l[1]) > 0.004 || Math.abs(l[2]) > 0.004; }), note: note || '' }); }
    if (res.model === 'exempt') {
      res.periods.forEach(function (p) { var acc = p.cost - p.pay;
        j(p.end, 'Period to ' + p.end, [[res.exempt === 'short' ? 'Short-term lease expense' : 'Low-value lease expense', p.cost, 0], ['Cash / bank', 0, p.pay], [acc >= 0 ? 'Accruals' : 'Prepayments', acc >= 0 ? 0 : -acc, acc >= 0 ? acc : 0]]); });
      return J;
    }
    var preCash = Math.max(0, res.pre), inc = Math.max(0, -res.pre);
    j(C, 'At commencement', [['Right-of-use asset', res.rou0, 0], ['Lease liability', 0, res.L0], ['Cash / bank (paid at or before commencement' + (res.idc ? ', and initial direct costs' : '') + ')', inc, preCash + res.idc], ['Provision for reinstatement', 0, res.restoration]]);
    res.periods.forEach(function (p) {
      var L = [];
      if (op) { L.push(['Operating lease cost', p.cost, 0], ['Lease liability (interest accretion)', 0, p.interest]); L.push(p.amort >= 0 ? ['Right-of-use asset (amortisation)', 0, p.amort] : ['Right-of-use asset', -p.amort, 0]); }
      else { L.push([res.std === 'asc' ? 'Interest expense on lease liability' : 'Finance cost: interest on lease liability', p.interest, 0], ['Lease liability', 0, p.interest]);
        L.push(['Depreciation of right-of-use asset', p.dep, 0], ['Right-of-use asset: accumulated depreciation', 0, p.dep]); }
      L.push(['Lease liability', p.pay, 0], ['Cash / bank', 0, p.pay]);
      if (p.variable) L.push(['Variable lease cost', p.variable, 0], ['Cash / bank', 0, p.variable]);
      if (p.remeas) L.push(p.remeas > 0 ? ['Right-of-use asset (remeasurement)', p.remeas, 0] : ['Right-of-use asset (remeasurement)', 0, -p.remeas - (p.gain || 0)], p.remeas > 0 ? ['Lease liability (remeasurement)', 0, p.remeas] : ['Lease liability (remeasurement)', -p.remeas, 0]);
      if (p.gain) L.push(['Gain on remeasurement (profit or loss)', 0, p.gain]);
      j(p.end, 'Period to ' + p.end, L);
    });
    return J;
  }

  // ---------- the judgement memo
  function memoOf(res, s, hasRest) {
    var std = res.std, M = [], src = s.source || {};
    function m(step, title, concl, basis, k, by, quote) { M.push({ step: step, title: title, conclusion: concl, basis: basis, ref: k ? ref(k, std) : '', by: by || 'analyser', quote: quote || '' }); }
    var il = s.isLease || {};
    m(1, 'Is it a lease?', il.override === 'no' ? 'Not a lease (reviewer’s judgement).' : 'Yes: the contract conveys the right to control the use of an identified asset for a period in exchange for consideration.',
      (il.basis || 'Identified asset, no substantive substitution right, and the lessee directs the use and gets substantially all the economic benefits.'), 'lease', il.override ? 'reviewer' : 'analyser', il.quote);
    m(1, 'Components', s.components === 'combine' ? 'Non-lease components combined with the lease (practical expedient elected).' : 'Non-lease components (e.g. services) separated and kept out of the lease liability.', 'Based on the services and prices in the agreement.', 'comp', s.componentsBy || 'analyser');
    m(2, 'Lease term', res.term.start + ' to ' + res.term.end + ' (' + res.term.months + ' months).',
      ['Non-cancellable period to ' + res.term.base + '.'].concat(res.term.why.map(function (w) { return w.t + (w.o.include !== w.o.aiInclude && w.o.aiInclude != null ? ' (reviewer changed this)' : ''); })).join(' '), 'term',
      res.term.why.some(function (w) { return w.o.aiInclude != null && w.o.include !== w.o.aiInclude; }) ? 'reviewer' : 'analyser');
    res.lines.forEach(function (l) { M.push({ step: 3, title: 'Payment: ' + (l.desc || l.label), conclusion: (l.cls.inLiab ? 'In the lease liability' : 'Not in the lease liability') + ' (' + l.label.toLowerCase() + ').', basis: l.cls.why, ref: l.cls.ref, by: l.cls.by, quote: l.quote || '', clause: l.clause || '' }); });
    var rs = res.rate.source, rateTxt = { implicit: 'Interest rate implicit in the lease (stated or readily determinable).', ibr: std === 'frs' ? 'The lessee’s obtainable borrowing rate (the implicit rate is not readily determinable).' : 'The lessee’s incremental borrowing rate (the implicit rate is not readily determinable).', rf: 'Risk-free rate for the lease term (private company election).', manual: 'Rate entered by the reviewer.' }[rs] || '';
    m(4, 'Discount rate', (res.rate.annual * 100).toFixed(3).replace(/0+$/, '').replace(/\.$/, '') + '% a year (' + (res.rate.monthly * 100).toFixed(4) + '% a month).', rateTxt, 'rate', s.rateBy || (rs === 'implicit' ? 'analyser' : 'reviewer'));
    if (rs === 'rf' && std !== 'asc') res.warn.push('The risk-free rate election is only available to private companies under ASC 842.');
    if (res.exempt) m(5, 'Recognition exemption', (res.exempt === 'short' ? 'Short-term lease' : 'Low-value asset') + ': no asset or liability; payments expensed on a straight-line basis.', res.exempt === 'short' ? 'Lease term of 12 months or less' + (std === 'asc' ? ' and no purchase option reasonably certain to be exercised.' : ' with no purchase option.') : 'Underlying asset of low value when new (reviewer judgement).', res.exempt === 'short' ? 'short' : 'low', s.shortTerm || s.lowValue === 'on' ? 'reviewer' : 'analyser');
    else {
      m(5, 'Initial measurement', 'Lease liability ' + fmt(res.L0) + '; right-of-use asset ' + fmt(res.rou0) + '.',
        'Liability = present value of the lease payments not paid at commencement. Asset = liability + payments at or before commencement (' + fmt(res.pre) + ') + initial direct costs (' + fmt(res.idc) + ')' + (res.restoration || hasRest ? ' + reinstatement provision (' + fmt(res.restoration) + ')' : '') + '.', 'rou');
      if (hasRest && !res.restoration) res.warn.push('The agreement has a reinstatement obligation: enter the present value of the expected cost so it is added to the asset and a provision recognised.');
    }
    if (std === 'asc' && res.asc && !res.exempt) {
      m(6, 'Classification', res.asc.cls === 'finance' ? 'Finance lease.' : 'Operating lease.', res.asc.tests.map(function (t) { return '(' + t.k + ') ' + t.t + ': ' + (t.r === null ? 'not tested, ' + t.d.toLowerCase() : t.r ? 'met' : 'not met') + (t.d && t.r !== null ? ' (' + t.d + ')' : '') + '.'; }).join(' '), 'classify', res.asc.by);
      if (res.asc.unknown.length && res.asc.cls === 'operating') res.warn.push('Classification tests (' + res.asc.unknown.join(', ') + ') need the asset’s economic life and fair value: the lease is shown as operating until they are entered.');
    }
    if (!res.exempt) m(6, 'Subsequent measurement', res.model === 'operating' ? 'Single straight-line lease cost of ' + fmt(res.rows[0] ? res.rows[0].cost : 0) + ' a month; the asset is the balancing figure.' : 'Interest on the liability at the monthly rate; the asset is depreciated straight line over ' + res.depMonths + ' months.', res.model === 'operating' ? 'ASC 842 operating lease: cost = total lease payments plus initial direct costs, less incentives, spread evenly; reset at any remeasurement.' : (s.ownershipTransfer || res.term.purchaseRC ? 'Ownership transfers or the purchase option is reasonably certain, so over the asset’s useful life.' : 'Over the shorter of the lease term and the useful life.'), 'dep');
    res.remeas.forEach(function (r) { M.push({ step: 7, title: 'Remeasurement on ' + r.date, conclusion: r.note || ((r.delta >= 0 ? 'Liability increased by ' : 'Liability reduced by ') + fmt(Math.abs(r.delta)) + ', adjusting the asset' + (r.gain ? '; ' + fmt(r.gain) + ' taken to profit or loss because the asset reached zero' : '') + '.'), basis: r.type === 'term' ? 'Change in the lease term: remeasured with a revised discount rate (' + (r.rate * 100).toFixed(3) + '%).' : 'Change in payments from an index or rent review: remeasured with the unchanged discount rate.', ref: ref('remeasure', std), by: 'reviewer' }); });
    return M;
  }

  root.FQLease = { analyse: analyse, classify: classify, term: term, months: months, addMonths: addMonths, addDays: addDays, periodEnd: periodEnd, NATURES: NATURES, STD: STD, ref: ref, fmt: fmt };
})(typeof window !== 'undefined' ? window : globalThis);
