document.documentElement.classList.add('kw-js');
(function () {
  var btn = document.querySelector('.kw-menu'), nav = document.getElementById('kw-mnav');
  if (!btn || !nav) return;
  btn.innerHTML = '<span class="kw-bars" aria-hidden="true"><i></i><i></i><i></i></span>';
  btn.addEventListener('click', function () {
    var open = nav.classList.toggle('open');
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    btn.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
  });
  document.addEventListener('click', function (e) {
    if (!nav.contains(e.target) && !btn.contains(e.target)) { nav.classList.remove('open'); btn.setAttribute('aria-expanded', 'false'); }
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') { nav.classList.remove('open'); btn.setAttribute('aria-expanded', 'false'); } });
})();

/* Forms: each application and enquiry is emailed to the institute through FormSubmit (formsubmit.co).
   To change the receiving inbox, change the address at the end of this line. */
window.KW_EMAIL_ENDPOINT = 'https://formsubmit.co/ajax/kamilishawote@gmail.com';
window.kwEmail = function (subject, fields) {
  var body = { _subject: subject, _template: 'table', _captcha: 'false' };
  for (var k in fields) if (fields[k]) body[k] = fields[k];
  return fetch(window.KW_EMAIL_ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body) })
    .then(function (r) { return r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status)); })
    .then(function (j) { if (String(j.success) !== 'true') throw new Error('not sent'); });
};

/* Motion: hero entrance, scroll reveals, hover lift */
(function () {
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var q = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };
  // hover lift on cards: white or cream panels with rounded corners inside grids and rows
  q('[style*="display:grid"] > *, .kw-card, [style*="flex-wrap:wrap"] > a[style*="border-radius"]').forEach(function (el) {
    var st = el.getAttribute('style') || '';
    if (/border-radius:(1[4-9]|2\d)px/.test(st) && /background:#(FFFFFF|FFF8EC|fff)/i.test(st)) el.classList.add('kw-lift');
  });
  // floating hero cards and slow zoom on big pictures
  q('[style*="position:absolute;right:48px"]').forEach(function (el) { el.classList.add('kw-float'); });
  q('img[style*="aspect-ratio:4/3"]').forEach(function (img) { var w = img.parentNode; w.style.overflow = 'hidden'; w.style.borderRadius = '28px'; img.classList.add('kw-ken'); });
  if (reduce) return;
  // hero entrance: the column that holds the page's h1
  var h1 = document.querySelector('h1');
  var heroBox = h1 && h1.parentNode;
  if (heroBox) heroBox.classList.add('kw-hero-in');
  // scroll reveal for everything below the hero
  var hero = h1 && h1.closest('section');
  var picks = q('main section, body section').filter(function (s) { return s !== hero; });
  var items = [];
  picks.forEach(function (sec) {
    q('h2, [style*="display:grid"] > *, [style*="flex-wrap:wrap"] > *, ul > li, details, p', sec).forEach(function (el) {
      if (el.closest('.kw-rv') || el.closest('header') || el.closest('form') || el.closest('details')) return;
      items.push(el);
    });
  });
  items.forEach(function (el) {
    var sib = el.parentNode ? Array.prototype.indexOf.call(el.parentNode.children, el) : 0;
    el.style.setProperty('--d', Math.min(sib, 6) * 0.08 + 's');
    el.classList.add('kw-rv');
  });
  function show(el) {
    if (el.classList.contains('kw-in')) return;
    el.classList.add('kw-in');
    var d = parseFloat(el.style.getPropertyValue('--d')) || 0;
    setTimeout(function () { el.classList.remove('kw-rv', 'kw-in'); el.style.removeProperty('--d'); }, 900 + d * 1000);
  }
  if (!('IntersectionObserver' in window)) { items.forEach(show); return; }
  var io = new IntersectionObserver(function (entries) {
    entries.forEach(function (e) { if (e.isIntersecting) { show(e.target); io.unobserve(e.target); } });
  }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
  items.forEach(function (el) { io.observe(el); });
  // safety: never leave content hidden
  setTimeout(function () { items.forEach(function (el) { if (el.getBoundingClientRect().top < innerHeight) show(el); }); }, 1500);
})();

/* Buttons: click ripple and a shine on the main calls to action */
(function () {
  document.addEventListener('pointerdown', function (e) {
    var b = e.target.closest && e.target.closest('a[style*="border-radius:999px"], button[style*="border-radius:999px"], .kw-chip');
    if (!b || (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches)) return;
    var r = b.getBoundingClientRect(), d = Math.max(r.width, r.height), s = document.createElement('span');
    s.className = 'kw-ripple'; s.style.width = s.style.height = d + 'px';
    s.style.left = (e.clientX - r.left - d / 2) + 'px'; s.style.top = (e.clientY - r.top - d / 2) + 'px';
    b.appendChild(s); setTimeout(function () { s.remove(); }, 650);
  });
})();

/* WhatsApp button appears once the visitor scrolls past the first screen */
(function () {
  var wa = document.querySelector('.kw-wa'); if (!wa) return;
  function check() { wa.classList.toggle('kw-show', window.scrollY > window.innerHeight * 0.6); }
  window.addEventListener('scroll', check, { passive: true }); check();
})();
