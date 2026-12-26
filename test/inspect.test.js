'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('zlib');
const sharp = require('sharp');
const { PDFDocument, PDFName, PDFString } = require('pdf-lib');
const { inspect } = require('../server/inspect');

const picture = (w = 60, h = 40) => sharp({ create: { width: w, height: h, channels: 3, background: '#a52' } });
const HTML = '<html><script>location="https://fake-login.example"</script></html>';

/** A one-page PDF; `change` can add things to it. */
async function makePdf(change = () => {}, options) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 300]);
  page.drawText('KCSE result slip');
  await change(doc, page);
  return Buffer.from(await doc.save(options));
}
const linkTo = (doc, page, action) => page.node.set(PDFName.of('Annots'), doc.context.obj([
  { Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 300, 300], A: action },
]));

test('photos are rebuilt, so nothing hidden in the file is kept', async () => {
  for (const format of ['jpeg', 'png']) {
    const clean = await picture().withExif({ IFD0: { ImageDescription: HTML, Copyright: 'hidden words' } })[format]().toBuffer();
    const out = await inspect(Buffer.concat([clean, Buffer.from(HTML)]));
    assert.ok(out.data, format + ': ' + out.error);
    assert.ok(!/script|hidden words/.test(out.data.toString('latin1')), format);
    const meta = await sharp(out.data).metadata();
    assert.deepEqual([meta.format, meta.width, meta.height, meta.exif], [format, 60, 40, undefined]);
  }
});

test('a phone photo taken sideways stays the right way up', async () => {
  const out = await inspect(await picture().withMetadata({ orientation: 6 }).jpeg().toBuffer());
  const meta = await sharp(out.data).metadata();
  assert.deepEqual([meta.width, meta.height], [40, 60]);
});

test('files that only start like a photo, or unpack into a huge one, are refused', async () => {
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(HTML)]);
  assert.ok((await inspect(jpg)).error);
  const png = await picture().png().toBuffer();
  const huge = Buffer.from(png);
  huge.writeUInt32BE(30000, 16);
  huge.writeUInt32BE(30000, 20);
  huge.writeUInt32BE(zlib.crc32(huge.subarray(12, 29)), 29);
  assert.ok((await inspect(huge)).error);
  assert.ok((await inspect(Buffer.from('<svg onload="alert(1)"/>'))).error);
});

test('an ordinary PDF is kept, but not as a website photo', async () => {
  const file = await makePdf();
  const out = await inspect(file);
  assert.equal(out.mime, 'application/pdf');
  assert.equal((await PDFDocument.load(out.data)).getPageCount(), 1);
  assert.match((await inspect(file, { photosOnly: true })).error, /JPG or PNG/);
});

test('PDFs that run something or carry a file are refused, also when it is compressed', async () => {
  const bad = {
    script: doc => doc.addJavaScript('x', 'app.alert(1)'),
    'opening script': doc => doc.catalog.set(PDFName.of('OpenAction'), doc.context.obj({ S: 'JavaScript', JS: PDFString.of('app.alert(1)') })),
    program: (doc, page) => linkTo(doc, page, { S: 'Launch', F: PDFString.of('cmd.exe') }),
    form: (doc, page) => linkTo(doc, page, { S: 'SubmitForm', F: PDFString.of('https://fake.example') }),
    'hidden file': doc => doc.attach(Buffer.from('MZ'), 'virus.exe'),
  };
  for (const [what, change] of Object.entries(bad)) {
    for (const useObjectStreams of [true, false]) assert.match((await inspect(await makePdf(change, { useObjectStreams }))).error || '', /was not saved/, what);
  }
});

test('web links are taken out of PDFs', async () => {
  const out = await inspect(await makePdf((doc, page) => linkTo(doc, page, { S: 'URI', URI: PDFString.of('https://fake-login.example') }), { useObjectStreams: false }));
  const plain = Buffer.from(await (await PDFDocument.load(out.data)).save({ useObjectStreams: false })).toString('latin1');
  assert.ok(!/fake-login|\/URI/.test(plain));
  assert.match(plain, /\/Link/, 'the page itself is unchanged');
});

test('a broken PDF is refused', async () => {
  assert.ok((await inspect(Buffer.from('%PDF-1.7\n' + HTML))).error);
  assert.ok((await inspect((await makePdf()).subarray(0, 200))).error);
});
