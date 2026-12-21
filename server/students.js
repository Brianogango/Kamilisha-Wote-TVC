'use strict';
/* Students: made from an admitted application. They get a portal account through an invite link. */
const db = require('./db');
const settings = require('./settings');
const config = require('./config');
const auth = require('./auth');

const statuses = { active: 'Active', completed: 'Completed', suspended: 'Suspended', left: 'Left' };
const canSignIn = s => s && (s.status === 'active' || s.status === 'completed');
const INVITE_DAYS = 7;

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

async function feeSummary(student) {
  const list = await payments(student);
  const paid = list.filter(p => p.status === 'verified').reduce((n, p) => n + p.amount, 0);
  const pending = list.filter(p => p.status === 'pending').reduce((n, p) => n + p.amount, 0);
  const total = student.total_fee;
  return { list, paid, pending, total, balance: total == null ? null : total - paid };
}

/** True when a verified payment covers the registration fee for the student's course. */
async function registrationPaid({ application_id, student_id, course: courseName }) {
  const list = await db.all("SELECT purpose, amount FROM payments WHERE status = 'verified' AND (application_id = ? OR student_id = ?)",
    application_id || -1, student_id || -1);
  if (list.some(p => p.purpose === 'Registration fee' || p.purpose === 'Full course fee')) return true;
  const course = await db.one('SELECT registration_fee FROM courses WHERE name = ?', courseName);
  const sum = list.reduce((n, p) => n + p.amount, 0);
  return !!(course && course.registration_fee && sum >= course.registration_fee);
}

async function enrolFromApplication(app, userId) {
  const existing = await db.one('SELECT * FROM students WHERE application_id = ?', app.id);
  if (existing) return existing;
  const course = await db.one('SELECT registration_fee, full_fee FROM courses WHERE name = ?', app.course);
  const total = course && (course.registration_fee != null || course.full_fee != null) ? (course.registration_fee || 0) + (course.full_fee || 0) : null;
  const id = await db.tx(async q => {
    // one enrolment at a time, so two staff clicking at once cannot get the same admission number
    await q.query('SELECT pg_advisory_xact_lock(74520262)');
    const again = await q.one('SELECT id FROM students WHERE application_id = ?', app.id);
    if (again) return again.id;
    const no = await nextAdmissionNo(q);
    // a second email on another student would break the unique rule, so only keep it when it is free
    const email = app.email && !(await q.one('SELECT 1 FROM students WHERE lower(email) = lower(?)', app.email)) ? app.email : null;
    const sid = await q.insert(`INSERT INTO students (admission_no, application_id, name, phone, email, id_number, course, intake, class_time, total_fee, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')`,
    no, app.id, app.name, app.phone, email, app.id_number || null, app.course, app.intake || null, app.class_time || null, total);
    await q.run("UPDATE applications SET status = 'enrolled', updated_at = now() WHERE id = ?", app.id);
    await q.run('UPDATE payments SET student_id = ? WHERE application_id = ?', sid, app.id);
    await q.run('INSERT INTO activity (entity, entity_id, user_id, kind, body) VALUES (?, ?, ?, ?, ?)',
      'application', app.id, userId, 'status', 'Enrolled as student ' + no + (app.email && !email ? '. The email is already on another student, so it was left off.' : ''));
    return sid;
  });
  return db.one('SELECT * FROM students WHERE id = ?', id);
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

module.exports = { statuses, canSignIn, nextAdmissionNo, payments, feeSummary, registrationPaid, enrolFromApplication, makeInvite, findByInvite, portalUrl, INVITE_DAYS };
