'use strict';
/* Makes the small WebP copies the pages show from the full pictures in assets/.
   Run it again after replacing a photo, the logo or a hero picture:
     npm install --no-save sharp
     node scripts/images.js
   The originals stay: link previews on Google and WhatsApp, and the gallery's large view, use them. */
const path = require('path');
const sharp = require('sharp');

const assets = path.join(__dirname, '..', 'assets');
const pictures = [
  ...['decor', 'languages', 'ministry', 'music', 'painting', 'sign', 'tailoring'].map(name => ({ from: name + '.jpg', widths: [240, 480, 640, 864], quality: 70 })),
  // crops for the home page, without the lettering on the classroom boards and the pale strip under the music picture
  { from: 'music-card.jpg', widths: [240, 480, 640, 864], quality: 70 },
  { from: 'sign-card.jpg', widths: [240, 375], quality: 75 },
  { from: 'languages-card.jpg', widths: [240, 466], quality: 75 },
  { from: 'ministry-card.jpg', widths: [240, 423], quality: 75 },
  { from: 'painting-class.jpg', widths: [324], quality: 80 },
  { from: 'hero.jpg', widths: [550], quality: 75 },
  { from: 'hero-m.jpg', widths: [480, 760, 1040], quality: 70 },
  { from: 'logo.png', widths: [120, 180], quality: 80 },
];

(async () => {
  for (const { from, widths, quality } of pictures) {
    for (const width of widths) {
      const to = path.parse(from).name + '-' + width + '.webp';
      const { size } = await sharp(path.join(assets, from)).resize({ width, withoutEnlargement: true }).webp({ quality, effort: 6, smartSubsample: true }).toFile(path.join(assets, to));
      console.log(to, Math.round(size / 1024) + ' KB');
    }
  }
})().catch(e => { console.error(e.message); process.exit(1); });
