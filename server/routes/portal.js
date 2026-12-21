'use strict';
/* Student portal: students see their details, fees and payments, confirm payments and send requests. */
const express = require('express');
const db = require('../db');
const auth = require('../auth');
const mail = require('../mail');
const settings = require('../settings');
const students = require('../students');
const util = require('../util');

const { clean } = util;
const router = express.Router();
const d = () => db.get();

router.use(express.urlencoded({ extended: false, limit: '50kb' }));
router.use(auth.studentSessions.middleware);
router.use((req, res, next) => {
  const s = req.session.userId ? d().prepare('SELECT * FROM students WHERE id = ?').get(req.session.userId) : null;
  req.student = students.canSignIn(s) ? s : null;
  res.set('Cache-Control', 'no-store');
  res.set('X-Robots-Tag', 'noindex, nofollow');
  res.locals.student = req.student;
  res.locals.csrf = () => auth.csrfToken(req);
  res.locals.u = util;
  res.locals.s = settings.all();
  res.locals.active = '';
  res.locals.flashes = () => {
    const f = req.session.data.flash || [];
    if (f.length) delete req.session.data.flash;
    return f;
  };
  req.flash = (msg, type = 'ok') => { (req.session.data.flash = req.session.data.flash || []).push([type, msg]); };
  if (req.method === 'POST' && !auth.csrfOk(req)) {
    return res.status(403).render('portal/message', { title: 'Form expired', heading: 'This form has expired', text: 'Go back, reload the page and try again.' });
  }
  if (res.locals.s.portal_open !== '1' && !req.path.startsWith('/static')) {
    return res.status(503).render('portal/message', { title: 'Portal closed', heading: 'The student portal is closed for now', text: 'Please call or WhatsApp the office on ' + res.locals.s.phone + '.' });
  }
  next();
});

const DUMMY_HASH = auth.hashPassword('not-a-real-password-' + Date.now());

/* ---------- Sign in ---------- */

router.get('/login', (req, res) => {
  if (req.student) return res.redirect('/portal');
  res.render('portal/login', { title: 'Student sign in', error: null, login: '' });
});

router.post('/login', (req, res) => {
  const login = clean(req.body.login, 190);
  const password = typeof req.body.password === 'string' ? req.body.password.slice(0, 200) : '';
  const ipB = 'slogin:' + req.ip;
  const userB = 'slogin-user:' + login.toLowerCase();
  const show = (error, code = 400) => res.status(code).render('portal/login', { title: 'Student sign in', error, login });
  if (auth.tooMany(ipB, 10, 15 * 60 * 1000) || auth.tooMany(userB, 6, 15 * 60 * 1000)) return show('Too many tries. Wait 15 minutes and try again.', 429);
  const s = d().prepare('SELECT * FROM students WHERE admission_no = ? OR (email IS NOT NULL AND email = ?)').get(login, login.toLowerCase());
  const ok = auth.checkPassword(password, s && s.password_hash ? s.password_hash : DUMMY_HASH);
  if (!s || !s.password_hash || !ok || !students.canSignIn(s)) {
    auth.hit(ipB);
    auth.hit(userB);
    return show('Those details do not match an active student account. Use your admission number (like KW/2026/0001) or email.');
  }
  auth.clearHits(userB);
  auth.studentSessions.login(req, res, s.id);
  d().prepare('UPDATE students SET last_login_at = ? WHERE id = ?').run(db.now(), s.id);
  res.redirect('/portal');
});

router.post('/logout', (req, res) => {
  auth.studentSessions.logout(req, res);
  res.redirect('/portal/login');
});

/* ---------- Invite and reset links ---------- */

router.get('/set-password/:token', (req, res) => {
  const s = students.findByInvite(req.params.token);
  if (!s) return res.status(410).render('portal/message', { title: 'Link expired', heading: 'This link has expired or was already used', text: 'Ask the office for a new link, or use "Forgot password" on the sign-in page.' });
  res.render('portal/set-password', { title: 'Create your password', st: s, token: req.params.token, error: null });
});

