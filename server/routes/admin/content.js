'use strict';
/* Website content staff can change without touching the code: news and events, gallery photos and trainer profiles. */
const express = require('express');
const db = require('../../db');
const media = require('../../media');
const security = require('../../security');
const settings = require('../../settings');
const { clean, toInt } = require('../../util');

const router = express.Router();
const day = v => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !isNaN(Date.parse(v)) ? v : null);
const back = (res, tab) => res.redirect('/admin/content#' + tab);

router.get('/', async (req, res) => {
  const posts = await db.all('SELECT * FROM posts ORDER BY COALESCE(event_date, DATE(created_at)) DESC, id DESC LIMIT 100');
  const photos = await db.all('SELECT * FROM gallery ORDER BY sort_order, id DESC');
  const trainers = await db.all('SELECT * FROM trainers ORDER BY sort_order, name');
  const categories = [...new Set(['Tailoring', 'Music', 'Arts', 'Languages', 'Ministry', 'Events', 'Graduation', ...photos.map(p => p.category)])];
  const courses = (await db.all('SELECT name FROM courses ORDER BY sort_order, name')).map(c => c.name);
  const s = await settings.all();
  const places = media.PLACES.map(p => ({ ...p, photo: s['photo_' + p.key] || null }));
  res.render('content', { title: 'Website news, photos and trainers', active: 'content', places, posts, photos, trainers, categories, courses });
});

/* ---------- News and events ---------- */

function postValues(b) {
  return {
    kind: b.kind === 'event' ? 'event' : 'news', title: clean(b.title, 150), body: clean(b.body, 5000) || null,
    event_date: day(b.event_date), location: clean(b.location, 150) || null, published: b.published === '1',
  };
}

router.post('/posts/new', async (req, res) => {
  const v = postValues(req.body);
  if (!v.title) { req.flash('Give it a title.', 'warn'); return back(res, 'news'); }
  if (v.kind === 'event' && !v.event_date) { req.flash('An event needs a date.', 'warn'); return back(res, 'news'); }
  await db.run('INSERT INTO posts (kind, title, body, event_date, location, published) VALUES (?, ?, ?, ?, ?, ?)', v.kind, v.title, v.body, v.event_date, v.location, v.published);
  await security.audit(req, 'content.saved', `${v.kind}: ${v.title}`);
  req.flash(`"${v.title}" ${v.published ? 'is on the website' : 'is saved as a draft'}.`);
  back(res, 'news');
});

router.post('/posts/:id', async (req, res) => {
  const p = await db.one('SELECT * FROM posts WHERE id = ?', toInt(req.params.id));
  if (!p) return back(res, 'news');
  if (req.body.delete === '1') {
    await db.run('DELETE FROM posts WHERE id = ?', p.id);
    await security.audit(req, 'content.deleted', `${p.kind}: ${p.title}`);
    req.flash(`"${p.title}" removed.`);
    return back(res, 'news');
  }
  const v = postValues(req.body);
  if (!v.title) { req.flash('Give it a title.', 'warn'); return back(res, 'news'); }
  await db.run('UPDATE posts SET kind = ?, title = ?, body = ?, event_date = ?, location = ?, published = ?, updated_at = NOW(3) WHERE id = ?', v.kind, v.title, v.body, v.event_date, v.location, v.published, p.id);
  req.flash('Saved.');
  back(res, 'news');
});

/* ---------- Gallery ---------- */

router.post('/photos/new', async (req, res) => {
  if (req.uploadError) { req.flash(req.uploadError, 'warn'); return back(res, 'gallery'); }
  if (await db.val('SELECT COUNT(*) FROM gallery') >= 200) { req.flash('The gallery holds up to 200 photos. Remove some first.', 'warn'); return back(res, 'gallery'); }
  const saved = await media.save(req.file);
  if (saved.error) { req.flash(saved.error, 'warn'); return back(res, 'gallery'); }
  try {
    await db.run('INSERT INTO gallery (category, caption, stored_name, mime, published) VALUES (?, ?, ?, ?, ?)',
      clean(req.body.category, 40) || 'Events', clean(req.body.caption, 150) || null, saved.name, saved.mime, req.body.published !== '0');
  } catch (e) { media.remove(saved.name); throw e; }
  await security.audit(req, 'content.saved', 'gallery photo');
  req.flash('Photo added to the gallery.');
  back(res, 'gallery');
});

