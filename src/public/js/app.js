(function () {
  'use strict';

  var root = document.documentElement;
  document.querySelectorAll('[data-theme-toggle]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var next = root.dataset.theme === 'dark' ? 'light' : 'dark';
      root.dataset.theme = next;
      try { localStorage.setItem('pb-theme', next); } catch (e) {}
    });
  });

  var shell = document.querySelector('[data-filter-shell]');
  if (shell && window.matchMedia('(max-width: 900px)').matches) shell.open = false;

  var input = document.querySelector('[data-search-input]');
  document.addEventListener('keydown', function (e) {
    if (e.key === '/' && input && document.activeElement !== input && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) {
      e.preventDefault();
      input.focus();
    }
  });

  var KEY = 'pb-compare';
  var selected = [];
  try { selected = JSON.parse(sessionStorage.getItem(KEY) || '[]'); } catch (e) { selected = []; }
  var bar = document.querySelector('[data-cmp-bar]');
  var namesEl = document.querySelector('[data-cmp-names]');
  var goEl = document.querySelector('[data-cmp-go]');
  var clearEl = document.querySelector('[data-cmp-clear]');
  var locale = document.documentElement.lang || 'en';

  function save() {
    try { sessionStorage.setItem(KEY, JSON.stringify(selected)); } catch (e) {}
  }

  function renderTray() {
    if (!bar) return;
    bar.classList.toggle('is-open', selected.length > 0);
    if (namesEl) namesEl.textContent = selected.map(function (s) { return s.name; }).join(' · ');
    if (goEl) goEl.href = '/' + locale + '/compare?parts=' + selected.map(function (s) { return s.slug; }).join(',');
    document.querySelectorAll('[data-cmp]').forEach(function (b) {
      var on = selected.some(function (s) { return s.slug === b.dataset.cmp; });
      b.textContent = on ? (b.dataset.inLabel || b.textContent) : (b.dataset.outLabel || b.textContent);
      b.classList.toggle('btn', on);
      b.classList.toggle('btn-ghost', !on);
    });
  }

  document.addEventListener('click', function (e) {
    var btn = e.target.closest('[data-cmp]');
    if (!btn) return;
    var slug = btn.dataset.cmp;
    var i = selected.findIndex(function (s) { return s.slug === slug; });
    if (i >= 0) selected.splice(i, 1);
    else {
      if (selected.length >= 3) selected.shift();
      selected.push({ slug: slug, name: btn.dataset.name || slug });
    }
    save();
    renderTray();
  });
  if (clearEl) clearEl.addEventListener('click', function () { selected = []; save(); renderTray(); });

  var form = document.querySelector('[data-search-form]');
  var rows = document.querySelector('[data-rows]');
  var countEl = document.querySelector('[data-count]');
  var emptyEl = document.querySelector('[data-empty]');
  var stateEl = document.querySelector('[data-search-state]');
  var labels = {
    compare: form && form.dataset.compareLabel,
    inCompare: form && form.dataset.inCompare,
    loading: form && form.dataset.loading,
    count: form && form.dataset.countLabel
  };

  function chip(cls, text) {
    var s = document.createElement('span');
    s.className = 'chip ' + cls;
    s.textContent = text;
    return s;
  }

  function rowEl(p) {
    var li = document.createElement('li');
    li.className = 'row';
    li.dataset.slug = p.slug;

    var a = document.createElement('a');
    a.className = 'row-link';
    a.href = p.href;
    var name = document.createElement('span');
    name.className = 'row-name';
    name.textContent = p.name;
    var pn = document.createElement('span');
    pn.className = 'row-pn';
    pn.textContent = p.partNumber || '';
    var sum = document.createElement('span');
    sum.className = 'row-sum';
    sum.textContent = p.summary || '';
    a.appendChild(name); a.appendChild(pn); a.appendChild(sum);

    var meta = document.createElement('div');
    meta.className = 'row-meta';
    meta.appendChild(chip('chip-cat', p.categoryLabel));
    p.voltages.forEach(function (v) { meta.appendChild(chip('chip-volt', v + ' V')); });
    p.interfaces.forEach(function (i) { meta.appendChild(chip('', i)); });

    var actions = document.createElement('div');
    actions.className = 'row-actions';
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn-ghost btn-sm';
    btn.dataset.cmp = p.slug;
    btn.dataset.name = p.name;
    btn.dataset.outLabel = labels.compare || 'Compare';
    btn.dataset.inLabel = labels.inCompare || 'In comparison';
    btn.textContent = labels.compare || 'Compare';
    actions.appendChild(btn);

    li.appendChild(a); li.appendChild(meta); li.appendChild(actions);
    return li;
  }

  function currentQuery() {
    var u = new URL(window.location.href);
    return {
      q: u.searchParams.get('q') || '',
      cat: u.searchParams.get('cat') || '',
      v: u.searchParams.get('v') || '',
      iface: u.searchParams.get('iface') || '',
      sort: u.searchParams.get('sort') || 'name'
    };
  }

  var controller = null;
  function load(q) {
    var params = new URLSearchParams();
    if (q.q) params.set('q', q.q);
    if (q.cat) params.set('cat', q.cat);
    if (q.v) params.set('v', q.v);
    if (q.iface) params.set('iface', q.iface);
    if (q.sort && q.sort !== 'name') params.set('sort', q.sort);
    params.set('locale', locale);

    if (controller) controller.abort();
    controller = new AbortController();
    if (stateEl) stateEl.textContent = labels.loading || '';

    fetch('/api/parts?' + params.toString(), { signal: controller.signal, headers: { accept: 'application/json' } })
      .then(function (r) { if (!r.ok) throw new Error('bad status'); return r.json(); })
      .then(function (data) {
        if (!rows) return;
        rows.textContent = '';
        data.parts.forEach(function (p) { rows.appendChild(rowEl(p)); });
        if (countEl) countEl.textContent = data.count + ' ' + (labels.count || '');
        if (emptyEl) emptyEl.hidden = data.count !== 0;
        if (stateEl) stateEl.textContent = '';
        var url = new URL(window.location.href);
        ['q', 'cat', 'v', 'iface', 'sort'].forEach(function (k) { url.searchParams.delete(k); });
        if (q.q) url.searchParams.set('q', q.q);
        if (q.cat) url.searchParams.set('cat', q.cat);
        if (q.v) url.searchParams.set('v', q.v);
        if (q.iface) url.searchParams.set('iface', q.iface);
        if (q.sort && q.sort !== 'name') url.searchParams.set('sort', q.sort);
        history.replaceState(null, '', url);
        renderTray();
      })
      .catch(function (err) { if (err.name !== 'AbortError' && stateEl) stateEl.textContent = ''; });
  }

  if (form && rows) {
    var timer = null;
    if (input) {
      input.addEventListener('input', function () {
        clearTimeout(timer);
        timer = setTimeout(function () { load(Object.assign(currentQuery(), { q: input.value.trim() })); }, 140);
      });
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        load(Object.assign(currentQuery(), { q: input.value.trim() }));
      });
    }
    document.querySelectorAll('.filters a[href]').forEach(function (link) {
      link.addEventListener('click', function (e) {
        e.preventDefault();
        var u = new URL(link.href, window.location.origin);
        load({
          q: u.searchParams.get('q') || '',
          cat: u.searchParams.get('cat') || '',
          v: u.searchParams.get('v') || '',
          iface: u.searchParams.get('iface') || '',
          sort: u.searchParams.get('sort') || 'name'
        });
        if (input) input.value = u.searchParams.get('q') || '';
      });
    });
    renderTray();
  }
})();

// Per-board drivers: switch the Windows release shown for every component card.
(function () {
  document.querySelectorAll('.drivers-block').forEach(function (block) {
    var btns = Array.prototype.slice.call(block.querySelectorAll('.os-btn'));
    var slots = Array.prototype.slice.call(block.querySelectorAll('.driver-slot'));
    var cards = Array.prototype.slice.call(block.querySelectorAll('.driver-card'));
    function apply(os) {
      btns.forEach(function (b) {
        var on = b.dataset.os === os;
        b.classList.toggle('is-on', on);
        b.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      slots.forEach(function (s) { s.classList.toggle('is-hidden', s.dataset.os !== os); });
      cards.forEach(function (c) {
        var any = Array.prototype.slice.call(c.querySelectorAll('.driver-slot')).some(function (s) { return s.dataset.os === os; });
        c.classList.toggle('is-hidden', !any);
      });
    }
    btns.forEach(function (b) { b.addEventListener('click', function () { apply(b.dataset.os); }); });
  });
})();
