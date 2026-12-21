'use strict';
const path = require('path');
const crypto = require('crypto');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

const root = path.join(__dirname, '..');
const env = process.env;

const config = {
  root,
  siteDir: path.resolve(root, env.SITE_DIR || '.'),
  dataDir: path.resolve(root, env.DATA_DIR || 'data'),
  // PostgreSQL, e.g. postgres://kamilisha:PASSWORD@127.0.0.1:5432/kamilisha
  databaseUrl: env.DATABASE_URL || '',
  dbPoolSize: Number(env.DB_POOL_SIZE || 10),
  // Run any new database migrations when the app starts (set to 0 to run them only by hand)
  migrateOnStart: env.MIGRATE_ON_START !== '0',
  port: Number(env.PORT || 3000),
  host: env.HOST || '127.0.0.1',
  production: env.NODE_ENV === 'production',
  // Set to 1 when nginx (or another proxy) sits in front, so client IPs and https are read correctly.
  trustProxy: env.TRUST_PROXY ? Number(env.TRUST_PROXY) || env.TRUST_PROXY : 0,
  // Comma-separated sites allowed to send forms from another address, for example the old GitHub Pages copy.
  allowedOrigins: (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean),
  // Full address of the site, used for links in staff emails, e.g. https://kamilishawote.ac.ke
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
  mailFrom: env.MAIL_FROM || env.SMTP_USER || '',
  // M-Pesa Daraja keys for the STK Push add-on. Kept here so they never reach the browser.
  mpesa: {
    env: env.MPESA_ENV || 'sandbox',
    shortcode: env.MPESA_SHORTCODE || '',
    consumerKey: env.MPESA_CONSUMER_KEY || '',
    consumerSecret: env.MPESA_CONSUMER_SECRET || '',
    passkey: env.MPESA_PASSKEY || '',
  },
};

if (!config.secret) {
  if (config.production) {
    console.error('APP_SECRET is missing from .env. Copy .env.example to .env and fill it in.');
    process.exit(1);
  }
  config.secret = crypto.randomBytes(32).toString('hex');
}

module.exports = config;
