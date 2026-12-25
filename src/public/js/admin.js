(function () {
  'use strict';
  var wrap = document.querySelector('[data-specs]');
  var tpl = document.querySelector('[data-spec-template]');
  var addBtn = document.querySelector('[data-spec-add]');
  if (!wrap || !tpl || !addBtn) return;

  addBtn.addEventListener('click', function () {
    var node = tpl.content.firstElementChild.cloneNode(true);
    wrap.appendChild(node);
    var first = node.querySelector('input[name="spec_label_en"]');
    if (first) first.focus();
  });

  wrap.addEventListener('click', function (e) {
    var btn = e.target.closest('[data-spec-remove]');
    if (!btn) return;
    var row = btn.closest('[data-spec-row]');
    if (row && wrap.querySelectorAll('[data-spec-row]').length > 1) row.remove();
  });
})();
