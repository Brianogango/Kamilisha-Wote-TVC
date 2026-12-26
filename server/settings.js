'use strict';
const db = require('./db');

const defaults = {
  school_name: 'Kamilisha Wote Vocational Training Institute',
  short_name: 'Kamilisha Wote',
  phone: '0708 219 112',
  whatsapp: '254708219112',
  email: 'kamilishawote@gmail.com',
  address: 'Varsity Ville Estate, along the Eastern Bypass, opposite the new Naivas Supermarket, Nairobi',
  office_hours: 'Monday to Friday 8 AM to 5 PM, Saturday 9 AM to 1 PM',
  announcement: '',
  announcement_link: '',
  applications_open: '1',
  closed_message: 'Applications are closed for now. Call or WhatsApp us to join the waiting list.',
  notify_emails: 'kamilishawote@gmail.com',
  notify_applications: '1',
  notify_messages: '1',
  notify_payments: '1',
  inbox_on: '1',
  auto_reply: '1',
  mail_from_name: 'Kamilisha Wote',
  mail_reply_to: 'kamilishawote@gmail.com',
  paybill: '930591',
  till: '',
  bank_name: '',
  bank_branch: '',
  bank_account_name: '',
  bank_account: '',
  account_format: 'Your full name',
  currency: 'KES',
  show_fees_public: '1',
  admission_prefix: 'KW',
  require_2fa: '0',
  portal_open: '1',
  auto_admission_message: '1',
  fee_rules: [
    'The registration fee of KES 1,000 is paid when you send your application. It is separate from the course fee and is not refundable.',
    'Every course runs for 12 weeks and is 80% practical.',
    'Instalments are paid monthly, on the date agreed when you join.',
    'Certificates are released once all fees are paid.',
    'Pay only to the official bank account or Paybill. Staff will never ask you to send fees to a personal number.',
  ].join('\n'),
};

/* Never sent to the website. Passwords and API keys are not settings at all: they live only in .env on the server. */
const secret = new Set(['notify_emails']);

async function all() {
  const out = { ...defaults };
  for (const r of await db.all('SELECT `key`, value FROM settings')) out[r.key] = r.value ?? '';
  return out;
}

async function get(key, q = db) {
  const r = await q.one('SELECT value FROM settings WHERE `key` = ?', key);
  return r ? (r.value ?? '') : (defaults[key] ?? '');
}

async function set(values) {
  await db.tx(async t => {
    for (const [k, v] of Object.entries(values)) {
      await t.run('INSERT INTO settings (`key`, value, updated_at) VALUES (?, ?, NOW(3)) ON DUPLICATE KEY UPDATE value = VALUES(value), updated_at = VALUES(updated_at)',
        k, v == null ? '' : String(v));
    }
  });
}

module.exports = { defaults, secret, all, get, set };
