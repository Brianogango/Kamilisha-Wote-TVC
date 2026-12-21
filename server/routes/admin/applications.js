'use strict';
const express = require('express');
const db = require('../../db');
const mail = require('../../mail');
const settings = require('../../settings');
const util = require('../../util');

const { statuses, clean, toInt } = util;

/* Shared by applications and messages: activity history and replies. */
function activityFor(entity, id) {
  return db.get().prepare(`SELECT a.*, u.name AS user_name FROM activity a LEFT JOIN users u ON u.id = a.user_id
    WHERE a.entity = ? AND a.entity_id = ? ORDER BY a.id DESC`).all(entity, id);
}

function logActivity(entity, id, userId, kind, extra = {}) {
  db.get().prepare('INSERT INTO activity (entity, entity_id, user_id, kind, channel, subject, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(entity, id, userId, kind, extra.channel || null, extra.subject || null, extra.body || null, db.now());
}

module.exports = function (need) {
  const router = express.Router();
  const d = () => db.get();

  function filters(q) {
    const where = [];
    const params = [];
    if (q.status && statuses.applications[q.status]) { where.push('status = ?'); params.push(q.status); }
    if (q.course) { where.push('course = ?'); params.push(String(q.course)); }
    if (q.from) { where.push('created_at >= ?'); params.push(new Date(q.from + 'T00:00:00+03:00').toISOString()); }
    if (q.to) { where.push('created_at < ?'); params.push(new Date(new Date(q.to + 'T00:00:00+03:00').getTime() + 86400000).toISOString()); }
    if (q.q) {
      const like = '%' + String(q.q).trim() + '%';
      where.push('(name LIKE ? OR phone LIKE ? OR email LIKE ? OR ref LIKE ? OR id_number LIKE ?)');
      params.push(like, like, like, like, like);
    }
    return { sql: where.length ? 'WHERE ' + where.join(' AND ') : '', params };
  }
  const validDate = v => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? v : '');

  router.get('/', (req, res) => {
    const q = { status: clean(req.query.status, 20), course: clean(req.query.course, 150), q: clean(req.query.q, 100), from: validDate(req.query.from), to: validDate(req.query.to) };
    const f = filters(q);
    if (req.query.export === 'csv') {
      const rows = d().prepare(`SELECT ref, created_at, name, phone, email, id_number, course, intake, class_time, education, payment_plan, needs, status FROM applications ${f.sql} ORDER BY id DESC`).all(...f.params);
      require('../../security').audit(req, 'export', 'applications CSV');
      res.set('Content-Type', 'text/csv; charset=utf-8');
      res.set('Content-Disposition', 'attachment; filename="applications.csv"');
      return res.send(util.csv(rows.map(r => [r.ref, util.date(r.created_at), r.name, r.phone, r.email, r.id_number, r.course, r.intake, r.class_time, r.education, r.payment_plan, r.needs, statuses.applications[r.status] || r.status]),
        ['Number', 'Received', 'Name', 'Phone', 'Email', 'ID number', 'Course', 'Intake', 'Classes', 'Education', 'Payment plan', 'Accessibility needs', 'Status']));
    }
    const total = d().prepare(`SELECT COUNT(*) n FROM applications ${f.sql}`).get(...f.params).n;
    const pg = util.paginate(total, req.query.page);
    const rows = d().prepare(`SELECT * FROM applications ${f.sql} ORDER BY id DESC LIMIT ? OFFSET ?`).all(...f.params, pg.per, pg.offset);
    const courses = d().prepare('SELECT name FROM courses ORDER BY sort_order, name').all().map(c => c.name);
    const tally = Object.fromEntries(d().prepare('SELECT status, COUNT(*) n FROM applications GROUP BY status').all().map(r => [r.status, r.n]));
    res.render('applications', { title: 'Applications', active: 'applications', rows, pg, q, courses, tally });
  });

  router.get('/new', need('applications.edit'), (req, res) => {
    res.render('application-new', { title: 'Add an application', active: 'applications', courses: courseList(), intakes: intakeList(), error: null, v: {} });
  });

  router.post('/new', need('applications.edit'), (req, res) => {
    const b = req.body;
    const v = { course: clean(b.course, 150), intake: clean(b.intake, 120), class_time: clean(b.class_time, 80), name: clean(b.name, 150), phone: clean(b.phone, 40), email: clean(b.email, 190), id_number: clean(b.id_number, 40), education: clean(b.education, 80), payment_plan: clean(b.payment_plan, 60), needs: clean(b.needs, 2000), source: ['walk-in', 'phone', 'whatsapp', 'website'].includes(b.source) ? b.source : 'walk-in' };
    const err = !v.name ? 'Please give the name.' : !v.phone ? 'Please give the phone number.' : !v.course ? 'Please choose a course.' : v.email && !mail.validEmail(v.email) ? 'Please check the email address.' : null;
    if (err) return res.status(400).render('application-new', { title: 'Add an application', active: 'applications', courses: courseList(), intakes: intakeList(), error: err, v });
    let ref = util.makeRef();
    while (d().prepare('SELECT 1 FROM applications WHERE ref = ?').get(ref)) ref = util.makeRef();
    const t = db.now();
    const id = d().prepare(`INSERT INTO applications (ref, course, intake, class_time, name, phone, email, id_number, education, needs, payment_plan, source, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(ref, v.course, v.intake, v.class_time, v.name, v.phone, v.email, v.id_number, v.education, v.needs, v.payment_plan, v.source, t, t).lastInsertRowid;
    logActivity('application', id, req.user.id, 'note', { body: `Added by staff (${v.source}).` });
    req.flash('Application ' + ref + ' added.');
    res.redirect('/admin/applications/' + id);
  });

  function courseList() { return d().prepare('SELECT * FROM courses ORDER BY sort_order, name').all(); }
  function intakeList() { return d().prepare('SELECT * FROM intakes ORDER BY is_open DESC, COALESCE(starts_on, \'9999\'), id').all(); }

  function load(req, res, next) {
    const a = d().prepare('SELECT a.*, u.name AS assigned_name FROM applications a LEFT JOIN users u ON u.id = a.assigned_to WHERE a.id = ?').get(toInt(req.params.id));
    if (!a) return res.status(404).render('error', { title: 'Not found', message: 'That application does not exist.' });
    req.app_ = a;
    next();
  }

  router.get('/:id', load, (req, res) => {
    const a = req.app_;
    const s = settings.all();
    const course = d().prepare('SELECT * FROM courses WHERE name = ?').get(a.course);
    const templates = d().prepare('SELECT * FROM templates ORDER BY name').all().map(t => {
      const vars = util.templateVars(s, a, course);
      return { id: t.id, name: t.name, subject: util.fillTemplate(t.subject, vars), body: util.fillTemplate(t.body, vars) };
    });
    const payments = d().prepare('SELECT * FROM payments WHERE application_id = ? ORDER BY id DESC').all(a.id);
    const paid = payments.filter(p => p.status === 'verified').reduce((n, p) => n + p.amount, 0);
    const staff = d().prepare('SELECT id, name FROM users WHERE active = 1 ORDER BY name').all();
    const others = d().prepare("SELECT id, ref, course, status, created_at FROM applications WHERE id != ? AND REPLACE(phone, ' ', '') = REPLACE(?, ' ', '') ORDER BY id DESC").all(a.id, a.phone);
    const neighbours = {
      newer: d().prepare('SELECT id FROM applications WHERE id > ? ORDER BY id ASC LIMIT 1').get(a.id),
      older: d().prepare('SELECT id FROM applications WHERE id < ? ORDER BY id DESC LIMIT 1').get(a.id),
    };
    const studentRec = d().prepare('SELECT id, admission_no FROM students WHERE application_id = ?').get(a.id) || null;
    const regPaid = require('../../students').registrationPaid({ application_id: a.id, student_id: studentRec && studentRec.id, course: a.course });
    const intakes = d().prepare('SELECT name FROM intakes ORDER BY is_open DESC, id DESC').all();
    res.render('application', { title: a.name, active: 'applications', a, course, templates, payments, paid, staff, others, neighbours, studentRec, regPaid, intakes, activity: activityFor('application', a.id), mailReady: mail.mailReady(), purposes: util.paymentPurposes, methods: util.paymentMethods });
  });

  router.post('/:id/update', need('applications.edit'), load, (req, res) => {
    const a = req.app_;
    const status = statuses.applications[req.body.status] ? req.body.status : a.status;
    const assigned = toInt(req.body.assigned_to);
    const assignee = assigned ? d().prepare('SELECT id, name FROM users WHERE id = ?').get(assigned) : null;
    const intake = clean(req.body.intake, 120);
    const classTime = clean(req.body.class_time, 80);
    d().prepare('UPDATE applications SET status = ?, assigned_to = ?, intake = ?, class_time = ?, updated_at = ? WHERE id = ?')
      .run(status, assignee ? assignee.id : null, intake || a.intake, classTime || a.class_time, db.now(), a.id);
    const changes = [];
    if (status !== a.status) changes.push(`Status: ${statuses.applications[a.status]} → ${statuses.applications[status]}`);
    if ((assignee ? assignee.id : null) !== a.assigned_to) changes.push(`Assigned to ${assignee ? assignee.name : 'nobody'}`);
    if (intake && intake !== a.intake) changes.push(`Intake: ${intake}`);
    if (classTime && classTime !== a.class_time) changes.push(`Classes: ${classTime}`);
    if (changes.length) logActivity('application', a.id, req.user.id, 'status', { body: changes.join('\n') });
    req.flash('Saved.');
    res.redirect('/admin/applications/' + a.id);
  });

  router.post('/:id/note', need('applications.edit'), load, (req, res) => {
    const body = clean(req.body.body, 5000);
    if (body) logActivity('application', req.app_.id, req.user.id, 'note', { body });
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
    logActivity('application', a.id, req.user.id, 'reply', { channel: 'email', subject: `${subject} (to ${to})`, body });
    if (a.status === 'new') d().prepare("UPDATE applications SET status = 'contacted', updated_at = ? WHERE id = ?").run(db.now(), a.id);
    req.flash('Email sent to ' + to + '.');
    res.redirect('/admin/applications/' + a.id + '#history');
  });

  // Logs the WhatsApp reply, then opens WhatsApp with the text ready to send
  router.post('/:id/whatsapp', need('applications.edit'), load, (req, res) => {
    const a = req.app_;
    const body = clean(req.body.body, 5000);
    logActivity('application', a.id, req.user.id, 'reply', { channel: 'whatsapp', body: body || '(opened a chat)' });
    if (a.status === 'new') d().prepare("UPDATE applications SET status = 'contacted', updated_at = ? WHERE id = ?").run(db.now(), a.id);
    res.redirect(util.waLink(a.phone, body));
  });

  router.post('/:id/call', need('applications.edit'), load, (req, res) => {
    const body = clean(req.body.body, 2000);
    logActivity('application', req.app_.id, req.user.id, 'reply', { channel: 'call', body: body || 'Phoned the applicant.' });
    if (req.app_.status === 'new') d().prepare("UPDATE applications SET status = 'contacted', updated_at = ? WHERE id = ?").run(db.now(), req.app_.id);
    req.flash('Call logged.');
    res.redirect('/admin/applications/' + req.app_.id + '#history');
  });

  router.post('/:id/delete', need('applications.delete'), load, (req, res) => {
    d().transaction(() => {
      d().prepare("DELETE FROM activity WHERE entity = 'application' AND entity_id = ?").run(req.app_.id);
      d().prepare('DELETE FROM applications WHERE id = ?').run(req.app_.id);
    })();
    require('../../security').audit(req, 'application.deleted', req.app_.ref + ' ' + req.app_.name);
    req.flash('Application ' + req.app_.ref + ' deleted.');
    res.redirect('/admin/applications');
  });

  return router;
};

module.exports.activityFor = activityFor;
module.exports.logActivity = logActivity;
