'use strict';
/* Public API used by the website: reads fees and settings, and takes form submissions.
   Nothing secret is ever returned here. */
const express = require('express');
const db = require('../db');
const settings = require('../settings');
const mail = require('../mail');
const auth = require('../auth');
const config = require('../config');
const { clean, toInt, makeRef, fillTemplate, templateVars, paymentPurposes } = require('../util');

const router = express.Router();
router.use(express.json({ limit: '20kb' }));
router.use(express.urlencoded({ extended: false, limit: '20kb' }));

// Only listed outside sites may send forms here from a browser (for example the GitHub Pages copy).
router.use((req, res, next) => {
  const origin = req.headers.origin;
  res.set('Cache-Control', 'no-store');
  if (origin && config.allowedOrigins.includes(origin)) {
    res.set('Access-Control-Allow-Origin', origin);
    res.set('Vary', 'Origin');
    res.set('Access-Control-Allow-Methods', 'GET, POST');
    res.set('Access-Control-Allow-Headers', 'Content-Type');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

/* GET /api/site: contact details, fees, intakes and notices the pages fill in. */
router.get('/site', (req, res) => {
  const s = settings.all();
  const showFees = s.show_fees_public === '1';
  const courses = db.get().prepare('SELECT slug, name, page, classes, duration, registration_fee, full_fee, monthly_fee, exam_fee, fee_note, extra_fees, is_open FROM courses ORDER BY sort_order, name').all()
    .map(c => ({
      slug: c.slug, name: c.name, page: c.page, classes: c.classes, duration: c.duration, open: !!c.is_open,
      fees: showFees ? {
        registration: c.registration_fee, full: c.full_fee, monthly: c.monthly_fee, exam: c.exam_fee, note: c.fee_note,
        extras: String(c.extra_fees || '').split('\n').map(l => l.split('|')).filter(p => p[0] && p[0].trim())
          .map(([label, amount]) => ({ label: label.trim(), amount: amount ? Number(String(amount).replace(/\D/g, '')) || null : null })),
      } : null,
    }));
  const intakes = db.get().prepare('SELECT name, starts_on, closes_on, note FROM intakes WHERE is_open = 1 ORDER BY COALESCE(starts_on, \'9999\'), id').all();
  res.set('Cache-Control', 'public, max-age=60');
  res.json({
    name: s.school_name, shortName: s.short_name, phone: s.phone, whatsapp: s.whatsapp, email: s.email, address: s.address, officeHours: s.office_hours,
    announcement: s.announcement ? { text: s.announcement, link: s.announcement_link || null } : null,
    applicationsOpen: s.applications_open === '1', closedMessage: s.closed_message,
    payment: {
      paybill: s.paybill || null, till: s.till || null, account: s.account_format,
      bank: s.bank_account ? { name: s.bank_name, branch: s.bank_branch, accountName: s.bank_account_name, account: s.bank_account } : null, currency: s.currency, rules: s.fee_rules.split('\n').map(x => x.trim()).filter(Boolean) },
    showFees, courses, intakes,
  });
});

/* POST /api/forms/:kind: application, enquiry, request or payment. */
const kinds = new Set(['application', 'enquiry', 'request', 'payment']);

router.post('/forms/:kind', (req, res) => {
  const kind = req.params.kind;
  if (!kinds.has(kind)) return res.status(404).json({ ok: false, error: 'Unknown form.' });
  const b = req.body || {};
  // hidden field that people never fill in; bots often do
  if (clean(b.website || b._honey)) return res.json({ ok: true });
  const ip = req.ip || '';
  const bucket = 'form:' + ip;
  if (auth.tooMany(bucket, 10, 60 * 60 * 1000)) return res.status(429).json({ ok: false, error: 'Too many forms sent from this connection. Please call or WhatsApp us.' });

  const s = settings.all();
  const t = db.now();
  const d = db.get();
  const name = clean(b.name, 150);
  const phone = clean(b.phone, 40);
  const email = clean(b.email, 190);
  if (!name) return res.status(400).json({ ok: false, error: 'Please give your name.' });
  if (kind !== 'enquiry' && !phone) return res.status(400).json({ ok: false, error: 'Please give your phone number.' });
  if (!phone && !email) return res.status(400).json({ ok: false, error: 'Please give a phone number or email so we can reply.' });
  if (phone && !/^[+\d][\d\s()-]{6,}$/.test(phone)) return res.status(400).json({ ok: false, error: 'Please check the phone number.' });
  if (email && !mail.validEmail(email)) return res.status(400).json({ ok: false, error: 'Please check the email address.' });
  auth.hit(bucket);

  if (kind === 'application') {
    if (s.applications_open !== '1') return res.status(403).json({ ok: false, error: s.closed_message });
    const course = clean(b.course, 150);
    if (!course) return res.status(400).json({ ok: false, error: 'Please choose a course.' });
    let ref = makeRef();
    while (d.prepare('SELECT 1 FROM applications WHERE ref = ?').get(ref)) ref = makeRef();
    const row = {
      ref, course, intake: clean(b.intake, 120), class_time: clean(b.classTime || b.class_time, 80), name, phone, email,
      id_number: clean(b.idNumber || b.id_number, 40), education: clean(b.education, 80), needs: clean(b.needs, 2000),
      payment_plan: clean(b.paymentPlan || b.payment_plan, 60), ip, created_at: t, updated_at: t,
    };
    const id = d.prepare(`INSERT INTO applications (ref, course, intake, class_time, name, phone, email, id_number, education, needs, payment_plan, ip, created_at, updated_at)
      VALUES (@ref, @course, @intake, @class_time, @name, @phone, @email, @id_number, @education, @needs, @payment_plan, @ip, @created_at, @updated_at)`).run(row).lastInsertRowid;
    mail.notifyStaff('applications', `New application: ${course} - ${name}`,
      `A new application arrived on the website.\n\nNumber: ${ref}\nCourse: ${course}\nIntake: ${row.intake}\nClasses: ${row.class_time}\nName: ${name}\nPhone: ${phone}\nEmail: ${email}\nEducation: ${row.education}\nPayment plan: ${row.payment_plan}\n${row.needs ? 'Accessibility needs: ' + row.needs + '\n' : ''}\nOpen it in the admin: ${config.publicUrl}/admin/applications/${id}`);
    // confirmation to the applicant, using the "Application received" template
    if (email && s.auto_reply === '1') {
      const tpl = d.prepare("SELECT * FROM templates WHERE name = 'Application received'").get();
      if (tpl) {
        const course1 = d.prepare('SELECT * FROM courses WHERE name = ?').get(course);
        const vars = templateVars(s, row, course1);
        mail.send({ to: email, subject: fillTemplate(tpl.subject, vars), text: fillTemplate(tpl.body, vars) }).then(err => {
          if (!err) d.prepare('INSERT INTO activity (entity, entity_id, kind, channel, subject, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
            .run('application', id, 'reply', 'email', fillTemplate(tpl.subject, vars), 'Sent automatically when the application arrived.', db.now());
        });
      }
    }
    return res.json({ ok: true, ref });
  }

  if (kind === 'enquiry' || kind === 'request') {
    const body = clean(b.message || b.details, 5000);
    const subject = kind === 'request' ? clean(b.request, 120) || 'Student request' : 'Website enquiry';
    const row = { kind, subject, name, phone, email, course: clean(b.course, 150), admission_no: clean(b.admissionNo || b.admission_no, 40), body, ip, created_at: t, updated_at: t };
    const id = d.prepare(`INSERT INTO messages (kind, subject, name, phone, email, course, admission_no, body, ip, created_at, updated_at)
      VALUES (@kind, @subject, @name, @phone, @email, @course, @admission_no, @body, @ip, @created_at, @updated_at)`).run(row).lastInsertRowid;
    mail.notifyStaff('messages', `${subject} from ${name}`,
      `${subject}\n\nName: ${name}\nPhone: ${phone}\nEmail: ${email}\nCourse: ${row.course}\n${row.admission_no ? 'Admission number: ' + row.admission_no + '\n' : ''}\n${body}\n\nOpen it in the admin: ${config.publicUrl}/admin/messages/${id}`);
    return res.json({ ok: true });
  }

  // payment confirmation
  const amount = toInt(b.amount);
  const reference = clean(b.reference || b.mpesaCode, 30).toUpperCase().replace(/\s+/g, '');
  if (!amount) return res.status(400).json({ ok: false, error: 'Please give the amount you paid.' });
  if (!/^[A-Z0-9]{8,12}$/.test(reference)) return res.status(400).json({ ok: false, error: 'Please check the M-Pesa code. It is 10 letters and numbers, like SLK4ABC123.' });
  const dup = d.prepare("SELECT id FROM payments WHERE reference = ? AND status != 'rejected'").get(reference);
  if (dup) return res.json({ ok: true, duplicate: true });
  const purpose = paymentPurposes.includes(clean(b.purpose, 80)) ? clean(b.purpose, 80) : 'Other';
  const app = d.prepare("SELECT id FROM applications WHERE REPLACE(phone, ' ', '') = REPLACE(?, ' ', '') ORDER BY id DESC").get(phone);
  const stu = app ? d.prepare('SELECT id FROM students WHERE application_id = ?').get(app.id) : null;
  const id = d.prepare(`INSERT INTO payments (name, phone, course, purpose, amount, reference, method, application_id, student_id, ip, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 'M-Pesa', ?, ?, ?, ?)`).run(name, phone, clean(b.course, 150), purpose, amount, reference, app ? app.id : null, stu ? stu.id : null, ip, t).lastInsertRowid;
  mail.notifyStaff('payments', `Payment to check: ${reference} ${s.currency} ${amount} from ${name}`,
    `A learner says they have paid.\n\nName: ${name}\nPhone: ${phone}\nCourse: ${clean(b.course, 150)}\nFor: ${purpose}\nAmount: ${s.currency} ${amount}\nM-Pesa code: ${reference}\n\nCheck it against the M-Pesa statement, then mark it in the admin: ${config.publicUrl}/admin/payments/${id}`);
  return res.json({ ok: true });
});

router.use((req, res) => res.status(404).json({ ok: false, error: 'Not found.' }));

module.exports = router;
