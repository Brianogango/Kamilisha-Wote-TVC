/* Small helpers for the admin and portal. No inline scripts are allowed by the security policy. */
(function () {
  'use strict';
  // Mobile menu
  var t = document.querySelector('.navtoggle'), nav = document.getElementById('sidenav');
  if (t && nav) {
    t.addEventListener('click', function () {
      var open = nav.classList.toggle('open');
      t.setAttribute('aria-expanded', open ? 'true' : 'false');
      t.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
    });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') { nav.classList.remove('open'); t.setAttribute('aria-expanded', 'false'); } });
  }

  // Ask before destructive actions
  document.addEventListener('submit', function (e) {
    var f = e.target, msg = f.getAttribute('data-confirm');
    var sub = e.submitter;
    if (sub && sub.getAttribute('data-confirm')) msg = sub.getAttribute('data-confirm');
    if (msg && !window.confirm(msg)) e.preventDefault();
  }, true);

  // Filters submit when a select changes
  document.querySelectorAll('form.filters select').forEach(function (s) {
    s.addEventListener('change', function () { s.form.submit(); });
  });

  // iPhones show nothing in an empty date box, so mark the empty ones and the stylesheet adds a hint
  document.querySelectorAll('input[type=date]').forEach(function (d) {
    var mark = function () { d.classList.toggle('nodate', !d.value); };
    d.addEventListener('input', mark);
    d.addEventListener('change', mark);
    if (d.form) d.form.addEventListener('reset', function () { setTimeout(mark); });
    mark();
  });

  // Reply templates: fill the subject and message boxes
  var data = document.getElementById('kw-templates');
  if (data) {
    var list = JSON.parse(data.textContent || '[]');
    document.querySelectorAll('[data-template-picker]').forEach(function (sel) {
      sel.addEventListener('change', function () {
        var tpl = list.filter(function (x) { return String(x.id) === sel.value; })[0];
        if (!tpl) return;
        var form = sel.closest('form');
        var subj = form.querySelector('[name=subject]'), body = form.querySelector('[name=body]');
        if (subj) subj.value = tpl.subject || '';
        if (body) { body.value = tpl.body || ''; body.focus(); }
      });
    });
  }

  // Copy buttons
  document.querySelectorAll('[data-copy]').forEach(function (b) {
    b.addEventListener('click', function () {
      var el = document.getElementById(b.getAttribute('data-copy'));
      if (!el) return;
      var text = el.value !== undefined ? el.value : el.textContent;
      if (el.select) el.select();
      (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject()).then(function () {
        b.textContent = 'Copied';
      }, function () { document.execCommand('copy'); b.textContent = 'Copied'; });
      setTimeout(function () { b.textContent = 'Copy'; }, 2000);
    });
  });

  // Print buttons
  document.querySelectorAll('[data-print]').forEach(function (b) { b.addEventListener('click', function () { window.print(); }); });

  // WhatsApp forms open in a new tab, then the page reloads to show the logged reply
  document.querySelectorAll('form[data-wa]').forEach(function (f) {
    f.addEventListener('submit', function () { setTimeout(function () { location.reload(); }, 1500); });
  });

  // Courses and fees: quick choices and the live "What learners see" preview
  document.querySelectorAll('[data-fill]').forEach(function (b) {
    var input = document.getElementById(b.getAttribute('data-fill'));
    if (!input) return;
    var mark = function () { b.setAttribute('aria-pressed', input.value.trim() === b.getAttribute('data-value') ? 'true' : 'false'); };
    b.addEventListener('click', function () { input.value = b.getAttribute('data-value'); input.dispatchEvent(new Event('input', { bubbles: true })); input.focus(); });
    input.addEventListener('input', mark);
    mark();
  });
  var payForm = document.querySelector('[data-pay-form]');
  if (payForm) {
    var val = function (n) { var el = payForm.elements[n]; return el ? el.value.trim() : ''; };
    var show = function (key, on) { document.querySelectorAll('[data-pv="' + key + '"]').forEach(function (el) { el.hidden = !on; }); };
    var update = function () {
      document.querySelectorAll('[data-pv-text]').forEach(function (el) { el.textContent = val(el.getAttribute('data-pv-text')); });
      document.querySelectorAll('[data-pv-list]').forEach(function (ul) {
        ul.textContent = '';
        val(ul.getAttribute('data-pv-list')).split('\n').map(function (x) { return x.trim(); }).filter(Boolean).forEach(function (t) {
          var li = document.createElement('li'); li.textContent = t; ul.appendChild(li);
        });
      });
      var paybill = !!val('paybill'), till = !!val('till');
      show('mpesa', paybill || till);
      document.querySelectorAll('[data-pv="mpesa"] .pv-steps').forEach(function (el) { el.hidden = !paybill; });
      show('till', till);
      show('mpesa-empty', !paybill && !till);
      show('bank', !!val('bank_account'));
      show('bank-empty', !val('bank_account'));
      show('branch', !!val('bank_branch'));
    };
    payForm.addEventListener('input', update);
    update();
  }

  // Reply templates: placeholders go where you are typing, and each template shows a filled-in preview
  var varsBox = document.querySelector('[data-tpl-vars]');
  if (varsBox) {
    var vars = {};
    try { vars = JSON.parse(varsBox.getAttribute('data-tpl-vars')) || {}; } catch (e) { vars = {}; }
    var fill = function (t) { return String(t || '').replace(/\{(\w+)\}/g, function (m, k) { return vars[k] != null && vars[k] !== '' ? String(vars[k]) : m; }); };
    var lastField = null;
    document.querySelectorAll('[data-tpl]').forEach(function (form) {
      var subj = form.querySelector('[data-tpl-subject]'), body = form.querySelector('[data-tpl-body]');
      var outS = form.querySelector('[data-tpl-out-subject]'), outB = form.querySelector('[data-tpl-out-body]');
      var draw = function () { outS.textContent = fill(subj.value) || '(no subject)'; outB.textContent = fill(body.value); };
      [subj, body].forEach(function (el) { el.addEventListener('focus', function () { lastField = el; }); });
      form.addEventListener('input', draw);
      draw();
    });
    document.querySelectorAll('[data-ph]').forEach(function (b) {
      b.addEventListener('click', function () {
        var el = lastField || document.querySelector('[data-tpl-body]');
        if (!el) return;
        var text = b.getAttribute('data-ph'), st = el.selectionStart == null ? el.value.length : el.selectionStart, en = el.selectionEnd == null ? st : el.selectionEnd;
        el.value = el.value.slice(0, st) + text + el.value.slice(en);
        el.focus();
        el.setSelectionRange(st + text.length, st + text.length);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      });
    });
  }

  // Settings: live preview of the notice bar
  var notice = document.getElementById('announcement');
  var noticeOut = document.querySelector('[data-notice-preview]');
  if (notice && noticeOut) {
    var drawNotice = function () {
      var t = notice.value.trim();
      noticeOut.hidden = !t;
      noticeOut.querySelector('span').textContent = t;
      var link = document.getElementById('announcement_link');
      noticeOut.querySelector('a').hidden = !(link && link.value.trim());
    };
    notice.addEventListener('input', drawNotice);
    var nl = document.getElementById('announcement_link');
    if (nl) nl.addEventListener('input', drawNotice);
    drawNotice();
  }

  // Tabs: <div data-tabs> with role=tab buttons (aria-controls = panel id). Opens the tab holding the
  // element named in the address (#reply, #history) so links and redirects land on the right panel.
  document.querySelectorAll('[data-tabs]').forEach(function (box) {
    var tabs = Array.prototype.slice.call(box.querySelectorAll('[role=tab]'));
    var panelOf = function (t) { return document.getElementById(t.getAttribute('aria-controls')); };
    var show = function (tab, focus) {
      tabs.forEach(function (t) {
        var on = t === tab;
        t.setAttribute('aria-selected', on ? 'true' : 'false');
        t.tabIndex = on ? 0 : -1;
        panelOf(t).hidden = !on;
      });
      if (focus) tab.focus();
    };
    tabs.forEach(function (t, i) {
      t.addEventListener('click', function () { show(t); });
      t.addEventListener('keydown', function (e) {
        var j = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? i + 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? i - 1 : null;
        if (j === null) return;
        e.preventDefault();
        show(tabs[(j + tabs.length) % tabs.length], true);
      });
    });
    var fromHash = function () {
      var want = null;
      var target = location.hash.length > 1 ? document.getElementById(location.hash.slice(1)) : null;
      if (target) tabs.forEach(function (t) { var p = panelOf(t); if (p === target || p.contains(target)) want = t; });
      return want;
    };
    show(fromHash() || tabs.filter(function (t) { return t.getAttribute('aria-selected') === 'true'; })[0] || tabs[0]);
    window.addEventListener('hashchange', function () { var t = fromHash(); if (t) show(t); });
  });
})();

