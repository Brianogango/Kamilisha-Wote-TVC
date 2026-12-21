'use strict';
/* Extra protection: two-step sign-in codes, encryption of stored secrets, a rate limit on every
   request and the staff security log. */
const crypto = require('crypto');
const config = require('./config');
const db = require('./db');

/* ---------- Encryption for secrets kept in the database (AES-256-GCM, key from APP_SECRET) ---------- */

const key = crypto.createHash('sha256').update('kw-store:' + config.secret).digest();

function seal(plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), data.toString('base64')].join('.');
}

function open(sealed) {
  const [v, iv, tag, data] = String(sealed || '').split('.');
  if (v !== 'v1') return null;
  try {
    const dc = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
    dc.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([dc.update(Buffer.from(data, 'base64')), dc.final()]).toString('utf8');
  } catch (e) {
    return null;
  }
}

/* ---------- Two-step codes (TOTP, works with Google Authenticator, Microsoft Authenticator, Authy) ---------- */

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Encode(buf) {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(str) {
  const clean = String(str).toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0, value = 0;
  const out = [];
  for (const ch of clean) {
    value = (value << 5) | B32.indexOf(ch); bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

function newTotpSecret() {
  return base32Encode(crypto.randomBytes(20));
}

function totpAt(secret, step) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', base32Decode(secret)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  const n = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1000000).padStart(6, '0');
}

/** Returns the time step that matched (so it cannot be used twice), or null. Allows 30 seconds of clock drift. */
function checkTotp(secret, code, lastStep) {
  const c = String(code || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(c)) return null;
  const now = Math.floor(Date.now() / 30000);
  for (const step of [now - 1, now, now + 1]) {
    if (lastStep && step <= lastStep) continue;
    const want = totpAt(secret, step);
    if (crypto.timingSafeEqual(Buffer.from(want), Buffer.from(c))) return step;
  }
  return null;
}

function otpauthUri(secret, account, issuer) {
  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

/* ---------- Rate limit for every request (kept in memory, per IP address) ---------- */

function rateLimit({ windowMs, max, message }) {
  // RATE_LIMIT_SCALE (default 1) is only for the automated tests, which send many requests a minute from one address
  max *= Math.max(1, Number(process.env.RATE_LIMIT_SCALE) || 1);
  const hits = new Map();
  setInterval(() => {
    const cut = Date.now() - windowMs;
    for (const [k, v] of hits) if (v.start < cut) hits.delete(k);
  }, windowMs).unref();
  return (req, res, next) => {
    const k = req.ip || 'unknown';
    const now = Date.now();
    let h = hits.get(k);
    if (!h || now - h.start > windowMs) { h = { start: now, n: 0 }; hits.set(k, h); }
    h.n += 1;
    if (h.n > max) {
      res.set('Retry-After', String(Math.ceil((h.start + windowMs - now) / 1000)));
      if (req.originalUrl.startsWith('/api')) return res.status(429).json({ ok: false, error: message });
      return res.status(429).type('text').send(message);
    }
    next();
  };
}

/* ---------- Staff security log ---------- */

async function audit(req, action, detail = '') {
  try {
    const u = req.user || null;
    await db.run('INSERT INTO audit (user_id, who, action, detail, ip) VALUES (?, ?, ?, ?, ?)',
      u ? u.id : null, u ? u.email : (req.auditWho || null), action, String(detail).slice(0, 500), req.ip || '');
  } catch (e) {
    console.error('audit failed', e.message);
  }
}

module.exports = { seal, open, newTotpSecret, totpAt, checkTotp, otpauthUri, rateLimit, audit };
