'use strict';
const config = require('./config');
const createApp = require('./app');
const db = require('./db');

const app = createApp();
const server = app.listen(config.port, config.host, () => {
  const users = db.get().prepare('SELECT COUNT(*) n FROM users').get().n;
  console.log(`Kamilisha Wote site and admin running on http://${config.host}:${config.port}`);
  if (!users) console.log('No staff accounts yet. Create the first one with: npm run create-admin');
});

function stop() {
  server.close(() => { db.get().close(); process.exit(0); });
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
