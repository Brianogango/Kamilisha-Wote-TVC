'use strict';
/* Student portal: students see their details, fees and payments, confirm payments and send requests. */
const express = require('express');
const db = require('../db');
const auth = require('../auth');
const mail = require('../mail');
const settings = require('../settings');
const students = require('../students');
const util = require('../util');
const documents = require('../documents');
const { cleanLink } = require('../pages');
const { callOrWhatsApp } = require('../contacts');

const { clean } = util;
const router = express.Router();

router.use(express.urlencoded({ extended: false, limit: '50kb' }));
router.use(auth.studentSessions.middleware);
// file uploads are read before the form check below, and only for signed-in students
router.use(documents.parseUpload(req => !!req.session.userId));
router.use(async (req, res, next) => {
  const s = req.session.userId ? (await db.one('SELECT * FROM students WHERE id = ?', req.session.userId)) : null;
  req.student = students.canSignIn(s) ? s : null;
  res.set('Cache-Control', 'no-store');
  res.set('X-Robots-Tag', 'noindex, nofollow');
  res.locals.student = req.student;
  res.locals.csrf = () => auth.csrfToken(req);
  res.locals.u = util;
  res.locals.s = await settings.all();
  res.locals.callOrWhatsApp = callOrWhatsApp;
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
    return res.status(503).render('portal/message', { title: 'Portal closed', heading: 'The student portal is closed for now', text: 'To reach the office, ' + callOrWhatsApp(res.locals.s, 'call') + '.' });
  }
  next();
});

const DUMMY_HASH = auth.hashPassword('not-a-real-password-' + Date.now());

/* ---------- Sign in ---------- */

router.get('/login', async (req, res) => {
  if (req.student) return res.redirect('/portal');
  res.render('portal/login', { title: 'Student sign in', error: null, login: '' });
});

router.post('/login', async (req, res) => {
  const login = clean(req.body.login, 190);
  const password = typeof req.body.password === 'string' ? req.body.password.slice(0, 200) : '';
  const ipB = 'slogin:' + req.ip;
  const userB = 'slogin-user:' + login.toLowerCase();
  const show = (error, code = 400) => res.status(code).render('portal/login', { title: 'Student sign in', error, login });
  if (await auth.tooMany(ipB, 10, 15 * 60 * 1000) || await auth.tooMany(userB, 6, 15 * 60 * 1000)) return show('Too many tries. Wait 15 minutes and try again.', 429);
  const s = login ? await db.one('SELECT * FROM students WHERE upper(admission_no) = upper(?) OR lower(email) = lower(?) ORDER BY id LIMIT 1', login, login) : null;
  const ok = auth.checkPassword(password, s && s.password_hash ? s.password_hash : DUMMY_HASH);
  if (!s || !s.password_hash || !ok || !students.canSignIn(s)) {
    await auth.hit(ipB);
    await auth.hit(userB);
    return show('Those details do not match an active student account. Use your admission number (like KW/2026/0001) or email.');
  }
  await auth.clearHits(userB);
  await auth.studentSessions.login(req, res, s.id);
  await db.run('UPDATE students SET last_login_at = ? WHERE id = ?', db.now(), s.id);
  res.redirect('/portal');
});

router.post('/logout', async (req, res) => {
  await auth.studentSessions.logout(req, res);
  res.redirect('/portal/login');
});

/* ---------- Invite and reset links ---------- */

router.get('/set-password/:token', async (req, res) => {
  const s = await students.findByInvite(req.params.token);
  if (!s) return res.status(410).render('portal/message', { title: 'Link expired', heading: 'This link has expired or was already used', text: 'Ask the office for a new link, or use "Forgot password" on the sign-in page.' });
  res.render('portal/set-password', { title: 'Create your password', st: s, token: req.params.token, error: null });
});

