'use strict';
/* End-to-end test of the website API, the admin and the student portal.
   Uses its own MySQL database (TEST_DATABASE_URL), which is wiped and rebuilt from the migrations on every run.
   Never point it at the real database. */
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'mysql://kamilisha:devpass@127.0.0.1:3306/kamilisha_test';
if (!/test/.test(process.env.DATABASE_URL)) throw new Error('TEST_DATABASE_URL must name a test database (its name should contain "test")');
process.env.MAIL_TRANSPORT = 'memory';
process.env.IMAP_HOST = 'imap.invalid';
process.env.IMAP_USER = 'kamilishawote@gmail.com';
process.env.IMAP_PASS = 'not-used';
process.env.RATE_LIMIT_SCALE = '10'; // the whole run comes from one address in well under a minute
process.env.APP_SECRET = 'test-secret-for-the-test-run-only-1234567890';
// uploaded documents go to a throwaway folder
process.env.DATA_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'kw-test-'));

const test = require('node:test');
const assert = require('node:assert/strict');
const createApp = require('../server/app');
const db = require('../server/db');
const migrate = require('../server/migrate');
const auth = require('../server/auth');
const security = require('../server/security');
const mail = require('../server/mail');

let server, base;

class Browser {
  constructor() { this.jar = {}; }
  cookieHeader() { return Object.entries(this.jar).map(([k, v]) => `${k}=${v}`).join('; '); }
  async req(path, opts = {}) {
    const headers = { ...(opts.headers || {}), cookie: this.cookieHeader() };
    let body = opts.body;
    if (opts.form) { headers['content-type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams(opts.form).toString(); }
    if (opts.json) { headers['content-type'] = 'application/json'; body = JSON.stringify(opts.json); }
    const res = await fetch(base + path, { method: opts.method || (body ? 'POST' : 'GET'), headers, body, redirect: 'manual' });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      const v = pair.slice(i + 1);
      if (v) this.jar[pair.slice(0, i)] = v; else delete this.jar[pair.slice(0, i)];
    }
    res.text_ = await res.text();
    return res;
  }
  async csrf(path) {
    const r = await this.req(path);
    const m = r.text_.match(/name="_csrf" value="([a-f0-9]+)"/);
    assert.ok(m, 'csrf token on ' + path);
    return m[1];
  }
  /** Sends a form with one file, like a browser upload. */
  async upload(path, form, file, from) {
    const _csrf = await this.csrf(from || path);
    const fd = new FormData();
    fd.append('_csrf', _csrf);
    for (const [k, v] of Object.entries(form)) fd.append(k, v);
    if (file) fd.append('file', new Blob([file.data], { type: file.type }), file.name);
    return this.req(path, { method: 'POST', body: fd });
  }
  async post(path, form, from) {
    const _csrf = await this.csrf(from || path);
    return this.req(path, { form: { ...form, _csrf } });
  }
}

test.before(async () => {
  const app = createApp();
  await new Promise(r => { server = app.listen(0, '127.0.0.1', r); });
  base = 'http://127.0.0.1:' + server.address().port;
  // every migration down, then up again: proves the rollback files work and starts from a clean database
  await migrate.down({ steps: 1000 });
  await migrate.up();
  await db.run('INSERT INTO users (name, email, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)', 'Grace Admin', 'admin@example.com', auth.hashPassword('correct horse battery'), 'admin', db.now());
  await db.run('INSERT INTO users (name, email, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)', 'Ben Bursar', 'bursar@example.com', auth.hashPassword('bursar password 1'), 'bursar', db.now());
});
test.after(async () => { server.close(); await db.close(); });

const staff = new Browser();
let appId, ref, studentId, inviteUrl;

test('public pages are served and private files are not', async () => {
  const b = new Browser();
  assert.equal((await b.req('/')).status, 200);
  assert.equal((await b.req('/apply')).status, 200);
  assert.equal((await b.req('/assets/site.css')).status, 200);
  for (const p of ['/.env', '/package.json', '/server/app.js', '/data/kamilisha.sqlite', '/assets/../package.json', '/.git/config']) {
    assert.equal((await b.req(p)).status, 404, p);
  }
});

test('pages carry their styles and give every asset a version that can be cached for a year', async () => {
  const fs = require('node:fs'), path = require('node:path');
  const config = require('../server/config');
  const b = new Browser();
  const pages = ['/', ...fs.readdirSync(path.join(__dirname, '..')).filter(f => f.endsWith('.html')).map(f => '/' + f.slice(0, -5)).filter(p => p !== '/index')];
  const assets = new Set();
  for (const p of pages) {
    const html = (await b.req(p)).text_;
    assert.doesNotMatch(html, /<link rel="stylesheet"|fonts\.googleapis/, p);
    for (const [a] of html.matchAll(/(?<![\w./-])assets\/[^\s"')<]+/g)) { assert.match(a, /\?v=[a-f0-9]{10}$/, p + ' ' + a); assets.add(a); }
  }
  const home = (await b.req('/')).text_;
  assert.match(home, /<img class="kw-hero-img"[^>]*fetchpriority="high"/);
  assert.match(home, /\/assets\/share\.jpg"/, 'link previews keep a plain address');
  const was = config.production;
  config.production = true;
  try {
    for (const a of assets) {
      const r = await b.req('/' + a);
      assert.equal(r.status, 200, a);
      assert.match(r.headers.get('cache-control'), /max-age=31536000, immutable/, a);
    }
    assert.equal((await b.req('/assets/site.js')).headers.get('cache-control'), 'public, max-age=86400');
    assert.equal((await b.req('/assets/site.js?v=0000000000')).headers.get('cache-control'), 'public, max-age=86400');
  } finally { config.production = was; }
});

test('site API lists courses in the set order with fees and no secrets', async () => {
  const r = await new Browser().req('/api/site');
  const j = JSON.parse(r.text_);
  assert.deepEqual(j.courses.map(c => c.slug), ['painting', 'event-decor', 'tailoring', 'ministry', 'music', 'sign-language', 'languages']);
  assert.equal(j.courses[0].fees.full, 27500);
  assert.equal(j.courses[0].fees.registration, 1000);
  assert.equal(j.courses[4].fees.full, 23500);
  assert.equal(j.courses[4].fees.extras[0].amount, 850);
  assert.ok(!/smtp|notify_emails|password|secret/i.test(r.text_));
});

test('an application from the website is saved and staff are alerted', async () => {
  mail.outbox.length = 0;
    const form = { course: 'Painting and Fine Arts', intake: 'Next intake', classTime: 'Weekends', name: 'Amina Wanjiru', phone: '0712 345 678', email: 'amina@example.com', education: 'Secondary (KCSE)', paymentPlan: 'Monthly instalments', registrationCode: 'SLK4ABC123' }; // the registration fee is paid by M-Pesa (Paybill 930591) before applying
  // without agreeing to the privacy notice nothing is kept
  const before = await db.val('SELECT COUNT(*) n FROM applications');
  const noConsent = await new Browser().req('/api/forms/application', { json: form });
  assert.equal(noConsent.status, 400);
  assert.match(JSON.parse(noConsent.text_).error, /tick the box/);
  assert.equal(await db.val('SELECT COUNT(*) n FROM applications'), before);
  const r = await new Browser().req('/api/forms/application', { json: { ...form, consent: true, contactConsent: true } });
  const j = JSON.parse(r.text_);
  assert.equal(j.ok, true);
  ref = j.ref;
  const row = await db.one('SELECT * FROM applications WHERE ref = ?', ref);
  appId = row.id;
  assert.equal(row.name, 'Amina Wanjiru');
  assert.ok(row.consent_at, 'consent time is recorded');
  assert.equal(row.consent_method, 'website');
  assert.equal(row.consent_version, require('../server/util').CONSENT_VERSION);
  await new Promise(r2 => setTimeout(r2, 50));
  assert.ok(mail.outbox.some(m => /New application/.test(m.subject) && m.to === 'kamilishawote@gmail.com'));
  assert.ok(mail.outbox.some(m => m.to === 'amina@example.com' && /received your application/.test(m.subject)));
});

test('bad input and bots are turned away', async () => {
  const b = new Browser();
  assert.equal((await b.req('/api/forms/application', { json: { course: 'X', name: '', phone: '0712' } })).status, 400);
  assert.equal((await b.req('/api/forms/payment', { json: { name: 'A', phone: '0712345678', amount: '100', reference: 'bad code!' } })).status, 400);
  const before = await db.val('SELECT COUNT(*) n FROM applications');
  const hp = await b.req('/api/forms/application', { json: { course: 'X', name: 'Bot', phone: '0712345678', website: 'http://spam' } });
  assert.equal(hp.status, 200);
  assert.equal((await db.val('SELECT COUNT(*) n FROM applications')), before);
});

test('admin needs a sign-in, rejects wrong passwords and forged forms', async () => {
  assert.equal((await staff.req('/admin')).status, 302);
  const bad = await staff.post('/admin/login', { email: 'admin@example.com', password: 'wrong password here' }, '/admin/login');
  assert.equal(bad.status, 400);
  const noCsrf = await staff.req('/admin/login', { form: { email: 'admin@example.com', password: 'correct horse battery' } });
  assert.equal(noCsrf.status, 403);
  const ok = await staff.post('/admin/login', { email: 'admin@example.com', password: 'correct horse battery' }, '/admin/login');
  assert.equal(ok.status, 302);
  const dash = await staff.req('/admin');
  assert.equal(dash.status, 200);
  assert.match(dash.text_, /Grace/);
  assert.match(dash.headers.get('content-security-policy'), /script-src 'self'/);
});

test('staff see, reply to and update an application', async () => {
  const list = await staff.req('/admin/applications?status=new');
  assert.match(list.text_, /Amina Wanjiru/);
  const view = await staff.req('/admin/applications/' + appId);
  assert.match(view.text_, /0712 345 678/);
  mail.outbox.length = 0;
  const sent = await staff.post(`/admin/applications/${appId}/email`, { to: 'amina@example.com', subject: 'Your place', body: 'Hello Amina, you are in.' }, '/admin/applications/' + appId);
  assert.equal(sent.status, 302);
  assert.equal(mail.outbox[0].to, 'amina@example.com');
  const wa = await staff.post(`/admin/applications/${appId}/whatsapp`, { body: 'Habari Amina' }, '/admin/applications/' + appId);
  assert.match(wa.headers.get('location'), /^https:\/\/wa\.me\/254712345678\?text=Habari/);
  await staff.post(`/admin/applications/${appId}/update`, { status: 'admitted', intake: 'Next intake', class_time: 'Weekends', assigned_to: '1' }, '/admin/applications/' + appId);
  assert.equal((await db.one('SELECT status FROM applications WHERE id = ?', appId)).status, 'admitted');
  const csv = await staff.req('/admin/applications?export=csv');
  assert.match(csv.text_, /Amina Wanjiru/);
});

test('a payment confirmed on the website is checked by staff', async () => {
  const r = await new Browser().req('/api/forms/payment', { json: { name: 'Amina Wanjiru', phone: '0712345678', course: 'Painting and Fine Arts', purpose: 'Registration fee', amount: '1000', reference: 'slk4abc123' } });
  assert.equal(JSON.parse(r.text_).ok, true);
  const p = await db.one("SELECT * FROM payments WHERE reference = 'SLK4ABC123'");
  assert.equal(p.application_id, appId);
  assert.equal(p.status, 'pending');
  const dup = await new Browser().req('/api/forms/payment', { json: { name: 'Someone', phone: '0700000000', amount: '1000', reference: 'SLK4ABC123' } });
  assert.equal(JSON.parse(dup.text_).duplicate, true);
  await staff.post(`/admin/payments/${p.id}/status`, { status: 'verified', amount: '1000', application_id: String(appId), note: '' }, '/admin/payments/' + p.id);
  assert.equal((await db.one('SELECT status FROM payments WHERE id = ?', p.id)).status, 'verified');
  // the next step, enrolment, is suggested
  assert.match((await staff.req('/admin/payments/' + p.id)).text_, /enrol them to give them an admission number/);
});

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEElEQVQImWNYFaoERwzEcQDeYxIRoyyujQAAAABJRU5ErkJggg==', 'base64');

test('staff upload, open and remove documents, checked by their content', async () => {
  const page = '/admin/applications/' + appId;
  const up = await staff.upload(page + '/documents', { kind: 'certificate', label: 'KCSE slip' }, { data: PDF, type: 'application/pdf', name: 'kcse.pdf' }, page);
  assert.equal(up.status, 302);
  const d = await db.one('SELECT * FROM documents WHERE application_id = ?', appId);
  assert.equal(d.mime, 'application/pdf');
  assert.equal(d.original_name, 'kcse.pdf');
  assert.match(d.stored_name, /^[a-f0-9]{36}\.pdf$/);
  // a web page renamed to .pdf is refused
  await staff.upload(page + '/documents', { kind: 'other' }, { data: Buffer.from('<html><script>alert(1)</script>'), type: 'application/pdf', name: 'evil.pdf' }, page);
  assert.equal(await db.val('SELECT COUNT(*) FROM documents WHERE application_id = ?', appId), 1);
  // opening it is logged and served safely
  const open = await staff.req('/admin/documents/' + d.id);
  assert.equal(open.status, 200);
  assert.equal(open.headers.get('content-type'), 'application/pdf');
  assert.match(open.headers.get('content-security-policy'), /sandbox/);
  assert.ok(await db.one("SELECT 1 FROM audit WHERE action = 'document.viewed'"));
  assert.match((await staff.req(page)).text_, /Agreed to the privacy notice/);
  // not signed in: no file
  assert.equal((await new Browser().req('/admin/documents/' + d.id)).status, 302);
  // a second one to remove again
  await staff.upload(page + '/documents', { kind: 'photo' }, { data: PNG, type: 'image/png', name: 'me.png' }, page);
  const png = await db.one("SELECT * FROM documents WHERE kind = 'photo'");
  await staff.post(`/admin/documents/${png.id}/delete`, {}, page);
  assert.ok(!(await db.one('SELECT 1 FROM documents WHERE id = ?', png.id)));
  assert.equal(require('fs').existsSync(require('path').join(process.env.DATA_DIR, 'documents', png.stored_name)), false);
});

test('staff-added applications need the applicant to agree first', async () => {
  const v = { name: 'Paper Person', phone: '0722 000 111', course: 'Tailoring and Fashion Design', source: 'walk-in', consent_method: 'paper' };
  const no = await staff.post('/admin/applications/new', v, '/admin/applications/new');
  assert.equal(no.status, 400);
  const ok = await staff.post('/admin/applications/new', { ...v, consent: '1' }, '/admin/applications/new');
  assert.equal(ok.status, 302);
  const a = await db.one("SELECT * FROM applications WHERE name = 'Paper Person'");
  assert.equal(a.consent_method, 'paper');
  assert.equal(a.consent_by, 1);
});

test('enrol the applicant and invite them to the portal', async () => {
  const r = await staff.post('/admin/students/enrol', { application_id: String(appId) }, '/admin/applications/' + appId);
  assert.equal(r.status, 302);
  const s = await db.one('SELECT * FROM students WHERE application_id = ?', appId);
  studentId = s.id;
  assert.match(s.admission_no, /^KW\/\d{4}\/0001$/);
  assert.equal(s.total_fee, 27500, 'the course fee only, without the registration fee');
  // consent and documents carry over, and the admission number is emailed straight away
  assert.ok(s.consent_at);
  assert.ok(s.admission_sent_at);
  assert.equal(await db.val('SELECT COUNT(*) FROM documents WHERE student_id = ?', s.id), 1);
  const welcome = mail.outbox.find(m => m.to === 'amina@example.com' && m.subject.includes(s.admission_no));
  assert.ok(welcome, 'admission email sent');
  assert.match(welcome.text, new RegExp('admission number is: ' + s.admission_no.replace(/\//g, '\\/')));
  // and can be sent again from the student page, or printed as a letter
  mail.outbox.length = 0;
  await staff.post(`/admin/students/${s.id}/admission`, { channel: 'email' }, '/admin/students/' + s.id);
  assert.ok(mail.outbox[0].subject.includes(s.admission_no));
  const wa = await staff.post(`/admin/students/${s.id}/admission`, { channel: 'whatsapp' }, '/admin/students/' + s.id);
  assert.match(wa.headers.get('location'), /^https:\/\/wa\.me\/254712345678\?text=.*KW%2F/);
  const letter = await staff.req(`/admin/students/${s.id}/letter`);
  assert.match(letter.text_, /Letter of admission/);
  assert.ok(letter.text_.includes(s.admission_no));
  const inv = await staff.post(`/admin/students/${studentId}/invite`, { channel: 'link' }, '/admin/students/' + studentId);
  assert.equal(inv.status, 302);
  const page = await staff.req('/admin/students/' + studentId);
  inviteUrl = page.text_.match(/value="(http[^"]+\/portal\/set-password\/[\w-]+)"/)[1];
  assert.ok(inviteUrl);
  mail.outbox.length = 0;
  await staff.post(`/admin/students/${studentId}/invite`, { channel: 'email' }, '/admin/students/' + studentId);
  assert.match(mail.outbox[0].text, /portal\/set-password\//);
  // the newest link replaces the older one
  inviteUrl = mail.outbox[0].text.match(/(http\S+\/portal\/set-password\/[\w-]+)/)[1];
});

test('the student sets a password and sees their details and balance', async () => {
  const stu = new Browser();
  const path = new URL(inviteUrl).pathname;
  const weak = await stu.post(path, { password: 'short', password2: 'short' });
  assert.equal(weak.status, 400);
  const ok = await stu.post(path, { password: 'my portal password', password2: 'my portal password' });
  assert.equal(ok.status, 302);
  const home = await stu.req('/portal');
  assert.equal(home.status, 200);
  assert.match(home.text_, /Amina/);
  assert.match(home.text_, /KES 27,500/); // the course fee: the verified 1,000 registration fee does not reduce it
  // the link works once
  assert.equal((await new Browser().req(path)).status, 410);
  // the student can confirm a payment and send a request
  await stu.post('/portal/fees/confirm', { amount: '5000', reference: 'SLK9XYZ789', purpose: 'Monthly instalment' }, '/portal/fees');
  assert.equal((await db.one("SELECT student_id FROM payments WHERE reference = 'SLK9XYZ789'")).student_id, studentId);
  await stu.post('/portal/requests', { type: 'Admission letter', body: 'For my employer please' }, '/portal/requests');
  assert.ok((await db.one("SELECT 1 FROM messages WHERE student_id = ? AND subject = 'Admission letter'", studentId)));
  // the admission number is up front, and the student sees and adds their own documents
  assert.match(home.text_, /Your admission number/);
  const docs = await stu.req('/portal/documents');
  assert.match(docs.text_, /KCSE slip|Certificate or result slip/);
  const up = await stu.upload('/portal/documents', { kind: 'id' }, { data: PNG, type: 'image/png', name: 'id.png' }, '/portal/documents');
  assert.equal(up.status, 302);
  const mine = await db.one('SELECT * FROM documents WHERE student_id = ? AND by_student', studentId);
  assert.ok(mine);
  assert.equal((await stu.req('/portal/documents/' + mine.id)).status, 200);
  // another student's document is not reachable
  const other = await db.insert("INSERT INTO documents (application_id, kind, original_name, stored_name, mime, size_bytes, sha256) VALUES ((SELECT id FROM applications WHERE name = 'Paper Person'), 'other', 'x.pdf', 'ffffffffffffffffffffffffffffffffffff.pdf', 'application/pdf', 10, 'x')");
  assert.equal((await stu.req('/portal/documents/' + other)).status, 404);
  assert.equal((await stu.req('/portal/letter')).status, 200);
  // the student session does not open the admin, and the staff session does not open the portal
  assert.equal((await stu.req('/admin')).status, 302);
  const staffOnPortal = await staff.req('/portal');
  assert.equal(staffOnPortal.status, 302);
  // sign in again with the admission number
  const again = new Browser();
  const s = await db.one('SELECT admission_no FROM students WHERE id = ?', studentId);
  const login = await again.post('/portal/login', { login: s.admission_no, password: 'my portal password' }, '/portal/login');
  assert.equal(login.headers.get('location'), '/portal');
  // suspended students are signed out
  await staff.post(`/admin/students/${studentId}/update`, { status: 'suspended', name: 'Amina Wanjiru', phone: '0712 345 678', email: 'amina@example.com', course: 'Painting and Fine Arts' }, '/admin/students/' + studentId);
  assert.equal((await again.req('/portal')).status, 302);
});

test('roles limit what staff can open', async () => {
  const bursar = new Browser();
  await bursar.post('/admin/login', { email: 'bursar@example.com', password: 'bursar password 1' }, '/admin/login');
  assert.equal((await bursar.req('/admin/payments')).status, 200);
  assert.equal((await bursar.req('/admin/settings')).status, 403);
  assert.equal((await bursar.req('/admin/users')).status, 403);
  const del = await bursar.post(`/admin/applications/${appId}/delete`, {}, '/admin/payments');
  assert.equal(del.status, 403);
});

test('fee settings change what the website shows', async () => {
  const music = await db.one("SELECT id FROM courses WHERE slug = 'music'");
  await staff.post('/admin/fees/courses/' + music.id, { name: 'Music and Audio Production', sort_order: '5', registration_fee: '1000', full_fee: '24,000', is_open: '1' }, '/admin/fees');
  await staff.post('/admin/fees/payment', { paybill: '123456', account_format: 'Your admission number', fee_rules: 'Rule one', show_fees_public: '1', currency: 'KES' }, '/admin/fees');
  const j = JSON.parse((await new Browser().req('/api/site')).text_);
  assert.equal(j.courses.find(c => c.slug === 'music').fees.full, 24000);
  assert.equal(j.payment.paybill, '123456');
});

test('two-step sign-in protects staff accounts', async () => {
  const setup = await staff.req('/admin/account/two-step');
  const secret = setup.text_.match(/class="code">([A-Z2-7 ]+)</)[1].replace(/\s/g, '');
  const step = Math.floor(Date.now() / 30000);
  await staff.post('/admin/account/two-step', { action: 'enable', code: security.totpAt(secret, step) }, '/admin/account/two-step');
  assert.equal((await db.one('SELECT totp_enabled FROM users WHERE id = 1')).totp_enabled, true);
  const b = new Browser();
  const r = await b.post('/admin/login', { email: 'admin@example.com', password: 'correct horse battery' }, '/admin/login');
  assert.equal(r.headers.get('location'), '/admin/login/code');
  assert.equal((await b.req('/admin')).status, 302); // not signed in until the code is given
  const wrong = await b.post('/admin/login/code', { code: '000000' }, '/admin/login/code');
  assert.equal(wrong.status, 400);
  // the same code cannot be used twice, so use the next time step
  const ok = await b.post('/admin/login/code', { code: security.totpAt(secret, step + 1) }, '/admin/login/code');
  assert.equal(ok.headers.get('location'), '/admin');
  assert.equal((await b.req('/admin')).status, 200);
});

test('too many wrong passwords lock sign-in for a while', async () => {
  const b = new Browser();
  let last;
  for (let i = 0; i < 7; i++) last = await b.post('/admin/login', { email: 'bursar@example.com', password: 'nope nope nope' }, '/admin/login');
  assert.match(last.text_, /Too many tries/);
  const logged = await db.val("SELECT COUNT(*) n FROM audit WHERE action = 'login.failed'");
  assert.ok(logged >= 5);
});

test('stored two-step secrets are encrypted', async () => {
  const u = await db.one('SELECT totp_secret FROM users WHERE id = 1');
  assert.match(u.totp_secret, /^v1\./);
  assert.ok(security.open(u.totp_secret));
});

test('every admin and portal page opens without errors', async () => {
  const msg = (await db.one('SELECT id FROM messages LIMIT 1')).id;
  const pay = (await db.one('SELECT id FROM payments LIMIT 1')).id;
  for (const p of ['/admin', '/admin/applications', '/admin/applications/new', '/admin/applications/' + appId, '/admin/students', '/admin/students/' + studentId,
    '/admin/messages', '/admin/messages/' + msg, '/admin/payments', '/admin/payments/' + pay, '/admin/fees', '/admin/intakes', '/admin/templates',
    '/admin/settings', '/admin/users', '/admin/students/' + studentId + '/letter', '/admin/users/log', '/admin/account', '/admin/account/two-step', '/admin/students?export=csv', '/admin/payments?export=csv']) {
    const r = await staff.req(p);
    assert.equal(r.status, 200, p);
  }
  assert.equal((await staff.req('/admin/nothing-here')).status, 404);
  await db.run("UPDATE students SET status = 'active' WHERE id = ?", studentId);
  const stu = new Browser();
  const s = await db.one('SELECT admission_no FROM students WHERE id = ?', studentId);
  await stu.post('/portal/login', { login: s.admission_no, password: 'my portal password' }, '/portal/login');
  for (const p of ['/portal', '/portal/fees', '/portal/statement', '/portal/requests', '/portal/account', '/portal/documents', '/portal/letter']) {
    const r = await stu.req(p);
    assert.equal(r.status, 200, p);
  }
  for (const p of ['/portal/login', '/portal/forgot']) assert.equal((await new Browser().req(p)).status, 200, p);
});

test('attacks are turned away: SQL injection, scripts, odd form values, forged forms and other people\'s records', async () => {
  const api = new Browser();
  // SQL injection through a public form is stored as plain text and the tables stay intact
  const evil = "Robert'); DROP TABLE students; --";
  const r = await api.req('/api/forms/application', { json: { course: 'Painting and Fine Arts', name: evil, phone: '0799 000 111', registrationCode: 'SQL1NJ3CT0', consent: true } });
  assert.equal(JSON.parse(r.text_).ok, true);
  assert.ok(await db.one('SELECT 1 FROM applications WHERE name = ?', evil));
  assert.ok((await db.val('SELECT COUNT(*) FROM students')) >= 1);
  // ...and through admin search boxes, which match nothing instead of everything
  for (const p of ['/admin/applications', '/admin/students', '/admin/messages', '/admin/payments']) {
    const s = await staff.req(p + '?q=' + encodeURIComponent("' OR '1'='1"));
    assert.equal(s.status, 200, p);
    assert.doesNotMatch(s.text_, /Amina Wanjiru/, p);
  }
  // values that are objects instead of text are refused
  assert.equal((await api.req('/api/forms/application', { json: { course: 'X', name: { $gt: '' }, phone: '0799000111', consent: true } })).status, 400);

  // a script typed into a form shows as text in the admin, never runs
  const xss = '<script>alert(1)</script><img src=x onerror=alert(2)>';
  await api.req('/api/forms/enquiry', { json: { name: xss, phone: '0799 000 222', message: xss } });
  const msg = await db.one('SELECT id FROM messages WHERE name = ?', xss);
  const page = await staff.req('/admin/messages/' + msg.id);
  assert.ok(!page.text_.includes('<script>alert(1)'));
  assert.ok(!page.text_.includes('<img src=x'));
  assert.match(page.text_, /&lt;script&gt;alert\(1\)/);

  // made-up choices like "constructor" are ignored instead of saved or crashing
  for (const bad of ['constructor', '__proto__', 'toString']) {
    const u = await staff.post(`/admin/applications/${appId}/update`, { status: bad, intake: '', class_time: '' }, '/admin/applications/' + appId);
    assert.equal(u.status, 302, bad);
  }
  assert.ok(['admitted', 'enrolled'].includes((await db.one('SELECT status FROM applications WHERE id = ?', appId)).status));
  const pay = await db.one('SELECT id, status FROM payments LIMIT 1');
  assert.equal((await staff.post(`/admin/payments/${pay.id}/status`, { status: '__proto__' }, '/admin/payments/' + pay.id)).status, 302);
  assert.equal((await db.one('SELECT status FROM payments WHERE id = ?', pay.id)).status, pay.status);
  assert.equal((await staff.post('/admin/users/new', { name: 'X', email: 'proto@example.com', role: 'constructor', password: 'long enough password' }, '/admin/users')).status, 302);
  assert.equal((await db.one("SELECT role FROM users WHERE email = 'proto@example.com'")).role, 'admissions');

  // forms without the hidden token are refused, in the admin and the portal
  assert.equal((await staff.req(`/admin/applications/${appId}/delete`, { form: { confirm: '1' } })).status, 403);
  assert.ok(await db.one('SELECT 1 FROM applications WHERE id = ?', appId));
  const stu = new Browser();
  const s = await db.one('SELECT admission_no FROM students WHERE id = ?', studentId);
  await stu.post('/portal/login', { login: s.admission_no, password: 'my portal password' }, '/portal/login');
  assert.equal((await stu.req('/portal/requests', { form: { type: 'Other', body: 'no token' } })).status, 403);

  // signed-out visitors and made-up cookies get nothing
  for (const p of ['/admin/applications', '/admin/students/' + studentId, '/admin/documents/1', '/admin/users']) {
    assert.equal((await new Browser().req(p)).status, 302, p);
  }
  const fake = new Browser(); fake.jar.kw_sid = 'a'.repeat(43); fake.jar.kw_stu = 'b'.repeat(43);
  assert.equal((await fake.req('/admin')).status, 302);
  assert.equal((await fake.req('/portal')).status, 302);

  // a student session opens nothing in the admin, and a student sees only their own records
  assert.equal((await stu.req('/admin/students/' + studentId)).status, 302);
  assert.equal((await stu.req('/admin/documents/1')).status, 302);
  const otherStudent = await db.insert("INSERT INTO students (admission_no, name, phone, course, status) VALUES ('KW/2026/0999', 'Other Person', '0700 999 999', 'Tailoring and Fashion Design', 'active')");
  await db.run("INSERT INTO payments (name, phone, purpose, amount, reference, method, student_id) VALUES ('Other Person', '0700999999', 'Other', 777, 'OTHER77777', 'M-Pesa', ?)", otherStudent);
  const fees = await stu.req('/portal/fees');
  assert.doesNotMatch(fees.text_, /OTHER77777/);
  assert.doesNotMatch((await stu.req('/portal/statement')).text_, /OTHER77777/);

  // a request sent with someone's admission number but a different phone is not filed on their record
  await api.req('/api/forms/request', { json: { name: 'Pretender', phone: '0711 111 111', admissionNo: 'KW/2026/0999', message: 'Change my phone' } });
  assert.equal((await db.one("SELECT student_id FROM messages WHERE name = 'Pretender'")).student_id, null);
  await api.req('/api/forms/request', { json: { name: 'Other Person', phone: '+254 700 999 999', admissionNo: 'kw/2026/0999', message: 'Statement please' } });
  assert.equal((await db.one("SELECT student_id FROM messages WHERE name = 'Other Person'")).student_id, otherStudent);

  // the bursar can look but cannot enrol, delete or change documents
  const bursar = new Browser();
  await bursar.post('/admin/login', { email: 'bursar@example.com', password: 'bursar password 1' }, '/admin/login');
  if ((await bursar.req('/admin')).status === 200) {
    assert.equal((await bursar.post('/admin/students/enrol', { application_id: String(appId) }, '/admin/payments')).status, 403);
    const doc = await db.one('SELECT id FROM documents LIMIT 1');
    if (doc) assert.equal((await bursar.post(`/admin/documents/${doc.id}/delete`, {}, '/admin/payments')).status, 403);
  }
});

test('the registration fee comes with the application and stays separate from the course fee', async () => {
  await db.run('DELETE FROM hits'); // earlier tests used up this connection's hourly form allowance
  // a Paybill is published (earlier test), so the M-Pesa code for the registration fee is required
  const form = { course: 'Art of Event Decor', name: 'Wanjiku Reg', phone: '0711 222 333', consent: true };
  const none = await new Browser().req('/api/forms/application', { json: form });
  assert.equal(none.status, 400);
  assert.match(JSON.parse(none.text_).error, /M-Pesa code/);
  const bad = await new Browser().req('/api/forms/application', { json: { ...form, registrationCode: 'abc' } });
  assert.equal(bad.status, 400);
  const ok = await new Browser().req('/api/forms/application', { json: { ...form, registrationCode: 'reg1abc234' } });
  assert.equal(JSON.parse(ok.text_).ok, true);
  const app = await db.one("SELECT * FROM applications WHERE name = 'Wanjiku Reg'");
  const pay = await db.one("SELECT * FROM payments WHERE reference = 'REG1ABC234'");
  assert.equal(pay.application_id, app.id);
  assert.equal(pay.purpose, 'Registration fee');
  assert.equal(pay.amount, 1000);
  assert.equal(pay.status, 'pending');
  // the same code cannot be used for a second application
  const again = await new Browser().req('/api/forms/application', { json: { ...form, name: 'Someone Else', registrationCode: 'REG1ABC234' } });
  assert.equal(again.status, 400);
  assert.ok(!(await db.one("SELECT 1 FROM applications WHERE name = 'Someone Else'")));
  // no enrolment until the fee is verified
  const page = '/admin/applications/' + app.id;
  await staff.post('/admin/students/enrol', { application_id: String(app.id) }, page);
  assert.ok(!(await db.one('SELECT 1 FROM students WHERE application_id = ?', app.id)));
  // a course fee payment does not count as the registration fee
  await db.run("INSERT INTO payments (name, amount, purpose, reference, status, verified_at, application_id) VALUES ('Wanjiku Reg', 5000, 'Full course fee', 'CRS1FEE001', 'verified', now(), ?)", app.id);
  await staff.post('/admin/students/enrol', { application_id: String(app.id) }, page);
  assert.ok(!(await db.one('SELECT 1 FROM students WHERE application_id = ?', app.id)));
  await staff.post(`/admin/payments/${pay.id}/status`, { status: 'verified', amount: '1000', application_id: String(app.id), note: '' }, '/admin/payments/' + pay.id);
  await staff.post('/admin/students/enrol', { application_id: String(app.id) }, page);
  const st = await db.one('SELECT * FROM students WHERE application_id = ?', app.id);
  assert.ok(st);
  assert.equal(st.total_fee, 30000, 'course fee only');
  // the 1,000 is not counted towards the course fee: 30,000 less the 5,000 course payment
  const fees = await require('../server/students').feeSummary(st);
  assert.equal(fees.paid, 5000);
  assert.equal(fees.balance, 25000);
  assert.equal(fees.registration.paid, 1000);
  assert.ok(fees.registration.verified);
  const view = await staff.req('/admin/students/' + st.id);
  assert.match(view.text_, /Registration fee \(separate, not refundable\): KES 1,000 verified/);
});

test('fees are fixed at enrolment and the portal shows what is due next', async () => {
  const students = require('../server/students');
  // the plan maths: 30,000 in three monthly instalments from 1 November, 12,000 paid, on 21 December
  const plan = students.feePlan({ total_fee: 30000, payment_plan: 'monthly', monthly_fee: 10000, fees_start: '2026-11-01' }, 12000, '2026-12-21');
  assert.deepEqual(plan.next, { number: 2, of: 3, date: '2026-12-01', amount: 8000 });
  assert.equal(plan.dueNow, 8000);
  assert.deepEqual(plan.items.map(x => x.status), ['paid', 'overdue', 'upcoming']);
  assert.equal(students.feePlan({ total_fee: 30000, payment_plan: 'full', fees_start: '2026-11-01' }, 5000, '2026-12-21').dueNow, 25000);
  assert.equal(students.addMonths('2027-01-31', 1), '2027-02-28');
  // with no monthly fee set, the course fee is split into three
  assert.equal(students.feePlan({ total_fee: 25500, fees_start: '2027-01-10' }, 0, '2026-12-21').next.amount, 8500);

  // a later change to the course fee does not reach the enrolled student
  const st = await db.one("SELECT * FROM students WHERE name = 'Wanjiku Reg'");
  assert.equal(st.total_fee, 30000);
  assert.equal(st.payment_plan, 'monthly');
  assert.equal(st.monthly_fee, 10000);
  assert.ok(st.fees_start);
  await db.run("UPDATE courses SET full_fee = 35000, monthly_fee = 12000 WHERE name = 'Art of Event Decor'");
  const after = await db.one('SELECT total_fee, monthly_fee FROM students WHERE id = ?', st.id);
  assert.deepEqual([after.total_fee, after.monthly_fee], [30000, 10000]);
  await db.run("UPDATE courses SET full_fee = 30000, monthly_fee = 10000 WHERE name = 'Art of Event Decor'");

  // staff can change one student's plan
  await staff.post(`/admin/students/${st.id}/update`, { name: st.name, phone: st.phone, email: '', course: st.course, status: 'active', total_fee: '30000', payment_plan: 'monthly', monthly_fee: '10000', fees_start: '2026-11-01' }, '/admin/students/' + st.id);
  assert.equal((await db.one('SELECT fees_start FROM students WHERE id = ?', st.id)).fees_start, '2026-11-01');

  // the student sees the next payment, the instalments and a place to pay
  await db.run('UPDATE students SET password_hash = ? WHERE id = ?', auth.hashPassword('wanjiku portal password'), st.id);
  const stu = new Browser();
  await stu.post('/portal/login', { login: st.admission_no, password: 'wanjiku portal password' }, '/portal/login');
  const home = await stu.req('/portal');
  assert.match(home.text_, /due now/);
  const fees = await stu.req('/portal/fees');
  assert.match(fees.text_, /Instalment 3/);
  assert.match(fees.text_, /Pay now/);
  assert.match(fees.text_, /Paste the M-Pesa message/);
  assert.match(fees.text_, /later changes to course fees do not change them/i);

  // pasting the M-Pesa message is enough: the code and amount are read from it
  const sms = 'TLC7QWE123 Confirmed. Ksh10,000.00 sent to KAMILISHA WOTE for account KW20260002 on 21/12/26 at 10:15 AM. New M-PESA balance is Ksh2,300.00.';
  await stu.post('/portal/fees/confirm', { message: sms, purpose: 'Monthly instalment' }, '/portal/fees');
  const pasted = await db.one("SELECT * FROM payments WHERE reference = 'TLC7QWE123'");
  assert.equal(pasted.amount, 10000);
  assert.equal(pasted.student_id, st.id);
  assert.equal(pasted.status, 'pending');
  assert.match(pasted.note, /Confirmed\. Ksh10,000/);

  // without the M-Pesa keys there is no prompt, only the Paybill steps
  const mpesa = require('../server/mpesa');
  assert.equal(mpesa.ready(), false);
  const off = await stu.post('/portal/fees/mpesa', { amount: '5000', phone: '0711222333' }, '/portal/fees');
  assert.equal(off.status, 400);

  // with keys, the prompt goes to Safaricom (a fake here) and the answer records the payment
  const config = require('../server/config');
  const saved = { mpesa: { ...config.mpesa }, publicUrl: config.publicUrl };
  Object.assign(config.mpesa, { shortcode: '174379', consumerKey: 'k', consumerSecret: 's', passkey: 'p', callbackToken: 'cbtoken1234567890cbtoken12345678' });
  config.publicUrl = 'https://kw.example';
  const sent = [];
  const realFetch = mpesa.api.fetch;
  mpesa.api.fetch = async (url, opts = {}) => {
    sent.push({ url, opts });
    if (/oauth/.test(url)) return new Response(JSON.stringify({ access_token: 'tok', expires_in: '3599' }), { status: 200 });
    return new Response(JSON.stringify({ ResponseCode: '0', CheckoutRequestID: 'ws_CO_TEST_1', MerchantRequestID: 'm1' }), { status: 200 });
  };
  try {
    assert.equal(mpesa.ready(), true);
    const r = await stu.post('/portal/fees/mpesa', { amount: '5000', phone: '0711 222 333' }, '/portal/fees');
    assert.equal(r.status, 302);
    const push = JSON.parse(sent.find(x => /stkpush/.test(x.url)).opts.body);
    assert.equal(push.PhoneNumber, '254711222333');
    assert.equal(push.Amount, 5000);
    assert.equal(push.CallBackURL, 'https://kw.example/api/mpesa/callback/cbtoken1234567890cbtoken12345678');
    assert.equal(push.AccountReference, st.admission_no.replace(/\//g, ''));
    assert.match((await stu.req('/portal/fees')).text_, /Enter your M-Pesa PIN/);
    const cb = (receipt, amount, code = 0) => ({ Body: { stkCallback: { MerchantRequestID: 'm1', CheckoutRequestID: 'ws_CO_TEST_1', ResultCode: code, ResultDesc: code ? 'Request cancelled by user' : 'The service request is processed successfully.',
      CallbackMetadata: { Item: [{ Name: 'Amount', Value: amount }, { Name: 'MpesaReceiptNumber', Value: receipt }, { Name: 'PhoneNumber', Value: 254711222333 }] } } } });
    // a wrong address is ignored
    assert.equal((await new Browser().req('/api/mpesa/callback/wrong', { json: cb('TLD1STK001', 5000) })).status, 404);
    assert.ok(!(await db.one("SELECT 1 FROM payments WHERE reference = 'TLD1STK001'")));
    // the right answer becomes a verified payment for this student
    const ok = await new Browser().req('/api/mpesa/callback/cbtoken1234567890cbtoken12345678', { json: cb('TLD1STK001', 5000) });
    assert.equal(JSON.parse(ok.text_).ResultCode, 0);
    const p = await db.one("SELECT * FROM payments WHERE reference = 'TLD1STK001'");
    assert.equal(p.status, 'verified');
    assert.equal(p.student_id, st.id);
    assert.equal(p.source, 'mpesa');
    // the same answer again changes nothing
    await new Browser().req('/api/mpesa/callback/cbtoken1234567890cbtoken12345678', { json: cb('TLD1STK001', 5000) });
    assert.equal(await db.val("SELECT COUNT(*) FROM payments WHERE reference = 'TLD1STK001'"), 1);
    assert.match((await stu.req('/portal/fees')).text_, /Received: KES 5,000, M-Pesa TLD1STK001/);
    const fs2 = await students.feeSummary(await db.one('SELECT * FROM students WHERE id = ?', st.id));
    assert.equal(fs2.paid, 10000); // the 5,000 course payment from before and this one; the pasted one is still being checked
  } finally {
    mpesa.api.fetch = realFetch;
    Object.assign(config.mpesa, saved.mpesa);
    config.publicUrl = saved.publicUrl;
  }
});

test('the fees owed list shows who owes and emails a reminder', async () => {
  const st = await db.one("SELECT * FROM students WHERE name = 'Wanjiku Reg'");
  await db.run("UPDATE students SET email = 'wanjiku@example.com', last_reminded_at = NULL WHERE id = ?", st.id);
  const list = await staff.req('/admin/owed?show=all');
  assert.equal(list.status, 200);
  assert.match(list.text_, /Wanjiku Reg/);
  assert.match(list.text_, /wa\.me\/254/);
  const csv = await staff.req('/admin/owed?show=all&export=csv');
  assert.match(csv.headers.get('content-type'), /csv/);
  assert.match(csv.text_, /Wanjiku Reg/);
  mail.outbox.length = 0;
  const r = await staff.post(`/admin/owed/${st.id}/remind`, {}, '/admin/owed?show=all');
  assert.equal(r.status, 302);
  const m = mail.outbox.find(x => x.to === 'wanjiku@example.com');
  assert.ok(m, 'reminder emailed');
  assert.match(m.text, /KES [\d,]+/);
  assert.match(m.text, /Paybill \d+/);
  assert.ok((await db.one('SELECT last_reminded_at FROM students WHERE id = ?', st.id)).last_reminded_at);
  // anyone reminded in the last few days is skipped by "email everyone"
  mail.outbox.length = 0;
  await staff.post('/admin/owed/remind-all', {}, '/admin/owed');
  assert.ok(!mail.outbox.some(x => x.to === 'wanjiku@example.com'));
});

test('receipts are printed for checked payments only, and students see only their own', async () => {
  const st = await db.one("SELECT * FROM students WHERE name = 'Wanjiku Reg'");
  const ok = await db.one("SELECT * FROM payments WHERE reference = 'TLD1STK001'");
  const pending = await db.one("SELECT * FROM payments WHERE reference = 'TLC7QWE123'");
  const r = await staff.req(`/admin/payments/${ok.id}/receipt`);
  assert.equal(r.status, 200);
  assert.match(r.text_, new RegExp('RCT-\\d{4}-' + String(ok.id).padStart(6, '0')));
  assert.match(r.text_, /TLD1STK001/);
  assert.equal((await staff.req(`/admin/payments/${pending.id}/receipt`)).status, 302);
  const wanjiku = new Browser();
  await wanjiku.post('/portal/login', { login: st.admission_no, password: 'wanjiku portal password' }, '/portal/login');
  assert.match((await wanjiku.req('/portal/fees')).text_, new RegExp(`/portal/receipts/${ok.id}`));
  const own = await wanjiku.req(`/portal/receipts/${ok.id}`);
  assert.equal(own.status, 200);
  assert.match(own.text_, /TLD1STK001/);
  assert.equal((await wanjiku.req(`/portal/receipts/${pending.id}`)).status, 302);
  // another student cannot open it
  const amina = new Browser();
  const a = await db.one('SELECT admission_no FROM students WHERE id = ?', studentId);
  await amina.post('/portal/login', { login: a.admission_no, password: 'my portal password' }, '/portal/login');
  const other = await amina.req(`/portal/receipts/${ok.id}`);
  assert.equal(other.status, 302);
  assert.ok(!/TLD1STK001/.test(other.text_));
});

test('marks, final results and certificates', async () => {
  await db.run('DELETE FROM hits'); // many requests in a row from one address
  const results = require('../server/results');
  assert.deepEqual(results.compute([{ id: 1, kind: 'practical', max_score: 100, weight: 70 }, { id: 2, kind: 'theory', max_score: 50, weight: 30 }], { 1: 80, 2: 40 }),
    { pct: 80, complete: true, grade: 'Distinction', passed: true, practicalShare: 70, entered: 2 });
  const st = await db.one('SELECT * FROM students WHERE id = ?', studentId);
  const course = await db.one('SELECT id FROM courses WHERE name = ?', st.course);
  const sheet = '/admin/results/course/' + course.id;
  await staff.post(sheet + '/assessments', { name: 'Practical project', kind: 'practical', max_score: '100', weight: '70' }, sheet);
  await staff.post(sheet + '/assessments', { name: 'Theory test', kind: 'theory', max_score: '50', weight: '30' }, sheet);
  const [pr, th] = await db.all('SELECT id FROM assessments WHERE course = ? ORDER BY id', st.course);
  assert.ok(pr && th);
  // above the maximum, or not a number, is not saved
  await staff.post(sheet + '/marks', { [`m_${st.id}_${pr.id}`]: '101', [`m_${st.id}_${th.id}`]: 'abc' }, sheet);
  assert.equal(await db.val('SELECT COUNT(*) FROM marks WHERE student_id = ?', st.id), 0);
  // a student of another course is ignored
  const other = await db.one("SELECT id FROM students WHERE name = 'Wanjiku Reg'");
  await staff.post(sheet + '/marks', { [`m_${other.id}_${pr.id}`]: '50' }, sheet);
  assert.equal(await db.val('SELECT COUNT(*) FROM marks WHERE student_id = ?', other.id), 0);
  await staff.post(sheet + '/marks', { [`m_${st.id}_${pr.id}`]: '80', [`m_${st.id}_${th.id}`]: '40' }, sheet);
  assert.equal(await db.val('SELECT COUNT(*) FROM marks WHERE student_id = ?', st.id), 2);
  assert.match((await staff.req(sheet)).text_, /Distinction/);

  // no certificate while fees are owed, not even for an administrator
  const fees = await require('../server/students').feeSummary(st);
  assert.ok(fees.balance > 0);
  await staff.post(`/admin/results/student/${st.id}/complete`, { override: '1' }, '/admin/students/' + st.id);
  assert.equal((await db.one('SELECT certificate_no FROM students WHERE id = ?', st.id)).certificate_no, null);
  // once the fees are cleared it is issued, numbered and locked
  await db.run("INSERT INTO payments (student_id, name, phone, amount, method, reference, purpose, status, source, created_at, verified_at) VALUES (?, ?, ?, ?, 'M-Pesa', 'TLZ9CLEAR01', 'Full course fee', 'verified', 'staff', now(), now())",
    st.id, st.name, st.phone, fees.balance);
  await staff.post(`/admin/results/student/${st.id}/complete`, {}, '/admin/students/' + st.id);
  const done = await db.one('SELECT * FROM students WHERE id = ?', st.id);
  assert.match(done.certificate_no, /^KW\/CERT\/\d{4}\/0001$/);
  assert.equal(done.status, 'completed');
  assert.equal(done.final_grade, 'Distinction');
  assert.equal(done.final_score, 80);
  await staff.post(sheet + '/marks', { [`m_${st.id}_${pr.id}`]: '10' }, sheet);
  assert.equal(await db.val('SELECT score FROM marks WHERE student_id = ? AND assessment_id = ?', st.id, pr.id), 80);
  const cert = await staff.req(`/admin/results/student/${st.id}/certificate`);
  assert.equal(cert.status, 200);
  assert.ok(cert.text_.includes(done.certificate_no));
  // the student sees the results and can print the certificate
  const stu = new Browser();
  await stu.post('/portal/login', { login: st.admission_no, password: 'my portal password' }, '/portal/login');
  const res = await stu.req('/portal/results');
  assert.equal(res.status, 200);
  assert.match(res.text_, /Distinction/);
  const pc = await stu.req('/portal/certificate');
  assert.equal(pc.status, 200);
  assert.ok(pc.text_.includes(done.certificate_no));
  // a student without a certificate is sent back
  const w = new Browser();
  const wr = await db.one("SELECT admission_no FROM students WHERE name = 'Wanjiku Reg'");
  await w.post('/portal/login', { login: wr.admission_no, password: 'wanjiku portal password' }, '/portal/login');
  assert.equal((await w.req('/portal/certificate')).status, 302);
});

test('staff publish news, events, photos and trainers to the website', async () => {
  await db.run('DELETE FROM hits'); // many requests in a row from one address
  await staff.post('/admin/content/posts/new', { kind: 'news', title: 'Graduation photos are up', body: 'See the gallery.', published: '1' }, '/admin/content');
  await staff.post('/admin/content/posts/new', { kind: 'news', title: 'Draft only', published: '0' }, '/admin/content');
  await staff.post('/admin/content/posts/new', { kind: 'event', title: 'Open day', event_date: '2099-03-14', location: 'Main hall', published: '1' }, '/admin/content');
  await staff.post('/admin/content/posts/new', { kind: 'event', title: 'No date', published: '1' }, '/admin/content');
  assert.ok(!(await db.one("SELECT 1 FROM posts WHERE title = 'No date'")), 'an event needs a date');
  const png = PNG;
  // a file pretending to be a photo is refused
  await staff.upload('/admin/content/photos/new', { category: 'Graduation', caption: 'Fake' }, { data: Buffer.from('<script>alert(1)</script>'), type: 'image/png', name: 'x.png' }, '/admin/content');
  assert.ok(!(await db.one("SELECT 1 FROM gallery WHERE caption = 'Fake'")));
  await staff.upload('/admin/content/photos/new', { category: 'Graduation', caption: 'Class of 2026', published: '1' }, { data: png, type: 'image/png', name: 'grad.png' }, '/admin/content');
  const photo = await db.one("SELECT * FROM gallery WHERE caption = 'Class of 2026'");
  assert.ok(photo);
  await staff.upload('/admin/content/trainers/new', { name: 'Mary Atieno', title: 'Head of Tailoring', phone: '0711000111', email: 'mary@example.com', bio: 'Twenty years in fashion.', show_on_site: '1', sort_order: '1' }, { data: png, type: 'image/png', name: 'mary.png' }, '/admin/content');
  await staff.upload('/admin/content/trainers/new', { name: 'Hidden Trainer', sort_order: '2' }, null, '/admin/content');
  const page = await staff.req('/admin/content');
  assert.equal(page.status, 200);
  assert.match(page.text_, /Mary Atieno/);

  const api = await new Browser().req('/api/content');
  const j = JSON.parse(api.text_);
  assert.deepEqual(j.news.map(n => n.title), ['Graduation photos are up']);
  assert.deepEqual(j.events.map(e => [e.title, e.date, e.location]), [['Open day', '2099-03-14', 'Main hall']]);
  assert.deepEqual(j.gallery, [{ category: 'Graduation', caption: 'Class of 2026', url: '/media/' + photo.stored_name }]);
  assert.deepEqual(j.trainers.map(t => t.name), ['Mary Atieno']);
  assert.ok(!/0711000111|mary@example\.com/.test(api.text_), 'trainer contacts stay private');
  const img = await new Browser().req('/media/' + photo.stored_name);
  assert.equal(img.status, 200);
  assert.match(img.headers.get('content-type'), /image\/png/);
  assert.equal(img.headers.get('x-content-type-options'), 'nosniff');
  for (const p of ['/media/../.env', '/media/' + photo.stored_name.replace('.png', '.svg'), '/media/abc.png']) assert.equal((await new Browser().req(p)).status, 404, p);

  // hiding and deleting take things off the site, and the photo file goes too
  await staff.post(`/admin/content/photos/${photo.id}`, { category: 'Graduation', caption: 'Class of 2026', sort_order: '1' }, '/admin/content');
  assert.equal(JSON.parse((await new Browser().req('/api/content')).text_).gallery.length, 0);
  await staff.post(`/admin/content/photos/${photo.id}`, { delete: '1' }, '/admin/content');
  assert.equal((await new Browser().req('/media/' + photo.stored_name)).status, 404);
  const post = await db.one("SELECT id FROM posts WHERE title = 'Open day'");
  await staff.post(`/admin/content/posts/${post.id}`, { delete: '1' }, '/admin/content');
  assert.equal(JSON.parse((await new Browser().req('/api/content')).text_).events.length, 0);

  // a photo for a course replaces its picture on the website, and removing it brings the first one back
  const photosNow = async () => JSON.parse((await new Browser().req('/api/site')).text_).photos;
  assert.deepEqual(await photosNow(), {});
  await staff.upload('/admin/content/pictures/tailoring', {}, { data: Buffer.from('not a picture'), type: 'image/png', name: 'x.png' }, '/admin/content');
  assert.deepEqual(await photosNow(), {}, 'only real pictures are accepted');
  await staff.upload('/admin/content/pictures/tailoring', {}, { data: png, type: 'image/png', name: 'a.png' }, '/admin/content');
  const first = (await photosNow()).tailoring;
  assert.equal((await new Browser().req(first)).status, 200);
  await staff.upload('/admin/content/pictures/tailoring', {}, { data: png, type: 'image/png', name: 'b.png' }, '/admin/content');
  const second = (await photosNow()).tailoring;
  assert.notEqual(second, first);
  assert.equal((await new Browser().req(first)).status, 404, 'the replaced photo is deleted');
  await staff.upload('/admin/content/pictures/no-such-place', {}, { data: png, type: 'image/png', name: 'c.png' }, '/admin/content');
  await staff.upload('/admin/content/pictures/tailoring', { remove: '1' }, null, '/admin/content');
  assert.deepEqual(await photosNow(), {});
  assert.equal((await new Browser().req(second)).status, 404);

  // the bursar cannot change the website or results
  const bursar = new Browser();
  await bursar.post('/admin/login', { email: 'bursar@example.com', password: 'bursar password 1' }, '/admin/login');
  assert.equal((await bursar.req('/admin/content')).status, 403);
  assert.equal((await bursar.req('/admin/results')).status, 403);
  assert.equal((await bursar.req('/admin/owed')).status, 200);
  for (const p of ['/admin/owed', '/admin/results', '/admin/content', '/admin/users/log']) assert.equal((await staff.req(p)).status, 200, p);
});

test('amounts typed with cents are not read as a hundred times more', () => {
  const { toInt } = require('../server/util');
  assert.equal(toInt('5,000.00'), 5000);
  assert.equal(toInt('KES 5000.5'), 5000);
  assert.equal(toInt('5000.'), 5000);
  assert.equal(toInt('27,500'), 27500);
  assert.equal(toInt(12), 12);
  assert.equal(toInt(''), null);
});

test('student requests are carried out or declined from the admin, and refunds come off what was paid', async () => {
  await db.run('DELETE FROM hits');
  const students = require('../server/students');
  let st = await db.one("SELECT * FROM students WHERE name = 'Wanjiku Reg'");
  const stu = new Browser();
  await stu.post('/portal/login', { login: st.admission_no, password: 'wanjiku portal password' }, '/portal/login');
  const ask = (form) => stu.post('/portal/requests', form, '/portal/requests');
  const last = () => db.one("SELECT * FROM messages WHERE student_id = ? AND kind = 'request' ORDER BY id DESC LIMIT 1", st.id);

  // the student asks for a new class time; the answers are kept with the request
  await ask({ type: 'Change of class time', class_time: 'Evening classes', body: 'I got a day job.' });
  const m1 = await last();
  assert.equal(m1.subject, 'Change of class time');
  assert.deepEqual(JSON.parse(m1.details), { class_time: 'Evening classes' });
  await ask({ type: 'Change of class time', class_time: 'Weekend classes' });
  assert.equal((await last()).id, m1.id, 'one open request of a kind at a time');
  await ask({ type: 'Switch course', course: 'Not a course' });
  assert.equal((await last()).id, m1.id, 'unknown course refused');

  // staff carry it out from the message and the student is told
  const page = await staff.req('/admin/messages/' + m1.id);
  assert.equal(page.status, 200);
  assert.match(page.text_, /Carry it out/);
  mail.outbox.length = 0;
  await staff.post(`/admin/students/${st.id}/change`, { action: 'class_time', class_time: 'Evening classes', request_id: m1.id, from: 'message', notify: '1' }, '/admin/messages/' + m1.id);
  assert.equal((await db.one('SELECT class_time FROM students WHERE id = ?', st.id)).class_time, 'Evening classes');
  const d1 = await db.one('SELECT * FROM messages WHERE id = ?', m1.id);
  assert.equal(d1.decision, 'done');
  assert.equal(d1.status, 'closed');
  assert.match(d1.outcome, /to Evening classes/);
  assert.ok(mail.outbox.some(x => x.to === 'wanjiku@example.com' && /Evening classes/.test(x.text)));
  assert.match((await stu.req('/portal/requests')).text_, /to Evening classes/);
  // doing it twice changes nothing
  await staff.post(`/admin/students/${st.id}/change`, { action: 'class_time', class_time: 'Day classes', request_id: m1.id, from: 'message' }, '/admin/messages/' + m1.id);
  assert.equal((await db.one('SELECT class_time FROM students WHERE id = ?', st.id)).class_time, 'Evening classes');

  // switching course: the new course fee applies and what was paid carries over
  const before = await students.feeSummary(st);
  await ask({ type: 'Switch course', course: 'Tailoring and Dressmaking' });
  const m2 = await last();
  await staff.post(`/admin/students/${st.id}/change`, { action: 'course', course: 'Tailoring and Dressmaking', total_fee: '', request_id: m2.id }, '/admin/students/' + st.id);
  st = await db.one('SELECT * FROM students WHERE id = ?', st.id);
  const tailoring = await db.one("SELECT full_fee FROM courses WHERE name = 'Tailoring and Dressmaking'");
  assert.equal(st.course, 'Tailoring and Dressmaking');
  assert.equal(st.total_fee, tailoring.full_fee);
  const after = await students.feeSummary(st);
  assert.equal(after.paid, before.paid);
  assert.equal(after.balance, tailoring.full_fee - before.paid);
  assert.match((await db.one('SELECT outcome FROM messages WHERE id = ?', m2.id)).outcome, /carries over/);

  // refunds: only course money already paid, never the registration fee, and each reference once
  await ask({ type: 'Refund', amount: '2,000', refund_phone: '0711 222 333', body: 'Overpaid' });
  const m3 = await last();
  assert.deepEqual(JSON.parse(m3.details), { amount: 2000, refund_phone: '0711 222 333' });
  await staff.post(`/admin/students/${st.id}/change`, { action: 'refund', amount: String(before.paid + 1), method: 'M-Pesa', reference: 'TRF1REF000', request_id: m3.id }, '/admin/students/' + st.id);
  assert.equal(await db.val('SELECT COUNT(*) FROM refunds WHERE student_id = ?', st.id), 0);
  await staff.post(`/admin/students/${st.id}/change`, { action: 'refund', amount: '2000', method: 'M-Pesa', reference: '', request_id: m3.id }, '/admin/students/' + st.id);
  assert.equal(await db.val('SELECT COUNT(*) FROM refunds WHERE student_id = ?', st.id), 0, 'M-Pesa refunds need the reference');
  // the bursar can record refunds but not change a course or class time
  const bursar = new Browser();
  await bursar.post('/admin/login', { email: 'bursar@example.com', password: 'bursar password 1' }, '/admin/login');
  assert.equal((await bursar.post(`/admin/students/${st.id}/change`, { action: 'class_time', class_time: 'Day classes' }, '/admin/students/' + st.id)).status, 403);
  await bursar.post(`/admin/students/${st.id}/change`, { action: 'refund', amount: '2000', method: 'M-Pesa', reference: 'trf1ref001', request_id: m3.id }, '/admin/students/' + st.id);
  const refund = await db.one('SELECT * FROM refunds WHERE student_id = ?', st.id);
  assert.equal(refund.amount, 2000);
  assert.equal(refund.reference, 'TRF1REF001');
  assert.equal(refund.request_id, m3.id);
  // the student's statement lists the refund, so its rows add up to the balance shown
  const statement = (await stu.req('/portal/statement')).text_;
  assert.match(statement, /Refund paid back to you \(M-Pesa\)[\s\S]*?TRF1REF001[\s\S]*?\+ KES 2,000/);
  assert.equal((await students.feeSummary(st)).paid, before.paid - 2000);
  assert.equal((await db.one('SELECT decision FROM messages WHERE id = ?', m3.id)).decision, 'done');
  await staff.post(`/admin/students/${st.id}/change`, { action: 'refund', amount: '100', method: 'M-Pesa', reference: 'TRF1REF001' }, '/admin/students/' + st.id);
  assert.equal(await db.val('SELECT COUNT(*) FROM refunds WHERE student_id = ?', st.id), 1, 'the same reference is not recorded twice');

  // declining, with the reason the student sees
  await ask({ type: 'Defer to a later intake', body: 'Travelling' });
  const m4 = await last();
  await staff.post(`/admin/students/${st.id}/requests/${m4.id}/decline`, { reason: 'Please call us first so we can find the right intake.' }, '/admin/students/' + st.id);
  const d4 = await db.one('SELECT * FROM messages WHERE id = ?', m4.id);
  assert.equal(d4.decision, 'declined');
  const reqPage = await stu.req('/portal/requests');
  assert.match(reqPage.text_, /Not approved/);
  assert.match(reqPage.text_, /Please call us first/);

  // another student's request cannot be closed through this student
  const other = await db.insert("INSERT INTO messages (kind, subject, student_id, body) VALUES ('request', 'Other', ?, 'x')", studentId);
  await staff.post(`/admin/students/${st.id}/change`, { action: 'done', note: 'ok', request_id: other }, '/admin/students/' + st.id);
  assert.equal((await db.one('SELECT decision FROM messages WHERE id = ?', other)).decision, null);

  // the student page shows the requests and the changes tab
  const sp = await staff.req('/admin/students/' + st.id);
  assert.equal(sp.status, 200);
  assert.match(sp.text_, /Switch course/);
  assert.match(sp.text_, /TRF1REF001/);

  // deferring keeps portal access; withdrawing ends it
  await staff.post(`/admin/students/${st.id}/change`, { action: 'defer', intake: '' }, '/admin/students/' + st.id);
  assert.equal((await db.one('SELECT status FROM students WHERE id = ?', st.id)).status, 'deferred');
  assert.equal((await stu.req('/portal')).status, 200);
  await staff.post(`/admin/students/${st.id}/change`, { action: 'withdraw' }, '/admin/students/' + st.id);
  assert.equal((await db.one('SELECT status FROM students WHERE id = ?', st.id)).status, 'left');
  assert.equal((await stu.req('/portal')).status, 302);
});

/** Stands in for the Gmail connection: a list of { uid, seen, days, raw }. */
function fakeInbox(emails, uidValidity = 7n) {
  return {
    on() {}, async connect() {}, async logout() {}, close() {},
    async mailboxOpen(name, opts) { assert.equal(name, 'INBOX'); assert.equal(opts.readOnly, true); return { uidValidity, uidNext: Math.max(0, ...emails.map(e => e.uid)) + 1 }; },
    async search(q) {
      if (q.uid) { // like a real server, "n:*" gives the newest email even when it is older than n
        const from = Number(q.uid.split(':')[0]), top = Math.max(...emails.map(e => e.uid));
        return emails.map(e => e.uid).filter(n => n >= from || n === top);
      }
      return emails.filter(e => !e.seen && Date.now() - (e.days || 0) * 86400000 >= q.since).map(e => e.uid);
    },
    async fetchOne(uid) { const e = emails.find(x => x.uid === Number(uid)); return { uid: e.uid, internalDate: new Date(Date.now() - (e.days || 0) * 86400000), source: Buffer.from(e.raw.replace(/\n/g, '\r\n')) }; },
  };
}

test('emails to the school inbox appear in Messages, once, without newsletters or automatic emails', async () => {
  const inbox = require('../server/inbox');
  const email = (from, subject, id, extra = '', body = 'Hello') => `From: ${from}\nTo: kamilishawote@gmail.com\nSubject: ${subject}\nMessage-ID: <${id}@mail.example>\n${extra}\n${body}\n`;
  const applicant = await db.one("SELECT * FROM applications WHERE ref = ?", ref);
  const list = [
    { uid: 1, days: 40, raw: email('Old <old@example.com>', 'Too old', 'a1') },
    { uid: 2, seen: true, raw: email('Read <read@example.com>', 'Already read', 'a2') },
    { uid: 3, raw: email(`Amina W <${applicant.email.toUpperCase()}>`, 'My certificates', 'a3', 'Content-Type: multipart/mixed; boundary=B\n', '--B\nContent-Type: text/html\n\n<style>p{}</style><p>See attached</p><script>alert(1)</script>\n--B\nContent-Type: application/pdf; name="kcse.pdf"\nContent-Disposition: attachment; filename="kcse.pdf"\n\nx\n--B--') },
    { uid: 4, raw: email('Shop <news@shop.example>', 'Sale', 'a4', 'List-Unsubscribe: <https://shop.example/u>\n') },
    { uid: 5, raw: email('Google <no-reply@accounts.google.com>', 'Security code 123456', 'a5') },
    { uid: 6, raw: email('Kamilisha Wote <kamilishawote@gmail.com>', 'New application: Painting', 'a6') },
  ];
  assert.deepEqual(await inbox.check({ client: fakeInbox(list) }), { added: 1 });
  const m = await db.one("SELECT * FROM messages WHERE subject = 'My certificates'");
  assert.equal(m.status, 'new');
  assert.equal(m.student_id, null, 'an email is never tied to a student record by itself');
  assert.equal(m.body, 'See attached');

  // later emails come in even if someone has already read them in Gmail; nothing comes in twice
  list.push({ uid: 9, seen: true, raw: email('Visitor <visitor@example.com>', '=?UTF-8?B?PGI+SGk8L2I+?=', 'a9', '', '<img src=x onerror=alert(1)> question') });
  assert.deepEqual(await inbox.check({ client: fakeInbox(list) }), { added: 1 });
  assert.deepEqual(await inbox.check({ client: fakeInbox(list) }), { added: 0 });
  // the mail server renumbered everything: start again, still nothing twice
  assert.deepEqual(await inbox.check({ client: fakeInbox(list, 8n) }), { added: 0 });

  const page = await staff.req('/admin/messages/' + m.id);
  assert.equal(page.status, 200);
  assert.match(page.text_, /kcse\.pdf/);
  assert.match(page.text_, new RegExp(ref));
  assert.match(page.text_, /value="Re: My certificates"/);
  assert.match((await staff.req('/admin/applications/' + applicant.id)).text_, new RegExp(`/admin/messages/${m.id}"`));
  const only = (await staff.req('/admin/messages?kind=email')).text_;
  assert.ok(only.includes('My certificates') && only.includes('&lt;b&gt;Hi&lt;/b&gt;') && !only.includes('<img src=x'));
  assert.ok(!(await staff.req('/admin/messages?kind=enquiry')).text_.includes('My certificates'));

  // the answer stays in the same conversation
  mail.outbox.length = 0;
  await staff.post(`/admin/messages/${m.id}/email`, { to: m.email, subject: 'Re: My certificates', body: 'Thank you' }, '/admin/messages/' + m.id);
  assert.equal(mail.outbox[0].inReplyTo, '<a3@mail.example>');

  // a deleted email does not come back
  await staff.post(`/admin/messages/${m.id}/delete`, {}, '/admin/messages/' + m.id);
  assert.deepEqual(await inbox.check({ client: fakeInbox(list, 9n) }), { added: 0 });

  // a refused password is explained in Settings, and does not stop the app
  const refused = Object.assign(fakeInbox([]), { async connect() { throw Object.assign(new Error('no'), { authenticationFailed: true }); } });
  assert.equal((await inbox.check({ client: refused })).refused, true);
  assert.match((await staff.req('/admin/settings')).text_, /refused the sign-in/);
});

test('the phone and WhatsApp numbers in Settings show on every page', async () => {
  const page = async p => (await new Browser().req(p)).text_;
  const before = await page('/contact');
  assert.match(before, /Call or WhatsApp 0708 219 112/);
  const kept = await db.all('SELECT * FROM settings');
  const form = { ...(await require('../server/settings').all()), notify_emails: '', whatsapp: '0799 000 111' };
  await staff.post('/admin/settings', form, '/admin/settings');
  assert.equal(await db.val("SELECT value FROM settings WHERE `key` = 'whatsapp'"), '254799000111');

  const contact = await page('/contact');
  assert.match(contact, /Call us<\/div><div[^>]*>0708 219 112</);
  assert.match(contact, /WhatsApp<\/div><div[^>]*>0799 000 111</);
  for (const p of ['/', '/contact', '/admissions', '/apply', '/course-music', '/pay-fees', '/thank-you', '/print-fees', '/print-application', '/no-such-page']) {
    const text = await page(p);
    assert.ok(!/wa\.me\/254708219112|WhatsApp (to |us on )?(<b>)?0708|call or WhatsApp\)/i.test(text), p);
    assert.ok(!/print/.test(p) || /0799 000 111/.test(text), p);
  }
  assert.match(await page('/admissions'), /Call us on 0708 219 112 or WhatsApp 0799 000 111/);
  assert.match(await page('/contact'), /tel:\+254708219112/);
  const forgot = await new Browser().post('/portal/forgot', { admission_no: 'none', email: 'none@example.com' }, '/portal/forgot');
  assert.match(forgot.text_, /Call 0708 219 112 or WhatsApp 0799 000 111 and ask the office/);

  // half a number is refused, and an empty box means the phone is also on WhatsApp
  await staff.post('/admin/settings', { ...form, whatsapp: '0799' }, '/admin/settings');
  assert.equal(await db.val("SELECT value FROM settings WHERE `key` = 'whatsapp'"), '254799000111');
  await staff.post('/admin/settings', { ...form, whatsapp: '', phone: '0711 222 333' }, '/admin/settings');
  assert.match(await page('/contact'), /wa\.me\/254711222333/);
  assert.match(await page('/admissions'), /Call or WhatsApp us on 0711 222 333/);

  await db.run('DELETE FROM settings');
  for (const r of kept) await require('../server/settings').set({ [r.key]: r.value });
  assert.equal((await page('/contact')).length, before.length);
});
