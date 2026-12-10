// api/portal.js - FinQuant Audit Room: auditor and client logins, request list, file exchange and e-signing.
// One function for every action: POST { action, ... }. Signed-in actions send Authorization: Bearer <token>.
//
// Environment variables in Vercel:
//   DATABASE_URL        already set by the Neon integration
//   GATE_SECRET         already set for the sign-in gate (32+ characters)
//   PORTAL_SIGNUP_CODE  NEW: a long code that only you know, needed to register an audit firm
//   RESEND_API_KEY      optional, with PORTAL_EMAIL_FROM: invite, signing, reminder and password emails
//   PORTAL_EMAIL_FROM   optional, e.g. "Audit Room <noreply@finquantlabs.live>" (domain verified in Resend)
//   PORTAL_MAX_MB       optional cap on all stored files together (default 700): the database is shared with the sign-in gate
const crypto = require('crypto');
const { neon } = require('@neondatabase/serverless');

const CHUNK = 2.5 * 1024 * 1024; // must match audit-room.js
const MAX_FILE = 20 * 1024 * 1024;
const MAX_PER_ENGAGEMENT = 300 * 1024 * 1024;
const SESSION_HOURS = 12;
const INVITE_DAYS = 7;
const SCHEMA = 2;
const maxTotal = () => (Number(process.env.PORTAL_MAX_MB) || 700) * 1024 * 1024;
const BLOCKED = /\.(exe|msi|bat|cmd|com|scr|js|jse|mjs|vbs|vbe|wsf|ps1|jar|html?|xhtml|svg|hta|lnk|iso|img|apk|app|sh|dll|reg|pif|cpl)[. ]*$/i;
const AREAS = { General: 'GN', Cash: 'CA', Revenue: 'RV', Receivables: 'RC', Payables: 'PY', Payroll: 'PR', 'Fixed assets': 'FA', Inventory: 'IN', Tax: 'TX' };
const STANDARD = [
  ['General', 'Trial balance and nominal ledger export'], ['General', 'Signed board minutes for the year and to date'],
  ['General', 'Cash flow forecast for going concern'], ['Cash', 'Bank statements and year-end reconciliations'],
  ['Revenue', 'Sales listing by month and customer'], ['Receivables', 'Aged debtors listing at year end'],
  ['Payables', 'Aged creditors listing and supplier statements'], ['Payroll', 'Payroll summary and year-end journals'],
  ['Fixed assets', 'Fixed asset register with additions and disposals'], ['Inventory', 'Stock count sheets and valuation'],
  ['Tax', 'VAT returns and reconciliation to the ledger']
];

/* ---------- database ---------- */
let sql = null;
let ready = null;
function db() {
  if (!sql) sql = neon(process.env.DATABASE_URL);
  if (!ready) ready = schema().catch((e) => { ready = null; throw e; });
  return ready;
}
async function schema() {
  try { const [m] = await sql`select v from ar_meta`; if (m && m.v === SCHEMA) return; } catch (e) { /* first run */ }
  await sql`create table if not exists ar_firms (id uuid primary key default gen_random_uuid(), name text not null, created_at timestamptz not null default now())`;
  await sql`create table if not exists ar_clients (id uuid primary key default gen_random_uuid(), firm_id uuid not null references ar_firms, name text not null, created_at timestamptz not null default now())`;
  await sql`create table if not exists ar_users (id uuid primary key default gen_random_uuid(), firm_id uuid not null references ar_firms,
    role text not null check (role in ('auditor','client')), client_id uuid references ar_clients, email text not null unique, name text not null,
    pass text, email_verified boolean not null default false, session_version int not null default 1, active boolean not null default true,
    created_at timestamptz not null default now(), check ((role = 'client') = (client_id is not null)))`;
  await sql`create table if not exists ar_invites (token_hash text primary key, user_id uuid not null references ar_users, emailed boolean not null default false, expires_at timestamptz not null, used_at timestamptz)`;
  await sql`create table if not exists ar_attempts (key text not null, at timestamptz not null default now())`;
  await sql`create table if not exists ar_engagements (id uuid primary key default gen_random_uuid(), client_id uuid not null references ar_clients, year_end date not null, created_at timestamptz not null default now(), unique (client_id, year_end))`;
  await sql`create table if not exists ar_requests (id uuid primary key default gen_random_uuid(), engagement_id uuid not null references ar_engagements, ref text not null, area text not null, title text not null,
    detail text not null default '', due date not null, status text not null default 'open' check (status in ('open','submitted','returned','accepted')), created_at timestamptz not null default now(), unique (engagement_id, ref))`;
  await sql`create table if not exists ar_files (id uuid primary key default gen_random_uuid(), engagement_id uuid not null references ar_engagements, request_id uuid references ar_requests, name text not null, size int not null,
    parts int not null, sha256 text, is_pdf boolean not null default false, complete boolean not null default false, uploaded_by uuid not null references ar_users, created_at timestamptz not null default now())`;
  await sql`create table if not exists ar_chunks (file_id uuid not null references ar_files on delete cascade, n int not null, data bytea not null, primary key (file_id, n))`;
  await sql`create table if not exists ar_events (id bigserial primary key, request_id uuid not null references ar_requests, kind text not null check (kind in ('message','file','status')), user_id uuid not null references ar_users,
    who text not null, role text not null, body text not null default '', file_id uuid references ar_files, created_at timestamptz not null default now())`;
  await sql`create table if not exists ar_documents (id uuid primary key default gen_random_uuid(), engagement_id uuid not null references ar_engagements, title text not null, file_id uuid not null references ar_files,
    status text not null default 'awaiting' check (status in ('awaiting','signed','declined','void')), sent_by uuid not null references ar_users, created_at timestamptz not null default now())`;
  await sql`create table if not exists ar_signers (document_id uuid not null references ar_documents, user_id uuid not null references ar_users, signed_at timestamptz, signed_name text, signature text,
    ip text, identity text, account_name text, account_email text, declined_at timestamptz, reason text, primary key (document_id, user_id))`;
  // version 2
  const [fresh] = await sql`select to_regclass('ar_members') is null as yes`;
  await sql`alter table ar_users add column if not exists admin boolean not null default false, add column if not exists totp text, add column if not exists totp_pending text, add column if not exists totp_step bigint not null default 0`;
  await sql`alter table ar_users drop constraint if exists ar_users_check`;
  await sql`alter table ar_invites add column if not exists reset_code boolean not null default false`;
  await sql`alter table ar_files add column if not exists sealed boolean not null default false`;
  await sql`alter table ar_documents add column if not exists client_visible boolean not null default false`;
  await sql`alter table ar_signers add column if not exists page int, add column if not exists x real, add column if not exists y real`;
  await sql`create table if not exists ar_members (user_id uuid not null references ar_users, client_id uuid not null references ar_clients, primary key (user_id, client_id))`;
  if (fresh.yes) {
    await sql`insert into ar_members (user_id, client_id) select id, client_id from ar_users where client_id is not null on conflict do nothing`;
    await sql`update ar_documents d set client_visible = true where exists (select 1 from ar_signers s join ar_users p on p.id = s.user_id where s.document_id = d.id and p.role = 'client')`;
  }
  await sql`update ar_users u set admin = true where u.id = (select a.id from ar_users a where a.firm_id = u.firm_id and a.role = 'auditor' and a.active order by a.created_at limit 1)
    and not exists (select 1 from ar_users b where b.firm_id = u.firm_id and b.admin and b.active)`;
  await sql`create table if not exists ar_meta (v int not null)`;
  await sql`delete from ar_meta`;
  await sql`insert into ar_meta (v) values (${SCHEMA})`;
}

