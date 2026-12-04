'use strict';

// [E8] Shape parity for the offline page's fetch (public/js/offline-fetch.js). The responder is a SECOND implementation of each answered route's
// JSON shape, so each shape is bound to the first: this test boots the REAL app over a fixture library (a video, two tracks, a podcast episode, a
// TV episode, each with a saved position), reads every route from the server, builds the equivalent librarySnapshot rows, asks the responder, and
// compares the two: the same key set and the same value types, object by object. Keys the page never gets offline are NAMED per route
// (SERVER_ONLY: a server path, a storyboard, a per-user admin field); the responder may never invent a key the server does not send.
//
// How each route is bound (the census at the bottom fails for a route in ROUTES with no case here):
//   REAL   the server's own response for the fixture (the bulk of them)
//   GATE   /api/auth/me: the real UNAUTHENTICATED answer (the offline page has no user; the keys match minus authRequired, named)
//   HAND   no server twin: the shells (bound by offline-shell-derived.test.js) and the offline-only grid kinds (track, tv-episode)

const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'filetube-offline-parity-'));
const D = process.env.DATA_DIR;

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const { app, updateDatabase, musicDb, tvDb, podcastsDb, flushPendingMusicProgress } = require('../../server');
const { seedState } = require('../helpers/seed-state');
const musicStore = require('../../lib/music/store');
const tvStore = require('../../lib/tv/store');
const podcastStore = require('../../lib/podcasts/store');
const { authenticateFetch } = require('../helpers/auth');
const offlineFetch = require('../../public/js/offline-fetch.js');

let server, base, auth;
const NOW = Date.now();
let rows; // the snapshot rows equivalent to the fixture
let subId;

