'use strict';
/* Students: made from an admitted application. They get a portal account through an invite link. */
const db = require('./db');
const settings = require('./settings');
const config = require('./config');
const auth = require('./auth');
const mail = require('./mail');
const util = require('./util');

const statuses = require('./util').dict({ active: 'Active', deferred: 'Deferred', completed: 'Completed', suspended: 'Suspended', left: 'Left' });
const canSignIn = s => s && ['active', 'deferred', 'completed'].includes(s.status);
const INVITE_DAYS = 7;
const REGISTRATION = util.REGISTRATION;

/** Next free number like KW/2026/0001. Pass the transaction so the check and the insert see the same data. */
async function nextAdmissionNo(q = db) {
  const year = new Date().getFullYear();
  const prefix = (await settings.get('admission_prefix') || 'KW').replace(/[^A-Za-z0-9]/g, '').toUpperCase() || 'KW';
  const like = `${prefix}/${year}/%`;
  const last = await q.one('SELECT admission_no FROM students WHERE upper(admission_no) LIKE ? ORDER BY id DESC LIMIT 1', like);
  let n = last ? parseInt(last.admission_no.split('/').pop(), 10) + 1 : 1;
  let no;
  do { no = `${prefix}/${year}/${String(n++).padStart(4, '0')}`; } while (await q.one('SELECT 1 FROM students WHERE upper(admission_no) = ?', no));
  return no;
}

/** Payments that belong to a student: linked directly or through their application. */
function payments(student) {
  return db.all('SELECT * FROM payments WHERE student_id = ? OR (application_id IS NOT NULL AND application_id = ?) ORDER BY created_at DESC, id DESC',
    student.id, student.application_id || -1);
}

/** The registration fee is paid with the application. It is not part of the course fee, so it never
    reduces the balance. Its own payment is reported separately. */
const isRegistration = p => p.purpose === REGISTRATION;

/* ---------- What a student owes and when ---------- */
const DEFAULT_INSTALMENTS = 3; // 12-week courses: three monthly instalments when the course has no monthly fee set

const todayNairobi = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Nairobi', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

/** Adds whole months to a YYYY-MM-DD date, keeping to the last day of shorter months. */
function addMonths(ymd, n) {
  const [y, m, d] = ymd.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(d, last))).toISOString().slice(0, 10);
}

/** The monthly amount when none was agreed: the course fee split into three, rounded up to the next 100. */
const defaultMonthly = total => Math.max(100, Math.ceil(total / DEFAULT_INSTALMENTS / 100) * 100);

/**
 * The fee plan for a student, from the fee, plan and start date saved on their own record.
 * Course fee changes after enrolment never reach here. Returns null when no fee is set.
 *   dueNow: what should have been paid by today and is not yet
 *   next:   the next instalment that is not fully paid ({ number, of, date, amount })
 */
function feePlan(student, paid, today = todayNairobi()) {
  const total = student.total_fee;
  if (total == null) return null;
  const start = student.fees_start || String(student.created_at || today).slice(0, 10);
  const balance = Math.max(0, total - paid);
  if (student.payment_plan === 'full' || total === 0) {
    return { plan: 'full', total, balance, items: [], dueNow: start <= today ? balance : 0, next: balance ? { number: 1, of: 1, date: start, amount: balance } : null };
  }
  const monthly = student.monthly_fee || defaultMonthly(total);
  const count = Math.ceil(total / monthly);
  let cum = 0;
  const items = [];
  for (let i = 0; i < count; i++) {
    const amount = Math.min(monthly, total - i * monthly);
    cum += amount;
    const date = addMonths(start, i);
    const covered = Math.max(0, Math.min(amount, paid - (cum - amount)));
    items.push({ number: i + 1, date, amount, covered, owed: amount - covered, status: covered >= amount ? 'paid' : date < today ? 'overdue' : date === today ? 'due' : covered ? 'part' : 'upcoming' });
  }
  const dueNow = Math.max(0, items.filter(x => x.date <= today).reduce((n, x) => n + x.amount, 0) - paid);
  const open = items.find(x => x.owed > 0);
  return { plan: 'monthly', total, balance, monthly, items, dueNow, next: open ? { number: open.number, of: count, date: open.date, amount: open.owed } : null };
}