router.post('/set-password/:token', (req, res) => {
  const s = students.findByInvite(req.params.token);
  if (!s) return res.redirect('/portal/set-password/' + encodeURIComponent(req.params.token));
  const pw = String(req.body.password || '');
  const prob = auth.passwordProblem(pw) || (pw !== req.body.password2 ? 'The two passwords do not match.' : null);
  if (prob) return res.status(400).render('portal/set-password', { title: 'Create your password', st: s, token: req.params.token, error: prob });
  d().prepare('UPDATE students SET password_hash = ?, invite_hash = NULL, invite_expires = NULL, updated_at = ? WHERE id = ?').run(auth.hashPassword(pw), db.now(), s.id);
  auth.studentSessions.endAllFor(s.id);
  d().prepare('INSERT INTO activity (entity, entity_id, kind, body, created_at) VALUES (?, ?, ?, ?, ?)').run('student', s.id, 'note', s.password_hash ? 'Student reset their portal password.' : 'Student created their portal account.', db.now());
  auth.studentSessions.login(req, res, s.id);
  d().prepare('UPDATE students SET last_login_at = ? WHERE id = ?').run(db.now(), s.id);
  req.flash('Your password is set. Welcome to your student portal.');
  res.redirect('/portal');
});

router.get('/forgot', (req, res) => res.render('portal/forgot', { title: 'Forgot password', sent: false, error: null }));

router.post('/forgot', async (req, res) => {
  const admission = clean(req.body.admission_no, 40);
  const email = clean(req.body.email, 190).toLowerCase();
  if (auth.tooMany('sforgot:' + req.ip, 5, 60 * 60 * 1000)) return res.status(429).render('portal/forgot', { title: 'Forgot password', sent: false, error: 'Too many requests. Try again in an hour, or call the office.' });
  auth.hit('sforgot:' + req.ip);
  const s = d().prepare('SELECT * FROM students WHERE admission_no = ? AND email = ?').get(admission, email);
  if (s && students.canSignIn(s) && !auth.tooMany('sforgot-user:' + s.id, 3, 60 * 60 * 1000)) {
    auth.hit('sforgot-user:' + s.id);
    const url = students.makeInvite(s, req);
    const set = settings.all();
    await mail.send({ to: s.email, subject: `Reset your ${set.short_name} portal password`,
      text: `Hello ${util.firstName(s.name)},\n\nUse this link to set a new password for your student portal:\n${url}\n\nIt works once and expires in ${students.INVITE_DAYS} days. If you did not ask for this, ignore this email.\n\n${set.short_name}, ${set.phone}` });
  }
  // same answer either way, so the form cannot be used to find out who is a student
  res.render('portal/forgot', { title: 'Forgot password', sent: true, error: null });
});

/* ---------- Signed-in pages ---------- */

router.use((req, res, next) => {
  if (!req.student) return res.redirect('/portal/login');
  next();
});

router.get('/', (req, res) => {
  const st = req.student;
  const fees = students.feeSummary(st);
  const course = d().prepare('SELECT * FROM courses WHERE name = ?').get(st.course);
  const intake = st.intake ? d().prepare('SELECT * FROM intakes WHERE name = ?').get(st.intake) : null;
  const requests = d().prepare('SELECT id, subject, status, created_at FROM messages WHERE student_id = ? ORDER BY id DESC LIMIT 5').all(st.id);
  res.render('portal/home', { title: 'My portal', active: 'home', st, fees, course, intake, requests });
});

router.get('/fees', (req, res) => {
  const st = req.student;
  res.render('portal/fees', { title: 'My fees', active: 'fees', st, fees: students.feeSummary(st), purposes: util.paymentPurposes, error: null });
});

