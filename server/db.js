'use strict';
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const config = require('./config');

let db;

function open(file) {
  if (db) return db;
  const target = file || process.env.DB_FILE || path.join(config.dataDir, 'kamilisha.sqlite');
  if (target !== ':memory:') fs.mkdirSync(path.dirname(target), { recursive: true });
  db = new Database(target);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  migrate(db);
  return db;
}

function get() {
  return db || open();
}

const now = () => new Date().toISOString();

/* Each entry runs once, in order. Add new entries at the end; never edit old ones. */
const migrations = [
  `
  CREATE TABLE users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'admissions',
    active INTEGER NOT NULL DEFAULT 1,
    totp_secret TEXT,
    totp_enabled INTEGER NOT NULL DEFAULT 0,
    totp_last_step INTEGER,
    last_login_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    who TEXT,
    action TEXT NOT NULL,
    detail TEXT,
    ip TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX ix_audit ON audit(created_at);
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL DEFAULT 'staff',
    user_id INTEGER,
    data TEXT NOT NULL DEFAULT '{}',
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT,
    updated_at TEXT
  );
  CREATE TABLE courses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    page TEXT,
    classes TEXT,
    duration TEXT,
    registration_fee INTEGER,
    full_fee INTEGER,
    monthly_fee INTEGER,
    exam_fee INTEGER,
    fee_note TEXT,
    extra_fees TEXT,
    is_open INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT
  );
  CREATE TABLE intakes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    starts_on TEXT,
    closes_on TEXT,
    note TEXT,
    is_open INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );
  CREATE TABLE applications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ref TEXT NOT NULL UNIQUE,
    course TEXT NOT NULL,
    intake TEXT,
    class_time TEXT,
    name TEXT NOT NULL,
    phone TEXT NOT NULL,
    email TEXT,
    id_number TEXT,
    education TEXT,
    needs TEXT,
    payment_plan TEXT,
    status TEXT NOT NULL DEFAULT 'new',
    assigned_to INTEGER REFERENCES users(id) ON DELETE SET NULL,
    source TEXT NOT NULL DEFAULT 'website',
    ip TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT
  );
  CREATE INDEX ix_app_status ON applications(status, created_at);
  CREATE INDEX ix_app_phone ON applications(phone);
  CREATE TABLE students (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    admission_no TEXT NOT NULL UNIQUE COLLATE NOCASE,
    application_id INTEGER UNIQUE REFERENCES applications(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    phone TEXT,
    email TEXT COLLATE NOCASE,
    id_number TEXT,
    course TEXT NOT NULL,
    intake TEXT,
    class_time TEXT,
    total_fee INTEGER,
    status TEXT NOT NULL DEFAULT 'active',
    password_hash TEXT,
    invite_hash TEXT,
    invite_expires INTEGER,
    invited_at TEXT,
    last_login_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT
  );
  CREATE INDEX ix_students_email ON students(email);
  CREATE TABLE messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL DEFAULT 'enquiry',
    subject TEXT,
    name TEXT,
    phone TEXT,
    email TEXT,
    course TEXT,
    admission_no TEXT,
    student_id INTEGER REFERENCES students(id) ON DELETE SET NULL,
    body TEXT,
    status TEXT NOT NULL DEFAULT 'new',
    ip TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT
  );
  CREATE INDEX ix_msg_status ON messages(status, created_at);
  CREATE TABLE payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    phone TEXT,
    course TEXT,
    purpose TEXT,
    amount INTEGER NOT NULL DEFAULT 0,
    reference TEXT,
    method TEXT NOT NULL DEFAULT 'M-Pesa',
    status TEXT NOT NULL DEFAULT 'pending',
    application_id INTEGER REFERENCES applications(id) ON DELETE SET NULL,
    student_id INTEGER REFERENCES students(id) ON DELETE SET NULL,
    verified_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    verified_at TEXT,
    note TEXT,
    source TEXT NOT NULL DEFAULT 'website',
    ip TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX ix_pay_status ON payments(status, created_at);
  CREATE INDEX ix_pay_ref ON payments(reference);
  CREATE TABLE activity (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entity TEXT NOT NULL,
    entity_id INTEGER NOT NULL,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    kind TEXT NOT NULL,
    channel TEXT,
    subject TEXT,
    body TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX ix_activity ON activity(entity, entity_id);
  CREATE TABLE templates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    subject TEXT,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE hits (
    bucket TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX ix_hits ON hits(bucket, created_at);
  `,
];

