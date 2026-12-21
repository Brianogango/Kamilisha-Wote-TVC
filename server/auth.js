'use strict';
const crypto = require('crypto');
const db = require('./db');
const config = require('./config');

/* ---------- Passwords (scrypt, built into Node) ---------- */

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$16384$8$1$${salt.toString('base64')}$${hash.toString('base64')}`;
}

function checkPassword(pw, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, N, r, p, salt, hash] = parts;
  const want = Buffer.from(hash, 'base64');
  const got = crypto.scryptSync(String(pw), Buffer.from(salt, 'base64'), want.length, { N: +N, r: +r, p: +p });
  return crypto.timingSafeEqual(want, got);
}

function passwordProblem(pw) {
  if (!pw || pw.length < 10) return 'Use at least 10 characters for the password.';
  if (pw.length > 200) return 'That password is too long.';
  return null;
}

/* ---------- Roles ---------- */

const nullProto = o => Object.freeze(Object.assign(Object.create(null), o));
const roles = nullProto({
  admin: { label: 'Administrator', about: 'Everything, including staff accounts and settings' },
  admissions: { label: 'Admissions', about: 'Applications, students, results, messages, intakes, website news and reply templates' },
  bursar: { label: 'Bursar', about: 'Payments and fees, and can read applications and students' },
});

const perms = nullProto({
  admin: ['applications', 'applications.edit', 'applications.delete', 'students', 'students.edit', 'messages', 'payments', 'payments.edit', 'fees', 'intakes', 'templates', 'settings', 'users', 'results', 'content'],
  admissions: ['applications', 'applications.edit', 'students', 'students.edit', 'messages', 'payments', 'intakes', 'templates', 'results', 'content'],
  bursar: ['applications', 'students', 'payments', 'payments.edit', 'fees'],
});

function can(user, perm) {
  return !!user && (perms[user.role] || []).includes(perm);
}

/* ---------- Sessions (kept in the database, cookie holds a random id) ---------- */

const sha = s => crypto.createHash('sha256').update(s).digest('hex');

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) {
      try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch (e) { /* bad cookie */ }
    }
  }
  return out;
}

/* Staff (kind "staff", cookie kw_sid on /admin) and students (kind "student", cookie kw_stu on /portal)
   get separate sessions, so signing in to one never opens the other. */
function sessions(kind, cookie, cookiePath) {
  const ttl = config.sessionHours * 3600 * 1000;
  const setCookie = (req, res, value, maxAgeSec) => {
    res.append('Set-Cookie', `${cookie}=${value}; Path=${cookiePath}; HttpOnly; SameSite=Lax${req.secure || config.production ? '; Secure' : ''}; Max-Age=${maxAgeSec}`);
  };
  const fresh = (userId, data) => {
    const token = crypto.randomBytes(32).toString('hex');
    return { id: sha(token), token, userId, data, isNew: true };
  };

  async function middleware(req, res, next) {
    const token = parseCookies(req.headers.cookie)[cookie];
    req.session = null;
    if (token && /^[a-f0-9]{64}$/.test(token)) {
      const row = await db.one('SELECT * FROM sessions WHERE id = ? AND kind = ?', sha(token), kind);
      if (row && row.expires_at > Date.now()) {
        req.session = { id: row.id, token, userId: row.user_id, data: row.data || {} };
        // slide the expiry at most once a minute
        if (row.expires_at - Date.now() < ttl - 60000) await db.run('UPDATE sessions SET expires_at = ? WHERE id = ?', Date.now() + ttl, row.id);
      }
    }
    if (!req.session) req.session = fresh(null, {});
    let saved = JSON.stringify(req.session.data);
    req.saveSession = async () => {
      const s = req.session;
      if (!s.id) return;
      const data = JSON.stringify(s.data);
      await db.run(`INSERT INTO sessions (id, kind, user_id, data, expires_at) VALUES (?, ?, ?, ?::jsonb, ?)
        ON CONFLICT (id) DO UPDATE SET user_id = excluded.user_id, data = excluded.data, expires_at = excluded.expires_at`,
      s.id, kind, s.userId, data, Date.now() + ttl);
      saved = data;
      if (s.isNew) { setCookie(req, res, s.token, config.sessionHours * 3600); s.isNew = false; }
    };
    /* Save just before the response goes out, if anything changed (a flash message, a form token).
       res.end waits for the save, so the cookie and the data are in place before the page arrives. */
    const end = res.end;
    res.end = function (...args) {
      if (res.headersSent || !req.session.id || JSON.stringify(req.session.data) === saved) return end.apply(this, args);
      req.saveSession()
        .catch(e => console.error('session save failed', e.message))
        .finally(() => end.apply(this, args));
      return this;
    };
    if (Math.random() < 0.01) db.run('DELETE FROM sessions WHERE expires_at < ?', Date.now()).catch(() => {});
    next();
  }

  async function login(req, res, userId) {
    // a new id on sign-in, so a cookie someone planted earlier is worthless
    await db.run('DELETE FROM sessions WHERE id = ?', req.session.id);
    req.session = fresh(userId, { csrf: crypto.randomBytes(24).toString('hex') });
    await req.saveSession();
  }

  async function logout(req, res) {
    await db.run('DELETE FROM sessions WHERE id = ?', req.session.id);
    setCookie(req, res, '', 0);
    req.session = { id: '', token: '', userId: null, data: {} };
  }

  async function endAllFor(userId, exceptId = '') {
    await db.run('DELETE FROM sessions WHERE kind = ? AND user_id = ? AND id <> ?', kind, userId, exceptId);
  }

  return { middleware, login, logout, endAllFor };
}

const staffSessions = sessions('staff', 'kw_sid', '/admin');
const studentSessions = sessions('student', 'kw_stu', '/portal');

/** A one-time secret for invite and reset links. Only its hash is stored. */
function newLinkToken() {
  const token = crypto.randomBytes(32).toString('base64url');
  return { token, hash: sha(token) };
}

function csrfToken(req) {
  if (!req.session.data.csrf) req.session.data.csrf = crypto.randomBytes(24).toString('hex');
  return req.session.data.csrf;
}

function csrfOk(req) {
  const t = req.body && req.body._csrf;
  const want = req.session.data.csrf;
  return typeof t === 'string' && !!want && t.length === want.length && crypto.timingSafeEqual(Buffer.from(t), Buffer.from(want));
}

/* ---------- Simple rate limit kept in the database ---------- */

async function tooMany(bucket, limit, windowMs) {
  const n = await db.val('SELECT COUNT(*) FROM hits WHERE bucket = ? AND created_at > ?', bucket, Date.now() - windowMs);
  if (Math.random() < 0.02) db.run('DELETE FROM hits WHERE created_at < ?', Date.now() - 86400000).catch(() => {});
  return n >= limit;
}

async function hit(bucket) {
  await db.run('INSERT INTO hits (bucket, created_at) VALUES (?, ?)', bucket, Date.now());
}

async function clearHits(bucket) {
  await db.run('DELETE FROM hits WHERE bucket = ?', bucket);
}

module.exports = { hashPassword, checkPassword, passwordProblem, roles, perms, can, staffSessions, studentSessions, newLinkToken, sha, csrfToken, csrfOk, tooMany, hit, clearHits };
