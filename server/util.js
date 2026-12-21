'use strict';
const crypto = require('crypto');

const statuses = {
  applications: { new: 'New', contacted: 'Contacted', admitted: 'Admitted', enrolled: 'Enrolled', waitlist: 'Waiting list', declined: 'Declined', withdrawn: 'Withdrawn' },
  messages: { new: 'New', open: 'In progress', replied: 'Replied', closed: 'Closed' },
  payments: { pending: 'To check', verified: 'Verified', rejected: 'Not found' },
};
const messageKinds = { enquiry: 'Enquiry', request: 'Student request' };
const paymentPurposes = ['Registration fee', 'Monthly instalment', 'Full course fee', 'Exam or certificate fee', 'Other'];
const paymentMethods = ['M-Pesa', 'Cash', 'Bank'];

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

const firstName = n => String(n || '').trim().split(/\s+/)[0] || '';

/** Fills {name}, {course} and the like. Unknown placeholders are left as they are. */
function fillTemplate(text, vars) {
  return String(text || '').replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined && vars[k] !== null && vars[k] !== '' ? String(vars[k]) : m));
}

function templateVars(s, record = {}, course = null) {
  const v = {
    school: s.school_name, short_name: s.short_name, phone: s.phone, address: s.address,
    paybill: s.paybill || '(Paybill number)', account: s.account_format,
    name: record.name, first_name: firstName(record.name), course: record.course, intake: record.intake,
    ref: record.ref, phone_applicant: record.phone,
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

function makeRef() {
  const y = new Date().getFullYear().toString().slice(2);
  return 'KW' + y + '-' + crypto.randomBytes(3).toString('hex').toUpperCase();
}

const clean = (v, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : typeof v === 'number' ? String(v) : '');

function toInt(v) {
  const d = String(v ?? '').replace(/[^\d]/g, '');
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

module.exports = { statuses, messageKinds, paymentPurposes, paymentMethods, date, ago, nairobiStart, money, phoneIntl, waLink, firstName, fillTemplate, templateVars, makeRef, clean, toInt, csv, paginate, qs };
