'use strict';
const crypto = require('crypto');

/** A fixed lookup table with no inherited keys, so a form value like "constructor" or "__proto__" never counts as valid. */
const dict = o => Object.freeze(Object.assign(Object.create(null), o));

const statuses = {
  applications: dict({ new: 'New', contacted: 'Contacted', admitted: 'Admitted', enrolled: 'Enrolled', waitlist: 'Waiting list', declined: 'Declined', withdrawn: 'Withdrawn' }),
  messages: dict({ new: 'New', open: 'In progress', replied: 'Replied', closed: 'Closed' }),
  payments: dict({ pending: 'To check', verified: 'Verified', rejected: 'Not found' }),
};
const messageKinds = dict({ enquiry: 'Enquiry', request: 'Student request' });
const REGISTRATION = 'Registration fee';
const paymentPurposes = [REGISTRATION, 'Monthly instalment', 'Full course fee', 'Exam or certificate fee', 'Other'];
const paymentMethods = ['M-Pesa', 'Cash', 'Bank'];

/** Version of the privacy notice (privacy.html) people agree to. Change it when the notice changes. */
const CONSENT_VERSION = '2026-12';
const consentMethods = dict({ website: 'Ticked the box on the website', paper: 'Signed the paper form', 'in-person': 'Agreed in person at the office', phone: 'Agreed on a phone call', whatsapp: 'Agreed on WhatsApp', portal: 'Ticked the box in the student portal' });

const TZ = 'Africa/Nairobi';
const fmtDate = new Intl.DateTimeFormat('en-KE', { timeZone: TZ, day: 'numeric', month: 'short', year: 'numeric' });
const fmtDateTime = new Intl.DateTimeFormat('en-KE', { timeZone: TZ, day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });

function date(iso, withTime = true) {
  if (!iso) return '';
  const d = new Date(iso.length === 10 ? iso + 'T00:00:00+03:00' : iso);
  if (isNaN(d)) return String(iso);
  return (withTime ? fmtDateTime : fmtDate).format(d);
}

function ago(iso) {
  if (!iso) return '';
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return Math.floor(s / 60) + ' min ago';
  if (s < 86400) return Math.floor(s / 3600) + ' h ago';
  if (s < 86400 * 7) return Math.floor(s / 86400) + ' d ago';
  return date(iso, false);
}

/** Start of today, this month etc. in Nairobi time, as an ISO string for comparisons. */
function nairobiStart(unit) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date()).map(p => [p.type, p.value]));
  const day = unit === 'month' ? '01' : parts.day;
  return new Date(`${parts.year}-${parts.month}-${day}T00:00:00+03:00`).toISOString();
}

/** Today's date in Nairobi as YYYY-MM-DD, or the date some days ago. */
function nairobiDay(daysAgo = 0) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Date.now() - daysAgo * 86400000));
}

function money(n, currency = 'KES') {
  if (n === null || n === undefined || n === '') return '';
  return currency + ' ' + Number(n).toLocaleString('en-KE');
}

/** Kenyan number to 2547XXXXXXXX, the form WhatsApp and M-Pesa use. */
function phoneIntl(p) {
  let d = String(p || '').replace(/\D+/g, '');
  if (!d) return '';
  if (d.startsWith('0') && d.length === 10) d = '254' + d.slice(1);
  else if (/^[17]/.test(d) && d.length === 9) d = '254' + d;
  return d;
}

function waLink(phone, text) {
  return 'https://wa.me/' + phoneIntl(phone) + (text ? '?text=' + encodeURIComponent(text) : '');
}

const fileSize = n => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');

