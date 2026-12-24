'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

const root = path.join(__dirname, '..');
const env = process.env;

function databaseSettings() {
  const local = h => ['localhost', '127.0.0.1', '::1'].includes(h);
  // A database on another machine must use an encrypted connection (DB_SSL=1). On this machine nothing crosses a network.
  const security = h => (env.DB_SSL === '1' ? { ssl: { minVersion: 'TLSv1.2' } } : { allowPublicKeyRetrieval: !h || local(h) });
  if (env.DATABASE_URL) {
    const u = new URL(env.DATABASE_URL);
    if (!/^(mysql|mariadb):$/.test(u.protocol)) throw new Error('DATABASE_URL must start with mysql://');
    return { ...security(u.hostname), host: u.hostname, port: Number(u.port || 3306), user: decodeURIComponent(u.username), password: decodeURIComponent(u.password), database: decodeURIComponent(u.pathname.slice(1)) };
  }
  if (!env.DB_NAME || !env.DB_USER) return null;
  const host = env.DB_HOST || 'localhost';
  // "localhost" means the server's socket file, as it does for PHP and the mysql command. On some shared hosting
  // that is the only way in. Without a socket file, or with 127.0.0.1, the connection goes through the port.
  const socket = env.DB_SOCKET || (host === 'localhost' && !env.DB_PORT
    ? ['/run/mysqld/mysqld.sock', '/var/run/mysqld/mysqld.sock', '/var/lib/mysql/mysql.sock', '/tmp/mysql.sock'].find(f => fs.existsSync(f)) : null);
  const to = socket ? { socketPath: socket } : { host, port: Number(env.DB_PORT || 3306) };
  return { ...to, ...security(to.host), user: env.DB_USER, password: env.DB_PASSWORD || '', database: env.DB_NAME };
}

const config = {
  root,
  siteDir: path.resolve(root, env.SITE_DIR || '.'),
  dataDir: path.resolve(root, env.DATA_DIR || 'data'),
  // MySQL or MariaDB: DB_NAME, DB_USER and DB_PASSWORD, or one address like mysql://user:password@localhost:3306/name
  database: databaseSettings(),
  // shared hosting allows each database user only a few connections at a time
  dbPoolSize: Math.max(2, Number(env.DB_POOL_SIZE || 5)),
  // Run any new database migrations when the app starts (set to 0 to run them only by hand)
  migrateOnStart: env.MIGRATE_ON_START !== '0',
  port: Number(env.PORT || 3000),
  host: env.HOST || '127.0.0.1',
  production: env.NODE_ENV === 'production',
  // Set to 1 when nginx (or another proxy) sits in front, so client IPs and https are read correctly.
  trustProxy: env.TRUST_PROXY ? Number(env.TRUST_PROXY) || env.TRUST_PROXY : 0,
  // Set to 1 on hosting that does not send http visitors to https by itself
  forceHttps: env.FORCE_HTTPS === '1',
  // Comma-separated sites allowed to send forms from another address, for example the old GitHub Pages copy.
  allowedOrigins: (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean),
  // Full address of the site, used for links in staff emails, e.g. https://kamilishawote.co.ke
  publicUrl: (env.PUBLIC_URL || '').replace(/\/+$/, ''),
  sessionHours: Number(env.SESSION_HOURS || 8),
  secret: env.APP_SECRET || '',
  // Email: only on the server, never in the database or the browser.
  smtp: {
    host: env.SMTP_HOST || '',
    port: Number(env.SMTP_PORT || 465),
    secure: (env.SMTP_SECURE || 'true') !== 'false',
    user: env.SMTP_USER || '',
    pass: env.SMTP_PASS || '',
  },
  // Reading the school inbox into Messages. Gmail uses the same login as sending; other mail servers need IMAP_HOST.
  imap: {
    host: env.IMAP_HOST || (env.SMTP_HOST === 'smtp.gmail.com' ? 'imap.gmail.com' : ''),
    port: Number(env.IMAP_PORT || 993),
    // always encrypted, except to a mail server on this same machine
    secure: !(env.IMAP_SECURE === 'false' && ['localhost', '127.0.0.1'].includes(env.IMAP_HOST)),
    user: env.IMAP_USER || env.SMTP_USER || '',
    pass: env.IMAP_PASS || env.SMTP_PASS || '',
  },
  mailFrom: env.MAIL_FROM || env.SMTP_USER || '',
  // M-Pesa Daraja keys for the STK Push add-on. Kept here so they never reach the browser.
  mpesa: {
    env: env.MPESA_ENV || 'sandbox',
    shortcode: env.MPESA_SHORTCODE || '',
    consumerKey: env.MPESA_CONSUMER_KEY || '',
    consumerSecret: env.MPESA_CONSUMER_SECRET || '',
    passkey: env.MPESA_PASSKEY || '',
    // paybill (CustomerPayBillOnline) or till (CustomerBuyGoodsOnline)
    type: (env.MPESA_TYPE || 'paybill').toLowerCase() === 'till' ? 'till' : 'paybill',
    // for a till the money goes to this store number; defaults to the shortcode
    partyB: env.MPESA_PARTY_B || '',
    // the secret part of the address Safaricom calls back on; made from APP_SECRET when not set
    callbackToken: env.MPESA_CALLBACK_TOKEN || '',
  },
};

if (!config.secret) {
  if (config.production) {
    console.error('APP_SECRET is missing from .env. Copy .env.example to .env and fill it in.');
    process.exit(1);
  }
  config.secret = crypto.randomBytes(32).toString('hex');
}

if (!config.mpesa.callbackToken) config.mpesa.callbackToken = crypto.createHmac('sha256', config.secret).update('mpesa-callback').digest('hex').slice(0, 32);

module.exports = config;