router.post('/set-password/:token', async (req, res) => {
  const s = await students.findByInvite(req.params.token);
  if (!s) return res.redirect('/portal/set-password/' + encodeURIComponent(req.params.token));
  const pw = String(req.body.password || '');
  const prob = auth.passwordProblem(pw) || (pw !== req.body.password2 ? 'The two passwords do not match.' : null);
  if (prob) return res.status(400).render('portal/set-password', { title: 'Create your password', st: s, token: req.params.token, error: prob });
  await db.run('UPDATE students SET password_hash = ?, invite_hash = NULL, invite_expires = NULL, updated_at = ? WHERE id = ?', auth.hashPassword(pw), db.now(), s.id);
  await auth.studentSessions.endAllFor(s.id);
  await db.run('INSERT INTO activity (entity, entity_id, kind, body, created_at) VALUES (?, ?, ?, ?, ?)', 'student', s.id, 'note', s.password_hash ? 'Student reset their portal password.' : 'Student created their portal account.', db.now());
  await auth.studentSessions.login(req, res, s.id);
  await db.run('UPDATE students SET last_login_at = ? WHERE id = ?', db.now(), s.id);
  req.flash('Your password is set. Welcome to your student portal.');
  res.redirect('/portal');
});

router.get('/forgot', (req, res) => res.render('portal/forgot', { title: 'Forgot password', sent: false, error: null }));

router.post('/forgot', async (req, res) => {
  const admission = clean(req.body.admission_no, 40);
  const email = clean(req.body.email, 190).toLowerCase();
  if (await auth.tooMany('sforgot:' + req.ip, 5, 60 * 60 * 1000)) return res.status(429).render('portal/forgot', { title: 'Forgot password', sent: false, error: 'Too many requests. Try again in an hour, or call the office.' });
  await auth.hit('sforgot:' + req.ip);
  const s = admission && email ? await db.one('SELECT * FROM students WHERE upper(admission_no) = upper(?) AND lower(email) = lower(?)', admission, email) : null;
  if (s && students.canSignIn(s) && !await auth.tooMany('sforgot-user:' + s.id, 3, 60 * 60 * 1000)) {
    await auth.hit('sforgot-user:' + s.id);
    const url = await students.makeInvite(s, req);
    const set = await settings.all();
    await mail.send({ to: s.email, subject: `Reset your ${set.short_name} portal password`,
      text: `Hello ${util.firstName(s.name)},\n\nUse this link to set a new password for your student portal:\n${url}\n\nIt works once and expires in ${students.INVITE_DAYS} days. If you did not ask for this, ignore this email.\n\n${set.short_name}, ${set.phone}` });
  }
  // same answer either way, so the form cannot be used to find out who is a student
  res.render('portal/forgot', { title: 'Forgot password', sent: true, error: null });
});

/* ---------- Signed-in pages ---------- */

router.use(async (req, res, next) => {
  if (!req.student) return res.redirect('/portal/login');
  next();
});

router.get('/', async (req, res) => {
  const st = req.student;
  const fees = await students.feeSummary(st);
  const course = await db.one('SELECT * FROM courses WHERE name = ?', st.course);
  const intake = st.intake ? (await db.one('SELECT * FROM intakes WHERE name = ?', st.intake)) : null;
  const requests = await db.all('SELECT id, subject, status, created_at FROM messages WHERE student_id = ? ORDER BY id DESC LIMIT 5', st.id);
  res.render('portal/home', { title: 'My portal', active: 'home', cleanLink, st, fees, course, intake, requests });
});

router.get('/letter', async (req, res) => {
  const st = req.student;
  const course = await db.one('SELECT * FROM courses WHERE name = ?', st.course);
  const intake = st.intake ? await db.one('SELECT * FROM intakes WHERE name = ?', st.intake) : null;
  res.render('portal/letter', { title: 'Admission letter', st, course, intake });
});

/* ---------- My documents ---------- */

const myDocs = st => documents.list({ applicationId: st.application_id, studentId: st.id });

router.get('/documents', async (req, res) => {
  res.render('portal/documents', { title: 'My documents', active: 'documents', st: req.student, docs: await myDocs(req.student), kinds: documents.kinds, consentVersion: util.CONSENT_VERSION });
});

// The student agrees to the privacy notice before uploading anything
router.post('/consent', async (req, res) => {
  const st = req.student;
  if (req.body.consent !== '1') { req.flash('Tick the box to agree first.', 'warn'); return res.redirect('/portal/documents'); }
  await db.run('UPDATE students SET consent_at = NOW(3), consent_version = ?, updated_at = NOW(3) WHERE id = ?', util.CONSENT_VERSION, st.id);
  await db.run('INSERT INTO activity (entity, entity_id, kind, body) VALUES (?, ?, ?, ?)', 'student', st.id, 'note', 'Student agreed to the privacy notice in the portal (version ' + util.CONSENT_VERSION + ').');
  req.flash('Thank you. You can now upload your documents.');
  res.redirect('/portal/documents');
});

