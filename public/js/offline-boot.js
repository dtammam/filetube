'use strict';
// Full offline view (plan 2026-12-03-offline-view-full E1, E7, findings 1, 2, 3, 7): the FIRST script on the derived offline page, in
// <head>, before anything reads localStorage or the URL. host-adapter.js loads at the end of <body>, so this reads the RAW
// window.FileTubeHost.offlinePrefs the app injected at document start, never FileTube.host. It:
//  (1) writes the mirrored preferences (string values of the mirrored keys only) into this origin's localStorage, so the era, mode and
//      icon set the user chose online are the ones that show here (offline changes stay on this origin; the next mirror overwrites);
//  (2) forces Modern (writes ft-modern-mode = on): without it the home renders an empty classic page;
//  (3) clears ft-last-session before common.js reads it (maybeRestoreLastSession would location.replace to a deep path);
//  (3b) resets the Modern home's chip filter (filetube_modern_chip) to 'all': this origin keeps its own storage, so a chip picked
//      here once (Audio) would otherwise come back on every launch. The page always opens on Home with All; picks still work in-session;
//  (4) history.replaceState to '/' keeping the router state (the entry path /offline-view.html is not a router route);
//  (5) marks the page (html and body class "ft-offline-page") so css/offline.css scopes every rule to this page only.
(function (w) {
  var MIRROR_KEYS = ['ft-era', 'ft-mode', 'ft-modern-mode', 'ft-icons', 'ft-music-skin', 'ft-music-shuffle', 'ft-star-ratings',
    'ft-sticker', 'ft-rate', 'ft-tray-mode', 'ft-pocket-sideways', 'ft-wheel-config', 'ft-pocket-lighting'];
  var MAX_VALUE = 4096;
  var d = w.document.documentElement;
  var raw = w.FileTubeHost;
  try {
    var prefs = raw && raw.offlinePrefs && typeof raw.offlinePrefs === 'object' ? raw.offlinePrefs : {};
    for (var i = 0; i < MIRROR_KEYS.length; i++) {
      var k = MIRROR_KEYS[i];
      if (Object.prototype.hasOwnProperty.call(prefs, k) && typeof prefs[k] === 'string' && prefs[k].length <= MAX_VALUE) w.localStorage.setItem(k, prefs[k]);
    }
    w.localStorage.setItem('ft-modern-mode', 'on');
    w.localStorage.removeItem('ft-last-session');
    w.localStorage.setItem('filetube_modern_chip', 'all');
  } catch (_) { /* storage blocked: the page still boots (Modern is also set on <html> below) */ }
  d.setAttribute('data-modern', 'on');
  d.classList.add('ft-offline', 'ft-offline-page');
  try {
    if (w.location.pathname !== '/') {
      // carry the entry's router state forward (depth, browseDepth, view state) with its new url; never replace it with null
      var prev = w.history.state;
      w.history.replaceState(prev && typeof prev === 'object' ? Object.assign({}, prev, { url: '/' }) : prev, '', '/');
    }
  } catch (_) { /* a sandbox without history: the router then sees the entry path */ }
  w.document.addEventListener('DOMContentLoaded', function () {
    if (w.document.body) w.document.body.classList.add('ft-offline-page');
  });
})(window);
