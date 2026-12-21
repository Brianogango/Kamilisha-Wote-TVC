'use strict';
/* Makes a staff account from the server's command line.
   npm run create-admin                      asks questions
   npm run create-admin -- email "Name" role  (password is asked, never typed on the command line) */
const readline = require('readline');
const db = require('../db');
const auth = require('../auth');
const mail = require('../mail');

let muted = false;
function ask(rl, q, hidden) {
  return new Promise(resolve => {
    rl.question(q, a => { if (muted) process.stdout.write('\n'); muted = false; resolve(hidden ? a : a.trim()); });
    muted = !!hidden; // typed characters are not shown for passwords
  });
}

(async () => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: !!process.stdin.isTTY });
  rl._writeToOutput = str => { if (!muted) process.stdout.write(str); };
  const [, , argEmail, argName, argRole] = process.argv;
  const email = (argEmail || await ask(rl, 'Email: ')).toLowerCase();
  if (!mail.validEmail(email)) { console.error('That email is not valid.'); process.exit(1); }
  const name = argName || await ask(rl, 'Full name: ');
  const role = argRole || 'admin';
  if (!auth.roles[role]) { console.error('Role must be one of: ' + Object.keys(auth.roles).join(', ')); process.exit(1); }
  const pw = await ask(rl, 'Password (at least 10 characters): ', true);
  const prob = auth.passwordProblem(pw);
  if (prob) { console.error(prob); process.exit(1); }
  const pw2 = await ask(rl, 'Type it again: ', true);
  if (pw !== pw2) { console.error('The passwords do not match.'); process.exit(1); }
  rl.close();
  const existing = await db.one('SELECT id FROM users WHERE lower(email) = lower(?)', email);
  if (existing) {
    await db.run('UPDATE users SET name = ?, role = ?, password_hash = ?, active = true WHERE id = ?', name || email, role, auth.hashPassword(pw), existing.id);
    await auth.staffSessions.endAllFor(existing.id);
    console.log(`Updated ${email}: role ${role}, new password set.`);
  } else {
    await db.run('INSERT INTO users (name, email, password_hash, role, active) VALUES (?, ?, ?, ?, true)', name || email, email, auth.hashPassword(pw), role);
    console.log(`Created ${role} account for ${email}. Sign in at /admin.`);
  }
})()
  .catch(e => { console.error('Could not save the account:', e.message); process.exitCode = 1; })
  .finally(() => db.close());
