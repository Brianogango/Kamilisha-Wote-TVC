'use strict';
/* The database itself: migrations, the rules the tables enforce, and what happens when two requests
   arrive at the same moment. Uses the test database, wiped on every run. */
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'mysql://kamilisha:devpass@127.0.0.1:3306/kamilisha_test';
if (!/test/.test(process.env.DATABASE_URL)) throw new Error('TEST_DATABASE_URL must name a test database (its name should contain "test")');
process.env.MAIL_TRANSPORT = 'memory';
process.env.PUBLIC_URL = 'https://www.kamilisha.test';
process.env.APP_SECRET = 'test-secret-for-the-test-run-only-1234567890';

const test = require('node:test');
const assert = require('node:assert/strict');
const createApp = require('../server/app');
const db = require('../server/db');
const migrate = require('../server/migrate');
const students = require('../server/students');
const settings = require('../server/settings');

let server, base;
const post = (path, json) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(json) }).then(async r => ({ status: r.status, body: await r.json() }));

test.before(async () => {
  await migrate.down({ steps: 1000 });
  await migrate.up();
  const app = createApp();
  await new Promise(r => { server = app.listen(0, '127.0.0.1', r); });
  base = 'http://127.0.0.1:' + server.address().port;
});
test.after(async () => { server.close(); await db.close(); });

test('migrations: all applied, each can be undone and redone', async () => {
  const st = await migrate.status();
  assert.ok(st.length >= 2);
  for (const m of st) { assert.ok(m.appliedAt, m.name + ' applied'); assert.ok(m.canUndo, m.name + ' has a down file'); assert.equal(m.changed, false); }
  assert.equal(await migrate.pending(), 0);
  const last = st[st.length - 1].version;
  assert.deepEqual(await migrate.down({ steps: 1 }), [last]);
  assert.equal(await migrate.pending(), 1);
  assert.deepEqual(await migrate.up(), [last]);
  assert.deepEqual(await migrate.up(), [], 'running again does nothing');
  assert.equal(await db.val('SELECT COUNT(*) FROM courses'), 7, 'seed data back once, not twice');
});

test('health check answers when the database is up', async () => {
  const r = await fetch(base + '/healthz');
  assert.equal(r.status, 200);
  assert.equal(await r.text(), 'ok');
});

test('pages, sitemap and robots.txt use the address in PUBLIC_URL', async () => {
  for (const p of ['/', '/courses', '/sitemap.xml', '/robots.txt', '/llms.txt']) {
    const r = await fetch(base + p);
    const text = await r.text();
    assert.equal(r.status, 200, p);
    assert.ok(text.includes('https://www.kamilisha.test/'), p + ' has the real address');
    assert.ok(!text.includes('github.io'), p + ' has no GitHub Pages address');
  }
  assert.equal((await fetch(base + '/missing.html')).status, 404);
});

