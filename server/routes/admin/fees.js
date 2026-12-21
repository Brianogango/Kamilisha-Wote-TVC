'use strict';
const express = require('express');
const db = require('../../db');
const settings = require('../../settings');
const config = require('../../config');
const { clean, toInt } = require('../../util');
const security = require('../../security');

const router = express.Router();
const d = () => db.get();

router.get('/', (req, res) => {
  const courses = d().prepare('SELECT * FROM courses ORDER BY sort_order, name').all();
  const mpesaReady = !!(config.mpesa.consumerKey && config.mpesa.consumerSecret && config.mpesa.passkey && config.mpesa.shortcode);
  res.render('fees', { title: 'Courses and fees', active: 'fees', courses, mpesaReady, mpesaEnv: config.mpesa.env });
});

const slugify = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'course';
const pageOk = p => (/^[\w-]+\.html$/.test(p) ? p : null);

function courseFromBody(b) {
  return {
    name: clean(b.name, 150), classes: clean(b.classes, 150) || null, duration: clean(b.duration, 80) || null,
    registration_fee: toInt(b.registration_fee), full_fee: toInt(b.full_fee), monthly_fee: toInt(b.monthly_fee), exam_fee: toInt(b.exam_fee),
    fee_note: clean(b.fee_note, 255) || null, extra_fees: clean(b.extra_fees, 3000) || null, is_open: b.is_open === '1' ? 1 : 0, sort_order: toInt(b.sort_order) || 0, page: pageOk(clean(b.page, 80)),
  };
}

router.post('/courses/new', (req, res) => {
  const c = courseFromBody(req.body);
  if (!c.name) { req.flash('Give the course a name.', 'warn'); return res.redirect('/admin/fees'); }
  let slug = slugify(c.name);
  for (let i = 2; d().prepare('SELECT 1 FROM courses WHERE slug = ?').get(slug); i++) slug = slugify(c.name) + '-' + i;
  d().prepare(`INSERT INTO courses (slug, name, page, classes, duration, registration_fee, full_fee, monthly_fee, exam_fee, fee_note, extra_fees, is_open, sort_order, updated_at)
    VALUES (@slug, @name, @page, @classes, @duration, @registration_fee, @full_fee, @monthly_fee, @exam_fee, @fee_note, @extra_fees, @is_open, @sort_order, @updated_at)`)
    .run({ ...c, slug, sort_order: c.sort_order || 99, updated_at: db.now() });
  req.flash(c.name + ' added.');
  res.redirect('/admin/fees');
});

router.post('/courses/:id', (req, res) => {
  const id = toInt(req.params.id);
  const old = d().prepare('SELECT * FROM courses WHERE id = ?').get(id);
  if (!old) return res.redirect('/admin/fees');
  if (req.body.delete === '1') {
    d().prepare('DELETE FROM courses WHERE id = ?').run(id);
    security.audit(req, 'course.deleted', old.name);
    req.flash(old.name + ' removed. Applications for it are kept.');
    return res.redirect('/admin/fees');
  }
  const c = courseFromBody(req.body);
  if (!c.name) { req.flash('A course needs a name.', 'warn'); return res.redirect('/admin/fees'); }
  d().prepare(`UPDATE courses SET name = @name, page = @page, classes = @classes, duration = @duration, registration_fee = @registration_fee, full_fee = @full_fee,
    monthly_fee = @monthly_fee, exam_fee = @exam_fee, fee_note = @fee_note, extra_fees = @extra_fees, is_open = @is_open, sort_order = @sort_order, updated_at = @updated_at WHERE id = @id`)
    .run({ ...c, page: c.page || old.page, id, updated_at: db.now() });
  security.audit(req, 'course.saved', `${c.name}: registration ${c.registration_fee ?? '-'}, full ${c.full_fee ?? '-'}, monthly ${c.monthly_fee ?? '-'}`);
  req.flash(c.name + ' saved.');
  res.redirect('/admin/fees#course-' + id);
});

router.post('/payment', (req, res) => {
  const b = req.body;
  const paybill = clean(b.paybill, 20).replace(/\D/g, '');
  const till = clean(b.till, 20).replace(/\D/g, '');
  settings.set({
    paybill, till,
    bank_name: clean(b.bank_name, 100), bank_branch: clean(b.bank_branch, 100), bank_account_name: clean(b.bank_account_name, 150),
    bank_account: clean(b.bank_account, 40).replace(/[^\dA-Za-z -]/g, ''),
    account_format: clean(b.account_format, 120) || 'Your full name',
    currency: clean(b.currency, 8) || 'KES',
    show_fees_public: b.show_fees_public === '1' ? '1' : '0',
    fee_rules: clean(b.fee_rules, 3000),
  });
  security.audit(req, 'fees.payment-details', `Paybill ${paybill || 'none'}, till ${till || 'none'}`);
  req.flash('Payment details saved. The website shows them within a minute.');
  res.redirect('/admin/fees#payment');
});

module.exports = router;
