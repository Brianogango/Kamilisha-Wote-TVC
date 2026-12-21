'use strict';
/* Opening and removing uploaded documents. Uploads go through the application and student pages. */
const express = require('express');
const db = require('../../db');
const auth = require('../../auth');
const documents = require('../../documents');
const security = require('../../security');
const util = require('../../util');
// loaded when used, since the applications routes load this file too
const logActivity = (...a) => require('./applications').logActivity(...a);

const canSee = user => auth.can(user, 'applications') || auth.can(user, 'students');
const canEdit = user => auth.can(user, 'applications.edit') || auth.can(user, 'students.edit');

/** Where to go back to after a change: the student page when the document belongs to one, else the application. */
const pageFor = d => (d.student_id ? '/admin/students/' + d.student_id : '/admin/applications/' + d.application_id) + '#documents';

/** Handles an upload form for an application or a student. */
async function upload(req, res, { applicationId = null, studentId = null, consented, back }) {
  if (!consented) { req.flash('Record their consent before keeping documents.', 'warn'); return res.redirect(back); }
  if (req.uploadError) { req.flash(req.uploadError, 'error'); return res.redirect(back); }
  if (await auth.tooMany('upload:' + req.user.id, 60, 60 * 60 * 1000)) { req.flash('Too many uploads in an hour. Try again later.', 'warn'); return res.redirect(back); }
  const r = await documents.save(req.file, {
    applicationId, studentId, kind: String(req.body.kind || ''), label: util.clean(req.body.label, 120), userId: req.user.id,
  });
  if (r.error) { req.flash(r.error, 'error'); return res.redirect(back); }
  await auth.hit('upload:' + req.user.id);
  const kind = documents.kinds[req.body.kind] || documents.kinds.other;
  await logActivity(studentId ? 'student' : 'application', studentId || applicationId, req.user.id, 'note', { body: 'Uploaded a document: ' + kind + '.' });
  await security.audit(req, 'document.uploaded', `${kind} for ${studentId ? 'student' : 'application'} ${studentId || applicationId}`);
  req.flash('Document uploaded.');
  res.redirect(back);
}

const router = express.Router();

async function load(req, res, next) {
  if (!canSee(req.user)) return res.status(403).render('error', { title: 'Not allowed', message: 'Your account cannot open documents.' });
  const d = await db.one('SELECT * FROM documents WHERE id = ?', util.toInt(req.params.id));
  if (!d) return res.status(404).render('error', { title: 'Not found', message: 'That document does not exist.' });
  req.doc = d;
  next();
}

router.get('/:id', load, async (req, res) => {
  // every opening is written to the security log, since these are personal documents
  await security.audit(req, 'document.viewed', `#${req.doc.id} ${documents.kinds[req.doc.kind]}`);
  documents.send(res, req.doc, req.query.download === '1');
});

router.post('/:id/delete', load, async (req, res) => {
  const d = req.doc;
  if (!canEdit(req.user)) return res.status(403).render('error', { title: 'Not allowed', message: 'Your account cannot remove documents.' });
  await documents.remove(d);
  await logActivity(d.student_id ? 'student' : 'application', d.student_id || d.application_id, req.user.id, 'note', { body: 'Removed a document: ' + documents.kinds[d.kind] + '.' });
  await security.audit(req, 'document.deleted', `#${d.id} ${documents.kinds[d.kind]} ${d.original_name}`);
  req.flash('Document removed.');
  res.redirect(pageFor(d));
});

module.exports = router;
module.exports.upload = upload;
