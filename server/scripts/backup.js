'use strict';
/* Saves a full copy of the database, and of the uploaded documents and photos, to BACKUP_DIR with the date in the name.
   Keeps the last 30 database copies and the last 14 of the files. Safe while the site is running.
   Run it every night from cron (see DEPLOY.md). To restore the database:
     gunzip < kamilisha-....sql.gz | mysql -u USER -p DATABASE */
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { spawn } = require('child_process');
const { pipeline } = require('stream/promises');
const config = require('../config');

const dir = path.resolve(config.root, process.env.BACKUP_DIR || 'backups');
const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16);

const run = (cmd, args, opts) => {
  const p = spawn(cmd, args, opts);
  const done = new Promise((resolve, reject) => {
    p.on('error', reject);
    p.on('close', code => (code === 0 ? resolve() : reject(new Error(`${cmd} exited with ${code}`))));
  });
  return { p, done };
};

function keepLast(pattern, n) {
  for (const f of fs.readdirSync(dir).filter(x => pattern.test(x)).sort().reverse().slice(n)) fs.unlinkSync(path.join(dir, f));
}

async function database() {
  const c = config.database;
  const file = path.join(dir, `kamilisha-${stamp}.sql.gz`);
  // the password goes in a private file that is removed at the end, so it never shows in the process list
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kw-'));
  const q = v => '"' + String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
  const options = path.join(tmp, 'my.cnf');
  try {
    fs.writeFileSync(options, `[client]\nuser=${q(c.user)}\npassword=${q(c.password)}\n${c.socketPath ? 'socket=' + q(c.socketPath) : `host=${q(c.host)}\nport=${c.port}`}\n`, { mode: 0o600 });
    const args = [`--defaults-extra-file=${options}`, '--single-transaction', '--quick', '--no-tablespaces', '--default-character-set=utf8mb4', c.database];
    let last;
    for (const cmd of ['mysqldump', 'mariadb-dump']) { // newer MariaDB servers only have the second name
      try {
        const { p, done } = run(cmd, args, { stdio: ['ignore', 'pipe', 'inherit'] });
        await Promise.all([done, pipeline(p.stdout, zlib.createGzip(), fs.createWriteStream(file, { mode: 0o600 }))]);
        last = null;
        break;
      } catch (e) {
        last = e;
        fs.rmSync(file, { force: true });
        if (e.code !== 'ENOENT') break;
      }
    }
    if (last) throw new Error(last.code === 'ENOENT' ? 'mysqldump is not installed on this server' : last.message);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  keepLast(/^kamilisha-.*\.sql\.gz$/, 30);
  console.log('Database backup written: ' + file);
}

async function files() {
  const have = ['documents', 'media'].filter(d => fs.existsSync(path.join(config.dataDir, d)));
  if (!have.length) return;
  const file = path.join(dir, `files-${stamp}.tgz`);
  try {
    await run('tar', ['czf', file, '-C', config.dataDir, ...have], { stdio: ['ignore', 'inherit', 'inherit'] }).done;
  } catch (e) { fs.rmSync(file, { force: true }); throw e; }
  fs.chmodSync(file, 0o600);
  keepLast(/^files-.*\.tgz$/, 14);
  console.log('Uploaded files backup written: ' + file);
}

(async () => {
  if (!config.database) throw new Error('the database settings are missing from .env');
  process.umask(0o077);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  await database();
  await files();
})().catch(e => { console.error('Backup failed: ' + e.message); process.exitCode = 1; });
