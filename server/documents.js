'use strict';
/* Documents for applicants and students: ID copies, certificates, photos.
   Files are kept in DATA_DIR/documents, outside the website folder, with random names.
   Only PDF, JPEG and PNG up to 5 MB are accepted, checked by their content and not just the name. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const config = require('./config');
const db = require('./db');

const MAX = 5 * 1024 * 1024;
const kinds = require('./util').dict({ id: 'ID or birth certificate', certificate: 'Certificate or result slip', photo: 'Passport photo', medical: 'Health or disability information', other: 'Other document' });
const dir = () => path.join(config.dataDir, 'documents');

/** Reads one file field called "file" into memory, so it can be checked before anything is saved. */
const parser = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX, files: 1, fields: 20, fieldSize: 10000 } }).single('file');

/** Runs the parser only for signed-in users sending a multipart form; a file that is too big becomes a friendly message. */
function parseUpload(isSignedIn) {
  return (req, res, next) => {
    if (req.method !== 'POST' || !req.is('multipart/form-data') || !isSignedIn(req)) return next();
    parser(req, res, err => {
      if (err) req.uploadError = err.code === 'LIMIT_FILE_SIZE' ? 'That file is bigger than 5 MB. Take a smaller photo or scan.' : 'The file could not be read. Try again.';
      next();
    });
  };
}

function sniff(buf) {
  if (buf.length > 4 && buf.subarray(0, 5).toString('latin1') === '%PDF-') return { mime: 'application/pdf', ext: 'pdf' };
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' };
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: 'image/png', ext: 'png' };
  return null;
}

const cleanName = n => String(n || 'document').replace(/[^\w.\- ]+/g, '_').replace(/^\.+/, '').slice(0, 120) || 'document';

/** Saves an uploaded file. Returns { id } or { error }. */
async function save(file, { applicationId = null, studentId = null, kind, label, userId = null, byStudent = false }) {
  if (!file || !file.buffer || !file.size) return { error: 'Choose a file to upload.' };
  if (file.size > MAX) return { error: 'That file is bigger than 5 MB.' };
  const type = sniff(file.buffer);
  if (!type) return { error: 'Only PDF, JPG or PNG files can be uploaded.' };
  if (!kinds[kind]) kind = 'other';
  const count = await db.val('SELECT COUNT(*) FROM documents WHERE (student_id = ? OR application_id = ?)', studentId || -1, applicationId || -1);
  if (count >= 30) return { error: 'This record already has 30 documents. Remove some first.' };
  const stored = crypto.randomBytes(18).toString('hex') + '.' + type.ext;
  fs.mkdirSync(dir(), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(dir(), stored), file.buffer, { mode: 0o600, flag: 'wx' });
  try {
    const id = await db.insert(`INSERT INTO documents (application_id, student_id, kind, label, original_name, stored_name, mime, size_bytes, sha256, uploaded_by, by_student)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    applicationId, studentId, kind, String(label || '').slice(0, 120) || null, cleanName(file.originalname), stored, type.mime, file.size,
    crypto.createHash('sha256').update(file.buffer).digest('hex'), userId, byStudent);
    return { id };
  } catch (e) {
    fs.rmSync(path.join(dir(), stored), { force: true });
    throw e;
  }
}

/** Documents for an application and the student made from it. */
function list({ applicationId, studentId }) {
  return db.all(`SELECT d.*, u.name AS uploader FROM documents d LEFT JOIN users u ON u.id = d.uploaded_by
    WHERE (d.application_id IS NOT NULL AND d.application_id = ?) OR (d.student_id IS NOT NULL AND d.student_id = ?) ORDER BY d.id DESC`,
  applicationId || -1, studentId || -1);
}

/** Sends a document to the browser. Shown inline for images and PDFs, never as a web page. */
function send(res, doc, download) {
  const file = path.join(dir(), doc.stored_name);
  if (!/^[a-f0-9]{36}\.(pdf|jpg|png)$/.test(doc.stored_name) || !fs.existsSync(file)) return res.status(404).type('text').send('That file is missing.');
  res.set('Content-Type', doc.mime);
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Cache-Control', 'private, no-store');
  res.set('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
  res.set('Content-Disposition', `${download ? 'attachment' : 'inline'}; filename="${doc.original_name.replace(/"/g, '')}"`);
  res.sendFile(file);
}

async function remove(doc) {
  await db.run('DELETE FROM documents WHERE id = ?', doc.id);
  fs.rmSync(path.join(dir(), doc.stored_name), { force: true });
}

/** Deletes stored files whose rows were removed along with their record (by ON DELETE CASCADE). */
function removeFiles(rows) {
  for (const d of rows) if (/^[a-f0-9]{36}\.(pdf|jpg|png)$/.test(d.stored_name)) fs.rmSync(path.join(dir(), d.stored_name), { force: true });
}

module.exports = { kinds, parseUpload, save, list, send, remove, removeFiles, sniff, MAX };