const get = (p, opts) => fetch(`${base}${p}`, opts).then(async (r) => ({ status: r.status, body: await r.json() }));
const post = (p, body) => fetch(`${base}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

before(async () => {
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  auth = authenticateFetch(server, base);
  seedState({
    folders: [path.join(D, 'vids')], folderSettings: {}, liked: [], settings: { scanIntervalMinutes: 30, pruneMissing: true, cacheMaxBytes: null, cacheMaxAgeDays: 30 },
    metadata: { vid1: { id: 'vid1', title: 'A Video', filePath: path.join(D, 'vids', 'Chan', 'vid1.mp4'), folderName: 'Chan', channelName: 'Chan', type: 'video', ext: '.mp4', duration: 100, size: 1000, addedAt: 5000, hasThumbnail: true, needsTranscode: false } },
  });
  // music: two tracks, two albums, one artist
  const mk = (rel, meta) => {
    const full = path.join(D, 'music', rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, 'X');
    const id = crypto.createHash('md5').update(full).digest('hex');
    const albumArtKey = crypto.createHash('md5').update(musicStore.albumKeyFor(meta)).digest('hex');
    return Object.assign({ id, filePath: full, rootFolder: path.join(D, 'music'), ext: '.mp3', addedAt: '2026-01-01T00:00:00.000Z', albumArtKey, durationSec: 65 }, meta);
  };
  const t1 = mk('A/01.mp3', { artist: 'Spike Artist', albumArtist: 'Spike Artist', album: 'Alpha', title: 'First Song', trackNo: 1, discNo: 1, year: 2020 });
  const t2 = mk('B/01.mp3', { artist: 'Spike Artist', albumArtist: 'Spike Artist', album: 'Beta', title: 'Second Song', trackNo: 1, discNo: 1, year: 2021 });
  await updateDatabase(() => musicDb.mutate((db) => { const ns = musicStore.ensureMusic(db); ns.tracks = { [t1.id]: t1, [t2.id]: t2 }; ns.folders = [path.join(D, 'music')]; return true; }));
  // a podcast episode
  const sr = await post('/api/podcasts/subscriptions', { feedUrl: 'https://feeds.invalid/rss/myshow?a=1', backfill: 'all' });
  subId = (await sr.json()).id;
  const showDir = path.join(D, 'podcasts', 'Seeded Show');
  fs.mkdirSync(showDir, { recursive: true });
  const mf = path.join(showDir, 'Ep.mp3');
  fs.writeFileSync(mf, 'MP3');
  const epId = podcastStore.episodeIdFor(subId, 'g2');
  await updateDatabase(() => podcastsDb.mutate((db) => {
    const ns = podcastStore.ensurePodcasts(db);
    podcastStore.reduceUpsertEpisodes(ns, subId, [{ guid: 'g2', title: 'Ep Two', pubDateMs: 2000, durationSec: 200 }], 'pending', 5000);
    podcastStore.reduceEpisodeDownloaded(ns, epId, { fileName: 'Ep.mp3', filePath: mf, bytes: 3, nowMs: 6000 });
    return true;
  }));
  // a TV episode
  const tvf = path.join(D, 'tv', 'Show', 'S01E01.mp4');
  fs.mkdirSync(path.dirname(tvf), { recursive: true });
  fs.writeFileSync(tvf, 'V');
  await updateDatabase(() => tvDb.mutate((db) => {
    const ns = tvStore.ensureTv(db);
    ns.folders = [path.join(D, 'tv')];
    ns.episodes = { ep1: { id: 'ep1', filePath: tvf, rootFolder: path.join(D, 'tv'), showId: 'sh1', showPath: path.join(D, 'tv', 'Show'), showName: 'The Show', seasonNum: 1, episodeNum: 1, title: 'Pilot', ext: '.mp4', durationSec: 100, size: 100, addedAt: 1 } };
    return true;
  }));
  // a saved position on each kind, through the real write routes
  await post('/api/progress', { id: 'vid1', timestamp: 30, duration: 100 });
  await post('/api/podcasts/progress', { episodeId: epId, position: 50, duration: 200 });
  await post('/api/music/progress', { id: t2.id, position: 20, duration: 65 });
  flushPendingMusicProgress();
  await post('/api/tv/progress', { id: 'ep1', timestamp: 10, duration: 100 }).catch(() => {});

  const pos = (positionSec, durationSec) => ({ positionSec, durationSec, at: NOW });
  const art = (kind, id) => `/art/${kind}/${'a'.repeat(63)}${kind.length % 10}`;
  rows = [
    { kind: 'video', id: 'vid1', title: 'A Video', subtitle: 'Chan', durationSec: 100, bytes: 1000, addedAt: 5000, src: '/media/video/' + 'b'.repeat(64), artworkSrc: art('video', 'vid1'), position: pos(30, 100), mime: 'video/mp4' },
    { kind: 'track', id: t1.id, title: 'First Song', subtitle: 'Spike Artist', album: 'Alpha', trackNumber: 1, discNumber: 1, durationSec: 65, bytes: 1, addedAt: 1, src: '/media/track/' + 'a'.repeat(64), artworkSrc: art('track', t1.id) },
    { kind: 'track', id: t2.id, title: 'Second Song', subtitle: 'Spike Artist', album: 'Beta', trackNumber: 1, discNumber: 1, durationSec: 65, bytes: 1, addedAt: 2, src: '/media/track/' + 'c'.repeat(64), artworkSrc: art('track', t2.id), position: pos(20, 65) },
    { kind: 'podcastEpisode', id: epId, showId: subId, title: 'Ep Two', subtitle: 'The Podcast', durationSec: 200, bytes: 3, addedAt: 2000, src: '/media/podcastEpisode/' + 'd'.repeat(64), position: pos(50, 200) },
    { kind: 'tvEpisode', id: 'ep1', parentKind: 'tvSeason', parentId: 'sh1:1', showId: 'sh1', title: 'Pilot', subtitle: 'The Show', trackNumber: 1, durationSec: 100, bytes: 100, addedAt: 1, src: '/media/tvEpisode/' + 'e'.repeat(64), position: pos(10, 100), season: 1, episode: 1, mime: 'video/mp4' },
  ];
});
after(async () => {
  auth.restore();
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(D, { recursive: true, force: true });
});

// ---- the responder over the equivalent snapshot ----
function responder(over = {}) {
  const win = {
    location: { href: 'http://localhost/offline-view.html', origin: 'http://localhost', pathname: '/offline-view.html' },
    URL, URLSearchParams, Response, localStorage: (() => { const m = {}; return { getItem: (k) => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); } }; })(),
    FileTube: { data: { items: () => rows.slice(), item: (k, id) => rows.find((r) => r.kind === k && r.id === id) || null, ready: () => Promise.resolve() } },
    __OFFLINE_SHELLS: { '/': '<html>i</html>', '/music': '<html>m</html>', '/podcasts': '<html>p</html>', '/watch.html': '<html>w</html>' },
  };
  Object.assign(win, over);
  const f = offlineFetch.create(win);
  return { win, f, ask: async (p, init) => { const r = await f.respond(p, init); return { status: r.status, body: await r.json() }; } };
}

const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
// Same keys (minus the named server-only ones) and the same value types, recursively; arrays compare their first elements.
function diff(real, resp, where, serverOnly, out) {
  const tr = typeOf(real), ts = typeOf(resp);
  if (tr !== ts) { out.push(`${where}: type ${tr} (server) vs ${ts} (responder)`); return; }
  if (tr === 'array') {
    if ((real.length > 0) !== (resp.length > 0)) out.push(`${where}: the server answered ${real.length} element(s), the responder ${resp.length}`);
    else if (real.length) {
      // elements that carry an id are matched by id (the order is each side's own); the rest compare first to first
      for (const a of real) {
        const byId = a && typeof a === 'object' && 'id' in a ? resp.find((x) => x && x.id === a.id) : undefined; // a show's id is derived offline, so it falls back to first-to-first
        diff(a, byId === undefined ? resp[0] : byId, `${where}[]`, serverOnly, out);
        if (byId === undefined) break;
      }
    }
    return;
  }
  if (tr !== 'object') return;
  const skip = (k) => serverOnly.includes(k) || serverOnly.includes(`${where}.${k}`);
  for (const k of Object.keys(real)) { if (!(k in resp) && !skip(k)) out.push(`${where}.${k}: sent by the server, missing from the responder`); }
  for (const k of Object.keys(resp)) { if (!(k in real)) out.push(`${where}.${k}: invented by the responder (the server never sends it)`); }
  for (const k of Object.keys(real)) { if (k in resp) diff(real[k], resp[k], `${where}.${k}`, serverOnly, out); }
}

// route -> { real: the server path, ask: the responder path, serverOnly: keys the offline page never gets, how }
const T1 = () => rows[1].id;
const CASES = {
  '/api/config': { how: 'REAL', real: '/api/config', serverOnly: [] },
  '/api/settings': { how: 'REAL', real: '/api/settings', serverOnly: ['scanIntervalMinutes', 'pruneMissing', 'cacheMaxBytes', 'cacheMaxAgeDays', 'relocateHydratedImports', 'effectiveCacheMaxBytes'], note: 'admin scan and cache keys are server-only' },
  '/api/liked': { how: 'REAL', real: '/api/liked?limit=60', ask: '/api/liked?limit=60', serverOnly: [] },
  '/api/watch-later/ids': { how: 'REAL', real: '/api/watch-later/ids', serverOnly: [] },
  '/api/podcasts/pins': { how: 'REAL', real: '/api/podcasts/pins', serverOnly: [] },
  '/api/videos/:id/comments': { how: 'REAL', real: '/api/videos/vid1/comments', serverOnly: [] },
  '/api/channels': { how: 'REAL', real: '/api/channels', serverOnly: [] },
  '/api/videos': { how: 'REAL', real: '/api/videos?limit=60', ask: '/api/videos?limit=60', serverOnly: ['storyboard', 'hasPreview'], note: 'filePath is present with a DISPLAY value: see the named exception test' },
  '/api/videos/:id': { how: 'REAL', real: '/api/videos/vid1', serverOnly: ['storyboard', 'hasPreview'], note: 'filePath: see the named exception test' },
  '/api/progress/:id': { how: 'REAL', real: '/api/progress/vid1', serverOnly: [] },
  '/api/tv/episode/:id': { how: 'REAL', real: '/api/tv/episode/ep1', serverOnly: [] },
  '/api/tv/:showId': { how: 'REAL', real: '/api/tv/sh1', ask: '/api/tv/sh1', serverOnly: ['codec', 'audioCodec'] },
  '/api/music': { how: 'REAL', real: '/api/music?limit=60', ask: '/api/music?limit=60', serverOnly: ['year'], note: 'year is a file tag the snapshot does not carry' },
  '/api/music/:id': { how: 'REAL', real: () => `/api/music/${T1()}`, ask: () => `/api/music/${T1()}`, serverOnly: ['year'] },
  '/api/music/albums': { how: 'REAL', real: '/api/music/albums', serverOnly: ['year'] },
  '/api/music/artists': { how: 'REAL', real: '/api/music/artists', serverOnly: [] },
  '/api/music/stations': { how: 'REAL', real: '/api/music/stations', serverOnly: [] },
  '/api/music/radio': { how: 'REAL', real: () => `/api/music/radio?seed=track:${T1()}`, ask: () => `/api/music/radio?seed=track:${T1()}`, serverOnly: ['year'] },
  '/api/podcasts/shows': { how: 'REAL', real: '/api/podcasts/shows', serverOnly: [] },
  '/api/podcasts/shows/:id/episodes': { how: 'REAL', real: () => `/api/podcasts/shows/${subId}/episodes`, ask: () => `/api/podcasts/shows/${subId}/episodes`, serverOnly: [] },
  '/api/podcasts/episodes/:id': { how: 'REAL', real: () => `/api/podcasts/episodes/${rows[3].id}`, ask: () => `/api/podcasts/episodes/${rows[3].id}`, serverOnly: [] },
  '/api/home': { how: 'REAL', real: '/api/home?view=grid&filter=all&limit=60&offset=0&sort=newest', ask: '/api/home?view=grid&filter=all&limit=60&offset=0&sort=newest', serverOnly: ['storyboard', 'hasPreview'], grid: true },
  '/api/auth/me': { how: 'GATE', serverOnly: ['authRequired'], note: 'the offline page has no user; keys of the real 401, minus authRequired (which would send the page to /login)' },
};
const SHELLS = ['shell /', 'shell /music', 'shell /podcasts', 'shell /watch.html'];
const resolve = (v) => (typeof v === 'function' ? v() : v);

test('every route in ROUTES has a parity case (REAL, GATE, or HAND for the shells)', () => {
  const names = responder().f.ROUTES.map((r) => r.name);
  const missing = names.filter((n) => !CASES[n] && !SHELLS.includes(n));
  assert.deepStrictEqual(missing, [], `ROUTES without a parity case: ${missing.join(', ')}`);
  const stale = Object.keys(CASES).filter((n) => !names.includes(n));
  assert.deepStrictEqual(stale, [], `parity cases for routes no longer in ROUTES: ${stale.join(', ')}`);
  console.log(`# ROUTES entries: ${names.length} (${Object.keys(CASES).length} bound to server output, ${SHELLS.length} shells hand-bound)`);
});