router.post('/fees/confirm', (req, res) => {
  const st = req.student;
  const amount = util.toInt(req.body.amount);
  const reference = clean(req.body.reference, 30).toUpperCase().replace(/\s+/g, '');
  const back = (error) => res.status(400).render('portal/fees', { title: 'My fees', active: 'fees', st, fees: students.feeSummary(st), purposes: util.paymentPurposes, error });
  if (auth.tooMany('spay:' + st.id, 10, 60 * 60 * 1000)) return back('Too many confirmations in an hour. Please call the office.');
  if (!amount) return back('Give the amount you paid.');
  if (!/^[A-Z0-9]{8,12}$/.test(reference)) return back('Check the M-Pesa code. It is 10 letters and numbers, like SLK4ABC123.');
  if (d().prepare("SELECT 1 FROM payments WHERE reference = ? AND status != 'rejected'").get(reference)) return back('That M-Pesa code is already recorded.');
  auth.hit('spay:' + st.id);
  const purpose = util.paymentPurposes.includes(req.body.purpose) ? req.body.purpose : 'Monthly instalment';
  const id = d().prepare(`INSERT INTO payments (name, phone, course, purpose, amount, reference, method, application_id, student_id, source, ip, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 'M-Pesa', ?, ?, 'portal', ?, ?)`).run(st.name, st.phone, st.course, purpose, amount, reference, st.application_id, st.id, req.ip, db.now()).lastInsertRowid;
  mail.notifyStaff('payments', `Payment to check: ${reference} from ${st.name} (${st.admission_no})`,
    `A student confirmed a payment in the portal.\n\nStudent: ${st.name} (${st.admission_no})\nFor: ${purpose}\nAmount: ${util.money(amount)}\nM-Pesa code: ${reference}\n\nCheck it against the M-Pesa statement: ${students.portalUrl('', req).replace(/\/portal$/, '')}/admin/payments/${id}`);
  req.flash('Thank you. The office will check the payment and it will show as verified here.');
  res.redirect('/portal/fees');
});

router.get('/statement', (req, res) => {
  const st = req.student;
  res.render('portal/statement', { title: 'Fee statement', st, fees: students.feeSummary(st) });
});

const requestTypes = ['Fee statement', 'Admission letter', 'Introduction letter', 'Certificate collection', 'Change of class time', 'Change my contact details', 'Other'];

router.get('/requests', (req, res) => {
  const list = d().prepare('SELECT * FROM messages WHERE student_id = ? ORDER BY id DESC').all(req.student.id);
  res.render('portal/requests', { title: 'My requests', active: 'requests', list, requestTypes, error: null });
});

router.post('/requests', (req, res) => {
  const st = req.student;
  const type = requestTypes.includes(req.body.type) ? req.body.type : 'Other';
  const body = clean(req.body.body, 3000);
  if (auth.tooMany('sreq:' + st.id, 10, 24 * 3600 * 1000)) { req.flash('You have sent many requests today. The office will reply soon.', 'warn'); return res.redirect('/portal/requests'); }
  if (!body && type === 'Other') { req.flash('Tell us what you need.', 'warn'); return res.redirect('/portal/requests'); }
  auth.hit('sreq:' + st.id);
  const t = db.now();
  const id = d().prepare(`INSERT INTO messages (kind, subject, name, phone, email, course, admission_no, student_id, body, ip, created_at, updated_at)
    VALUES ('request', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(type, st.name, st.phone, st.email, st.course, st.admission_no, st.id, body, req.ip, t, t).lastInsertRowid;
  mail.notifyStaff('messages', `${type} from ${st.name} (${st.admission_no})`, `${type}\n\n${body}\n\nOpen it in the admin: /admin/messages/${id}`);
  req.flash('Request sent. You will see the reply status here.');
  res.redirect('/portal/requests');
});

router.get('/account', (req, res) => res.render('portal/account', { title: 'My account', active: 'account', error: null }));

router.post('/account', (req, res) => {
  const st = d().prepare('SELECT * FROM students WHERE id = ?').get(req.student.id);
  const show = error => res.status(400).render('portal/account', { title: 'My account', active: 'account', error });
  if (auth.tooMany('spw:' + st.id, 5, 15 * 60 * 1000)) return show('Too many tries. Wait 15 minutes.');
  if (!auth.checkPassword(String(req.body.current || ''), st.password_hash)) { auth.hit('spw:' + st.id); return show('Your current password is not right.'); }
  const pw = String(req.body.password || '');
  const prob = auth.passwordProblem(pw) || (pw !== req.body.password2 ? 'The two new passwords do not match.' : null);
  if (prob) return show(prob);
  d().prepare('UPDATE students SET password_hash = ?, updated_at = ? WHERE id = ?').run(auth.hashPassword(pw), db.now(), st.id);
  auth.studentSessions.endAllFor(st.id, req.session.id);
  req.flash('Password changed. Other devices have been signed out.');
  res.redirect('/portal/account');
});

router.use((req, res) => res.status(404).render('portal/message', { title: 'Not found', heading: 'Page not found', text: 'That page does not exist.' }));

module.exports = router;
