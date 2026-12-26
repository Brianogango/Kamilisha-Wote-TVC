'use strict';
/* Public API used by the website: reads fees and settings, and takes form submissions.
   Nothing secret is ever returned here. */
const express = require('express');
const db = require('../db');
const settings = require('../settings');
const mail = require('../mail');
const auth = require('../auth');
const config = require('../config');
const media = require('../media');
const { cleanLink } = require('../pages');
const { clean, toInt, makeRef, fillTemplate, templateVars, paymentPurposes, CONSENT_VERSION, REGISTRATION } = require('../util');

const router = express.Router();
router.use(express.json({ limit: '20kb' }));
router.use(express.urlencoded({ extended: false, limit: '20kb' }));

// Only listed outside sites may send forms here from a browser (for example the GitHub Pages copy).
router.use(async (req, res, next) => {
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
router.get('/site', async (req, res) => {
  const s = await settings.all();
  const showFees = s.show_fees_public === '1';
  const courses = (await db.all('SELECT slug, name, page, classes, duration, registration_fee, full_fee, monthly_fee, exam_fee, fee_note, extra_fees, is_open FROM courses ORDER BY sort_order, name'))
    .map(c => ({
      slug: c.slug, name: c.name, page: cleanLink(c.page), classes: c.classes, duration: c.duration, open: !!c.is_open,
      fees: showFees ? {
        registration: c.registration_fee, full: c.full_fee, monthly: c.monthly_fee, exam: c.exam_fee, note: c.fee_note,
        extras: String(c.extra_fees || '').split('\n').map(l => l.split('|')).filter(p => p[0] && p[0].trim())
          .map(([label, amount]) => ({ label: label.trim(), amount: amount ? Number(String(amount).replace(/\D/g, '')) || null : null })),
      } : null,
    }));
  const intakes = await db.all('SELECT name, starts_on, closes_on, note FROM intakes WHERE is_open ORDER BY starts_on IS NULL, starts_on, id');
  res.set('Cache-Control', 'public, max-age=60');
  res.json({
    name: s.school_name, shortName: s.short_name, phone: s.phone, whatsapp: s.whatsapp, email: s.email, address: s.address, officeHours: s.office_hours,
    announcement: s.announcement ? { text: s.announcement, link: cleanLink(s.announcement_link) || null } : null,
    applicationsOpen: s.applications_open === '1', closedMessage: s.closed_message,
    payment: {
      paybill: s.paybill || null, till: s.till || null, account: s.account_format,
      bank: s.bank_account ? { name: s.bank_name, branch: s.bank_branch, accountName: s.bank_account_name, account: s.bank_account } : null, currency: s.currency, rules: s.fee_rules.split('\n').map(x => x.trim()).filter(Boolean) },
    showFees, courses, intakes,
    photos: Object.fromEntries(media.PLACES.filter(p => s['photo_' + p.key]).map(p => [p.key, '/media/' + s['photo_' + p.key]])),
  });
});

/* GET /api/content: news, events, gallery photos and trainer profiles staff publish from the admin.
   Only published items, and never a trainer's phone or email. */
router.get('/content', async (req, res) => {
  const news = await db.all("SELECT id, title, body, created_at FROM posts WHERE published AND kind = 'news' ORDER BY created_at DESC, id DESC LIMIT 12");
  const events = await db.all("SELECT id, title, body, event_date, location FROM posts WHERE published AND kind = 'event' AND event_date >= CURRENT_DATE ORDER BY event_date, id LIMIT 12");
  const gallery = (await db.all('SELECT category, caption, stored_name FROM gallery WHERE published ORDER BY sort_order, id DESC LIMIT 200'))
    .map(g => ({ category: g.category, caption: g.caption, url: '/media/' + g.stored_name }));
  const trainers = (await db.all('SELECT name, title, courses, bio, photo FROM trainers WHERE show_on_site AND is_active ORDER BY sort_order, name LIMIT 50'))
    .map(t => ({ name: t.name, title: t.title, courses: t.courses, bio: t.bio, photo: t.photo ? '/media/' + t.photo : null }));
  res.set('Cache-Control', 'public, max-age=60');
  res.json({ news: news.map(n => ({ title: n.title, body: n.body, date: n.created_at })), events: events.map(e => ({ title: e.title, body: e.body, date: e.event_date, location: e.location })), gallery, trainers });
});

/* POST /api/mpesa/callback/:token: Safaricom's answer to an M-Pesa prompt sent from the student portal.
   The token is a secret only this server and Safaricom know; anything else is ignored. */
router.post('/mpesa/callback/:token', async (req, res) => {
  const mpesa = require('../mpesa');
  if (!mpesa.sameToken(req.params.token)) return res.status(404).json({ ok: false });
  try { await mpesa.handleCallback(req.body); } catch (e) { console.error('M-Pesa callback failed:', e.message); }
  res.json({ ResultCode: 0, ResultDesc: 'Accepted' });
});

/* POST /api/forms/:kind: application, enquiry, request or payment. */
const kinds = new Set(['application', 'enquiry', 'request', 'payment']);

router.post('/forms/:kind', async (req, res) => {
  const kind = req.params.kind;
  if (!kinds.has(kind)) return res.status(404).json({ ok: false, error: 'Unknown form.' });
  const b = req.body || {};
  // hidden field that people never fill in; bots often do
  if (clean(b.website || b._honey)) return res.json({ ok: true });
  const ip = req.ip || '';
  const bucket = 'form:' + ip;
  if (await auth.tooMany(bucket, 10, 60 * 60 * 1000)) return res.status(429).json({ ok: false, error: 'Too many forms sent from this connection. Please call or WhatsApp us.' });

  const s = await settings.all();
  const name = clean(b.name, 150);
  const phone = clean(b.phone, 40);
  const email = clean(b.email, 190);
  if (!name) return res.status(400).json({ ok: false, error: 'Please give your name.' });
  if (kind !== 'enquiry' && !phone) return res.status(400).json({ ok: false, error: 'Please give your phone number.' });
  if (!phone && !email) return res.status(400).json({ ok: false, error: 'Please give a phone number or email so we can reply.' });
  if (phone && !/^[+\d][\d\s()-]{6,}$/.test(phone)) return res.status(400).json({ ok: false, error: 'Please check the phone number.' });
  if (email && !mail.validEmail(email)) return res.status(400).json({ ok: false, error: 'Please check the email address.' });
  await auth.hit(bucket);

  if (kind === 'application') {
    if (s.applications_open !== '1') return res.status(403).json({ ok: false, error: s.closed_message });
    const course = clean(b.course, 150);
    if (!course) return res.status(400).json({ ok: false, error: 'Please choose a course.' });
    // Kenya Data Protection Act: we only keep an application when the person has agreed to it
    if (![true, 'true', '1', 'yes', 'on'].includes(b.consent)) return res.status(400).json({ ok: false, error: 'Please tick the box to agree to how we use your details and documents.' });
    // The registration fee is paid by M-Pesa before the form is sent, so the code comes with the application.
    // It is only asked for once the school has published where to pay and the course has a registration fee.
    const course1 = await db.one('SELECT * FROM courses WHERE name = ?', course);
    const regFee = course1 && course1.registration_fee ? course1.registration_fee : null;
    const canPay = !!(s.paybill || s.till);
    const regCode = clean(b.registrationCode || b.registration_code, 30).toUpperCase().replace(/\s+/g, '');
    if (regCode && !/^[A-Z0-9]{8,12}$/.test(regCode)) return res.status(400).json({ ok: false, error: 'Please check the M-Pesa code for the registration fee. It is 10 letters and numbers, like SLK4ABC123.' });
    if (!regCode && regFee && canPay) return res.status(400).json({ ok: false, error: 'Please pay the registration fee and enter the M-Pesa code from the confirmation SMS.' });
    if (regCode && await db.one("SELECT 1 FROM payments WHERE upper(reference) = ? AND status <> 'rejected'", regCode)) {
      return res.status(400).json({ ok: false, error: 'That M-Pesa code has already been used. Please check it, or call us if you think this is wrong.' });
    }
    let ref = makeRef();
    while ((await db.one('SELECT 1 FROM applications WHERE ref = ?', ref))) ref = makeRef();
    const row = {
      ref, course, intake: clean(b.intake, 120), class_time: clean(b.classTime || b.class_time, 80), name, phone, email,
      id_number: clean(b.idNumber || b.id_number, 40), education: clean(b.education, 80), needs: clean(b.needs, 2000),
      payment_plan: clean(b.paymentPlan || b.payment_plan, 60), ip,
    };
    let id;
    try {
      id = await db.tx(async q => {
        const appId = await q.insert(`INSERT INTO applications (ref, course, intake, class_time, name, phone, email, id_number, education, needs, payment_plan, ip,
          consent_at, consent_version, consent_method, consent_ip)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(3), ?, 'website', ?)`,
        row.ref, row.course, row.intake, row.class_time, name, phone, email, row.id_number, row.education, row.needs, row.payment_plan, ip, CONSENT_VERSION, ip);
        // the registration fee waits for staff to check it against the M-Pesa statement
        if (regCode) {
          await q.run(`INSERT INTO payments (name, phone, course, purpose, amount, reference, method, application_id, source, ip)
            VALUES (?, ?, ?, ?, ?, ?, 'M-Pesa', ?, 'website', ?)`, name, phone, course, REGISTRATION, regFee || 1000, regCode, appId, ip);
        }
        return appId;
      });
    } catch (e) {
      if (db.isDuplicate(e)) return res.status(400).json({ ok: false, error: 'That M-Pesa code has already been used. Please check it, or call us if you think this is wrong.' });
      throw e;
    }
    mail.notifyStaff('applications', `New application: ${course} - ${name}`,
      `A new application arrived on the website.\n\nNumber: ${ref}\nCourse: ${course}\nIntake: ${row.intake}\nClasses: ${row.class_time}\nName: ${name}\nPhone: ${phone}\nEmail: ${email}\nEducation: ${row.education}\nPayment plan: ${row.payment_plan}\nRegistration fee M-Pesa code: ${regCode || 'not given'}${regCode ? ' (check it under Payments)' : ''}\n${row.needs ? 'Accessibility needs: ' + row.needs + '\n' : ''}\nOpen it in the admin: ${config.publicUrl}/admin/applications/${id}`);
    // confirmation to the applicant, using the "Application received" template
    if (email && s.auto_reply === '1') {
      const tpl = await db.one("SELECT * FROM templates WHERE name = 'Application received'");
      if (tpl) {
        const vars = templateVars(s, row, course1);
        mail.send({ to: email, subject: fillTemplate(tpl.subject, vars), text: fillTemplate(tpl.body, vars) }).then(err => {
          if (!err) {
            return db.run('INSERT INTO activity (entity, entity_id, kind, channel, subject, body) VALUES (?, ?, ?, ?, ?, ?)',
              'application', id, 'reply', 'email', fillTemplate(tpl.subject, vars), 'Sent automatically when the application arrived.');
          }
        }).catch(e => console.error('auto-reply failed:', e.message));
      }
    }
    return res.json({ ok: true, ref });
  }

  if (kind === 'enquiry' || kind === 'request') {
    const body = clean(b.message || b.details, 5000);
    const subject = kind === 'request' ? clean(b.request, 120) || 'Student request' : 'Website enquiry';
    const row = { kind, subject, name, phone, email, course: clean(b.course, 150), admission_no: clean(b.admissionNo || b.admission_no, 40), body, ip };
    // a request from a known student is linked to their record
    // link to the student record only when the phone matches too, so nobody can post in another student's name
    const stu = row.admission_no && phone ? await db.one("SELECT id FROM students WHERE upper(admission_no) = upper(?) AND right(REGEXP_REPLACE(phone, '[^0-9]', ''), 9) = right(REGEXP_REPLACE(?, '[^0-9]', ''), 9)", row.admission_no, phone) : null;
    const id = await db.insert(`INSERT INTO messages (kind, subject, name, phone, email, course, admission_no, student_id, body, ip)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, kind, subject, name, phone, email, row.course, row.admission_no, stu ? stu.id : null, body, ip);
    mail.notifyStaff('messages', `${subject} from ${name}`,
      `${subject}\n\nName: ${name}\nPhone: ${phone}\nEmail: ${email}\nCourse: ${row.course}\n${row.admission_no ? 'Admission number: ' + row.admission_no + '\n' : ''}\n${body}\n\nOpen it in the admin: ${config.publicUrl}/admin/messages/${id}`);
    return res.json({ ok: true });
  }

  // payment confirmation
  const amount = toInt(b.amount);
  const reference = clean(b.reference || b.mpesaCode, 30).toUpperCase().replace(/\s+/g, '');
  if (!amount) return res.status(400).json({ ok: false, error: 'Please give the amount you paid.' });
  if (!/^[A-Z0-9]{8,12}$/.test(reference)) return res.status(400).json({ ok: false, error: 'Please check the M-Pesa code. It is 10 letters and numbers, like SLK4ABC123.' });
  const dup = await db.one("SELECT id FROM payments WHERE upper(reference) = ? AND status <> 'rejected'", reference);
  if (dup) return res.json({ ok: true, duplicate: true });
  const purpose = paymentPurposes.includes(clean(b.purpose, 80)) ? clean(b.purpose, 80) : 'Other';
  const app = await db.one("SELECT id FROM applications WHERE REGEXP_REPLACE(phone, '[[:space:]]', '') = REGEXP_REPLACE(?, '[[:space:]]', '') ORDER BY id DESC LIMIT 1", phone);
  const stu = app ? await db.one('SELECT id FROM students WHERE application_id = ?', app.id) : null;
  let id;
  try {
    id = await db.insert(`INSERT INTO payments (name, phone, course, purpose, amount, reference, method, application_id, student_id, ip)
      VALUES (?, ?, ?, ?, ?, ?, 'M-Pesa', ?, ?, ?)`, name, phone, clean(b.course, 150), purpose, amount, reference, app ? app.id : null, stu ? stu.id : null, ip);
  } catch (e) {
    if (db.isDuplicate(e)) return res.json({ ok: true, duplicate: true }); // sent twice at the same moment
    throw e;
  }
  mail.notifyStaff('payments', `Payment to check: ${reference} ${s.currency} ${amount} from ${name}`,
    `A learner says they have paid.\n\nName: ${name}\nPhone: ${phone}\nCourse: ${clean(b.course, 150)}\nFor: ${purpose}\nAmount: ${s.currency} ${amount}\nM-Pesa code: ${reference}\n\nCheck it against the M-Pesa statement, then mark it in the admin: ${config.publicUrl}/admin/payments/${id}`);
  return res.json({ ok: true });
});

router.use((req, res) => res.status(404).json({ ok: false, error: 'Not found.' }));

module.exports = router;
