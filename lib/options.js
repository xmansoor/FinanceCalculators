/* lib/options.js - IFRS 2 share-based payment valuation. Pure functions, no network.
   Shared by options.html (and later the Excel add-in).
   Rates are continuously compounded decimals (0.04 = 4%); times are in years. */
(function (root) {
  'use strict';
  var SQ2PI = Math.sqrt(2 * Math.PI);
  // Standard normal CDF (W. J. Cody style rational approximation via erfc; |error| < 1e-14 in practice for |x| < 8)
  function erfc(x) {
    var z = Math.abs(x), t = 1 / (1 + 0.5 * z);
    var r = t * Math.exp(-z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 +
      t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
    return x >= 0 ? r : 2 - r;
  }
  function N(x) { return 0.5 * erfc(-x / Math.SQRT2); }
  function npdf(x) { return Math.exp(-0.5 * x * x) / SQ2PI; }

  // Black-Scholes-Merton European call with a continuous dividend yield q.
  function bs(S, K, T, r, q, sigma) {
    q = q || 0;
    if (T <= 0) return Math.max(S - K, 0);
    if (K <= 0) return S * Math.exp(-q * T); // nil-cost award: the share less dividends forgone
    var v = sigma * Math.sqrt(T), d1 = (Math.log(S / K) + (r - q + 0.5 * sigma * sigma) * T) / v, d2 = d1 - v;
    return S * Math.exp(-q * T) * N(d1) - K * Math.exp(-r * T) * N(d2);
  }
  function bsDetail(S, K, T, r, q, sigma) {
    var v = sigma * Math.sqrt(T), d1 = (Math.log(S / K) + (r - q + 0.5 * sigma * sigma) * T) / v, d2 = d1 - v;
    return { value: bs(S, K, T, r, q, sigma), d1: d1, d2: d2, Nd1: N(d1), Nd2: N(d2) };
  }

  /* Cox-Ross-Rubinstein binomial tree for an employee option that can be exercised early after vesting.
     o: { steps, vest (years), multiple (exercise when S >= multiple × K, Hull-White; 0 = only when optimal), exit (annual rate
     of leaving after vesting: in-the-money options are then exercised, others lapse) } */
  function binomial(S, K, T, r, q, sigma, o) {
    o = o || {}; q = q || 0;
    var n = Math.max(10, Math.min(2000, Math.round(o.steps || 500))), dt = T / n, u = Math.exp(sigma * Math.sqrt(dt)), d = 1 / u,
        p = (Math.exp((r - q) * dt) - d) / (u - d), disc = Math.exp(-r * dt), vestStep = Math.ceil((o.vest || 0) / dt - 1e-9),
        M = o.multiple || 0, exitP = o.exit ? 1 - Math.exp(-o.exit * dt) : 0, V = new Float64Array(n + 1);
    if (!(p > 0 && p < 1)) throw new Error('The tree is unstable for these inputs: increase the number of steps.');
    for (var j = 0; j <= n; j++) V[j] = Math.max(S * Math.pow(u, j) * Math.pow(d, n - j) - K, 0);
    for (var i = n - 1; i >= 0; i--) {
      for (var k = 0; k <= i; k++) {
        var cont = disc * (p * V[k + 1] + (1 - p) * V[k]);
        if (i >= vestStep) {
          var St = S * Math.pow(u, k) * Math.pow(d, i - k), ex = Math.max(St - K, 0);
          if (M > 0 && St >= M * K) cont = ex;                 // employee exercises at the multiple
          else if (!M && ex > cont) cont = ex;                  // otherwise rational early exercise
          if (exitP) cont = exitP * ex + (1 - exitP) * cont;    // leavers after vesting exercise or lapse
        }
        V[k] = cont;
      }
    }
    return V[0];
  }

  // Seeded generator so a valuation can be re-run and give the same answer (mulberry32 + Box-Muller).
  function rng(seed) {
    var a = seed >>> 0, spare = null;
    function u() { a |= 0; a = a + 0x6D2B79F5 | 0; var t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }
    return function () {
      if (spare !== null) { var s = spare; spare = null; return s; }
      var u1 = u() || 1e-12, u2 = u(), m = Math.sqrt(-2 * Math.log(u1));
      spare = m * Math.sin(2 * Math.PI * u2); return m * Math.cos(2 * Math.PI * u2);
    };
  }

  /* Monte Carlo for awards with a market condition tested at the end of the performance period (IFRS 2.21: market
     conditions go into the grant date fair value).
     o: { paths, seed, perf (years), life (years to expiry, >= perf), K (0 for nil-cost shares),
          condition: 'none' | 'price' (share price at least target) | 'tsr' (company TSR at least target %) | 'rel' (TSR beats an index),
          target (price, or TSR % over the period), indexVol, corr, indexQ, relMin (outperformance % for threshold vesting),
          relMax (outperformance % for full vesting), relMinPct (% vesting at threshold) }
     TSR assumes dividends reinvested, so total return grows at r under the risk-neutral measure. */
  function monteCarlo(S, T, r, q, sigma, o) {
    o = o || {}; q = q || 0;
    var P = Math.max(2000, Math.min(200000, Math.round(o.paths || 50000))), g = rng(o.seed || 12345), perf = o.perf || T,
        life = Math.max(o.life || T, perf), K = o.K || 0, sumX = 0, sumX2 = 0, hits = 0, cond = o.condition || 'none';
    var sP = sigma * Math.sqrt(perf), drift = (r - q - 0.5 * sigma * sigma) * perf, trDrift = (r - 0.5 * sigma * sigma) * perf;
    var iv = o.indexVol || 0, rho = Math.max(-0.999, Math.min(0.999, o.corr || 0)), iP = iv * Math.sqrt(perf), iDrift = (r - 0.5 * iv * iv) * perf;
    for (var i = 0; i < P; i++) {
      var w1 = g(), w2 = cond === 'rel' ? g() : 0;
      for (var a = 0; a < 2; a++) { // antithetic pairs: the same draws with opposite signs
        var z1 = a ? -w1 : w1, z2 = a ? -w2 : w2;
        var Sp = S * Math.exp(drift + sP * z1), tsr = Math.exp(trDrift + sP * z1) - 1, frac = 1;
        if (cond === 'price') frac = Sp >= o.target ? 1 : 0;
        else if (cond === 'tsr') frac = tsr * 100 >= o.target ? 1 : 0;
        else if (cond === 'rel') {
          var zi = rho * z1 + Math.sqrt(1 - rho * rho) * z2, itsr = Math.exp(iDrift + iP * zi) - 1, out = (tsr - itsr) * 100,
              lo = o.relMin || 0, hi = Math.max(o.relMax || 0, lo), pct = (o.relMinPct == null ? 25 : o.relMinPct) / 100;
          frac = out < lo ? 0 : out >= hi ? 1 : (hi === lo ? 1 : pct + (1 - pct) * (out - lo) / (hi - lo));
        }
        // value at the end of the performance period of what vests: a nil-cost share, or an option with the remaining life
        var vAt = K > 0 ? (life > perf ? bs(Sp, K, life - perf, r, q, sigma) : Math.max(Sp - K, 0)) : Sp;
        var x = frac * vAt * Math.exp(-r * perf);
        if (frac > 0) hits++;
        sumX += x; sumX2 += x * x;
      }
    }
    var n = 2 * P, mean = sumX / n, sd = Math.sqrt(Math.max(sumX2 / n - mean * mean, 0));
    return { value: mean, stderr: sd / Math.sqrt(n), vestProb: hits / n, paths: n };
  }

  /* Historical volatility from daily closes: annualised standard deviation of log returns.
     prices: [{ d: 'YYYY-MM-DD', c: number }] in any order. Returns per-year figures too, to show stability. */
  function volatility(prices, from, to) {
    var p = prices.filter(function (x) { return x && x.c > 0 && (!from || x.d >= from) && (!to || x.d <= to); }).sort(function (a, b) { return a.d < b.d ? -1 : 1; });
    var rets = [];
    for (var i = 1; i < p.length; i++) if (p[i].d !== p[i - 1].d) rets.push({ d: p[i].d, r: Math.log(p[i].c / p[i - 1].c) });
    if (rets.length < 20) return null;
    var years = (Date.parse(p[p.length - 1].d) - Date.parse(p[0].d)) / (365.25 * 864e5), perYear = rets.length / Math.max(years, 1 / 365);
    function sd(a) { var m = a.reduce(function (s, x) { return s + x; }, 0) / a.length; return Math.sqrt(a.reduce(function (s, x) { return s + (x - m) * (x - m); }, 0) / (a.length - 1)); }
    var by = {}; rets.forEach(function (x) { var y = x.d.slice(0, 4); (by[y] = by[y] || []).push(x.r); });
    var big = rets.slice().sort(function (a, b) { return Math.abs(b.r) - Math.abs(a.r); }).slice(0, 5);
    return { vol: sd(rets.map(function (x) { return x.r; })) * Math.sqrt(perYear), returns: rets.length, from: p[0].d, to: p[p.length - 1].d, years: years, perYear: perYear,
      byYear: Object.keys(by).sort().map(function (y) { return { year: y, n: by[y].length, vol: by[y].length > 10 ? sd(by[y]) * Math.sqrt(perYear) : null }; }),
      largest: big.map(function (x) { return { d: x.d, pct: (Math.exp(x.r) - 1) * 100 }; }) };
  }

  // Parse a pasted or uploaded price history: any CSV/TSV with a date column and a close (or adjusted close) column.
  function parsePrices(text) {
    var lines = String(text || '').trim().split(/\r?\n/).filter(Boolean); if (!lines.length) return [];
    var sep = lines[0].indexOf('\t') >= 0 ? '\t' : lines[0].indexOf(';') >= 0 && lines[0].indexOf(',') < 0 ? ';' : ',';
    var head = lines[0].toLowerCase().split(sep).map(function (h) { return h.replace(/"/g, '').trim(); });
    var hasHead = head.some(function (h) { return /date|close|price/.test(h); });
    var di = hasHead ? Math.max(0, head.findIndex(function (h) { return /date/.test(h); })) : 0;
    var ci = hasHead ? head.findIndex(function (h) { return /^close$|^price$|^last$|close price/.test(h); }) : -1;
    if (ci < 0 && hasHead) ci = head.findIndex(function (h) { return /close|price/.test(h); });
    var out = [];
    lines.slice(hasHead ? 1 : 0).forEach(function (l) {
      var c = l.split(sep).map(function (x) { return x.replace(/"/g, '').trim(); }), d = isoDate(c[di]), v = parseFloat(String(c[ci >= 0 ? ci : c.length - 1]).replace(/[£$,\s]/g, ''));
      if (d && v > 0) out.push({ d: d, c: v });
    });
    return out;
  }
  var MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  function isoDate(s) {
    s = String(s || '').trim(); var m;
    if ((m = s.match(/^(\d{4})-?(\d{2})-?(\d{2})/))) return m[1] + '-' + m[2] + '-' + m[3];
    if ((m = s.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})/))) return m[3] + '-' + pad(m[2]) + '-' + pad(m[1]);
    if ((m = s.match(/^(\d{1,2})[\s\-]([A-Za-z]{3})[a-z]*[\s\-,]+(\d{4})/)) && MON[m[2].toLowerCase()]) return m[3] + '-' + pad(MON[m[2].toLowerCase()]) + '-' + pad(m[1]);
    if ((m = s.match(/^([A-Za-z]{3})[a-z]*\s+(\d{1,2}),?\s+(\d{4})/)) && MON[m[1].toLowerCase()]) return m[3] + '-' + pad(MON[m[1].toLowerCase()]) + '-' + pad(m[2]);
    return null;
  }
  function pad(x) { return String(x).padStart(2, '0'); }

  // Linear interpolation of a zero curve given as { years: rate } (continuously compounded decimals); flat beyond the ends.
  function interp(curve, T) {
    var ks = Object.keys(curve).map(Number).filter(function (k) { return isFinite(curve[k]); }).sort(function (a, b) { return a - b; });
    if (!ks.length) return null;
    if (T <= ks[0]) return { rate: curve[ks[0]], note: T < ks[0] ? 'below the shortest point (' + ks[0] + ' years): flat' : '' };
    if (T >= ks[ks.length - 1]) return { rate: curve[ks[ks.length - 1]], note: T > ks[ks.length - 1] ? 'beyond the longest point: flat' : '' };
    for (var i = 1; i < ks.length; i++) if (T <= ks[i]) {
      var a = ks[i - 1], b = ks[i], w = (T - a) / (b - a); return { rate: curve[a] + w * (curve[b] - curve[a]), note: 'interpolated between ' + a + ' and ' + b + ' years' };
    }
  }

  /* Bootstrap continuously compounded zero rates from US Treasury par yields (bond-equivalent, semi-annual coupons).
     par: { years: percent }. Bills (up to 1 year) are treated as zero-coupon at their bond-equivalent yield. */
  function bootstrapTreasury(par) {
    var ks = Object.keys(par).map(Number).filter(function (k) { return isFinite(par[k]); }).sort(function (a, b) { return a - b; });
    if (!ks.length) return {};
    function parAt(t) { if (t <= ks[0]) return par[ks[0]]; for (var i = 1; i < ks.length; i++) if (t <= ks[i]) { var a = ks[i - 1], b = ks[i]; return par[a] + (t - a) / (b - a) * (par[b] - par[a]); } return par[ks[ks.length - 1]]; }
    var df = {}, zero = {};
    ks.filter(function (k) { return k < 1; }).forEach(function (k) { var y = par[k] / 100; df[k] = Math.pow(1 + y / 2, -2 * k); zero[k] = -Math.log(df[k]) / k; });
    var sumDf = 0;
    for (var t = 0.5; t <= ks[ks.length - 1] + 1e-9; t += 0.5) {
      var c = parAt(t) / 100 / 2;
      if (t <= 1) { df[t] = Math.pow(1 + c, -2 * t); }
      else df[t] = (1 - c * sumDf) / (1 + c);
      sumDf += df[t]; zero[+t.toFixed(1)] = -Math.log(df[t]) / t;
    }
    return zero;
  }

  /* IFRS 2 expense for equity-settled awards: grant date fair value × awards expected to vest, spread over the vesting
     period, trued up for service and non-market conditions (IFRS 2.19-20). Split across financial years by days.
     o: { fv, awards, grant (date), vestYears, fyEnd ('MM-DD'), leavers (% a year), nonMarket (% expected to vest) } */
  function expense(o) {
    var g = new Date(o.grant + 'T00:00:00Z'), v = new Date(g); v.setUTCMonth(v.getUTCMonth() + Math.round(o.vestYears * 12));
    var total = (v - g) / 864e5, surv = Math.pow(1 - (o.leavers || 0) / 100, o.vestYears), nm = o.nonMarket == null ? 1 : o.nonMarket / 100;
    var expected = o.awards * surv * nm, cost = expected * o.fv, rows = [], fy = o.fyEnd || '12-31', y = g.getUTCFullYear(), cum = 0;
    var end = new Date(y + '-' + fy + 'T00:00:00Z'); if (end < g) end = new Date((y + 1) + '-' + fy + 'T00:00:00Z');
    var start = g;
    while (start < v) {
      var stop = end < v ? end : v, days = (stop - start) / 864e5 + (stop === end ? 1 : 0), share = Math.min(1, ((stop - g) / 864e5 + (stop === end ? 1 : 0)) / total);
      var c = cost * share, charge = c - cum; cum = c;
      rows.push({ yearEnd: stop.toISOString().slice(0, 10), days: Math.round(days), cumulative: c, charge: charge });
      start = new Date(stop.getTime() + 864e5); end = new Date(Date.UTC(end.getUTCFullYear() + 1, end.getUTCMonth(), end.getUTCDate()));
      if (rows.length > 20) break;
    }
    return { vestDate: v.toISOString().slice(0, 10), survive: surv, expected: expected, cost: cost, rows: rows };
  }

  root.FQOptions = { N: N, bs: bs, bsDetail: bsDetail, binomial: binomial, monteCarlo: monteCarlo, volatility: volatility, parsePrices: parsePrices, isoDate: isoDate, interp: interp, bootstrapTreasury: bootstrapTreasury, expense: expense };
})(typeof window !== 'undefined' ? window : globalThis);