async function feeSummary(student) {
  const list = await payments(student);
  const course = list.filter(p => !isRegistration(p));
  const sum = (rows, status) => rows.filter(p => p.status === status).reduce((n, p) => n + p.amount, 0);
  const refunds = await db.all('SELECT * FROM refunds WHERE student_id = ? ORDER BY created_at DESC, id DESC', student.id);
  const refunded = refunds.reduce((n, r) => n + r.amount, 0);
  // money paid back comes off what was paid, so the balance and the plan stay true
  const paid = sum(course, 'verified') - refunded;
  const pending = sum(course, 'pending');
  const reg = list.filter(isRegistration);
  const registration = { paid: sum(reg, 'verified'), pending: sum(reg, 'pending'), verified: reg.some(p => p.status === 'verified') };
  const total = student.total_fee;
  return { list, paid, pending, total, balance: total == null ? null : total - paid, registration, plan: feePlan(student, paid), refunds, refunded };
}

/** True when a verified payment marked "Registration fee" is on file. Course fee payments never count,
    because the registration fee is a separate, non-refundable payment made with the application. */
async function registrationPaid({ application_id, student_id }) {
  return !!(await db.one("SELECT 1 FROM payments WHERE status = 'verified' AND purpose = ? AND (application_id = ? OR student_id = ?) LIMIT 1",
    REGISTRATION, application_id || -1, student_id || -1));
}

async function enrolFromApplication(app, userId) {
  const existing = await db.one('SELECT * FROM students WHERE application_id = ?', app.id);
  if (existing) return existing;
  // the total is the course fee only: the registration fee was paid with the application and is not part of it
  const course = await db.one('SELECT full_fee, monthly_fee FROM courses WHERE name = ?', app.course);
  const total = course && course.full_fee != null ? course.full_fee : null;
  // the plan, the monthly amount and the start date are copied now, so later fee changes leave this student alone
  const plan = /full/i.test(app.payment_plan || '') ? 'full' : 'monthly';
  const monthly = course && course.monthly_fee > 0 ? course.monthly_fee : total ? defaultMonthly(total) : null;
  const intakeRow = app.intake ? await db.one('SELECT starts_on FROM intakes WHERE name = ?', app.intake) : null;
  const start = (intakeRow && intakeRow.starts_on) || todayNairobi();
  const id = await db.tx(async q => {
    // one enrolment at a time, so two staff clicking at once cannot get the same admission number
    await q.query('SELECT pg_advisory_xact_lock(74520262)');
    const again = await q.one('SELECT id FROM students WHERE application_id = ?', app.id);
    if (again) return again.id;
    const no = await nextAdmissionNo(q);
    // a second email on another student would break the unique rule, so only keep it when it is free
    const email = app.email && !(await q.one('SELECT 1 FROM students WHERE lower(email) = lower(?)', app.email)) ? app.email : null;
    // the consent given on the application carries over to the student record
    const sid = await q.insert(`INSERT INTO students (admission_no, application_id, name, phone, email, id_number, course, intake, class_time, total_fee, status, consent_at, consent_version,
      payment_plan, monthly_fee, fees_start)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?)`,
    no, app.id, app.name, app.phone, email, app.id_number || null, app.course, app.intake || null, app.class_time || null, total, app.consent_at || null, app.consent_version || null,
    plan, monthly, start);
    await q.run('UPDATE documents SET student_id = ? WHERE application_id = ?', sid, app.id);
    await q.run("UPDATE applications SET status = 'enrolled', updated_at = now() WHERE id = ?", app.id);
    await q.run('UPDATE payments SET student_id = ? WHERE application_id = ?', sid, app.id);
    await q.run('INSERT INTO activity (entity, entity_id, user_id, kind, body) VALUES (?, ?, ?, ?, ?)',
      'application', app.id, userId, 'status', 'Enrolled as student ' + no + (app.email && !email ? '. The email is already on another student, so it was left off.' : ''));
    return sid;
  });
  return db.one('SELECT * FROM students WHERE id = ?', id);
}

