// api/billing.js - the account page's server side.
//
//   POST { action: 'status' }                 -> plan, allowance, used this month, top-up balance
//   POST { action: 'send_link' }              -> emails the signed-in person a one-time sign-in link (proves the email is theirs)
//   POST { action: 'verify', token }          -> turns that link into a verified session (needed to pay or use a plan)
//   POST { action: 'checkout', kind }         -> Stripe Checkout for 'pro' (monthly) or 'topup' (one-off); returns { url }
//   POST { action: 'portal' }                 -> Stripe billing portal (cancel, change card, invoices); returns { url }
//
// Payments are confirmed only by Stripe's webhook (api/stripe-webhook.js), never by the browser.
// See api/_billing.js for the environment variables.
const { requireUser, hit, sign, verify, db, SESSION_DAYS } = require('./gate');
const B = require('./_billing');

async function sendLink(user) {
  if (!process.env.RESEND_API_KEY || !process.env.MAIL_FROM) { const e = new Error('mail'); e.code = 'mail_not_configured'; throw e; }
  const s = await db();
  const u = (await s`select name, email from users where id = ${user.uid}`)[0];
  if (!u) { const e = new Error('nouser'); e.code = 'sign_in_required'; throw e; }
  const token = sign({ p: 'magic', uid: user.uid, exp: Date.now() + 20 * 60e3 });
  const link = `${B.SITE()}/account.html#signin=${token}`;
  const esc = (v) => String(v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + process.env.RESEND_API_KEY.trim(), 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: process.env.MAIL_FROM, to: [u.email], subject: 'Your FinQuant Labs sign-in link',
      text: `Hello ${u.name},\n\nUse this link to confirm your email and sign in to your FinQuant Labs account. It works once, for 20 minutes:\n\n${link}\n\nIf you did not ask for it, ignore this email.`,
      html: `<p>Hello ${esc(u.name)},</p><p>Use this link to confirm your email and sign in to your FinQuant Labs account. It works once, for 20 minutes.</p><p><a href="${link}">Sign in to FinQuant Labs</a></p><p>If you did not ask for it, ignore this email.</p>`
    })
  });
  if (!r.ok) { console.error('resend', r.status, (await r.text()).slice(0, 200)); const e = new Error('mail'); e.code = 'mail_failed'; throw e; }
  return u.email.replace(/^(.).*(@.*)$/, '$1…$2');
}

async function verifyLink(token) {
  const p = verify(token, 'magic');
  if (!p) return null;
  // one use only
  if (!(await hit('magic:' + token.slice(-24), 1))) return null;
  const s = await db();
  const r = await s`update users set verified_at = now(), last_seen_at = now() where id = ${p.uid} returning id, consent_data_use`;
  if (!r.length) return null;
  const exp = Date.now() + SESSION_DAYS * 864e5;
  return { token: sign({ p: 'session', uid: p.uid, v: 1, exp }), uid: p.uid, exp, dataUse: r[0].consent_data_use, verified: true };
}

async function checkout(user, kind) {
  const price = kind === 'pro' ? process.env.STRIPE_PRICE_PRO : kind === 'topup' ? process.env.STRIPE_PRICE_TOPUP : '';
  if (!price) { const e = new Error('price'); e.code = 'billing_not_configured'; throw e; }
  const s = await db();
  const u = (await s`select email from users where id = ${user.uid}`)[0];
  const b = await B.billingOf(user.uid);
  if (kind === 'pro' && B.isPro(b)) { const e = new Error('dup'); e.code = 'already_subscribed'; throw e; }
  const f = {
    mode: kind === 'pro' ? 'subscription' : 'payment',
    'line_items[0][price]': price, 'line_items[0][quantity]': '1',
    success_url: `${B.SITE()}/account.html?paid=${kind}`, cancel_url: `${B.SITE()}/account.html?cancelled=1`,
    client_reference_id: user.uid, 'metadata[uid]': user.uid, 'metadata[kind]': kind, allow_promotion_codes: 'true'
  };
  if (b.stripe_customer) f.customer = b.stripe_customer; else f.customer_email = u.email;
  if (kind === 'pro') f['subscription_data[metadata][uid]'] = user.uid;
  else if (!b.stripe_customer) f.customer_creation = 'always';
  const cs = await B.stripe('checkout/sessions', f);
  return cs.url;
}

async function portal(user) {
  const b = await B.billingOf(user.uid);
  if (!b.stripe_customer) { const e = new Error('nocust'); e.code = 'no_billing_account'; throw e; }
  const ps = await B.stripe('billing_portal/sessions', { customer: b.stripe_customer, return_url: `${B.SITE()}/account.html` });
  return ps.url;
}

async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'method' });
  try {
    const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
    if (b.action === 'verify') {
      const out = await verifyLink(String(b.token || ''));
      return out ? res.status(200).json(out) : res.status(400).json({ error: 'link_invalid' });
    }
    const user = await requireUser(req, res);
    if (!user) return;
    if (b.action === 'status') return res.status(200).json(await B.status(user));
    if (b.action === 'send_link') {
      if (!(await hit('mail:' + user.uid, 5))) return res.status(429).json({ error: 'mail_limit' });
      return res.status(200).json({ sentTo: await sendLink(user) });
    }
    if (!B.on()) return res.status(503).json({ error: 'billing_not_configured' });
    if (!user.v) return res.status(403).json({ error: 'verify_first' });
    if (b.action === 'checkout') return res.status(200).json({ url: await checkout(user, b.kind) });
    if (b.action === 'portal') return res.status(200).json({ url: await portal(user) });
    return res.status(400).json({ error: 'bad_action' });
  } catch (e) {
    if (e && e.code) return res.status(e.code === 'stripe_failed' || e.code === 'mail_failed' ? 502 : 400).json({ error: e.code });
    console.error('billing error', e && e.message);
    return res.status(500).json({ error: 'server' });
  }
}

module.exports = handler;
