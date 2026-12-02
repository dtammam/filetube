'use strict';
// v1.413.0 offline view (plan D6): the page's own code. The library grouped the way FileTube groups it (music by album, then disc and
// track; podcasts by show, newest first) with the phone's artwork, a tap that plays through FileTube's own player (player.js ->
// native-audio.js -> the app's native engine, which owns the lock screen and background playback), the storage section with
// remove, and "Try the server again". Reads everything from FileTube.offlineData; calls no /api. Videos are not here (Dean's ruling 2).
(function (root) {
  var TABS = ['music', 'podcasts', 'storage'];

  function fmtBytes(n) {
    n = Number(n);
    if (!isFinite(n) || n < 0) return '0 B';
    var units = ['B', 'KB', 'MB', 'GB', 'TB'], i = 0;
    while (n >= 1000 && i < units.length - 1) { n /= 1000; i++; }
    return (i === 0 ? String(Math.round(n)) : n.toFixed(n < 10 ? 1 : 0)) + ' ' + units[i];
  }
  function byTrack(a, b) {
    return ((a.discNumber || 0) - (b.discNumber || 0)) || ((a.trackNumber || 0) - (b.trackNumber || 0)) || String(a.title).localeCompare(String(b.title));
  }
  // Music: one group per album (key: artist + album, shown as the album), tracks in disc and track order. Podcasts: one group per
  // show, newest first. Pure: exported for the unit tests.
  function group(rows, tab) {
    var map = {}, order = [];
    rows.forEach(function (r) {
      if (tab === 'music' ? r.kind !== 'track' : r.kind !== 'podcastEpisode') return;
      var key = tab === 'music' ? (r.subtitle || '') + '\u001f' + (r.album || '') : (r.subtitle || '');
      if (!map[key]) { map[key] = { key: key, title: tab === 'music' ? (r.album || 'Unknown album') : (r.subtitle || 'Unknown show'), artist: tab === 'music' ? (r.subtitle || '') : '', rows: [] }; order.push(key); }
      map[key].rows.push(r);
    });
    var groups = order.map(function (k) { return map[k]; });
    groups.forEach(function (g) { g.rows.sort(tab === 'music' ? byTrack : function (a, b) { return (b.addedAt || 0) - (a.addedAt || 0); }); });
    groups.sort(function (a, b) { return a.title.localeCompare(b.title); });
    return groups;
  }
  // The descriptor music.js / podcasts.js hand player.load for a row: the SAME shape, so native-audio.js builds the same Items. A track
  // whose manifest had no duration uses the app's (the row's position carries the engine's), so the resume rule can decide.
  function descriptor(r) {
    var podcast = r.kind === 'podcastEpisode';
    var dur = r.durationSec || (r.position && r.position.durationSec) || 0;
    return {
      id: r.id, type: 'audio', title: r.title, channelName: r.subtitle || '', folderName: r.subtitle || '', album: r.album || '',
      duration: dur, artUrl: r.artworkSrc || '', // the display art is the same-origin /art/ file; the Item's own artworkSrc stays the contract default (native resolves by kind + id)
      streamSrc: podcast ? '/episode/' + r.id : '/track/' + r.id,
      progressEndpoint: podcast ? '/api/podcasts/progress' : '/api/music/progress',
      resumeMode: podcast ? 'podcast' : 'music', autoAdvanceViaTrackNav: true, readerHref: '/offline-view.html', listen: false,
    };
  }

  function create(win) {
    var doc = win.document;
    var data = win.FileTube.offlineData;
    var host = win.FileTube.host;
    var tab = 'music';
    var confirming = null; // the remove button awaiting its second tap
    var painted = false;
    var els = {
      list: doc.getElementById('ov-list'), empty: doc.getElementById('ov-empty'), storage: doc.getElementById('ov-storage'),
      banner: doc.getElementById('ov-banner'), slot: doc.getElementById('player-slot'), skeleton: doc.getElementById('ov-skeleton'),
    };

    function play(g, i) {
      var r = g.rows[i];
      var d = descriptor(r);
      d.nativeQueue = function () { return { items: g.rows.map(descriptor), index: i }; };
      win.FileTube.player.load(r.id, d, { slot: els.slot });
    }
    function button(label, cls, fn) {
      var b = doc.createElement('button');
      b.type = 'button';
      b.className = 'ui-btn ' + cls;
      var l = doc.createElement('span'); l.className = 'ui-btn__label'; l.textContent = label;
      b.appendChild(l);
      b.addEventListener('click', fn);
      return b;
    }
    // A remove needs a second tap on the same button; one remove message per item (never a bulk message).
    function removeButton(label, key, rows) {
      var armed = confirming === key;
      return button(armed ? 'Tap again to remove' : label, 'ui-btn--plain ui-btn--sm', function () {
        if (confirming !== key) { confirming = key; render(); return; }
        confirming = null;
        rows.forEach(function (r) { data.remove(r.kind, r.id); });
        render();
      });
    }
    function renderLibrary() {
      var groups = group(data.items(), tab);
      els.list.textContent = '';
      els.empty.hidden = groups.length > 0;
      groups.forEach(function (g) {
        var head = doc.createElement('div'); head.className = 'ov-group';
        var t = doc.createElement('div'); t.className = 'ov-group-title';
        t.textContent = g.artist ? g.title + ' · ' + g.artist : g.title;
        head.appendChild(t);
        head.appendChild(button('Play', 'ui-btn--primary ui-btn--sm', function () { play(g, 0); }));
        head.appendChild(removeButton('Remove', 'g:' + g.key, g.rows));
        els.list.appendChild(head);
        g.rows.forEach(function (r, i) {
          var row = doc.createElement('div'); row.className = 'ov-item';
          var img = doc.createElement('img'); img.className = 'ov-art'; img.alt = '';
          if (r.artworkSrc) img.src = r.artworkSrc;
          var text = doc.createElement('button'); text.type = 'button'; text.className = 'ui-btn ui-btn--plain ov-text';
          var title = doc.createElement('div'); title.textContent = r.title;
          var sub = doc.createElement('div'); sub.className = 'ov-sub';
          var pos = r.position && r.position.positionSec > 5 ? ' · resume ' + win.formatDuration(r.position.positionSec) : '';
          sub.textContent = (r.durationSec ? win.formatDuration(r.durationSec) : '') + pos;
          text.appendChild(title); text.appendChild(sub);
          text.addEventListener('click', function () { play(g, i); });
          row.appendChild(img); row.appendChild(text);
          row.appendChild(removeButton('Remove', 'r:' + r.kind + ':' + r.id, [r]));
          els.list.appendChild(row);
        });
      });
    }
    function renderStorage() {
      var s = data.storage();
      els.storage.textContent = '';
      var lines = [
        ['Downloaded music', fmtBytes(s.byKind && s.byKind.track)],
        ['Downloaded podcasts', fmtBytes(s.byKind && s.byKind.podcastEpisode)],
        ['Used in all', fmtBytes(s.usedBytes)],
        ['Free on this phone', fmtBytes(s.freeBytes)],
        ['Download limit', s.capBytes === null || s.capBytes === undefined ? 'None' : fmtBytes(s.capBytes)],
      ];
      lines.forEach(function (l) {
        var row = doc.createElement('div'); row.className = 'ov-stat';
        var a = doc.createElement('span'); a.textContent = l[0];
        var b = doc.createElement('span'); b.textContent = l[1];
        row.appendChild(a); row.appendChild(b); els.storage.appendChild(row);
      });
    }
    function render() {
      TABS.forEach(function (t) { doc.getElementById('ov-tab-' + t).setAttribute('aria-selected', t === tab ? 'true' : 'false'); });
      // Before the first snapshot nothing is known: a reserved-space skeleton stands in, and "Nothing downloaded" never shows (no blank-then-pop).
      var known = data.hasSnapshot();
      els.skeleton.hidden = known;
      if (!known) { els.list.hidden = true; els.storage.hidden = true; els.empty.hidden = true; return; }
      var storage = tab === 'storage';
      els.list.hidden = storage;
      els.storage.hidden = !storage;
      if (storage) { els.empty.hidden = true; renderStorage(); } else renderLibrary();
      if (!painted && data.hasSnapshot()) { painted = true; host.post('host.ready'); }
    }

    TABS.forEach(function (t) { doc.getElementById('ov-tab-' + t).addEventListener('click', function () { tab = t; confirming = null; render(); }); });
    doc.getElementById('ov-online').addEventListener('click', function () { host.post('offline.goOnline'); });
    doc.getElementById('ov-banner-go').addEventListener('click', function () { host.post('offline.goOnline'); });
    data.onChange(render);
    host.on('network', function (e) { els.banner.hidden = e.connection === 'none'; });
    host.post('network.subscribe');
    data.subscribe();
    win.addEventListener('pagehide', function () { data.unsubscribe(); host.post('network.unsubscribe'); });
    render();
    return { render: render };
  }

  var api = { create: create, group: group, descriptor: descriptor, fmtBytes: fmtBytes };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root && root.document && root.FileTube && root.FileTube.offlineData) create(root);
})(typeof window !== 'undefined' ? window : null);
