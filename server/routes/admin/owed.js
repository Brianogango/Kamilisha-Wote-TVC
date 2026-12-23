'use strict';
/* Fees owed: every active student with money due now or soon, worked out from the plan saved on their record,
   with reminders by email (one or all) or WhatsApp. */
const express = require('express');
const db = require('../../db');
const util = require('../../util');
const mail = require('../../mail');
const settings = require('../../settings');
const students = require('../../students');
const security = require('../../security');
const { logActivity } = require('./applications');

const REMIND_GAP_DAYS = 3; // the "email everyone" button skips students reminded in the last three days

/** Active students with a fee, each with their plan, sorted by what is due now. */
async function owedList() {
  const rows = await db.all(`SELECT s.*, (SELECT COALESCE(SUM(p.amount),0) FROM payments p WHERE p.status = 'verified' AND p.purpose <> ?
      AND (p.student_id = s.id OR (p.application_id IS NOT NULL AND p.application_id = s.application_id)))
      - (SELECT COALESCE(SUM(r.amount),0) FROM refunds r WHERE r.student_id = s.id) AS paid
    FROM students s WHERE s.status = 'active' AND s.total_fee IS NOT NULL ORDER BY s.name`, util.REGISTRATION);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Nairobi' }).format(new Date());
  const soon = new Date(Date.parse(today) + 7 * 86400000).toISOString().slice(0, 10);
  return rows.map(r => {
    const plan = students.feePlan(r, Number(r.paid));
    const daysLate = plan && plan.dueNow && plan.next ? Math.max(0, Math.round((Date.parse(today) - Date.parse(plan.next.date)) / 86400000)) : 0;
    return { ...r, plan, daysLate, dueSoon: !!(plan && !plan.dueNow && plan.next && plan.next.date <= soon) };
  }).filter(r => r.plan && (r.plan.dueNow > 0 || r.dueSoon))
    .sort((a, b) => b.daysLate - a.daysLate || b.plan.dueNow - a.plan.dueNow);
}

/** The reminder for one student, from the "Fee reminder" template. */
async function reminder(st, plan) {
  const s = await settings.all();
  const course = await db.one('SELECT * FROM courses WHERE name = ?', st.course);
  const amount = plan.dueNow || (plan.next ? plan.next.amount : 0);
  const date = plan.next ? util.date(plan.next.date, false) : '';
  const vars = util.templateVars(s, { ...st, amount_due: util.money(amount, s.currency), due_date: date, due_date_text: plan.dueNow ? (date ? ' (it was due on ' + date + ')' : '') : ' on ' + date }, course);
  const t = await db.one("SELECT subject, body FROM templates WHERE name = 'Fee reminder'");
  const subject = util.fillTemplate(t ? t.subject : 'Fee reminder: {amount_due} due', vars);
  const body = util.fillTemplate(t ? t.body : 'Hello {first_name},\n\n{amount_due} of your fee is due{due_date_text}.\n\n{payment_details}\n\n{short_name}, {phone}', vars);
  return { subject, body, amount };
}

async function remindByEmail(req, st, plan) {
  if (!st.email) return 'no email';
  const m = await reminder(st, plan);
  const err = await mail.send({ to: st.email, subject: m.subject, text: m.body });
  if (err) return err;
  await db.run('UPDATE students SET last_reminded_at = NOW(3) WHERE id = ?', st.id);
  await logActivity('student', st.id, req.user.id, 'reply', { channel: 'email', subject: m.subject, body: m.body });
  return null;
}

