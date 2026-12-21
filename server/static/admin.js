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
      el.select();
      (navigator.clipboard ? navigator.clipboard.writeText(el.value) : Promise.reject()).then(function () {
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
})();