for (const [name, c] of Object.entries(CASES)) {
  test(`parity ${c.how}: ${name}`, async () => {
    const { ask } = responder();
    if (c.how === 'GATE') {
      const real = await get('/api/auth/me', { headers: { Cookie: 'ft_session=none' } });
      assert.strictEqual(real.status, 401);
      const resp = await ask('/api/auth/me');
      assert.strictEqual(resp.status, 401, 'the offline page answers the same status');
      const out = [];
      diff(real.body, resp.body, name, c.serverOnly, out);
      assert.deepStrictEqual(out, []);
      return;
    }
    const real = await get(resolve(c.real));
    assert.strictEqual(real.status, 200, `${name} on the server`);
    const resp = await ask(resolve(c.ask) || resolve(c.real));
    assert.strictEqual(resp.status, 200, `${name} on the responder`);
    if (c.grid) {
      // the grid: compare the kinds the server sends (media, podcast) item by item; the offline-only kinds are HAND-bound below
      const out = [];
      for (const kind of new Set(real.body.items.map((i) => i.kind))) {
        const a = real.body.items.find((i) => i.kind === kind), b = resp.body.items.find((i) => i.kind === kind);
        assert.ok(b, `the responder has a ${kind} card`);
        diff(a, b, `${name}.items[${kind}]`, c.serverOnly, out);
      }
      const { items: _a, ...envReal } = real.body; const { items: _b, ...envResp } = resp.body;
      diff(envReal, envResp, name, [], out);
      assert.deepStrictEqual(out, []);
      return;
    }
    const out = [];
    diff(real.body, resp.body, name, c.serverOnly, out);
    assert.deepStrictEqual(out, [], `${name}: ${out.join('; ')}`);
  });
}