const firstName = n => String(n || '').trim().split(/\s+/)[0] || '';
const ICONS = {
  money: 'M3 7h18v10H3zM3 11h18M7 15h3', user: 'M16 19v-1a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v1M12 10a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  key: 'M15 7a4 4 0 1 1-3.9 5H8v3H5v-3H3v-3h8.1A4 4 0 0 1 15 7z', chat: 'M4 5h16v11H8l-4 4z', clock: 'M12 7v5l3 2M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z',
  check: 'M5 12l5 5 9-10', mail: 'M3 6h18v12H3zM3 7l9 6 9-6', phone: 'M5 4h4l2 5-3 2a11 11 0 0 0 5 5l2-3 5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z',
  school: 'M2 9l10-5 10 5-10 5zM6 11v5c3 2 9 2 12 0v-5', globe: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18',
  bell: 'M6 16V11a6 6 0 1 1 12 0v5l2 2H4zM10 20a2 2 0 0 0 4 0', shield: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z', calendar: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4',
  file: 'M6 3h8l4 4v14H6zM14 3v4h4M9 13h6M9 17h6', badge: 'M4 5h16v14H4zM8 10a2 2 0 1 0 4 0 2 2 0 0 0-4 0M7 16c1-2 5-2 6 0M15 10h3M15 14h3',
  home: 'M3 11l9-7 9 7M5 10v10h5v-6h4v6h5V10', award: 'M12 15a6 6 0 1 0 0-12 6 6 0 0 0 0 12zM8.5 13.5L7 22l5-3 5 3-1.5-8.5', logout: 'M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10', upload: 'M12 16V4M7 9l5-5 5 5M4 16v4h16v-4',
  receipt: 'M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6M9 16h3', copy: 'M9 9h11v11H9zM5 15H4V4h11v1', arrow: 'M5 12h14M13 6l6 6-6 6',
  list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01', edit: 'M4 20h4L19 9l-4-4L4 16zM14 6l4 4', server: 'M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01',
};
const AUDIT = {
  login: 'Signed in', logout: 'Signed out', 'login.failed': 'Failed sign-in', 'login.blocked': 'Sign-in blocked', 'password.changed': 'Changed password',
  '2fa.enabled': 'Turned on two-step', '2fa.disabled': 'Turned off two-step', export: 'Downloaded a CSV', 'settings.saved': 'Saved settings',
  'fees.payment-details': 'Changed payment details', 'course.saved': 'Changed a course', 'course.added': 'Added a course', 'course.deleted': 'Removed a course',
  'user.created': 'Added a staff member', 'user.saved': 'Changed a staff account', 'user.2fa-reset': 'Reset two-step sign-in',
  'application.deleted': 'Deleted an application', 'message.deleted': 'Deleted a message', 'payment.recorded': 'Recorded a payment',
  'payment.verified': 'Verified a payment', 'payment.rejected': 'Marked a payment not found', 'payment.pending': 'Set a payment back to check',
  'student.invite': 'Sent a portal invite', 'student.fee-changed': "Changed a student's fee", 'student.admission-sent': 'Sent an admission number',
  'document.uploaded': 'Uploaded a document', 'document.viewed': 'Opened a document', 'document.deleted': 'Deleted a document',
  'fees.reminders': 'Emailed fee reminders', 'results.marks-saved': 'Saved marks', 'results.assessment-deleted': 'Removed an assessment',
  'student.certificate': 'Issued a certificate', 'student.enrol-unpaid': 'Enrolled without a verified registration fee',
  'content.saved': 'Changed website content', 'content.deleted': 'Removed website content',
  'student.changed': 'Changed a student (course, class time, plan, intake or status)', 'refund.recorded': 'Recorded a refund', 'request.declined': 'Declined a student request',
};
const auditLabel = a => AUDIT[a] || a;

/** A small line icon for section headings (trusted, fixed paths only). */
const icon = name => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[name] || ICONS.list}"/></svg>`;

/** "Faith Njeri" -> "FN", for the round name badges in the admin. */
const initials = n => String(n || '?').trim().split(/\s+/).slice(0, 2).map(w => w.charAt(0).toUpperCase()).join('') || '?';
/** One of four soft colours, always the same for the same name. */
const tint = n => 'c' + ([...String(n || '')].reduce((a, c) => a + c.charCodeAt(0), 0) % 4 + 1);

