'use strict';
/* Brings new emails from the school's inbox (Gmail over IMAP) into Messages in the admin.
   The inbox is opened read-only: nothing in it is changed, moved or marked as read.
   Newsletters, no-reply senders (sign-in codes, security alerts) and the site's own alerts stay in the inbox only.
   Attachments stay there too; staff see their names. */
const crypto = require('crypto');
const config = require('./config');
const db = require('./db');
const mail = require('./mail');
const settings = require('./settings');

const FIRST_DAYS = 14;            // the first check brings in unread emails from this many days
const FIRST_MAX = 200;
const BATCH = 50;                 // the rest wait for the next check
const MAX_BYTES = 1024 * 1024;    // read this much of each email; the text comes before the attachments
const MAX_TEXT = 20000;
const EVERY = 3 * 60 * 1000;
const AFTER_REFUSED = 30 * 60 * 1000; // a refused password is not tried again every few minutes

const ready = () => !!(config.imap.host && config.imap.user && config.imap.pass);

function connect() {
  const { ImapFlow } = require('imapflow');
  return new ImapFlow({
    host: config.imap.host, port: config.imap.port, secure: config.imap.secure,
    auth: { user: config.imap.user, pass: config.imap.pass },
    logger: false, disableAutoIdle: true,
    connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 60000,
  });
}

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** Plain text from an HTML email. Reads it once from start to end, so a hostile email cannot make it slow. */
function htmlToText(html) {
  html = String(html).slice(0, 300000);
  const lower = html.toLowerCase();
  let out = '', i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt < 0) { out += html.slice(i); break; }
    out += html.slice(i, lt);
    if (lower.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt);
      if (end < 0) break;
      i = end + 3;
      continue;
    }
    const gt = html.indexOf('>', lt);
    if (gt < 0) break;
    const tag = (/^<\/?([a-z0-9]+)/.exec(lower.slice(lt, lt + 20)) || [])[1] || '';
    i = gt + 1;
    if (['style', 'script', 'head', 'title'].includes(tag) && html[lt + 1] !== '/') {
      const end = lower.indexOf('</' + tag, i);
      if (end < 0) break;
      const close = html.indexOf('>', end);
      if (close < 0) break;
      i = close + 1;
    } else if (/^(br|p|div|tr|li|h[1-6]|table|blockquote)$/.test(tag)) out += '\n';
    else if (tag === 'td' || tag === 'th') out += ' ';
  }
  return out.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,6});/gi, (all, e) => {
    if (e[0] !== '#') return entities[e.toLowerCase()] ?? all;
    const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '';
  });
}

