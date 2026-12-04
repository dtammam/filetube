'use strict';
// Full offline view (plan 2026-12-03-offline-view-full E2): the page's fetch. It replaces window.fetch before any other script runs and
// answers EXACTLY the reads the reused modules make (the M1 answered routes, the four Pocket /api/music/* routes included) from the
// phone's library snapshot (FileTube.data, offline-data.js), in the server's real JSON shapes (test/unit/offline-fetch-parity.test.js binds
// each shape to the server's own response). Writes are refused; the known-dead probes (routes the page asks that nothing offline can
// answer) get a silent 404; any OTHER unlisted read is logged once per route (so a missed route shows on the device and in the tests)
// and rejected with the TypeError the CSP would raise. It NEVER calls the real network fetch: it does not even keep a reference to it.
// Only offline-view.html loads this file; no online shell does (test/unit/offline-seam-census.test.js).
(function (root) {
  var UNAVAILABLE = 'not available offline';
  var DEFAULT_LIMIT = 60;
  var MAX_LIMIT = 200;
  var WATCHED_PCT = 90; // lib/videoQuery.js WATCHED_PCT
  var WATCHING_MIN_PCT = 0.5; // lib/videoQuery.js WATCHING_MIN_PCT
  var PODCAST_PLAYED_PCT = 95; // the podcasts 95% auto-latch

  // The 20 dead probes M1 measured: asked on boot or by the router's prefetch, answered by nothing offline. Silent 404.
  var DEAD = [
    ['GET', /^\/api\/books\/config$/], ['GET', /^\/api\/music\/config$/], ['GET', /^\/api\/tv\/config$/], ['GET', /^\/api\/podcasts\/health$/],
    ['GET', /^\/api\/history$/], ['HEAD', /^\/logo$/],
    ['GET', /^\/js\/podcasts\.js$/], ['GET', /^\/js\/music\.js$/], ['GET', /^\/js\/books\.js$/], ['GET', /^\/js\/pages\.js$/], ['GET', /^\/js\/feed\.js$/], ['GET', /^\/js\/history\.js$/],
    ['GET', /^\/books$/], ['GET', /^\/pages$/], ['GET', /^\/setup\.html$/], ['GET', /^\/feed$/], ['GET', /^\/history$/],
    ['GET', /^\/api\/books\/pins$/], ['GET', /^\/api\/handoff$/], ['GET', /^\/api\/queue$/],
  ];

  function create(win) {
    var unlisted = []; // one entry per method + route pattern (the once-per-route log)
    var seenUnlisted = {};

    // ---- small helpers -------------------------------------------------------------------------------------------------------
    function makeResponse(body, status, type) {
      var init = { status: status, headers: { 'Content-Type': type } };
      if (typeof win.Response === 'function') return new win.Response(body, init);
      // a bare harness with no Response: just enough of one
      return { ok: status >= 200 && status < 300, status: status, headers: { get: function () { return type; } }, json: function () { return Promise.resolve(JSON.parse(body)); }, text: function () { return Promise.resolve(String(body)); } };
    }
    function json(status, obj) { return makeResponse(JSON.stringify(obj), status, 'application/json; charset=utf-8'); }
    function html(text, head) { return makeResponse(head ? null : text, 200, 'text/html; charset=utf-8'); }
    function clampInt(v, d, lo, hi) { v = parseInt(v, 10); if (!isFinite(v)) return d; return Math.max(lo, Math.min(hi, v)); }
    function slug(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'unknown'; }
    function pctOf(r) {
      var p = r.position;
      var dur = p && p.durationSec ? p.durationSec : (r.durationSec || 0);
      return p && p.positionSec > 0 && dur > 0 ? (p.positionSec / dur) * 100 : 0;
    }
    function posOf(r) { return r.position && r.position.positionSec > 0 ? r.position.positionSec : 0; }
    function watchState(pct) { return pct >= WATCHED_PCT ? 'watched' : (pct > WATCHING_MIN_PCT ? 'watching' : 'new'); }
    var EXT_BY_MIME = { 'video/mp4': '.mp4', 'video/x-m4v': '.m4v', 'video/quicktime': '.mov', 'video/webm': '.webm', 'video/x-matroska': '.mkv', 'audio/mpeg': '.mp3', 'audio/mp4': '.m4a', 'audio/aac': '.aac', 'audio/flac': '.flac', 'audio/ogg': '.ogg', 'audio/wav': '.wav' };
    function extOf(r, dflt) { return (r.mime && EXT_BY_MIME[r.mime]) || dflt; }
    // The show id is the row's showId (the server's real podcast subscription id or TV show id, added to the manifest and the
    // librarySnapshot row), so /podcastart/<subId> and /tvposter/<showId> resolve. In production a podcastEpisode row has NO parentId and a
    // tvEpisode parentId is a SEASON id '<showId>:<season>' (ParentKind is album or tvSeason), so a legacy tvEpisode row without showId takes
    // the part before the last ':' of its tvSeason parentId (TV groups by show, not season). A legacy podcastEpisode row (downloaded before
    // showId existed) still resolves: the app derives the id from the stored /podcastart/<subId> artwork path and sends it as showId.
    // Only a row with neither falls back to an id derived from the subtitle (its art URL would 404).
    function showIdOf(r) {
      if (typeof r.showId === 'string' && r.showId) return r.showId;
      if (r.kind === 'tvEpisode' && r.parentKind === 'tvSeason' && typeof r.parentId === 'string') {
        var sep = r.parentId.lastIndexOf(':');
        if (sep > 0) return r.parentId.slice(0, sep);
      }
      return (r.kind === 'tvEpisode' ? 'tvshow-' : 'show-') + slug(r.subtitle);
    }
    function albumKeyOf(r) { return (r.subtitle || '') + '␟' + (r.album || ''); }
    function albumArtKeyOf(r) { var s = albumKeyOf(r), h = 5381; for (var i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; return h.toString(16) + '00000000'; }
    function isoOf(ms) { try { return new Date(ms || 0).toISOString(); } catch (_) { return '1970-01-01T00:00:00.000Z'; } }

    function data() { return win.FileTube && win.FileTube.data; }
    function rowsOf(kind) { var d = data(); var all = d && typeof d.items === 'function' ? d.items() : []; return kind ? all.filter(function (r) { return r.kind === kind; }) : all; }
    function rowByKind(kind, id) { var d = data(); var r = d && typeof d.item === 'function' ? d.item(kind, id) : null; return r; }
    function rowAny(kinds, id) { for (var i = 0; i < kinds.length; i++) { var r = rowByKind(kinds[i], id); if (r) return r; } return null; }
    function page(q, list) {
      var limit = clampInt(q.get('limit'), DEFAULT_LIMIT, 1, MAX_LIMIT), offset = clampInt(q.get('offset'), 0, 0, 1e9);
      return { items: list.slice(offset, offset + limit), total: list.length, offset: offset, limit: limit };
    }

    // ---- item builders: the real routes' shapes from a snapshot row ----------------------------------------------------------
    function trackItem(r, byAlbum) {
      var rep = byAlbum && byAlbum[albumKeyOf(r)] ? byAlbum[albumKeyOf(r)] : r;
      var p = r.position;
      return {
        id: r.id, title: r.title, artist: r.subtitle || '', album: r.album || '', albumArtist: r.subtitle || '',
        trackNo: r.trackNumber || 0, discNo: r.discNumber || 1, durationSec: r.durationSec || 0, ext: extOf(r, '.mp3'),
        albumKey: albumKeyOf(r), albumArtKey: albumArtKeyOf(r), artId: rep.id, hasArt: !!r.artworkSrc, needsTranscode: false, liked: false,
        progress: p && p.positionSec > 0 ? { position: p.positionSec, duration: p.durationSec || r.durationSec || 0, updatedAt: isoOf(p.at) } : null,
      };
    }
    function albumReps(tracks) { var m = {}; tracks.forEach(function (t) { var k = albumKeyOf(t); if (!m[k]) m[k] = t; }); return m; }
    function videoBase(r) {
      return { id: r.id, title: r.title, folderName: r.subtitle || '', channelName: r.subtitle || '', type: 'video', ext: extOf(r, '.mp4'), duration: r.durationSec || 0, size: r.bytes || 0, addedAt: r.addedAt || 0, hasThumbnail: !!r.artworkSrc, needsTranscode: false };
    }
    function videoListItem(r) {
      var o = videoBase(r), pct = pctOf(r);
      o.filePath = LOCATION_LABEL; o.channelAvatarUrl = ''; o.progress = posOf(r); o.progressPercent = pct; o.liked = false; o.watchState = watchState(pct);
      return o;
    }
    // The one key the responder adds that the server never sends on these records: a DISPLAY label (never a server path) so the watch page's
    // isFullItem test (size and filePath) holds and its description and Location row settle (plan 2026-12-03-offline-polish P1).
    var LOCATION_LABEL = 'On this iPhone';
    function videoDetail(r) {
      var o = videoBase(r), pct = pctOf(r);
      o.filePath = LOCATION_LABEL;
      var ch = Array.isArray(r.chapters) ? r.chapters.map(function (c) { return { title: c.title, startTime: c.startSec }; }) : [];
      o.chapters = ch; o.chaptersSource = ch.length ? 'embedded' : null; o.chaptersEdited = false; o.chaptersVersion = '';
      o.progress = posOf(r); o.transcodeProgress = 0; o.audioProgress = 0; o.liked = false; o.watchState = watchState(pct);
      return o;
    }
    function podcastEpisode(r, withShowName) {
      var p = r.position, pct = pctOf(r);
      var o = {
        id: r.id, subId: showIdOf(r), title: r.title, description: '', link: '', pubDateMs: r.addedAt || 0, durationSec: r.durationSec || 0, status: 'downloaded',
        bytes: r.bytes || 0, downloadedAt: r.addedAt || 0,
        progress: p && p.positionSec > 0 ? { position: p.positionSec, duration: p.durationSec || r.durationSec || 0, updatedAt: isoOf(p.at) } : null,
        played: pct >= PODCAST_PLAYED_PCT, liked: false, trashedAt: null,
      };
      if (withShowName) o.showName = r.subtitle || '';
      return o;
    }
    function podcastShow(subId, eps) {
      var first = eps[0];
      var newest = 0; eps.forEach(function (e) { if ((e.addedAt || 0) > newest) newest = e.addedAt || 0; });
      return {
        id: subId, name: (first && first.subtitle) || 'Podcast', feedUrlDisplay: '', feedHost: '', author: '', description: '', paused: false, backfill: 'all', order: 0,
        addedAt: newest, lastCheckedAt: 0, lastStatus: 'ok', secretMissing: false, episodeCount: eps.length, downloadedCount: eps.length, pendingCount: 0, failedCount: 0,
        newestPubDateMs: newest, activity: null,
      };
    }
    function showsOf(rows) { var map = {}, order = []; rows.forEach(function (r) { var id = showIdOf(r); if (!map[id]) { map[id] = []; order.push(id); } map[id].push(r); }); return { map: map, order: order }; }
    function tvEpisode(r) {
      var ext = extOf(r, '.mp4');
      return {
        id: r.id, type: 'video', title: r.title, showId: showIdOf(r), showName: r.subtitle || '', seasonNum: r.season || 1, episodeNum: r.episode || r.trackNumber || 1,
        duration: r.durationSec || 0, durationSec: r.durationSec || 0, needsTranscode: false, transcodeStatus: 'ready',
        streamSrc: '/tvepisode/' + encodeURIComponent(r.id), statusUrl: '/api/tv/episode/' + encodeURIComponent(r.id), artUrl: '/tvposter/' + encodeURIComponent(showIdOf(r)),
        audioStatus: 'pending', audioSrc: '/tvaudio/' + encodeURIComponent(r.id), prepareAudioUrl: '/api/tv/episode/' + encodeURIComponent(r.id) + '/prepare-audio',
        sizeBytes: r.bytes || 0, addedAtMs: r.addedAt || 0, fileName: r.id + ext, ext: ext, progress: posOf(r), watched: pctOf(r) >= WATCHED_PCT,
      };
    }
    function gridItem(r) {
      var pct = pctOf(r), base;
      if (r.kind === 'podcastEpisode') {
        return { id: r.id, kind: 'podcast', title: r.title || 'Episode', subId: showIdOf(r), showName: r.subtitle || 'Podcast', addedAt: r.addedAt || 0, progressPercent: pct, liked: false, duration: r.durationSec || 0, type: 'audio' };
      }
      if (r.kind === 'video') {
        base = videoBase(r);
        return { id: r.id, kind: 'media', title: r.title || 'Video', folderName: base.folderName, channelName: base.channelName, channelAvatarUrl: '', addedAt: base.addedAt, progressPercent: pct, liked: false, duration: base.duration, type: 'video', ext: base.ext, hasThumbnail: base.hasThumbnail, needsTranscode: false };
      }
      // Offline-only kinds (the server's grid has no music or Shows rows): the same card shapes search results use (main.js cardKindPresentation).
      if (r.kind === 'track') return { id: r.id, kind: 'track', title: r.title, artist: r.subtitle || '', album: r.album || '', addedAt: r.addedAt || 0, progressPercent: pct, liked: false, duration: r.durationSec || 0, type: 'audio' };
      return { id: r.id, kind: 'tv-episode', title: r.title, showName: r.subtitle || '', showId: showIdOf(r), addedAt: r.addedAt || 0, progressPercent: pct, liked: false, duration: r.durationSec || 0, type: 'video' };
    }

    // ---- ROUTES: the one table of what is answered (method + path pattern). Anything not here and not DEAD is logged and rejected ----------------
    var GET = ['GET'], GETHEAD = ['GET', 'HEAD'];
    var ROUTES = [
      // the shells the router swaps in (offline-shells.js, derived from the real pages)
      { name: 'shell /', methods: GETHEAD, re: /^\/(?:index\.html)?$/, shell: true },
      { name: 'shell /music', methods: GETHEAD, re: /^\/music$/, shell: true },
      { name: 'shell /podcasts', methods: GETHEAD, re: /^\/podcasts$/, shell: true },
      { name: 'shell /watch.html', methods: GETHEAD, re: /^\/watch\.html$/, shell: true },
      // fixed answers (no library needed, so the first paint never waits on the snapshot)
      { name: '/api/auth/me', methods: GET, re: /^\/api\/auth\/me$/, fixed: true, answer: function () { return json(401, { error: 'offline' }); } },
      { name: '/api/config', methods: GET, re: /^\/api\/config$/, fixed: true, answer: function () { return json(200, { folders: ['Offline'], folderSettings: {}, folderDisplayNames: {}, syntheticFolders: [], configVersion: 'offline' }); } },
      { name: '/api/settings', methods: GET, re: /^\/api\/settings$/, fixed: true, answer: function () {
        return json(200, { trashRetentionDays: 30, defaultView: '', autoplayNext: false, backgroundAudioForVideo: false, defaultSort: 'release-date', mobileCustomPlayer: false, preExtractAudio: false, bgAudioSyncPosition: false, notificationsEnabled: false, transcriptAiPrompts: [{ id: 'summarize', name: 'Summarize', text: 'Summarize the narrative and key points.' }], attributeControlEnabled: false, perfDiagnosticsEnabled: false, chapterSnapLeadInSec: 0.25, customLogo: false, customLogoDark: false });
      } },
      { name: '/api/liked', methods: GET, re: /^\/api\/liked$/, fixed: true, answer: function (c) { return json(200, { items: [], total: 0, offset: 0, limit: clampInt(c.q.get('limit'), DEFAULT_LIMIT, 1, MAX_LIMIT) }); } },
      { name: '/api/watch-later/ids', methods: GET, re: /^\/api\/watch-later\/ids$/, fixed: true, answer: function () { return json(200, { ids: [] }); } },
      { name: '/api/podcasts/pins', methods: GET, re: /^\/api\/podcasts\/pins$/, fixed: true, answer: function () { return json(200, []); } },
      { name: '/api/videos/:id/comments', methods: GET, re: /^\/api\/videos\/([^/]+)\/comments$/, answer: function (c) { return rowByKind('video', c.id(1)) ? json(200, { state: 'none', fetchedAt: null, comments: [] }) : notFound('Media file not found'); } },
      // the library
      { name: '/api/channels', methods: GET, re: /^\/api\/channels$/, answer: function () {
        var map = {}, order = [];
        rowsOf('video').forEach(function (r) { var k = r.subtitle || ''; if (!map[k]) { map[k] = { folder: k, name: k, avatarUrl: null, count: 0, latestAddedAt: 0, isSub: false }; order.push(k); } map[k].count++; if ((r.addedAt || 0) > map[k].latestAddedAt) map[k].latestAddedAt = r.addedAt || 0; });
        return json(200, { channels: order.filter(Boolean).map(function (k) { return map[k]; }) });
      } },
      { name: '/api/home', methods: GET, re: /^\/api\/home$/, answer: function (c) {
        var FILTERS = ['all', 'videos', 'audio', 'podcasts', 'continue', 'unwatched'], SORTS = ['newest', 'oldest', 'release-date', 'title-asc', 'title-desc', 'size-desc', 'size-asc', 'random'];
        var filter = FILTERS.indexOf(c.q.get('filter')) >= 0 ? c.q.get('filter') : 'all';
        var sort = SORTS.indexOf(c.q.get('sort')) >= 0 ? c.q.get('sort') : 'newest';
        var list = rowsOf().filter(function (r) {
          if (filter === 'videos') return r.kind === 'video' || r.kind === 'tvEpisode';
          if (filter === 'audio') return r.kind === 'track';
          if (filter === 'podcasts') return r.kind === 'podcastEpisode';
          if (filter === 'continue') { var p = pctOf(r); return posOf(r) > 0 && p < WATCHED_PCT; }
          if (filter === 'unwatched') return (r.kind === 'video' || r.kind === 'tvEpisode') && pctOf(r) < WATCHED_PCT;
          return true;
        });
        var by = {
          newest: function (a, b) { return (b.addedAt || 0) - (a.addedAt || 0); }, 'release-date': function (a, b) { return (b.addedAt || 0) - (a.addedAt || 0); }, random: function (a, b) { return (b.addedAt || 0) - (a.addedAt || 0); },
          oldest: function (a, b) { return (a.addedAt || 0) - (b.addedAt || 0); },
          'title-asc': function (a, b) { return String(a.title).localeCompare(String(b.title)); }, 'title-desc': function (a, b) { return String(b.title).localeCompare(String(a.title)); },
          'size-desc': function (a, b) { return (b.bytes || 0) - (a.bytes || 0); }, 'size-asc': function (a, b) { return (a.bytes || 0) - (b.bytes || 0); },
        };
        list.sort(by[sort]);
        var pg = page(c.q, list);
        return json(200, { items: pg.items.map(gridItem), filter: filter, sort: sort, total: pg.total, offset: pg.offset, limit: pg.limit });
      } },
      { name: '/api/videos', methods: GET, re: /^\/api\/videos$/, answer: function (c) {
        var s = (c.q.get('search') || '').toLowerCase().trim();
        var list = rowsOf('video').filter(function (r) { return !s || String(r.title).toLowerCase().indexOf(s) >= 0 || String(r.subtitle || '').toLowerCase().indexOf(s) >= 0; });
        list.sort(function (a, b) { return (b.addedAt || 0) - (a.addedAt || 0); });
        var pg = page(c.q, list);
        return json(200, { items: pg.items.map(videoListItem), total: pg.total, offset: pg.offset, limit: pg.limit });
      } },
      { name: '/api/videos/:id', methods: GET, re: /^\/api\/videos\/([^/]+)$/, answer: function (c) { var r = rowByKind('video', c.id(1)); return r ? json(200, videoDetail(r)) : notFound('Media file not found'); } },
      { name: '/api/progress/:id', methods: GET, re: /^\/api\/progress\/([^/]+)$/, answer: function (c) {
        var r = rowAny(['video', 'tvEpisode', 'track', 'podcastEpisode'], c.id(1));
        var p = r && r.position && r.position.positionSec > 0 ? r.position : null;
        return json(200, p ? { timestamp: p.positionSec, duration: p.durationSec || r.durationSec || 0, updatedAt: isoOf(p.at) } : { timestamp: 0 });
      } },
      { name: '/api/tv/episode/:id', methods: GET, re: /^\/api\/tv\/episode\/([^/]+)$/, answer: function (c) { var r = rowByKind('tvEpisode', c.id(1)); return r ? json(200, tvEpisode(r)) : notFound('no such episode'); } },
      { name: '/api/tv/:showId', methods: GET, re: /^\/api\/tv\/([^/]+)$/, answer: function (c) {
        var id = c.id(1), eps = rowsOf('tvEpisode').filter(function (r) { return showIdOf(r) === id; });
        if (!eps.length) return notFound('no such show');
        var bySeason = {}, order = [];
        eps.forEach(function (r) { var s = r.season || 1; if (!bySeason[s]) { bySeason[s] = []; order.push(s); } bySeason[s].push(r); });
        order.sort(function (a, b) { return a - b; });
        return json(200, { id: id, name: eps[0].subtitle || '', seasons: order.map(function (s) {
          var list = bySeason[s].slice().sort(function (a, b) { return ((a.episode || a.trackNumber || 0) - (b.episode || b.trackNumber || 0)) || String(a.title).localeCompare(String(b.title)); });
          return { seasonNum: s, label: 'Season ' + s, episodes: list.map(function (r) { return { id: r.id, seasonNum: s, episodeNum: r.episode || r.trackNumber || 1, title: r.title, durationSec: r.durationSec || 0, ext: extOf(r, '.mp4'), needsTranscode: false, progress: posOf(r) }; }) };
        }) });
      } },
      // music (plus the four Pocket menu routes: albums, artists, stations, radio)
      { name: '/api/music', methods: GET, re: /^\/api\/music$/, answer: function (c) {
        var tracks = rowsOf('track'), reps = albumReps(tracks);
        var s = (c.q.get('search') || '').toLowerCase().trim(), album = c.q.get('album') || '';
        var list = tracks.filter(function (r) { return (!s || String(r.title).toLowerCase().indexOf(s) >= 0 || String(r.subtitle || '').toLowerCase().indexOf(s) >= 0) && (!album || albumKeyOf(r) === album); });
        list.sort(function (a, b) { return album ? (((a.discNumber || 0) - (b.discNumber || 0)) || ((a.trackNumber || 0) - (b.trackNumber || 0))) : (b.addedAt || 0) - (a.addedAt || 0); });
        if (c.q.get('filter') === 'recent-listening') list = list.filter(function (r) { return posOf(r) > 0; });
        if (c.q.get('filter') === 'liked') list = [];
        var pg = page(c.q, list);
        return json(200, { items: pg.items.map(function (r) { return trackItem(r, reps); }), total: pg.total, offset: pg.offset, limit: pg.limit });
      } },
      { name: '/api/music/albums', methods: GET, re: /^\/api\/music\/albums$/, answer: function (c) {
        var tracks = rowsOf('track'), map = {}, order = [];
        tracks.forEach(function (r) { var k = albumKeyOf(r); if (!map[k]) { map[k] = { albumKey: k, album: r.album || '', artist: r.subtitle || '', albumArtKey: albumArtKeyOf(r), artId: r.id, trackCount: 0, addedAt: isoOf(r.addedAt) }; order.push(k); } map[k].trackCount++; });
        var list = order.map(function (k) { return map[k]; }).sort(function (a, b) { return String(a.album).localeCompare(String(b.album)); });
        var pg = page(c.q, list);
        return json(200, { items: pg.items, total: pg.total, offset: pg.offset, limit: pg.limit });
      } },
      { name: '/api/music/artists', methods: GET, re: /^\/api\/music\/artists$/, answer: function (c) {
        var tracks = rowsOf('track'), map = {}, order = [];
        tracks.forEach(function (r) {
          var k = r.subtitle || ''; if (!map[k]) { map[k] = { artist: k, albumCount: 0, trackCount: 0, addedAt: isoOf(r.addedAt), avatarUrl: '', artIds: [], artVs: [], albums: {} }; order.push(k); }
          var a = map[k]; a.trackCount++;
          if (!a.albums[albumKeyOf(r)]) { a.albums[albumKeyOf(r)] = 1; a.albumCount++; a.artIds.push(r.id); a.artVs.push(''); }
        });
        var list = order.map(function (k) { var a = map[k]; delete a.albums; return a; }).sort(function (a, b) { return String(a.artist).localeCompare(String(b.artist)); });
        var pg = page(c.q, list);
        return json(200, { items: pg.items, total: pg.total, offset: pg.offset, limit: pg.limit });
      } },
      { name: '/api/music/stations', methods: GET, re: /^\/api\/music\/stations$/, answer: function () {
        var tracks = rowsOf('track');
        if (!tracks.length) return json(200, { stations: [] });
        var arts = tracks.slice(0, 4).map(function (r) { return r.id; });
        return json(200, { stations: [{ key: 'recent', name: 'Downloaded music', kind: 'builtin', subtitle: tracks.length + (tracks.length === 1 ? ' song' : ' songs'), count: tracks.length, strict: false, group: 'main', hidden: false, artIds: arts, artVs: arts.map(function () { return null; }) }] });
      } },
      { name: '/api/music/radio', methods: GET, re: /^\/api\/music\/radio$/, answer: function (c) {
        var seed = c.q.get('seed') || '';
        if (!/^(track|artist|album|genre|station):./.test(seed)) return json(400, { error: 'seed must be track:, artist:, album:, genre: or station: followed by a value' });
        var skip = {}; (c.q.get('exclude') || '').split(',').concat((c.q.get('queued') || '').split(',')).forEach(function (x) { if (x) skip[x] = 1; });
        if (/^track:/.test(seed)) skip[seed.slice(6)] = 1;
        var tracks = rowsOf('track'), reps = albumReps(tracks), count = clampInt(c.q.get('count'), 5, 1, 20);
        var list = tracks.filter(function (r) { return !skip[r.id]; }).slice(0, count);
        return json(200, { items: list.map(function (r) { return trackItem(r, reps); }) });
      } },
      { name: '/api/music/:id', methods: GET, re: /^\/api\/music\/([^/]+)$/, answer: function (c) { var r = rowByKind('track', c.id(1)); return r ? json(200, trackItem(r, albumReps(rowsOf('track')))) : notFound('no such track'); } },
      // podcasts
      { name: '/api/podcasts/shows', methods: GET, re: /^\/api\/podcasts\/shows$/, answer: function () {
        var s = showsOf(rowsOf('podcastEpisode'));
        return json(200, { shows: s.order.map(function (id, i) { var sh = podcastShow(id, s.map[id]); sh.order = i + 1; return sh; }) });
      } },
      { name: '/api/podcasts/shows/:id/episodes', methods: GET, re: /^\/api\/podcasts\/shows\/([^/]+)\/episodes$/, answer: function (c) {
        var id = c.id(1), eps = rowsOf('podcastEpisode').filter(function (r) { return showIdOf(r) === id; });
        if (!eps.length) return notFound('no such show');
        eps.sort(function (a, b) { return (b.addedAt || 0) - (a.addedAt || 0); });
        return json(200, { show: podcastShow(id, eps), episodes: eps.map(function (r) { return podcastEpisode(r, false); }) });
      } },
      { name: '/api/podcasts/episodes/:id', methods: GET, re: /^\/api\/podcasts\/episodes\/([^/]+)$/, answer: function (c) { var r = rowByKind('podcastEpisode', c.id(1)); return r ? json(200, podcastEpisode(r, true)) : notFound('no such episode'); } },
    ];
    function notFound(msg) { return json(404, { error: msg }); }

    // ---- the responder -----------------------------------------------------------------------------------------------------------
    function parse(input, init) {
      var raw = typeof input === 'string' ? input : (input && typeof input.url === 'string' ? input.url : String(input));
      var method = String((init && init.method) || (input && typeof input === 'object' && input.method) || 'GET').toUpperCase();
      var u = null;
      try { u = new win.URL(raw, win.location.href); } catch (_) { u = null; }
      if (!u || u.origin !== win.location.origin) return { method: method, path: raw, q: new win.URLSearchParams(''), foreign: true };
      return { method: method, path: u.pathname, q: u.searchParams, foreign: false };
    }
    function normalize(path) {
      return path.split('/').map(function (seg) { return /^[0-9a-f]{12,}$/i.test(seg) || /^\d+$/.test(seg) ? ':id' : seg; }).join('/');
    }
    function logUnlisted(method, path, why) {
      var key = method + ' ' + normalize(path);
      if (seenUnlisted[key]) return;
      seenUnlisted[key] = 1;
      var entry = { method: method, route: normalize(path), why: why };
      unlisted.push(entry);
      try { // the boot-error recorder's own store (Settings > Troubleshooting > Export error log), same entry shape
        var ls = win.localStorage, a = [];
        try { a = JSON.parse(ls.getItem('ft-boot-errors') || '[]'); } catch (_) { a = []; }
        if (!(a instanceof Array)) a = [];
        a.push({ kind: 'offline-' + why, msg: key, t: new Date().toISOString(), path: win.location.pathname });
        while (a.length > 50) a.shift();
        ls.setItem('ft-boot-errors', JSON.stringify(a));
      } catch (_) { /* no storage: the in-memory list still carries it */ }
    }
    function reject(method, path, why) {
      logUnlisted(method, path, why);
      return Promise.reject(new TypeError('Failed to fetch')); // what connect-src 'none' raises
    }
    function respond(input, init) {
      var req = parse(input, init);
      var method = req.method, path = req.path;
      if (req.foreign) return reject(method, path, 'foreign');
      if (method !== 'GET' && method !== 'HEAD') return reject(method, path, 'write'); // the offline page never writes
      for (var d = 0; d < DEAD.length; d++) {
        if (DEAD[d][0] === method && DEAD[d][1].test(path)) return Promise.resolve(json(404, { error: UNAVAILABLE }));
      }
      for (var i = 0; i < ROUTES.length; i++) {
        var rt = ROUTES[i];
        if (rt.methods.indexOf(method) < 0) continue;
        var m = rt.re.exec(path);
        if (!m) continue;
        if (rt.shell) {
          var shells = win.__OFFLINE_SHELLS;
          var doc = shells && shells[path];
          if (typeof doc !== 'string') return reject(method, path, 'noshell');
          return Promise.resolve(html(doc, method === 'HEAD'));
        }
        var ctx = { q: req.q, path: path, id: function (n) { try { return decodeURIComponent(m[n]); } catch (_) { return m[n]; } } };
        if (rt.fixed) return Promise.resolve(rt.answer(ctx));
        var d2 = data();
        var wait = d2 && typeof d2.ready === 'function' ? d2.ready() : Promise.resolve();
        return wait.then(function () { return rt.answer(ctx); });
      }
      return reject(method, path, 'unlisted');
    }

    return { respond: respond, ROUTES: ROUTES, DEAD: DEAD, unlisted: function () { return unlisted.slice(); } };
  }

  var api = { create: create, DEAD: DEAD };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root && root.document) {
    root.FileTube = root.FileTube || {};
    var f = create(root);
    root.FileTube.offlineFetch = f;
    root.fetch = function (input, init) { return f.respond(input, init); };
  }
})(typeof window !== 'undefined' ? window : null);
