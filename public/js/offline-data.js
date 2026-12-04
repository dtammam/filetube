'use strict';
// v1.413.0 offline view (plan D3, D5): the ONE data source on the offline page. It holds the app's librarySnapshot (the web REPLACES its
// view with each one), answers the reads player.js and native-audio.js would make of the server (the resume position, the Up-next queue)
// from that snapshot through the FileTube.data seam, and sends the two intents the page has: library.subscribe and downloads.remove.
// Online pages never load this file; with no FileTube.data the player's reads are the same fetches as ever.
// Full offline view (plan E2): it also keeps the video and tvEpisode rows (snapshot data 1, add-only), gives the responder in
// offline-fetch.js what it needs (rows, ready(): the first-snapshot wait with its 3 s limit) and installs the FileTube.offline
// stand-in the reused modules read (enabled, state, localSrcFor, onChange, menuEntry, ...). It loads BEFORE host-adapter.js, so
// the host is looked up lazily, never captured at load.
(function (root) {
  var REMOVE_KINDS = ['track', 'podcastEpisode', 'album', 'video', 'tvEpisode'];
  var ROW_KINDS = ['track', 'podcastEpisode', 'video', 'tvEpisode'];
  var FIRST_SNAPSHOT_WAIT_MS = 3000;

  function create(win) {
    function hostNow() { return win.FileTube && win.FileTube.host; }
    var rows = [];
    var storage = { usedBytes: 0, capBytes: null, freeBytes: 0, byKind: { track: 0, podcastEpisode: 0, video: 0, tvEpisode: 0 } };
    var listeners = [];
    var subscribed = false;
    var stopEvents = function () {};
    var gotSnapshot = false;
    var waitedOut = false; // the 3 s first-snapshot wait ran out with nothing received: an empty library is the answer now
    var readyWaiters = [];
    var waitTimer = null;

    function notify() {
      for (var i = 0; i < listeners.length; i++) { try { listeners[i](); } catch (_) { /* a listener never breaks the feed */ } }
    }
    function release() {
      var w = readyWaiters; readyWaiters = [];
      for (var i = 0; i < w.length; i++) w[i]();
    }
    function onSnapshot(s) {
      // The four kinds the app sends; anything else a (newer) app adds is ignored, never drawn.
      rows = s.items.filter(function (r) { return r && ROW_KINDS.indexOf(r.kind) >= 0; });
      storage = s.storage;
      gotSnapshot = true;
      if (waitTimer) { win.clearTimeout(waitTimer); waitTimer = null; }
      release();
      notify();
    }
    // Resolves once the library is known: at the first snapshot, or after the 3 s wait with an empty library (the skeleton
    // never stays up forever, and "Nothing downloaded" shows). Every read the responder answers waits on this.
    function ready() {
      if (gotSnapshot || waitedOut) return Promise.resolve();
      return new Promise(function (res) { readyWaiters.push(res); });
    }
    function startWait() {
      if (waitTimer || gotSnapshot) return;
      if (typeof win.setTimeout !== 'function') return;
      waitTimer = win.setTimeout(function () {
        waitTimer = null;
        if (gotSnapshot) return;
        waitedOut = true;
        release();
        notify();
      }, FIRST_SNAPSHOT_WAIT_MS);
    }
    function subscribe() {
      var host = hostNow();
      if (subscribed || !host || !host.present) return false;
      stopEvents = host.on('librarySnapshot', onSnapshot);
      subscribed = host.post('library.subscribe');
      return subscribed;
    }
    function unsubscribe() {
      if (!subscribed) return;
      subscribed = false;
      stopEvents();
      var host = hostNow();
      if (host) host.post('library.unsubscribe');
    }
    function item(kind, id) {
      for (var i = 0; i < rows.length; i++) { if (rows[i].kind === kind && rows[i].id === id) return rows[i]; }
      return null;
    }
    function rowOf(kinds, id) {
      var list = typeof kinds === 'string' ? [kinds] : kinds || [];
      for (var k = 0; k < list.length; k++) { var r = item(list[k], id); if (r) return r; }
      return null;
    }
    function rowById(id) {
      for (var i = 0; i < rows.length; i++) { if (rows[i].id === id) return rows[i]; }
      return null;
    }
    // The resume read player.js makes before it starts a music or podcast load: the same JSON shape the online route answers
    // ({ timestamp, position, duration }), from the row's saved position. A row with no position answers 0 (start at the top).
    function progressFor(base, id) {
      var r = rowById(id);
      var p = r && r.position ? r.position : null;
      var sec = p ? p.positionSec : 0;
      return Promise.resolve({ timestamp: sec, position: sec, duration: p ? p.durationSec : (r && r.durationSec) || 0 });
    }
    // downloads.remove for ONE item (the page sends one per item, so a remove-all is many visible removes). The offline host's allow-list
    // carries only this one downloads type; native checks the row belongs to this server. Never a bulk message.
    function remove(kind, id) {
      if (REMOVE_KINDS.indexOf(kind) < 0 || typeof id !== 'string' || !id || id.length > 512) return false;
      var raw = win.FileTubeHost;
      if (!raw || typeof raw.post !== 'function') return false;
      try { raw.post({ v: 1, type: 'downloads.remove', kind: kind, id: id }); return true; } catch (_) { return false; }
    }
    function artUrl(kind, id) { var r = item(kind, id); return r && r.artworkSrc ? r.artworkSrc : null; }
    // The FileTube.offline stand-in (finding 5): the reused modules read the same members the online offline.js has, with the
    // phone's own answers. Nothing here asks native for anything; every row on this page is already on the phone.
    var offline = {
      enabled: true,
      KINDS: ROW_KINDS.slice(),
      onChange: function (fn) { return data.onChange(fn); },
      menuEntry: function () { return null; },
      runMenuAction: function () { return false; },
      state: function (kind, id) {
        var r = item(kind, id);
        if (!r) return { state: 'none' };
        var out = { state: 'done' };
        if (r.src) out.localSrc = r.src;
        return out;
      },
      errorCopy: function () { return ''; },
      decorate: function () {},
      show: function () {},
      add: function () { return false; },
      remove: function () { return false; },
      localSrcFor: function (kinds, id) { var r = rowOf(kinds, id); return r && r.src ? r.src : null; },
    };
    var data = {
      get present() { var h = hostNow(); return !!(h && h.present); },
      offline: offline,
      ready: ready,
      startWait: startWait,
      waitedOut: function () { return waitedOut; },
      artUrl: artUrl,
      // the page's fetch (offline-fetch.js installs the same function as window.fetch before any script runs)
      respond: function (input, init) { var f = win.FileTube && win.FileTube.offlineFetch; return f ? f.respond(input, init) : Promise.reject(new TypeError('Failed to fetch')); },
      subscribe: subscribe,
      unsubscribe: unsubscribe,
      items: function () { return rows.slice(); },
      item: item,
      storage: function () { return storage; },
      // true once the library is known: a snapshot arrived, or the 3 s wait ran out (an empty library, never a forever skeleton)
      hasSnapshot: function () { return gotSnapshot || waitedOut; },
      gotSnapshot: function () { return gotSnapshot; },
      onChange: function (fn) { listeners.push(fn); return function () { listeners = listeners.filter(function (f) { return f !== fn; }); }; },
      // the FileTube.data seam (player.js readProgress, native-audio.js flattenServerQueue)
      progressFor: progressFor,
      noServerQueue: true,
      remove: remove,
      // The Pocket sticker's image sources, best first (offline polish P2): the page cannot ask the bundle what it holds, so it tries each in
      // turn (an <img> that 404s moves to the next). A custom sticker is the user's own brand/sticker, then the logo; the default logo kind is
      // the bundled logo for the page's mode, then the other mode's. Never /api/me/sticker or /favicon.svg: neither is in the bundle.
      stickerSources: function (kind) {
        var dark = false;
        try { dark = win.document.documentElement.getAttribute('data-mode') === 'dark'; } catch (_) { dark = false; }
        var logos = dark ? ['/brand/logo-dark', '/brand/logo-light'] : ['/brand/logo-light', '/brand/logo-dark'];
        return kind === 'custom' ? ['/brand/sticker'].concat(logos) : logos;
      },
    };
    startWait();
    return data;
  }

  var api = { create: create };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root && root.document) {
    root.FileTube = root.FileTube || {};
    root.FileTube.offlineData = create(root);
    root.FileTube.data = root.FileTube.offlineData; // the seam: its presence is what tells the player it is on the offline page
    root.FileTube.offline = root.FileTube.offlineData.offline; // the stand-in for offline.js, which the offline page does not load
  }
})(typeof window !== 'undefined' ? window : null);
