document.documentElement.classList.add('kw-js');
/* The address of a page: "apply" on the Kamilisha server, "apply.html" on a plain static host */
window.kwPage = function (name) { return document.documentElement.hasAttribute('data-kw-clean') ? name : name + '.html'; };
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
window.KW_EMAIL_ENDPOINT = 'https://formsubmit.co/ajax/admission@kamilishawote.co.ke';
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

/* Form helpers.
   kwCheck(box): checks every visible field in the box, writes a message under each one that needs fixing and
   moves to the first. Fields: required, type="tel" or "email", data-check="mpesa" or "amount"; data-need is the
   message for an empty required field.
   kwBusy(button, on): shows "Sending..." and blocks a second tap while a form is on its way.
   kwSubmit(form, ...): check, send, then open the thank-you page; on failure the form stays filled in. */
(function () {
  function problem(el) {
    var v = el.value.trim(), kind = el.getAttribute('data-check') || el.type;
    if (!v) return el.required ? el.getAttribute('data-need') || 'Please fill this in.' : '';
    if (kind === 'tel' && (!/^[+\d][\d\s()-]*$/.test(v) || v.replace(/\D/g, '').length < 9)) return 'Please check the phone number, for example 0712 345 678.';
    if (kind === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return 'Please check the email address, for example name@example.com.';
    if (kind === 'mpesa' && !/^[A-Z0-9]{8,12}$/i.test(v.replace(/\s+/g, ''))) return 'Please check the M-Pesa code. It is 10 letters and numbers, like SLK4ABC123.';
    if (kind === 'amount' && !(Number(v.replace(/kes|ksh|[,\s]/gi, '')) > 0)) return 'Please give the amount as a number, for example 2000.';
    return '';
  }
  function mark(el, text) {
    var id = el.id + '-err', p = document.getElementById(id);
    var others = (el.getAttribute('aria-describedby') || '').split(' ').filter(function (x) { return x && x !== id; });
    if (text) {
      if (!p) { p = document.createElement('p'); p.id = id; p.className = 'kw-ferr'; el.parentNode.appendChild(p); }
      p.textContent = text;
      el.setAttribute('aria-invalid', 'true');
      others.push(id);
    } else {
      if (p) p.remove();
      el.removeAttribute('aria-invalid');
    }
    if (others.length) el.setAttribute('aria-describedby', others.join(' ')); else el.removeAttribute('aria-describedby');
  }
  window.kwCheck = function (box) {
    var first = null;
    box.querySelectorAll('input[id], textarea[id]').forEach(function (el) {
      if (el.type === 'radio' || el.type === 'checkbox' || el.tabIndex < 0) return;
      var text = problem(el);
      mark(el, text);
      if (text && !first) first = el;
      if (!el.kwWatched) { el.kwWatched = true; el.addEventListener('input', function () { if (el.getAttribute('aria-invalid')) mark(el, problem(el)); }); }
    });
    if (first) first.focus();
    return !first;
  };
  window.kwBusy = function (btn, on) {
    if (on) { btn.kwLabel = btn.textContent; btn.textContent = 'Sending...'; } else if (btn.kwLabel) btn.textContent = btn.kwLabel;
    btn.disabled = on;
    btn.classList.toggle('kw-busy', on);
  };
  window.kwSubmit = function (form, kind, data, subject, fields, whatsapp) {
    var btn = form.querySelector('[type="submit"]'), fail = form.querySelector('.kw-fail');
    if (btn.disabled || !window.kwCheck(form)) return;
    fail.hidden = true;
    window.kwBusy(btn, true);
    window.kwSend(kind, data, subject, fields).then(function () {
      try { sessionStorage.setItem('kw-sent', whatsapp); } catch (e) { /* storage is off: the page just leaves out the WhatsApp copy */ }
      form.reset();
      window.kwBusy(btn, false);
      location.href = window.kwPage('thank-you') + '?form=' + kind;
    }).catch(function (e) {
      window.kwBusy(btn, false);
      fail.querySelector('b').textContent = e && e.userMessage ? e.userMessage : 'We could not send it just now.';
      fail.querySelector('.kw-fail-wa').href = document.querySelector('.kw-wa').href + '?text=' + encodeURIComponent(whatsapp);
      fail.hidden = false;
      fail.scrollIntoView({ block: 'center' });
    });
  };
})();

/* Live details from the admin: fees, payment details, intakes, notices and course order. */
(function () {
  if (!/^https?:/.test(location.protocol) || !window.fetch) return;
  var money = function (cur, n) { return cur + ' ' + Number(n).toLocaleString('en-KE'); };
  // escapes text for HTML, quotes included, so values are safe inside attributes too
  var esc = function (t) { return (t == null ? '' : String(t)).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  // low priority: the page is already complete without this, so it must not compete with the pictures and fonts
  fetch(window.KW_API + '/site', { headers: { Accept: 'application/json' }, priority: 'low' })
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
      // fee table on the admissions page
      var box = document.querySelector('[data-kw-fees]');
      if (box && site.showFees) {
        var rows = box.querySelectorAll('.kw-fees-r');
        var tpl = rows[0];
        if (tpl) {
          rows.forEach(function (r) { r.parentNode.removeChild(r); });
          site.courses.forEach(function (c, i) {
            var r = tpl.cloneNode(true), cells = r.children, f = c.fees || {};
            // the copies are new to the page, so drop the scroll-reveal state that would keep them hidden
            [r].concat(Array.prototype.slice.call(r.querySelectorAll('.kw-rv'))).forEach(function (el) { el.classList.remove('kw-rv', 'kw-in'); el.style.removeProperty('--d'); });
            cells[0].textContent = c.name;
            cells[1].textContent = c.classes || '';
            var main = f.full != null ? money(cur, f.full) : 'Ask us';
            var extra = (f.extras || []).filter(function (x) { return x.amount; }).slice(0, 1).map(function (x) { return x.label + ': ' + money(cur, x.amount); });
            cells[2].innerHTML = esc(main) + (extra.length ? '<br><small style="font-weight:400;color:#5A4430">' + esc(extra[0]) + '</small>' : '');
            var go = r.querySelector('.kw-fee-apply');
            if (go) {
              go.href = window.kwPage('apply') + '?course=' + encodeURIComponent(c.slug);
              go.setAttribute('aria-label', 'Apply now for ' + c.name);
              go.style.visibility = c.open ? '' : 'hidden';
            }
            r.style.borderBottom = i === site.courses.length - 1 ? '0' : '1px solid #F0E4D2';
            box.appendChild(r);
          });
        }
      }
      // course fees on the home page. When the admin hides fees, the static amounts go too.
      var lowest = null;
      site.courses.forEach(function (c) { if (c.fees && c.fees.full != null && (lowest === null || Number(c.fees.full) < lowest)) lowest = Number(c.fees.full); });
      document.querySelectorAll('[data-kw-fee]').forEach(function (el) {
        var c = site.courses.filter(function (x) { return x.slug === el.getAttribute('data-kw-fee'); })[0];
        el.textContent = site.showFees && c && c.fees && c.fees.full != null ? money(cur, c.fees.full) : 'Ask us for the fee';
      });
      document.querySelectorAll('[data-kw="lowest-fee"]').forEach(function (el) { el.textContent = site.showFees && lowest !== null ? 'Courses from ' + money(cur, lowest) : 'Affordable fees'; });
      // class times and course length, as typed under Courses and fees in the admin
      ['classes', 'duration'].forEach(function (key) {
        document.querySelectorAll('[data-kw-' + key + ']').forEach(function (el) {
          var c = site.courses.filter(function (x) { return x.slug === el.getAttribute('data-kw-' + key); })[0];
          if (c && c[key]) el.textContent = c[key];
        });
      });
      // sentences about every course: "12 weeks", or from the shortest to the longest when they differ
      var days = { day: 1, week: 7, month: 30, year: 365 };
      var lengths = site.courses.map(function (c) { var m = /(\d+)\s*(day|week|month|year)s?/i.exec(c.duration || ''); return m && { n: Number(m[1]), unit: m[2].toLowerCase() }; })
        .filter(Boolean).sort(function (a, b) { return a.n * days[a.unit] - b.n * days[b.unit]; });
      if (lengths.length) {
        var min = lengths[0], max = lengths[lengths.length - 1];
        var say = function (l) { return l.n + ' ' + l.unit + (l.n === 1 ? '' : 's'); };
        var length = say(min) === say(max) ? say(min) : min.unit === max.unit ? min.n + ' to ' + say(max) : say(min) + ' to ' + say(max);
        document.querySelectorAll('[data-kw="length"]').forEach(function (el) { el.textContent = length; });
      }
      if (site.officeHours) document.querySelectorAll('[data-kw="office-hours"]').forEach(function (el) {
        el.textContent = site.officeHours.replace(/\.\s*$/, '');
        if (el.parentNode.hidden) el.parentNode.hidden = false;
      });
      // photos uploaded in the admin take the place of the picture for that course or for the home page
      var photos = site.photos || {}, base = String(window.KW_API).replace(/\/api\/?$/, '');
      var slots = { hero: 'home-top', 'hero-m': 'home-top', painting: 'painting', decor: 'event-decor', tailoring: 'tailoring', ministry: 'ministry', music: 'music', sign: 'sign-language', languages: 'languages' };
      var ready = function (slot, use) {
        if (!/^\/media\/[a-f0-9]{36}\.(jpg|png)$/.test(photos[slot] || '')) return;
        var pic = new Image();
        pic.onload = function () { use(base + photos[slot]); }; // a photo that does not load leaves the old picture in place
        pic.src = base + photos[slot];
      };
      document.querySelectorAll('main img').forEach(function (img) {
        var m = /assets\/(hero-m|hero|painting|decor|tailoring|ministry|music|sign|languages)(-card)?-\d+\.webp/.exec(img.getAttribute('src') || '');
        if (m) ready(slots[m[1]], function (url) {
          if (img.parentNode.tagName === 'PICTURE') img.parentNode.querySelectorAll('source').forEach(function (s) { s.remove(); });
          img.removeAttribute('srcset'); img.removeAttribute('sizes'); img.src = url; img.classList.add('kw-own');
          if (img.closest('#kw-news')) img.alt = '';
          var big = img.closest('[data-src]');
          if (big) big.setAttribute('data-src', url);
        });
      });
      document.querySelectorAll('.kw-why').forEach(function (el) { ready('home-learners', function (url) { el.style.backgroundImage = 'url("' + url + '")'; }); });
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
      // the Pay fees page shows the Paybill in large type, so only the other ways to pay go under it
      var other = p.paybill ? how.slice(1) : how;
      if (other.length) document.querySelectorAll('[data-kw="other-pay"]').forEach(function (el) { el.textContent = 'You can also pay by ' + other.join('; or '); el.hidden = false; el.style.cssText = 'display:block;margin-top:8px'; });
      if (p.account) document.querySelectorAll('[data-kw="account"]').forEach(function (el) { el.textContent = p.account; });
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

/* News, events, gallery photos and trainers published from the admin. The page keeps its own text when there is nothing yet. */
(function () {
  var news = document.getElementById('kw-news'), events = document.getElementById('kw-events'), gal = document.getElementById('kw-gal'), trainers = document.getElementById('kw-trainers');
  if (!news && !events && !gal && !trainers) return;
  var base = String(window.KW_API).replace(/\/api\/?$/, '');
  var esc = function (t) { return (t == null ? '' : String(t)).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var src = function (u) { return /^\/media\/[a-f0-9]{36}\.(jpg|png)$/.test(u || '') ? base + u : ''; };
  var day = function (d, opts) { var t = new Date(String(d).slice(0, 10) + 'T12:00:00'); return isNaN(t) ? '' : t.toLocaleDateString('en-KE', opts); };
  var para = function (t) { return esc(t).replace(/\n+/g, '<br>'); };
  fetch(window.KW_API + '/content', { headers: { Accept: 'application/json' } })
    .then(function (r) { return /json/.test(r.headers.get('content-type') || '') && r.ok ? r.json() : null; })
    .then(function (c) {
      if (!c) return;
      if (news && c.news && c.news.length) {
        news.style.gridTemplateColumns = 'repeat(auto-fill,minmax(280px,1fr))';
        news.innerHTML = c.news.map(function (n) {
          return '<article style="background:#FFFFFF;border:1px solid #F0E4D2;border-radius:24px;overflow:hidden;display:flex;flex-direction:column"><div style="padding:24px;display:flex;flex-direction:column;gap:10px;flex:1">' +
            '<div style="font:700 13px Inter,sans-serif;color:#7A5A3A;letter-spacing:1.5px">' + esc(day(n.date, { day: 'numeric', month: 'long', year: 'numeric' }).toUpperCase()) + '</div>' +
            '<h3 style="margin:0;font:700 20px/1.3 Poppins,sans-serif;color:#24170E">' + esc(n.title) + '</h3>' +
            (n.body ? '<p style="margin:0;font:400 15px/1.6 Inter,sans-serif;color:#5A4430">' + para(n.body) + '</p>' : '') + '</div></article>';
        }).join('');
      }
      if (events && c.events && c.events.length) {
        events.innerHTML = c.events.map(function (e) {
          return '<div style="display:flex;gap:20px;align-items:flex-start;padding:20px 0;border-top:1px solid #F0E4D2"><div style="flex:none;width:96px;background:#FDEBC0;border-radius:14px;padding:12px 8px;text-align:center;font:800 15px/1.3 Poppins,sans-serif;color:#6B3A1E">' +
            esc(day(e.date, { day: 'numeric', month: 'short' })) + '<br><span style="font-weight:600;font-size:13px">' + esc(day(e.date, { year: 'numeric' })) + '</span></div><div>' +
            '<div style="font:700 20px/1.3 Poppins,sans-serif;color:#24170E">' + esc(e.title) + '</div>' +
            (e.location ? '<div style="font:600 14px Inter,sans-serif;color:#7A5A3A;margin-top:2px">' + esc(e.location) + '</div>' : '') +
            (e.body ? '<p style="margin:4px 0 0;font:400 15px/1.6 Inter,sans-serif;color:#5A4430">' + para(e.body) + '</p>' : '') + '</div></div>';
        }).join('');
      }
      if (gal && c.gallery && c.gallery.length) {
        gal.insertAdjacentHTML('afterbegin', c.gallery.filter(function (g) { return src(g.url); }).map(function (g) {
          var cap = g.caption || g.category;
          return '<button type="button" class="kw-g" data-c="' + esc(g.category) + '" data-src="' + esc(src(g.url)) + '" data-cap="' + esc(cap) + '" aria-label="View larger: ' + esc(cap) + '" style="border:0;padding:0;background:#EADBC4;border-radius:20px;overflow:hidden;cursor:zoom-in;position:relative;display:block">' +
            '<img src="' + esc(src(g.url)) + '" alt="' + esc(cap) + '" loading="lazy" style="width:100%;aspect-ratio:4/3;object-fit:cover;display:block">' +
            '<span style="position:absolute;left:0;right:0;bottom:0;padding:24px 16px 12px;background:linear-gradient(transparent,rgba(36,23,14,.8));color:#FFFFFF;font:600 14px Inter,sans-serif;text-align:left">' + esc(cap) + '</span></button>';
        }).join(''));
        var chips = document.getElementById('kw-chips');
        if (chips) {
          var have = Array.prototype.map.call(chips.querySelectorAll('.kw-chip'), function (b) { return b.getAttribute('data-f'); });
          c.gallery.forEach(function (g) {
            if (have.indexOf(g.category) >= 0) return;
            have.push(g.category);
            var b = chips.querySelector('.kw-chip:last-child').cloneNode(false);
            b.setAttribute('data-f', g.category); b.setAttribute('aria-pressed', 'false'); b.style.background = '#FFFFFF'; b.style.color = '#24170E'; b.textContent = g.category;
            chips.appendChild(b);
          });
        }
      }
      if (trainers && c.trainers && c.trainers.length) {
        var box = trainers.closest('[data-kw-trainers]');
        if (box) box.hidden = false;
        trainers.style.gridTemplateColumns = 'repeat(auto-fill,minmax(230px,1fr))';
        trainers.innerHTML = c.trainers.map(function (t) {
          var pic = src(t.photo) ? '<img src="' + esc(src(t.photo)) + '" alt="' + esc(t.name) + '" loading="lazy" style="width:100%;height:240px;object-fit:cover;border-radius:22px;display:block">'
            : '<div style="height:240px;border-radius:22px;background:#FDEBC0;display:flex;align-items:center;justify-content:center;font:800 56px Poppins,sans-serif;color:#8A5E00">' + esc(t.name.split(/\s+/).map(function (w) { return w[0]; }).slice(0, 2).join('').toUpperCase()) + '</div>';
          return '<div style="display:flex;flex-direction:column;gap:8px">' + pic + '<div style="font:700 18px Poppins,sans-serif;margin-top:2px">' + esc(t.name) + '</div>' +
            (t.title || t.courses ? '<div style="font:600 14px Inter,sans-serif;color:#7A5A3A">' + esc([t.title, t.courses].filter(Boolean).join(' · ')) + '</div>' : '') +
            (t.bio ? '<div style="font:400 15px/1.55 Inter,sans-serif;color:#5A4430">' + para(t.bio) + '</div>' : '') + '</div>';
        }).join('');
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

/* Once the visitor scrolls past the first screen: the WhatsApp button, and on phones a bar with "Apply now".
   The bar is only on pages about courses and joining, and steps aside when the footer is on screen. */
(function () {
  var wa = document.querySelector('.kw-wa'); if (!wa) return;
  var page = location.pathname.split('/').pop().replace(/\.html$/, '') || 'index', bar = null;
  if (/^(index|courses|course-.+|admissions|careers|about|intakes|news|gallery)$/.test(page)) {
    var course = page.indexOf('course-') === 0 && document.querySelector('main a[href^="' + window.kwPage('apply') + '?course="]');
    bar = document.createElement('div');
    bar.className = 'kw-cta';
    bar.innerHTML = '<a class="kw-cta-go">Apply now</a><a class="kw-cta-wa" target="_blank" rel="noopener">WhatsApp</a>';
    bar.firstChild.href = course ? course.getAttribute('href') : window.kwPage('apply');
    bar.lastChild.href = wa.href;
    document.body.appendChild(bar);
    document.body.classList.add('kw-has-cta');
  }
  var footer = document.querySelector('footer');
  function check() {
    var past = window.scrollY > window.innerHeight * 0.6;
    wa.classList.toggle('kw-show', past);
    if (bar) bar.classList.toggle('kw-show', past && !(footer && footer.getBoundingClientRect().top < window.innerHeight));
  }
  window.addEventListener('scroll', check, { passive: true }); check();
})();
