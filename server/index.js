'use strict';
const config = require('./config');
const createApp = require('./app');
const db = require('./db');
const migrate = require('./migrate');
const inbox = require('./inbox');

(async () => {
  // Make sure the database is reachable and its tables are up to date before taking visitors.
  try {
    await db.ping();
  } catch (e) {
    console.error('Cannot reach the database. Check the database settings in .env and that the database is running.\n' + e.message);
    process.exit(1);
  }
  if (config.migrateOnStart) {
    await migrate.up({ log: m => console.log('Database: ' + m) });
  } else if (await migrate.pending()) {
    console.error('The database has migrations that have not run. Run: npm run migrate');
    process.exit(1);
  }

  const app = createApp();
  const server = app.listen(config.port, config.host, async () => {
    console.log(`Kamilisha Wote site and admin running on http://${config.host}:${config.port}`);
    if (!(await db.val('SELECT COUNT(*) FROM users'))) console.log('No staff accounts yet. Create the first one with: npm run create-admin');
    inbox.start();
  });
  server.headersTimeout = 20000;
  server.requestTimeout = 30000;

  // On restart, finish the requests in progress, then close the database connections.
  let stopping = false;
  function stop(sig) {
    if (stopping) return;
    stopping = true;
    inbox.stop();
    console.log(`${sig}: shutting down`);
    server.close(() => db.close().finally(() => process.exit(0)));
    setTimeout(() => process.exit(0), 10000).unref();
  }
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));
})().catch(e => {
  console.error('Could not start:', e.message);
  process.exit(1);
});

process.on('unhandledRejection', e => console.error('Unhandled error:', e));
