'use strict';
/* Database migrations: numbered SQL files in server/migrations.
     0003_add_something.up.sql     makes the change
     0003_add_something.down.sql   undoes it
   Each file is recorded in schema_migrations, so it runs once. A named lock stops two copies of the app
   migrating at the same time. MySQL saves every table change straight away and cannot undo half a file,
   so write changes that can safely run again (CREATE TABLE IF NOT EXISTS) and keep each file small.
   Never edit a migration that has already run on the server: add a new one. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const db = require('./db');

const DIR = path.join(__dirname, 'migrations');
// Lock names are shared by every site on a shared server, so the name includes this database's own
const LOCK = "CONCAT('kw-', MD5(DATABASE()))";

function files() {
  const list = new Map();
  for (const f of fs.readdirSync(DIR)) {
    const m = /^(\d{4})_([\w-]+)\.(up|down)\.sql$/.exec(f);
    if (!m) continue;
    const v = Number(m[1]);
    const e = list.get(v) || { version: v, name: m[2] };
    e[m[3]] = path.join(DIR, f);
    list.set(v, e);
  }
  const out = [...list.values()].sort((a, b) => a.version - b.version);
  for (const m of out) if (!m.up) throw new Error(`Migration ${m.version} has no .up.sql file`);
  return out;
}

const checksum = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/** Splits a file into statements. Leaves semicolons inside quotes alone and drops -- comments. */
function statements(sql) {
  const out = [];
  let cur = '', quote = '';
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (quote) {
      cur += ch;
      if (ch === '\\' && quote !== '`') cur += sql[++i] ?? '';
      else if (ch === quote) quote = '';
    } else if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch; cur += ch;
    } else if (ch === '-' && sql[i + 1] === '-' && /\s/.test(sql[i + 2] ?? '\n')) {
      while (i < sql.length && sql[i] !== '\n') i++;
      cur += '\n';
    } else if (ch === ';') {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** Runs fn while holding the migration lock, on one connection. */
async function locked(fn) {
  const client = await db.pool().getConnection();
  try {
    const [[got]] = await client.query(`SELECT GET_LOCK(${LOCK}, 10) AS ok`);
    if (got.ok !== 1) throw new Error('Another copy of the app is updating the database. Try again in a minute.');
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version    INT NOT NULL PRIMARY KEY,
      name       VARCHAR(190) NOT NULL,
      checksum   VARCHAR(64) NOT NULL,
      applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    return await fn(client);
  } finally {
    await client.query(`SELECT RELEASE_LOCK(${LOCK})`).catch(() => client.destroy());
    client.release();
  }
}

async function applied(client) {
  const [rows] = await client.query('SELECT version, name, checksum, applied_at FROM schema_migrations ORDER BY version');
  return new Map(rows.map(x => [x.version, x]));
}

async function runFile(client, sql, record) {
  // the transaction covers rows added or changed; table changes are saved at once by MySQL
  await client.query('START TRANSACTION');
  try {
    for (const st of statements(sql)) await client.query(st);
    await client.query(record);
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  }
}

/** Applies every migration not run yet (or up to `to`). Returns the versions applied. */
async function up({ to = Infinity, log = () => {} } = {}) {
  return locked(async client => {
    const done = await applied(client);
    const ran = [];
    for (const m of files()) {
      if (m.version > to) break;
      const old = done.get(m.version);
      if (old) {
        if (old.checksum !== checksum(m.up)) log(`Warning: migration ${m.version}_${m.name} was changed after it ran. Add a new migration instead.`);
        continue;
      }
      await runFile(client, fs.readFileSync(m.up, 'utf8'), db.format('INSERT INTO schema_migrations (version, name, checksum) VALUES (?, ?, ?)', [m.version, m.name, checksum(m.up)]));
      log(`Applied ${String(m.version).padStart(4, '0')}_${m.name}`);
      ran.push(m.version);
    }
    return ran;
  });
}

/** Undoes the last `steps` migrations, newest first. */
async function down({ steps = 1, log = () => {} } = {}) {
  return locked(async client => {
    const done = await applied(client);
    const all = new Map(files().map(m => [m.version, m]));
    const versions = [...done.keys()].sort((a, b) => b - a).slice(0, steps);
    const undone = [];
    for (const v of versions) {
      const m = all.get(v);
      if (!m || !m.down) throw new Error(`Migration ${v} has no .down.sql file, so it cannot be undone`);
      await runFile(client, fs.readFileSync(m.down, 'utf8'), db.format('DELETE FROM schema_migrations WHERE version = ?', [v]));
      log(`Undid ${String(v).padStart(4, '0')}_${m.name}`);
      undone.push(v);
    }
    return undone;
  });
}

/** Every migration file with when it ran (or null if it has not). */
async function status() {
  return locked(async client => {
    const done = await applied(client);
    return files().map(m => {
      const a = done.get(m.version);
      return { version: m.version, name: m.name, appliedAt: a ? a.applied_at : null, changed: !!a && a.checksum !== checksum(m.up), canUndo: !!m.down };
    });
  });
}

async function pending() {
  return (await status()).filter(m => !m.appliedAt).length;
}

module.exports = { statements, up, down, status, pending, files };
