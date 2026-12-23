'use strict';
const express = require('express');
const db = require('../../db');
const util = require('../../util');

const { statuses, clean, toInt } = util;
const { logActivity } = require('./applications');

module.exports = function (need) {
  const router = express.Router();

  function filters(q) {
    const where = [];
    const params = [];
    if (statuses.payments[q.status]) { where.push('p.status = ?'); params.push(q.status); }
    if (q.from) { where.push('p.created_at >= ?'); params.push(new Date(q.from + 'T00:00:00+03:00').toISOString()); }
    if (q.to) { where.push('p.created_at < ?'); params.push(new Date(new Date(q.to + 'T00:00:00+03:00').getTime() + 86400000).toISOString()); }
    if (q.q) { const l = '%' + q.q + '%'; where.push('(LOWER(p.name) LIKE LOWER(?) OR LOWER(p.phone) LIKE LOWER(?) OR LOWER(p.reference) LIKE LOWER(?))'); params.push(l, l, l); }
    return { sql: where.length ? 'WHERE ' + where.join(' AND ') : '', params };
  }
  const validDate = v => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !isNaN(new Date(v)) ? v : '');

  router.get('/', async (req, res) => {
    const q = { status: clean(req.query.status, 20), q: clean(req.query.q, 100), from: validDate(req.query.from), to: validDate(req.query.to) };
    const f = filters(q);
    const base = `FROM payments p LEFT JOIN applications a ON a.id = p.application_id LEFT JOIN users u ON u.id = p.verified_by ${f.sql}`;
    if (req.query.export === 'csv') {
      const rows = await db.all(`SELECT p.*, a.ref AS app_ref, u.name AS verifier ${base} ORDER BY p.id DESC`, ...f.params);
      await require('../../security').audit(req, 'export', 'payments CSV');
      res.set('Content-Type', 'text/csv; charset=utf-8');
      res.set('Content-Disposition', 'attachment; filename="payments.csv"');
      return res.send(util.csv(rows.map(r => [util.date(r.created_at), r.name, r.phone, r.course, r.purpose, r.amount, r.method, r.reference, statuses.payments[r.status], r.verifier, util.date(r.verified_at), r.app_ref, r.note]),
        ['Date', 'Name', 'Phone', 'Course', 'For', 'Amount', 'Method', 'Reference', 'Status', 'Checked by', 'Checked on', 'Application', 'Note']));
    }
    const total = await db.val(`SELECT COUNT(*) n ${base}`, ...f.params);
    const sum = await db.val(`SELECT COALESCE(SUM(p.amount),0) n ${base}`, ...f.params);
    const pg = util.paginate(total, req.query.page);
    const rows = await db.all(`SELECT p.*, a.ref AS app_ref, u.name AS verifier, (SELECT admission_no FROM students WHERE id = p.student_id) AS admission_no ${base} ORDER BY p.id DESC LIMIT ? OFFSET ?`, ...f.params, pg.per, pg.offset);
    const courses = (await db.all('SELECT name FROM courses ORDER BY sort_order, name')).map(c => c.name);
    const tally = Object.fromEntries((await db.all('SELECT status, COUNT(*) n, COALESCE(SUM(amount),0) amount FROM payments GROUP BY status')).map(r => [r.status, r]));
    const month = util.nairobiStart('month');
    const monthSum = await db.val("SELECT COALESCE(SUM(amount),0) FROM payments WHERE status = 'verified' AND COALESCE(verified_at, created_at) >= ?", month);
    const monthCount = await db.val("SELECT COUNT(*) FROM payments WHERE status = 'verified' AND COALESCE(verified_at, created_at) >= ?", month);
    res.render('payments', { title: 'Payments', active: 'payments', rows, pg, q, sum, courses, tally, monthSum, monthCount, purposes: util.paymentPurposes, methods: util.paymentMethods });
  });

  // Record a payment by hand, for example cash at the office or an M-Pesa payment seen on the statement
  router.post('/new', need('payments.edit'), async (req, res) => {
    const b = req.body;
    const student = toInt(b.student_id) ? (await db.one('SELECT * FROM students WHERE id = ?', toInt(b.student_id))) : null;
    const appId = toInt(b.application_id) || (student && student.application_id);
    const app = appId ? (await db.one('SELECT * FROM applications WHERE id = ?', appId)) : null;
    const stu = student || (app ? (await db.one('SELECT * FROM students WHERE application_id = ?', app.id)) : null);
    const who = stu || app;
    const name = clean(b.name, 150) || (who && who.name);
    const amount = toInt(b.amount);
    const back = student ? '/admin/students/' + student.id : app ? '/admin/applications/' + app.id : '/admin/payments';
    if (!name || !amount) { req.flash('Give a name and an amount.', 'warn'); return res.redirect(back); }
    const method = util.paymentMethods.includes(b.method) ? b.method : 'M-Pesa';
    const reference = clean(b.reference, 30).toUpperCase().replace(/\s+/g, '');
    if (reference && (await db.one("SELECT 1 FROM payments WHERE upper(reference) = ? AND status <> 'rejected'", reference))) {
      req.flash('A payment with reference ' + reference + ' is already recorded.', 'warn');
      return res.redirect(back);
    }
    const t = db.now();
    await db.run(`INSERT INTO payments (name, phone, course, purpose, amount, reference, method, status, application_id, student_id, verified_by, verified_at, note, source, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'verified', ?, ?, ?, ?, ?, 'staff', ?)`, name, clean(b.phone, 40) || (who && who.phone) || '', clean(b.course, 150) || (who && who.course) || '', util.paymentPurposes.includes(b.purpose) ? b.purpose : 'Other',
        amount, reference || null, method, app ? app.id : null, stu ? stu.id : null, req.user.id, t, clean(b.note, 255) || null, t);
    if (stu) await logActivity('student', stu.id, req.user.id, 'payment', { body: `${method} payment recorded: ${util.money(amount)}${reference ? ' (' + reference + ')' : ''}` });
    if (app) await logActivity('application', app.id, req.user.id, 'payment', { body: `${method} payment recorded: ${util.money(amount)}${reference ? ' (' + reference + ')' : ''}` });
    await require('../../security').audit(req, 'payment.recorded', `${method} ${reference || ''} ${amount} for ${name}`);
    req.flash('Payment of ' + util.money(amount) + ' recorded.');
    await suggestEnrol(req, app && !stu ? app.id : null);
    res.redirect(back);
  });

  /** Once the registration fee is in, the next step is enrolment, which gives the admission number. */
  async function suggestEnrol(req, applicationId) {
    if (!applicationId) return;
    const a = await db.one('SELECT id, name, course FROM applications WHERE id = ?', applicationId);
    if (!a || (await db.one('SELECT 1 FROM students WHERE application_id = ?', a.id))) return;
    if (await require('../../students').registrationPaid({ application_id: a.id, course: a.course })) {
      req.flash(`${a.name}'s registration fee is verified. Next, open their application and enrol them to give them an admission number.`, 'info');
    }
  }

  async function load(req, res, next) {
    const p = await db.one('SELECT * FROM payments WHERE id = ?', toInt(req.params.id));
    if (!p) return res.status(404).render('error', { title: 'Not found', message: 'That payment does not exist.' });
    req.pay = p;
    next();
  }

  router.get('/:id', load, async (req, res) => {
    const p = req.pay;
    const app = p.application_id ? (await db.one('SELECT id, ref, name, course FROM applications WHERE id = ?', p.application_id)) : null;
    const student = p.student_id ? (await db.one('SELECT id, admission_no, name FROM students WHERE id = ?', p.student_id)) : null;
    const matches = await db.all("SELECT id, ref, name, phone, course FROM applications WHERE REGEXP_REPLACE(phone, '[[:space:]]', '') = REGEXP_REPLACE(?, '[[:space:]]', '') OR LOWER(name) LIKE LOWER(?) ORDER BY id DESC LIMIT 8", p.phone || '-', p.name);
    const verifier = p.verified_by ? (await db.one('SELECT name FROM users WHERE id = ?', p.verified_by)) : null;
    res.render('payment', { title: 'Payment ' + (p.reference || '#' + p.id), active: 'payments', p, app, student, matches, verifier });
  });

  // A printable receipt, only for payments that were checked
  router.get('/:id/receipt', load, async (req, res) => {
    const p = req.pay;
    if (p.status !== 'verified') { req.flash('Receipts are only for verified payments.', 'warn'); return res.redirect('/admin/payments/' + p.id); }
    const student = p.student_id ? await db.one('SELECT * FROM students WHERE id = ?', p.student_id) : null;
    const fees = student ? await require('../../students').feeSummary(student) : null;
    const verifier = p.verified_by ? (await db.one('SELECT name FROM users WHERE id = ?', p.verified_by)) : null;
    res.render('receipt', { title: 'Receipt ' + require('../../util').receiptNo(p), active: 'payments', p, student, fees, verifier, back: '/admin/payments/' + p.id });
  });

  router.post('/:id/status', need('payments.edit'), load, async (req, res) => {
    const p = req.pay;
    const status = statuses.payments[req.body.status] ? req.body.status : p.status;
    const appId = toInt(req.body.application_id);
    const app = appId ? (await db.one('SELECT id FROM applications WHERE id = ?', appId)) : null;
    const amount = toInt(req.body.amount) || p.amount;
    const linkId = 'application_id' in req.body ? (app ? app.id : null) : p.application_id;
    const note = 'note' in req.body ? clean(req.body.note, 255) || null : p.note;
    const linkedStudent = linkId ? (await db.one('SELECT id FROM students WHERE application_id = ?', linkId)) : null;
    const studentId = linkedStudent ? linkedStudent.id : (linkId ? null : p.student_id);
    try {
      await db.run('UPDATE payments SET status = ?, amount = ?, application_id = ?, student_id = ?, note = ?, verified_by = ?, verified_at = ? WHERE id = ?',
        status, amount, linkId, studentId, note, status === 'pending' ? null : req.user.id, status === 'pending' ? null : db.now(), p.id);
    } catch (e) {
      if (!db.isDuplicate(e)) throw e;
      req.flash(`Another payment with code ${p.reference} is already recorded, so this one cannot count as well. Mark one of them "not found".`, 'error');
      return res.redirect('/admin/payments/' + p.id);
    }
    const linked = linkId;
    if (linked && status !== p.status) await logActivity('application', linked, req.user.id, 'payment', { body: `Payment ${p.reference || ''} ${util.money(amount)}: ${statuses.payments[status]}` });
    if (status !== p.status) await require('../../security').audit(req, 'payment.' + status, `${p.reference || '#' + p.id} ${amount}`);
    req.flash('Payment marked ' + statuses.payments[status].toLowerCase() + '.');
    if (status === 'verified' && !studentId) await suggestEnrol(req, linkId);
    res.redirect(req.body.back === 'list' ? '/admin/payments?status=pending' : '/admin/payments/' + p.id);
  });

  return router;
};
