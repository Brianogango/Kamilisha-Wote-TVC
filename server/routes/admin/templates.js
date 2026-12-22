'use strict';
const express = require('express');
const db = require('../../db');
const { clean, toInt, templateVars } = require('../../util');

const placeholders = [
  ['first_name', 'First name'], ['name', 'Full name'], ['course', 'Course'], ['intake', 'Intake'], ['ref', 'Application number'], ['admission_no', 'Admission number'], ['phone_applicant', 'Their phone'],
  ['registration_fee', 'Registration fee'], ['full_fee', 'Course fee'], ['amount_due', 'Amount due'], ['due_date', 'Due date'], ['request', 'Request'], ['outcome', 'What was done'], ['payment_details', 'How to pay'], ['paybill', 'Paybill'],
  ['account', 'Account to type'], ['phone', 'School phone'], ['school', 'School name'], ['short_name', 'Short name'], ['address', 'Address'],
];

const router = express.Router();

router.get('/', async (req, res) => {
  const templates = await db.all('SELECT * FROM templates ORDER BY name');
  // example values so staff can see what a filled-in template looks like
  const s = await require('../../settings').all();
  const course = await db.one('SELECT * FROM courses ORDER BY sort_order LIMIT 1');
  const sample = templateVars(s, { name: 'Faith Njeri', course: course ? course.name : 'Painting and Fine Arts', intake: 'January 2027', ref: 'KW26-4F2A9C', phone: '0712 345 678', admission_no: 'KW/2026/0001', amount_due: 'KES 10,000', due_date: '1 Feb 2027', due_date_text: ' on 1 Feb 2027', request: 'Change of class time', outcome: 'Class time changed from Day classes to Evening classes.' }, course);
  res.render('templates', { title: 'Reply templates', active: 'templates', templates, sample, placeholders });
});

router.post('/new', async (req, res) => {
  const name = clean(req.body.name, 120);
  const body = clean(req.body.body, 20000);
  if (!name || !body) { req.flash('A template needs a name and a message.', 'warn'); return res.redirect('/admin/templates'); }
  if (await db.one('SELECT 1 FROM templates WHERE lower(name) = lower(?)', name)) { req.flash('There is already a template called ' + name + '.', 'warn'); return res.redirect('/admin/templates'); }
  await db.run('INSERT INTO templates (name, subject, body) VALUES (?, ?, ?)', name, clean(req.body.subject, 200), body);
  req.flash('Template added.');
  res.redirect('/admin/templates');
});

router.post('/:id', async (req, res) => {
  const id = toInt(req.params.id);
  if (req.body.delete === '1') {
    await db.run('DELETE FROM templates WHERE id = ?', id);
    req.flash('Template deleted.');
    return res.redirect('/admin/templates');
  }
  const name = clean(req.body.name, 120);
  const body = clean(req.body.body, 20000);
  if (!name || !body) { req.flash('A template needs a name and a message.', 'warn'); return res.redirect('/admin/templates'); }
  if (await db.one('SELECT 1 FROM templates WHERE lower(name) = lower(?) AND id <> ?', name, id)) { req.flash('There is already a template called ' + name + '.', 'warn'); return res.redirect('/admin/templates'); }
  await db.run('UPDATE templates SET name = ?, subject = ?, body = ? WHERE id = ?', name, clean(req.body.subject, 200), body, id);
  req.flash('Template saved.');
  res.redirect('/admin/templates#t-' + id);
});

module.exports = router;
