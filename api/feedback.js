// Vercel serverless function: POST /api/feedback
// Saves feedback from the calculator into your Neon database (table "feedback", created automatically)
// and, if configured, emails you a copy through Resend.
// Needs: DATABASE_URL (your Neon connection string). Optional for email: RESEND_API_KEY and FEEDBACK_TO.
const { neon } = require('@neondatabase/serverless');
const crypto = require('crypto');

let ready = null;
function setup(sql) {
  if (!ready) {
    ready = sql`CREATE TABLE IF NOT EXISTS feedback (
      id bigserial PRIMARY KEY,
      created_at timestamptz NOT NULL DEFAULT now(),
      type text, message text NOT NULL, email text, ctx text, ip_hash text,
      handled boolean NOT NULL DEFAULT false
    )`.catch(e => { ready = null; throw e; });
  }
  return ready;
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  try {
    const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    if (b.hp) return res.status(200).json({ ok: true });            // hidden field filled in: a bot
    const message = String(b.message || '').trim().slice(0, 2000);
    if (message.length < 3) return res.status(400).json({ error: 'Please write a message.' });
    const type = ['Suggestion', 'Problem', 'Question'].includes(b.type) ? b.type : 'Suggestion';
    const email = String(b.email || '').trim().slice(0, 200);
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ error: 'That email address does not look right.' });
    const ctx = JSON.stringify(b.ctx || {}).slice(0, 500);

    const sql = neon(process.env.DATABASE_URL);
    await setup(sql);
    const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    const ipHash = crypto.createHash('sha256').update(ip + '|fqc').digest('hex').slice(0, 32);
    const recent = await sql`SELECT count(*)::int AS n FROM feedback WHERE ip_hash = ${ipHash} AND created_at > now() - interval '10 minutes'`;
    if (recent[0].n >= 5) return res.status(429).json({ error: 'Too many messages in a short time. Please try again later.' });
    await sql`INSERT INTO feedback (type, message, email, ctx, ip_hash) VALUES (${type}, ${message}, ${email || null}, ${ctx}, ${ipHash})`;

    if (process.env.RESEND_API_KEY && process.env.FEEDBACK_TO) {
      try {
        await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + process.env.RESEND_API_KEY, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            from: process.env.FEEDBACK_FROM || 'onboarding@resend.dev',
            to: [process.env.FEEDBACK_TO],
            subject: 'Calculator feedback: ' + type,
            text: message + '\n\nReply email: ' + (email || 'not given') + '\nContext: ' + ctx
          })
        });
      } catch (e) { /* the feedback is already saved; ignore email problems */ }
    }
    return res.status(200).json({ ok: true });
  } catch (e) {
    return res.status(500).json({ error: 'Could not save your feedback. Please try again later.' });
  }
};
