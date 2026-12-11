// api/companies.js - Companies House data for the related party finder.
//
//   POST { action: 'search', q }        -> { items: [{ number, name, status, address, created }] }
//   POST { action: 'lookup', number }   -> { company, officers, pscs, parents, fetched }
//        officers: each officer of the company with their other appointments
//        pscs:     people / entities with significant control
//        parents:  for corporate PSCs registered at Companies House, that company and its officers
//
// Everything for one company is gathered here in one request, so a lookup counts once against the
// visitor's daily limit. Only these fixed Companies House endpoints can be reached through this file.
//
// Environment variables needed in Vercel:
//   COMPANIES_HOUSE_API_KEY  a free REST API key from developer.company-information.service.gov.uk
//   CH_DAILY_LIMIT           optional: lookups per signed-in user per day (default 30)
//   CH_SITE_DAILY_LIMIT      optional: lookups across the whole site per day (default 400)
// Also uses the sign-in gate (GATE_SECRET, DATABASE_URL).
const { requireUser, hit } = require('./gate');

const BASE = 'https://api.company-information.service.gov.uk';
const NUM = /^[A-Z0-9]{8}$/;
const MAX_OFFICERS = 30;
const s = (v, n = 200) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').slice(0, n);

async function ch(path) {
  const r = await fetch(BASE + path, {
    headers: { Authorization: 'Basic ' + Buffer.from(String(process.env.COMPANIES_HOUSE_API_KEY).trim() + ':').toString('base64') }
  });
  if (r.status === 404) return null;
  if (r.status === 429) { const e = new Error('ch'); e.code = 'ch_busy'; throw e; }
  if (r.status === 401) { const e = new Error('ch 401'); e.code = 'ch_key_rejected'; throw e; }
  if (!r.ok) { console.error('companies house', r.status); const e = new Error('ch ' + r.status); e.code = 'ch_failed'; throw e; }
  return r.json();
}
const padNum = (n) => { n = String(n || '').toUpperCase().replace(/\s+/g, ''); return /^\d{1,7}$/.test(n) ? n.padStart(8, '0') : n; };

function appt(a) {
  const to = a.appointed_to || {};
  return { name: s(to.company_name, 160), number: s(to.company_number, 8), status: s(to.company_status, 30), role: s(a.officer_role, 40), from: s(a.appointed_on, 10), to: s(a.resigned_on, 10) };
}

async function officersOf(number, withAppointments) {
  const o = await ch(`/company/${number}/officers?items_per_page=100`);
  const items = ((o && o.items) || []).slice(0, MAX_OFFICERS);
  return Promise.all(items.map(async (it) => {
    const off = {
      name: s(it.name, 160), role: s(it.officer_role, 40), from: s(it.appointed_on, 10), to: s(it.resigned_on, 10),
      corporate: /corporate/.test(it.officer_role || ''), dob: it.date_of_birth ? `${it.date_of_birth.month || ''}/${it.date_of_birth.year || ''}` : '',
      appointments: []
    };
    const link = it.links && it.links.officer && it.links.officer.appointments;
    if (withAppointments && link && /^\/officers\/[A-Za-z0-9_-]{6,60}\/appointments$/.test(link)) {
      try {
        const a = await ch(link + '?items_per_page=50');
        off.appointments = ((a && a.items) || []).map(appt).filter((x) => x.number !== number);
      } catch (e) { if (e.code === 'ch_busy' || e.code === 'ch_key_rejected') throw e; off.appointmentsError = true; }
    }
    return off;
  }));
}

async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'method' });
  if (!process.env.COMPANIES_HOUSE_API_KEY) return res.status(503).json({ error: 'ch_not_configured' });
  try {
    const user = await requireUser(req, res);
    if (!user) return;
    const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};

    if (b.action === 'search') {
      const q = s(b.q, 100).trim();
      if (q.length < 2) return res.status(400).json({ error: 'bad_query' });
      const n = padNum(q);
      if (NUM.test(n)) {
        const c = await ch(`/company/${n}`);
        return res.status(200).json({ items: c ? [{ number: c.company_number, name: s(c.company_name), status: s(c.company_status, 30), address: s(Object.values(c.registered_office_address || {}).join(', ')), created: s(c.date_of_creation, 10) }] : [] });
      }
      const r = await ch(`/search/companies?q=${encodeURIComponent(q)}&items_per_page=10`);
      const items = ((r && r.items) || []).map((i) => ({ number: s(i.company_number, 8), name: s(i.title), status: s(i.company_status, 30), address: s(i.address_snippet), created: s(i.date_of_creation, 10) }));
      return res.status(200).json({ items });
    }

    if (b.action === 'lookup') {
      const number = padNum(b.number);
      if (!NUM.test(number)) return res.status(400).json({ error: 'bad_number' });
      const limit = parseInt(process.env.CH_DAILY_LIMIT, 10) || 30;
      if (!(await hit('ch:' + user.uid, limit))) return res.status(429).json({ error: 'ch_daily_limit' });
      const siteLimit = parseInt(process.env.CH_SITE_DAILY_LIMIT, 10) || 400;
      if (!(await hit('ch:all', siteLimit))) return res.status(429).json({ error: 'ch_site_limit' });

      const c = await ch(`/company/${number}`);
      if (!c) return res.status(404).json({ error: 'not_found' });
      const acc = c.accounts || {};
      const company = {
        number, name: s(c.company_name), status: s(c.company_status, 30), type: s(c.type, 40), created: s(c.date_of_creation, 10),
        lastMadeUpTo: s(acc.last_accounts && acc.last_accounts.made_up_to, 10),
        nextStart: s(acc.next_accounts && acc.next_accounts.period_start_on, 10), nextEnd: s(acc.next_accounts && acc.next_accounts.period_end_on, 10),
        lastStart: s(acc.last_accounts && acc.last_accounts.period_start_on, 10), lastEnd: s(acc.last_accounts && acc.last_accounts.period_end_on, 10)
      };
      const [officers, pscRaw] = await Promise.all([officersOf(number, true), ch(`/company/${number}/persons-with-significant-control?items_per_page=50`)]);
      const pscs = ((pscRaw && pscRaw.items) || []).map((p) => ({
        name: s(p.name, 200), kind: s(p.kind, 80), from: s(p.notified_on, 10), to: s(p.ceased_on, 10),
        control: (p.natures_of_control || []).map((x) => s(x, 80)).slice(0, 8),
        regNumber: s(p.identification && p.identification.registration_number, 20), country: s(p.identification && (p.identification.country_registered || p.identification.place_registered), 80)
      }));
      // one level up: corporate PSCs registered at Companies House, with their officers (key management of the parent)
      const parents = [];
      for (const p of pscs.filter((p) => /corporate/.test(p.kind)).slice(0, 3)) {
        const pn = padNum(p.regNumber);
        if (!NUM.test(pn) || pn === number) continue;
        try {
          const pc = await ch(`/company/${pn}`);
          if (!pc) continue;
          parents.push({ number: pn, name: s(pc.company_name), status: s(pc.company_status, 30), officers: await officersOf(pn, false) });
        } catch (e) { if (e.code === 'ch_busy' || e.code === 'ch_key_rejected') throw e; }
      }
      return res.status(200).json({ company, officers, pscs, parents, fetched: new Date().toISOString() });
    }
    return res.status(400).json({ error: 'bad_action' });
  } catch (e) {
    if (e && e.code) return res.status(502).json({ error: e.code });
    console.error('companies error', e && e.message);
    return res.status(500).json({ error: 'server' });
  }
}

module.exports = handler;
module.exports.config = { maxDuration: 60 };
