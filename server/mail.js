'use strict';
const nodemailer = require('nodemailer');
const config = require('./config');
const settings = require('./settings');

let transport = null;
const outbox = []; // used by tests when MAIL_TRANSPORT=memory

function mailReady() {
  return process.env.MAIL_TRANSPORT === 'memory' || !!config.smtp.host;
}

function getTransport() {
  if (transport) return transport;
  if (process.env.MAIL_TRANSPORT === 'memory') {
    transport = { sendMail: async msg => { outbox.push(msg); return { messageId: 'test' }; } };
  } else {
    transport = nodemailer.createTransport({
      host: config.smtp.host,
      port: config.smtp.port,
      secure: config.smtp.secure,
      auth: config.smtp.user ? { user: config.smtp.user, pass: config.smtp.pass } : undefined,
      connectionTimeout: 15000,
    });
  }
  return transport;
}

const validEmail = s => /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/.test(String(s || '').trim());

/** Sends a plain-text email. Resolves to null when sent, or the reason it was not. */
async function send({ to, subject, text, replyTo, inReplyTo }) {
  if (!validEmail(to)) return 'The email address is not valid.';
  if (!mailReady()) return 'Email is not set up on the server yet (SMTP settings in .env).';
  const s = await settings.all();
  try {
    await getTransport().sendMail({
      from: { name: s.mail_from_name || s.short_name, address: config.mailFrom || 'no-reply@localhost' },
      to: String(to).trim(),
      replyTo: replyTo || s.mail_reply_to || undefined,
      subject: String(subject).replace(/[\r\n]+/g, ' ').slice(0, 200),
      text,
      ...(inReplyTo ? { inReplyTo, references: inReplyTo } : {}), // keeps the answer in the same conversation in their inbox
    });
    return null;
  } catch (e) {
    console.error('mail failed:', e.message);
    return 'The mail server did not accept the email: ' + e.message;
  }
}

/** Tell staff about something new on the website. Never blocks or fails the visitor. */
function notifyStaff(kind, subject, text) {
  if (!mailReady()) return;
  settings.all().then(s => {
    if (s['notify_' + kind] !== '1') return;
    const list = String(s.notify_emails || '').split(/[\s,;]+/).filter(validEmail);
    for (const to of list) send({ to, subject, text }).catch(() => {});
  }).catch(e => console.error('staff alert failed:', e.message));
}

module.exports = { send, notifyStaff, mailReady, validEmail, outbox };