/** Fills {name}, {course} and the like. Unknown placeholders are left as they are. */
function fillTemplate(text, vars) {
  return String(text || '').replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined && vars[k] !== null && vars[k] !== '' ? String(vars[k]) : m));
}

function templateVars(s, record = {}, course = null) {
  const v = {
    school: s.school_name, short_name: s.short_name, phone: s.phone, address: s.address,
    paybill: s.paybill || '(Paybill number)', account: s.account_format,
    name: record.name, first_name: firstName(record.name), course: record.course, intake: record.intake,
    ref: record.ref, phone_applicant: record.phone, admission_no: record.admission_no,
    amount_due: record.amount_due, due_date: record.due_date, due_date_text: record.due_date_text,
    request: record.request, outcome: record.outcome,
  };
  const how = [];
  if (s.paybill) how.push(`M-Pesa Paybill ${s.paybill}, account: ${/admission/i.test(s.account_format) && record.admission_no ? record.admission_no : /name/i.test(s.account_format) && record.name ? record.name : s.account_format}`);
  if (s.till) how.push(`M-Pesa Till ${s.till}`);
  if (s.bank_account) how.push(`${s.bank_name}${s.bank_branch ? ', ' + s.bank_branch : ''}: account name ${s.bank_account_name}, account number ${s.bank_account}`);
  v.payment_details = how.length ? how.join('\nor ') : '(we will send you the payment details)';
  if (course) {
    v.registration_fee = course.registration_fee != null ? money(course.registration_fee, s.currency) : 'the registration fee';
    v.full_fee = course.full_fee != null ? money(course.full_fee, s.currency) : '';
    v.monthly_fee = course.monthly_fee != null ? money(course.monthly_fee, s.currency) : '';
  } else {
    v.registration_fee = 'the registration fee';
  }
  return v;
}

/** Receipt number for a verified payment, for example RCT-2026-000123. */
const receiptNo = p => `RCT-${String(p.verified_at || p.created_at || '').slice(0, 4) || new Date().getFullYear()}-${String(p.id).padStart(6, '0')}`;

function makeRef() {
  const y = new Date().getFullYear().toString().slice(2);
  return 'KW' + y + '-' + crypto.randomBytes(3).toString('hex').toUpperCase();
}

const clean = (v, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : typeof v === 'number' ? String(v) : '');

// Cents are dropped: "5,000.00" is 5000, not 500000.
function toInt(v) {
  const d = String(v ?? '').replace(/\.\d{0,2}\s*$/, '').replace(/[^\d]/g, '');
  return d === '' ? null : Math.min(Number(d), 100000000);
}

function csv(rows, header) {
  const cell = v => {
    let s = v === null || v === undefined ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // stop spreadsheet formulas sneaking in through form fields
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return '\uFEFF' + [header, ...rows].map(r => r.map(cell).join(',')).join('\r\n');
}

function paginate(total, pageParam, per = 25) {
  const pages = Math.max(1, Math.ceil(total / per));
  const page = Math.min(Math.max(1, parseInt(pageParam, 10) || 1), pages);
  return { page, pages, per, offset: (page - 1) * per, total };
}

/** Builds ?a=b links that keep the current filters. */
function qs(query, changes) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries({ ...query, ...changes })) if (v !== undefined && v !== null && v !== '') p.set(k, v);
  const s = p.toString();
  return s ? '?' + s : '?';
}

module.exports = { receiptNo, dict, REGISTRATION, CONSENT_VERSION, consentMethods, statuses, messageKinds, paymentPurposes, paymentMethods, date, ago, nairobiDay, nairobiStart, money, phoneIntl, waLink, firstName, fileSize, initials, tint, icon, auditLabel, fillTemplate, templateVars, makeRef, clean, toInt, csv, paginate, qs };