test('addresses have no .html, and old .html links are sent on to the new address', async () => {
  const fs = require('node:fs'), path = require('node:path');
  const root = path.join(__dirname, '..');
  const names = fs.readdirSync(root).filter(f => f.endsWith('.html') && f !== '404.html').map(f => f.slice(0, -5));
  const go = p => fetch(base + p, { redirect: 'manual', headers: { accept: 'text/html' } });
  for (const name of names) {
    const clean = name === 'index' ? '/' : '/' + name;
    const old = await go('/' + name + '.html?course=music&x=a%26b');
    assert.equal(old.status, 301, name);
    assert.equal(old.headers.get('location'), clean + '?course=music&x=a%26b');
    const r = await go(clean), html = await r.text();
    assert.equal(r.status, 200, clean);
    assert.doesNotMatch(html, /[\w-]\.html/, clean + ' still shows .html');
    assert.match(html, /<html data-kw-clean /);
    if (/rel="canonical"/.test(html)) assert.ok(html.includes(`<link rel="canonical" href="https://www.kamilisha.test${clean}">`), clean + ' canonical');
    for (const [, href] of html.matchAll(/<a\b[^>]*?\bhref="([\w-]+)(?=["?#])/g)) assert.ok(names.includes(href), clean + ' links to ' + href);
  }
  assert.equal((await go('/courses/')).headers.get('location'), '/courses');
  assert.equal((await go('/index')).headers.get('location'), '/');
  for (const p of ['/404.html', '/404', '/no-such-page', '/no-such-page/', '/package', '/README']) assert.equal((await go(p)).status, 404, p);
  for (const p of ['/sitemap.xml', '/llms.txt']) assert.doesNotMatch(await (await go(p)).text(), /\.html/, p);
  const { cleanLink } = require('../server/pages');
  for (const [typed, link] of [['news.html', '/news'], ['news', '/news'], ['/news.html#open-day', '/news#open-day'], ['index.html', '/'], ['/portal/login', '/portal/login'], ['https://x.test/a.html', 'https://x.test/a.html'], ['', '']]) assert.equal(cleanLink(typed), link);
});

test('settings are saved and read back', async () => {
  await settings.set({ paybill: '123456', bank_name: 'Test Bank' });
  const s = await settings.all();
  assert.equal(s.paybill, '123456');
  assert.equal(s.bank_name, 'Test Bank');
  assert.equal(await settings.get('short_name'), 'Kamilisha Wote', 'defaults fill the gaps');
  await settings.set({ paybill: '' });
});

test('the same M-Pesa code sent twice at once is only recorded once', async () => {
  const form = { name: 'Rose Achieng', phone: '0712 345 678', amount: '1000', reference: 'TQA1B2C3D4', purpose: 'Registration fee' };
  const answers = await Promise.all([1, 2, 3, 4].map(() => post('/api/forms/payment', form)));
  for (const a of answers) assert.equal(a.body.ok, true);
  assert.equal(await db.val("SELECT COUNT(*) FROM payments WHERE upper(reference) = 'TQA1B2C3D4'"), 1);
  // lower case is the same code
  const again = await post('/api/forms/payment', { ...form, reference: 'tqa1b2c3d4' });
  assert.equal(again.body.duplicate, true);
});

test('the tables refuse bad data', async () => {
  await assert.rejects(db.run("INSERT INTO payments (name, amount) VALUES ('X', -5)"), /check|constraint/i);
  await assert.rejects(db.run("INSERT INTO applications (ref, course, name, phone, status) VALUES ('R1', 'C', 'N', '1', 'maybe')"), /check|constraint/i);
  await assert.rejects(db.run("INSERT INTO users (name, email, password_hash, role) VALUES ('A', 'a@b.co', 'x', 'owner')"), /check|constraint/i);
  await db.run("INSERT INTO users (name, email, password_hash) VALUES ('A', 'Same@Example.com', 'x')");
  await assert.rejects(db.run("INSERT INTO users (name, email, password_hash) VALUES ('B', 'same@example.COM', 'x')"), e => db.isDuplicate(e));
  await assert.rejects(db.run("UPDATE payments SET status = 'verified', verified_at = NULL"), /check|constraint/i, 'a verified payment needs a time');
});

test('two staff enrolling the same applicant at once make one student', async () => {
  const id = await db.insert("INSERT INTO applications (ref, course, name, phone, email) VALUES ('KW26-RACE01', 'Art of Event Decor', 'Mary Wanjiru', '0722000111', 'mary@example.com')");
  const app = await db.one('SELECT * FROM applications WHERE id = ?', id);
  const [a, b] = await Promise.all([students.enrolFromApplication(app, null), students.enrolFromApplication(app, null)]);
  assert.equal(a.id, b.id);
  assert.equal(await db.val('SELECT COUNT(*) FROM students WHERE application_id = ?', id), 1);
  assert.match(a.admission_no, /^KW\/\d{4}\/0001$/);
  assert.equal(a.total_fee, 30000, 'the course fee only: the registration fee is paid separately with the application');
});

test('different applicants enrolled at once get different admission numbers', async () => {
  const apps = [];
  for (let i = 0; i < 5; i++) {
    const id = await db.insert('INSERT INTO applications (ref, course, name, phone) VALUES (?, ?, ?, ?)', 'KW26-PAR0' + i, 'Tailoring and Dressmaking', 'Learner ' + i, '07330000' + i);
    apps.push(await db.one('SELECT * FROM applications WHERE id = ?', id));
  }
  const made = await Promise.all(apps.map(a => students.enrolFromApplication(a, null)));
  assert.equal(new Set(made.map(s => s.admission_no)).size, 5);
});

test('a second student with an email already in use is enrolled without the email', async () => {
  const id = await db.insert("INSERT INTO applications (ref, course, name, phone, email) VALUES ('KW26-DUPE01', 'Painting and Fine Arts', 'Mary W. again', '0722000999', 'MARY@example.com')");
  const s = await students.enrolFromApplication(await db.one('SELECT * FROM applications WHERE id = ?', id), null);
  assert.equal(s.email, null);
});

test('two staff refunding the same money at once pay it back only once', async () => {
  const requests = require('../server/requests');
  const st = await db.one("SELECT * FROM students WHERE name = 'Mary Wanjiru'");
  await db.run("INSERT INTO payments (name, amount, purpose, reference, status, verified_at, student_id) VALUES ('Mary Wanjiru', 5000, 'Full course fee', 'RFD1FEE001', 'verified', NOW(3), ?)", st.id);
  const out = await Promise.all(['RFDAAA0001', 'RFDBBB0002'].map(reference => db.tx(q => requests.apply(q, 'refund', st, { amount: '5000', method: 'M-Pesa', reference }, { id: null }))));
  assert.equal(out.filter(r => r.summary).length, 1);
  assert.match(out.find(r => r.error).error, /can be paid back/);
  assert.equal(await db.val('SELECT SUM(amount) FROM refunds WHERE student_id = ?', st.id), 5000);
});

test('a failed transaction leaves nothing behind', async () => {
  const before = await db.val('SELECT COUNT(*) FROM templates');
  await assert.rejects(db.tx(async q => {
    await q.run("INSERT INTO templates (name, body) VALUES ('Half done', 'x')");
    throw new Error('stop');
  }), /stop/);
  assert.equal(await db.val('SELECT COUNT(*) FROM templates'), before);
});

test('question marks inside quoted text are not treated as values', () => {
  assert.equal(db.format("SELECT '?' AS q, a FROM t WHERE b = ? AND c = ?", ["it's", 5]), "SELECT '?' AS q, a FROM t WHERE b = 'it\\'s' AND c = 5");
});

test('only plain values reach the database, and times are kept in UTC', () => {
  for (const bad of [{ id: 1 }, [1, 2], NaN, () => 1]) assert.throws(() => db.format('SELECT ?', [bad]), TypeError);
  assert.throws(() => db.format('SELECT ?', []), /more \? marks/);
  assert.throws(() => db.format('SELECT 1', [1]), /more values/);
  assert.equal(db.format('SELECT ?', ['2026-12-21T00:30:00+03:00']), "SELECT '2026-12-20 21:30:00.000'");
  assert.equal(db.format('SELECT ?', ["\\' OR 1=1 -- "]), "SELECT '\\\\\\' OR 1=1 -- '");
});

test('a migration file is split into statements, minding quotes and comments', () => {
  assert.deepEqual(migrate.statements("-- it's a note; really\nSELECT 'a;b\\';c'; SELECT `x;y` -- end\n;\n"), ["SELECT 'a;b\\';c'", 'SELECT `x;y`']);
});

test('a wrong address gets the branded page with a 404 status, at any depth', async () => {
  for (const path of ['/no-such-page.html', '/old/folder/page']) {
    const r = await fetch(base + path, { headers: { accept: 'text/html' } });
    const html = await r.text();
    assert.equal(r.status, 404, path);
    assert.match(html, /We cannot find that page/);
    assert.match(html, /<base href="\/">/);
    assert.doesNotMatch(html, /brianogango\.github\.io/);
  }
  assert.equal((await fetch(base + '/favicon.ico')).status, 200);
});

test('page visits are counted as daily totals, without bots or anything about the visitor', async () => {
  await db.run('DELETE FROM page_views');
  const open = (path, ua, referer) => fetch(base + path, { headers: { 'user-agent': ua, ...(referer ? { referer } : {}) } });
  const phone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1';
  await open('/', phone, 'https://www.google.com/search?q=tailoring');
  await open('/', phone, 'https://www.google.co.ke/');
  await open('/courses', phone, base + '/');
  await open('/courses', phone, 'https://made-up-' + Date.now() + '.example/');
  await open('/', 'Googlebot/2.1');
  await open('/robots.txt', phone);
  let rows;
  for (let i = 0; i < 40; i++) { // counting happens after the page is sent
    rows = await db.all('SELECT page, source, views FROM page_views ORDER BY page, source');
    if (rows.reduce((n, r) => n + r.views, 0) >= 4) break;
    await new Promise(r => setTimeout(r, 25));
  }
  assert.deepEqual(rows, [
    { page: 'courses', source: 'Other websites', views: 1 },
    { page: 'courses', source: 'This website', views: 1 },
    { page: 'index', source: 'Google', views: 2 },
  ]);
  const cols = await db.all("SELECT column_name c FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'page_views' ORDER BY c");
  assert.deepEqual(cols.map(r => r.c), ['day', 'page', 'source', 'views']);
});

test('every public page has its own title, description, sharing picture and skip link, and its links work', () => {
  const fs = require('node:fs'), path = require('node:path');
  const root = path.join(__dirname, '..');
  const files = fs.readdirSync(root).filter(f => f.endsWith('.html'));
  const titles = new Set(), descriptions = new Set();
  for (const f of files) {
    const t = fs.readFileSync(path.join(root, f), 'utf8');
    const get = re => (t.match(re) || [])[1];
    const title = get(/<title>([^<]+)</), description = get(/name="description" content="([^"]+)"/);
    assert.ok(title && !titles.has(title), f + ' title'); titles.add(title);
    assert.ok(description && !descriptions.has(description), f + ' description'); descriptions.add(description);
    assert.equal(get(/og:title" content="([^"]+)"/), title, f + ' sharing title');
    const picture = get(/og:image" content="[^"]*\/(assets\/[^"]+)"/);
    assert.ok(picture && fs.existsSync(path.join(root, picture)), f + ' sharing picture');
    if (!f.startsWith('print-')) { assert.match(t, /class="kw-skip"/, f); assert.equal(t.split('<main id="main"').length, 2, f + ' main'); }
    assert.doesNotMatch(t, /<img(?![^>]*\balt=)[^>]*>/, f + ' picture without alt text');
    for (const [, href] of t.matchAll(/href="([\w-]+\.html)/g)) assert.ok(files.includes(href), f + ' links to ' + href);
  }
});
