'use strict';
const express = require('express');
const db = require('../../db');
const auth = require('../../auth');
const mail = require('../../mail');
const { clean, toInt } = require('../../util');
const security = require('../../security');

const router = express.Router();

router.get('/', async (req, res) => {
  const users = await db.all('SELECT id, name, email, role, active, totp_enabled, last_login_at, created_at FROM users ORDER BY active DESC, name');
  const failed = await db.val("SELECT COUNT(*) FROM audit WHERE action IN ('login.failed', 'login.blocked') AND created_at >= now() - interval '1 day'");
  const recent = await db.all('SELECT * FROM audit ORDER BY id DESC LIMIT 6');
  const settings = await require('../../settings').all();
  res.render('users', { title: 'Staff and security', active: 'users', users, roles: auth.roles, perms: auth.perms, failed, recent, require2fa: settings.require_2fa === '1' });
});

router.get('/log', async (req, res) => {
  // filters: sign-ins, failed tries, or changes made by staff
  const types = require('../../util').dict({
    signin: "action IN ('login', 'logout')",
    failed: "action IN ('login.failed', 'login.blocked')",
    changes: "action NOT LIKE 'login%' AND action <> 'logout'",
  });
  const type = types[req.query.type] ? req.query.type : '';
  const where = type ? 'WHERE ' + types[type] : '';
  const total = await db.val(`SELECT COUNT(*) FROM audit ${where}`);
  const pg = require('../../util').paginate(total, req.query.page, 50);
  const rows = await db.all(`SELECT * FROM audit ${where} ORDER BY id DESC LIMIT ? OFFSET ?`, pg.per, pg.offset);
  const counts = {};
  for (const [k, w] of Object.entries(types)) counts[k] = await db.val(`SELECT COUNT(*) FROM audit WHERE ${w}`);
  counts.all = await db.val('SELECT COUNT(*) FROM audit');
  res.render('audit', { title: 'Security log', active: 'users', rows, pg, type, counts });
});

router.post('/new', async (req, res) => {
  const name = clean(req.body.name, 120);
  const email = clean(req.body.email, 190).toLowerCase();
  const role = auth.roles[req.body.role] ? req.body.role : 'admissions';
  const pw = String(req.body.password || '');
  const err = !name ? 'Give a name.' : !mail.validEmail(email) ? 'Give a valid email.' : auth.passwordProblem(pw)
    || ((await db.one('SELECT 1 FROM users WHERE lower(email) = lower(?)', email)) ? 'An account with that email already exists.' : null);
  if (err) { req.flash(err, 'error'); return res.redirect('/admin/users'); }
  await db.run('INSERT INTO users (name, email, password_hash, role, active) VALUES (?, ?, ?, ?, true)', name, email, auth.hashPassword(pw), role);
  await security.audit(req, 'user.created', `${email} as ${role}`);
  req.flash(`Account made for ${name}. Give them the password in person or by phone, and ask them to change it under My account.`);
  res.redirect('/admin/users');
});

router.post('/:id', async (req, res) => {
  const id = toInt(req.params.id);
  const u = await db.one('SELECT * FROM users WHERE id = ?', id);
  if (!u) return res.redirect('/admin/users');
  const otherAdmins = await db.val("SELECT COUNT(*) n FROM users WHERE role = 'admin' AND active AND id <> ?", id);
  const role = auth.roles[req.body.role] ? req.body.role : u.role;
  const active = req.body.active === '1';
  if ((role !== 'admin' || !active) && u.role === 'admin' && !otherAdmins) {
    req.flash('Keep at least one active administrator.', 'error');
    return res.redirect('/admin/users');
  }
  if (req.body.reset_2fa === '1') {
    await db.run('UPDATE users SET totp_enabled = false, totp_secret = NULL, totp_last_step = NULL WHERE id = ?', id);
    await auth.staffSessions.endAllFor(id);
    await security.audit(req, 'user.2fa-reset', u.email);
    req.flash(`Two-step sign-in reset for ${u.name}. They can set it up again under My account.`);
    return res.redirect('/admin/users');
  }
  const name = clean(req.body.name, 120) || u.name;
  await db.run('UPDATE users SET name = ?, role = ?, active = ? WHERE id = ?', name, role, active, id);
  if (!active || role !== u.role) await auth.staffSessions.endAllFor(id);
  const pw = String(req.body.password || '');
  if (pw) {
    const prob = auth.passwordProblem(pw);
    if (prob) { req.flash(prob, 'error'); return res.redirect('/admin/users'); }
    await db.run('UPDATE users SET password_hash = ? WHERE id = ?', auth.hashPassword(pw), id);
    await auth.staffSessions.endAllFor(id);
  }
  await security.audit(req, 'user.saved', `${u.email}: role ${role}, ${active ? 'active' : 'switched off'}${pw ? ', new password' : ''}`);
  req.flash(name + ' saved.' + (pw ? ' New password set; they have been signed out.' : ''));
  res.redirect('/admin/users');
});

module.exports = router;
