(function () {
  var stored = null;
  try { stored = localStorage.getItem('pb-theme'); } catch (e) { /* private mode */ }
  var dark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  document.documentElement.dataset.theme = stored === 'light' || stored === 'dark' ? stored : (dark ? 'dark' : 'light');
})();