router.post('/photos/:id', async (req, res) => {
  const p = await db.one('SELECT * FROM gallery WHERE id = ?', toInt(req.params.id));
  if (!p) return back(res, 'gallery');
  if (req.body.delete === '1') {
    await db.run('DELETE FROM gallery WHERE id = ?', p.id);
    media.remove(p.stored_name);
    await security.audit(req, 'content.deleted', 'gallery photo');
    req.flash('Photo removed.');
    return back(res, 'gallery');
  }
  await db.run('UPDATE gallery SET category = ?, caption = ?, published = ?, sort_order = ? WHERE id = ?',
    clean(req.body.category, 40) || p.category, clean(req.body.caption, 150) || null, req.body.published === '1', toInt(req.body.sort_order) || 99, p.id);
  req.flash('Saved.');
  back(res, 'gallery');
});

/* ---------- Pictures on the pages ---------- */

router.post('/pictures/:key', async (req, res) => {
  const place = media.PLACES.find(p => p.key === req.params.key);
  if (!place) return back(res, 'pictures');
  if (req.uploadError) { req.flash(req.uploadError, 'warn'); return back(res, 'pictures'); }
  const setting = 'photo_' + place.key, old = await settings.get(setting);
  if (req.body.remove === '1') {
    await settings.set({ [setting]: '' });
    media.remove(old);
    await security.audit(req, 'content.deleted', 'picture: ' + place.label);
    req.flash(`${place.label}: back to the built-in picture.`);
    return back(res, 'pictures');
  }
  const saved = await media.save(req.file);
  if (saved.error) { req.flash(saved.error, 'warn'); return back(res, 'pictures'); }
  try { await settings.set({ [setting]: saved.name }); } catch (e) { media.remove(saved.name); throw e; }
  media.remove(old);
  await security.audit(req, 'content.saved', 'picture: ' + place.label);
  req.flash(`${place.label}: your photo is on the website.`);
  back(res, 'pictures');
});

/* ---------- Trainers ---------- */

function trainerValues(b) {
  return {
    name: clean(b.name, 120), title: clean(b.title, 120) || null, phone: clean(b.phone, 40) || null, email: clean(b.email, 190) || null,
    courses: clean(b.courses, 300) || null, bio: clean(b.bio, 1500) || null, show_on_site: b.show_on_site === '1', sort_order: toInt(b.sort_order) || 99,
  };
}

router.post('/trainers/new', async (req, res) => {
  if (req.uploadError) { req.flash(req.uploadError, 'warn'); return back(res, 'trainers'); }
  const v = trainerValues(req.body);
  if (!v.name) { req.flash("Give the trainer's name.", 'warn'); return back(res, 'trainers'); }
  let photo = null;
  if (req.file && req.file.size) {
    const saved = await media.save(req.file);
    if (saved.error) { req.flash(saved.error, 'warn'); return back(res, 'trainers'); }
    photo = saved.name;
  }
  await db.run('INSERT INTO trainers (name, title, phone, email, courses, bio, photo, show_on_site, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    v.name, v.title, v.phone, v.email, v.courses, v.bio, photo, v.show_on_site, v.sort_order);
  await security.audit(req, 'content.saved', 'trainer: ' + v.name);
  req.flash(v.name + ' added.');
  back(res, 'trainers');
});

router.post('/trainers/:id', async (req, res) => {
  const t = await db.one('SELECT * FROM trainers WHERE id = ?', toInt(req.params.id));
  if (!t) return back(res, 'trainers');
  if (req.body.delete === '1') {
    await db.run('DELETE FROM trainers WHERE id = ?', t.id);
    media.remove(t.photo);
    await security.audit(req, 'content.deleted', 'trainer: ' + t.name);
    req.flash(t.name + ' removed.');
    return back(res, 'trainers');
  }
  if (req.uploadError) { req.flash(req.uploadError, 'warn'); return back(res, 'trainers'); }
  const v = trainerValues(req.body);
  let photo = t.photo;
  if (req.file && req.file.size) {
    const saved = await media.save(req.file);
    if (saved.error) { req.flash(saved.error, 'warn'); return back(res, 'trainers'); }
    photo = saved.name;
  } else if (req.body.remove_photo === '1') photo = null;
  await db.run('UPDATE trainers SET name = ?, title = ?, phone = ?, email = ?, courses = ?, bio = ?, photo = ?, show_on_site = ?, sort_order = ? WHERE id = ?',
    v.name || t.name, v.title, v.phone, v.email, v.courses, v.bio, photo, v.show_on_site, v.sort_order, t.id);
  if (photo !== t.photo) media.remove(t.photo);
  req.flash('Saved.');
  back(res, 'trainers');
});

module.exports = router;
