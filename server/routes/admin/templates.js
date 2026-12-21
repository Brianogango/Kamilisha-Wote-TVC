'use strict';
const express = require('express');
const db = require('../../db');
const { clean, toInt } = require('../../util');

const router = express.Router();
const d = () => db.get();

router.get('/', (req, res) => {
  const templates = d().prepare('SELECT * FROM templates ORDER BY name').all();
  res.render('templates', { title: 'Reply templates', active: 'templates', templates });
});

router.post('/new', (req, res) => {
  const name = clean(req.body.name, 120);
  const body = clean(req.body.body, 20000);
  if (!name || !body) { req.flash('A template needs a name and a message.', 'warn'); return res.redirect('/admin/templates'); }
  d().prepare('INSERT INTO templates (name, subject, body, created_at) VALUES (?, ?, ?, ?)').run(name, clean(req.body.subject, 200), body, db.now());
  req.flash('Template added.');
  res.redirect('/admin/templates');
});

router.post('/:id', (req, res) => {
  const id = toInt(req.params.id);
  if (req.body.delete === '1') {
    d().prepare('DELETE FROM templates WHERE id = ?').run(id);
    req.flash('Template deleted.');
    return res.redirect('/admin/templates');
  }
  const name = clean(req.body.name, 120);
  const body = clean(req.body.body, 20000);
  if (!name || !body) { req.flash('A template needs a name and a message.', 'warn'); return res.redirect('/admin/templates'); }
  d().prepare('UPDATE templates SET name = ?, subject = ?, body = ? WHERE id = ?').run(name, clean(req.body.subject, 200), body, id);
  req.flash('Template saved.');
  res.redirect('/admin/templates#t-' + id);
});

module.exports = router;