router.post('/documents', async (req, res) => {
  const st = req.student;
  if (!st.consent_at) { req.flash('Agree to the privacy notice before uploading.', 'warn'); return res.redirect('/portal/documents'); }
  if (req.uploadError) { req.flash(req.uploadError, 'error'); return res.redirect('/portal/documents'); }
  if (await auth.tooMany('supload:' + st.id, 20, 24 * 3600 * 1000)) { req.flash('You have uploaded many files today. Try again tomorrow or bring them to the office.', 'warn'); return res.redirect('/portal/documents'); }
  const kind = ['id', 'certificate', 'photo', 'other'].includes(req.body.kind) ? req.body.kind : 'other';
  const r = await documents.save(req.file, { studentId: st.id, kind, label: clean(req.body.label, 120), byStudent: true });
  if (r.error) { req.flash(r.error, 'error'); return res.redirect('/portal/documents'); }
  await auth.hit('supload:' + st.id);
  await db.run('INSERT INTO activity (entity, entity_id, kind, body) VALUES (?, ?, ?, ?)', 'student', st.id, 'note', 'Student uploaded a document: ' + documents.kinds[kind] + '.');
  req.flash('Uploaded. The office can now see it.');
  res.redirect('/portal/documents');
});

async function ownDoc(req, res, next) {
  const d = await db.one('SELECT * FROM documents WHERE id = ?', util.toInt(req.params.id));
  const st = req.student;
  const mine = d && (d.student_id === st.id || (st.application_id && d.application_id === st.application_id));
  if (!mine) return res.status(404).render('portal/message', { title: 'Not found', heading: 'Document not found', text: 'That document does not exist.' });
  req.doc = d;
  next();
}

router.get('/documents/:id', ownDoc, (req, res) => documents.send(res, req.doc, req.query.download === '1'));

// students can remove only what they uploaded themselves; the office keeps the rest
router.post('/documents/:id/delete', ownDoc, async (req, res) => {
  if (!req.doc.by_student) { req.flash('Only the office can remove this document. Send a request if it is wrong.', 'warn'); return res.redirect('/portal/documents'); }
  await documents.remove(req.doc);
  await db.run('INSERT INTO activity (entity, entity_id, kind, body) VALUES (?, ?, ?, ?)', 'student', req.student.id, 'note', 'Student removed a document: ' + documents.kinds[req.doc.kind] + '.');
  req.flash('Document removed.');
  res.redirect('/portal/documents');
});

// students already paid the registration fee with their application, so they only pay course fees here
const studentPurposes = util.paymentPurposes.filter(p => p !== util.REGISTRATION);

/** Everything the fees page shows. */
async function feesPage(req, res, error = null, status = 200) {
  const st = req.student;
  const mpesa = require('../mpesa');
  const prompts = await db.all("SELECT id, amount, status, result_desc, receipt, created_at FROM mpesa_requests WHERE student_id = ? AND created_at > NOW(3) - INTERVAL 1 DAY ORDER BY id DESC LIMIT 3", st.id);
  res.status(status).render('portal/fees', { title: 'My fees', active: 'fees', st, fees: await students.feeSummary(st), purposes: studentPurposes, error, mpesaReady: mpesa.ready(), prompts, form: req.body || {} });
}

router.get('/fees', (req, res) => feesPage(req, res));

// Sends an M-Pesa prompt to the student's phone. Only works once the Daraja keys are in .env.
router.post('/fees/mpesa', async (req, res) => {
  const st = req.student;
  const mpesa = require('../mpesa');
  const amount = util.toInt(req.body.amount);
  const phone = clean(req.body.phone, 40) || st.phone;
  if (await auth.tooMany('stk:' + st.id, 5, 60 * 60 * 1000)) return feesPage(req, res, 'Too many payment prompts in an hour. Please pay with the Paybill details.', 429);
  if (!amount || amount < 1 || amount > 250000) return feesPage(req, res, 'Enter the amount to pay, in shillings.', 400);
  await auth.hit('stk:' + st.id);
  const plan = (await students.feeSummary(st)).plan;
  const r = await mpesa.stkPush({ student: st, phone, amount, purpose: plan && plan.plan === 'full' ? 'Full course fee' : 'Monthly instalment' });
  if (r.error) return feesPage(req, res, r.error, 400);
  req.flash('Check your phone and enter your M-Pesa PIN. The payment shows here as soon as M-Pesa confirms it.');
  res.redirect('/portal/fees#pay');
});

