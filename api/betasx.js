// Vercel serverless function: GET /api/betasx?region=europe|japan|ausnzcan|emerging
// Reads Damodaran's regional "Betas by Sector" Excel files and returns the same shape as /api/betas.
// Needs the "xlsx" package (see package.json note).
const BASE = 'https://pages.stern.nyu.edu/~adamodar/pc/datasets/';
const REGIONS = {
  europe:   { label: 'Europe',                   files: ['betaEurope.xls'] },
  japan:    { label: 'Japan',                    files: ['betaJapan.xls'] },
  ausnzcan: { label: 'Australia, NZ and Canada', files: ['betaAusNZCan.xls', 'betaAusNZCanada.xls', 'betaAusCan.xls', 'betaAus.xls'] },
  emerging: { label: 'Emerging markets',         files: ['betaemerg.xls'] }
};
const norm = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
function cell(s) {
  if (typeof s === 'number') return { v: s, pct: false };
  const m = /^(-?\d+(?:\.\d+)?)\s*(%?)$/.exec(norm(s).replace(/,/g, ''));
  return m ? { v: parseFloat(m[1]), pct: m[2] === '%' } : null;
}
const asPct = c => c ? Math.round((c.pct ? c.v : c.v * 100) * 100) / 100 : null;   // Excel stores % as fractions
const asNum = c => c ? Math.round(c.v * 100) / 100 : null;

function parseRows(rows) {
  const hi = rows.findIndex(r => r.some(c => /^industry name$/i.test(norm(c))) && r.some(c => /number of firms/i.test(norm(c))));
  if (hi < 0) return null;
  const h = rows[hi].map(c => norm(c).toLowerCase());
  const ix = re => h.findIndex(c => re.test(c));
  const col = { name: ix(/^industry name$/), n: ix(/number of firms/), beta: ix(/^beta$/), de: ix(/d\/e/), etr: ix(/effective tax/), unlev: ix(/^unlevered beta$/), cash: ix(/cash\/firm/), unlevCash: ix(/unlevered beta corrected for cash/) };
  if (Object.values(col).some(i => i < 0)) return null;
  const industries = [];
  for (const r of rows.slice(hi + 1)) {
    const name = norm(r[col.name]);
    if (!name) { if (industries.length) break; else continue; }
    const n = cell(r[col.n]), beta = cell(r[col.beta]), unlev = cell(r[col.unlev]);
    if (!n || !beta || !unlev) continue;
    industries.push({ name, n: Math.round(n.v), beta: asNum(beta), de: asPct(cell(r[col.de])), etr: asPct(cell(r[col.etr])), unlev: asNum(unlev), cash: asPct(cell(r[col.cash])), unlevCash: asNum(cell(r[col.unlevCash])) });
  }
  return industries.length >= 10 ? industries : null;
}
function impliedTax(industries) {
  // Same method as api/betas.js: back the marginal tax rate out of beta, D/E and unlevered beta, then take the median.
  const med = a => { const s = a.slice().sort((x, y) => x - y), m = s.length >> 1; return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : NaN; };
  const t = industries.filter(o => o.de > 5 && o.unlev > 0).map(o => 100 * (1 - (o.beta / o.unlev - 1) / (o.de / 100))).filter(v => v > 0 && v < 60);
  return t.length ? Math.round(med(t) * 100) / 100 : null;
}
function findDate(rows) {
  for (const r of rows.slice(0, 30)) for (const c of r) { const m = /as of\s+([A-Za-z]+\s+\d{4})/i.exec(norm(c)); if (m) return m[1]; }
  return null;
}
async function load(file) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 12000);
  try {
    const r = await fetch(BASE + file, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; WACC-calculator)' }, signal: ctl.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const buf = Buffer.from(await r.arrayBuffer());
    const ole = buf[0] === 0xD0 && buf[1] === 0xCF, zip = buf[0] === 0x50 && buf[1] === 0x4B;
    if (!ole && !zip) throw new Error('not an Excel file');
    return buf;
  } finally { clearTimeout(t); }
}
module.exports = async (req, res) => {
  const key = String((req.query && req.query.region) || '').toLowerCase(), reg = REGIONS[key];
  if (!reg) return res.status(400).json({ error: 'Unknown region. Use one of: ' + Object.keys(REGIONS).join(', ') });
  const XLSX = require('xlsx'), tried = [];
  for (const file of reg.files) {
    try {
      const wb = XLSX.read(await load(file), { type: 'buffer' });
      for (const name of wb.SheetNames) {
        const rows = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: false, defval: '' });
        const industries = parseRows(rows);
        if (!industries) continue;
        const tax = impliedTax(industries);
        res.setHeader('Cache-Control', 'public, s-maxage=604800, stale-while-revalidate=2592000');
        return res.status(200).json({ region: key, label: reg.label, asOf: findDate(rows) || 'date not stated in file', marginalTax: tax, taxBasis: 'implied', source: 'Damodaran Online, Betas by Sector (' + reg.label + ')', url: BASE + file, industries });
      }
      tried.push(file + ': no industry table found');
    } catch (e) { tried.push(file + ': ' + (e && e.message || e)); }
  }
  res.setHeader('Cache-Control', 'no-store');
  res.status(502).json({ error: 'Could not read the data file', tried });
};
module.exports.parseRows = parseRows;
module.exports.impliedTax = impliedTax;
