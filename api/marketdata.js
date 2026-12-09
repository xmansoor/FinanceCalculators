// api/marketdata.js - market data as at a past date, for the share option valuation (options.html).
//
//   GET ?kind=rf&country=UK&date=YYYY-MM-DD   Bank of England nominal zero coupon gilt yields (5, 10, 20 years), continuously
//                                              compounded, latest business day on or before the date. Free, no key.
//   GET ?kind=rf&country=US&date=YYYY-MM-DD   US Treasury daily par yield curve (1 month to 30 years), latest business day on or
//                                              before the date. The page bootstraps zero rates from it. Free, no key.
//   GET ?kind=prices&symbol=vod.uk&from=YYYY-MM-DD&to=YYYY-MM-DD
//                                              Daily closes from Stooq, for volatility. Needs STOOQ_API_KEY (free, from stooq.com)
//                                              and the sign-in gate. Users can always paste or upload prices instead.
const { requireUser, hit } = require('./gate');
const UA = { 'User-Agent': 'Mozilla/5.0 (compatible; FinQuantLabs share option valuation)' };
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const ISO = /^\d{4}-\d{2}-\d{2}$/;

async function get(url) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 12000);
  try {
    const r = await fetch(url, { headers: UA, signal: ctl.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.text();
  } finally { clearTimeout(t); }
}
const boeFmt = (d) => String(d.getUTCDate()).padStart(2, '0') + '/' + MON[d.getUTCMonth()] + '/' + d.getUTCFullYear();
function boeDate(s) {
  s = String(s).replace(/"/g, '').trim();
  const m = /^(\d{1,2})[ \/-]([A-Za-z]{3})[A-Za-z]*[ \/-](\d{4})$/.exec(s);
  if (m) { const mi = MON.findIndex((x) => x.toLowerCase() === m[2].toLowerCase()); if (mi >= 0) return m[3] + '-' + String(mi + 1).padStart(2, '0') + '-' + m[1].padStart(2, '0'); }
  return ISO.test(s) ? s : null;
}

// UK: IUDSNZC / IUDMNZC / IUDLNZC = 5 / 10 / 20 year nominal zero coupon, daily.
const UK_ZC = { 5: 'IUDSNZC', 10: 'IUDMNZC', 20: 'IUDLNZC' };
async function ukZero(date) {
  const to = new Date(date + 'T00:00:00Z'), from = new Date(to.getTime() - 14 * 864e5), curve = {};
  let asOf = null;
  await Promise.all(Object.entries(UK_ZC).map(async ([y, code]) => {
    const url = 'https://www.bankofengland.co.uk/boeapps/database/_iadb-fromshowcolumns.asp?csv.x=yes&SeriesCodes=' + code + '&UsingCodes=Y&CSVF=TN&Datefrom=' + boeFmt(from) + '&Dateto=' + boeFmt(to);
    try {
      let best = null;
      for (const line of (await get(url)).trim().split(/\r?\n/)) {
        const c = line.split(','), d = boeDate(c[0] || ''), v = parseFloat((c[1] || '').replace(/"/g, ''));
        if (d && d <= date && isFinite(v) && (!best || d > best.d)) best = { d, v };
      }
      if (best) { curve[y] = best.v; if (!asOf || best.d > asOf) asOf = best.d; }
    } catch (e) { /* leave this maturity out */ }
  }));
  if (!Object.keys(curve).length) throw new Error('no Bank of England data for that date');
  return { country: 'UK', asOf, kind: 'zero', compounding: 'continuous', curve, source: 'Bank of England, nominal zero coupon gilt yields (IUDSNZC, IUDMNZC, IUDLNZC), continuously compounded',
    url: 'https://www.bankofengland.co.uk/boeapps/database/', shortEnd: 'https://www.bankofengland.co.uk/statistics/yield-curves' };
}

// US: Treasury par yield curve XML, month by month.
const US_TAGS = { 0.0833: 'BC_1MONTH', 0.1667: 'BC_2MONTH', 0.25: 'BC_3MONTH', 0.5: 'BC_6MONTH', 1: 'BC_1YEAR', 2: 'BC_2YEAR', 3: 'BC_3YEAR', 5: 'BC_5YEAR', 7: 'BC_7YEAR', 10: 'BC_10YEAR', 20: 'BC_20YEAR', 30: 'BC_30YEAR' };
async function usPar(date) {
  const d0 = new Date(date + 'T00:00:00Z');
  for (let back = 0; back < 2; back++) {
    const d = new Date(Date.UTC(d0.getUTCFullYear(), d0.getUTCMonth() - back, 1)), ym = d.getUTCFullYear() + String(d.getUTCMonth() + 1).padStart(2, '0');
    const xml = await get('https://home.treasury.gov/resource-center/data-chart-center/interest-rates/pages/xml?data=daily_treasury_yield_curve&field_tdr_date_value_month=' + ym);
    let best = null;
    for (const e of xml.split('<entry>').slice(1)) {
      const dm = /<d:NEW_DATE[^>]*>([^<]+)</.exec(e); if (!dm) continue;
      const day = dm[1].slice(0, 10); if (day > date) continue;
      const par = {};
      for (const [y, tag] of Object.entries(US_TAGS)) { const m = new RegExp('<d:' + tag + '[^>]*>([^<]*)</d:' + tag + '>').exec(e); const v = m ? parseFloat(m[1]) : NaN; if (isFinite(v)) par[y] = v; }
      if (par[10] !== undefined && (!best || day > best.day)) best = { day, par };
    }
    if (best) return { country: 'US', asOf: best.day, kind: 'par', compounding: 'semi-annual bond-equivalent (par)', par: best.par, source: 'US Treasury, Daily Treasury Par Yield Curve Rates',
      url: 'https://home.treasury.gov/resource-center/data-chart-center/interest-rates/TextView?type=daily_treasury_yield_curve' };
  }
  throw new Error('no US Treasury data for that date');
}

async function stooq(symbol, from, to) {
  const key = process.env.STOOQ_API_KEY, param = process.env.STOOQ_KEY_PARAM || 'apikey';
  const url = 'https://stooq.com/q/d/l/?s=' + encodeURIComponent(symbol) + '&d1=' + from.replace(/-/g, '') + '&d2=' + to.replace(/-/g, '') + '&i=d&' + param + '=' + encodeURIComponent(key);
  const text = await get(url);
  if (!/^date,/i.test(text.trim())) { const e = new Error('stooq'); e.code = /limit/i.test(text) ? 'prices_limit' : 'prices_unavailable'; throw e; }
  const rows = text.trim().split(/\r?\n/), head = rows[0].toLowerCase().split(','), di = head.indexOf('date'), ci = head.indexOf('close');
  const prices = rows.slice(1).map((l) => l.split(',')).map((c) => ({ d: c[di], c: parseFloat(c[ci]) })).filter((x) => ISO.test(x.d) && x.c > 0);
  if (!prices.length) { const e = new Error('stooq'); e.code = 'prices_none'; throw e; }
  return { symbol, prices, source: 'Stooq daily closes (may be adjusted for splits and dividends)', url: 'https://stooq.com/q/d/?s=' + encodeURIComponent(symbol) };
}

module.exports = async (req, res) => {
  const q = req.query || {};
  try {
    if (q.kind === 'rf') {
      const date = String(q.date || ''), country = String(q.country || 'UK').toUpperCase();
      if (!ISO.test(date) || date > new Date().toISOString().slice(0, 10) || date < '1990-01-01') return res.status(400).json({ error: 'bad_date' });
      const out = country === 'US' ? await usPar(date) : await ukZero(date);
      res.setHeader('Cache-Control', 'public, s-maxage=86400, stale-while-revalidate=604800');
      return res.status(200).json(out);
    }
    if (q.kind === 'prices') {
      if (!process.env.STOOQ_API_KEY) return res.status(503).json({ error: 'prices_not_configured' });
      const sym = String(q.symbol || '').toLowerCase().trim(), from = String(q.from || ''), to = String(q.to || '');
      if (!/^[a-z0-9.\-^]{1,20}$/.test(sym) || !ISO.test(from) || !ISO.test(to) || from >= to) return res.status(400).json({ error: 'bad_request' });
      const user = await requireUser(req, res); if (!user) return;
      if (!(await hit('md:' + user.uid, parseInt(process.env.PRICES_DAILY_LIMIT, 10) || 40))) return res.status(429).json({ error: 'prices_daily_limit' });
      return res.status(200).json(await stooq(sym, from, to));
    }
    return res.status(400).json({ error: 'bad_kind' });
  } catch (e) {
    if (e && e.code) return res.status(502).json({ error: e.code });
    return res.status(502).json({ error: 'source_failed', detail: String(e && e.message || e).slice(0, 120) });
  }
};
