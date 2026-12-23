'use strict';
const express = require('express');
const db = require('../../db');
const { clean, toInt } = require('../../util');

const router = express.Router();
const day = v => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !isNaN(new Date(v)) ? v : null);
function datesProblem(b) {
  const s = day(b.starts_on), c = day(b.closes_on);
  if (s && c && (new Date(c) - new Date(s)) / 86400000 > 365) return 'Applications should close no more than a year after the start date.';
  return null;
}

router.get('/', async (req, res) => {
  const intakes = (await db.all(`SELECT i.*, (SELECT COUNT(*) FROM applications a WHERE a.intake = i.name) AS applicants
    FROM intakes i ORDER BY i.is_open DESC, i.starts_on IS NULL, i.starts_on, i.id`));
  res.render('intakes', { title: 'Intakes', active: 'intakes', intakes });
});

router.post('/new', async (req, res) => {
  const name = clean(req.body.name, 120);
  if (!name) { req.flash('Give the intake a name, for example "January 2027".', 'warn'); return res.redirect('/admin/intakes'); }
  if (await db.one('SELECT 1 FROM intakes WHERE lower(name) = lower(?)', name)) { req.flash('There is already an intake called ' + name + '.', 'warn'); return res.redirect('/admin/intakes'); }
  const problem = datesProblem(req.body);
  if (problem) { req.flash(problem, 'warn'); return res.redirect('/admin/intakes'); }
  await db.run('INSERT INTO intakes (name, starts_on, closes_on, note, is_open) VALUES (?, ?, ?, ?, ?)', name, day(req.body.starts_on), day(req.body.closes_on), clean(req.body.note, 255) || null, req.body.is_open === '1');
  req.flash(name + ' added.');
  res.redirect('/admin/intakes');
});

router.post('/:id', async (req, res) => {
  const id = toInt(req.params.id);
  const old = await db.one('SELECT * FROM intakes WHERE id = ?', id);
  if (!old) return res.redirect('/admin/intakes');
  if (req.body.delete === '1') {
    await db.run('DELETE FROM intakes WHERE id = ?', id);
    req.flash(old.name + ' removed.');
    return res.redirect('/admin/intakes');
  }
  const name = clean(req.body.name, 120) || old.name;
  if (await db.one('SELECT 1 FROM intakes WHERE lower(name) = lower(?) AND id <> ?', name, id)) { req.flash('There is already an intake called ' + name + '.', 'warn'); return res.redirect('/admin/intakes'); }
  const problem = datesProblem(req.body);
  if (problem) { req.flash(problem, 'warn'); return res.redirect('/admin/intakes'); }
  await db.tx(async q => {
    await q.run('UPDATE intakes SET name = ?, starts_on = ?, closes_on = ?, note = ?, is_open = ? WHERE id = ?', name, day(req.body.starts_on), day(req.body.closes_on), clean(req.body.note, 255) || null, req.body.is_open === '1', id);
    if (name !== old.name) {
      await q.run('UPDATE applications SET intake = ? WHERE intake = ?', name, old.name);
      await q.run('UPDATE students SET intake = ? WHERE intake = ?', name, old.name);
    }
  });
  req.flash(name + ' saved.');
  res.redirect('/admin/intakes');
});

module.exports = router;
