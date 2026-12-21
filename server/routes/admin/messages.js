'use strict';
const express = require('express');
const db = require('../../db');
const mail = require('../../mail');
const settings = require('../../settings');
const util = require('../../util');
const { activityFor, logActivity } = require('./applications');

const { statuses, messageKinds, clean, toInt } = util;

module.exports = function (need) {
  const router = express.Router();
  const d = () => db.get();

  router.get('/', (req, res) => {
    const q = { status: clean(req.query.status, 20), kind: clean(req.query.kind, 20), q: clean(req.query.q, 100) };
    const where = [];
    const params = [];
    if (q.status === 'open') where.push("status IN ('new','open')");
    else if (statuses.messages[q.status]) { where.push('status = ?'); params.push(q.status); }
    if (messageKinds[q.kind]) { where.push('kind = ?'); params.push(q.kind); }
    if (q.q) { const l = '%' + q.q + '%'; where.push('(name LIKE ? OR phone LIKE ? OR email LIKE ? OR body LIKE ? OR subject LIKE ?)'); params.push(l, l, l, l, l); }
    const sql = where.length ? 'WHERE ' + where.join(' AND ') : '';
    const total = d().prepare(`SELECT COUNT(*) n FROM messages ${sql}`).get(...params).n;
    const pg = util.paginate(total, req.query.page);
    const rows = d().prepare(`SELECT * FROM messages ${sql} ORDER BY id DESC LIMIT ? OFFSET ?`).all(...params, pg.per, pg.offset);
    res.render('messages', { title: 'Messages', active: 'messages', rows, pg, q });
  });

  function load(req, res, next) {
    const m = d().prepare('SELECT * FROM messages WHERE id = ?').get(toInt(req.params.id));
    if (!m) return res.status(404).render('error', { title: 'Not found', message: 'That message does not exist.' });
    req.msg = m;
    next();
  }

  router.get('/:id', load, (req, res) => {
    const m = req.msg;
    if (m.status === 'new') {
      d().prepare("UPDATE messages SET status = 'open', updated_at = ? WHERE id = ?").run(db.now(), m.id);
      m.status = 'open';
    }
    const s = settings.all();
    const course = m.course ? d().prepare('SELECT * FROM courses WHERE name = ?').get(m.course) : null;
    const templates = d().prepare('SELECT * FROM templates ORDER BY name').all().map(t => {
      const vars = util.templateVars(s, m, course);
      return { id: t.id, name: t.name, subject: util.fillTemplate(t.subject, vars), body: util.fillTemplate(t.body, vars) };
    });
    const apps = m.phone ? d().prepare("SELECT id, ref, course, status FROM applications WHERE REPLACE(phone, ' ', '') = REPLACE(?, ' ', '') ORDER BY id DESC").all(m.phone) : [];
    res.render('message', { title: m.subject || 'Message', active: 'messages', m, templates, apps, activity: activityFor('message', m.id), mailReady: mail.mailReady() });
  });

  router.post('/:id/status', load, (req, res) => {
    const status = statuses.messages[req.body.status] ? req.body.status : req.msg.status;
    if (status !== req.msg.status) {
      d().prepare('UPDATE messages SET status = ?, updated_at = ? WHERE id = ?').run(status, db.now(), req.msg.id);
      logActivity('message', req.msg.id, req.user.id, 'status', { body: `Status: ${statuses.messages[req.msg.status]} → ${statuses.messages[status]}` });
    }
    req.flash('Saved.');
    res.redirect('/admin/messages/' + req.msg.id);
  });

  router.post('/:id/note', load, (req, res) => {
    const body = clean(req.body.body, 5000);
    if (body) logActivity('message', req.msg.id, req.user.id, 'note', { body });
    res.redirect('/admin/messages/' + req.msg.id + '#history');
  });

  router.post('/:id/email', load, async (req, res) => {
    const m = req.msg;
    const to = clean(req.body.to, 190) || m.email;
    const subject = clean(req.body.subject, 200);
    const body = clean(req.body.body, 20000);
    if (!subject || !body) { req.flash('Write a subject and a message first.', 'warn'); return res.redirect('/admin/messages/' + m.id + '#reply'); }
    const err = await mail.send({ to, subject, text: body });
    if (err) { req.flash('Not sent. ' + err, 'error'); return res.redirect('/admin/messages/' + m.id + '#reply'); }
    logActivity('message', m.id, req.user.id, 'reply', { channel: 'email', subject: `${subject} (to ${to})`, body });
    d().prepare("UPDATE messages SET status = 'replied', updated_at = ? WHERE id = ?").run(db.now(), m.id);
    req.flash('Email sent to ' + to + '.');
    res.redirect('/admin/messages/' + m.id + '#history');
  });

  router.post('/:id/whatsapp', load, (req, res) => {
    const m = req.msg;
    const body = clean(req.body.body, 5000);
    logActivity('message', m.id, req.user.id, 'reply', { channel: 'whatsapp', body: body || '(opened a chat)' });
    d().prepare("UPDATE messages SET status = 'replied', updated_at = ? WHERE id = ?").run(db.now(), m.id);
    res.redirect(util.waLink(m.phone, body));
  });

  router.post('/:id/delete', need('applications.delete'), load, (req, res) => {
    d().transaction(() => {
      d().prepare("DELETE FROM activity WHERE entity = 'message' AND entity_id = ?").run(req.msg.id);
      d().prepare('DELETE FROM messages WHERE id = ?').run(req.msg.id);
    })();
    require('../../security').audit(req, 'message.deleted', '#' + req.msg.id + ' from ' + (req.msg.name || ''));
    req.flash('Message deleted.');
    res.redirect('/admin/messages');
  });

  return router;
};
