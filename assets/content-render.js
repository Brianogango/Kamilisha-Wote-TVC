/* Builds the News and Gallery pages from assets/content.js. Edit content.js, not this file. */
(function () {
  function el(tag, style, text) { var e = document.createElement(tag); if (style) e.setAttribute('style', style); if (text) e.textContent = text; return e; }
  var EYE = 'font:700 13px Inter,sans-serif;color:#7A5A3A;letter-spacing:1.5px';
  var H3 = 'margin:0;font:700 20px/1.3 Poppins,sans-serif;color:#24170E';
  var P = 'margin:0;font:400 15px/1.6 Inter,sans-serif;color:#5A4430';
  var LINK = 'font:600 15px Poppins,sans-serif;color:#6B3A1E;text-decoration:none';

  /* ---------- News ---------- */
  var news = document.getElementById('kw-news');
  if (news && window.KW_NEWS && KW_NEWS.length) {
    news.innerHTML = '';
    KW_NEWS.forEach(function (n) {
      var a = el('article', 'background:#FFFFFF;border:1px solid #F0E4D2;border-radius:24px;overflow:hidden;display:flex;flex-direction:column');
      if (n.photo) { var img = el('img', 'width:100%;aspect-ratio:16/10;object-fit:cover;display:block'); img.src = n.photo; img.alt = n.title || ''; img.loading = 'lazy'; a.appendChild(img); }
      var b = el('div', 'padding:24px;display:flex;flex-direction:column;gap:10px;flex:1');
      var meta = [n.tag, n.date].filter(Boolean).join(' · ');
      if (meta) b.appendChild(el('div', EYE, meta));
      b.appendChild(el('h3', H3, n.title || ''));
      var text = String(n.text || ''), long = text.length > 220;
      var p = el('p', P + ';white-space:pre-line', long ? text.slice(0, text.lastIndexOf(' ', 200)) + '…' : text);
      b.appendChild(p);
      var row = el('div', 'margin-top:auto;padding-top:6px;display:flex;gap:18px;flex-wrap:wrap');
      if (long) {
        var more = el('button', 'border:0;background:none;padding:0;cursor:pointer;' + LINK, 'Read more');
        more.type = 'button'; more.setAttribute('aria-expanded', 'false');
        more.addEventListener('click', function () {
          var open = more.getAttribute('aria-expanded') === 'true';
          p.textContent = open ? text.slice(0, text.lastIndexOf(' ', 200)) + '…' : text;
          more.textContent = open ? 'Read more' : 'Show less'; more.setAttribute('aria-expanded', open ? 'false' : 'true');
        });
        row.appendChild(more);
      }
      if (n.link) { var l = el('a', LINK, (n.linkText || 'Find out more') + ' →'); l.href = n.link; row.appendChild(l); }
      if (row.children.length) b.appendChild(row);
      a.appendChild(b); news.appendChild(a);
    });
  }

  /* ---------- Events ---------- */
  var ev = document.getElementById('kw-events');
  if (ev && window.KW_EVENTS) {
    ev.innerHTML = '';
    KW_EVENTS.forEach(function (x) {
      var r = el('div', 'display:flex;gap:20px;align-items:flex-start;padding:20px 0;border-top:1px solid #F0E4D2');
      r.appendChild(el('div', 'flex:none;width:110px;background:#FDEBC0;border-radius:14px;padding:12px 8px;text-align:center;font:800 14px/1.3 Poppins,sans-serif;color:#6B3A1E', x.when || ''));
      var d = el('div'); d.appendChild(el('div', H3, x.title || '')); var t = el('p', P, x.text || ''); t.style.marginTop = '4px'; d.appendChild(t);
      r.appendChild(d); ev.appendChild(r);
    });
  }

  /* ---------- Gallery ---------- */
  var gal = document.getElementById('kw-gal'), chips = document.getElementById('kw-chips');
  if (gal && window.KW_PHOTOS && KW_PHOTOS.length) {
    gal.innerHTML = '';
    var groups = ['All'];
    KW_PHOTOS.forEach(function (ph) {
      if (ph.group && groups.indexOf(ph.group) < 0) groups.push(ph.group);
      var b = el('button', 'border:0;padding:0;background:#EADBC4;border-radius:20px;overflow:hidden;cursor:zoom-in;position:relative;display:block');
      b.type = 'button'; b.className = 'kw-g'; b.setAttribute('data-c', ph.group || ''); b.setAttribute('data-src', ph.photo); b.setAttribute('data-cap', ph.caption || '');
      b.setAttribute('aria-label', 'View larger: ' + (ph.caption || 'photo'));
      var img = el('img', 'width:100%;aspect-ratio:4/3;object-fit:cover;display:block'); img.src = ph.photo; img.alt = ph.caption || ''; img.loading = 'lazy'; b.appendChild(img);
      if (ph.caption) b.appendChild(el('span', 'position:absolute;left:0;right:0;bottom:0;padding:24px 16px 12px;background:linear-gradient(transparent,rgba(36,23,14,.8));color:#FFFFFF;font:600 14px Inter,sans-serif;text-align:left', ph.caption));
      gal.appendChild(b);
    });
    if (chips) {
      chips.innerHTML = '';
      groups.forEach(function (g, i) {
        var c = el('button', 'border:1.5px solid #E0C9A6;font:600 14px Inter,sans-serif;padding:10px 18px;border-radius:999px;cursor:pointer', g);
        c.type = 'button'; c.className = 'kw-chip'; c.setAttribute('data-f', g); c.setAttribute('aria-pressed', i === 0 ? 'true' : 'false');
        c.style.background = i === 0 ? '#6B3A1E' : '#FFFFFF'; c.style.color = i === 0 ? '#FFFFFF' : '#24170E';
        chips.appendChild(c);
      });
      chips.hidden = groups.length < 3;
    }
  }
  if (gal) {
    var items = gal.querySelectorAll('.kw-g');
    if (chips) chips.addEventListener('click', function (e) {
      var b = e.target.closest('.kw-chip'); if (!b) return;
      var f = b.getAttribute('data-f');
      chips.querySelectorAll('.kw-chip').forEach(function (c) { var on = c === b; c.setAttribute('aria-pressed', on); c.style.background = on ? '#6B3A1E' : '#FFFFFF'; c.style.color = on ? '#FFFFFF' : '#24170E'; });
      items.forEach(function (i) { i.style.display = (f === 'All' || i.getAttribute('data-c') === f) ? '' : 'none'; });
    });
    var lb = document.getElementById('kw-lb');
    if (lb && lb.showModal) {
      items.forEach(function (i) { i.addEventListener('click', function () {
        lb.querySelector('img').src = i.getAttribute('data-src'); lb.querySelector('img').alt = i.getAttribute('data-cap');
        lb.querySelector('figcaption span').textContent = i.getAttribute('data-cap'); lb.showModal();
      }); });
      lb.querySelector('button').addEventListener('click', function () { lb.close(); });
      lb.addEventListener('click', function (e) { if (e.target === lb) lb.close(); });
    }
  }
})();
