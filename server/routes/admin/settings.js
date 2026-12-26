'use strict';
const express = require('express');
const settings = require('../../settings');
const db = require('../../db');
const migrate = require('../../migrate');
const mail = require('../../mail');
const inbox = require('../../inbox');
const config = require('../../config');
const { clean, fileSize, phoneIntl } = require('../../util');
const security = require('../../security');

const router = express.Router();

/* What the System box shows: is the database up, are all migrations applied, how big is it. */
async function systemInfo(req) {
  try {
    const [version, size, list, counts] = await Promise.all([
      db.val('SELECT VERSION()'),
      db.val('SELECT COALESCE(SUM(data_length + index_length), 0) FROM information_schema.tables WHERE table_schema = DATABASE()'),
      migrate.status(),
      db.one(`SELECT (SELECT COUNT(*) FROM applications) applications, (SELECT COUNT(*) FROM students) students,
        (SELECT COUNT(*) FROM payments) payments, (SELECT COUNT(*) FROM messages) messages`),
    ]);
    const applied = list.filter(m => m.appliedAt).length;
    return { ok: true, address: req.ip || '', version: (/mariadb/i.test(version) ? 'MariaDB ' : 'MySQL ') + String(version).split('-')[0], size: fileSize(size), applied, total: list.length, pending: list.length - applied, counts };
  } catch (e) {
    console.error('system info failed:', e.message);
    return { ok: false, applied: 0, total: 0, pending: 0, counts: {} };
  }
}

router.get('/', async (req, res) => {
  res.render('settings', {
    title: 'Settings', active: 'settings', mailReady: mail.mailReady(),
    smtpHost: config.smtp.host, mailFrom: config.mailFrom, publicUrl: config.publicUrl,
    inboxReady: inbox.ready(), inboxAddress: config.imap.user, inboxStatus: await inbox.status(), system: await systemInfo(req),
  });
});

const flag = v => (v === '1' ? '1' : '0');

router.post('/', async (req, res) => {
  const b = req.body;
  const emails = clean(b.notify_emails, 1000).split(/[\s,;]+/).filter(Boolean);
  const bad = emails.find(e => !mail.validEmail(e));
  if (bad) { req.flash(`"${bad}" is not a valid email address.`, 'error'); return res.redirect('/admin/settings'); }
  if (b.email && !mail.validEmail(b.email)) { req.flash('The school email is not valid.', 'error'); return res.redirect('/admin/settings'); }
  const whatsapp = phoneIntl(clean(b.whatsapp, 30));
  if (whatsapp && !/^\d{10,15}$/.test(whatsapp)) { req.flash('The WhatsApp number is not complete. Write it like 0712 345 678.', 'error'); return res.redirect('/admin/settings'); }
  const link = clean(b.announcement_link, 300);
  if (link && !/^(https?:\/\/|\/|[\w-]+(\.html)?([?#]|$))/.test(link)) { req.flash('The notice link must be a web address or a page name like news.', 'error'); return res.redirect('/admin/settings'); }
  await settings.set({
    school_name: clean(b.school_name, 150) || settings.defaults.school_name,
    short_name: clean(b.short_name, 60) || settings.defaults.short_name,
    phone: clean(b.phone, 40),
    whatsapp,
    email: clean(b.email, 190),
    address: clean(b.address, 300),
    office_hours: clean(b.office_hours, 200),
    announcement: clean(b.announcement, 300),
    announcement_link: link,
    applications_open: flag(b.applications_open),
    closed_message: clean(b.closed_message, 300) || settings.defaults.closed_message,
    notify_emails: emails.join(', '),
    notify_applications: flag(b.notify_applications),
    notify_messages: flag(b.notify_messages),
    notify_payments: flag(b.notify_payments),
    inbox_on: flag(b.inbox_on),
    auto_reply: flag(b.auto_reply),
    auto_admission_message: flag(b.auto_admission_message),
    mail_from_name: clean(b.mail_from_name, 80) || 'Kamilisha Wote',
    mail_reply_to: clean(b.mail_reply_to, 190),
    require_2fa: flag(b.require_2fa),
    portal_open: flag(b.portal_open),
    admission_prefix: clean(b.admission_prefix, 8).replace(/[^A-Za-z0-9]/g, '').toUpperCase() || 'KW',
  });
  await security.audit(req, 'settings.saved');
  req.flash('Settings saved.');
  res.redirect('/admin/settings');
});

router.post('/test-email', async (req, res) => {
  const err = await mail.send({ to: req.user.email, subject: 'Test email from the Kamilisha Wote admin', text: 'Email sending works. You can reply to applicants from the admin.' });
  req.flash(err ? 'Test failed. ' + err : 'Test email sent to ' + req.user.email + '.', err ? 'error' : 'ok');
  res.redirect('/admin/settings#email');
});

router.post('/check-inbox', async (req, res) => {
  if (!inbox.ready()) req.flash('The inbox login is not set up on the server yet.', 'warn');
  else if (await settings.get('inbox_on') !== '1') req.flash('Turn on "Show emails from the school inbox in Messages" and save first.', 'warn');
  else {
    const r = await inbox.check();
    req.flash(r.error || (r.added ? `${r.added} new ${r.added === 1 ? 'email' : 'emails'} added to Messages.` : 'The inbox works. No new emails.'), r.error ? 'error' : 'ok');
  }
  res.redirect('/admin/settings#email');
});

module.exports = router;
