'use strict';
const express = require('express');
const db = require('../../db');
const auth = require('../../auth');
const settings = require('../../settings');
const util = require('../../util');
const security = require('../../security');
const QRCode = require('qrcode');

const router = express.Router();
router.use(express.urlencoded({ extended: false, limit: '200kb' }));
router.use(auth.staffSessions.middleware);

// Shared helpers and values for every admin page
router.use((req, res, next) => {
  const user = req.session.userId
    ? db.get().prepare('SELECT id, name, email, role, active, totp_enabled FROM users WHERE id = ? AND active = 1').get(req.session.userId)
    : null;
  req.user = user || null;
  res.set('Cache-Control', 'no-store');
  res.set('X-Robots-Tag', 'noindex, nofollow');
  res.locals.user = req.user;
  res.locals.can = perm => auth.can(req.user, perm);
  res.locals.csrf = () => auth.csrfToken(req);
  res.locals.u = util;
  res.locals.s = settings.all();
  res.locals.query = req.query;
  res.locals.active = '';
  res.locals.flashes = () => {
    const f = req.session.data.flash || [];
    if (f.length) delete req.session.data.flash;
    return f;
  };
  req.flash = (msg, type = 'ok') => { (req.session.data.flash = req.session.data.flash || []).push([type, msg]); };
  // every form in the admin carries a token, so other sites cannot post here on a staff member's behalf
  if (req.method === 'POST' && !auth.csrfOk(req)) {
    return res.status(403).render('error', { title: 'Form expired', message: 'This form has expired. Go back, reload the page and try again.' });
  }
  next();
});

/* ---------- Sign in ---------- */

const safeNext = n => (typeof n === 'string' && /^\/admin(\/[\w\-/?=&%.]*)?$/.test(n) ? n : '/admin');

router.get('/login', (req, res) => {
  if (req.user) return res.redirect('/admin');
  const noUsers = !db.get().prepare('SELECT 1 FROM users LIMIT 1').get();
  res.render('login', { title: 'Sign in', error: null, email: '', next: safeNext(req.query.next), noUsers });
});

router.post('/login', (req, res) => {
  const email = util.clean(req.body.email, 190).toLowerCase();
  const password = typeof req.body.password === 'string' ? req.body.password.slice(0, 200) : '';
  const next = safeNext(req.body.next);
  const ipBucket = 'login:' + req.ip;
  const userBucket = 'login-user:' + email;
  const show = error => res.status(400).render('login', { title: 'Sign in', error, email, next, noUsers: false });
  req.auditWho = email;
  if (auth.tooMany(ipBucket, 10, 15 * 60 * 1000) || auth.tooMany(userBucket, 6, 15 * 60 * 1000)) {
    security.audit(req, 'login.blocked', 'Too many tries');
    return show('Too many tries. Wait 15 minutes and try again.');
  }
  const u = db.get().prepare('SELECT * FROM users WHERE email = ?').get(email);
  // check a dummy hash for unknown emails so the time taken does not reveal which accounts exist
  const ok = auth.checkPassword(password, u ? u.password_hash : DUMMY_HASH);
  if (!u || !ok || !u.active) {
    auth.hit(ipBucket);
    auth.hit(userBucket);
    security.audit(req, 'login.failed', u ? (u.active ? 'Wrong password' : 'Account switched off') : 'Unknown email');
    return show('That email and password do not match an active account.');
  }
  auth.clearHits(ipBucket);
  if (u.totp_enabled) {
    // password was right; now ask for the code from the authenticator app
    auth.staffSessions.login(req, res, null);
    req.session.data.pending = { id: u.id, at: Date.now(), next };
    return res.redirect('/admin/login/code');
  }
  finishLogin(req, res, u, next);
});

const DUMMY_HASH = auth.hashPassword(require('crypto').randomBytes(16).toString('hex'));

function finishLogin(req, res, u, next) {
  auth.clearHits('login-user:' + u.email.toLowerCase());
  auth.staffSessions.login(req, res, u.id);
  db.get().prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(db.now(), u.id);
  req.user = u;
  security.audit(req, 'login', u.totp_enabled ? 'With two-step code' : 'Password only');
  res.redirect(next);
}

function pendingUser(req) {
  const p = req.session.data.pending;
  if (!p || Date.now() - p.at > 5 * 60 * 1000) return null;
  return db.get().prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(p.id) || null;
}

router.get('/login/code', (req, res) => {
  if (!pendingUser(req)) return res.redirect('/admin/login');
  res.render('login-code', { title: 'Enter your code', error: null });
});

