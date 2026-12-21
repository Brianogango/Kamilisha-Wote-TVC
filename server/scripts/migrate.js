'use strict';
/* npm run migrate                 apply new migrations
   npm run migrate:status          list migrations and whether each has run
   npm run migrate:down            undo the last migration (asks first)
   npm run migrate:down -- 2       undo the last two
   npm run migrate:new -- name     make empty up and down files for a new migration */
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const db = require('../db');
const migrate = require('../migrate');

const [cmd = 'up', arg] = process.argv.slice(2);

function confirm(q) {
  if (process.env.YES === '1' || !process.stdin.isTTY) return Promise.resolve(process.env.YES === '1');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise(r => rl.question(q, a => { rl.close(); r(/^y(es)?$/i.test(a.trim())); }));
}

(async () => {
  if (cmd === 'up') {
    const ran = await migrate.up({ log: console.log });
    console.log(ran.length ? `Done: ${ran.length} migration(s) applied.` : 'The database is up to date.');
  } else if (cmd === 'status') {
    for (const m of await migrate.status()) {
      console.log(`${String(m.version).padStart(4, '0')}_${m.name.padEnd(28)} ${m.appliedAt ? 'applied ' + m.appliedAt : 'NOT APPLIED'}${m.changed ? '  (file changed since it ran)' : ''}`);
    }
  } else if (cmd === 'down') {
    const steps = Math.max(1, parseInt(arg, 10) || 1);
    const ok = await confirm(`Undo the last ${steps} migration(s)? Data in removed tables is lost. Take a backup first (npm run backup). Type yes to go on: `);
    if (!ok) { console.log('Nothing changed. (Set YES=1 to skip this question.)'); return; }
    const undone = await migrate.down({ steps, log: console.log });
    console.log(undone.length ? 'Done.' : 'Nothing to undo.');
  } else if (cmd === 'new') {
    const name = String(arg || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
    if (!name) throw new Error('Give a name, e.g. npm run migrate:new -- add_course_code');
    const last = migrate.files().pop();
    const v = String((last ? last.version : 0) + 1).padStart(4, '0');
    const dir = path.join(__dirname, '..', 'migrations');
    fs.writeFileSync(path.join(dir, `${v}_${name}.up.sql`), `-- ${v}: ${name.replace(/_/g, ' ')}\n\n`);
    fs.writeFileSync(path.join(dir, `${v}_${name}.down.sql`), `-- undo ${v}\n\n`);
    console.log(`Created server/migrations/${v}_${name}.up.sql and .down.sql`);
  } else {
    throw new Error('Unknown command. Use up, status, down or new.');
  }
})()
  .catch(e => { console.error('Migration failed:', e.message); process.exitCode = 1; })
  .finally(() => db.close());
