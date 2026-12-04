// Resolve o tema antes de pintar. Preferências antigas de Sistema mantêm a aparência inicial.
(function () {
  var pref = 'dark';
  try { pref = localStorage.getItem('nb-theme') || 'dark'; } catch (e) {}
  var dark = pref === 'system' ? window.matchMedia('(prefers-color-scheme: dark)').matches : pref !== 'light';
  document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
})();
