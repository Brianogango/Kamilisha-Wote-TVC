'use strict';
/* Students: made from an admitted application. They get a portal account through an invite link. */
const db = require('./db');
const settings = require('./settings');
const config = require('./config');
const auth = require('./auth');

const statuses = { active: 'Active', completed: 'Completed', suspended: 'Suspended', left: 'Left' };
const canSignIn = s => s && (s.status === 'active' || s.status === 'completed');
const INVITE_DAYS = 7;

function nextAdmissionNo() {
  const d = db.get();
  const year = new Date().getFullYear();
  const prefix = (settings.get('admission_prefix') || 'KW').replace(/[^A-Za-z0-9]/g, '').toUpperCase() || 'KW';
  const like = `${prefix}/${year}/%`;
  const last = d.prepare('SELECT admission_no FROM students WHERE admission_no LIKE ? ORDER BY id DESC LIMIT 1').get(like);
  let n = last ? parseInt(last.admission_no.split('/').pop(), 10) + 1 : 1;
  let no;
  do { no = `${prefix}/${year}/${String(n++).padStart(4, '0')}`; } while (d.prepare('SELECT 1 FROM students WHERE admission_no = ?').get(no));
  return no;
}

/** Payments that belong to a student: linked directly or through their application. */
function payments(student) {
  return db.get().prepare(`SELECT * FROM payments WHERE student_id = ? OR (application_id IS NOT NULL AND application_id = ?) ORDER BY created_at DESC, id DESC`)
    .all(student.id, student.application_id || -1);
}

function feeSummary(student) {
  const list = payments(student);
  const paid = list.filter(p => p.status === 'verified').reduce((n, p) => n + p.amount, 0);
  const pending = list.filter(p => p.status === 'pending').reduce((n, p) => n + p.amount, 0);
  const total = student.total_fee;
  return { list, paid, pending, total, balance: total == null ? null : total - paid };
}

/** True when a verified payment covers the registration fee for the student's course. */
function registrationPaid({ application_id, student_id, course: courseName }) {
  const d = db.get();
  const list = d.prepare(`SELECT purpose, amount FROM payments WHERE status = 'verified' AND (application_id = ? OR student_id = ?)`)
    .all(application_id || -1, student_id || -1);
  if (list.some(p => p.purpose === 'Registration fee' || p.purpose === 'Full course fee')) return true;
  const course = d.prepare('SELECT registration_fee FROM courses WHERE name = ?').get(courseName);
  const sum = list.reduce((n, p) => n + p.amount, 0);
  return !!(course && course.registration_fee && sum >= course.registration_fee);
}

function enrolFromApplication(app, userId) {
  const d = db.get();
  const existing = d.prepare('SELECT * FROM students WHERE application_id = ?').get(app.id);
  if (existing) return existing;
  const course = d.prepare('SELECT registration_fee, full_fee FROM courses WHERE name = ?').get(app.course);
  const total = course && (course.registration_fee != null || course.full_fee != null) ? (course.registration_fee || 0) + (course.full_fee || 0) : null;
  const t = db.now();
  const id = d.transaction(() => {
    const no = nextAdmissionNo();
    const sid = d.prepare(`INSERT INTO students (admission_no, application_id, name, phone, email, id_number, course, intake, class_time, total_fee, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`)
      .run(no, app.id, app.name, app.phone, app.email || null, app.id_number || null, app.course, app.intake || null, app.class_time || null, total, t, t).lastInsertRowid;
    d.prepare("UPDATE applications SET status = 'enrolled', updated_at = ? WHERE id = ?").run(t, app.id);
    d.prepare('UPDATE payments SET student_id = ? WHERE application_id = ?').run(sid, app.id);
    d.prepare('INSERT INTO activity (entity, entity_id, user_id, kind, body, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run('application', app.id, userId, 'status', 'Enrolled as student ' + no, t);
    return sid;
  })();
  return d.prepare('SELECT * FROM students WHERE id = ?').get(id);
}

/** Full portal address. PUBLIC_URL in .env wins; otherwise the address staff are using. */
function portalUrl(path = '', req = null) {
  const base = config.publicUrl || (req ? `${req.protocol}://${req.get('host')}` : '');
  return base + '/portal' + path;
}

/** Makes a fresh invite (or password reset) link, valid for 7 days. Older links stop working. */
function makeInvite(student, req) {
  const { token, hash } = auth.newLinkToken();
  db.get().prepare('UPDATE students SET invite_hash = ?, invite_expires = ?, invited_at = ? WHERE id = ?')
    .run(hash, Date.now() + INVITE_DAYS * 86400000, db.now(), student.id);
  return portalUrl('/set-password/' + token, req);
}

function findByInvite(token) {
  if (!/^[\w-]{40,60}$/.test(String(token || ''))) return null;
  const s = db.get().prepare('SELECT * FROM students WHERE invite_hash = ?').get(auth.sha(token));
  if (!s || !s.invite_expires || s.invite_expires < Date.now() || !canSignIn(s)) return null;
  return s;
}

module.exports = { statuses, canSignIn, nextAdmissionNo, payments, feeSummary, registrationPaid, enrolFromApplication, makeInvite, findByInvite, portalUrl, INVITE_DAYS };
