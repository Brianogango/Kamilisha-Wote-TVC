'use strict';
/* Student requests and the changes staff make for them: class time, contact details, name, course switch,
   payment plan, deferring to a later intake, withdrawing, and refunds. The same changes can be made from a
   student's page without a request. Every change is checked here, logged on the student and audited. */
const db = require('./db');
const util = require('./util');
const students = require('./students');

const CLASS_TIMES = ['Day classes', 'Evening classes', 'Weekend classes'];
const METHODS = util.paymentMethods || ['M-Pesa', 'Cash', 'Bank'];

/** What a student can ask for. `action` is the change staff make; `fields` are asked in the portal. */
const TYPES = {
  'Change of class time': { action: 'class_time', fields: ['class_time'] },
  'Change my contact details': { action: 'contact', fields: ['phone', 'email'] },
  'Correct my name': { action: 'name', fields: ['name'] },
  'Switch course': { action: 'course', fields: ['course'] },
  'Change payment plan': { action: 'plan', fields: ['plan'] },
  'Defer to a later intake': { action: 'defer', fields: ['intake'] },
  'Refund': { action: 'refund', fields: ['amount', 'refund_phone'] },
  'Withdraw from the course': { action: 'withdraw', fields: [] },
  'Fee statement': { action: 'done', fields: [] },
  'Admission letter': { action: 'done', fields: [] },
  'Introduction letter': { action: 'done', fields: [] },
  'Certificate collection': { action: 'done', fields: [] },
  'Other': { action: 'done', fields: [] },
};

/** The changes staff can make, with who may make them. */
const ACTIONS = {
  class_time: { label: 'Change class time', perm: 'students.edit' },
  contact: { label: 'Change contact details', perm: 'students.edit' },
  name: { label: 'Correct the name', perm: 'students.edit' },
  course: { label: 'Switch course', perm: 'students.edit' },
  plan: { label: 'Change payment plan', perm: 'students.edit' },
  defer: { label: 'Defer to a later intake', perm: 'students.edit' },
  resume: { label: 'Bring back to active', perm: 'students.edit' },
  withdraw: { label: 'Withdraw from the course', perm: 'students.edit' },
  refund: { label: 'Record a refund', perm: 'payments.edit' },
  done: { label: 'Mark as done', perm: null },
};

const typeOf = subject => TYPES[subject] || TYPES.Other;
const money = n => util.money(n, 'KES');
const PHONE = /^\+?[\d\s-]{9,16}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** Reads the extra answers a student gives with a request in the portal. Returns { details } or { error }. */
async function parseDetails(type, b, st) {
  const d = {};
  const t = typeOf(type);
  for (const f of t.fields) {
    if (f === 'class_time') {
      if (!CLASS_TIMES.includes(b.class_time)) return { error: 'Choose the class time you want.' };
      if (b.class_time === st.class_time) return { error: 'That is already your class time.' };
      d.class_time = b.class_time;
    } else if (f === 'phone') {
      const v = util.clean(b.phone, 40);
      if (v && !PHONE.test(v)) return { error: 'Check the new phone number.' };
      if (v) d.phone = v;
    } else if (f === 'email') {
      const v = util.clean(b.email, 190).toLowerCase();
      if (v && !EMAIL.test(v)) return { error: 'Check the new email address.' };
      if (v) d.email = v;
    } else if (f === 'name') {
      const v = util.clean(b.name, 150);
      if (!v || v.length < 3) return { error: 'Type your name as it should be.' };
      d.name = v;
    } else if (f === 'course') {
      const c = await db.one('SELECT name FROM courses WHERE name = ?', util.clean(b.course, 150));
      if (!c) return { error: 'Choose the course you want to move to.' };
      if (c.name === st.course) return { error: 'You are already on that course.' };
      d.course = c.name;
    } else if (f === 'plan') {
      if (!['monthly', 'full'].includes(b.plan)) return { error: 'Choose how you want to pay.' };
      d.plan = b.plan;
    } else if (f === 'intake') {
      const i = await db.one('SELECT name FROM intakes WHERE name = ?', util.clean(b.intake, 120));
      if (i) d.intake = i.name;
    } else if (f === 'amount') {
      const n = util.toInt(String(b.amount || '').replace(/[,\s]/g, ''));
      if (n && n > 0) d.amount = n;
    } else if (f === 'refund_phone') {
      const v = util.clean(b.refund_phone, 40);
      if (v && !PHONE.test(v)) return { error: 'Check the M-Pesa number for the refund.' };
      if (v) d.refund_phone = v;
    }
  }
  if (t.action === 'contact' && !d.phone && !d.email) return { error: 'Give the new phone number or email.' };
  return { details: Object.keys(d).length ? d : null };
}

/** How much course money can still be paid back: verified course payments less earlier refunds.
    The registration fee is never refundable. */
