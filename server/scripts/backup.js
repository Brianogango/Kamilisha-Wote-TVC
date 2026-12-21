'use strict';
/* Copies the database to backups/ with the date in the name and keeps the last 30.
   Safe while the site is running. Run it every night from cron (see DEPLOY.md). */
const fs = require('fs');
const path = require('path');
const config = require('../config');
const db = require('../db');

(async () => {
  const dir = path.resolve(config.root, process.env.BACKUP_DIR || 'backups');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16);
  const file = path.join(dir, `kamilisha-${stamp}.sqlite`);
  await db.get().backup(file);
  fs.chmodSync(file, 0o600);
  const old = fs.readdirSync(dir).filter(f => /^kamilisha-.*\.sqlite$/.test(f)).sort().reverse().slice(30);
  for (const f of old) fs.unlinkSync(path.join(dir, f));
  console.log('Backup written: ' + file);
})().catch(e => { console.error('Backup failed:', e.message); process.exit(1); });