// THE named exception (plan 2026-12-03-offline-polish P1): the key is the server's own, the VALUE is not. The server's filePath is a path on the
// Mac; the responder sends the display label 'On this iPhone' instead, so no server path reaches the phone, and the watch page's
// deriveWatchPaintPlan (full record = size AND filePath) settles the description and Location row instead of shimmering forever.
test('named exception: a video record carries filePath "On this iPhone" (a display label, never a path), on the detail and every list row; nothing else of the sort', async () => {
  const { ask } = responder();
  const one = await ask('/api/videos/vid1');
  assert.strictEqual(one.body.filePath, 'On this iPhone');
  assert.strictEqual(typeof one.body.size, 'number');
  const list = await ask('/api/videos?limit=60');
  assert.ok(list.body.items.length > 0);
  for (const it of list.body.items) assert.strictEqual(it.filePath, 'On this iPhone');
  const ep = await ask('/api/tv/episode/ep1');
  assert.ok(!('filePath' in ep.body), 'the TV episode route never sends one (the server does not either); its page paints from fileName');
  const real = await get('/api/videos/vid1');
  assert.notStrictEqual(real.body.filePath, 'On this iPhone', 'the server sends its real path');
});

test('HAND: the offline-only grid kinds (the server grid has no music or Shows rows) carry the search-card shapes main.js reads', async () => {
  const { ask } = responder();
  const resp = await ask('/api/home?view=grid&filter=all');
  const track = resp.body.items.find((i) => i.kind === 'track');
  const tv = resp.body.items.find((i) => i.kind === 'tv-episode');
  for (const k of ['id', 'title', 'artist', 'album', 'addedAt', 'progressPercent', 'liked', 'duration', 'type']) assert.ok(k in track, `track card has ${k}`);
  for (const k of ['id', 'title', 'showName', 'showId', 'addedAt', 'progressPercent', 'liked', 'duration', 'type']) assert.ok(k in tv, `tv-episode card has ${k}`);
});

