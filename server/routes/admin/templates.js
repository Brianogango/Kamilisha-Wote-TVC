'use strict';
const express = require('express');
const db = require('../../db');
const { clean, toInt } = require('../../util');

const router = express.Router();

router.get('/', async (req, res) => {
  const templates = await db.all('SELECT * FROM templates ORDER BY name');
  res.render('templates', { title: 'Reply templates', active: 'templates', templates });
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