/* Student portal: wait for an M-Pesa prompt to be answered, and read a pasted M-Pesa message. */
(function () {
  var wait = document.querySelector('[data-reload]');
  if (wait) {
    // reload a few times while the prompt is open on the phone (about two minutes at most)
    var key = 'kw-reload:' + location.pathname, n = Number(sessionStorage.getItem(key) || 0);
    if (n < 15) { sessionStorage.setItem(key, n + 1); setTimeout(function () { location.reload(); }, Number(wait.getAttribute('data-reload')) * 1000); }
  } else {
    try { sessionStorage.removeItem('kw-reload:' + location.pathname); } catch (e) { /* private mode */ }
  }
  document.querySelectorAll('[data-mpesa-paste]').forEach(function (f) {
    var msg = f.querySelector('[name=message]'), amt = f.querySelector('[name=amount]'), ref = f.querySelector('[name=reference]');
    if (!msg) return;
    msg.addEventListener('input', function () {
      var t = msg.value.replace(/\s+/g, ' ');
      var code = t.match(/\b([A-Z0-9]{10})\b(?=\s*Confirmed)/i) || t.match(/^\s*([A-Z0-9]{10})\b/i);
      var a = t.match(/Ksh\.?\s?([\d,]+(?:\.\d{1,2})?)/i);
      // keeps up while the message is typed or corrected, but never replaces what the student typed in the box
      var put = function (box, v) { if (!box.value || box.value === box.getAttribute('data-read')) { box.value = v; box.setAttribute('data-read', v); } };
      if (code) put(ref, code[1].toUpperCase());
      if (a) put(amt, String(Math.round(Number(a[1].replace(/,/g, '')))));
    });
  });
})();

