'use strict';
/* Public pictures for the website (gallery photos and trainer photos). Only JPG and PNG, checked by their
   content, saved under random names in DATA_DIR/media and served read-only at /media/<name>. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');
const { sniff } = require('./documents');

/* Pictures on the pages that staff can replace, and the picture each one shows until they do.
   The file name of an uploaded one is kept in the settings under "photo_" + its key. The courses use their slug. */
const PLACES = [
  { key: 'home-top', label: 'Home page, top', now: 'hero-550.webp' },
  { key: 'home-learners', label: 'Home page, "Open to all learners"', now: 'painting-class-324.webp' },
  { key: 'tailoring', label: 'Tailoring and Dressmaking', now: 'tailoring-480.webp' },
  { key: 'music', label: 'Music and Audio Production', now: 'music-card-480.webp' },
  { key: 'painting', label: 'Painting and Fine Arts', now: 'painting-480.webp' },
  { key: 'languages', label: 'German, French and English', now: 'languages-card-466.webp' },
  { key: 'sign-language', label: 'Kenyan Sign Language', now: 'sign-card-375.webp' },
  { key: 'event-decor', label: 'Art of Event Decor', now: 'decor-480.webp' },
  { key: 'ministry', label: 'Ministry and Leadership', now: 'ministry-card-423.webp' },
];

const dir = () => path.join(config.dataDir, 'media');
const NAME = /^[a-f0-9]{36}\.(jpg|png)$/;

/** Saves an uploaded picture. Returns { name, mime } or { error }. */
function save(file) {
  if (!file || !file.buffer || !file.size) return { error: 'Choose a photo to upload.' };
  const type = sniff(file.buffer);
  if (!type || type.mime === 'application/pdf') return { error: 'Only JPG or PNG photos can be used on the website.' };
  const name = crypto.randomBytes(18).toString('hex') + '.' + type.ext;
  fs.mkdirSync(dir(), { recursive: true, mode: 0o755 });
  fs.writeFileSync(path.join(dir(), name), file.buffer, { mode: 0o644, flag: 'wx' });
  return { name, mime: type.mime };
}

function remove(name) {
  if (name && NAME.test(name)) fs.rmSync(path.join(dir(), name), { force: true });
}

/** Express handler for GET /media/:name */
function serve(req, res, next) {
  const name = req.params.name;
  if (!NAME.test(name)) return next();
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Cross-Origin-Resource-Policy', 'cross-origin'); // the GitHub Pages copy of the site shows these too
  res.set('Content-Security-Policy', "default-src 'none'");
  res.sendFile(path.join(dir(), name), { maxAge: config.production ? '30d' : 0, immutable: config.production, dotfiles: 'deny' }, err => { if (err) next(); });
}

module.exports = { save, remove, serve, NAME, PLACES };
