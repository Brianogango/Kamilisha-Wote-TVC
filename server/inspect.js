'use strict';
/* Looks inside every uploaded file before it is kept, instead of trusting its name or its first bytes.
   Photos are rebuilt from their pixels: anything else in the file (scripts, hidden text, a second file stuck on the end,
   the place where the photo was taken) is left behind. PDFs are read in full by pdf-worker.js.
   If a file cannot be checked, it is refused. */
const path = require('path');
const { Worker } = require('worker_threads');

const MAX_PIXELS = 60e6; // a small file can unpack into a huge picture
const SECONDS = 15;

/** The type a file claims to be by its first bytes, or null. */
function sniff(buf) {
  if (buf.length > 4 && buf.subarray(0, 5).toString('latin1') === '%PDF-') return { mime: 'application/pdf', ext: 'pdf' };
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' };
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: 'image/png', ext: 'png' };
  return null;
}

let sharp;
function pictures() {
  if (!sharp) {
    sharp = require('sharp');
    sharp.cache(false);
    sharp.concurrency(1);
  }
  return sharp;
}

/** Rebuilds a photo from its pixels, turned the right way up. */
async function photo(buf, type) {
  let make;
  try { make = pictures(); } catch (e) {
    console.error('Photos cannot be checked, so they are refused:', e.message);
    return { error: 'Photos cannot be checked right now, so this one was not saved. Tell the person who looks after the website.' };
  }
  try {
    const img = make(buf, { limitInputPixels: MAX_PIXELS, failOn: 'error' }).timeout({ seconds: SECONDS })
      .autoOrient().resize({ width: 4000, height: 4000, fit: 'inside', withoutEnlargement: true });
    const data = await (type.ext === 'png' ? img.png() : img.jpeg({ quality: 88 })).toBuffer();
    return { data, ...type };
  } catch {
    return { error: 'That photo is damaged or is not a real photo. Take it again or save it as a new JPG.' };
  }
}

/** Checks a PDF in its own thread, with a time and memory limit, so a harmful one cannot freeze the website. */
function pdf(buf, type) {
  return new Promise(resolve => {
    const worker = new Worker(path.join(__dirname, 'pdf-worker.js'), { workerData: buf, resourceLimits: { maxOldGenerationSizeMb: 256 } });
    let settled = false;
    const done = r => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.terminate();
      resolve(r);
    };
    const unreadable = { error: 'That PDF could not be checked, so it was not saved. Send a photo of the document instead.' };
    const timer = setTimeout(() => done(unreadable), SECONDS * 1000);
    worker.on('message', m => done(m.error ? m : { data: Buffer.from(m.data), ...type }));
    worker.on('error', () => done(unreadable));
    worker.on('exit', () => done(unreadable));
  });
}

/** Returns { data, mime, ext } with a clean copy to keep, or { error } in plain words. */
async function inspect(buf, { photosOnly = false } = {}) {
  const type = sniff(buf);
  if (!type || (photosOnly && type.ext === 'pdf')) return { error: photosOnly ? 'Only JPG or PNG photos can be used on the website.' : 'Only PDF, JPG or PNG files can be uploaded.' };
  return type.ext === 'pdf' ? pdf(buf, type) : photo(buf, type);
}

module.exports = { inspect };
