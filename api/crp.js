// Vercel serverless function: GET /api/crp
// Reads Damodaran's country default spreads and risk premiums table (NYU Stern, HTML version).
const PAGE = 'https://pages.stern.nyu.edu/~adamodar/New_Home_Page/datafile/ctryprem.html';
const MONTHS = ['january','february','march','april','may','june','july','august','september','october','november','december'];

const clean = s => String(s).replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/\s+/g, ' ').trim();
const pct = s => { const m = /^(-?\d+(?:\.\d+)?)%$/.exec(s); return m ? parseFloat(m[1]) : null; };

function parseCRP(html) {
  const rows = [];
  for (const tr of html.split(/<tr[\s>]/i).slice(1)) {
    const cells = [...tr.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map(m => clean(m[1]));
    if (cells.length >= 5) rows.push(cells);
  }
  const hi = rows.findIndex(r => /country/i.test(r[0]) && r.some(c => /default/i.test(c)));
  const h = hi >= 0 ? rows[hi].map(c => c.toLowerCase()) : [];
  const ix = (re, d) => { const i = h.findIndex(c => re.test(c)); return i >= 0 ? i : d; };
  const iR = ix(/rating/, 1), iS = ix(/default/, 2), iC = ix(/country risk/, 3), iE = ix(/^equity risk/, 4), iT = ix(/tax/, 5);
  const countries = [];
  for (const r of rows.slice(hi >= 0 ? hi + 1 : 0)) {
    const spread = pct(r[iS]), crp = pct(r[iC]), erp = pct(r[iE]);
    if (spread == null || crp == null || erp == null) continue;
    countries.push({ country: r[0], rating: r[iR], spread, crp, erp, matureErp: Math.round((erp - crp) * 100) / 100, tax: pct(r[iT]) });
  }
  const d = /Last updated:\s*([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})/i.exec(clean(html));
  const mi = d ? MONTHS.indexOf(d[1].toLowerCase()) : -1;
  const asOf = mi >= 0 ? d[3] + '-' + String(mi + 1).padStart(2, '0') + '-' + d[2].padStart(2, '0') : null;
  return { asOf, countries };
}

module.exports = async (req, res) => {
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 8000);
    const r = await fetch(PAGE, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; WACC-calculator)' }, signal: ctl.signal });
    clearTimeout(t);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const out = parseCRP(await r.text());
    const uk = out.countries.find(c => c.country === 'United Kingdom'), us = out.countries.find(c => c.country === 'United States');
    if (!uk || !us || !out.asOf) throw new Error('Could not find the expected table on the page');
    out.source = 'Damodaran (NYU Stern), country default spreads and risk premiums';
    out.url = PAGE;
    out.note = 'This is the web table. Damodaran also publishes mid-year updates as Excel files, which are not read here.';
    res.setHeader('Cache-Control', 'public, s-maxage=86400, stale-while-revalidate=604800');
    res.status(200).json(out);
  } catch (e) {
    res.setHeader('Cache-Control', 'no-store');
    res.status(502).json({ error: String(e && e.message || e) });
  }
};
module.exports.parseCRP = parseCRP;