/* ---------- small helpers ---------- */
class Fail extends Error { constructor(status, message) { super(message); this.status = status; } }
const no = (message = 'That item was not found.', status = 404) => { throw new Fail(status, message); };
const str = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);
const need = (v, max, what, min = 1) => { const s = str(v, max); if (s.length < min) no('Enter ' + what + '.', 400); return s; };
const id = (v) => (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v)) ? String(v) : no());
const emailOf = (v) => { const e = str(v, 200).toLowerCase(); if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e)) no('Enter a valid email address.', 400); return e; };
const dateOf = (v) => { const s = String(v || ''); const d = new Date(s + 'T00:00:00Z'); if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || isNaN(d) || d.toISOString().slice(0, 10) !== s) no('Enter a valid date.', 400); return s; };
const sha = (v) => crypto.createHash('sha256').update(v).digest('hex');
const ipOf = (req) => String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';

/* ---------- passwords, sessions, limits ---------- */
function hashPassword(p) {
  const salt = crypto.randomBytes(16);
  return salt.toString('hex') + ':' + crypto.scryptSync(p, salt, 64).toString('hex');
}
function passwordMatches(p, stored) {
  const [salt, want] = String(stored).split(':');
  const got = crypto.scryptSync(p, Buffer.from(salt, 'hex'), 64);
  return crypto.timingSafeEqual(got, Buffer.from(want, 'hex'));
}
const DUMMY = hashPassword('not-a-real-password');
const newPassword = (v) => { const p = String(v || ''); if (p.length < 10 || p.length > 200) no('Use a password of at least 10 characters.', 400); return p; };
const mac = (body) => crypto.createHmac('sha256', process.env.GATE_SECRET + ':audit-room').update(body).digest('base64url');
function session(user) {
  const body = Buffer.from(JSON.stringify({ uid: user.id, v: user.session_version, exp: Date.now() + SESSION_HOURS * 36e5 })).toString('base64url');
  return body + '.' + mac(body);
}
async function signedIn(req) {
  const [body, sig] = String(req.headers.authorization || '').replace(/^Bearer /, '').split('.');
  let p = null;
  if (body && sig) {
    const want = Buffer.from(mac(body)); const got = Buffer.from(sig);
    if (want.length === got.length && crypto.timingSafeEqual(want, got)) p = JSON.parse(Buffer.from(body, 'base64url').toString());
  }
  if (!p || !(p.exp > Date.now())) no('Please sign in again.', 401);
  const [u] = await sql`select id, firm_id, role, email, name, email_verified, admin, (totp is not null) as has_code from ar_users where id = ${p.uid} and active and session_version = ${p.v}`;
  if (!u) no('Please sign in again.', 401);
  return u;
}
async function limit(key, max) {
  const [r] = await sql`select count(*)::int as n from ar_attempts where key = ${key} and at > now() - interval '15 minutes'`;
  if (r.n >= max) no('Too many attempts. Wait 15 minutes and try again.', 429);
}
const count = (key) => sql`insert into ar_attempts (key) values (${key})`;

/* ---------- two-step codes (authenticator app, RFC 6238) ---------- */
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function toBase32(buf) {
  let bits = ''; let out = '';
  for (const b of buf) bits += b.toString(2).padStart(8, '0');
  for (let i = 0; i < bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)];
  return out;
}
function fromBase32(text) {
  let bits = ''; const out = [];
  for (const c of text) bits += B32.indexOf(c).toString(2).padStart(5, '0');
  for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(out);
}
function totpAt(secret, step) {
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', fromBase32(secret)).update(msg).digest();
  return String((h.readUInt32BE(h[h.length - 1] & 15) & 0x7fffffff) % 1000000).padStart(6, '0');
}
// The 30-second step a code belongs to (allowing one either side for clock drift), or 0.
function codeStep(secret, code) {
  const c = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(c)) return 0;
  const now = Math.floor(Date.now() / 30000);
  for (const step of [now, now - 1, now + 1]) if (crypto.timingSafeEqual(Buffer.from(totpAt(secret, step)), Buffer.from(c))) return step;
  return 0;
}
const boxKey = () => crypto.createHash('sha256').update(process.env.GATE_SECRET + ':audit-room-codes').digest();
function encrypt(text) {
  const iv = crypto.randomBytes(12); const c = crypto.createCipheriv('aes-256-gcm', boxKey(), iv);
  const body = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), body].map((x) => x.toString('base64')).join('.');
}
function decrypt(sealed) {
  const [iv, tag, body] = sealed.split('.').map((x) => Buffer.from(x, 'base64'));
  const c = crypto.createDecipheriv('aes-256-gcm', boxKey(), iv); c.setAuthTag(tag);
  return Buffer.concat([c.update(body), c.final()]).toString('utf8');
}
// Each code works once.
async function useCode(userId, sealed, code) {
  const step = codeStep(decrypt(sealed), code);
  return !!step && (await sql`update ar_users set totp_step = ${step} where id = ${userId} and totp_step < ${step} returning id`).length > 0;
}

