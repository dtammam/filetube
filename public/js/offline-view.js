'use strict';
// Full offline view (plan 2026-12-03-offline-view-full E7, E9 follow-up 2): the offline CHROME on top of the real FileTube home. The grid,
// the chips, the players and Pocket are the real modules (common.js, main.js, player.js, music.js ...); this file adds only what is
// specific to being offline: the logo from the bundle, the "Offline" strip with "Try the server again" and the Storage sheet, the
// back-online banner, and the one library subscription. Hiding the server-only controls is css/offline.css (scoped to html.ft-offline),
// never an edit to an online module. Reads everything from FileTube.offlineData; calls no /api.
(function (root) {
  var KIND_LABEL = { track: 'Music', podcastEpisode: 'Podcasts', video: 'Videos', tvEpisode: 'TV' };
  var STAT_LABEL = { track: 'Downloaded music', podcastEpisode: 'Downloaded podcasts', video: 'Downloaded videos', tvEpisode: 'Downloaded TV' };
  var KIND_ORDER = ['video', 'tvEpisode', 'track', 'podcastEpisode'];

  function fmtBytes(n) {
    n = Number(n);
    if (!isFinite(n) || n < 0) return '0 B';
    var units = ['B', 'KB', 'MB', 'GB', 'TB'], i = 0;
    while (n >= 1000 && i < units.length - 1) { n /= 1000; i++; }
    return (i === 0 ? String(Math.round(n)) : n.toFixed(n < 10 ? 1 : 0)) + ' ' + units[i];
  }

  function create(win) {
    var doc = win.document;
    var data = win.FileTube.offlineData;
    var host = win.FileTube.host;
    var ui = win.ui;
    var confirming = null; // the Remove button (by key) awaiting its second tap
    var sheet = null;
    var els = {};

    function el(tag, cls, text) {
      var e = doc.createElement(tag);
      if (cls) e.className = cls;
      if (text !== undefined) e.textContent = text;
      return e;
    }
    function button(label, cls, fn) {
      var b = el('button', 'ui-btn ' + cls);
      b.type = 'button';
      b.appendChild(el('span', 'ui-btn__label', label));
      b.addEventListener('click', fn);
      return b;
    }

    // ---- the logo: the bundle's own brand/logo-<mode> when it has one, else the text wordmark as online ---------------------------
    // The bundle lists brand/logo-light and brand/logo-dark only when the server could read a logo; a missing file is a 404 here, the
    // image never loads and the text stays (never a broken-image glyph). common.js's applyCustomLogoIfSet is a no-op offline.
    var logoMode = null;
    function paintLogo() {
      var logo = doc.querySelector('header .logo');
      if (!logo) return;
      var mode = doc.documentElement.getAttribute('data-mode') === 'dark' ? 'dark' : 'light';
      if (mode === logoMode) return;
      logoMode = mode;
      var img = doc.createElement('img');
      img.className = 'logo-img';
      img.alt = 'FileTube';
      img.addEventListener('load', function () {
        if (logoMode !== mode) return;
        while (logo.firstChild) logo.removeChild(logo.firstChild);
        logo.appendChild(img);
        doc.documentElement.classList.add('ft-custom-logo');
      });
      img.addEventListener('error', function () { /* no logo in the bundle: the text wordmark stays */ });
      img.src = '/brand/logo-' + mode;
    }

    // ---- the strip: "Offline", Storage, Try the server again; the back-online banner -------------------------------------------------
    function buildStrip() {
      var main = doc.getElementById('main-content');
      if (!main) return;
      var strip = el('div', 'ov-strip');
      strip.id = 'ov-strip';
      var label = el('span', 'ov-label', 'Offline');
      label.id = 'ov-label';
      var actions = el('div', 'ov-actions');
      els.storageBtn = button('Storage', 'ui-btn--tonal ui-btn--sm', openStorage);
      els.storageBtn.id = 'ov-storage-btn';
      els.online = button('Try the server again', 'ui-btn--tonal ui-btn--sm', function () { host.post('offline.goOnline'); });
      els.online.id = 'ov-online';
      actions.appendChild(els.storageBtn); actions.appendChild(els.online);
      strip.appendChild(label); strip.appendChild(actions);
      var banner = el('div', 'ov-banner');
      banner.id = 'ov-banner';
      banner.hidden = true;
      banner.setAttribute('role', 'status');
      banner.appendChild(el('span', 'ov-banner__text', 'You are back online.'));
      els.bannerGo = button('Open FileTube', 'ui-btn--primary ui-btn--sm', function () { host.post('offline.goOnline'); });
      els.bannerGo.id = 'ov-banner-go';
      banner.appendChild(els.bannerGo);
      els.banner = banner;
      main.insertBefore(banner, main.firstChild);
      main.insertBefore(strip, main.firstChild);
    }

    // ---- the Storage sheet: used per kind, free, cap, and one Remove per item (two taps, one downloads.remove each) -----------------
    function statRow(a, b) {
      var row = el('div', 'ov-stat');
      row.appendChild(el('span', '', a)); row.appendChild(el('span', '', b));
      return row;
    }
    function storageContent() {
      var s = data.storage();
      var wrap = el('div', 'ov-storage');
      wrap.id = 'ov-storage';
      var by = s.byKind || {};
      KIND_ORDER.forEach(function (k) { wrap.appendChild(statRow(STAT_LABEL[k], fmtBytes(by[k]))); });
      wrap.appendChild(statRow('Used in all', fmtBytes(s.usedBytes)));
      wrap.appendChild(statRow('Free on this phone', fmtBytes(s.freeBytes)));
      wrap.appendChild(statRow('Download limit', s.capBytes === null || s.capBytes === undefined ? 'None' : fmtBytes(s.capBytes)));
      var rows = data.items().slice().sort(function (a, b) { return (b.addedAt || 0) - (a.addedAt || 0); });
      var list = el('div', 'ov-items');
      rows.forEach(function (r) {
        var key = r.kind + ':' + r.id;
        var armed = confirming === key;
        var item = el('div', 'ov-item');
        var text = el('div', 'ov-item__text');
        text.appendChild(el('div', 'ov-item__title', r.title));
        text.appendChild(el('div', 'ov-item__sub', (KIND_LABEL[r.kind] || '') + ' · ' + fmtBytes(r.bytes)));
        item.appendChild(text);
        var rm = button(armed ? 'Tap again to remove' : 'Remove', 'ui-btn--plain ui-btn--sm ov-remove', function () {
          if (confirming !== key) { confirming = key; refreshStorage(); return; }
          confirming = null;
          data.remove(r.kind, r.id);
          refreshStorage();
        });
        rm.setAttribute('data-key', key);
        item.appendChild(rm);
        list.appendChild(item);
      });
      wrap.appendChild(list);
      if (!rows.length) wrap.appendChild(el('div', 'ov-empty', 'Nothing downloaded.'));
      return wrap;
    }
    function refreshStorage() { if (sheet) sheet.setContent(storageContent()); }
    function openStorage() {
      confirming = null;
      if (!ui || typeof ui.sheet !== 'function') return;
      if (sheet) { try { sheet.close(); } catch (_) { /* already closed */ } }
      sheet = ui.sheet({ variant: 'bottom', title: 'Storage', content: storageContent(), onClose: function () { sheet = null; confirming = null; } });
      sheet.open();
    }

    // ---- the one subscription ------------------------------------------------------------------------------------------------------
    // The skeleton clears into the empty state through the responder: its reads wait for the first snapshot, or 3 s (offline-data.js
    // ready()), then answer from an empty library. host.ready is common.js's own (first content, or its cap): not posted here.
    // A later snapshot (a remove finished, a download landed) must redraw the home grid: the real home loads its grid once, so the
    // view re-runs it through the same hook the online corner chip uses (window.__filetubeRefreshLibrary, main.js: it keeps what is on
    // screen until the new answer lands). Only when the SET of rows changed (a position tick never reloads the grid), debounced.
    var sig = null;
    var refreshTimer = null;
    function signature() { return data.items().map(function (r) { return r.kind + ':' + r.id; }).sort().join('|'); }
    function known() {
      refreshStorage();
      if (!data.hasSnapshot()) return;
      var now = signature();
      var first = sig === null;
      var changed = now !== sig;
      sig = now;
      if (first || !changed) return; // the first library is what the home's first load already waited for
      if (refreshTimer) win.clearTimeout(refreshTimer);
      refreshTimer = win.setTimeout(function () {
        refreshTimer = null;
        var home = doc.getElementById('view-root');
        if (home && home.getAttribute('data-view') === 'home' && typeof win.__filetubeRefreshLibrary === 'function') win.__filetubeRefreshLibrary();
      }, 150);
    }

    buildStrip();
    paintLogo();
    new win.MutationObserver(paintLogo).observe(doc.documentElement, { attributes: true, attributeFilter: ['data-mode'] });
    data.onChange(known);
    // "Back online" means the server itself answered (plan 2026-12-03-offline-reachability R2). With the serverState capability ONLY that event drives the
    // banner (a network event says a path exists, which a tunnel or a captive portal satisfies); an older app has no such event, so the network event
    // stands in, and only wifi, cellular and wired count as online (none and other, a tunnel-only path, do not).
    if (host.has('serverState')) host.on('serverState', function (e) { if (els.banner) els.banner.hidden = !e.reachable; });
    else host.on('network', function (e) { if (els.banner) els.banner.hidden = !(e.connection === 'wifi' || e.connection === 'cellular' || e.connection === 'wired'); });
    host.post('network.subscribe');
    data.subscribe();
    win.addEventListener('pagehide', function () { data.unsubscribe(); host.post('network.unsubscribe'); });
    known();
    return { openStorage: openStorage, refreshStorage: refreshStorage };
  }

  var api = { create: create, fmtBytes: fmtBytes };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root && root.document && root.FileTube && root.FileTube.offlineData) root.FileTube.offlineView = create(root);
})(typeof window !== 'undefined' ? window : null);
