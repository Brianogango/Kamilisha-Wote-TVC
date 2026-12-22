'use strict';
const express = require('express');
const db = require('../../db');
const util = require('../../util');
const visits = require('../../visits');

const router = express.Router();
const DAYS = 30;

router.get('/', async (req, res) => {
  const from = util.nairobiDay(DAYS - 1), before = util.nairobiDay(DAYS * 2 - 1);
  const [now, earlier, today, applied] = await Promise.all([
    db.val('SELECT COALESCE(SUM(views), 0) n FROM page_views WHERE day >= ?', from),
    db.val('SELECT COALESCE(SUM(views), 0) n FROM page_views WHERE day >= ? AND day < ?', before, from),
    db.val('SELECT COALESCE(SUM(views), 0) n FROM page_views WHERE day = ?', util.nairobiDay()),
    db.val('SELECT COUNT(*) n FROM applications WHERE created_at >= ?', from + 'T00:00:00+03:00'),
  ]);
  const applyViews = await db.val("SELECT COALESCE(SUM(views), 0) n FROM page_views WHERE page = 'apply' AND day >= ?", from);
  const pages = await db.all('SELECT page, SUM(views) n FROM page_views WHERE day >= ? GROUP BY page ORDER BY n DESC, page LIMIT 12', from);
  // where visits begin: moving between our own pages is left out
  const sources = await db.all('SELECT source, SUM(views) n FROM page_views WHERE day >= ? AND source <> ? GROUP BY source ORDER BY n DESC, source', from, visits.INTERNAL);
  const byDay = Object.fromEntries((await db.all('SELECT day, SUM(views) n FROM page_views WHERE day >= ? GROUP BY day', util.nairobiDay(13))).map(r => [r.day, r.n]));
  const days = Array.from({ length: 14 }, (x, i) => util.nairobiDay(i)).map(day => ({ day, n: byDay[day] || 0 }));
  res.render('visits', { title: 'Website visits', active: 'visits', stats: { now, earlier, today, applied, applyViews }, pages, sources, days });
});

module.exports = router;
