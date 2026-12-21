'use strict';
const express = require('express');
const db = require('../../db');
const util = require('../../util');

const { statuses, clean, toInt } = util;

module.exports = function (need) {
  const router = express.Router();
  const d = () => db.get();

  function filters(q) {
    const where = [];
    const params = [];
    if (statuses.payments[q.status]) { where.push('p.status = ?'); params.push(q.status); }
    if (q.from) { where.push('p.created_at >= ?'); params.push(new Date(q.from + 'T00:00:00+03:00').toISOString()); }
    if (q.to) { where.push('p.created_at < ?'); params.push(new Date(new Date(q.to + 'T00:00:00+03:00').getTime() + 86400000).toISOString()); }
    if (q.q) { const l = '%' + q.q + '%'; where.push('(p.name LIKE ? OR p.phone LIKE ? OR p.reference LIKE ?)'); params.push(l, l, l); }
    return { sql: where.length ? 'WHERE ' + where.join(' AND ') : '', params };
  }
  const validDate = v => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? v : '');

  router.get('/', (req, res) => {
    const q = { status: clean(req.query.status, 20), q: clean(req.query.q, 100), from: validDate(req.query.from), to: validDate(req.query.to) };
    const f = filters(q);
    const base = `FROM payments p LEFT JOIN applications a ON a.id = p.application_id LEFT JOIN users u ON u.id = p.verified_by ${f.sql}`;
    if (req.query.export === 'csv') {
      const rows = d().prepare(`SELECT p.*, a.ref AS app_ref, u.name AS verifier ${base} ORDER BY p.id DESC`).all(...f.params);
      require('../../security').audit(req, 'export', 'payments CSV');
      res.set('Content-Type', 'text/csv; charset=utf-8');
      res.set('Content-Disposition', 'attachment; filename="payments.csv"');
      return res.send(util.csv(rows.map(r => [util.date(r.created_at), r.name, r.phone, r.course, r.purpose, r.amount, r.method, r.reference, statuses.payments[r.status], r.verifier, util.date(r.verified_at), r.app_ref, r.note]),
        ['Date', 'Name', 'Phone', 'Course', 'For', 'Amount', 'Method', 'Reference', 'Status', 'Checked by', 'Checked on', 'Application', 'Note']));
    }
    const total = d().prepare(`SELECT COUNT(*) n ${base}`).get(...f.params).n;
    const sum = d().prepare(`SELECT COALESCE(SUM(p.amount),0) n ${base}`).get(...f.params).n;
    const pg = util.paginate(total, req.query.page);
    const rows = d().prepare(`SELECT p.*, a.ref AS app_ref, u.name AS verifier, (SELECT admission_no FROM students WHERE id = p.student_id) AS admission_no ${base} ORDER BY p.id DESC LIMIT ? OFFSET ?`).all(...f.params, pg.per, pg.offset);
    const courses = d().prepare('SELECT name FROM courses ORDER BY sort_order, name').all().map(c => c.name);
    res.render('payments', { title: 'Payments', active: 'payments', rows, pg, q, sum, courses, purposes: util.paymentPurposes, methods: util.paymentMethods });
  });

  // Record a payment by hand, for example cash at the office or an M-Pesa payment seen on the statement
  router.post('/new', need('payments.edit'), (req, res) => {
    const b = req.body;
    const student = toInt(b.student_id) ? d().prepare('SELECT * FROM students WHERE id = ?').get(toInt(b.student_id)) : null;
    const appId = toInt(b.application_id) || (student && student.application_id);
    const app = appId ? d().prepare('SELECT * FROM applications WHERE id = ?').get(appId) : null;
    const stu = student || (app ? d().prepare('SELECT * FROM students WHERE application_id = ?').get(app.id) : null);
    const who = stu || app;
    const name = clean(b.name, 150) || (who && who.name);
    const amount = toInt(b.amount);
    const back = student ? '/admin/students/' + student.id : app ? '/admin/applications/' + app.id : '/admin/payments';
    if (!name || !amount) { req.flash('Give a name and an amount.', 'warn'); return res.redirect(back); }
    const method = util.paymentMethods.includes(b.method) ? b.method : 'M-Pesa';
    const reference = clean(b.reference, 30).toUpperCase().replace(/\s+/g, '');
    if (reference && d().prepare("SELECT 1 FROM payments WHERE reference = ? AND status != 'rejected'").get(reference)) {
      req.flash('A payment with reference ' + reference + ' is already recorded.', 'warn');
      return res.redirect(back);
    }
    const t = db.now();
    d().prepare(`INSERT INTO payments (name, phone, course, purpose, amount, reference, method, status, application_id, student_id, verified_by, verified_at, note, source, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'verified', ?, ?, ?, ?, ?, 'staff', ?)`)
      .run(name, clean(b.phone, 40) || (who && who.phone) || '', clean(b.course, 150) || (who && who.course) || '', util.paymentPurposes.includes(b.purpose) ? b.purpose : 'Other',
        amount, reference || null, method, app ? app.id : null, stu ? stu.id : null, req.user.id, t, clean(b.note, 255) || null, t);
    if (stu) require('./applications').logActivity('student', stu.id, req.user.id, 'payment', { body: `${method} payment recorded: ${util.money(amount)}${reference ? ' (' + reference + ')' : ''}` });
    if (app) require('./applications').logActivity('application', app.id, req.user.id, 'payment', { body: `${method} payment recorded: ${util.money(amount)}${reference ? ' (' + reference + ')' : ''}` });
    require('../../security').audit(req, 'payment.recorded', `${method} ${reference || ''} ${amount} for ${name}`);
    req.flash('Payment of ' + util.money(amount) + ' recorded.');
    res.redirect(back);
  });

  function load(req, res, next) {
    const p = d().prepare('SELECT * FROM payments WHERE id = ?').get(toInt(req.params.id));
    if (!p) return res.status(404).render('error', { title: 'Not found', message: 'That payment does not exist.' });
    req.pay = p;
    next();
  }

  router.get('/:id', load, (req, res) => {
    const p = req.pay;
    const app = p.application_id ? d().prepare('SELECT id, ref, name, course FROM applications WHERE id = ?').get(p.application_id) : null;
    const student = p.student_id ? d().prepare('SELECT id, admission_no, name FROM students WHERE id = ?').get(p.student_id) : null;
    const matches = d().prepare("SELECT id, ref, name, phone, course FROM applications WHERE REPLACE(phone, ' ', '') = REPLACE(?, ' ', '') OR name LIKE ? ORDER BY id DESC LIMIT 8").all(p.phone || '-', p.name);
    const verifier = p.verified_by ? d().prepare('SELECT name FROM users WHERE id = ?').get(p.verified_by) : null;
    res.render('payment', { title: 'Payment ' + (p.reference || '#' + p.id), active: 'payments', p, app, student, matches, verifier });
  });

  router.post('/:id/status', need('payments.edit'), load, (req, res) => {
    const p = req.pay;
    const status = statuses.payments[req.body.status] ? req.body.status : p.status;
    const appId = toInt(req.body.application_id);
    const app = appId ? d().prepare('SELECT id FROM applications WHERE id = ?').get(appId) : null;
    const amount = toInt(req.body.amount) || p.amount;
    const linkId = 'application_id' in req.body ? (app ? app.id : null) : p.application_id;
    const note = 'note' in req.body ? clean(req.body.note, 255) || null : p.note;
    const linkedStudent = linkId ? d().prepare('SELECT id FROM students WHERE application_id = ?').get(linkId) : null;
    const studentId = linkedStudent ? linkedStudent.id : (linkId ? null : p.student_id);
    d().prepare('UPDATE payments SET status = ?, amount = ?, application_id = ?, student_id = ?, note = ?, verified_by = ?, verified_at = ? WHERE id = ?')
      .run(status, amount, linkId, studentId, note, status === 'pending' ? null : req.user.id, status === 'pending' ? null : db.now(), p.id);
    const linked = linkId;
    if (linked && status !== p.status) require('./applications').logActivity('application', linked, req.user.id, 'payment', { body: `Payment ${p.reference || ''} ${util.money(amount)}: ${statuses.payments[status]}` });
    if (status !== p.status) require('../../security').audit(req, 'payment.' + status, `${p.reference || '#' + p.id} ${amount}`);
    req.flash('Payment marked ' + statuses.payments[status].toLowerCase() + '.');
    res.redirect(req.body.back === 'list' ? '/admin/payments?status=pending' : '/admin/payments/' + p.id);
  });

  return router;
};
