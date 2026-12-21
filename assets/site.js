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

/* Forms: when the site runs on the Kamilisha server, each form is saved to the admin through /api.
   If the server cannot be reached (for example the GitHub Pages copy), the form is emailed through
   FormSubmit (formsubmit.co) instead. To change that inbox, change the address below. */
window.KW_API = window.KW_API || '/api';
window.KW_EMAIL_ENDPOINT = 'https://formsubmit.co/ajax/kamilishawote@gmail.com';
window.kwEmail = function (subject, fields) {
  var body = { _subject: subject, _template: 'table', _captcha: 'false' };
  for (var k in fields) if (fields[k]) body[k] = fields[k];
  return fetch(window.KW_EMAIL_ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body) })
    .then(function (r) { return r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status)); })
    .then(function (j) { if (String(j.success) !== 'true') throw new Error('not sent'); });
};
/* kind: application, enquiry, request or payment. data: the fields the server expects.
   subject and fields: the email version, used only when the server is not there. */
window.kwSend = function (kind, data, subject, fields) {
  var fallback = function () { return window.kwEmail(subject, fields).then(function () { return { ok: true, via: 'email' }; }); };
  return fetch(window.KW_API + '/forms/' + kind, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(data) })
    .then(function (r) {
      var json = /json/.test(r.headers.get('content-type') || '');
      if (!json || r.status === 404 || r.status === 405) return fallback();
      return r.json().then(function (j) {
        if (r.ok && j.ok) return j;
        var e = new Error(j.error || 'not sent'); e.userMessage = j.error; throw e;
      });
    }, fallback);
};