router.post('/fees/confirm', async (req, res) => {
  const st = req.student;
  // the student can paste the whole M-Pesa SMS; the code and amount are read from it when not typed
  const message = clean(req.body.message, 600);
  const parsed = require('../mpesa').parseMessage(message);
  const amount = util.toInt(req.body.amount) || parsed.amount;
  const reference = (clean(req.body.reference, 30).toUpperCase().replace(/\s+/g, '')) || parsed.reference || '';
  const back = error => feesPage(req, res, error, 400);
  if (await auth.tooMany('spay:' + st.id, 10, 60 * 60 * 1000)) return back('Too many confirmations in an hour. Please call the office.');
  if (!amount) return back(message ? 'We could not read the amount from that message. Type the amount you paid.' : 'Give the amount you paid.');
  if (!/^[A-Z0-9]{8,12}$/.test(reference)) return back('Check the M-Pesa code. It is 10 letters and numbers, like SLK4ABC123.');
  if (await db.one("SELECT 1 FROM payments WHERE upper(reference) = ? AND status <> 'rejected'", reference)) return back('That M-Pesa code is already recorded.');
  await auth.hit('spay:' + st.id);
  const purpose = studentPurposes.includes(req.body.purpose) ? req.body.purpose : 'Monthly instalment';
  let id;
  try {
    id = await db.insert(`INSERT INTO payments (name, phone, course, purpose, amount, reference, method, application_id, student_id, source, ip, note)
      VALUES (?, ?, ?, ?, ?, ?, 'M-Pesa', ?, ?, 'portal', ?, ?)`, st.name, st.phone, st.course, purpose, amount, reference, st.application_id, st.id, req.ip,
    message ? "Student's M-Pesa message: " + message : null);
  } catch (e) {
    if (db.isDuplicate(e)) return back('That M-Pesa code is already recorded.');
    throw e;
  }
  mail.notifyStaff('payments', `Payment to check: ${reference} from ${st.name} (${st.admission_no})`,
    `A student confirmed a payment in the portal.\n\nStudent: ${st.name} (${st.admission_no})\nFor: ${purpose}\nAmount: ${util.money(amount)}\nM-Pesa code: ${reference}\n${message ? 'Their M-Pesa message: ' + message + '\n' : ''}\nCheck it against the M-Pesa statement: ${students.portalUrl('', req).replace(/\/portal$/, '')}/admin/payments/${id}`);
  req.flash('Thank you. The office will check the payment and it will show as verified here.');
  res.redirect('/portal/fees');
});

// A receipt for one of the student's own checked payments
router.get('/receipts/:id', async (req, res) => {
  const st = req.student;
  const p = await db.one("SELECT * FROM payments WHERE id = ? AND status = 'verified' AND (student_id = ? OR (application_id IS NOT NULL AND application_id = ?))",
    util.toInt(req.params.id), st.id, st.application_id || -1);
  if (!p) { req.flash('That receipt is not available. Receipts appear once the office has checked a payment.', 'warn'); return res.redirect('/portal/fees'); }
  res.render('portal/receipt', { title: 'Receipt ' + util.receiptNo(p), active: 'fees', p, student: st, fees: await students.feeSummary(st), verifier: null });
});

router.get('/results', async (req, res) => {
  const st = req.student;
  const results = require('../results');
  const r = await results.forStudent(st);
  const fees = await students.feeSummary(st);
  res.render('portal/results', { title: 'My results', active: 'results', st, r, fees, PASS: results.PASS });
});

router.get('/certificate', async (req, res) => {
  const st = req.student;
  if (!st.certificate_no) { req.flash('Your certificate is not ready yet.', 'warn'); return res.redirect('/portal/results'); }
  const course = await db.one('SELECT * FROM courses WHERE name = ?', st.course);
  res.render('portal/certificate', { title: 'My certificate', active: 'results', st, course });
});