/* ---------- email (optional) ---------- */
const emailOn = () => !!(process.env.RESEND_API_KEY && process.env.PORTAL_EMAIL_FROM);
async function email(to, subject, text) {
  if (!emailOn()) return false;
  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + process.env.RESEND_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: process.env.PORTAL_EMAIL_FROM, to, subject, text })
    });
    return r.ok;
  } catch (e) { return false; }
}
// Links in emails use a fixed address, never one taken from the incoming request on the live site.
function pageUrl(req) {
  const base = process.env.PORTAL_URL || (process.env.VERCEL_ENV === 'production' ? 'https://finquantlabs.live'
    : 'https://' + (process.env.VERCEL_BRANCH_URL || req.headers.host));
  return base.replace(/\/+$/, '') + '/audit-room.html';
}

// A one-time link to set a password. Emailed to the person when email is set up, so the sender never sees it.
async function invite(req, user, resetCode = false) {
  const token = crypto.randomBytes(32).toString('base64url');
  const link = pageUrl(req) + '#invite=' + token;
  const emailed = await email(user.email, 'Your Audit Room link',
    'Hello ' + user.name + ',\n\nSet your password for the Audit Room here (valid for ' + INVITE_DAYS + ' days, one use):\n' + link + '\n\nIf you were not expecting this, ignore it.');
  await sql`delete from ar_invites where user_id = ${user.id}`;
  await sql`insert into ar_invites (token_hash, user_id, emailed, reset_code, expires_at) values (${sha(token)}, ${user.id}, ${emailed}, ${resetCode}, now() + make_interval(days => ${INVITE_DAYS}::int))`;
  return emailed ? { emailed: true } : { emailed: false, link };
}

/* ---------- access checks: every item is reached through these ---------- */
const auditorOnly = (u) => { if (u.role !== 'auditor') no('Only the audit team can do that.', 403); };
const adminOnly = (u) => { auditorOnly(u); if (!u.admin) no('Only the firm administrator can do that.', 403); };
async function engagement(u, eid) {
  const [e] = await sql`select e.id, e.client_id, e.year_end::text as year_end, c.name as client from ar_engagements e join ar_clients c on c.id = e.client_id
    where e.id = ${id(eid)} and c.firm_id = ${u.firm_id} and (${u.role}::text = 'auditor' or exists (select 1 from ar_members m where m.client_id = c.id and m.user_id = ${u.id}))`;
  return e || no();
}
async function request(u, rid) {
  const [r] = await sql`select id, engagement_id, ref, area, title, detail, due::text as due, status from ar_requests where id = ${id(rid)}`;
  if (!r) no();
  await engagement(u, r.engagement_id);
  return r;
}
// Clients see a document only if a client contact was asked to sign it, and never once withdrawn.
const clientSees = async (did) => (await sql`select 1 from ar_documents where id = ${did} and client_visible and status <> 'void'`).length > 0;
async function document(u, did) {
  const [d] = await sql`select d.id, d.engagement_id, d.title, d.status, d.file_id, f.name as file_name, f.sha256 from ar_documents d join ar_files f on f.id = d.file_id where d.id = ${id(did)}`;
  if (!d) no();
  await engagement(u, d.engagement_id);
  if (u.role === 'client' && !(await clientSees(d.id))) no();
  return d;
}
const event = (u, rid, kind, body, fileId = null) =>
  sql`insert into ar_events (request_id, kind, user_id, who, role, body, file_id) values (${rid}, ${kind}, ${u.id}, ${u.name}, ${u.role}, ${body}, ${fileId})`;

async function addRequest(eid, area, title, detail, due) {
  const [n] = await sql`select coalesce(max(split_part(ref, '-', 2)::int), 0)::int as n from ar_requests where engagement_id = ${eid} and area = ${area}`;
  const ref = AREAS[area] + '-' + String(n.n + 1).padStart(2, '0');
  await sql`insert into ar_requests (engagement_id, ref, area, title, detail, due) values (${eid}, ${ref}, ${area}, ${title}, ${detail}, ${due}::date)`;
}

