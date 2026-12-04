// POST /.netlify/functions/auth   Body: { action, ... }
//   me       → { owner: bool }
//   request  → emails the owner a link and code, or texts the registered cell (channel: text)
//   capabilities → checks the signed text relay
//   code     → { code } — the typed code; sets the js_owner session cookie
//   verify   → { token } — the link; sets the same cookie
//   logout   → clears the cookie
//
// Only one address ever gets mail, so `request` takes no email: nobody can use
// it to aim mail anywhere else. The typed code exists because an installed app
// never sees a link tapped in Mail — that opens the browser instead.

const crypto = require('crypto');
const O = require('../lib/owner');
const { relay } = require('../lib/text-relay');

const RESEND_KEY = process.env.JAMSOUNDS_RESEND_KEY || '';
// Sign-in codes go out as CannonCodeConnect (Jimmy, 2026-09-29), whatever
// the *_MAIL_FROM env says: CODE_FROM in lib/ccc-code-mail.js.
const { CODE_FROM, codeMail, codeSubject } = require('../lib/ccc-code-mail.js');
const SECRET = process.env.JAMSOUNDS_SESSION_SECRET || '';
const LOGIN_MINUTES = 15;
const MAX_ATTEMPTS = 5;
const TABLE = '/rest/v1/js_owner_logins';

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'POST only' });
  if (!SECRET) return json(500, { error: 'Sign-in is not configured' });

  let req;
  try { req = event.body ? JSON.parse(event.body) : {}; } catch { return json(400, { error: 'Invalid JSON' }); }
  const action = req.action || 'me';

  try {
    if (action === 'me') return json(200, { owner: O.isOwner(event) });

    if (action === 'logout') return withCookie(200, { ok: true }, '', 0);

    if (action === 'capabilities') {
      try { return json(200, { text: (await relay('ping')).text === true }); }
      catch { return json(200, { text: false }); }
    }

    if (action === 'request') {
      // The owner buttons take no recipient. A supplied identifier never sends.
      if (['phone', 'email', 'identifier'].some(key => Object.hasOwn(req, key))) return json(200, { ok: true });
      const text = req.channel === 'text';
      const [last] = await sb(`${TABLE}?order=created_at.desc&limit=1`);
      // One mail per half minute at most; a second tap just says "sent".
      if (last && Date.now() - new Date(last.created_at).getTime() < 30000) return json(200, { ok: true });

      let delivery;
      if (text) {
        delivery = await relay('reserve-owner', { email: O.OWNER_EMAIL });
        if (delivery.email !== O.OWNER_EMAIL || !delivery.phone || !delivery.reservation) return json(200, { ok: true });
      }

      await sb(`${TABLE}?used_at=is.null`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } }).catch(() => {});

      const token = crypto.randomBytes(32).toString('base64url');
      const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
      const tokenHash = text ? textBinding(delivery.phone, token) : sha(token);
      await sb(TABLE, {
        method: 'POST',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({
          token_hash: tokenHash,
          code_hash: mac(code),
          expires_at: new Date(Date.now() + (text ? 10 : LOGIN_MINUTES) * 60000).toISOString(),
          requested_ip: (event.headers || {})['x-nf-client-connection-ip'] || null,
        }),
      });
      if (text) {
        try {
          const { sent } = await relay('send', { ...delivery, code });
          if (!sent) throw new Error('Delivery failed');
        } catch (error) {
          await sb(`${TABLE}?token_hash=eq.${encodeURIComponent(tokenHash)}&used_at=is.null`, {
            method: 'PATCH', body: JSON.stringify({ used_at: new Date().toISOString() }),
          });
          throw error;
        }
      } else {
        await send(codeSubject(code), mail(`${siteUrl(event)}/?login=${encodeURIComponent(token)}`, code));
      }
      return json(200, { ok: true });
    }

    if (action === 'verify') {
      const token = String(req.token || '');
      if (!token) return json(400, { error: 'missing' });
      const [row] = await sb(`${TABLE}?token_hash=eq.${sha(token)}&limit=1`);
      if (!row || !(await spend(row.id))) {
        return json(403, { error: 'That link has been used or has expired.' });
      }
      return withCookie(200, { ok: true }, O.newSession(), O.SESSION_DAYS * 86400);
    }

    if (action === 'code') {
      const code = String(req.code || '').replace(/\D/g, '');
      if (code.length !== 6) return json(400, { error: 'Type the six-digit code.' });
      const [row] = await sb(`${TABLE}?used_at=is.null&order=created_at.desc&limit=1`);
      const attempt = row && await claimAttempt(row);
      if (attempt) {
        let current = true;
        if (row.token_hash.startsWith('text.')) {
          const { phone } = await relay('lookup-owner', { email: O.OWNER_EMAIL });
          const nonce = row.token_hash.split('.')[1];
          current = Boolean(phone && safeEqual(textBinding(phone, nonce), row.token_hash));
        }
        if (current && safeEqual(row.code_hash, mac(code)) && await spend(row.id)) {
          return withCookie(200, { ok: true }, O.newSession(), O.SESSION_DAYS * 86400);
        }
        if (attempt === MAX_ATTEMPTS) await spend(row.id);
      }
      await pause();
      return json(403, { error: "That code didn't work. Send a new one if needed." });
    }

    return json(400, { error: 'unknown action' });
  } catch {
    return json(502, { error: 'Sign-in is unavailable. Try again.' });
  }
};