async function refundable(st) {
  const f = await students.feeSummary(st);
  return Math.max(0, f.paid);
}

/** A new course fee when switching: the new course's full fee. Payments already made stay and count towards it. */
async function switchQuote(st, courseName) {
  const c = await db.one('SELECT name, full_fee, monthly_fee FROM courses WHERE name = ?', courseName);
  if (!c) return null;
  const f = await students.feeSummary(st);
  const total = c.full_fee;
  return { course: c.name, total, monthly: c.monthly_fee > 0 ? c.monthly_fee : total ? students.defaultMonthly(total) : null, paid: f.paid, balance: total == null ? null : total - f.paid, oldTotal: st.total_fee };
}

/**
 * Makes one change to a student. `b` is the staff form. Returns { summary } on success or { error }.
 * `q` is the transaction. Nothing is written when an error is returned.
 */
async function apply(q, action, st, b, user, requestId = null) {
  const set = async (sql, ...p) => q.run(`UPDATE students SET ${sql}, updated_at = now() WHERE id = ?`, ...p, st.id);
  switch (action) {
    case 'class_time': {
      const v = util.clean(b.class_time, 80);
      if (!v) return { error: 'Choose the new class time.' };
      if (v === st.class_time) return { error: 'That is already their class time.' };
      await set('class_time = ?', v);
      return { summary: `Class time changed from ${st.class_time || 'not set'} to ${v}.` };
    }
    case 'contact': {
      const phone = util.clean(b.phone, 40);
      const email = util.clean(b.email, 190).toLowerCase();
      if (phone && !PHONE.test(phone)) return { error: 'Check the phone number.' };
      if (email && !EMAIL.test(email)) return { error: 'Check the email address.' };
      if (!phone && !email) return { error: 'Give a phone number or an email.' };
      if (email && await q.one('SELECT 1 FROM students WHERE lower(email) = ? AND id <> ?', email, st.id)) return { error: 'That email is already on another student.' };
      const parts = [];
      if (phone && phone !== st.phone) parts.push(`phone ${st.phone || 'none'} → ${phone}`);
      if (email && email !== (st.email || '')) parts.push(`email ${st.email || 'none'} → ${email}`);
      if (!parts.length) return { error: 'Those are already their contact details.' };
      await set('phone = ?, email = ?', phone || st.phone, email || st.email);
      return { summary: `Contact details changed: ${parts.join(', ')}.` };
    }
    case 'name': {
      const v = util.clean(b.name, 150);
      if (!v || v.length < 3) return { error: 'Type the full name.' };
      if (v === st.name) return { error: 'That is already their name.' };
      if (st.certificate_no) return { error: 'A certificate was already issued in the old name. Ask an administrator to reissue it by hand.' };
      await set('name = ?', v);
      return { summary: `Name corrected from "${st.name}" to "${v}".` };
    }
    case 'course': {
      if (st.certificate_no) return { error: 'This student already has a certificate for ' + st.course + '.' };
      const quote = await switchQuote(st, util.clean(b.course, 150));
      if (!quote) return { error: 'Choose the new course.' };
      if (quote.course === st.course) return { error: 'They are already on that course.' };
      const total = b.total_fee === '' || b.total_fee == null ? quote.total : util.toInt(String(b.total_fee).replace(/[,\s]/g, ''));
      if (total == null || total < 0 || total > 10000000) return { error: 'Give the new course fee.' };
      const monthly = st.payment_plan === 'monthly' ? (quote.monthly && quote.total === total ? quote.monthly : students.defaultMonthly(total)) : st.monthly_fee;
      await set('course = ?, total_fee = ?, monthly_fee = ?', quote.course, total, monthly);
      return { summary: `Switched from ${st.course} to ${quote.course}. Course fee ${st.total_fee == null ? 'not set' : money(st.total_fee)} → ${money(total)}. ${money(quote.paid)} already paid carries over, leaving ${money(Math.max(0, total - quote.paid))} to pay.${total - quote.paid < 0 ? ` They have paid ${money(quote.paid - total)} more than the new fee; record a refund if it is paid back.` : ''}` };
    }
    case 'plan': {
      const plan = b.plan === 'full' ? 'full' : b.plan === 'monthly' ? 'monthly' : null;
      if (!plan) return { error: 'Choose the payment plan.' };
      const monthly = plan === 'monthly' ? (util.toInt(String(b.monthly_fee || '').replace(/[,\s]/g, '')) || st.monthly_fee || (st.total_fee ? students.defaultMonthly(st.total_fee) : null)) : st.monthly_fee;
      if (plan === 'monthly' && !(monthly > 0)) return { error: 'Give the monthly amount.' };
      if (plan === st.payment_plan && monthly === st.monthly_fee) return { error: 'That is already their plan.' };
      await set('payment_plan = ?, monthly_fee = ?', plan, monthly);
      return { summary: plan === 'full' ? 'Payment plan changed to paying in full.' : `Payment plan changed to monthly instalments of ${money(monthly)}.` };
    }
    case 'defer': {
      if (st.status !== 'active' && st.status !== 'deferred') return { error: 'Only an active student can be deferred.' };
      const intake = b.intake ? await q.one('SELECT name, starts_on FROM intakes WHERE name = ?', util.clean(b.intake, 120)) : null;
      if (b.intake && !intake) return { error: 'Choose an intake from the list.' };
      // instalments start again from the new intake
      await set("status = 'deferred', intake = ?, fees_start = COALESCE(?, fees_start)", intake ? intake.name : st.intake, intake ? intake.starts_on : null);
      return { summary: `Deferred${intake ? ' to the ' + intake.name + ' intake' : ''}. Payments made so far are kept.${intake && intake.starts_on ? ' Instalments now start on ' + util.date(intake.starts_on, false) + '.' : ''}` };
    }
    case 'resume': {
      if (st.status === 'active') return { error: 'They are already active.' };
      if (st.status === 'completed') return { error: 'They have completed the course.' };
      await set("status = 'active'");
      return { summary: `Back to active (was ${students.statuses[st.status]}).` };
    }
    case 'withdraw': {
      if (st.status === 'left') return { error: 'They have already left.' };
      if (st.status === 'completed') return { error: 'They have completed the course.' };
      await set("status = 'left'");
      // a student who has left can no longer sign in: the portal checks the status on every page
      const f = await students.feeSummary(st);
      return { summary: `Withdrawn from ${st.course}.${f.paid > 0 ? ` ${money(f.paid)} of course fees was paid; record a refund if any is paid back.` : ''}` };
    }
    case 'refund': {
      const amount = util.toInt(String(b.amount || '').replace(/[,\s]/g, ''));
      const method = METHODS.includes(b.method) ? b.method : null;
      const reference = util.clean(b.reference, 40).toUpperCase() || null;
      const reason = util.clean(b.reason, 500) || null;
      if (!amount || amount <= 0) return { error: 'Give the amount paid back.' };
      if (!method) return { error: 'Choose how it was paid back.' };
      if (method !== 'Cash' && !reference) return { error: 'Give the M-Pesa or bank reference of the money sent back.' };
      if (reference && await q.one('SELECT 1 FROM refunds WHERE upper(reference) = ?', reference)) return { error: 'A refund with that reference is already recorded.' };
      // locks this student's refunds so two staff cannot pay back the same money twice
      await q.query('SELECT pg_advisory_xact_lock(74520264, ?::int)', [st.id]);
      const verified = await q.val("SELECT COALESCE(SUM(amount),0) FROM payments WHERE status = 'verified' AND purpose <> ? AND (student_id = ? OR (application_id IS NOT NULL AND application_id = ?))", util.REGISTRATION, st.id, st.application_id || -1);
      const before = await q.val('SELECT COALESCE(SUM(amount),0) FROM refunds WHERE student_id = ?', st.id);
      const max = Math.max(0, Number(verified) - Number(before));
      if (amount > max) return { error: `Only ${money(max)} of course fees can be paid back. The registration fee is not refundable.` };
      await q.run('INSERT INTO refunds (student_id, amount, method, reference, reason, request_id, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)', st.id, amount, method, reference, reason, requestId, user.id);
      return { summary: `Refund of ${money(amount)} paid back by ${method}${reference ? ' (' + reference + ')' : ''}.${reason ? ' ' + reason : ''}`, audit: 'refund.recorded' };
    }
    case 'done':
      return { summary: util.clean(b.note, 1000) || 'Done.' };
    default:
      return { error: 'Choose what to change.' };
  }
}

module.exports = { TYPES, ACTIONS, CLASS_TIMES, typeOf, parseDetails, refundable, switchQuote, apply };

/** Emails the student what happened to their request, using the "Request done" or "Request declined" template.
    Returns null when sent, or the reason it was not. */
async function tellStudent(st, msg, decision, outcome) {
  const mail = require('./mail');
  const settings = require('./settings');
  if (!st.email) return 'This student has no email.';
  if (!mail.mailReady()) return 'Email is not set up on the server yet.';
  const s = await settings.all();
  const vars = util.templateVars(s, { ...st, request: msg.subject || 'your request', outcome });
  const t = await db.one('SELECT subject, body FROM templates WHERE name = ?', decision === 'done' ? 'Request done' : 'Request declined');
  const subject = util.fillTemplate(t ? t.subject : 'Your request: {request}', vars);
  const body = util.fillTemplate(t ? t.body : 'Hello {first_name},\n\n{outcome}\n\n{short_name}, {phone}', vars);
  return mail.send({ to: st.email, subject, text: body });
}

module.exports.tellStudent = tellStudent;
