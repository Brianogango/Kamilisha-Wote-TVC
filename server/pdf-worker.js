'use strict';
/* Runs in its own thread for inspect.js. Reads every object in a PDF, including the compressed ones.
   Refuses PDFs that can run something or carry another file, takes out web links, and writes a fresh copy. */
const { parentPort, workerData } = require('worker_threads');
const { PDFDocument, PDFName, PDFDict, PDFArray, PDFStream } = require('pdf-lib');

const name = s => PDFName.of(s);
const ACTIONS = new Set(['JavaScript', 'Launch', 'ImportData', 'SubmitForm', 'GoToR', 'GoToE', 'Rendition', 'RichMediaExecute'].map(name));
const KEYS = ['JS', 'JavaScript', 'EmbeddedFiles', 'EF', 'XFA', 'RichMediaContent'].map(name);
const KINDS = new Set(['FileAttachment', 'RichMedia', 'Movie', 'Screen', '3D'].map(name));
const REFUSED = 'That PDF has a script, a form that sends data or another file hidden inside, so it was not saved. Send a photo of the document or print it to a new PDF.';

/** Every dictionary in the file, however deeply it is nested. */
function* dictionaries(doc) {
  const stack = doc.context.enumerateIndirectObjects().map(([, o]) => o);
  while (stack.length) {
    const o = stack.pop();
    if (o instanceof PDFStream) stack.push(o.dict);
    else if (o instanceof PDFArray) stack.push(...o.asArray());
    else if (o instanceof PDFDict) { yield o; stack.push(...o.values()); }
  }
}

async function check(bytes) {
  let doc;
  try { doc = await PDFDocument.load(bytes, { throwOnInvalidObject: true, updateMetadata: false }); } catch (e) {
    return { error: /encrypted/i.test(e.message)
      ? 'That PDF is locked with a password, so it cannot be checked. Send a photo of the document or an unlocked copy.'
      : 'That PDF is damaged or is not a real PDF. Send a photo of the document instead.' };
  }
  if (!doc.getPageCount()) return { error: 'That PDF has no pages.' };
  const all = [...dictionaries(doc)];
  for (const d of all) {
    if (KEYS.some(k => d.has(k)) || ACTIONS.has(d.lookup(name('S'))) || KINDS.has(d.lookup(name('Subtype')))) return { error: REFUSED };
  }
  // web links are taken out, so a document cannot lead staff to a fake sign-in page
  for (const d of all) {
    if (d.lookup(name('S')) === name('URI')) d.delete(name('URI'));
    for (const k of ['A', 'PA', 'OpenAction', 'Next'].map(name)) {
      const v = d.lookup(k);
      if (v instanceof PDFDict && v.lookup(name('S')) === name('URI')) d.delete(k);
    }
  }
  return { data: await doc.save({ updateFieldAppearances: false }) };
}

check(workerData).then(r => parentPort.postMessage(r));
