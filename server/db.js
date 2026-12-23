'use strict';
/* MySQL and MariaDB access. One connection pool for the whole app. Needs MySQL 8.0.16+ or MariaDB 10.6+.
   Queries are written with ? placeholders. Every value is escaped by the driver before it goes in,
   never pasted into the SQL by hand, so form input cannot change a query.
   Times are stored in UTC and read back as ISO strings; dates are YYYY-MM-DD. */
const mysql = require('mysql2');
const config = require('./config');

// Sent once on every new connection, so the server's own defaults never change how the site behaves.
// The /*! and /*M! parts are read only by MySQL and only by MariaDB: a stuck query is stopped after 15 seconds.
const SESSION = `SET time_zone = '+00:00', innodb_lock_wait_timeout = 10,
  sql_mode = 'STRICT_TRANS_TABLES,NO_ZERO_DATE,NO_ZERO_IN_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION'
  /*!80000 , max_execution_time = 15000 */ /*M!100600 , max_statement_time = 15 */`;

/** Plain JavaScript values: yes/no columns as true/false, sums as numbers, times as ISO strings. */
function typeCast(field, next) {
  if (field.type === 'TINY' && field.length === 1) { const v = field.string(); return v === null ? null : v !== '0'; }
  if (field.type === 'NEWDECIMAL' || field.type === 'DECIMAL') { const v = field.string(); return v === null ? null : Number(v); }
  if (field.type === 'DATETIME' || field.type === 'TIMESTAMP') { const v = field.string(); return v === null ? null : new Date(v.replace(' ', 'T') + 'Z').toISOString(); }
  if (field.type === 'DATE' || field.type === 'NEWDATE') return field.string();
  return next();
}

let pool = null;

function getPool() {
  if (pool) return pool;
  if (!config.database) throw new Error('The database settings are missing from .env (DB_NAME, DB_USER and DB_PASSWORD, or DATABASE_URL)');
  const p = mysql.createPool({
    ...config.database,
    charset: 'utf8mb4_unicode_ci',
    connectionLimit: config.dbPoolSize,
    connectTimeout: 10000,
    idleTimeout: 30000,
    maxIdle: 2,
    enableKeepAlive: true,
    multipleStatements: false,
    typeCast,
  });
  p.on('connection', c => {
    // queued ahead of the first real query on this connection
    c.query(SESSION, e => { if (e) { console.error('database session settings failed:', e.message); c.destroy(); } });
    c.query('SET SESSION TRANSACTION ISOLATION LEVEL READ COMMITTED', e => { if (e) c.destroy(); });
    c.on('error', e => console.error('database connection error:', e.message));
  });
  pool = p.promise();
  return pool;
}

const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/;

/** One value, ready to go into the SQL. Only plain values are allowed: an object or a list is a mistake (or an attack). */
function literal(v) {
  if (v === undefined || v === null) return 'NULL';
  if (v instanceof Date) v = v.toISOString();
  if (typeof v === 'object' || typeof v === 'function' || typeof v === 'symbol') throw new TypeError('Only text, numbers, yes/no values and dates can be sent to the database');
  if (typeof v === 'number' && !Number.isFinite(v)) throw new TypeError('That is not a number');
  if (typeof v === 'string' && ISO.test(v)) {
    const d = new Date(v);
    if (!isNaN(d)) v = d.toISOString().slice(0, 23).replace('T', ' '); // times are kept in UTC
  }
  return mysql.escape(v);
}

/** Puts the values in place of the ? marks. Question marks inside quoted text are left alone. */
function format(sql, params = []) {
  let out = '', n = 0, quote = '';
  for (const ch of sql) {
    if (quote) { if (ch === quote) quote = ''; } else if (ch === "'" || ch === '"' || ch === '`') quote = ch;
    if (ch === '?' && !quote) {
      if (n >= params.length) throw new Error('A query has more ? marks than values');
      out += literal(params[n++]);
    } else out += ch;
  }
  if (n !== params.length) throw new Error('A query has more values than ? marks');
  return out;
}

function helpers(runner) {
  const query = async (sql, params) => (await runner().query(format(sql, params)))[0];
  return {
    /** First row, or undefined. */
    one: async (sql, ...p) => (await query(sql, p))[0],
    all: async (sql, ...p) => query(sql, p),
    /** First column of the first row. */
    val: async (sql, ...p) => { const r = (await query(sql, p))[0]; return r ? Object.values(r)[0] : undefined; },
    /** Number of rows matched (for INSERT ... ON DUPLICATE KEY UPDATE: 1 for a new row, 2 for a changed one). */
    run: async (sql, ...p) => (await query(sql, p)).affectedRows,
    /** INSERT ... and get the new row's id back. */
    insert: async (sql, ...p) => (await query(sql, p)).insertId,
  };
}

const base = helpers(getPool);

const LOCKS = ['enrolment', 'certificate'];

/** Runs fn inside a transaction. Everything is undone if it throws.
    fn may run again if the database had to stop it to untangle two transactions, so it must only touch the database. */
async function tx(fn) {
  for (let attempt = 1; ; attempt++) {
    const client = await getPool().getConnection();
    try {
      await client.query('START TRANSACTION');
      const h = helpers(() => client);
      /** Waits until no other transaction holds this lock, and keeps it until this one ends. */
      h.lock = async name => {
        if (!LOCKS.includes(name)) throw new Error('Unknown lock ' + name);
        if (!await h.one('SELECT name FROM locks WHERE name = ? FOR UPDATE', name)) throw new Error('Lock row missing: ' + name);
      };
      const out = await fn(h);
      await client.query('COMMIT');
      return out;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => client.destroy());
      if (e.errno === 1213 && attempt < 4) continue; // deadlock: nothing was saved, so try again
      throw e;
    } finally {
      client.release();
    }
  }
}

async function ping() {
  await base.val('SELECT 1');
  return true;
}

async function close() {
  if (pool) { const p = pool; pool = null; await p.end(); }
}

const now = () => new Date().toISOString();

/** Reads a column that holds JSON text. */
const json = v => { if (v == null || typeof v === 'object') return v ?? null; try { return JSON.parse(v); } catch (e) { return null; } };

/** True when a query failed because the row would duplicate a unique value (e.g. an M-Pesa code). */
const isDuplicate = e => !!e && e.errno === 1062;
/** True when the database could not be reached or is too busy. */
const isDown = e => !!e && (['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'ECONNRESET', 'EPIPE', 'PROTOCOL_CONNECTION_LOST', 'ER_CON_COUNT_ERROR', 'ER_TOO_MANY_USER_CONNECTIONS', 'ER_USER_LIMIT_REACHED', 'ER_SERVER_SHUTDOWN', 'ER_LOCK_WAIT_TIMEOUT'].includes(e.code) || /closed state|Pool is closed/i.test(e.message || ''));
/** True when some text was longer than its column. */
const isTooLong = e => !!e && e.errno === 1406;

module.exports = { ...base, tx, ping, close, now, json, isDuplicate, isDown, isTooLong, pool: getPool, format };