router.get('/statement', async (req, res) => {
  const st = req.student;
  res.render('portal/statement', { title: 'Fee statement', st, fees: await students.feeSummary(st) });
});

const reqs = require('../requests');
const requestTypes = Object.keys(reqs.TYPES);

router.get('/requests', async (req, res) => {
  const list = await db.all("SELECT id, subject, body, details, status, decision, outcome, decided_at, created_at FROM messages WHERE student_id = ? ORDER BY id DESC", req.student.id);
  const courses = await db.all('SELECT name, full_fee FROM courses ORDER BY sort_order, name');
  const intakes = await db.all('SELECT name, starts_on FROM intakes WHERE is_open ORDER BY starts_on IS NULL, starts_on, id');
  const fees = await students.feeSummary(req.student);
  res.render('portal/requests', { title: 'My requests', active: 'requests', list, requestTypes, types: reqs.TYPES, classTimes: reqs.CLASS_TIMES, courses, intakes, fees, st: req.student, error: null });
});

router.post('/requests', async (req, res) => {
  const st = req.student;
  const type = requestTypes.includes(req.body.type) ? req.body.type : 'Other';
  const body = clean(req.body.body, 3000);
  if (await auth.tooMany('sreq:' + st.id, 10, 24 * 3600 * 1000)) { req.flash('You have sent many requests today. The office will reply soon.', 'warn'); return res.redirect('/portal/requests'); }
  if (!body && type === 'Other') { req.flash('Tell us what you need.', 'warn'); return res.redirect('/portal/requests'); }
  const parsed = await reqs.parseDetails(type, req.body, st);
  if (parsed.error) { req.flash(parsed.error, 'warn'); return res.redirect('/portal/requests'); }
  // one open request of each kind at a time
  if (type !== 'Other' && await db.one("SELECT 1 FROM messages WHERE student_id = ? AND kind = 'request' AND subject = ? AND decision IS NULL AND status <> 'closed'", st.id, type)) {
    req.flash(`You already have a "${type}" request waiting. The office will deal with it soon.`, 'warn'); return res.redirect('/portal/requests');
  }
  await auth.hit('sreq:' + st.id);
  const t = db.now();
  const id = (await db.insert(`INSERT INTO messages (kind, subject, name, phone, email, course, admission_no, student_id, body, details, ip, created_at, updated_at)
    VALUES ('request', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, type, st.name, st.phone, st.email, st.course, st.admission_no, st.id, body, parsed.details ? JSON.stringify(parsed.details) : null, req.ip, t, t));
  const extra = parsed.details ? '\n' + Object.entries(parsed.details).map(([k, v]) => `${k.replace('_', ' ')}: ${v}`).join('\n') : '';
  mail.notifyStaff('messages', `${type} from ${st.name} (${st.admission_no})`, `${type}${extra}\n\n${body}\n\nOpen it in the admin: /admin/messages/${id}`);
  req.flash('Request sent. You will see what the office decides here.');
  res.redirect('/portal/requests');
});

router.get('/account', (req, res) => res.render('portal/account', { title: 'My account', active: 'account', error: null }));

router.post('/account', async (req, res) => {
  const st = await db.one('SELECT * FROM students WHERE id = ?', req.student.id);
  const show = error => res.status(400).render('portal/account', { title: 'My account', active: 'account', error });
  if (await auth.tooMany('spw:' + st.id, 5, 15 * 60 * 1000)) return show('Too many tries. Wait 15 minutes.');
  if (!auth.checkPassword(String(req.body.current || ''), st.password_hash)) { await auth.hit('spw:' + st.id); return show('Your current password is not right.'); }
  const pw = String(req.body.password || '');
  const prob = auth.passwordProblem(pw) || (pw !== req.body.password2 ? 'The two new passwords do not match.' : null);
  if (prob) return show(prob);
  await db.run('UPDATE students SET password_hash = ?, updated_at = ? WHERE id = ?', auth.hashPassword(pw), db.now(), st.id);
  await auth.studentSessions.endAllFor(st.id, req.session.id);
  req.flash('Password changed. Other devices have been signed out.');
  res.redirect('/portal/account');
});

router.use((req, res) => res.status(404).render('portal/message', { title: 'Not found', heading: 'Page not found', text: 'That page does not exist.' }));

module.exports = router;