/* Live details from the admin: fees, payment details, intakes, notices and course order. */
(function () {
  if (!/^https?:/.test(location.protocol) || !window.fetch) return;
  var money = function (cur, n) { return cur + ' ' + Number(n).toLocaleString('en-KE'); };
  var esc = function (t) { var d = document.createElement('div'); d.textContent = t == null ? '' : String(t); return d.innerHTML; };
  fetch(window.KW_API + '/site', { headers: { Accept: 'application/json' } })
    .then(function (r) { return /json/.test(r.headers.get('content-type') || '') && r.ok ? r.json() : null; })
    .then(function (site) {
      if (!site) return;
      window.KW_SITE = site;
      var cur = site.payment.currency || 'KES';
      // notice bar
      if (site.announcement && site.announcement.text) {
        var bar = document.createElement('div');
        bar.setAttribute('role', 'note');
        bar.style.cssText = 'background:#F4B400;color:#24170E;font:600 15px/1.4 Inter,sans-serif;text-align:center;padding:10px 16px;position:relative;z-index:30';
        bar.innerHTML = esc(site.announcement.text) + (site.announcement.link ? ' <a href="' + esc(site.announcement.link) + '" style="color:#24170E;text-decoration:underline">Find out more</a>' : '');
        document.body.insertBefore(bar, document.body.firstChild);
      }
      // fee cards on the admissions page
      var box = document.querySelector('[data-kw-fees]');
      if (box && site.showFees) {
        var num = function (n) { return Number(n).toLocaleString('en-KE'); };
        box.innerHTML = site.courses.map(function (c) {
          var f = c.fees || {}, extras = (f.extras || []).filter(function (x) { return x.label; });
          var price = f.full != null
            ? '<span class="kw-fc-cur">' + esc(cur) + '</span> <span class="kw-fc-amt">' + esc(num(f.full)) + '</span>'
            : '<span class="kw-fc-ask">Ask us for the fee</span>';
          var reg = f.registration != null ? '<p class="kw-fc-reg">+ ' + esc(cur) + ' ' + esc(num(f.registration)) + ' registration, paid once</p>' : '';
          var ex = extras.length ? '<details class="kw-fc-extra"' + (extras.length <= 2 ? ' open' : '') + '><summary>' + (extras.length > 2 ? 'Rate card' : 'Also available') + '</summary><ul>' +
            extras.map(function (x) { return '<li><span>' + esc(x.label) + '</span><b>' + (x.amount ? esc(cur) + ' ' + esc(num(x.amount)) : '') + '</b></li>'; }).join('') + '</ul></details>' : '';
          return '<article class="kw-fc' + (c.open ? '' : ' kw-closed') + '">' +
            (c.duration ? '<div class="kw-fc-tag">' + esc(c.duration.replace(', ', ' · ')) + '</div>' : '') +
            '<h3 class="kw-fc-name">' + esc(c.name) + '</h3>' +
            (c.classes ? '<p class="kw-fc-classes">' + esc(c.classes) + '</p>' : '') +
            '<div class="kw-fc-price">' + price + '</div>' + reg + ex +
            '<div class="kw-fc-actions"><a class="kw-fc-apply" href="apply.html?course=' + encodeURIComponent(c.slug) + '"' + (c.open ? '' : ' aria-disabled="true" tabindex="-1"') + '>' + (c.open ? 'Apply now' : 'Not taking applications') + '</a>' +
            (c.page ? '<a class="kw-fc-more" href="' + esc(c.page) + '">Course details</a>' : '') + '</div></article>';
        }).join('');
      }
      // fee table on the printable fee structure
      var t = document.querySelector('[data-kw-fees-table] tbody');
      if (t && site.showFees) {
        t.innerHTML = site.courses.map(function (c) {
          var f = c.fees || {};
          return '<tr><td>' + esc(c.name) + '</td><td>' + (f.registration != null ? esc(Number(f.registration).toLocaleString('en-KE')) : '') + '</td><td>' + (f.full != null ? esc(Number(f.full).toLocaleString('en-KE')) : 'Ask us') + '</td></tr>';
        }).join('');
      }
      // payment details
      var p = site.payment, how = [];
      if (p.paybill) how.push('M-Pesa Paybill ' + p.paybill + ', account: ' + (p.account || 'your full name'));
      if (p.till) how.push('M-Pesa Till ' + p.till);
      if (p.bank) how.push(p.bank.name + (p.bank.branch ? ' (' + p.bank.branch + ')' : '') + ', account name ' + p.bank.accountName + ', account number ' + p.bank.account);
      if (how.length) document.querySelectorAll('[data-kw="paybill-text"]').forEach(function (el) { el.textContent = how.join('; or '); });
      if (p.paybill) document.querySelectorAll('[data-kw="paybill"]').forEach(function (el) { el.textContent = p.paybill; });
      // course lists in forms follow the admin's order
      document.querySelectorAll('select[data-kw-courses]').forEach(function (sel) {
        var keep = sel.value, bySlug = sel.getAttribute('data-kw-courses') === 'slug';
        var fixed = Array.prototype.filter.call(sel.options, function (o) { return o.hasAttribute('data-keep'); });
        sel.innerHTML = '';
        fixed.forEach(function (o) { sel.appendChild(o); });
        site.courses.forEach(function (c) {
          if (bySlug && !c.open) return;
          var o = document.createElement('option');
          o.textContent = c.name; if (bySlug) o.value = c.slug;
          sel.appendChild(o);
        });
        for (var i = 0; i < sel.options.length; i++) if ((bySlug ? sel.options[i].value : sel.options[i].text) === keep) sel.selectedIndex = i;
      });
      // intakes in the application form
      var ik = document.getElementById('intake');
      if (ik && site.intakes && site.intakes.length) {
        ik.innerHTML = site.intakes.map(function (x) { return '<option>' + esc(x.name) + '</option>'; }).join('');
      }
      // applications closed
      var form = document.getElementById('kw-apply');
      if (form && !site.applicationsOpen) {
        var note = document.createElement('div');
        note.setAttribute('role', 'status');
        note.style.cssText = 'background:#FFF1CC;border-radius:16px;padding:16px 18px;margin-bottom:20px;font:500 15px/1.5 Inter,sans-serif;color:#24170E';
        note.textContent = site.closedMessage;
        form.insertBefore(note, form.firstChild);
      }
    })
    .catch(function () { /* the static page still works */ });
})();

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