test('HAND: the shells answer 200 text/html (GET) and an empty HEAD, from the derived shells', async () => {
  const { f } = responder();
  for (const p of ['/', '/music', '/podcasts', '/watch.html']) {
    const g = await f.respond(p);
    assert.strictEqual(g.status, 200);
    assert.match(String((g.headers.get ? g.headers.get('Content-Type') : '')), /text\/html/);
    assert.ok((await g.text()).startsWith('<html>'));
    const h = await f.respond(p + '?play=x', { method: 'HEAD' });
    assert.strictEqual(h.status, 200);
    assert.strictEqual(await h.text(), '');
  }
});

test('show ids come from the real showId: podcast art is /podcastart/<subId>, two seasons of one show are ONE show, legacy rows fall back', async () => {
  // Production-shaped rows: a podcastEpisode has NO parentId; a tvEpisode parentId is a SEASON id '<showId>:<season>'.
  const mkRow = (o) => Object.assign({ durationSec: 10, bytes: 1, addedAt: 1, src: '/media/x/' + 'f'.repeat(64) }, o);
  const pod = mkRow({ kind: 'podcastEpisode', id: 'pe1', title: 'P', subtitle: 'Some Show', showId: 'sub-42' });
  const legacyPod = mkRow({ kind: 'podcastEpisode', id: 'pe2', title: 'Q', subtitle: 'No Show Id' });
  const s1 = mkRow({ kind: 'tvEpisode', id: 'te1', title: 'T1', subtitle: 'Show Nine', season: 1, episode: 1, parentKind: 'tvSeason', parentId: 'show9:1', showId: 'show9' });
  const s2 = mkRow({ kind: 'tvEpisode', id: 'te2', title: 'T2', subtitle: 'Show Nine', season: 2, episode: 1, parentKind: 'tvSeason', parentId: 'show9:2', showId: 'show9' });
  const legacyTv = mkRow({ kind: 'tvEpisode', id: 'te3', title: 'T3', subtitle: 'Old Telly', season: 1, episode: 1, parentKind: 'tvSeason', parentId: 'show7:1' });
  const r = responder();
  const all = [pod, legacyPod, s1, s2, legacyTv];
  r.win.FileTube.data = { items: () => all, item: (k, id) => all.find((x) => x.kind === k && x.id === id) || null, ready: () => Promise.resolve() };
  const shows = (await r.ask('/api/podcasts/shows')).body.shows.map((s) => s.id);
  assert.ok(shows.includes('sub-42'));
  assert.strictEqual((await r.ask('/api/podcasts/shows/sub-42/episodes')).body.episodes[0].subId, 'sub-42');
  const grid = (await r.ask('/api/home?view=grid&filter=all')).body.items;
  assert.strictEqual('/podcastart/' + encodeURIComponent(grid.find((i) => i.id === 'pe1').subId), '/podcastart/sub-42', 'main.js builds the podcast art URL from the card subId');
  // TV: two seasons are ONE show at /api/tv/show9
  const show9 = (await r.ask('/api/tv/show9')).body;
  assert.strictEqual(show9.id, 'show9');
  assert.deepStrictEqual(show9.seasons.map((x) => x.seasonNum).sort(), [1, 2], 'both seasons live under the one show');
  assert.strictEqual((await r.ask('/api/tv/episode/te2')).body.artUrl, '/tvposter/show9');
  assert.strictEqual(grid.find((i) => i.id === 'te1').showId, 'show9');
  assert.strictEqual(grid.find((i) => i.id === 'te2').showId, 'show9');
  assert.strictEqual((await r.ask('/api/tv/show9:1')).status, 404, 'a season id is not a show');
  // legacy fallbacks: no showId
  assert.strictEqual((await r.ask('/api/tv/show7')).body.id, 'show7', 'a legacy tvEpisode takes the show id from its season parentId');
  assert.ok(shows.includes('show-no-show-id'), 'a legacy podcast row (no parentId, no showId) falls back to a derived id (its art 404s)');
});
