'use strict';
/* Gets a public page ready to send, so it shows quickly:
   - the style sheets go into the page itself, so the browser does not wait for more files before drawing it
   - every picture, font and script address gets a version made from the file's content (site.js?v=1a2b3c4d5e).
     Browsers can then keep the file for a year, and still fetch the new one as soon as it changes. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');

const assetsDir = path.join(config.siteDir, 'assets');
const known = new Map(); // file -> { stamp, version }, so a file is only read again after it changes

function version(file) {
  let stat;
  try { stat = fs.statSync(file); } catch (e) { return null; }
  const stamp = stat.mtimeMs + ':' + stat.size;
  let entry = known.get(file);
  if (!entry || entry.stamp !== stamp) {
    entry = { stamp, version: crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 10) };
    known.set(file, entry);
  }
  return entry.version;
}

// Only addresses inside this site: "assets/..." that is not part of a longer address, as in the sharing tags
const ASSET = /(?<![\w./-])assets\/([\w-]+(?:\/[\w-]+)*\.(?:css|js|jpg|png|webp|woff2))(?![\w?])/g;
const STYLESHEET = /<link rel="stylesheet" href="assets\/([\w-]+\.css)">/g;

function inlineStyles(html) {
  return html.replace(STYLESHEET, (tag, name) => {
    let css;
    try { css = fs.readFileSync(path.join(assetsDir, name), 'utf8'); } catch (e) { return tag; }
    // addresses in a style sheet start from its own folder; in the page they start from the page
    return '<style>' + css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/url\((?!data:|https?:|\/)/g, 'url(assets/').trim() + '</style>';
  });
}

function prepare(html) {
  return inlineStyles(html).replace(ASSET, (address, name) => {
    const v = version(path.join(assetsDir, name));
    return v ? address + '?v=' + v : address;
  });
}

/** Caching for a file in assets/: a year when asked for by its current version, otherwise a day. */
function cacheControl(file, asked) {
  if (!config.production) return 'public, max-age=0';
  return asked && asked === version(file) ? 'public, max-age=31536000, immutable' : 'public, max-age=86400';
}

module.exports = { prepare, cacheControl };