module.exports = need => {
  const router = express.Router();

  router.get('/', async (req, res) => {
    const all = await owedList();
    const show = req.query.show === 'soon' ? 'soon' : req.query.show === 'all' ? 'all' : 'due';
    const rows = all.filter(r => (show === 'due' ? r.plan.dueNow > 0 : show === 'soon' ? r.dueSoon : true));
    if (req.query.export === 'csv') {
      await security.audit(req, 'export', 'fees owed CSV');
      res.set('Content-Type', 'text/csv; charset=utf-8');
      res.set('Content-Disposition', 'attachment; filename="fees-owed.csv"');
      return res.send(util.csv(rows.map(r => [r.admission_no, r.name, r.phone, r.email, r.course, r.payment_plan === 'full' ? 'In full' : 'Monthly', r.plan.dueNow, r.plan.next ? r.plan.next.date : '', r.daysLate, r.plan.balance]),
        ['Admission number', 'Name', 'Phone', 'Email', 'Course', 'Plan', 'Due now', 'Due date', 'Days late', 'Balance']));
    }
    const totals = {
      due: all.filter(r => r.plan.dueNow > 0).reduce((n, r) => n + r.plan.dueNow, 0),
      dueCount: all.filter(r => r.plan.dueNow > 0).length,
      late30: all.filter(r => r.daysLate > 30).length,
      soon: all.filter(r => r.dueSoon).reduce((n, r) => n + r.plan.next.amount, 0),
      soonCount: all.filter(r => r.dueSoon).length,
    };
    const s = res.locals.s;
    const wa = r => util.waLink(r.phone, `Hello ${util.firstName(r.name)}, this is ${s.short_name}. ${util.money(r.plan.dueNow || r.plan.next.amount, s.currency)} of your ${r.course} fee is ${r.plan.dueNow ? 'due now' : 'due on ' + util.date(r.plan.next.date, false)}. Pay by M-Pesa Paybill ${s.paybill || ''}, account: ${/admission/i.test(s.account_format) ? r.admission_no : r.name}. Thank you.`);
    res.render('owed', { title: 'Fees owed', active: 'owed', rows, show, totals, wa, mailReady: mail.mailReady(), gap: REMIND_GAP_DAYS });
  });

  // Email one student
  router.post('/:id/remind', need('payments.edit'), async (req, res) => {
    const st = await db.one("SELECT s.* FROM students s WHERE s.id = ? AND s.status = 'active'", util.toInt(req.params.id));
    const row = st && (await owedList()).find(r => r.id === st.id);
    if (!row) { req.flash('Nothing is owed by that student right now.', 'warn'); return res.redirect('/admin/owed'); }
    if (!mail.mailReady()) { req.flash('Email is not set up on the server yet. Use WhatsApp instead.', 'warn'); return res.redirect('/admin/owed'); }
    const err = await remindByEmail(req, row, row.plan);
    req.flash(err ? `The reminder to ${row.name} did not go: ${err}.` : `Reminder emailed to ${row.name}.`, err ? 'warn' : 'ok');
    res.redirect('/admin/owed' + (req.body.show ? '?show=' + encodeURIComponent(req.body.show) : ''));
  });

  // Email everyone with money due now, skipping anyone reminded in the last few days
  router.post('/remind-all', need('payments.edit'), async (req, res) => {
    if (!mail.mailReady()) { req.flash('Email is not set up on the server yet.', 'warn'); return res.redirect('/admin/owed'); }
    const cutoff = Date.now() - REMIND_GAP_DAYS * 86400000;
    const due = (await owedList()).filter(r => r.plan.dueNow > 0);
    let sent = 0, skipped = 0, failed = 0;
    for (const r of due) {
      if (!r.email || (r.last_reminded_at && Date.parse(r.last_reminded_at) > cutoff)) { skipped++; continue; }
      (await remindByEmail(req, r, r.plan)) ? failed++ : sent++;
    }
    await security.audit(req, 'fees.reminders', `${sent} emailed, ${skipped} skipped, ${failed} failed`);
    req.flash(`${sent} reminder${sent === 1 ? '' : 's'} emailed.${skipped ? ` ${skipped} skipped (no email, or reminded in the last ${REMIND_GAP_DAYS} days).` : ''}${failed ? ` ${failed} did not go.` : ''}`, failed ? 'warn' : 'ok');
    res.redirect('/admin/owed');
  });

  return router;
};
module.exports.owedList = owedList;