const tidy = s => String(s || '').replace(/\0/g, '').replace(/\r\n?/g, '\n').split('\n').map(l => l.trimEnd()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
const line = (s, max) => String(s || '').replace(/[\s\0]+/g, ' ').trim().slice(0, max);

/** Emails nobody needs to answer. They stay in the inbox. */
function automatic(address, header) {
  if (!address) return true;
  const own = [config.imap.user, config.smtp.user, config.mailFrom].map(a => String(a).toLowerCase());
  if (own.includes(address)) return true;
  if (/^(no|do-?not)[-_.]?reply|^mailer-daemon@|^postmaster@/.test(address)) return true;
  if (header('list-unsubscribe') || header('list-id')) return true;
  if (/bulk|list|junk/i.test(header('precedence'))) return true;
  return /^auto-/i.test(header('auto-submitted'));
}

/** Turns one email into what the admin needs, or null when it should stay in the inbox. */
async function read(source) {
  const PostalMime = require('postal-mime');
  const parsed = await (PostalMime.default || PostalMime).parse(source, { maxNestingDepth: 50 });
  const header = name => String((parsed.headers.find(h => h.key === name) || {}).value || '');
  const from = parsed.from || {};
  const address = String(from.address || '').trim().toLowerCase();
  if (automatic(address, header)) return null;
  if (!mail.validEmail(address) || address.length > 190) return null;
  let text = tidy(parsed.text && parsed.text.trim() ? parsed.text : htmlToText(parsed.html || ''));
  if (text.length > MAX_TEXT) text = text.slice(0, MAX_TEXT) + '\n\n(This email is longer. Read the rest in the inbox.)';
  const files = (parsed.attachments || []).filter(a => a.filename && a.disposition !== 'inline').map(a => line(a.filename, 120)).slice(0, 20);
  return {
    address, name: line(from.name, 150) || address.split('@')[0], subject: line(parsed.subject, 200) || 'Email with no subject',
    text, files, headerId: line(parsed.messageId, 500),
  };
}

/** Saves one email as a message. False when it was already there. */
async function save(e, key, received) {
  const id = crypto.createHash('sha256').update(e.headerId || key).digest('hex');
  try {
    await db.tx(async q => {
      const messageId = await q.insert(`INSERT INTO messages (kind, subject, name, email, body, created_at, updated_at) VALUES ('enquiry', ?, ?, ?, ?, ?, ?)`,
        e.subject, e.name, e.address, e.text, received, received);
      await q.run('INSERT INTO inbox_emails (id, message_id, header_id, files) VALUES (?, ?, ?, ?)', id, messageId, e.headerId || null, e.files.length ? JSON.stringify(e.files) : null);
    });
    return true;
  } catch (err) {
    if (db.isDuplicate(err)) return false;
    throw err;
  }
}

async function readInbox(client) {
  const box = config.imap.user;
  const state = await db.one('SELECT * FROM inbox_state WHERE mailbox = ?', box);
  const opened = await client.mailboxOpen('INBOX', { readOnly: true });
  const validity = String(opened.uidValidity);
  // Email numbers only mean something while this value stays the same; otherwise start again (nothing is added twice)
  const first = !state || state.uid_validity !== validity;
  const found = first
    ? await client.search({ seen: false, since: new Date(Date.now() - FIRST_DAYS * 86400000) }, { uid: true })
    : await client.search({ uid: `${state.last_uid + 1}:*` }, { uid: true });
  if (!Array.isArray(found)) throw new Error('The inbox could not be searched');
  let uids = [...found].sort((a, b) => a - b);
  // "n:*" always returns the newest email, even when it is older than n
  if (!first) uids = uids.filter(n => n > state.last_uid);
  const more = !first && uids.length > BATCH;
  uids = first ? uids.slice(-FIRST_MAX) : uids.slice(0, BATCH);

  let added = 0;
  for (const uid of uids) {
    const msg = await client.fetchOne(String(uid), { uid: true, internalDate: true, source: { maxLength: MAX_BYTES } }, { uid: true });
    if (!msg || !msg.source) continue; // deleted in the meantime
    let e;
    try { e = await read(msg.source); } catch (err) { console.error('inbox: an email could not be read:', err.message); continue; }
    if (!e) continue;
    const when = new Date(msg.internalDate);
    if (await save(e, `${box} ${validity} ${uid}`, isNaN(when) ? db.now() : when.toISOString())) added++;
  }
  const last = first ? Math.max(0, Number(opened.uidNext || 1) - 1, ...uids) : (uids.length ? uids[uids.length - 1] : state.last_uid);
  await db.run(`INSERT INTO inbox_state (mailbox, uid_validity, last_uid, checked_at, error) VALUES (?, ?, ?, NOW(3), NULL)
    ON DUPLICATE KEY UPDATE uid_validity = VALUES(uid_validity), last_uid = VALUES(last_uid), checked_at = VALUES(checked_at), error = NULL`, box, validity, last);
  return { added, more };
}

function reason(e) {
  if (e.authenticationFailed) return 'The mail server refused the sign-in. Check the email address and app password in .env.';
  if (['ENOTFOUND', 'ECONNREFUSED', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH'].includes(e.code) || /timeout|timed out/i.test(e.message || '')) return 'The mail server could not be reached. The hosting may be blocking port ' + config.imap.port + '.';
  return 'The inbox could not be read.';
}

let running = null;

/** Looks for new emails once. Resolves to { added } or { error, refused }; never throws. */
function check({ client } = {}) {
  if (running) return running;
  running = (async () => {
    let c;
    try {
      c = client || connect();
      c.on('error', e => console.error('inbox connection:', e.message)); // without this a dropped connection would stop the app
      await c.connect();
      let added = 0, r;
      let rounds = 0;
      do { r = await readInbox(c); added += r.added; } while (r.more && ++rounds < 5);
      return { added };
    } catch (e) {
      console.error('inbox check failed:', e.message);
      const error = reason(e);
      await db.run('INSERT INTO inbox_state (mailbox, checked_at, error) VALUES (?, NOW(3), ?) ON DUPLICATE KEY UPDATE checked_at = VALUES(checked_at), error = VALUES(error)', config.imap.user, error).catch(() => {});
      return { error, refused: !!e.authenticationFailed };
    } finally {
      if (c) await Promise.resolve(c.logout()).catch(() => c.close());
      running = null;
    }
  })();
  return running;
}

const status = () => db.one('SELECT checked_at, error FROM inbox_state WHERE mailbox = ?', config.imap.user);

/** Emails from one address, newest first, for the pages of the person who sent them. */
async function from(address, exceptId = 0) {
  if (!address) return [];
  return db.all(`SELECT m.id, m.subject, m.status, m.created_at FROM messages m JOIN inbox_emails e ON e.message_id = m.id
    WHERE m.email = ? AND m.id <> ? ORDER BY m.id DESC LIMIT 10`, address, exceptId);
}

let timer = null;

/** Checks now and then every few minutes, until stop(). */
function start() {
  if (!ready() || timer) return;
  const again = ms => { timer = setTimeout(round, ms); timer.unref(); };
  const round = async () => {
    let wait = EVERY;
    try {
      if (await settings.get('inbox_on') === '1' && (await check()).refused) wait = AFTER_REFUSED;
    } catch (e) { console.error('inbox check failed:', e.message); }
    if (timer) again(wait);
  };
  again(5000);
}
function stop() { clearTimeout(timer); timer = null; }

module.exports = { ready, check, start, stop, status, from, read, htmlToText };