function migrate(d) {
  d.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)');
  const row = d.prepare('SELECT version FROM schema_version').get();
  let v = row ? row.version : 0;
  if (!row) d.prepare('INSERT INTO schema_version (version) VALUES (0)').run();
  while (v < migrations.length) {
    d.transaction(() => {
      d.exec(migrations[v]);
      v += 1;
      d.prepare('UPDATE schema_version SET version = ?').run(v);
      if (v === 1) seed(d);
    })();
  }
}

/* Starting data so the admin is useful on day one: the seven courses on the website, an open intake
   and a few reply templates. Fees start empty because the real amounts are not known yet. */
function seed(d) {
  const t = now();
  // Order, fees and durations as set by the institute in December 2026. All courses: 12 weeks, 80% practical.
  const all = '12 weeks, 80% practical';
  const courses = [
    ['painting', 'Painting and Fine Arts', 'course-painting.html', 'Full-time, part-time or weekends', 27500, null, null],
    ['event-decor', 'Art of Event Decor', 'course-event-decor.html', 'Full-time, part-time or weekends', 30000, null, null],
    ['tailoring', 'Tailoring and Dressmaking', 'course-tailoring.html', 'Full-time, part-time or weekends', 25500, null, null],
    ['ministry', 'Ministry and Leadership', 'course-ministry.html', 'Hybrid: online and physical lessons', 30000, null, null],
    ['music', 'Music and Audio Production', 'course-music.html', 'Weekday sessions, weekends or classical', 23500,
      'Full music course. Single lessons are also available on the rate card.',
      ['Piano, guitar, violin, drums or vocal training: per 1-hour session | 850', 'Weekly (3 days, 1 hour each) | 2500', 'Monthly (12 sessions) | 8500',
        'Weekend classes (Saturdays or any 1 day a week), per month | 3500', 'Group training sessions, per hour | 1500', 'Rehearsal studio space, per 2 hours | 1500',
        'Classical or sheet music, piano or violin: per 45-minute session, 2 a week | 1500'].join('\n')],
    ['sign-language', 'Kenyan Sign Language (KSL)', 'course-sign-language.html', 'Morning, evening or Saturday', 25000,
      'Private tuition is also available.', 'Private tuition, per hour | 1500'],
    ['languages', 'German, French and English Language Study', 'course-languages.html', 'Morning, evening or Saturday', 25000,
      'Private tuition is also available.', 'Private tuition, per hour | 1500'],
  ];
  const ins = d.prepare('INSERT INTO courses (slug, name, page, classes, duration, registration_fee, full_fee, fee_note, extra_fees, sort_order, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  courses.forEach((c, i) => ins.run(c[0], c[1], c[2], c[3], all, 1000, c[4], c[5], c[6], i + 1, t));
  d.prepare('INSERT INTO intakes (name, note, is_open, created_at) VALUES (?, ?, 1, ?)').run('Next intake', 'Intake is ongoing. Ask us for the next start date.', t);
  const tpl = d.prepare('INSERT INTO templates (name, subject, body, created_at) VALUES (?, ?, ?, ?)');
  tpl.run('Application received', 'We have received your application, {first_name}',
    'Hello {first_name},\n\nThank you for applying for {course} at {school}. Your application number is {ref}.\n\nOur admissions team will call you on {phone_applicant} within two working days to confirm your class times and start date.\n\nIf you have questions, call or WhatsApp us on {phone}.\n\nKind regards,\nAdmissions, {short_name}', t);
  tpl.run('Admission offer and registration fee', 'Your place in {course} at {short_name}',
    'Hello {first_name},\n\nGood news: you have been offered a place in {course} ({intake}).\n\nTo secure your place, pay the registration fee of {registration_fee}. You can pay to:\n{payment_details}\n\nThen confirm the payment on the Pay fees page of our website or on WhatsApp {phone}.\n\nWelcome to Kamilisha Wote.\n\nAdmissions, {short_name}', t);
  tpl.run('Payment received', 'Payment received, thank you',
    'Hello {first_name},\n\nWe have received your payment. Thank you.\n\nKeep your M-Pesa message as your receipt. Ask us any time for a fee statement.\n\nAccounts, {short_name}', t);
  tpl.run('General reply', 'Re: your message to {short_name}',
    'Hello {first_name},\n\nThank you for contacting {school}.\n\n\n\nKind regards,\n{short_name}\n{phone}', t);
}

module.exports = { open, get, now };
