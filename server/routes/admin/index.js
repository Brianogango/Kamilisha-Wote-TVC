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
// file uploads are read before the form check below, so the check can see the form's token; only for signed-in staff
router.use(require('../../documents').parseUpload(req => !!req.session.userId));

// Shared helpers and values for every admin page
router.use(async (req, res, next) => {
  const user = req.session.userId
    ? (await db.one('SELECT id, name, email, role, active, totp_enabled FROM users WHERE id = ? AND active', req.session.userId))
    : null;
  req.user = user || null;
  res.set('Cache-Control', 'no-store');
  res.set('X-Robots-Tag', 'noindex, nofollow');
  res.locals.user = req.user;
  res.locals.can = perm => auth.can(req.user, perm);
  res.locals.csrf = () => auth.csrfToken(req);
  res.locals.u = util;
  res.locals.s = await settings.all();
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

router.get('/login', async (req, res) => {
  if (req.user) return res.redirect('/admin');
  const noUsers = !(await db.one('SELECT 1 FROM users LIMIT 1'));
  res.render('login', { title: 'Sign in', error: null, email: '', next: safeNext(req.query.next), noUsers });
});

router.post('/login', async (req, res) => {
  const email = util.clean(req.body.email, 190).toLowerCase();
  const password = typeof req.body.password === 'string' ? req.body.password.slice(0, 200) : '';
  const next = safeNext(req.body.next);
  const ipBucket = 'login:' + req.ip;
  const userBucket = 'login-user:' + email;
  const show = error => res.status(400).render('login', { title: 'Sign in', error, email, next, noUsers: false });
  req.auditWho = email;
  if (await auth.tooMany(ipBucket, 10, 15 * 60 * 1000) || await auth.tooMany(userBucket, 6, 15 * 60 * 1000)) {
    await security.audit(req, 'login.blocked', 'Too many tries');
    return show('Too many tries. Wait 15 minutes and try again.');
  }
  const u = (email ? await db.one('SELECT * FROM users WHERE lower(email) = lower(?)', email) : null);
  // check a dummy hash for unknown emails so the time taken does not reveal which accounts exist
  const ok = auth.checkPassword(password, u ? u.password_hash : DUMMY_HASH);
  if (!u || !ok || !u.active) {
    await auth.hit(ipBucket);
    await auth.hit(userBucket);
    await security.audit(req, 'login.failed', u ? (u.active ? 'Wrong password' : 'Account switched off') : 'Unknown email');
    return show('That email and password do not match an active account.');
  }
  await auth.clearHits(ipBucket);
  if (u.totp_enabled) {
    // password was right; now ask for the code from the authenticator app
    await auth.staffSessions.login(req, res, null);
    req.session.data.pending = { id: u.id, at: Date.now(), next };
    return res.redirect('/admin/login/code');
  }
  await finishLogin(req, res, u, next);
});

const DUMMY_HASH = auth.hashPassword(require('crypto').randomBytes(16).toString('hex'));

async function finishLogin(req, res, u, next) {
  await auth.clearHits('login-user:' + u.email.toLowerCase());
  await auth.staffSessions.login(req, res, u.id);
  await db.run('UPDATE users SET last_login_at = ? WHERE id = ?', db.now(), u.id);
  req.user = u;
  await security.audit(req, 'login', u.totp_enabled ? 'With two-step code' : 'Password only');
  res.redirect(next);
}

async function pendingUser(req) {
  const p = req.session.data.pending;
  if (!p || Date.now() - p.at > 5 * 60 * 1000) return null;
  return (await db.one('SELECT * FROM users WHERE id = ? AND active', p.id)) || null;
}

router.get('/login/code', async (req, res) => {
  if (!await pendingUser(req)) return res.redirect('/admin/login');
  res.render('login-code', { title: 'Enter your code', error: null });
});

router.post('/login/code', async (req, res) => {
  const u = await pendingUser(req);
  if (!u) return res.redirect('/admin/login');
  const bucket = 'totp:' + u.id;
  req.auditWho = u.email;
  if (await auth.tooMany(bucket, 5, 15 * 60 * 1000)) {
    delete req.session.data.pending;
    await security.audit(req, 'login.blocked', 'Too many wrong codes');
    return res.status(429).render('login', { title: 'Sign in', error: 'Too many wrong codes. Wait 15 minutes and sign in again.', email: u.email, next: '/admin', noUsers: false });
  }
  const step = security.checkTotp(security.open(u.totp_secret), req.body.code, u.totp_last_step);
  if (!step) {
    await auth.hit(bucket);
    await security.audit(req, 'login.failed', 'Wrong two-step code');
    return res.status(400).render('login-code', { title: 'Enter your code', error: 'That code is not right. Codes change every 30 seconds.' });
  }
  await auth.clearHits(bucket);
  // record the step only if no one used this or a later code in the meantime, so a code works once
  const fresh = await db.run('UPDATE users SET totp_last_step = ? WHERE id = ? AND (totp_last_step IS NULL OR totp_last_step < ?)', step, u.id, step);
  if (!fresh) return res.status(400).render('login-code', { title: 'Enter your code', error: 'That code was already used. Wait for the next one.' });
  await finishLogin(req, res, u, safeNext(req.session.data.pending.next));
});

router.post('/logout', async (req, res) => {
  if (req.user) await security.audit(req, 'logout');
  await auth.staffSessions.logout(req, res);
  res.redirect('/admin/login');
});

/* Everything below needs a signed-in staff member. */
router.use(async (req, res, next) => {
  if (!req.user) return res.redirect('/admin/login?next=' + encodeURIComponent(req.originalUrl));
  // when an administrator requires two-step codes, staff without them can only open the setup page
  if (res.locals.s.require_2fa === '1' && !req.user.totp_enabled && !req.path.startsWith('/account')) {
    req.flash('Set up two-step sign-in to continue. Your administrator requires it.', 'warn');
    return res.redirect('/admin/account/two-step');
  }
  res.locals.counts = {
    applications: (await db.val("SELECT COUNT(*) n FROM applications WHERE status = 'new'")),
    messages: (await db.val("SELECT COUNT(*) n FROM messages WHERE status = 'new'")),
    payments: (await db.val("SELECT COUNT(*) n FROM payments WHERE status = 'pending'")),
    students: 0,
  };
  next();
});

/** Use as route middleware: only staff whose role allows it. */
function need(perm) {
  return async (req, res, next) => {
    if (auth.can(req.user, perm)) return next();
    res.status(403).render('error', { title: 'Not allowed', message: 'Your account cannot open this page. Ask an administrator if you need it.' });
  };
}
router.need = need;

/* ---------- Dashboard ---------- */

router.get('/', async (req, res) => {
  const month = util.nairobiStart('month');
  const today = util.nairobiStart('day');
  const stats = {
    newApps: res.locals.counts.applications,
    appsMonth: (await db.val('SELECT COUNT(*) n FROM applications WHERE created_at >= ?', month)),
    appsToday: (await db.val('SELECT COUNT(*) n FROM applications WHERE created_at >= ?', today)),
    admittedMonth: (await db.val("SELECT COUNT(*) n FROM applications WHERE status IN ('admitted','enrolled') AND updated_at >= ?", month)),
    newMessages: res.locals.counts.messages,
    pendingPayments: res.locals.counts.payments,
    pendingAmount: (await db.val("SELECT COALESCE(SUM(amount),0) n FROM payments WHERE status = 'pending'")),
    collectedMonth: (await db.val("SELECT COALESCE(SUM(amount),0) n FROM payments WHERE status = 'verified' AND COALESCE(verified_at, created_at) >= ?", month)),
  };
  const recentApps = await db.all('SELECT id, ref, name, course, status, created_at FROM applications ORDER BY id DESC LIMIT 5');
  const recentMsgs = await db.all('SELECT id, kind, subject, name, status, created_at FROM messages ORDER BY id DESC LIMIT 5');
  const byCourse = (await db.all(`SELECT course, COUNT(*) n, SUM(CASE WHEN status IN ('admitted','enrolled') THEN 1 ELSE 0 END) admitted
    FROM applications WHERE created_at >= ? GROUP BY course ORDER BY n DESC`, new Date(Date.now() - 90 * 86400000).toISOString()));
  const byStatus = await db.all('SELECT status, COUNT(*) n FROM applications GROUP BY status');
  res.render('dashboard', { title: 'Dashboard', active: 'dashboard', stats, recentApps, recentMsgs, byCourse, byStatus });
});

/* ---------- My account ---------- */

router.get('/account', (req, res) => res.render('account', { title: 'My account', active: '', error: null }));

router.post('/account', async (req, res) => {
  const name = util.clean(req.body.name, 120);
  const current = String(req.body.current || '');
  const pw = String(req.body.password || '');
  const show = error => res.status(400).render('account', { title: 'My account', active: '', error });
  if (!name) return show('Please give your name.');
  await db.run('UPDATE users SET name = ? WHERE id = ?', name, req.user.id);
  if (pw) {
    const full = await db.one('SELECT password_hash FROM users WHERE id = ?', req.user.id);
    if (await auth.tooMany('pw-change:' + req.user.id, 5, 15 * 60 * 1000)) return show('Too many tries. Wait 15 minutes.');
    if (!auth.checkPassword(current, full.password_hash)) { await auth.hit('pw-change:' + req.user.id); return show('Your current password is not right.'); }
    const prob = auth.passwordProblem(pw);
    if (prob) return show(prob);
    if (pw !== req.body.password2) return show('The two new passwords do not match.');
    await db.run('UPDATE users SET password_hash = ? WHERE id = ?', auth.hashPassword(pw), req.user.id);
    await security.audit(req, 'password.changed');
    // sign out every other device
    await auth.staffSessions.endAllFor(req.user.id, req.session.id);
    req.flash('Password changed. Other devices have been signed out.');
  } else {
    req.flash('Saved.');
  }
  res.redirect('/admin/account');
});

/* Two-step sign-in setup */
router.get('/account/two-step', async (req, res) => {
  const u = await db.one('SELECT * FROM users WHERE id = ?', req.user.id);
  if (u.totp_enabled) return res.render('two-step', { title: 'Two-step sign-in', active: '', enabled: true, error: null });
  if (!req.session.data.newTotp) req.session.data.newTotp = security.seal(security.newTotpSecret());
  const secret = security.open(req.session.data.newTotp);
  const uri = security.otpauthUri(secret, u.email, res.locals.s.short_name || 'Kamilisha Wote');
  const qr = await QRCode.toString(uri, { type: 'svg', margin: 1, width: 220, errorCorrectionLevel: 'M' });
  res.render('two-step', { title: 'Two-step sign-in', active: '', enabled: false, secret: secret.replace(/(.{4})/g, '$1 ').trim(), qr, error: null });
});

router.post('/account/two-step', async (req, res) => {
  const u = await db.one('SELECT * FROM users WHERE id = ?', req.user.id);
  if (req.body.action === 'disable') {
    if (res.locals.s.require_2fa === '1') { req.flash('Your administrator requires two-step sign-in, so it cannot be switched off.', 'warn'); return res.redirect('/admin/account/two-step'); }
    if (!auth.checkPassword(String(req.body.password || ''), u.password_hash)) { req.flash('Your password is not right.', 'error'); return res.redirect('/admin/account/two-step'); }
    await db.run('UPDATE users SET totp_enabled = false, totp_secret = NULL, totp_last_step = NULL WHERE id = ?', u.id);
    await security.audit(req, '2fa.disabled');
    req.flash('Two-step sign-in switched off.');
    return res.redirect('/admin/account');
  }
  const secret = security.open(req.session.data.newTotp);
  if (!secret) return res.redirect('/admin/account/two-step');
  if (await auth.tooMany('totp-setup:' + u.id, 10, 15 * 60 * 1000)) { req.flash('Too many tries. Wait 15 minutes.', 'error'); return res.redirect('/admin/account/two-step'); }
  const step = security.checkTotp(secret, req.body.code, null);
  if (!step) {
    await auth.hit('totp-setup:' + u.id);
    req.flash('That code is not right. Check the time on your phone is set automatically, then try the newest code.', 'error');
    return res.redirect('/admin/account/two-step');
  }
  await db.run('UPDATE users SET totp_secret = ?, totp_enabled = true, totp_last_step = ? WHERE id = ?', security.seal(secret), step, u.id);
  delete req.session.data.newTotp;
  await auth.staffSessions.endAllFor(u.id, req.session.id);
  await security.audit(req, '2fa.enabled');
  req.flash('Two-step sign-in is on. You will need a code from your app each time you sign in.');
  res.redirect('/admin/account');
});

router.use('/applications', need('applications'), require('./applications')(need));
router.use('/students', need('students'), require('./students')(need));
router.use('/documents', require('./documents'));
router.use('/messages', need('messages'), require('./messages')(need));
router.use('/payments', need('payments'), require('./payments')(need));
router.use('/owed', need('payments'), require('./owed')(need));
router.use('/results', need('results'), require('./results')(need));
router.use('/content', need('content'), require('./content'));
router.use('/visits', need('content'), require('./visits'));
router.use('/fees', need('fees'), require('./fees'));
router.use('/intakes', need('intakes'), require('./intakes'));
router.use('/templates', need('templates'), require('./templates'));
router.use('/settings', need('settings'), require('./settings'));
router.use('/users', need('users'), require('./users'));

router.use((req, res) => res.status(404).render('error', { title: 'Not found', message: 'That page does not exist.' }));

module.exports = router;
