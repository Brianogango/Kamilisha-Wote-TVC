'use strict';
const express = require('express');
const db = require('../../db');
const mail = require('../../mail');
const settings = require('../../settings');
const util = require('../../util');
const documents = require('../../documents');
const docRoutes = require('./documents');

const { statuses, clean, toInt } = util;

/* Shared by applications and messages: activity history and replies. */
function activityFor(entity, id) {
  return (db.all(`SELECT a.*, u.name AS user_name FROM activity a LEFT JOIN users u ON u.id = a.user_id
    WHERE a.entity = ? AND a.entity_id = ? ORDER BY a.id DESC`, entity, id));
}

function logActivity(entity, id, userId, kind, extra = {}) {
  return db.run('INSERT INTO activity (entity, entity_id, user_id, kind, channel, subject, body) VALUES (?, ?, ?, ?, ?, ?, ?)',
    entity, id, userId, kind, extra.channel || null, extra.subject || null, extra.body || null);
}

module.exports = function (need) {
  const router = express.Router();

  function filters(q) {
    const where = [];
    const params = [];
    if (q.status && statuses.applications[q.status]) { where.push('status = ?'); params.push(q.status); }
    if (q.course) { where.push('course = ?'); params.push(String(q.course)); }
    if (q.intake) { where.push('intake = ?'); params.push(String(q.intake)); }
    if (q.from) { where.push('created_at >= ?'); params.push(new Date(q.from + 'T00:00:00+03:00').toISOString()); }
    if (q.to) { where.push('created_at < ?'); params.push(new Date(new Date(q.to + 'T00:00:00+03:00').getTime() + 86400000).toISOString()); }
    if (q.q) {
      const like = '%' + String(q.q).trim() + '%';
      where.push('(LOWER(name) LIKE LOWER(?) OR LOWER(phone) LIKE LOWER(?) OR LOWER(email) LIKE LOWER(?) OR LOWER(ref) LIKE LOWER(?) OR LOWER(id_number) LIKE LOWER(?))');
      params.push(like, like, like, like, like);
    }
    return { sql: where.length ? 'WHERE ' + where.join(' AND ') : '', params };
  }
  const validDate = v => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !isNaN(new Date(v)) ? v : '');

  router.get('/', async (req, res) => {
    const q = { status: clean(req.query.status, 20), course: clean(req.query.course, 150), intake: clean(req.query.intake, 120), q: clean(req.query.q, 100), from: validDate(req.query.from), to: validDate(req.query.to) };
    const f = filters(q);
    if (req.query.export === 'csv') {
      const rows = await db.all(`SELECT ref, created_at, name, phone, email, id_number, course, intake, class_time, education, payment_plan, needs, status FROM applications ${f.sql} ORDER BY id DESC`, ...f.params);
      await require('../../security').audit(req, 'export', 'applications CSV');
      res.set('Content-Type', 'text/csv; charset=utf-8');
      res.set('Content-Disposition', 'attachment; filename="applications.csv"');
      return res.send(util.csv(rows.map(r => [r.ref, util.date(r.created_at), r.name, r.phone, r.email, r.id_number, r.course, r.intake, r.class_time, r.education, r.payment_plan, r.needs, statuses.applications[r.status] || r.status]),
        ['Number', 'Received', 'Name', 'Phone', 'Email', 'ID number', 'Course', 'Intake', 'Classes', 'Education', 'Payment plan', 'Accessibility needs', 'Status']));
    }
    const total = await db.val(`SELECT COUNT(*) n FROM applications ${f.sql}`, ...f.params);
    const pg = util.paginate(total, req.query.page);
    const rows = await db.all(`SELECT * FROM applications ${f.sql} ORDER BY id DESC LIMIT ? OFFSET ?`, ...f.params, pg.per, pg.offset);
    const courses = (await db.all('SELECT name FROM courses ORDER BY sort_order, name')).map(c => c.name);
    const tally = Object.fromEntries((await db.all('SELECT status, COUNT(*) n FROM applications GROUP BY status')).map(r => [r.status, r.n]));
    res.render('applications', { title: 'Applications', active: 'applications', rows, pg, q, courses, tally });
  });

  router.get('/new', need('applications.edit'), async (req, res) => {
    res.render('application-new', { title: 'Add an application', active: 'applications', courses: await courseList(), intakes: await intakeList(), error: null, v: {} });
  });

  router.post('/new', need('applications.edit'), async (req, res) => {
    const b = req.body;
    const v = { course: clean(b.course, 150), intake: clean(b.intake, 120), class_time: clean(b.class_time, 80), name: clean(b.name, 150), phone: clean(b.phone, 40), email: clean(b.email, 190), id_number: clean(b.id_number, 40), education: clean(b.education, 80), payment_plan: clean(b.payment_plan, 60), needs: clean(b.needs, 2000), source: ['walk-in', 'phone', 'whatsapp', 'website'].includes(b.source) ? b.source : 'walk-in',
      consent: b.consent === '1', consent_method: ['paper', 'in-person', 'phone', 'whatsapp'].includes(b.consent_method) ? b.consent_method : 'in-person' };
    const err = !v.name ? 'Please give the name.' : !v.phone ? 'Please give the phone number.' : !v.course ? 'Please choose a course.' : v.email && !mail.validEmail(v.email) ? 'Please check the email address.'
      : !v.consent ? 'Tick the box once the applicant has agreed to us keeping their details. We cannot save it without their agreement.' : null;
    if (err) return res.status(400).render('application-new', { title: 'Add an application', active: 'applications', courses: await courseList(), intakes: await intakeList(), error: err, v });
    let ref = util.makeRef();
    while ((await db.one('SELECT 1 FROM applications WHERE ref = ?', ref))) ref = util.makeRef();
    const t = db.now();
    const id = (await db.insert(`INSERT INTO applications (ref, course, intake, class_time, name, phone, email, id_number, education, needs, payment_plan, source, created_at, updated_at,
      consent_at, consent_version, consent_method, consent_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(3), ?, ?, ?)`, ref, v.course, v.intake, v.class_time, v.name, v.phone, v.email, v.id_number, v.education, v.needs, v.payment_plan, v.source, t, t,
    util.CONSENT_VERSION, v.consent_method, req.user.id));
    await logActivity('application', id, req.user.id, 'note', { body: `Added by staff (${v.source}).` });
    req.flash('Application ' + ref + ' added.');
    res.redirect('/admin/applications/' + id);
  });

  function courseList() { return db.all('SELECT * FROM courses ORDER BY sort_order, name'); }
  function intakeList() { return db.all('SELECT * FROM intakes ORDER BY is_open DESC, starts_on IS NULL, starts_on, id'); }

  async function load(req, res, next) {
    const a = await db.one(`SELECT a.*, u.name AS assigned_name, cb.name AS consent_by_name FROM applications a
      LEFT JOIN users u ON u.id = a.assigned_to LEFT JOIN users cb ON cb.id = a.consent_by WHERE a.id = ?`, toInt(req.params.id));
    if (!a) return res.status(404).render('error', { title: 'Not found', message: 'That application does not exist.' });
    req.app_ = a;
    next();
  }

  router.get('/:id', load, async (req, res) => {
    const a = req.app_;
    const s = await settings.all();
    const course = await db.one('SELECT * FROM courses WHERE name = ?', a.course);
    const templates = (await db.all('SELECT * FROM templates ORDER BY name')).map(t => {
      const vars = util.templateVars(s, a, course);
      return { id: t.id, name: t.name, subject: util.fillTemplate(t.subject, vars), body: util.fillTemplate(t.body, vars) };
    });
    const payments = await db.all('SELECT * FROM payments WHERE application_id = ? ORDER BY id DESC', a.id);
    const paid = payments.filter(p => p.status === 'verified').reduce((n, p) => n + p.amount, 0);
    const staff = await db.all('SELECT id, name FROM users WHERE active ORDER BY name');
    const others = await db.all("SELECT id, ref, course, status, created_at FROM applications WHERE id <> ? AND REGEXP_REPLACE(phone, '[[:space:]]', '') = REGEXP_REPLACE(?, '[[:space:]]', '') ORDER BY id DESC LIMIT 20", a.id, a.phone);
    const neighbours = {
      newer: (await db.one('SELECT id FROM applications WHERE id > ? ORDER BY id ASC LIMIT 1', a.id)),
      older: (await db.one('SELECT id FROM applications WHERE id < ? ORDER BY id DESC LIMIT 1', a.id)),
    };
    const studentRec = (await db.one('SELECT id, admission_no, admission_sent_at FROM students WHERE application_id = ?', a.id)) || null;
    const regPaid = await require('../../students').registrationPaid({ application_id: a.id, student_id: studentRec && studentRec.id, course: a.course });
    const intakes = await db.all('SELECT name FROM intakes ORDER BY is_open DESC, id DESC');
    res.render('application', { emails: await require('../../inbox').from(a.email), title: a.name, active: 'applications', a, course, templates, payments, paid, staff, others, neighbours, studentRec, regPaid, intakes, docs: await documents.list({ applicationId: a.id, studentId: studentRec && studentRec.id }), kinds: documents.kinds, activity: await activityFor('application', a.id), mailReady: mail.mailReady(), purposes: util.paymentPurposes, methods: util.paymentMethods });
  });

  router.post('/:id/documents', need('applications.edit'), load, (req, res) =>
    docRoutes.upload(req, res, { applicationId: req.app_.id, consented: !!req.app_.consent_at, back: '/admin/applications/' + req.app_.id + '#documents' }));

  // Records consent given later, for applications that came in before the consent step existed
  router.post('/:id/consent', need('applications.edit'), load, async (req, res) => {
    const a = req.app_;
    const method = ['paper', 'in-person', 'phone', 'whatsapp'].includes(req.body.consent_method) ? req.body.consent_method : null;
    if (!method || req.body.consent !== '1') { req.flash('Choose how they agreed and tick the box.', 'warn'); return res.redirect('/admin/applications/' + a.id + '#consent'); }
    await db.run('UPDATE applications SET consent_at = NOW(3), consent_version = ?, consent_method = ?, consent_by = ?, updated_at = NOW(3) WHERE id = ?', util.CONSENT_VERSION, method, req.user.id, a.id);
    await db.run('UPDATE students SET consent_at = NOW(3), consent_version = ? WHERE application_id = ? AND consent_at IS NULL', util.CONSENT_VERSION, a.id);
    await logActivity('application', a.id, req.user.id, 'note', { body: 'Recorded consent: ' + util.consentMethods[method] + '.' });
    req.flash('Consent recorded.');
    res.redirect('/admin/applications/' + a.id + '#consent');
  });

  router.post('/:id/update', need('applications.edit'), load, async (req, res) => {
    const a = req.app_;
    const status = statuses.applications[req.body.status] ? req.body.status : a.status;
    const assigned = toInt(req.body.assigned_to);
    const assignee = assigned ? (await db.one('SELECT id, name FROM users WHERE id = ?', assigned)) : null;
    const intake = clean(req.body.intake, 120);
    const classTime = clean(req.body.class_time, 80);
    await db.run('UPDATE applications SET status = ?, assigned_to = ?, intake = ?, class_time = ?, updated_at = ? WHERE id = ?', status, assignee ? assignee.id : null, intake || a.intake, classTime || a.class_time, db.now(), a.id);
    const changes = [];
    if (status !== a.status) changes.push(`Status: ${statuses.applications[a.status]} → ${statuses.applications[status]}`);
    if ((assignee ? assignee.id : null) !== a.assigned_to) changes.push(`Assigned to ${assignee ? assignee.name : 'nobody'}`);
    if (intake && intake !== a.intake) changes.push(`Intake: ${intake}`);
    if (classTime && classTime !== a.class_time) changes.push(`Classes: ${classTime}`);
    if (changes.length) await logActivity('application', a.id, req.user.id, 'status', { body: changes.join('\n') });
    req.flash('Saved.');
    res.redirect('/admin/applications/' + a.id);
  });

  router.post('/:id/note', need('applications.edit'), load, async (req, res) => {
    const body = clean(req.body.body, 5000);
    if (body) await logActivity('application', req.app_.id, req.user.id, 'note', { body });
    req.flash(body ? 'Note added.' : 'The note was empty.', body ? 'ok' : 'warn');
    res.redirect('/admin/applications/' + req.app_.id + '#history');
  });

  router.post('/:id/email', need('applications.edit'), load, async (req, res) => {
    const a = req.app_;
    const to = clean(req.body.to, 190) || a.email;
    const subject = clean(req.body.subject, 200);
    const body = clean(req.body.body, 20000);
    if (!subject || !body) { req.flash('Write a subject and a message first.', 'warn'); return res.redirect('/admin/applications/' + a.id + '#reply'); }
    const err = await mail.send({ to, subject, text: body });
    if (err) { req.flash('Not sent. ' + err, 'error'); return res.redirect('/admin/applications/' + a.id + '#reply'); }
    await logActivity('application', a.id, req.user.id, 'reply', { channel: 'email', subject: `${subject} (to ${to})`, body });
    if (a.status === 'new') (await db.run("UPDATE applications SET status = 'contacted', updated_at = ? WHERE id = ?", db.now(), a.id));
    req.flash('Email sent to ' + to + '.');
    res.redirect('/admin/applications/' + a.id + '#history');
  });

  // Logs the WhatsApp reply, then opens WhatsApp with the text ready to send
  router.post('/:id/whatsapp', need('applications.edit'), load, async (req, res) => {
    const a = req.app_;
    const body = clean(req.body.body, 5000);
    await logActivity('application', a.id, req.user.id, 'reply', { channel: 'whatsapp', body: body || '(opened a chat)' });
    if (a.status === 'new') (await db.run("UPDATE applications SET status = 'contacted', updated_at = ? WHERE id = ?", db.now(), a.id));
    res.redirect(util.waLink(a.phone, body));
  });

  router.post('/:id/call', need('applications.edit'), load, async (req, res) => {
    const body = clean(req.body.body, 2000);
    await logActivity('application', req.app_.id, req.user.id, 'reply', { channel: 'call', body: body || 'Phoned the applicant.' });
    if (req.app_.status === 'new') (await db.run("UPDATE applications SET status = 'contacted', updated_at = ? WHERE id = ?", db.now(), req.app_.id));
    req.flash('Call logged.');
    res.redirect('/admin/applications/' + req.app_.id + '#history');
  });

  router.post('/:id/delete', need('applications.delete'), load, async (req, res) => {
    // documents that now belong to a student stay with the student; the rest go with the application
    const files = await db.all('SELECT stored_name FROM documents WHERE application_id = ? AND student_id IS NULL', req.app_.id);
    await db.tx(async q => {
      await q.run('UPDATE documents SET application_id = NULL WHERE application_id = ? AND student_id IS NOT NULL', req.app_.id);
      await q.run("DELETE FROM activity WHERE entity = 'application' AND entity_id = ?", req.app_.id);
      await q.run('DELETE FROM applications WHERE id = ?', req.app_.id);
    });
    documents.removeFiles(files);
    await require('../../security').audit(req, 'application.deleted', req.app_.ref + ' ' + req.app_.name);
    req.flash('Application ' + req.app_.ref + ' deleted.');
    res.redirect('/admin/applications');
  });

  return router;
};

module.exports.activityFor = activityFor;
module.exports.logActivity = logActivity;
