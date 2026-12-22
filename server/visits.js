'use strict';
/* Website visit counts, kept as daily totals: page, day and the kind of site the visitor came from.
   No cookie is set and nothing about the visitor (address, device, name) is stored, so no consent banner is needed. */
const db = require('./db');
const { nairobiDay } = require('./util');

const BOT = /bot|crawl|spider|slurp|preview|facebookexternalhit|whatsapp|monitor|uptime|curl|wget|python|headless|lighthouse/i;
const SOURCES = [
  [/(^|\.)google\./, 'Google'],
  [/(^|\.)(bing\.com|duckduckgo\.com|yahoo\.com|ecosia\.org)$/, 'Other search'],
  [/(^|\.)(facebook\.com|fb\.com|fb\.me|messenger\.com)$/, 'Facebook'],
  [/(^|\.)instagram\.com$/, 'Instagram'],
  [/(^|\.)tiktok\.com$/, 'TikTok'],
  [/(^|\.)(whatsapp\.com|wa\.me)$/, 'WhatsApp'],
  [/(^|\.)(chatgpt\.com|openai\.com|claude\.ai|perplexity\.ai|gemini\.google\.com)$/, 'AI assistants'],
];
const INTERNAL = 'This website';

/** The kind of site a visitor came from. A short fixed list, so a made-up address cannot fill the table. */
function source(referer, host) {
  if (!referer) return 'Direct or unknown';
  let from;
  try { from = new URL(referer).hostname.toLowerCase(); } catch (e) { return 'Direct or unknown'; }
  if (from === String(host || '').toLowerCase()) return INTERNAL;
  if (from === 'gemini.google.com') return 'AI assistants';
  const hit = SOURCES.find(([re]) => re.test(from));
  return hit ? hit[1] : 'Other websites';
}

/** Adds one view. Never delays or breaks the page: a failure is only logged. */
function count(req, file) {
  const ua = req.get('user-agent') || '';
  if (req.method !== 'GET' || !ua || BOT.test(ua) || /prefetch/i.test(req.get('sec-purpose') || req.get('purpose') || '')) return;
  db.run(`INSERT INTO page_views (day, page, source, views) VALUES (?, ?, ?, 1)
    ON CONFLICT (day, page, source) DO UPDATE SET views = page_views.views + 1`, nairobiDay(), file.replace(/\.html$/, ''), source(req.get('referer'), req.hostname))
    .catch(e => console.error('visit not counted:', e.message));
}

module.exports = { count, source, INTERNAL };
