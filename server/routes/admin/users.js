'use strict';
const express = require('express');
const db = require('../../db');
const auth = require('../../auth');
const mail = require('../../mail');
const { clean, toInt } = require('../../util');
const security = require('../../security');

const router = express.Router();
const d = () => db.get();

router.get('/', (req, res) => {
  const users = d().prepare('SELECT id, name, email, role, active, totp_enabled, last_login_at, created_at FROM users ORDER BY active DESC, name').all();
  res.render('users', { title: 'Staff accounts', active: 'users', users, roles: auth.roles });
});

router.get('/log', (req, res) => {
  const total = d().prepare('SELECT COUNT(*) n FROM audit').get().n;
  const pg = require('../../util').paginate(total, req.query.page, 50);
  const rows = d().prepare('SELECT * FROM audit ORDER BY id DESC LIMIT ? OFFSET ?').all(pg.per, pg.offset);
  res.render('audit', { title: 'Security log', active: 'users', rows, pg });
});

router.post('/new', (req, res) => {
  const name = clean(req.body.name, 120);
  const email = clean(req.body.email, 190).toLowerCase();
  const role = auth.roles[req.body.role] ? req.body.role : 'admissions';
  const pw = String(req.body.password || '');
  const err = !name ? 'Give a name.' : !mail.validEmail(email) ? 'Give a valid email.' : auth.passwordProblem(pw)
    || (d().prepare('SELECT 1 FROM users WHERE email = ?').get(email) ? 'An account with that email already exists.' : null);
  if (err) { req.flash(err, 'error'); return res.redirect('/admin/users'); }
  d().prepare('INSERT INTO users (name, email, password_hash, role, active, created_at) VALUES (?, ?, ?, ?, 1, ?)').run(name, email, auth.hashPassword(pw), role, db.now());
  security.audit(req, 'user.created', `${email} as ${role}`);
  req.flash(`Account made for ${name}. Give them the password in person or by phone, and ask them to change it under My account.`);
  res.redirect('/admin/users');
});

router.post('/:id', (req, res) => {
  const id = toInt(req.params.id);
  const u = d().prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!u) return res.redirect('/admin/users');
  const otherAdmins = d().prepare("SELECT COUNT(*) n FROM users WHERE role = 'admin' AND active = 1 AND id != ?").get(id).n;
  const role = auth.roles[req.body.role] ? req.body.role : u.role;
  const active = req.body.active === '1' ? 1 : 0;
  if ((role !== 'admin' || !active) && u.role === 'admin' && !otherAdmins) {
    req.flash('Keep at least one active administrator.', 'error');
    return res.redirect('/admin/users');
  }
  if (req.body.reset_2fa === '1') {
    d().prepare('UPDATE users SET totp_enabled = 0, totp_secret = NULL, totp_last_step = NULL WHERE id = ?').run(id);
    auth.staffSessions.endAllFor(id);
    security.audit(req, 'user.2fa-reset', u.email);
    req.flash(`Two-step sign-in reset for ${u.name}. They can set it up again under My account.`);
    return res.redirect('/admin/users');
  }
  const name = clean(req.body.name, 120) || u.name;
  d().prepare('UPDATE users SET name = ?, role = ?, active = ? WHERE id = ?').run(name, role, active, id);
  if (!active || role !== u.role) auth.staffSessions.endAllFor(id);
  const pw = String(req.body.password || '');
  if (pw) {
    const prob = auth.passwordProblem(pw);
    if (prob) { req.flash(prob, 'error'); return res.redirect('/admin/users'); }
    d().prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(auth.hashPassword(pw), id);
    auth.staffSessions.endAllFor(id);
  }
  security.audit(req, 'user.saved', `${u.email}: role ${role}, ${active ? 'active' : 'switched off'}${pw ? ', new password' : ''}`);
  req.flash(name + ' saved.' + (pw ? ' New password set; they have been signed out.' : ''));
  res.redirect('/admin/users');
});

module.exports = router;
