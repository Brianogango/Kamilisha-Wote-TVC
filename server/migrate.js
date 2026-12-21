'use strict';
/* Database migrations: numbered SQL files in server/migrations.
     0003_add_something.up.sql     makes the change
     0003_add_something.down.sql   undoes it
   Each file runs in its own transaction and is recorded in schema_migrations, so it runs once.
   An advisory lock stops two copies of the app migrating at the same time.
   Never edit a migration that has already run on the server: add a new one. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const db = require('./db');

const DIR = path.join(__dirname, 'migrations');
const LOCK = 74520261; // any fixed number, shared by every copy of the app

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

/** Runs fn while holding the migration lock, on one connection. */
async function locked(fn) {
  const client = await db.pool().connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK]);
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version    integer PRIMARY KEY,
      name       text NOT NULL,
      checksum   text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    return await fn(client);
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [LOCK]).catch(() => {});
    client.release();
  }
}

async function applied(client) {
  const r = await client.query('SELECT version, name, checksum, applied_at FROM schema_migrations ORDER BY version');
  return new Map(r.rows.map(x => [x.version, x]));
}

async function runFile(client, sql, after) {
  await client.query('BEGIN');
  try {
    await client.query(sql);
    await after();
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
      await runFile(client, fs.readFileSync(m.up, 'utf8'), () =>
        client.query('INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)', [m.version, m.name, checksum(m.up)]));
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
      await runFile(client, fs.readFileSync(m.down, 'utf8'), () => client.query('DELETE FROM schema_migrations WHERE version = $1', [v]));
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

module.exports = { up, down, status, pending, files };
