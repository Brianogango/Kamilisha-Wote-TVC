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

const roles = {
  admin: { label: 'Administrator', about: 'Everything, including staff accounts and settings' },
  admissions: { label: 'Admissions', about: 'Applications, students, messages, intakes and reply templates' },
  bursar: { label: 'Bursar', about: 'Payments and fees, and can read applications and students' },
};

const perms = {
  admin: ['applications', 'applications.edit', 'applications.delete', 'students', 'students.edit', 'messages', 'payments', 'payments.edit', 'fees', 'intakes', 'templates', 'settings', 'users'],
  admissions: ['applications', 'applications.edit', 'students', 'students.edit', 'messages', 'payments', 'intakes', 'templates'],
  bursar: ['applications', 'students', 'payments', 'payments.edit', 'fees'],
};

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
    res.append('Set-Cookie', `${cookie}=${value}; Path=${cookiePath}; HttpOnly; SameSite=Lax${req.secure ? '; Secure' : ''}; Max-Age=${maxAgeSec}`);
  };
  const fresh = (userId, data) => {
    const token = crypto.randomBytes(32).toString('hex');
    return { id: sha(token), token, userId, data, isNew: true };
  };

  function middleware(req, res, next) {
    const d = db.get();
    const token = parseCookies(req.headers.cookie)[cookie];
    req.session = null;
    if (token && /^[a-f0-9]{64}$/.test(token)) {
      const row = d.prepare('SELECT * FROM sessions WHERE id = ? AND kind = ?').get(sha(token), kind);
      if (row && row.expires_at > Date.now()) {
        req.session = { id: row.id, token, userId: row.user_id, data: JSON.parse(row.data || '{}') };
        // slide the expiry at most once a minute
        if (row.expires_at - Date.now() < ttl - 60000) d.prepare('UPDATE sessions SET expires_at = ? WHERE id = ?').run(Date.now() + ttl, row.id);
      }
    }
    if (!req.session) req.session = fresh(null, {});
    const startData = JSON.stringify(req.session.data);
    req.saveSession = () => {
      const s = req.session;
      d.prepare(`INSERT INTO sessions (id, kind, user_id, data, expires_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET user_id = excluded.user_id, data = excluded.data, expires_at = excluded.expires_at`)
        .run(s.id, kind, s.userId, JSON.stringify(s.data), Date.now() + ttl);
      if (s.isNew) { setCookie(req, res, s.token, config.sessionHours * 3600); s.isNew = false; }
    };
    // save just before the response goes out, if anything changed
    const writeHead = res.writeHead;
    res.writeHead = function (...args) {
      try {
        if (req.session.id && JSON.stringify(req.session.data) !== startData) req.saveSession();
      } catch (e) { console.error('session save failed', e.message); }
      return writeHead.apply(this, args);
    };
    if (Math.random() < 0.01) d.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
    next();
  }

  function login(req, res, userId) {
    // a new id on sign-in, so a cookie someone planted earlier is worthless
    db.get().prepare('DELETE FROM sessions WHERE id = ?').run(req.session.id);
    req.session = fresh(userId, { csrf: crypto.randomBytes(24).toString('hex') });
    req.saveSession();
  }

  function logout(req, res) {
    db.get().prepare('DELETE FROM sessions WHERE id = ?').run(req.session.id);
    setCookie(req, res, '', 0);
    req.session = { id: '', token: '', userId: null, data: {} };
  }

  function endAllFor(userId, exceptId = '') {
    db.get().prepare('DELETE FROM sessions WHERE kind = ? AND user_id = ? AND id != ?').run(kind, userId, exceptId);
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

function tooMany(bucket, limit, windowMs) {
  const d = db.get();
  const since = Date.now() - windowMs;
  const n = d.prepare('SELECT COUNT(*) n FROM hits WHERE bucket = ? AND created_at > ?').get(bucket, since).n;
  if (Math.random() < 0.02) d.prepare('DELETE FROM hits WHERE created_at < ?').run(Date.now() - 86400000);
  return n >= limit;
}

function hit(bucket) {
  db.get().prepare('INSERT INTO hits (bucket, created_at) VALUES (?, ?)').run(bucket, Date.now());
}

function clearHits(bucket) {
  db.get().prepare('DELETE FROM hits WHERE bucket = ?').run(bucket);
}

module.exports = { hashPassword, checkPassword, passwordProblem, roles, perms, can, staffSessions, studentSessions, newLinkToken, sha, csrfToken, csrfOk, tooMany, hit, clearHits };
