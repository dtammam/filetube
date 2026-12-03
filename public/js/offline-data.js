'use strict';
// v1.413.0 offline view (plan D3, D5): the ONE data source on the offline page. It holds the app's librarySnapshot (the web REPLACES its
// view with each one), answers the reads player.js and native-audio.js would make of the server (the resume position, the Up-next queue)
// from that snapshot through the FileTube.data seam, and sends the two intents the page has: library.subscribe and downloads.remove.
// Online pages never load this file; with no FileTube.data the player's reads are the same fetches as ever.
(function (root) {
  var REMOVE_KINDS = ['track', 'podcastEpisode', 'album'];

  function create(win) {
    var host = win.FileTube && win.FileTube.host;
    var rows = [];
    var storage = { usedBytes: 0, capBytes: null, freeBytes: 0, byKind: { track: 0, podcastEpisode: 0, video: 0, tvEpisode: 0 } };
    var listeners = [];
    var subscribed = false;
    var stopEvents = function () {};
    var gotSnapshot = false;

    function onSnapshot(s) {
      // Day one is music and podcasts: anything else a (newer) app sends is ignored, never drawn.
      rows = s.items.filter(function (r) { return r.kind === 'track' || r.kind === 'podcastEpisode'; });
      storage = s.storage;
      gotSnapshot = true;
      for (var i = 0; i < listeners.length; i++) { try { listeners[i](); } catch (_) { /* a listener never breaks the feed */ } }
    }
    function subscribe() {
      if (subscribed || !host || !host.present) return false;
      stopEvents = host.on('librarySnapshot', onSnapshot);
      subscribed = host.post('library.subscribe');
      return subscribed;
    }
    function unsubscribe() {
      if (!subscribed) return;
      subscribed = false;
      stopEvents();
      if (host) host.post('library.unsubscribe');
    }
    function item(kind, id) {
      for (var i = 0; i < rows.length; i++) { if (rows[i].kind === kind && rows[i].id === id) return rows[i]; }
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
    return {
      present: !!(host && host.present),
      subscribe: subscribe,
      unsubscribe: unsubscribe,
      items: function () { return rows.slice(); },
      item: item,
      storage: function () { return storage; },
      hasSnapshot: function () { return gotSnapshot; },
      onChange: function (fn) { listeners.push(fn); return function () { listeners = listeners.filter(function (f) { return f !== fn; }); }; },
      // the FileTube.data seam (player.js readProgress, native-audio.js flattenServerQueue)
      progressFor: progressFor,
      noServerQueue: true,
      remove: remove,
    };
  }

  var api = { create: create };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root && root.document) {
    root.FileTube = root.FileTube || {};
    root.FileTube.offlineData = create(root);
    root.FileTube.data = root.FileTube.offlineData; // the seam: its presence is what tells the player it is on the offline page
  }
})(typeof window !== 'undefined' ? window : null);