/** The "Admission confirmed" message for a student, filled in. Falls back to a plain text if the template was removed. */
async function admissionMessage(st, req = null) {
  const set = await settings.all();
  const course = await db.one('SELECT * FROM courses WHERE name = ?', st.course);
  const vars = util.templateVars(set, st, course);
  const t = await db.one("SELECT subject, body FROM templates WHERE name = 'Admission confirmed'");
  const subject = util.fillTemplate(t ? t.subject : 'Your admission number is {admission_no}', vars);
  let body = util.fillTemplate(t ? t.body : 'Hello {first_name},\n\nWelcome to {school}. Your admission number is {admission_no}.\n\n{short_name}, {phone}', vars);
  if (!body.includes(st.admission_no)) body = `Your admission number is ${st.admission_no}.\n\n` + body;
  // a short version that fits in two SMS, opened in the phone's own messaging app
  const sms = `${set.short_name}: Welcome ${util.firstName(st.name)}. Your admission number is ${st.admission_no}. Use it when paying fees and to sign in to the student portal. ${set.phone}`;
  return { subject, body, sms, smsLink: st.phone ? 'sms:+' + util.phoneIntl(st.phone) + '?body=' + encodeURIComponent(sms) : null, portal: portalUrl('', req) };
}

/** Emails the admission number. Returns null when sent, or the reason it was not. */
async function emailAdmission(st, userId, req = null) {
  if (!st.email) return 'This student has no email.';
  if (!mail.mailReady()) return 'Email is not set up on the server yet.';
  const m = await admissionMessage(st, req);
  const err = await mail.send({ to: st.email, subject: m.subject, text: m.body });
  if (err) return err;
  await markAdmissionSent(st, userId, 'email', `${m.subject} (to ${st.email})`, m.body);
  return null;
}

async function markAdmissionSent(st, userId, channel, subject, body) {
  await db.run('UPDATE students SET admission_sent_at = now() WHERE id = ?', st.id);
  await db.run('INSERT INTO activity (entity, entity_id, user_id, kind, channel, subject, body) VALUES (?, ?, ?, ?, ?, ?, ?)',
    'student', st.id, userId, 'reply', channel, subject, body);
}

/** Full portal address. PUBLIC_URL in .env wins; otherwise the address staff are using. */
function portalUrl(path = '', req = null) {
  const base = config.publicUrl || (req ? `${req.protocol}://${req.get('host')}` : '');
  return base + '/portal' + path;
}

/** Makes a fresh invite (or password reset) link, valid for 7 days. Older links stop working. */
async function makeInvite(student, req) {
  const { token, hash } = auth.newLinkToken();
  await db.run('UPDATE students SET invite_hash = ?, invite_expires = ?, invited_at = now() WHERE id = ?',
    hash, Date.now() + INVITE_DAYS * 86400000, student.id);
  return portalUrl('/set-password/' + token, req);
}

async function findByInvite(token) {
  if (!/^[\w-]{40,60}$/.test(String(token || ''))) return null;
  const s = await db.one('SELECT * FROM students WHERE invite_hash = ?', auth.sha(token));
  if (!s || !s.invite_expires || s.invite_expires < Date.now() || !canSignIn(s)) return null;
  return s;
}

module.exports = { statuses, canSignIn, nextAdmissionNo, admissionMessage, emailAdmission, markAdmissionSent, payments, feeSummary, feePlan, addMonths, defaultMonthly, registrationPaid, isRegistration, enrolFromApplication, makeInvite, findByInvite, portalUrl, INVITE_DAYS };
