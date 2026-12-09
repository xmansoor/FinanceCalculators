/* lib/tax.js - UK corporation tax recomputation and tax note checks.
   Shared by tax.html and the Excel add-in (addin/taskpane.html). Pure functions, no network.

   Rates (gov.uk "Corporation Tax rates and allowances", checked December 2026):
   - financial years 2023 to 2026: small profits rate 19% (augmented profits up to £50,000), main rate 25%
     (over £250,000), marginal relief in between with the standard fraction 3/200;
   - financial year 2022 and earlier: one rate of 19%.
   Financial year N runs from 1 April N to 31 March N+1. Years after FY2026 are assumed unchanged (flagged).
   Limits are divided by (1 + associated companies) and apportioned by the days of the period in each financial year. */
(function (root) {
  'use strict';
  var LAST_KNOWN_FY = 2026;
  function fyRates(fy) {
    if (fy <= 2022) return { small: 0.19, main: 0.19, lower: 0, upper: 0, frac: 0, known: true };
    return { small: 0.19, main: 0.25, lower: 50000, upper: 250000, frac: 3 / 200, known: fy <= LAST_KNOWN_FY };
  }
  function d(s) { return new Date(s + 'T00:00:00Z'); }
  function iso(x) { return x.toISOString().slice(0, 10); }
  function days(a, b) { return Math.round((d(b) - d(a)) / 864e5) + 1; } // inclusive
  function fyOf(s) { var x = d(s); return x.getUTCMonth() >= 3 ? x.getUTCFullYear() : x.getUTCFullYear() - 1; }
  function fyLen(fy) { return days(fy + '-04-01', (fy + 1) + '-03-31'); }

  // Split a period into its financial-year parts.
  function parts(start, end) {
    var out = [], s = start;
    while (s <= end) {
      var fy = fyOf(s), fyEnd = (fy + 1) + '-03-31', e = fyEnd < end ? fyEnd : end;
      out.push({ fy: fy, from: s, to: e, days: days(s, e), fyDays: fyLen(fy) });
      var n = d(e); n.setUTCDate(n.getUTCDate() + 1); s = iso(n);
    }
    return out;
  }

  // Corporation tax on taxable total profits (ttp), with augmented profits (aug = ttp + exempt distributions).
  function ct(start, end, ttp, aug, assoc) {
    assoc = Math.max(0, Math.floor(assoc || 0));
    if (aug == null || aug < ttp) aug = ttp;
    var total = days(start, end), P = parts(start, end), tax = 0, rows = [], unknown = false;
    P.forEach(function (p) {
      var r = fyRates(p.fy), share = p.days / total, prof = ttp * share, a = aug * share;
      if (!r.known) unknown = true;
      var lower = r.lower * (p.days / p.fyDays) / (assoc + 1), upper = r.upper * (p.days / p.fyDays) / (assoc + 1), t, band, mr = 0;
      if (prof <= 0) { t = 0; band = 'No taxable profit'; }
      else if (!r.upper) { t = prof * r.main; band = 'Single rate ' + (r.main * 100) + '%'; }
      else if (a <= lower) { t = prof * r.small; band = 'Small profits rate 19%'; }
      else if (a >= upper) { t = prof * r.main; band = 'Main rate 25%'; }
      else { mr = (upper - a) * (prof / a) * r.frac; t = prof * r.main - mr; band = 'Main rate 25% less marginal relief'; }
      tax += t;
      rows.push({ fy: p.fy, from: p.from, to: p.to, days: p.days, profit: prof, augmented: a, lower: lower, upper: upper, band: band, marginalRelief: mr, tax: t, assumed: !r.known });
    });
    return { tax: tax, rate: ttp > 0 ? tax / ttp : 0, rows: rows, months: total / 30.4375, assumed: unknown };
  }

  // Time-weighted main and small rates for the period (what accounts call the "standard rate").
  function stdRates(start, end) {
    var total = days(start, end), main = 0, small = 0;
    parts(start, end).forEach(function (p) { var r = fyRates(p.fy); main += r.main * p.days / total; small += r.small * p.days / total; });
    return { main: main, small: small };
  }

  /* Other countries (checked December 2026):
     - United States: federal 21% flat; state and local tax entered as one blended rate, deductible for federal tax.
     - Canada: federal 15% general, 9% on active business income of a Canadian-controlled private corporation up to the
       business limit (C$500,000, shared with associated corporations and ground down for large or passive-income groups,
       so it is an input); provincial lower and higher rates and business limit are inputs. Limits pro-rated for short years.
     - Australia: 30%, or 25% for a base rate entity (aggregated turnover under A$50 million and no more than 80% of
       assessable income being base rate entity passive income). */
  var COUNTRIES = { UK: { name: 'United Kingdom', cur: '£' }, US: { name: 'United States', cur: '$' }, CA: { name: 'Canada', cur: 'C$' }, AU: { name: 'Australia', cur: 'A$' } };
  function ctOther(country, start, end, ttp, o) {
    o = o || {}; var prof = Math.max(ttp, 0), rows = [], tax = 0, std = { main: 0, small: 0 }, yr = Math.min(1, days(start, end) / 365);
    if (country === 'US') {
      var sr = has(o.stateRate) ? o.stateRate / 100 : 0, st = prof * sr, fed = Math.max(prof - st, 0) * 0.21;
      rows.push({ band: 'State and local tax at ' + (sr * 100).toFixed(2) + '%', profit: prof, tax: st }, { band: 'Federal 21% on profit after state tax', profit: prof - st, tax: fed });
      tax = st + fed; std.main = std.small = 0.21 + sr * (1 - 0.21);
    } else if (country === 'CA') {
      var lim = (has(o.fedLimit) ? +o.fedLimit : 500000) * yr, pl = (has(o.provLimit) ? +o.provLimit : (has(o.fedLimit) ? +o.fedLimit : 500000)) * yr,
          lo = has(o.provLow) ? o.provLow / 100 : 0, hi = has(o.provHigh) ? o.provHigh / 100 : 0, cc = !!o.ccpc,
          fs = cc ? Math.min(prof, lim) : 0, ps = cc ? Math.min(prof, pl) : 0;
      if (fs) rows.push({ band: 'Federal 9% small business rate (up to ' + Math.round(lim).toLocaleString('en-GB') + ')', profit: fs, tax: fs * 0.09 });
      if (prof - fs > 0) rows.push({ band: 'Federal 15% general rate', profit: prof - fs, tax: (prof - fs) * 0.15 });
      if (ps) rows.push({ band: 'Provincial lower rate ' + (lo * 100).toFixed(2) + '%', profit: ps, tax: ps * lo });
      if (prof - ps > 0) rows.push({ band: 'Provincial higher rate ' + (hi * 100).toFixed(2) + '%', profit: prof - ps, tax: (prof - ps) * hi });
      rows.forEach(function (r) { tax += r.tax; }); std.main = 0.15 + hi; std.small = cc ? 0.09 + lo : 0.15 + hi;
    } else if (country === 'AU') {
      var bre = has(o.turnover) && +o.turnover < 50e6 && (!has(o.passive) || +o.passive <= 80), rate = bre ? 0.25 : 0.30;
      rows.push({ band: bre ? 'Base rate entity 25%' : 'Company tax rate 30%' + (has(o.turnover) ? '' : ' (enter aggregated turnover to test the 25% rate)'), profit: prof, tax: prof * rate });
      tax = prof * rate; std.main = rate; std.small = 0.25;
    }
    rows.forEach(function (r) { r.fy = ''; r.days = days(start, end); r.marginalRelief = 0; r.lower = 0; r.upper = 0; r.augmented = r.profit; r.assumed = false; });
    return { tax: tax, rate: prof > 0 ? tax / prof : 0, rows: rows, std: std, assumed: false };
  }
  var r2 = function (v) { return Math.round(v * 100) / 100; };
  var has = function (v) { return v !== null && v !== undefined && v !== '' && Number.isFinite(+v); };
  var n = function (v) { return has(v) ? +v : 0; };

  /* Checks. All amounts in £; a tax CHARGE is positive, a credit negative.
     I = { start, end, assoc, tol, pbt, plTax,
           curPeriod, curPrior, curOther, curTotal, defOrig, defRate, defPrior, defTotal, noteTotal,
           reconRate (%), reconOpening, reconItems: [{ label, amount }], reconTotal,
           comp: { dep, disallow, addback, ca, nontax, losses, otherded, exdist },
           dt: { nbv, twdv, other, losses, rate (%), opening, closing } } */
  function check(I) {
    var out = [], tol = has(I.tol) ? +I.tol : 1, add = function (o) {
      if (!o.st) o.st = Math.abs(o.diff) <= tol + 1e-9 ? 'ok' : 'diff'; out.push(o);
    };
    if (!I.start || !I.end || I.end < I.start) return { checks: [{ id: 'period', what: 'Enter the accounting period', st: 'skip', diff: 0, figs: [] }], comp: null, rates: null };
    var C0 = I.country && I.country !== 'UK' ? I.country : null, other = C0 ? ctOther(C0, I.start, I.end, 0, I.intl) : null;
    var R = C0 ? other.std : stdRates(I.start, I.end), months = days(I.start, I.end) / 30.4375;
    if (!C0 && months > 12.05) out.push({ id: 'long', what: 'The period is longer than 12 months', st: 'skip', diff: 0, figs: [], why: 'A corporation tax accounting period cannot exceed 12 months, so the tax is computed for two periods. This check treats it as one: split it.' });

    // the note's analysis of the charge
    if (has(I.curTotal) && (has(I.curPeriod) || has(I.curPrior) || has(I.curOther)))
      add({ id: 'curcast', what: 'Current tax lines add up to total current tax', figs: [['Total current tax per note', +I.curTotal], ['Sum of the lines', n(I.curPeriod) + n(I.curPrior) + n(I.curOther)]], diff: +I.curTotal - (n(I.curPeriod) + n(I.curPrior) + n(I.curOther)) });
    if (has(I.defTotal) && (has(I.defOrig) || has(I.defRate) || has(I.defPrior)))
      add({ id: 'defcast', what: 'Deferred tax lines add up to total deferred tax', figs: [['Total deferred tax per note', +I.defTotal], ['Sum of the lines', n(I.defOrig) + n(I.defRate) + n(I.defPrior)]], diff: +I.defTotal - (n(I.defOrig) + n(I.defRate) + n(I.defPrior)) });
    if (has(I.noteTotal) && (has(I.curTotal) || has(I.defTotal)))
      add({ id: 'notecast', what: 'Current plus deferred tax equals the total charge in the note', figs: [['Total tax charge per note', +I.noteTotal], ['Current + deferred', n(I.curTotal) + n(I.defTotal)]], diff: +I.noteTotal - n(I.curTotal) - n(I.defTotal) });
    if (has(I.noteTotal) && has(I.plTax))
      add({ id: 'pl', what: 'Tax charge in the note agrees to the profit and loss account', figs: [['Profit and loss account', +I.plTax], ['Tax note', +I.noteTotal]], diff: +I.plTax - +I.noteTotal });

    // the reconciliation (factors affecting the charge)
    var charge = has(I.noteTotal) ? +I.noteTotal : has(I.plTax) ? +I.plTax : null;
    if (has(I.pbt) && has(I.reconRate) && has(I.reconOpening))
      add({ id: 'open', what: 'Reconciliation starts with profit before tax × the rate stated', figs: [['Opening line per note', +I.reconOpening], ['Profit before tax × ' + (+I.reconRate) + '%', +I.pbt * I.reconRate / 100]], diff: +I.reconOpening - +I.pbt * I.reconRate / 100, why: 'A small difference usually means the rate shown is rounded (e.g. a time-weighted rate shown as 23.5%).' });
    var compRes = null;
    if (I.comp && Object.keys(I.comp).some(function (k) { return has(I.comp[k]); }) && has(I.pbt)) {
      var C = I.comp, ttp = +I.pbt + n(C.dep) + n(C.disallow) + n(C.addback) - n(C.ca) - n(C.nontax) - n(C.otherded);
      var lossUsed = Math.min(Math.max(ttp, 0), n(C.losses)); ttp -= lossUsed;
      var res = C0 ? ctOther(C0, I.start, I.end, ttp, I.intl) : ct(I.start, I.end, ttp, ttp + n(C.exdist), I.assoc);
      compRes = { ttp: ttp, lossesUsed: lossUsed, ct: res };
      if (has(I.curPeriod)) add({ id: 'ct', what: 'Current tax for the period agrees to a recomputation', figs: [['Current tax per note', +I.curPeriod], ['Recomputed corporation tax', res.tax]], diff: +I.curPeriod - res.tax, why: 'Taxable profit ' + Math.round(ttp).toLocaleString('en-GB') + ': ' + res.rows.map(function (r) { return (r.fy !== '' ? 'FY' + r.fy + ' ' : '') + r.band; }).join('; ') + (res.assumed ? '. Rates after FY' + LAST_KNOWN_FY + ' assumed unchanged.' : '.') });
    }
    if (has(I.reconRate)) {
      var sr = +I.reconRate / 100, eff = compRes && compRes.ttp > 0 ? compRes.ct.rate : null;
      var okRate = (C0 === 'US' && Math.abs(sr - 0.21) < 0.0005) || Math.abs(sr - R.main) < 0.0005 || Math.abs(sr - R.small) < 0.0005 || (eff != null && Math.abs(sr - eff) < 0.0005) || Math.abs(Math.round(R.main * 1000) / 10 - +I.reconRate) < 0.051;
      out.push({ id: 'rate', what: 'The rate used is right for the period', st: okRate ? 'ok' : 'diff', diff: 0,
        figs: [['Rate stated', (+I.reconRate).toFixed(2) + '%'], [C0 ? 'Statutory rate (' + COUNTRIES[C0].name + ')' : 'Main rate for the period', (R.main * 100).toFixed(2) + '%']],
        why: okRate ? (Math.abs(sr - R.main) < 0.0005 && eff != null && eff < R.main - 0.0005 ? (C0 === 'CA' ? 'The general rate is used, so the small business deduction should appear as a reconciling item.' : C0 ? '' : R.main > 0.19 ? 'The main rate is used, so the small profits rate or marginal relief should appear as a reconciling item.' : '') : (C0 === 'US' && Math.abs(sr - 0.21) < 0.0005 && R.main > 0.2105 ? 'The federal rate is used, so state tax should appear as a reconciling item.' : '')) :
          'Expected the main rate of ' + (R.main * 100).toFixed(2) + '%' + (R.main !== R.small ? ', or ' + (R.small * 100).toFixed(2) + '% if the small profits rate applies' : '') + (eff != null ? ', or the effective rate of ' + (eff * 100).toFixed(2) + '%' : '') + '. ' + (!C0 && R.main > 0.19 && R.main < 0.25 ? 'The period straddles 1 April 2023, so a time-weighted rate applies.' : '') + (C0 === 'US' ? 'For the US, either the 21% federal rate (with state tax as a reconciling item) or 21% plus the state rate net of the federal benefit.' : C0 === 'CA' ? 'For Canada, this is the federal rate plus the provincial rate entered.' : '') });
    }
    if (has(I.reconOpening) && (I.reconItems || []).length) {
      var sum = +I.reconOpening + (I.reconItems || []).reduce(function (s, x) { return s + n(x.amount); }, 0);
      if (has(I.reconTotal)) add({ id: 'recast', what: 'Reconciliation adds up to its total', figs: [['Total per reconciliation', +I.reconTotal], ['Opening line + reconciling items', sum]], diff: +I.reconTotal - sum });
      if (charge != null) add({ id: 'retie', what: 'Reconciliation total agrees to the tax charge', figs: [['Tax charge', charge], ['Reconciliation', has(I.reconTotal) ? +I.reconTotal : sum]], diff: charge - (has(I.reconTotal) ? +I.reconTotal : sum) });
    }
    // deferred tax
    var dtRes = null;
    if (I.dt && (has(I.dt.nbv) || has(I.dt.twdv) || has(I.dt.other) || has(I.dt.losses))) {
      var D = I.dt, rate = has(D.rate) ? D.rate / 100 : (C0 ? R.main : 0.25), diff = n(D.nbv) - n(D.twdv) + n(D.other) - n(D.losses), bal = diff * rate;
      dtRes = { timing: diff, rate: rate, balance: bal };
      if (has(D.closing)) add({ id: 'dtbal', what: 'Deferred tax balance agrees to the timing differences × rate', figs: [['Deferred tax liability per note', +D.closing], ['(' + Math.round(diff).toLocaleString('en-GB') + ') × ' + (rate * 100).toFixed(2) + '%', bal]], diff: +D.closing - bal, why: 'Timing differences: fixed assets ' + Math.round(n(D.nbv) - n(D.twdv)).toLocaleString('en-GB') + ' (NBV less tax written down value), other ' + Math.round(n(D.other)).toLocaleString('en-GB') + ', losses ' + Math.round(n(D.losses)).toLocaleString('en-GB') + '. ' + (C0 === 'US' ? 'ASC 740 uses the enacted rate for the period the differences reverse.' : C0 ? 'IAS 12 uses the rate expected to apply when they reverse, enacted or substantively enacted.' : 'FRS 102 29.12 uses the rate expected to apply when they reverse.') });
      if (has(D.closing) && has(D.opening) && has(I.defTotal)) add({ id: 'dtmov', what: 'Movement in the deferred tax balance agrees to the deferred tax charge', figs: [['Deferred tax charge per note', +I.defTotal], ['Closing less opening balance', +D.closing - +D.opening]], diff: +I.defTotal - (+D.closing - +D.opening), why: 'A difference can be deferred tax taken to other comprehensive income or equity, or acquired with a business: check it is explained.' });
    }
    if (has(I.pbt) && +I.pbt !== 0 && charge != null) {
      var etr = charge / +I.pbt;
      out.push({ id: 'etr', what: 'Effective tax rate', st: 'info', diff: 0, figs: [['Tax charge ÷ profit before tax', (etr * 100).toFixed(1) + '%'], [C0 ? 'Statutory rate' : 'Main rate for the period', (R.main * 100).toFixed(2) + '%']], why: Math.abs(etr - R.main) > 0.05 ? 'More than 5 points from the statutory rate: make sure the reconciling items explain it.' : 'Close to the main rate.' });
    }
    return { checks: out, comp: compRes, dt: dtRes, rates: R, months: months };
  }

  root.FQTax = { ct: ct, ctOther: ctOther, COUNTRIES: COUNTRIES, stdRates: stdRates, parts: parts, check: check, fyRates: fyRates, LAST_KNOWN_FY: LAST_KNOWN_FY, r2: r2 };
})(typeof window !== 'undefined' ? window : globalThis);