/* A filter that applies as soon as it changes, such as the intake on the marks sheet. */
document.addEventListener('change', function (e) {
  if (e.target.matches && e.target.matches('select[data-autosubmit]') && e.target.form) e.target.form.submit();
});

/* Switching course: the new course's fee is filled in when the course is picked. */
document.addEventListener('change', function (e) {
  var sel = e.target;
  if (!sel.matches || !sel.matches('select[data-fee-target]')) return;
  var box = document.getElementById(sel.getAttribute('data-fee-target'));
  var opt = sel.options[sel.selectedIndex];
  if (box && opt) box.value = opt.getAttribute('data-fee') || '';
});

/* Portal request form: show only the questions for the kind of request picked. */
(function () {
  var form = document.querySelector('form[data-reqform]');
  if (!form) return;
  var sel = form.querySelector('select[name=type]');
  var show = function () {
    form.querySelectorAll('[data-for]').forEach(function (el) {
      var on = el.getAttribute('data-for').split('|').indexOf(sel.value) >= 0;
      el.hidden = !on;
      el.querySelectorAll('input,select,textarea').forEach(function (i) { i.disabled = !on; });
    });
  };
  sel.addEventListener('change', show);
  show();
})();

/* Photos for the website: a big phone photo is made smaller before it is sent, so uploads are quick and
   visitors use little data. It also leaves out the place where the photo was taken. Small ones go as they are. */
document.addEventListener('change', function (e) {
  var input = e.target, file = input.files && input.files[0];
  if (!input.matches || !input.matches('input[type=file][data-shrink]') || !file) return;
  if (!/^image\/(jpeg|png)$/.test(file.type) || file.size < 300 * 1024 || !window.createImageBitmap || !window.DataTransfer) return;
  var buttons = input.form ? input.form.querySelectorAll('button[type=submit]') : [];
  buttons.forEach(function (b) { b.disabled = true; });
  createImageBitmap(file, { imageOrientation: 'from-image' }).then(function (pic) {
    var k = Math.min(1, 1600 / Math.max(pic.width, pic.height));
    var c = document.createElement('canvas');
    c.width = Math.round(pic.width * k); c.height = Math.round(pic.height * k);
    var g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    g.drawImage(pic, 0, 0, c.width, c.height);
    return new Promise(function (done) { c.toBlob(done, 'image/jpeg', 0.82); });
  }).then(function (blob) {
    if (!blob || blob.size >= file.size || input.files[0] !== file) return;
    var dt = new DataTransfer();
    dt.items.add(new File([blob], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' }));
    input.files = dt.files;
  }).catch(function () { /* the original is sent instead */ })
    .then(function () { buttons.forEach(function (b) { b.disabled = false; }); });
});