router.post('/login/code', (req, res) => {
  const u = pendingUser(req);
  if (!u) return res.redirect('/admin/login');
  const bucket = 'totp:' + u.id;
  req.auditWho = u.email;
  if (auth.tooMany(bucket, 5, 15 * 60 * 1000)) {
    delete req.session.data.pending;
    security.audit(req, 'login.blocked', 'Too many wrong codes');
    return res.status(429).render('login', { title: 'Sign in', error: 'Too many wrong codes. Wait 15 minutes and sign in again.', email: u.email, next: '/admin', noUsers: false });
  }
  const step = security.checkTotp(security.open(u.totp_secret), req.body.code, u.totp_last_step);
  if (!step) {
    auth.hit(bucket);
    security.audit(req, 'login.failed', 'Wrong two-step code');
    return res.status(400).render('login-code', { title: 'Enter your code', error: 'That code is not right. Codes change every 30 seconds.' });
  }
  auth.clearHits(bucket);
  db.get().prepare('UPDATE users SET totp_last_step = ? WHERE id = ?').run(step, u.id);
  finishLogin(req, res, u, safeNext(req.session.data.pending.next));
});

router.post('/logout', (req, res) => {
  if (req.user) security.audit(req, 'logout');
  auth.staffSessions.logout(req, res);
  res.redirect('/admin/login');
});

/* Everything below needs a signed-in staff member. */
router.use((req, res, next) => {
  if (!req.user) return res.redirect('/admin/login?next=' + encodeURIComponent(req.originalUrl));
  // when an administrator requires two-step codes, staff without them can only open the setup page
  if (res.locals.s.require_2fa === '1' && !req.user.totp_enabled && !req.path.startsWith('/account')) {
    req.flash('Set up two-step sign-in to continue. Your administrator requires it.', 'warn');
    return res.redirect('/admin/account/two-step');
  }
  const d = db.get();
  res.locals.counts = {
    applications: d.prepare("SELECT COUNT(*) n FROM applications WHERE status = 'new'").get().n,
    messages: d.prepare("SELECT COUNT(*) n FROM messages WHERE status = 'new'").get().n,
    payments: d.prepare("SELECT COUNT(*) n FROM payments WHERE status = 'pending'").get().n,
    students: 0,
  };
  next();
});

/** Use as route middleware: only staff whose role allows it. */
function need(perm) {
  return (req, res, next) => {
    if (auth.can(req.user, perm)) return next();
    res.status(403).render('error', { title: 'Not allowed', message: 'Your account cannot open this page. Ask an administrator if you need it.' });
  };
}
router.need = need;

/* ---------- Dashboard ---------- */

router.get('/', (req, res) => {
  const d = db.get();
  const month = util.nairobiStart('month');
  const today = util.nairobiStart('day');
  const stats = {
    newApps: res.locals.counts.applications,
    appsMonth: d.prepare('SELECT COUNT(*) n FROM applications WHERE created_at >= ?').get(month).n,
    appsToday: d.prepare('SELECT COUNT(*) n FROM applications WHERE created_at >= ?').get(today).n,
    admittedMonth: d.prepare("SELECT COUNT(*) n FROM applications WHERE status IN ('admitted','enrolled') AND updated_at >= ?").get(month).n,
    newMessages: res.locals.counts.messages,
    pendingPayments: res.locals.counts.payments,
    pendingAmount: d.prepare("SELECT COALESCE(SUM(amount),0) n FROM payments WHERE status = 'pending'").get().n,
    collectedMonth: d.prepare("SELECT COALESCE(SUM(amount),0) n FROM payments WHERE status = 'verified' AND COALESCE(verified_at, created_at) >= ?").get(month).n,
  };
  const recentApps = d.prepare('SELECT id, ref, name, course, status, created_at FROM applications ORDER BY id DESC LIMIT 6').all();
  const recentMsgs = d.prepare('SELECT id, kind, subject, name, status, created_at FROM messages ORDER BY id DESC LIMIT 5').all();
  const byCourse = d.prepare(`SELECT course, COUNT(*) n, SUM(CASE WHEN status IN ('admitted','enrolled') THEN 1 ELSE 0 END) admitted
    FROM applications WHERE created_at >= ? GROUP BY course ORDER BY n DESC`).all(new Date(Date.now() - 90 * 86400000).toISOString());
  const byStatus = d.prepare('SELECT status, COUNT(*) n FROM applications GROUP BY status').all();
  res.render('dashboard', { title: 'Dashboard', active: 'dashboard', stats, recentApps, recentMsgs, byCourse, byStatus });
});

/* ---------- My account ---------- */