/* ---------- actions open to visitors ---------- */
const open = {
  async config() { return { email: emailOn() }; },

  async register(b, req) {
    const ip = 'reg:' + sha(ipOf(req));
    await limit(ip, 8);
    const code = process.env.PORTAL_SIGNUP_CODE || '';
    if (code.length < 12) no('Firm registration is not switched on yet.', 403);
    if (!crypto.timingSafeEqual(Buffer.from(sha(String(b.code || ''))), Buffer.from(sha(code)))) { await count(ip); no('That registration code is not right.', 403); }
    const firm = need(b.firm, 100, 'the firm name'); const name = need(b.name, 100, 'your name');
    const mail = emailOf(b.email); const pass = hashPassword(newPassword(b.password));
    if ((await sql`select 1 from ar_users where email = ${mail}`).length) no('That email already has an account.', 409);
    const [f] = await sql`insert into ar_firms (name) values (${firm}) returning id`;
    const [u] = await sql`insert into ar_users (firm_id, role, admin, email, name, pass) values (${f.id}, 'auditor', true, ${mail}, ${name}, ${pass}) returning id, session_version`;
    return { token: session(u) };
  },

  async login(b, req) {
    const mail = emailOf(b.email);
    const keys = ['in:' + sha(mail + ' ' + ipOf(req)), 'em:' + sha(mail), 'ip:' + sha(ipOf(req))];
    await limit(keys[0], 8); await limit(keys[1], 30); await limit(keys[2], 40);
    await sql`delete from ar_attempts where at < now() - interval '1 day'`;
    const [u] = await sql`select id, pass, totp, session_version from ar_users where email = ${mail} and active`;
    const ok = passwordMatches(String(b.password || '').slice(0, 200), (u && u.pass) || DUMMY);
    const wrong = async (message) => { for (const k of keys) await count(k); no(message, 401); };
    if (!u || !u.pass || !ok) await wrong('Email or password is not right.');
    if (u.totp) {
      if (!b.code) return { needCode: true };
      if (!(await useCode(u.id, u.totp, b.code))) await wrong('That code is not right. Wait for a new one and try again.');
    }
    return { token: session(u) };
  },

  async forgot(b, req) {
    if (!emailOn()) no('Ask your auditor to send you a new link.', 400);
    const mail = emailOf(b.email); const key = 'pw:' + sha(ipOf(req));
    await limit(key, 5); await count(key);
    await limit('pwm:' + sha(mail), 3); await count('pwm:' + sha(mail));
    const [u] = await sql`select id, name, email from ar_users where email = ${mail} and active`;
    if (u) await invite(req, u);
    return { ok: true }; // the same answer whether or not the account exists
  },

  async invite(b) {
    const [i] = await sql`select u.name, u.email, u.role, f.name as firm from ar_invites i join ar_users u on u.id = i.user_id join ar_firms f on f.id = u.firm_id
      where i.token_hash = ${sha(String(b.invite || ''))} and i.used_at is null and i.expires_at > now() and u.active`;
    return i || no('This link has expired or has already been used. Ask for a new one.', 410);
  },

  async accept(b) {
    const gone = 'This link has expired or has already been used. Ask for a new one.';
    const token = sha(String(b.invite || ''));
    if (!(await sql`select 1 from ar_invites where token_hash = ${token} and used_at is null and expires_at > now()`).length) no(gone, 410);
    const pass = hashPassword(newPassword(b.password));
    const [i] = await sql`update ar_invites set used_at = now() where token_hash = ${token} and used_at is null and expires_at > now() returning user_id, emailed, reset_code`;
    if (!i) no(gone, 410);
    const [u] = await sql`update ar_users set pass = ${pass}, email_verified = ${i.emailed}, session_version = session_version + 1,
      totp = case when ${i.reset_code}::boolean then null else totp end where id = ${i.user_id} and active returning id, session_version, totp`;
    if (!u) no('This account is not active.', 403);
    // "Forgot password" must not get round two-step codes: sign in again with one.
    return u.totp ? { signIn: true } : { token: session(u) };
  }
};

