// api/_billing.js - plans, AI allowances and Stripe, shared by the AI endpoints and api/billing.js.
// (Files starting with _ in /api are helpers, not endpoints.)
//
// The paywall is OFF until STRIPE_SECRET_KEY is set: until then every AI endpoint keeps its old
// daily limit and nothing here changes how the site behaves.
//
// Plans (all changeable in Vercel without touching code):
//   FREE_AI_MONTHLY   AI requests a month for every signed-in visitor (default 10)
//   PRO_AI_MONTHLY    AI requests a month on the subscription (default 100)
//   TOPUP_AI          AI requests added by one top-up (default 50); top-ups never expire
// Stripe:
//   STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, STRIPE_PRICE_PRO (monthly price id), STRIPE_PRICE_TOPUP (one-off price id)
// Email sign-in links (needed before anyone can pay, so a subscription cannot be used by someone typing its email):
//   RESEND_API_KEY, MAIL_FROM (e.g. "FinQuant Labs <signin@finquantlabs.live>"), SITE_URL (default https://www.finquantlabs.live)
const { db } = require('./gate');

const on = () => !!process.env.STRIPE_SECRET_KEY;
const n = (v, d) => { const x = parseInt(v, 10); return Number.isFinite(x) && x >= 0 ? x : d; };
const FREE = () => n(process.env.FREE_AI_MONTHLY, 10);
const PRO = () => n(process.env.PRO_AI_MONTHLY, 100);
const TOPUP = () => n(process.env.TOPUP_AI, 50);
const SITE = () => (process.env.SITE_URL || 'https://www.finquantlabs.live').replace(/\/+$/, '');

let tables = null;
async function bdb() {
  const s = await db();
  if (!tables) tables = (async () => {
    await s`create table if not exists billing (
      user_id uuid primary key,
      stripe_customer text,
      stripe_sub text,
      status text not null default 'none',
      period_end timestamptz,
      topup int not null default 0,
      updated_at timestamptz not null default now()
    )`;
    await s`create table if not exists stripe_events (id text primary key, at timestamptz not null default now())`;
  })().catch((e) => { tables = null; throw e; });
  await tables;
  return s;
}

async function billingOf(uid) {
  const s = await bdb();
  const r = await s`select * from billing where user_id = ${uid}`;
  return r[0] || { user_id: uid, status: 'none', topup: 0 };
}
const isPro = (b) => ['active', 'trialing', 'past_due'].includes(b.status) && (!b.period_end || new Date(b.period_end) > new Date(Date.now() - 3 * 864e5));

async function usedThisMonth(uid) {
  const s = await bdb();
  const r = await s`select count from usage where key = ${'aim:' + uid} and day = date_trunc('month', current_date)::date`;
  return r[0] ? r[0].count : 0;
}

// Status for the account page and the tools.
async function status(user) {
  const b = await billingOf(user.uid);
  const pro = isPro(b) && !!user.v;
  const used = await usedThisMonth(user.uid);
  return {
    enabled: on(), verified: !!user.v, plan: pro ? 'pro' : 'free',
    allowance: pro ? PRO() : FREE(), used, topup: user.v ? b.topup : 0, periodEnd: b.period_end || null,
    subscriptionStatus: b.status, emailReady: !!process.env.RESEND_API_KEY,
    prices: { pro: !!process.env.STRIPE_PRICE_PRO, topup: !!process.env.STRIPE_PRICE_TOPUP }, sizes: { free: FREE(), pro: PRO(), topup: TOPUP() }
  };
}

// Count one AI request. Returns { ok, refund } where refund() gives it back if the AI call then fails.
// With the paywall off, it uses the old daily limits passed in by the endpoint.
async function useAi(user, legacy) {
  if (!on()) {
    const ok = await legacy();
    return { ok, refund: async () => {}, legacyLimit: !ok };
  }
  const s = await bdb();
  const b = await billingOf(user.uid);
  const pro = isPro(b) && !!user.v;
  const allowance = pro ? PRO() : FREE();
  const key = 'aim:' + user.uid;
  const r = await s`
    insert into usage (key, day, count) values (${key}, date_trunc('month', current_date)::date, 1)
    on conflict (key, day) do update set count = usage.count + 1
    returning count`;
  if (r[0].count <= allowance) {
    return { ok: true, refund: async () => { await s`update usage set count = greatest(count - 1, 0) where key = ${key} and day = date_trunc('month', current_date)::date`; } };
  }
  // over the monthly allowance: undo the count and try a top-up (verified accounts only)
  await s`update usage set count = count - 1 where key = ${key} and day = date_trunc('month', current_date)::date`;
  if (user.v) {
    const t = await s`update billing set topup = topup - 1, updated_at = now() where user_id = ${user.uid} and topup > 0 returning topup`;
    if (t.length) return { ok: true, refund: async () => { await s`update billing set topup = topup + 1 where user_id = ${user.uid}`; } };
  }
  return { ok: false, plan: pro ? 'pro' : 'free', allowance };
}

// ---------- Stripe (REST, no SDK)
async function stripe(path, form, method = 'POST') {
  const body = form ? new URLSearchParams(form).toString() : undefined;
  const r = await fetch('https://api.stripe.com/v1/' + path, {
    method, body,
    headers: { Authorization: 'Bearer ' + process.env.STRIPE_SECRET_KEY.trim(), 'Content-Type': 'application/x-www-form-urlencoded', 'Stripe-Version': '2024-06-20' }
  });
  const j = await r.json();
  if (!r.ok) { const e = new Error('stripe ' + r.status + ' ' + (j.error && j.error.message)); e.code = 'stripe_failed'; throw e; }
  return j;
}

module.exports = { on, status, useAi, billingOf, isPro, bdb, stripe, SITE, FREE, PRO, TOPUP };
