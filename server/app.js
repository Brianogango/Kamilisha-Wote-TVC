'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const helmet = require('helmet');
const config = require('./config');
const db = require('./db');
const security = require('./security');
const visits = require('./visits');
const pages = require('./pages');

// Phones keep the admin and portal styles for a week. Adding this to their address, made from the files
// themselves, means every update is fetched the first time a page is opened after it goes live.
function assetVersion() {
  const dir = path.join(__dirname, 'static');
  const hash = crypto.createHash('sha256');
  for (const f of fs.readdirSync(dir).sort()) if (/\.(css|js)$/.test(f)) hash.update(fs.readFileSync(path.join(dir, f)));
  return hash.digest('hex').slice(0, 10);
}

function createApp() {
  const app = express();
  app.set('trust proxy', config.trustProxy);
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, 'views'));
  app.disable('x-powered-by');
  app.locals.assetVersion = assetVersion();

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
  // The public pages use inline styles and a map, so they get the other headers but no script policy.
  const siteHelmet = helmet({ contentSecurityPolicy: false, hsts: config.production, crossOriginEmbedderPolicy: false, referrerPolicy: { policy: 'strict-origin-when-cross-origin' } });

  // Rate limits for every address: generous for normal browsing, tighter for the admin and portal
  app.use(security.rateLimit({ windowMs: 60 * 1000, max: 300, message: 'Too many requests. Please wait a minute.' }));
  app.use(['/admin', '/portal'], security.rateLimit({ windowMs: 60 * 1000, max: 300, message: 'Too many requests. Please wait a minute.' })); // an office shares one internet address, so this allows several staff at once
  app.use('/api', security.rateLimit({ windowMs: 60 * 1000, max: 60, message: 'Too many requests. Please wait a minute.' }));

  // For uptime checks: says "ok" only when the database answers too
  app.get('/healthz', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try { await db.ping(); res.type('text').send('ok'); } catch (e) { res.status(503).type('text').send('database unavailable'); }
  });
  // Only when the hosting says the visitor came over plain http, so it can never go round in circles
  if (config.forceHttps && config.publicUrl.startsWith('https://')) {
    app.use((req, res, next) => (req.get('x-forwarded-proto') === 'http' ? res.redirect(308, config.publicUrl + req.originalUrl) : next()));
  }
  app.use('/api', siteHelmet, require('./routes/api'));
  app.use('/admin/static', adminHelmet, express.static(path.join(__dirname, 'static'), { maxAge: config.production ? '7d' : 0 }));
  app.use('/admin/logo.png', (req, res) => res.sendFile(path.join(config.siteDir, 'assets', 'logo.png')));
  app.use('/admin', adminHelmet, require('./routes/admin'));
  app.use('/portal/static', adminHelmet, express.static(path.join(__dirname, 'static'), { maxAge: config.production ? '7d' : 0 }));
  app.use('/portal', adminHelmet, require('./routes/portal'));

  /* The public website: only the pages and the assets folder are served, never the server code,
     the .env file or the database. */
  app.use(siteHelmet);
  // photos staff add for the gallery and trainer profiles
  app.get('/media/:name', require('./media').serve);
  app.use('/assets', express.static(path.join(config.siteDir, 'assets'), {
    index: false, dotfiles: 'deny', cacheControl: false,
    setHeaders: (res, file) => res.set('Cache-Control', pages.cacheControl(file, res.req.query.v)),
  }));
  const allowed = /^[\w-]+\.(html|txt|xml)$/;
  // The page files carry the GitHub Pages address in their search and sharing tags, the sitemap and robots.txt.
  // On the server those become PUBLIC_URL, so Google and WhatsApp previews point at the real domain.
  const pagesAddress = 'https://brianogango.github.io/Kamilisha-Wote-TVC';
  const sendPage = (file, maxAge) => (req, res, next) => {
    fs.readFile(path.join(config.siteDir, file), 'utf8', (err, text) => {
      if (err) return next();
      res.set('Cache-Control', 'public, max-age=' + (config.production ? maxAge : 0));
      if (file.endsWith('.html')) visits.count(req, file);
      if (file.endsWith('.html')) text = pages.prepare(text);
      res.type(path.extname(file)).send(config.publicUrl ? text.replaceAll(pagesAddress, () => config.publicUrl) : text);
    });
  };
  app.get('/', sendPage('index.html', 0));
  app.get('/:file', (req, res, next) => (allowed.test(req.params.file) ? sendPage(req.params.file, 300)(req, res, next) : next()));
  app.get('/favicon.ico', (req, res) => res.sendFile(path.join(config.siteDir, 'assets', 'favicon.png')));
  // Anything else: the site's own "page not found" page. Its <base> becomes "/", so its links work at any address.
  app.use((req, res) => {
    res.status(404);
    if (!req.accepts('html')) return res.type('text').send('Not found');
    fs.readFile(path.join(config.siteDir, '404.html'), 'utf8', (err, text) => {
      if (err) return res.type('text').send('Page not found');
      res.type('html').send(pages.prepare(text).replace(/<base href="[^"]*">/, '<base href="/">').replaceAll(pagesAddress, () => config.publicUrl || ''));
    });
  });

  // Errors: log the detail on the server, show staff and visitors a plain message
  app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    const dbDown = db.isDown(err);
    const duplicate = db.isDuplicate(err);
    let status = err.status || err.statusCode || (dbDown ? 503 : duplicate ? 409 : db.isTooLong(err) ? 413 : 500);
    if (status < 400 || status > 599) status = 500;
    console.error(new Date().toISOString(), req.method, req.originalUrl, status, err.code || '', err.stack || err);
    if (res.headersSent) return;
    const message = dbDown ? 'The system is busy or being updated. Please try again in a minute.'
      : duplicate ? 'That record already exists (for example the same M-Pesa code, email or admission number). Go back and check.'
        : status === 413 ? 'Too much text was sent.'
          : status < 500 ? 'That request was not accepted.' : 'Something went wrong. Please try again, or call the office if it keeps happening.';
    if (req.originalUrl.startsWith('/api')) return res.status(status).json({ ok: false, error: status >= 500 ? message + ' You can also call or WhatsApp us.' : message });
    if (dbDown) res.set('Retry-After', '60');
    res.status(status).type('html').send(`<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${status === 409 ? 'Already recorded' : 'Something went wrong'}</title><body style="font:16px/1.6 system-ui,sans-serif;max-width:560px;margin:15vh auto;padding:0 24px;color:#24170E;background:#FFF8EC"><h1 style="color:#6B3A1E">${status === 409 ? 'Already recorded' : 'Something went wrong'}</h1><p>${message}</p><p><a href="javascript:history.back()" style="color:#6B3A1E">Go back</a></p></body>`);
  });
  return app;
}

module.exports = createApp;
