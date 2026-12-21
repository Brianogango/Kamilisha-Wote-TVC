'use strict';
/* PostgreSQL access. One connection pool for the whole app.
   Queries are written with ? placeholders (turned into $1, $2 ... here) and always sent as
   parameters, never pasted into the SQL, so form input cannot change a query. */
const { Pool, types } = require('pg');
const config = require('./config');

// Return plain JavaScript values: counts and ids as numbers, times as ISO strings, dates as YYYY-MM-DD.
types.setTypeParser(20, v => (v === null ? null : Number(v))); // bigint
types.setTypeParser(1700, v => (v === null ? null : Number(v))); // numeric
types.setTypeParser(1082, v => v); // date
const isoTime = v => {
  if (v === null) return null;
  const d = new Date(v.replace(' ', 'T').replace(/([+-]\d\d)$/, '$1:00'));
  return isNaN(d) ? v : d.toISOString();
};
types.setTypeParser(1184, isoTime); // timestamptz
types.setTypeParser(1114, v => isoTime(v + '+00')); // timestamp

let pool = null;

function getPool() {
  if (pool) return pool;
  if (!config.databaseUrl) throw new Error('DATABASE_URL is missing from .env');
  pool = new Pool({
    connectionString: config.databaseUrl,
    max: config.dbPoolSize,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
    statement_timeout: 15000, // a stuck query cannot hold a connection for ever
    application_name: 'kamilisha-wote',
  });
  pool.on('error', e => console.error('database connection error:', e.message));
  return pool;
}

const cache = new Map();
/** "a = ? AND b = ?" -> "a = $1 AND b = $2". Question marks inside quoted strings are left alone. */
function toPg(sql) {
  let out = cache.get(sql);
  if (out) return out;
  let n = 0, quote = false;
  out = '';
  for (const ch of sql) {
    if (ch === "'") quote = !quote;
    out += ch === '?' && !quote ? '$' + (++n) : ch;
  }
  if (cache.size < 2000) cache.set(sql, out);
  return out;
}

function helpers(runner) {
  const query = (sql, params) => runner.query(toPg(sql), params);
  return {
    query,
    /** First row, or undefined. */
    one: async (sql, ...p) => (await query(sql, p)).rows[0],
    all: async (sql, ...p) => (await query(sql, p)).rows,
    /** First column of the first row. */
    val: async (sql, ...p) => { const r = (await query(sql, p)).rows[0]; return r ? Object.values(r)[0] : undefined; },
    /** Number of rows changed. */
    run: async (sql, ...p) => (await query(sql, p)).rowCount,
    /** INSERT ... and get the new row's id back. */
    insert: async (sql, ...p) => (await query(sql + ' RETURNING id', p)).rows[0].id,
  };
}

const base = helpers({ query: (text, values) => getPool().query(text, values) });

/** Runs fn inside a transaction. Everything is undone if it throws. */
async function tx(fn) {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const out = await fn(helpers(client));
    await client.query('COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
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

/** True when a query failed because the row would duplicate a unique value (e.g. an M-Pesa code). */
const isDuplicate = e => !!e && e.code === '23505';

module.exports = { ...base, tx, ping, close, now, isDuplicate, pool: getPool, toPg };
