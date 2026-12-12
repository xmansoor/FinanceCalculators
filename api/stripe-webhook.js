// api/stripe-webhook.js - Stripe tells the site when someone pays, renews or cancels.
// In Stripe: Developers > Webhooks > Add endpoint: https://www.finquantlabs.live/api/stripe-webhook
// with the events checkout.session.completed, customer.subscription.created,
// customer.subscription.updated and customer.subscription.deleted. Put its signing secret in
// Vercel as STRIPE_WEBHOOK_SECRET. Every message is checked against that secret before anything changes.
const crypto = require('crypto');
const B = require('./_billing');

function rawBody(req) {
  return new Promise((ok, bad) => {
    if (Buffer.isBuffer(req.body)) return ok(req.body.toString('utf8'));
    if (typeof req.body === 'string') return ok(req.body);
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => ok(Buffer.concat(chunks).toString('utf8')));
    req.on('error', bad);
  });
}

function genuine(raw, header, secret) {
  const parts = Object.fromEntries(String(header || '').split(',').map((x) => x.split('=')).filter((x) => x.length === 2).map(([k, v]) => [k.trim(), v.trim()]));
  const sigs = String(header || '').split(',').filter((x) => x.trim().startsWith('v1=')).map((x) => x.trim().slice(3));
  const t = parseInt(parts.t, 10);
  if (!t || !sigs.length || Math.abs(Date.now() / 1000 - t) > 300) return false;
  const want = crypto.createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex');
  return sigs.some((s) => s.length === want.length && crypto.timingSafeEqual(Buffer.from(s), Buffer.from(want)));
}

async function saveSub(s, sub, uidHint) {
  let uid = (sub.metadata && sub.metadata.uid) || uidHint;
  if (!uid) { const r = await s`select user_id from billing where stripe_customer = ${sub.customer}`; uid = r[0] && r[0].user_id; }
  if (!uid) return;
  const end = sub.current_period_end || (sub.items && sub.items.data && sub.items.data[0] && sub.items.data[0].current_period_end) || null;
  const status = sub.status === 'canceled' || sub.status === 'incomplete_expired' ? 'canceled' : sub.status;
  await s`insert into billing (user_id, stripe_customer, stripe_sub, status, period_end)
    values (${uid}, ${sub.customer}, ${sub.id}, ${status}, ${end ? new Date(end * 1000).toISOString() : null}::timestamptz)
    on conflict (user_id) do update set stripe_customer = excluded.stripe_customer, stripe_sub = excluded.stripe_sub,
      status = excluded.status, period_end = excluded.period_end, updated_at = now()`;
}

async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret || !B.on()) return res.status(503).json({ error: 'billing_not_configured' });
  const raw = await rawBody(req);
  if (!genuine(raw, req.headers['stripe-signature'], secret.trim())) return res.status(400).json({ error: 'bad_signature' });
  let ev; try { ev = JSON.parse(raw); } catch (e) { return res.status(400).json({ error: 'bad_json' }); }
  try {
    const s = await B.bdb();
    const fresh = await s`insert into stripe_events (id) values (${ev.id}) on conflict do nothing returning id`;
    if (!fresh.length) return res.status(200).json({ received: true, duplicate: true });
    const o = ev.data && ev.data.object;
    try {
      if (ev.type === 'checkout.session.completed') {
        const uid = (o.metadata && o.metadata.uid) || o.client_reference_id;
        if (uid && o.customer) {
          await s`insert into billing (user_id, stripe_customer) values (${uid}, ${o.customer})
            on conflict (user_id) do update set stripe_customer = excluded.stripe_customer, updated_at = now()`;
        }
        if (uid && o.mode === 'payment' && o.metadata && o.metadata.kind === 'topup' && o.payment_status === 'paid') {
          await s`insert into billing (user_id, topup) values (${uid}, ${B.TOPUP()})
            on conflict (user_id) do update set topup = billing.topup + ${B.TOPUP()}, updated_at = now()`;
        }
        if (uid && o.mode === 'subscription' && o.subscription) await saveSub(s, await B.stripe('subscriptions/' + o.subscription, null, 'GET'), uid);
      } else if (/^customer\.subscription\.(created|updated|deleted)$/.test(ev.type)) {
        await saveSub(s, o);
      }
    } catch (e) {
      await s`delete from stripe_events where id = ${ev.id}`; // let Stripe retry
      throw e;
    }
    return res.status(200).json({ received: true });
  } catch (e) {
    console.error('webhook error', ev && ev.type, e && e.message);
    return res.status(500).json({ error: 'server' });
  }
}

module.exports = handler;
module.exports.config = { api: { bodyParser: false } };
module.exports.genuine = genuine;
