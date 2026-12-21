'use strict';
const fs = require('fs');
const path = require('path');
const express = require('express');
const helmet = require('helmet');
const config = require('./config');
const db = require('./db');
const security = require('./security');

function createApp() {
  db.get();
  const app = express();
  app.set('trust proxy', config.trustProxy);
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, 'views'));
  app.disable('x-powered-by');

  // Security headers. The admin gets a strict policy: only its own scripts and styles may run.
  const adminHelmet = helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'"], styleSrcAttr: ["'unsafe-inline'"], scriptSrcAttr: ["'none'"], imgSrc: ["'self'", 'data:'],
        fontSrc: ["'self'"], connectSrc: ["'self'"], formAction: ["'self'", 'https://wa.me', 'https://api.whatsapp.com'],
        frameAncestors: ["'none'"], baseUri: ["'self'"], objectSrc: ["'none'"],
        upgradeInsecureRequests: config.production ? [] : null,
      },
    },
    hsts: config.production,
  });
  // The public pages use inline styles, Google Fonts and a map, so they get the other headers but no script policy.
  const siteHelmet = helmet({ contentSecurityPolicy: false, hsts: config.production, crossOriginEmbedderPolicy: false, referrerPolicy: { policy: 'strict-origin-when-cross-origin' } });

  // Rate limits for every address: generous for normal browsing, tighter for the admin and portal
  app.use(security.rateLimit({ windowMs: 60 * 1000, max: 300, message: 'Too many requests. Please wait a minute.' }));
  app.use(['/admin', '/portal'], security.rateLimit({ windowMs: 60 * 1000, max: 120, message: 'Too many requests. Please wait a minute.' }));
  app.use('/api', security.rateLimit({ windowMs: 60 * 1000, max: 60, message: 'Too many requests. Please wait a minute.' }));

  app.get('/healthz', (req, res) => res.type('text').send('ok'));
  app.use('/api', siteHelmet, require('./routes/api'));
  app.use('/admin/static', adminHelmet, express.static(path.join(__dirname, 'static'), { maxAge: config.production ? '7d' : 0 }));
  app.use('/admin/logo.png', (req, res) => res.sendFile(path.join(config.siteDir, 'assets', 'logo.png')));
  app.use('/admin', adminHelmet, require('./routes/admin'));
  app.use('/portal/static', adminHelmet, express.static(path.join(__dirname, 'static'), { maxAge: config.production ? '7d' : 0 }));
  app.use('/portal', adminHelmet, require('./routes/portal'));

  /* The public website: only the pages and the assets folder are served, never the server code,
     the .env file or the database. */
  app.use(siteHelmet);
  app.use('/assets', express.static(path.join(config.siteDir, 'assets'), { maxAge: config.production ? '1d' : 0, index: false, dotfiles: 'deny' }));
  const allowed = /^[\w-]+\.(html|txt|xml)$/;
  app.get('/', (req, res) => res.sendFile(path.join(config.siteDir, 'index.html')));
  app.get('/:file', (req, res, next) => {
    const f = req.params.file;
    if (!allowed.test(f)) return next();
    const full = path.join(config.siteDir, f);
    fs.access(full, fs.constants.R_OK, err => (err ? next() : res.sendFile(full, { maxAge: config.production ? '5m' : 0 })));
  });
  app.use((req, res) => res.status(404).type('html').send(`<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Page not found</title><body style="font:16px/1.6 system-ui,sans-serif;max-width:560px;margin:15vh auto;padding:0 24px;color:#24170E;background:#FFF8EC"><h1 style="color:#6B3A1E">Page not found</h1><p>That page does not exist. <a href="/" style="color:#6B3A1E">Go to the home page</a>.</p></body>`));

  // Errors: log the detail on the server, show staff and visitors a plain message
  app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    console.error(new Date().toISOString(), req.method, req.originalUrl, err);
    if (res.headersSent) return;
    const status = err.status || err.statusCode || 500;
    if (req.originalUrl.startsWith('/api')) return res.status(status).json({ ok: false, error: status === 413 ? 'Too much text.' : 'Something went wrong. Please call or WhatsApp us.' });
    res.status(status).type('text').send(status === 500 ? 'Something went wrong. Please try again.' : 'Request not accepted.');
  });
  return app;
}

module.exports = createApp;