/* ---------- actions that need a signed-in user ---------- */
const actions = {
  async home(u) {
    const [firm] = await sql`select name from ar_firms where id = ${u.firm_id}`;
    const aud = u.role === 'auditor';
    const clients = await sql`select c.id, c.name from ar_clients c where c.firm_id = ${u.firm_id}
      and (${aud}::boolean or exists (select 1 from ar_members m where m.client_id = c.id and m.user_id = ${u.id})) order by c.name`;
    const engagements = await sql`select e.id, e.client_id, e.year_end::text as year_end from ar_engagements e join ar_clients c on c.id = e.client_id
      where c.firm_id = ${u.firm_id} and (${aud}::boolean or exists (select 1 from ar_members m where m.client_id = c.id and m.user_id = ${u.id})) order by e.year_end desc, c.name`;
    const people = aud ? await sql`select p.id, p.name, p.email, p.role, p.admin, (p.pass is not null) as joined,
      (select coalesce(json_agg(m.client_id), '[]'::json) from ar_members m where m.user_id = p.id) as clients from ar_users p where p.firm_id = ${u.firm_id} and p.active order by p.name` : [];
    return { user: { id: u.id, name: u.name, email: u.email, role: u.role, admin: u.admin, hasCode: u.has_code }, firm: firm.name, clients, engagements, people, email: emailOn() };
  },

  async engagement(u, b) {
    const e = await engagement(u, b.engagementId);
    const requests = await sql`select r.id, r.ref, r.area, r.title, r.detail, r.due::text as due, r.status,
      (select count(*)::int from ar_files f where f.request_id = r.id and f.complete) as files from ar_requests r where r.engagement_id = ${e.id} order by r.ref`;
    const documents = await sql`select d.id, d.title, d.status, d.file_id, d.created_at, f.name as file_name, f.sha256 from ar_documents d join ar_files f on f.id = d.file_id where d.engagement_id = ${e.id} order by d.created_at desc`;
    const signers = await sql`select s.document_id, s.user_id, u.name, u.role, s.signed_at, s.declined_at, s.reason, s.page, s.x, s.y from ar_signers s join ar_users u on u.id = s.user_id
      join ar_documents d on d.id = s.document_id where d.engagement_id = ${e.id} order by u.name`;
    const shown = [];
    for (const d of documents) if (u.role === 'auditor' || await clientSees(d.id)) shown.push({ ...d, signers: signers.filter((s) => s.document_id === d.id) });
    return { requests, documents: shown };
  },

  async request(u, b) {
    const r = await request(u, b.requestId);
    const events = await sql`select e.kind, e.who, e.role, e.body, e.file_id, f.name as file_name, e.created_at from ar_events e left join ar_files f on f.id = e.file_id where e.request_id = ${r.id} order by e.id`;
    return { request: r, events };
  },

  async addClient(u, b) {
    auditorOnly(u);
    const name = need(b.name, 100, 'the client name'); const ye = dateOf(b.yearEnd);
    const [c] = await sql`insert into ar_clients (firm_id, name) values (${u.firm_id}, ${name}) returning id`;
    const [e] = await sql`insert into ar_engagements (client_id, year_end) values (${c.id}, ${ye}::date) returning id`;
    return { engagementId: e.id };
  },

  async addPerson(u, b, req) {
    auditorOnly(u);
    const name = need(b.name, 100, 'their name'); const mail = emailOf(b.email);
    let client = null;
    if (b.clientId) {
      const [c] = await sql`select id, name from ar_clients where id = ${id(b.clientId)} and firm_id = ${u.firm_id}`;
      client = c || no();
    } else adminOnly(u);
    const role = client ? 'client' : 'auditor';
    const [old] = await sql`select id, firm_id, role, active, name, email from ar_users where email = ${mail}`;
    if (old && old.firm_id !== u.firm_id) no('That email already has an account with another firm.', 409);
    if (old && old.active) {
      // The same person can act for more than one client, with one login.
      if (!client || old.role !== 'client') no(old.role === 'auditor' ? 'That email belongs to someone on the audit team.' : 'That email belongs to a client contact.', 409);
      if (!(await sql`insert into ar_members (user_id, client_id) values (${old.id}, ${client.id}) on conflict do nothing returning user_id`).length) no('That person already has access.', 409);
      await email(old.email, 'You have been added in the Audit Room', 'Hello ' + old.name + ',\n\nYou can now see another client in the Audit Room. Sign in as usual:\n' + pageUrl(req));
      return { added: true };
    }
    let user;
    if (!old) [user] = await sql`insert into ar_users (firm_id, role, email, name) values (${u.firm_id}, ${role}, ${mail}, ${name}) returning id, name, email`;
    else [user] = await sql`update ar_users set active = true, role = ${role}, admin = false, name = ${name}, pass = null, totp = null, session_version = session_version + 1 where id = ${old.id} returning id, name, email`;
    await sql`delete from ar_members where user_id = ${user.id}`;
    if (client) await sql`insert into ar_members (user_id, client_id) values (${user.id}, ${client.id})`;
    return invite(req, user);
  },

  async newLink(u, b, req) {
    auditorOnly(u);
    const [p] = await sql`select id, name, email, role from ar_users where id = ${id(b.userId)} and firm_id = ${u.firm_id} and active`;
    if (!p) no();
    // A new link lets its holder set that person's password, so only the administrator may issue one for the audit team.
    if (p.role === 'auditor') adminOnly(u);
    return invite(req, p, true);
  },

  async removePerson(u, b) {
    auditorOnly(u);
    if (b.userId === u.id) no('You cannot remove yourself.', 400);
    const [p] = await sql`select id, role from ar_users where id = ${id(b.userId)} and firm_id = ${u.firm_id} and active`;
    if (!p) no();
    if (p.role === 'auditor') adminOnly(u);
    else {
      if (b.clientId) await sql`delete from ar_members where user_id = ${p.id} and client_id = ${id(b.clientId)}`;
      if ((await sql`select 1 from ar_members where user_id = ${p.id} limit 1`).length && b.clientId) return { ok: true };
    }
    await sql`update ar_users set active = false, session_version = session_version + 1 where id = ${p.id}`;
    await sql`delete from ar_invites where user_id = ${p.id}`;
    return { ok: true };
  },

  async changePassword(u, b) {
    const key = 'cp:' + u.id;
    await limit(key, 8);
    const [me] = await sql`select pass from ar_users where id = ${u.id}`;
    if (!passwordMatches(String(b.current || '').slice(0, 200), me.pass)) { await count(key); no('Your current password is not right.', 403); }
    const pass = hashPassword(newPassword(b.password));
    const [after] = await sql`update ar_users set pass = ${pass}, session_version = session_version + 1 where id = ${u.id} returning id, session_version`;
    return { token: session(after) }; // signs out every other device
  },

  async codeStart(u, b) {
    const key = 'cp:' + u.id;
    await limit(key, 8);
    const [me] = await sql`select pass, totp from ar_users where id = ${u.id}`;
    if (!passwordMatches(String(b.password || '').slice(0, 200), me.pass)) { await count(key); no('Your password is not right.', 403); }
    if (me.totp) no('Two-step codes are already on.', 409);
    const secret = toBase32(crypto.randomBytes(20));
    await sql`update ar_users set totp_pending = ${encrypt(secret)} where id = ${u.id}`;
    return { secret, uri: 'otpauth://totp/' + encodeURIComponent('Audit Room:' + u.email) + '?secret=' + secret + '&issuer=' + encodeURIComponent('Audit Room') };
  },

  async codeConfirm(u, b) {
    const [me] = await sql`select totp_pending from ar_users where id = ${u.id}`;
    const step = me.totp_pending ? codeStep(decrypt(me.totp_pending), b.code) : 0;
    if (!step) no('That code is not right. Check the key in your app and try the next code.', 400);
    await sql`update ar_users set totp = totp_pending, totp_pending = null, totp_step = ${step} where id = ${u.id}`;
    return { ok: true };
  },

  async codeOff(u, b) {
    const key = 'cp:' + u.id;
    await limit(key, 8);
    const [me] = await sql`select pass, totp from ar_users where id = ${u.id}`;
    if (!me.totp) return { ok: true };
    if (!passwordMatches(String(b.password || '').slice(0, 200), me.pass) || !(await useCode(u.id, me.totp, b.code))) { await count(key); no('Password or code is not right.', 403); }
    await sql`update ar_users set totp = null where id = ${u.id}`;
    return { ok: true };
  },

  async addRequest(u, b) {
    auditorOnly(u);
    const e = await engagement(u, b.engagementId);
    if (!Object.prototype.hasOwnProperty.call(AREAS, b.area)) no('Choose an audit area.', 400);
    await addRequest(e.id, b.area, need(b.title, 140, 'what you need'), str(b.detail, 2000), dateOf(b.due));
    return { ok: true };
  },

  async addStandard(u, b) {
    auditorOnly(u);
    const e = await engagement(u, b.engagementId);
    if ((await sql`select 1 from ar_requests where engagement_id = ${e.id} limit 1`).length) no('This engagement already has requests.', 409);
    const due = new Date(e.year_end + 'T00:00:00Z'); due.setUTCDate(due.getUTCDate() + 21);
    for (const [area, title] of STANDARD) await addRequest(e.id, area, title, '', due.toISOString().slice(0, 10));
    return { ok: true };
  },

  async deleteRequest(u, b) {
    auditorOnly(u);
    const r = await request(u, b.requestId);
    const gone = await sql`delete from ar_requests r where r.id = ${r.id} and not exists (select 1 from ar_events where request_id = r.id) and not exists (select 1 from ar_files where request_id = r.id) returning r.id`;
    if (!gone.length) no('This request has history, so it cannot be deleted.', 409);
    return { ok: true };
  },

  async message(u, b) {
    const r = await request(u, b.requestId);
    await event(u, r.id, 'message', need(b.text, 2000, 'a message'));
    return { ok: true };
  },

  async submit(u, b) {
    const r = await request(u, b.requestId);
    if (u.role !== 'client') no('Only the client submits.', 403);
    const [has] = await sql`select exists (select 1 from ar_events where request_id = ${r.id} and role = 'client' and kind <> 'status'
      and id > coalesce((select max(id) from ar_events where request_id = ${r.id} and kind = 'status' and body = 'Returned to client'), 0)) as ok`;
    if (!has.ok) no('Attach a file or write a reply before submitting.', 400);
    const done = await sql`update ar_requests set status = 'submitted' where id = ${r.id} and status in ('open','returned') returning id`;
    if (!done.length) no('This request cannot be submitted now.', 409);
    await event(u, r.id, 'status', 'Submitted for review');
    return { ok: true };
  },

  async review(u, b) {
    auditorOnly(u);
    const r = await request(u, b.requestId);
    const rules = { accepted: ['submitted', 'Accepted'], returned: ['submitted', 'Returned to client'], open: ['accepted', 'Reopened'] };
    if (!Object.prototype.hasOwnProperty.call(rules, b.decision)) no('Unknown decision.', 400);
    const note = str(b.note, 2000);
    if (b.decision === 'returned' && !note) no('Write the reason in the message box first.', 400);
    const done = await sql`update ar_requests set status = ${b.decision} where id = ${r.id} and status = ${rules[b.decision][0]} returning id`;
    if (!done.length) no('This request has changed. Close it and open it again.', 409);
    if (note) await event(u, r.id, 'message', note);
    await event(u, r.id, 'status', rules[b.decision][1]);
    return { ok: true };
  },

  async startUpload(u, b) {
    const e = await engagement(u, b.engagementId);
    let rid = null;
    if (b.requestId) {
      const r = await request(u, b.requestId);
      if (r.engagement_id !== e.id) no();
      if (u.role === 'client' && r.status === 'accepted') no('This request is already accepted.', 409);
      rid = r.id;
    } else auditorOnly(u);
    const size = Number(b.size);
    if (!Number.isInteger(size) || size < 1 || size > MAX_FILE) no('Files must be 20 MB or smaller.', 400);
    const name = need(String(b.name || '').replace(/[\\/:*?"<>|\r\n\t]/g, '_'), 160, 'a file name');
    if (BLOCKED.test(name)) no('That type of file is not allowed. Send documents, spreadsheets, PDFs, images or zip files.', 400);
    await sql`delete from ar_files where engagement_id = ${e.id} and not complete and created_at < now() - interval '1 day'`; // abandoned uploads
    const [used] = await sql`select coalesce(sum(size), 0)::bigint as n from ar_files where engagement_id = ${e.id}`;
    if (Number(used.n) + size > MAX_PER_ENGAGEMENT) no('This engagement has reached its storage limit.', 413);
    const [all] = await sql`select coalesce(sum(size), 0)::bigint as n from ar_files`;
    if (Number(all.n) + size > maxTotal()) no('The Audit Room is full. Ask the firm to export and delete old engagements.', 413);
    const [f] = await sql`insert into ar_files (engagement_id, request_id, name, size, parts, uploaded_by) values (${e.id}, ${rid}, ${name}, ${size}, ${Math.ceil(size / CHUNK)}, ${u.id}) returning id, parts`;
    return { fileId: f.id, parts: f.parts };
  },

  async uploadPart(u, b) {
    const [f] = await sql`select id, size, parts, engagement_id from ar_files where id = ${id(b.fileId)} and uploaded_by = ${u.id} and not sealed and not complete`;
    if (!f) no();
    await engagement(u, f.engagement_id);
    const n = Number(b.n); const data = String(b.data || '');
    if (!Number.isInteger(n) || n < 0 || n >= f.parts) no('Bad upload part.', 400);
    if (!data || data.length > Math.ceil(CHUNK / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) no('Bad upload part.', 400);
    // Each part must be exactly the size declared, so the storage limits cannot be got round.
    if (Buffer.from(data, 'base64').length !== Math.min(CHUNK, f.size - n * CHUNK)) no('Bad upload part.', 400);
    // The row lock stops a part being swapped once the file is being sealed and hashed.
    const put = await sql`insert into ar_chunks (file_id, n, data) select id, ${n}::int, decode(${data}::text, 'base64') from ar_files where id = ${f.id} and not sealed for share
      on conflict (file_id, n) do update set data = excluded.data returning n`;
    if (!put.length) no('This file has already been saved.', 409);
    return { ok: true };
  },

  async finishUpload(u, b) {
    const [f] = await sql`update ar_files set sealed = true where id = ${id(b.fileId)} and uploaded_by = ${u.id} and not complete and not sealed returning id, engagement_id, request_id, name, size, parts`;
    if (!f) no();
    await engagement(u, f.engagement_id);
    // Hashed inside the database, so large files are not read back out.
    const [h] = await sql`select count(*)::int as parts, coalesce(sum(length(data)), 0)::int as total, encode(sha256(string_agg(data, ''::bytea order by n)), 'hex') as hash,
      coalesce(bool_or(n = 0 and substring(data from 1 for 5) = convert_to('%PDF-', 'UTF8')), false) as pdf from ar_chunks where file_id = ${f.id}`;
    if (h.parts !== f.parts || h.total !== f.size) {
      await sql`update ar_files set sealed = false where id = ${f.id}`;
      no('The upload was incomplete. Try again.', 400);
    }
    await sql`update ar_files set complete = true, is_pdf = ${h.pdf}, sha256 = ${h.hash} where id = ${f.id}`;
    if (f.request_id) await event(u, f.request_id, 'file', f.name, f.id);
    return { ok: true };
  },

  async download(u, b) {
    const [f] = await sql`select id, engagement_id, request_id, name, parts from ar_files where id = ${id(b.fileId)} and complete`;
    if (!f) no();
    await engagement(u, f.engagement_id);
    if (u.role === 'client' && !f.request_id) {
      // A file outside the request list is a signature document.
      let ok = false;
      for (const d of await sql`select id from ar_documents where file_id = ${f.id}`) ok = ok || await clientSees(d.id);
      if (!ok) no();
    }
    const [c] = await sql`select encode(data, 'base64') as data from ar_chunks where file_id = ${f.id} and n = ${Number(b.n) | 0}`;
    if (!c) no();
    return { name: f.name, parts: f.parts, data: c.data.replace(/\n/g, '') };
  },

  async send(u, b, req) {
    auditorOnly(u);
    const e = await engagement(u, b.engagementId);
    const title = need(b.title, 140, 'a title');
    const [f] = await sql`select id, is_pdf from ar_files where id = ${id(b.fileId)} and engagement_id = ${e.id} and complete and request_id is null`;
    if (!f) no();
    if (!f.is_pdf) no('Only PDF documents can be sent for signature.', 400);
    const ids = [...new Set(Array.isArray(b.signerIds) ? b.signerIds : [])];
    if (!ids.length || ids.length > 10) no('Choose between 1 and 10 signers.', 400);
    const people = [];
    for (const uid of ids) {
      const [p] = await sql`select id, name, email, role from ar_users where id = ${id(uid)} and firm_id = ${u.firm_id} and active
        and (role = 'auditor' or exists (select 1 from ar_members m where m.user_id = ar_users.id and m.client_id = ${e.client_id}))`;
      people.push(p || no('One of those signers does not belong to this engagement.', 400));
    }
    // Optional position for each signature: page number, and top-left corner as a share of the page.
    const places = b.places && typeof b.places === 'object' ? b.places : {};
    const share = (v) => typeof v === 'number' && v >= 0 && v <= 1;
    for (const p of people) {
      const at = Object.prototype.hasOwnProperty.call(places, p.id) ? places[p.id] : null;
      if (at && !(Number.isInteger(at.page) && at.page >= 1 && at.page <= 2000 && share(at.x) && share(at.y))) no('Place the signature boxes again.', 400);
      p.at = at || null;
    }
    const [d] = await sql`insert into ar_documents (engagement_id, title, file_id, sent_by, client_visible) values (${e.id}, ${title}, ${f.id}, ${u.id}, ${people.some((p) => p.role === 'client')}) returning id`;
    for (const p of people) await sql`insert into ar_signers (document_id, user_id, page, x, y) values (${d.id}, ${p.id}, ${p.at ? p.at.page : null}, ${p.at ? p.at.x : null}, ${p.at ? p.at.y : null})`;
    for (const p of people) if (p.id !== u.id) await email(p.email, 'A document is waiting for your signature', 'Hello ' + p.name + ',\n\n"' + title + '" is ready for you to sign in the Audit Room:\n' + pageUrl(req));
    return { ok: true };
  },

  async sign(u, b, req) {
    const d = await document(u, b.documentId);
    if (d.status !== 'awaiting') no('This document is no longer open for signing.', 409);
    if (b.agree !== true) no('Tick the box to confirm you are signing.', 400);
    if (b.sha256 !== d.sha256) no('The file you viewed does not match the one sent. Do not sign; contact your auditor.', 409);
    const name = need(b.name, 100, 'your full name', 2);
    const sig = String(b.signature || '');
    if (sig.length > 200000 || !/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$/.test(sig)) no('Draw your signature again.', 400);
    const done = await sql`update ar_signers set signed_at = now(), signed_name = ${name}, signature = ${sig}, ip = ${ipOf(req)}, account_name = ${u.name}, account_email = ${u.email},
      identity = ${u.email_verified ? 'Sign-in link emailed to the signer' : 'Email and password; email address not independently verified'}
      where document_id = ${d.id} and user_id = ${u.id} and signed_at is null and declined_at is null
      and exists (select 1 from ar_documents where id = ${d.id} and status = 'awaiting') returning user_id`;
    if (!done.length) no('You are not waiting to sign this document.', 403);
    await sql`update ar_documents set status = 'signed' where id = ${d.id} and status = 'awaiting' and not exists (select 1 from ar_signers where document_id = ${d.id} and signed_at is null)`;
    return { ok: true };
  },

  async decline(u, b) {
    const d = await document(u, b.documentId);
    if (d.status !== 'awaiting') no('This document is no longer open for signing.', 409);
    const done = await sql`update ar_signers set declined_at = now(), reason = ${need(b.reason, 500, 'a reason')} where document_id = ${d.id} and user_id = ${u.id} and signed_at is null and declined_at is null returning user_id`;
    if (!done.length) no('You are not waiting to sign this document.', 403);
    await sql`update ar_documents set status = 'declined' where id = ${d.id} and status = 'awaiting'`;
    return { ok: true };
  },

  async void(u, b) {
    auditorOnly(u);
    const d = await document(u, b.documentId);
    const done = await sql`update ar_documents set status = 'void' where id = ${d.id} and status = 'awaiting' returning id`;
    if (!done.length) no('Only a document still awaiting signature can be withdrawn.', 409);
    return { ok: true };
  },

  async certificate(u, b) {
    const d = await document(u, b.documentId);
    const signers = await sql`select account_name as name, account_email as email, signed_name, signature, signed_at, ip, identity, page, x, y from ar_signers
      where document_id = ${d.id} and signed_at is not null order by signed_at`;
    return { document: d, signers };
  },

  async rollForward(u, b) {
    auditorOnly(u);
    const e = await engagement(u, b.engagementId);
    // Same date next year; a month end stays a month end.
    const [n] = await sql`select (case when d = (date_trunc('month', d) + interval '1 month - 1 day')::date
        then (date_trunc('month', d) + interval '1 year 1 month - 1 day')::date else (d + interval '1 year')::date end)::text as ye
      from (select ${e.year_end}::date as d) x`;
    if ((await sql`select 1 from ar_engagements where client_id = ${e.client_id} and year_end = ${n.ye}::date`).length) no('That year already exists for this client.', 409);
    const [made] = await sql`insert into ar_engagements (client_id, year_end) values (${e.client_id}, ${n.ye}::date) returning id`;
    await sql`insert into ar_requests (engagement_id, ref, area, title, detail, due)
      select ${made.id}::uuid, ref, area, title, detail, (due + interval '1 year')::date from ar_requests where engagement_id = ${e.id}`;
    return { engagementId: made.id };
  },

  async remind(u, b, req) {
    auditorOnly(u);
    const e = await engagement(u, b.engagementId);
    if (!emailOn()) no('Email is not set up, so reminders cannot be sent.', 400);
    const [o] = await sql`select count(*)::int as n from ar_requests where engagement_id = ${e.id} and status in ('open','returned')`;
    const [d] = await sql`select count(distinct d.id)::int as n from ar_documents d join ar_signers s on s.document_id = d.id join ar_users p on p.id = s.user_id
      where d.engagement_id = ${e.id} and d.status = 'awaiting' and p.role = 'client' and s.signed_at is null`;
    if (!o.n && !d.n) no('Nothing is waiting on the client.', 409);
    const key = 'rm:' + e.id;
    await limit(key, 2); await count(key);
    const people = await sql`select p.name, p.email from ar_members m join ar_users p on p.id = m.user_id where m.client_id = ${e.client_id} and p.active and p.pass is not null`;
    let sent = 0;
    for (const p of people) if (await email(p.email, 'Reminder: items waiting in the Audit Room',
      'Hello ' + p.name + ',\n\nWaiting for you: ' + o.n + ' request(s) and ' + d.n + ' document(s) to sign.\n' + pageUrl(req))) sent++;
    return { sent };
  },

  // Everything about one engagement, for the audit file. The browser fetches each file and builds a zip.
  async exportData(u, b) {
    auditorOnly(u);
    const e = await engagement(u, b.engagementId);
    const requests = await sql`select ref, area, title, detail, due::text as due, status from ar_requests where engagement_id = ${e.id} order by ref`;
    const events = await sql`select r.ref, e.kind, e.who, e.role, e.body, e.created_at from ar_events e join ar_requests r on r.id = e.request_id where r.engagement_id = ${e.id} order by e.id`;
    const files = await sql`select f.id, f.name, f.sha256, r.ref from ar_files f join ar_requests r on r.id = f.request_id where f.engagement_id = ${e.id} and f.complete order by r.ref, f.created_at`;
    const documents = await sql`select id, title, status, file_id from ar_documents where engagement_id = ${e.id} order by created_at`;
    return { client: e.client, yearEnd: e.year_end, requests, events, files, documents };
  },

  // Permanent: for data protection requests and the end of the retention period.
  async deleteEngagement(u, b) {
    adminOnly(u);
    const e = await engagement(u, b.engagementId);
    if (str(b.confirm, 100) !== e.client) no('Type the client name exactly to confirm.', 400);
    // In this order a run that stops part-way can simply be repeated.
    await sql`delete from ar_signers where document_id in (select id from ar_documents where engagement_id = ${e.id})`;
    await sql`delete from ar_documents where engagement_id = ${e.id}`;
    await sql`delete from ar_events where request_id in (select id from ar_requests where engagement_id = ${e.id})`;
    await sql`delete from ar_files where engagement_id = ${e.id}`;
    await sql`delete from ar_requests where engagement_id = ${e.id}`;
    const [more] = await sql`select count(*)::int as n from ar_engagements where client_id = ${e.client_id} and id <> ${e.id}`;
    if (!more.n) {
      const people = await sql`select user_id from ar_members where client_id = ${e.client_id}`;
      await sql`delete from ar_members where client_id = ${e.client_id}`;
      await sql`update ar_users set client_id = null where client_id = ${e.client_id}`;
      for (const { user_id } of people) {
        if ((await sql`select 1 from ar_members where user_id = ${user_id} limit 1`).length) continue;
        await sql`delete from ar_invites where user_id = ${user_id}`;
        const [used] = await sql`select (exists (select 1 from ar_events where user_id = ${user_id}) or exists (select 1 from ar_files where uploaded_by = ${user_id})
          or exists (select 1 from ar_signers where user_id = ${user_id})) as yes`;
        if (used.yes) await sql`update ar_users set active = false, session_version = session_version + 1 where id = ${user_id}`;
        else await sql`delete from ar_users where id = ${user_id}`;
      }
    }
    await sql`delete from ar_engagements where id = ${e.id}`;
    if (!more.n) await sql`delete from ar_clients where id = ${e.client_id}`;
    // Client contacts removed earlier, with nothing left that refers to them, go too.
    await sql`delete from ar_invites where user_id in (select id from ar_users where firm_id = ${u.firm_id} and role = 'client' and not active)`;
    await sql`delete from ar_users p where p.firm_id = ${u.firm_id} and p.role = 'client' and not p.active
      and not exists (select 1 from ar_members m where m.user_id = p.id) and not exists (select 1 from ar_events where user_id = p.id)
      and not exists (select 1 from ar_files where uploaded_by = p.id) and not exists (select 1 from ar_signers where user_id = p.id)`;
    return { ok: true };
  }
};

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  if (!process.env.DATABASE_URL || !process.env.GATE_SECRET || process.env.GATE_SECRET.length < 32) return res.status(503).json({ error: 'The Audit Room is not set up on this server yet.' });
  try {
    const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
    const name = String(b.action || '');
    const has = (o) => Object.prototype.hasOwnProperty.call(o, name);
    if (!has(open) && !has(actions)) return res.status(400).json({ error: 'Unknown action.' });
    await db();
    const out = has(open) ? await open[name](b, req) : await actions[name](await signedIn(req), b, req);
    return res.status(200).json(out);
  } catch (e) {
    if (e instanceof Fail) return res.status(e.status).json({ error: e.message });
    console.error('portal error', e && e.message);
    return res.status(500).json({ error: 'Something went wrong on our side. Try again.' });
  }
};
module.exports.totpAt = totpAt; // for tests
