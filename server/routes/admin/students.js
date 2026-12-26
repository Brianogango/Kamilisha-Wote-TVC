'use strict';
const express = require('express');
const db = require('../../db');
const mail = require('../../mail');
const settings = require('../../settings');
const util = require('../../util');
const students = require('../../students');
const auth = require('../../auth');
const { activityFor, logActivity } = require('./applications');
const documents = require('../../documents');
const docRoutes = require('./documents');

const { clean, toInt } = util;

module.exports = function (need) {
  const router = express.Router();

  router.get('/', async (req, res) => {
    const q = { status: clean(req.query.status, 20), course: clean(req.query.course, 150), q: clean(req.query.q, 100), account: clean(req.query.account, 20) };
    const where = [];
    const params = [];
    if (students.statuses[q.status]) { where.push('s.status = ?'); params.push(q.status); }
    if (q.course) { where.push('s.course = ?'); params.push(q.course); }
    if (q.account === 'none') where.push('s.password_hash IS NULL');
    if (q.account === 'yes') where.push('s.password_hash IS NOT NULL');
    if (q.q) { const l = '%' + q.q + '%'; where.push('(LOWER(s.name) LIKE LOWER(?) OR LOWER(s.phone) LIKE LOWER(?) OR LOWER(s.email) LIKE LOWER(?) OR LOWER(s.admission_no) LIKE LOWER(?))'); params.push(l, l, l, l); }
    const sql = where.length ? 'WHERE ' + where.join(' AND ') : '';
    const paidSql = `(SELECT COALESCE(SUM(p.amount),0) FROM payments p WHERE p.status = 'verified' AND p.purpose <> 'Registration fee' AND (p.student_id = s.id OR (p.application_id IS NOT NULL AND p.application_id = s.application_id))) - (SELECT COALESCE(SUM(r.amount),0) FROM refunds r WHERE r.student_id = s.id)`;
    if (req.query.export === 'csv') {
      const rows = await db.all(`SELECT s.*, ${paidSql} AS paid FROM students s ${sql} ORDER BY s.id DESC`, ...params);
      await require('../../security').audit(req, 'export', 'students CSV');
      res.set('Content-Type', 'text/csv; charset=utf-8');
      res.set('Content-Disposition', 'attachment; filename="students.csv"');
      return res.send(util.csv(rows.map(r => [r.admission_no, r.name, r.phone, r.email, r.course, r.intake, r.class_time, students.statuses[r.status], r.total_fee, r.paid, r.total_fee == null ? '' : r.total_fee - r.paid, r.password_hash ? 'Yes' : 'No', util.date(r.created_at, false)]),
        ['Admission number', 'Name', 'Phone', 'Email', 'Course', 'Intake', 'Classes', 'Status', 'Course fee', 'Paid', 'Balance', 'Portal account', 'Joined']));
    }
    const total = await db.val(`SELECT COUNT(*) n FROM students s ${sql}`, ...params);
    const pg = util.paginate(total, req.query.page);
    const rows = await db.all(`SELECT s.*, ${paidSql} AS paid FROM students s ${sql} ORDER BY s.id DESC LIMIT ? OFFSET ?`, ...params, pg.per, pg.offset);
    const courses = (await db.all('SELECT name FROM courses ORDER BY sort_order, name')).map(c => c.name);
    const owed = await db.val(`SELECT COALESCE(SUM(GREATEST(s.total_fee - ${paidSql}, 0)),0) n FROM students s WHERE s.status = 'active' AND s.total_fee IS NOT NULL`);
    const tally = Object.fromEntries((await db.all('SELECT status, COUNT(*) n FROM students GROUP BY status')).map(r => [r.status, r.n]));
    const portal = await db.one(`SELECT COALESCE(SUM(password_hash IS NOT NULL), 0) AS active,
      COALESCE(SUM(password_hash IS NULL AND invited_at IS NOT NULL), 0) AS invited,
      COALESCE(SUM(password_hash IS NULL AND invited_at IS NULL), 0) AS none FROM students WHERE status = 'active'`);
    res.render('students', { title: 'Students', active: 'students', rows, pg, q, courses, owed, tally, portal, statuses: students.statuses });
  });

  // Enrol an applicant: makes the student record and admission number
  router.post('/enrol', need('students.edit'), async (req, res) => {
    const app = await db.one('SELECT * FROM applications WHERE id = ?', toInt(req.body.application_id));
    if (!app) return res.redirect('/admin/applications');
    const already = await db.one('SELECT id FROM students WHERE application_id = ?', app.id);
    if (already) return res.redirect('/admin/students/' + already.id);
    // the registration fee comes with the application and must be checked before anyone is enrolled
    const regPaid = await students.registrationPaid({ application_id: app.id });
    const override = !regPaid && req.body.override === '1' && req.user.role === 'admin';
    if (!regPaid && !override) {
      req.flash('The registration fee has not been verified yet. Check the M-Pesa code under Payments first, or an administrator can tick "enrol anyway".', 'warn');
      return res.redirect('/admin/applications/' + app.id);
    }
    const s = await students.enrolFromApplication(app, req.user.id);
    if (override) await require('../../security').audit(req, 'student.enrol-unpaid', `${s.admission_no}: enrolled before the registration fee was verified`);
    await logActivity('student', s.id, req.user.id, 'status', { body: `Enrolled from application ${app.ref}. Admission number ${s.admission_no}.` });
    // tell the new student their admission number straight away when we have their email
    let told = '';
    if ((await settings.get('auto_admission_message')) === '1' && s.email && mail.mailReady()) {
      const err = await students.emailAdmission(s, req.user.id, req);
      told = err ? ` The admission email did not go: ${err}` : ` Their admission number was emailed to ${s.email}.`;
      if (!err) await require('../../security').audit(req, 'student.admission-sent', `${s.admission_no} by email (automatic)`);
    }
    req.flash(`${s.name} is now student ${s.admission_no}.${told || ' Share the admission number with them below.'}`, told.includes('did not') ? 'warn' : 'ok');
    res.redirect('/admin/students/' + s.id);
  });

  async function load(req, res, next) {
    const s = await db.one('SELECT * FROM students WHERE id = ?', toInt(req.params.id));
    if (!s) return res.status(404).render('error', { title: 'Not found', message: 'That student does not exist.' });
    req.student = s;
    next();
  }

  router.get('/:id', load, async (req, res) => {
    const s = req.student;
    const fees = await students.feeSummary(s);
    const app = s.application_id ? (await db.one(`SELECT a.id, a.ref, a.created_at, a.consent_method, cb.name AS consent_by_name
      FROM applications a LEFT JOIN users cb ON cb.id = a.consent_by WHERE a.id = ?`, s.application_id)) : null;
    const regPaid = await students.registrationPaid({ application_id: s.application_id, student_id: s.id, course: s.course });
    const courses = await db.all('SELECT * FROM courses ORDER BY sort_order, name');
    const intakes = await db.all('SELECT name FROM intakes ORDER BY is_open DESC, id DESC');
    const requests = await db.all("SELECT m.*, u.name AS decided_by_name FROM messages m LEFT JOIN users u ON u.id = m.decided_by WHERE m.student_id = ? AND m.kind = 'request' ORDER BY (m.decision IS NULL) DESC, m.id DESC LIMIT 20", s.id);
    for (const r of requests) r.details = db.json(r.details);
    const inviteLink = req.session.data.inviteLink && req.session.data.inviteLink.id === s.id ? req.session.data.inviteLink.url : null;
    if (inviteLink) delete req.session.data.inviteLink;
    const resultsMod = require('../../results');
    const res2 = await resultsMod.forStudent(s);
    res.render('student', {
      emails: await require('../../inbox').from(s.email),
      result: res2, certBlockers: resultsMod.blockers(s, fees, res2), PASS: resultsMod.PASS,
      title: s.name, active: 'students', st: s, fees, app, regPaid, courses, intakes, requests, inviteLink,
      statuses: students.statuses, activity: await activityFor('student', s.id), mailReady: mail.mailReady(),
      inviteValid: s.invite_expires && s.invite_expires > Date.now(), purposes: util.paymentPurposes, methods: util.paymentMethods,
      docs: await documents.list({ applicationId: s.application_id, studentId: s.id }), kinds: documents.kinds,
      admission: await students.admissionMessage(s, req),
      reqs: require('../../requests'),
    });
  });

  /* A change for a student: class time, contact, name, course, plan, intake, status or a refund.
     With request_id it also closes that student request and can email the student what was done. */
  router.post('/:id/change', load, async (req, res) => {
    const st = req.student;
    const requests = require('../../requests');
    const action = requests.ACTIONS[req.body.action] ? req.body.action : null;
    const msg = toInt(req.body.request_id) ? await db.one("SELECT * FROM messages WHERE id = ? AND student_id = ? AND kind = 'request'", toInt(req.body.request_id), st.id) : null;
    const back = msg && req.body.from === 'message' ? '/admin/messages/' + msg.id : '/admin/students/' + st.id + (msg ? '#requests' : '#changes');
    if (!action) { req.flash('Choose what to change.', 'warn'); return res.redirect(back); }
    const perm = requests.ACTIONS[action].perm;
    if (perm && !auth.can(req.user, perm)) return res.status(403).render('error', { title: 'Not allowed', message: 'Your account cannot make this change.' });
    if (action === 'done' && !msg) { req.flash('Nothing to mark as done.', 'warn'); return res.redirect(back); }
    if (msg && msg.decision) { req.flash('This request was already dealt with.', 'warn'); return res.redirect(back); }
    let result;
    await db.tx(async q => {
      result = await requests.apply(q, action, st, req.body, req.user, msg ? msg.id : null);
      if (result.error) return;
      if (msg) {
        await q.run("UPDATE messages SET decision = 'done', outcome = ?, status = 'closed', decided_at = NOW(3), decided_by = ?, updated_at = NOW(3) WHERE id = ? AND decision IS NULL", result.summary, req.user.id, msg.id);
      }
    });
    if (result.error) { req.flash(result.error, 'warn'); return res.redirect(back); }
    await logActivity('student', st.id, req.user.id, 'status', { body: result.summary + (msg ? ` (request: ${msg.subject})` : '') });
    if (msg) await logActivity('message', msg.id, req.user.id, 'status', { body: 'Done: ' + result.summary });
    if (action !== 'done') await require('../../security').audit(req, result.audit || 'student.changed', `${st.admission_no}: ${result.summary}`.slice(0, 500));
    let note = '';
    if (msg && req.body.notify === '1') {
      const fresh = await db.one('SELECT * FROM students WHERE id = ?', st.id);
      const err = await requests.tellStudent(fresh, msg, 'done', result.summary);
      note = err ? ` The email did not go: ${err}` : ' The student was emailed.';
    }
    req.flash(result.summary + note, note.includes('did not') ? 'warn' : 'ok');
    res.redirect(back);
  });

  // Declining a student request, with the reason the student will see
  router.post('/:id/requests/:mid/decline', load, async (req, res) => {
    const st = req.student;
    const msg = await db.one("SELECT * FROM messages WHERE id = ? AND student_id = ? AND kind = 'request'", toInt(req.params.mid), st.id);
    const back = msg && req.body.from === 'message' ? '/admin/messages/' + msg.id : '/admin/students/' + st.id + '#requests';
    if (!msg || msg.decision) { req.flash('This request was already dealt with.', 'warn'); return res.redirect(back); }
    const reason = clean(req.body.reason, 1000);
    if (!reason) { req.flash('Say why, so the student knows.', 'warn'); return res.redirect(back); }
    await db.run("UPDATE messages SET decision = 'declined', outcome = ?, status = 'closed', decided_at = NOW(3), decided_by = ?, updated_at = NOW(3) WHERE id = ? AND decision IS NULL", reason, req.user.id, msg.id);
    await logActivity('message', msg.id, req.user.id, 'status', { body: 'Declined: ' + reason });
    await logActivity('student', st.id, req.user.id, 'status', { body: `Request "${msg.subject}" declined: ${reason}` });
    await require('../../security').audit(req, 'request.declined', `${st.admission_no}: ${msg.subject}`);
    let note = '';
    if (req.body.notify === '1') {
      const err = await require('../../requests').tellStudent(st, msg, 'declined', reason);
      note = err ? ` The email did not go: ${err}` : ' The student was emailed.';
    }
    req.flash('Request declined.' + note, note.includes('did not') ? 'warn' : 'ok');
    res.redirect(back);
  });

  router.post('/:id/update', need('students.edit'), load, async (req, res) => {
    const s = req.student;
    const b = req.body;
    const v = {
      name: clean(b.name, 150) || s.name, phone: clean(b.phone, 40), email: clean(b.email, 190).toLowerCase() || null, id_number: clean(b.id_number, 40) || null,
      course: clean(b.course, 150) || s.course, intake: clean(b.intake, 120) || null, class_time: clean(b.class_time, 80) || null,
      status: students.statuses[b.status] ? b.status : s.status,
    };
    if (v.email && !mail.validEmail(v.email)) { req.flash('Please check the email address.', 'error'); return res.redirect('/admin/students/' + s.id); }
    if (v.email && (await db.one('SELECT 1 FROM students WHERE lower(email) = lower(?) AND id <> ?', v.email, s.id))) { req.flash('Another student already uses that email.', 'error'); return res.redirect('/admin/students/' + s.id); }
    // only the bursar and administrators change what a student owes
    const feeEdit = auth.can(req.user, 'payments.edit');
    const total = feeEdit && 'total_fee' in b ? toInt(b.total_fee) : s.total_fee;
    const plan = feeEdit && ['monthly', 'full'].includes(b.payment_plan) ? b.payment_plan : s.payment_plan;
    const monthly = feeEdit && 'monthly_fee' in b ? (toInt(b.monthly_fee) || null) : s.monthly_fee;
    const start = feeEdit && /^\d{4}-\d{2}-\d{2}$/.test(b.fees_start || '') && !isNaN(Date.parse(b.fees_start)) ? b.fees_start : s.fees_start;
    if (total !== s.total_fee || plan !== s.payment_plan || monthly !== s.monthly_fee || start !== s.fees_start) {
      await require('../../security').audit(req, 'student.fee-changed', `${s.admission_no}: fee ${s.total_fee ?? '-'} → ${total ?? '-'}, plan ${s.payment_plan} → ${plan}, monthly ${s.monthly_fee ?? '-'} → ${monthly ?? '-'}, from ${s.fees_start || '-'} → ${start || '-'}`);
    }
    await db.run(`UPDATE students SET name = ?, phone = ?, email = ?, id_number = ?, course = ?, intake = ?, class_time = ?, status = ?, total_fee = ?,
      payment_plan = ?, monthly_fee = ?, fees_start = ?, updated_at = ? WHERE id = ?`,
    v.name, v.phone, v.email, v.id_number, v.course, v.intake, v.class_time, v.status, total, plan, monthly, start, db.now(), s.id);
    const changes = [];
    if (v.status !== s.status) changes.push(`Status: ${students.statuses[s.status]} → ${students.statuses[v.status]}`);
    if (total !== s.total_fee) changes.push(`Course fee: ${util.money(s.total_fee) || 'not set'} → ${util.money(total) || 'not set'}`);
    if (plan !== s.payment_plan || monthly !== s.monthly_fee || start !== s.fees_start) changes.push(`Payment plan: ${plan === 'full' ? 'pay in full' : 'monthly' + (monthly ? ' ' + util.money(monthly) : '')}, from ${util.date(start, false) || 'not set'}`);
    if (v.course !== s.course) changes.push(`Course: ${v.course}`);
    if (changes.length) await logActivity('student', s.id, req.user.id, 'status', { body: changes.join('\n') });
    if (!students.canSignIn(v)) await auth.studentSessions.endAllFor(s.id);
    req.flash('Saved.');
    res.redirect('/admin/students/' + s.id);
  });

  router.post('/:id/documents', need('students.edit'), load, (req, res) =>
    docRoutes.upload(req, res, { studentId: req.student.id, consented: !!req.student.consent_at, back: '/admin/students/' + req.student.id + '#documents' }));

  router.post('/:id/consent', need('students.edit'), load, async (req, res) => {
    const st = req.student;
    const method = ['paper', 'in-person', 'phone', 'whatsapp'].includes(req.body.consent_method) ? req.body.consent_method : null;
    if (!method || req.body.consent !== '1') { req.flash('Choose how they agreed and tick the box.', 'warn'); return res.redirect('/admin/students/' + st.id + '#consent'); }
    await db.run('UPDATE students SET consent_at = NOW(3), consent_version = ?, updated_at = NOW(3) WHERE id = ?', util.CONSENT_VERSION, st.id);
    if (st.application_id) await db.run('UPDATE applications SET consent_at = NOW(3), consent_version = ?, consent_method = ?, consent_by = ? WHERE id = ? AND consent_at IS NULL', util.CONSENT_VERSION, method, req.user.id, st.application_id);
    await logActivity('student', st.id, req.user.id, 'note', { body: 'Recorded consent: ' + util.consentMethods[method] + '.' });
    req.flash('Consent recorded.');
    res.redirect('/admin/students/' + st.id + '#consent');
  });

  // Share the admission number by email, WhatsApp or SMS
  router.post('/:id/admission', need('students.edit'), load, async (req, res) => {
    const st = req.student;
    const back = '/admin/students/' + st.id + '#admission';
    const channel = req.body.channel === 'whatsapp' ? 'whatsapp' : 'email';
    if (channel === 'email') {
      const err = await students.emailAdmission(st, req.user.id, req);
      if (err) { req.flash('Not sent. ' + err, 'error'); return res.redirect(back); }
      await require('../../security').audit(req, 'student.admission-sent', `${st.admission_no} by email`);
      req.flash('Admission number emailed to ' + st.email + '.');
      return res.redirect(back);
    }
    if (!st.phone) { req.flash('This student has no phone number.', 'warn'); return res.redirect(back); }
    const m = await students.admissionMessage(st, req);
    await students.markAdmissionSent(st, req.user.id, channel, 'Admission number', m.body);
    await require('../../security').audit(req, 'student.admission-sent', `${st.admission_no} by ${channel}`);
    res.redirect(util.waLink(st.phone, m.body));
  });

  // A printable admission letter
  router.get('/:id/letter', load, async (req, res) => {
    const st = req.student;
    const course = await db.one('SELECT * FROM courses WHERE name = ?', st.course);
    const intake = st.intake ? await db.one('SELECT * FROM intakes WHERE name = ?', st.intake) : null;
    res.render('admission-letter', { title: 'Admission letter: ' + st.name, active: 'students', st, course, intake, back: '/admin/students/' + st.id });
  });

  router.post('/:id/note', need('students.edit'), load, async (req, res) => {
    const body = clean(req.body.body, 5000);
    if (body) await logActivity('student', req.student.id, req.user.id, 'note', { body });
    res.redirect('/admin/students/' + req.student.id + '#history');
  });

  // Send the link a student uses to make (or reset) their portal password
  router.post('/:id/invite', need('students.edit'), load, async (req, res) => {
    const s = req.student;
    const channel = ['email', 'whatsapp', 'link'].includes(req.body.channel) ? req.body.channel : 'email';
    const back = '/admin/students/' + s.id;
    if (!students.canSignIn(s)) { req.flash('This student is ' + students.statuses[s.status].toLowerCase() + '. Make them active first.', 'warn'); return res.redirect(back); }
    const regPaid = await students.registrationPaid({ application_id: s.application_id, student_id: s.id, course: s.course });
    if (!regPaid && !(req.body.override === '1' && req.user.role === 'admin')) {
      req.flash('The registration fee has not been verified yet. Verify the payment first, or an administrator can tick "send anyway".', 'warn');
      return res.redirect(back);
    }
    if (channel === 'email' && !s.email) { req.flash('This student has no email. Add one, or send the invite on WhatsApp.', 'warn'); return res.redirect(back); }
    const url = await students.makeInvite(s, req);
    await require('../../security').audit(req, 'student.invite', `${s.admission_no} by ${channel}${regPaid ? '' : ' (fee not verified, sent anyway)'}`);
    const set = await settings.all();
    const first = util.firstName(s.name);
    const days = students.INVITE_DAYS;
    const text = `Hello ${first},\n\nWelcome to ${set.short_name}. Your admission number is ${s.admission_no}.\n\nCreate your student account here to see your details, fees and payments:\n${url}\n\nThe link works once and expires in ${days} days.\n\n${set.short_name}, ${set.phone}`;
    if (channel === 'email') {
      const err = await mail.send({ to: s.email, subject: `Your ${set.short_name} student account`, text });
      if (err) { req.flash('Invite not sent. ' + err, 'error'); return res.redirect(back); }
      await logActivity('student', s.id, req.user.id, 'reply', { channel: 'email', subject: `Portal invite (to ${s.email})`, body: text.replace(url, '[invite link]') });
      req.flash('Invite sent to ' + s.email + '.');
      return res.redirect(back);
    }
    if (channel === 'whatsapp') {
      if (!s.phone) { req.flash('This student has no phone number.', 'warn'); return res.redirect(back); }
      await logActivity('student', s.id, req.user.id, 'reply', { channel: 'whatsapp', subject: 'Portal invite', body: text.replace(url, '[invite link]') });
      return res.redirect(util.waLink(s.phone, text));
    }
    await logActivity('student', s.id, req.user.id, 'note', { body: 'Made a portal invite link to share by hand.' });
    req.session.data.inviteLink = { id: s.id, url };
    res.redirect(back + '#account');
  });

  router.post('/:id/revoke', need('students.edit'), load, async (req, res) => {
    await db.run('UPDATE students SET invite_hash = NULL, invite_expires = NULL WHERE id = ?', req.student.id);
    await auth.studentSessions.endAllFor(req.student.id);
    await logActivity('student', req.student.id, req.user.id, 'note', { body: 'Cancelled invite links and signed the student out.' });
    req.flash('Invite links cancelled and the student signed out of the portal.');
    res.redirect('/admin/students/' + req.student.id + '#account');
  });

  return router;
};