router.get('/account', (req, res) => res.render('account', { title: 'My account', active: '', error: null }));

router.post('/account', (req, res) => {
  const d = db.get();
  const name = util.clean(req.body.name, 120);
  const current = String(req.body.current || '');
  const pw = String(req.body.password || '');
  const show = error => res.status(400).render('account', { title: 'My account', active: '', error });
  if (!name) return show('Please give your name.');
  d.prepare('UPDATE users SET name = ? WHERE id = ?').run(name, req.user.id);
  if (pw) {
    const full = d.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
    if (auth.tooMany('pw-change:' + req.user.id, 5, 15 * 60 * 1000)) return show('Too many tries. Wait 15 minutes.');
    if (!auth.checkPassword(current, full.password_hash)) { auth.hit('pw-change:' + req.user.id); return show('Your current password is not right.'); }
    const prob = auth.passwordProblem(pw);
    if (prob) return show(prob);
    if (pw !== req.body.password2) return show('The two new passwords do not match.');
    d.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(auth.hashPassword(pw), req.user.id);
    security.audit(req, 'password.changed');
    // sign out every other device
    auth.staffSessions.endAllFor(req.user.id, req.session.id);
    req.flash('Password changed. Other devices have been signed out.');
  } else {
    req.flash('Saved.');
  }
  res.redirect('/admin/account');
});

/* Two-step sign-in setup */
router.get('/account/two-step', async (req, res) => {
  const u = db.get().prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (u.totp_enabled) return res.render('two-step', { title: 'Two-step sign-in', active: '', enabled: true, error: null });
  if (!req.session.data.newTotp) req.session.data.newTotp = security.seal(security.newTotpSecret());
  const secret = security.open(req.session.data.newTotp);
  const uri = security.otpauthUri(secret, u.email, res.locals.s.short_name || 'Kamilisha Wote');
  const qr = await QRCode.toString(uri, { type: 'svg', margin: 1, width: 220, errorCorrectionLevel: 'M' });
  res.render('two-step', { title: 'Two-step sign-in', active: '', enabled: false, secret: secret.replace(/(.{4})/g, '$1 ').trim(), qr, error: null });
});

router.post('/account/two-step', (req, res) => {
  const d = db.get();
  const u = d.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (req.body.action === 'disable') {
    if (res.locals.s.require_2fa === '1') { req.flash('Your administrator requires two-step sign-in, so it cannot be switched off.', 'warn'); return res.redirect('/admin/account/two-step'); }
    if (!auth.checkPassword(String(req.body.password || ''), u.password_hash)) { req.flash('Your password is not right.', 'error'); return res.redirect('/admin/account/two-step'); }
    d.prepare('UPDATE users SET totp_enabled = 0, totp_secret = NULL, totp_last_step = NULL WHERE id = ?').run(u.id);
    security.audit(req, '2fa.disabled');
    req.flash('Two-step sign-in switched off.');
    return res.redirect('/admin/account');
  }
  const secret = security.open(req.session.data.newTotp);
  if (!secret) return res.redirect('/admin/account/two-step');
  if (auth.tooMany('totp-setup:' + u.id, 10, 15 * 60 * 1000)) { req.flash('Too many tries. Wait 15 minutes.', 'error'); return res.redirect('/admin/account/two-step'); }
  const step = security.checkTotp(secret, req.body.code, null);
  if (!step) {
    auth.hit('totp-setup:' + u.id);
    req.flash('That code is not right. Check the time on your phone is set automatically, then try the newest code.', 'error');
    return res.redirect('/admin/account/two-step');
  }
  d.prepare('UPDATE users SET totp_secret = ?, totp_enabled = 1, totp_last_step = ? WHERE id = ?').run(security.seal(secret), step, u.id);
  delete req.session.data.newTotp;
  auth.staffSessions.endAllFor(u.id, req.session.id);
  security.audit(req, '2fa.enabled');
  req.flash('Two-step sign-in is on. You will need a code from your app each time you sign in.');
  res.redirect('/admin/account');
});

router.use('/applications', need('applications'), require('./applications')(need));
router.use('/students', need('students'), require('./students')(need));
router.use('/messages', need('messages'), require('./messages')(need));
router.use('/payments', need('payments'), require('./payments')(need));
router.use('/fees', need('fees'), require('./fees'));
router.use('/intakes', need('intakes'), require('./intakes'));
router.use('/templates', need('templates'), require('./templates'));
router.use('/settings', need('settings'), require('./settings'));
router.use('/users', need('users'), require('./users'));

router.use((req, res) => res.status(404).render('error', { title: 'Not found', message: 'That page does not exist.' }));

module.exports = router;
