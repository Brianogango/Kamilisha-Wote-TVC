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

  router.get('/', async (req, res) => {
    const q = { status: clean(req.query.status, 20), kind: clean(req.query.kind, 20), q: clean(req.query.q, 100) };
    const where = [];
    const params = [];
    if (q.status === 'open') where.push("status IN ('new','open')");
    else if (statuses.messages[q.status]) { where.push('status = ?'); params.push(q.status); }
    if (messageKinds[q.kind]) { where.push('kind = ?'); params.push(q.kind); }
    if (q.q) { const l = '%' + q.q + '%'; where.push('(LOWER(name) LIKE LOWER(?) OR LOWER(phone) LIKE LOWER(?) OR LOWER(email) LIKE LOWER(?) OR LOWER(body) LIKE LOWER(?) OR LOWER(subject) LIKE LOWER(?))'); params.push(l, l, l, l, l); }
    const sql = where.length ? 'WHERE ' + where.join(' AND ') : '';
    const total = await db.val(`SELECT COUNT(*) n FROM messages ${sql}`, ...params);
    const pg = util.paginate(total, req.query.page);
    const rows = await db.all(`SELECT * FROM messages ${sql} ORDER BY id DESC LIMIT ? OFFSET ?`, ...params, pg.per, pg.offset);
    const tally = Object.fromEntries((await db.all('SELECT status, COUNT(*) n FROM messages GROUP BY status')).map(r => [r.status, r.n]));
    const kinds = Object.fromEntries((await db.all("SELECT kind, COUNT(*) n FROM messages WHERE status IN ('new','open') GROUP BY kind")).map(r => [r.kind, r.n]));
    const repliedWeek = await db.val("SELECT COUNT(*) FROM messages WHERE status = 'replied' AND updated_at >= NOW(3) - INTERVAL 7 DAY");
    res.render('messages', { title: 'Messages', active: 'messages', rows, pg, q, tally, kinds, repliedWeek });
  });

  async function load(req, res, next) {
    const m = await db.one('SELECT * FROM messages WHERE id = ?', toInt(req.params.id));
    if (m) m.details = db.json(m.details);
    if (!m) return res.status(404).render('error', { title: 'Not found', message: 'That message does not exist.' });
    req.msg = m;
    next();
  }

  router.get('/:id', load, async (req, res) => {
    const m = req.msg;
    if (m.status === 'new') {
      await db.run("UPDATE messages SET status = 'open', updated_at = ? WHERE id = ?", db.now(), m.id);
      m.status = 'open';
    }
    const s = await settings.all();
    const course = m.course ? (await db.one('SELECT * FROM courses WHERE name = ?', m.course)) : null;
    const templates = (await db.all('SELECT * FROM templates ORDER BY name')).map(t => {
      const vars = util.templateVars(s, m, course);
      return { id: t.id, name: t.name, subject: util.fillTemplate(t.subject, vars), body: util.fillTemplate(t.body, vars) };
    });
    const apps = m.phone ? (await db.all("SELECT id, ref, course, status FROM applications WHERE REGEXP_REPLACE(phone, '[[:space:]]', '') = REGEXP_REPLACE(?, '[[:space:]]', '') ORDER BY id DESC LIMIT 20", m.phone)) : [];
    // a student request can be carried out from here
    let act = null;
    if (m.kind === 'request' && m.student_id && res.locals.can('students')) {
      const st = await db.one('SELECT * FROM students WHERE id = ?', m.student_id);
      if (st) {
        if (m.decided_by) m.decided_by_name = (await db.one('SELECT name FROM users WHERE id = ?', m.decided_by) || {}).name;
        act = { st, fees: await require('../../students').feeSummary(st), courses: await db.all('SELECT * FROM courses ORDER BY sort_order, name'),
          intakes: await db.all('SELECT name FROM intakes ORDER BY is_open DESC, id DESC'), reqs: require('../../requests') };
      }
    }
    res.render('message', { title: m.subject || 'Message', active: 'messages', m, templates, apps, act, activity: await activityFor('message', m.id), mailReady: mail.mailReady() });
  });

  router.post('/:id/status', load, async (req, res) => {
    const status = statuses.messages[req.body.status] ? req.body.status : req.msg.status;
    if (status !== req.msg.status) {
      await db.run('UPDATE messages SET status = ?, updated_at = ? WHERE id = ?', status, db.now(), req.msg.id);
      await logActivity('message', req.msg.id, req.user.id, 'status', { body: `Status: ${statuses.messages[req.msg.status]} → ${statuses.messages[status]}` });
    }
    req.flash('Saved.');
    res.redirect('/admin/messages/' + req.msg.id);
  });

  router.post('/:id/note', load, async (req, res) => {
    const body = clean(req.body.body, 5000);
    if (body) await logActivity('message', req.msg.id, req.user.id, 'note', { body });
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
    await logActivity('message', m.id, req.user.id, 'reply', { channel: 'email', subject: `${subject} (to ${to})`, body });
    await db.run("UPDATE messages SET status = 'replied', updated_at = ? WHERE id = ?", db.now(), m.id);
    req.flash('Email sent to ' + to + '.');
    res.redirect('/admin/messages/' + m.id + '#history');
  });

  router.post('/:id/whatsapp', load, async (req, res) => {
    const m = req.msg;
    const body = clean(req.body.body, 5000);
    await logActivity('message', m.id, req.user.id, 'reply', { channel: 'whatsapp', body: body || '(opened a chat)' });
    await db.run("UPDATE messages SET status = 'replied', updated_at = ? WHERE id = ?", db.now(), m.id);
    res.redirect(util.waLink(m.phone, body));
  });

  router.post('/:id/delete', need('applications.delete'), load, async (req, res) => {
    await db.tx(async q => {
      await q.run("DELETE FROM activity WHERE entity = 'message' AND entity_id = ?", req.msg.id);
      await q.run('DELETE FROM messages WHERE id = ?', req.msg.id);
    });
    await require('../../security').audit(req, 'message.deleted', '#' + req.msg.id + ' from ' + (req.msg.name || ''));
    req.flash('Message deleted.');
    res.redirect('/admin/messages');
  });

  return router;
};
