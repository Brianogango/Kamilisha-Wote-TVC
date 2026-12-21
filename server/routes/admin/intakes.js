'use strict';
const express = require('express');
const db = require('../../db');
const { clean, toInt } = require('../../util');

const router = express.Router();
const d = () => db.get();
const day = v => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? v : null);

router.get('/', (req, res) => {
  const intakes = d().prepare(`SELECT i.*, (SELECT COUNT(*) FROM applications a WHERE a.intake = i.name) AS applicants
    FROM intakes i ORDER BY i.is_open DESC, COALESCE(i.starts_on, '9999'), i.id`).all();
  res.render('intakes', { title: 'Intakes', active: 'intakes', intakes });
});

router.post('/new', (req, res) => {
  const name = clean(req.body.name, 120);
  if (!name) { req.flash('Give the intake a name, for example "January 2027".', 'warn'); return res.redirect('/admin/intakes'); }
  d().prepare('INSERT INTO intakes (name, starts_on, closes_on, note, is_open, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(name, day(req.body.starts_on), day(req.body.closes_on), clean(req.body.note, 255) || null, req.body.is_open === '1' ? 1 : 0, db.now());
  req.flash(name + ' added.');
  res.redirect('/admin/intakes');
});

router.post('/:id', (req, res) => {
  const id = toInt(req.params.id);
  const old = d().prepare('SELECT * FROM intakes WHERE id = ?').get(id);
  if (!old) return res.redirect('/admin/intakes');
  if (req.body.delete === '1') {
    d().prepare('DELETE FROM intakes WHERE id = ?').run(id);
    req.flash(old.name + ' removed.');
    return res.redirect('/admin/intakes');
  }
  const name = clean(req.body.name, 120) || old.name;
  d().prepare('UPDATE intakes SET name = ?, starts_on = ?, closes_on = ?, note = ?, is_open = ? WHERE id = ?')
    .run(name, day(req.body.starts_on), day(req.body.closes_on), clean(req.body.note, 255) || null, req.body.is_open === '1' ? 1 : 0, id);
  if (name !== old.name) d().prepare('UPDATE applications SET intake = ? WHERE intake = ?').run(name, old.name);
  req.flash(name + ' saved.');
  res.redirect('/admin/intakes');
});

module.exports = router;
