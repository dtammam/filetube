'use strict';
// v1.413.0 offline view (plan D7): the first script that runs on offline-view.html, before the stylesheets paint. (1) The preferences the server
// page mirrored (host.offlinePrefs) are written into this origin's localStorage, so the era, mode and icon set the user chose online
// are the ones that show here; (2) the era / mode / icon set go on <html> (the FOUC guard every shell carries inline, as an external file
// here because the page's CSP forbids inline scripts); (3) the icon sprite is injected once the body exists. Offline changes to these
// keys stay on this origin: nothing writes them back (Dean's ruling 3), and the next mirror overwrites them.
(function (w) {
  var d = w.document.documentElement;
  var host = w.FileTube && w.FileTube.host;
  try {
    var prefs = host && host.offlinePrefs ? host.offlinePrefs : {};
    for (var k in prefs) {
      if (Object.prototype.hasOwnProperty.call(prefs, k)) w.localStorage.setItem(k, prefs[k]);
    }
  } catch (_) { /* storage blocked: the defaults below apply */ }
  try {
    var eras = ['2005', '2009', '2014', '2021'];
    var modes = ['light', 'dark'];
    var e = w.localStorage.getItem('ft-era');
    var m = w.localStorage.getItem('ft-mode');
    var era = eras.indexOf(e) >= 0 ? e : '2021';
    var mode = modes.indexOf(m) >= 0 ? m : 'light';
    d.setAttribute('data-theme', era);
    d.setAttribute('data-mode', mode);
    var iconSets = ['outlined', 'rounded', 'filled'];
    var iconAutoMap = { '2005': 'filled', '2009': 'filled', '2014': 'filled', '2021': 'rounded' };
    var stored = w.localStorage.getItem('ft-icons');
    if (stored === 'emoji') stored = 'filled';
    d.setAttribute('data-icons', iconSets.indexOf(stored) >= 0 ? stored : stored === 'auto' ? iconAutoMap[era] : 'outlined');
    if (w.localStorage.getItem('ft-star-ratings') === 'hidden') d.classList.add('ft-hide-stars');
  } catch (_) {
    d.setAttribute('data-theme', '2021');
    d.setAttribute('data-mode', 'light');
    d.setAttribute('data-icons', 'outlined');
  }
  w.document.addEventListener('DOMContentLoaded', function () {
    try { if (w.FTIcons && typeof w.FTIcons.inject === 'function') w.FTIcons.inject(); } catch (_) { /* no sprite: text labels carry */ }
  });
})(window);