// The code mail is CannonCodeConnect's, the same in every app (lib/ccc-code-mail.js).
function mail(link, code) {
  return codeMail({ code, link, app: 'JamSounds', minutes: LOGIN_MINUTES, host: new URL(link).host });
}

async function send(subject, html) {
  if (!RESEND_KEY) throw new Error('No Resend key configured');
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${RESEND_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: CODE_FROM, to: [O.OWNER_EMAIL], subject, html }),
  });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).message || `resend ${res.status}`);
}

async function sb(path, init = {}) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const res = await fetch(`${url}${path}`, {
    ...init,
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`supabase ${res.status}: ${text}`);
  return text ? JSON.parse(text) : [];
}

const liveRow = id => `${TABLE}?id=eq.${id}&used_at=is.null&expires_at=gt.${encodeURIComponent(new Date().toISOString())}`;

async function spend(id) {
  const rows = await sb(liveRow(id), {
    method: 'PATCH', headers: { Prefer: 'return=representation' },
    body: JSON.stringify({ used_at: new Date().toISOString() }),
  });
  return rows.length === 1;
}

// Claim an attempt before comparing. Concurrent claims can only move the
// counter forward, so a lost race retries at the next count, up to five.
async function claimAttempt(row) {
  for (let n = row.attempts; n < MAX_ATTEMPTS; n++) {
    const rows = await sb(`${liveRow(row.id)}&attempts=eq.${n}`, {
      method: 'PATCH', headers: { Prefer: 'return=representation' },
      body: JSON.stringify({ attempts: n + 1 }),
    });
    if (rows.length === 1) return n + 1;
  }
  return 0;
}

// A text row has no clickable link. Bind it to the registered cell and the
// configured owner without persisting either as an identifier in the row.
const textBinding = (phone, nonce) => `text.${nonce}.${mac(`binding:${nonce}:${O.OWNER_EMAIL}:${phone}`)}`;

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const mac = (s) => crypto.createHmac('sha256', SECRET).update(`code:${s}`).digest('hex');
const pause = () => new Promise((r) => setTimeout(r, 600));

function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// The link goes back to whichever of our own hosts asked, never to a host a
// request header names: a forged Host would otherwise aim Jimmy's sign-in link
// at somebody else's site.
const HOSTS = ['sounds.cannoncodeconnect.com', 'jamsounds.netlify.app'];
function siteUrl(event) {
  const host = String((event.headers || {}).host || '').toLowerCase();
  return `https://${HOSTS.includes(host) ? host : HOSTS[0]}`;
}

function withCookie(statusCode, body, value, seconds) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Set-Cookie': O.sessionCookie(value, seconds) },
    body: JSON.stringify(body),
  };
}

function json(statusCode, body) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    body: JSON.stringify(body),
  };
}
