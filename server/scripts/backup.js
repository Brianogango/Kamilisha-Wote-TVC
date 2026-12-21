'use strict';
/* Saves a full copy of the database to BACKUP_DIR with the date in the name and keeps the last 30.
   Uses pg_dump, so it is safe while the site is running. Run it every night from cron (see DEPLOY.md).
   Restore one with:  pg_restore --clean --if-exists -d "$DATABASE_URL" /path/to/kamilisha-....dump */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const config = require('../config');

if (!config.databaseUrl) { console.error('DATABASE_URL is missing from .env'); process.exit(1); }
const dir = path.resolve(config.root, process.env.BACKUP_DIR || 'backups');
fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16);
const file = path.join(dir, `kamilisha-${stamp}.dump`);

// the address goes in through the environment, so the password never shows in the process list
const u = new URL(config.databaseUrl);
const env = { ...process.env, PGHOST: u.hostname, PGPORT: u.port || '5432', PGUSER: decodeURIComponent(u.username), PGPASSWORD: decodeURIComponent(u.password), PGDATABASE: u.pathname.slice(1) };
const p = spawn('pg_dump', ['--format=custom', '--no-owner', '--file', file], { env, stdio: ['ignore', 'inherit', 'inherit'] });
p.on('error', e => { console.error('Backup failed: could not run pg_dump (' + e.message + '). Install postgresql-client.'); process.exit(1); });
p.on('close', code => {
  if (code !== 0) { try { fs.unlinkSync(file); } catch (e) { /* nothing written */ } console.error('Backup failed: pg_dump exited with ' + code); process.exit(1); }
  fs.chmodSync(file, 0o600);
  const old = fs.readdirSync(dir).filter(f => /^kamilisha-.*\.dump$/.test(f)).sort().reverse().slice(30);
  for (const f of old) fs.unlinkSync(path.join(dir, f));
  console.log('Backup written: ' + file);
});
