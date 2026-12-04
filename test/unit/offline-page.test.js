'use strict';

// [UNIT] Offline view, full (plan 2026-12-03-offline-view-full E1, E7, E9 follow-up 2; Phase 1 D3, D5, D6, D7). The DERIVED offline page
// (public/offline-view.html: the real index shell, the real common.js / main.js / player.js, the responder and the data seam) running in
// jsdom against a fake host that announces the OFFLINE capabilities. The Phase 1 guarantees that still apply are kept here; the ones the
// plan removed are listed in the commit that rewrote this file (the hand-made page's tabs, its own grouping, common.js absent, a video
// row never drawn). The lazily-loaded view scripts (music.js, podcasts.js) are evaluated in the window up front: jsdom does not fetch a
// <script src> the router appends, and the bundle serves them as files the app's web view loads.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { boot, ROW, SNAP, PUB } = require('../helpers/offline-page');
const dataModule = require('../../public/js/offline-data.js');

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

function bootWithViews(opts) {
  const p = boot(opts);
  for (const f of ['music.js', 'podcasts.js']) {
    const el = p.w.document.createElement('script');
    el.textContent = fs.readFileSync(path.join(PUB, 'js', f), 'utf8');
    p.w.document.head.appendChild(el);
  }
  return p;
}
// the page's own async work (the home's loads, the responder's waits) outlives a test body: let it settle before the window goes
async function closeLater(p) { await tick(350); p.close(); }
const cards = (p) => [...p.w.document.querySelectorAll('#video-grid .video-card:not(.skeleton-card)')];
const titles = (p) => cards(p).map((c) => c.querySelector('.video-title').textContent);

test('the page boots with the real modules: no script error, no network call, library.subscribe and network.subscribe sent once, host.ready once', async () => {
  const p = boot();
  try {
    p.fake.emit(SNAP([ROW({ id: 'a' })]));
    await tick(300);
    assert.deepStrictEqual(p.errors, []);
    assert.deepStrictEqual(p.net, []);
    assert.match(p.srcs[0], /^\/js\/offline-inline\/index-1\.js$/, 'the boot error recorder runs first');
    assert.strictEqual(p.srcs[1], '/js/offline-boot.js', 'offline-boot.js runs right after it');
    assert.ok(p.srcs.includes('/js/common.js') && p.srcs.includes('/js/main.js') && p.srcs.includes('/js/player.js'), 'the real modules load');
    assert.ok(!p.srcs.includes('/js/prefs-sync.js') && !p.srcs.includes('/js/offline.js'), 'the server-only scripts do not');
    assert.strictEqual(p.fake.of('library.subscribe').length, 1);
    assert.strictEqual(p.fake.of('network.subscribe').length, 1);
    assert.strictEqual(p.fake.of('host.ready').length, 1);
    assert.strictEqual(typeof p.w.formatDuration, 'function');
  } finally { await closeLater(p); }
});

test('a librarySnapshot draws the real grid: one card per row of all four kinds, the snapshot REPLACES the view', async () => {
  const p = boot();
  try {
    p.fake.emit(SNAP([
      ROW({ id: 't1', title: 'Song', addedAt: 1 }),
      ROW({ id: 'e1', kind: 'podcastEpisode', title: 'Episode', subtitle: 'Show', album: undefined, addedAt: 2 }),
      ROW({ id: 'v1', kind: 'video', title: 'Video', subtitle: 'Channel', album: undefined, addedAt: 3 }),
      ROW({ id: 'tv1', kind: 'tvEpisode', title: 'TV Pilot', subtitle: 'TV Show', album: undefined, addedAt: 4 }),
    ]));
    await tick(300);
    assert.deepStrictEqual(titles(p), ['TV Pilot', 'Video', 'Episode', 'Song'], 'newest download first');
    assert.deepStrictEqual(cards(p).map((c) => c.getAttribute('data-id')), ['tv1', 'v1', 'e1', 't1']);
    p.fake.emit(SNAP([ROW({ id: 't1', title: 'Song' })]));
    await tick(300);
    assert.deepStrictEqual(titles(p), ['Song'], 'the next snapshot REPLACES the view');
  } finally { await closeLater(p); }
});

test('the real chips filter by kind: Videos (video and TV), Audio (tracks), Podcasts', async () => {
  const p = boot();
  try {
    p.fake.emit(SNAP([
      ROW({ id: 't1', title: 'Song', addedAt: 1 }),
      ROW({ id: 'e1', kind: 'podcastEpisode', title: 'Episode', subtitle: 'Show', album: undefined, addedAt: 2 }),
      ROW({ id: 'v1', kind: 'video', title: 'Video', subtitle: 'Channel', album: undefined, addedAt: 3 }),
      ROW({ id: 'tv1', kind: 'tvEpisode', title: 'TV Pilot', subtitle: 'TV Show', album: undefined, addedAt: 4 }),
    ]));
    await tick(300);
    const chip = (name) => [...p.w.document.querySelectorAll('.ui-chip--filter')].find((c) => c.textContent === name);
    chip('Videos').click(); await tick(300);
    assert.deepStrictEqual(titles(p), ['TV Pilot', 'Video']);
    chip('Audio').click(); await tick(300);
    assert.deepStrictEqual(titles(p), ['Song']);
    chip('Podcasts').click(); await tick(300);
    assert.deepStrictEqual(titles(p), ['Episode']);
    chip('All').click(); await tick(300);
    assert.strictEqual(cards(p).length, 4);
    assert.deepStrictEqual(p.errors, []);
    assert.deepStrictEqual(p.net, []);
  } finally { await closeLater(p); }
});

test('tapping a track card plays through the real player into native: audio.load with local-file Items (kind + id), no network call', async () => {
  const p = bootWithViews();
  try {
    p.fake.emit(SNAP([ROW({ id: 'a', title: 'First', trackNumber: 1 }), ROW({ id: 'b', title: 'Second', trackNumber: 2 })]));
    await tick(300);
    p.w.document.querySelector('#video-grid .video-card[data-id="a"] .card-media').click();
    await tick(1200);
    assert.match(p.w.location.pathname + p.w.location.search, /^\/music\?play=a/);
    const load = p.fake.of('audio.load').pop();
    assert.ok(load, 'audio.load was sent: ' + JSON.stringify(p.fake.types()));
    const first = load.queue[load.index];
    assert.deepStrictEqual([first.kind, first.id, first.src], ['track', 'a', '/api/offline/file/track/a']);
    assert.deepStrictEqual(p.net, [], 'no network call');
    assert.deepStrictEqual(p.errors, []);
  } finally { await closeLater(p); }
});

test('resume: a long track with a saved position loads at that position (the progress read is answered from the snapshot, not the network)', async () => {
  const p = bootWithViews();
  try {
    p.fake.emit(SNAP([ROW({ id: 'long', title: 'Long', durationSec: 660, position: { positionSec: 17.5, durationSec: 660, at: 5 } })]));
    await tick(300);
    p.w.document.querySelector('#video-grid .video-card[data-id="long"] .card-media').click();
    await tick(1200);
    assert.deepStrictEqual(p.net, [], 'no fetch: the read went through FileTube.data / the responder');
    const seeks = [...p.fake.of('audio.seek'), ...p.fake.of('audio.load')];
    assert.ok(seeks.some((m) => (m.positionSec || 0) === 17.5), 'the saved position reached native: ' + JSON.stringify(seeks.map((m) => [m.type, m.positionSec])));
  } finally { await closeLater(p); }
});

test('music under 10 minutes restarts (the online smart-resume rule, unchanged)', async () => {
  const p = bootWithViews();
  try {
    p.fake.emit(SNAP([ROW({ id: 'short', durationSec: 65, position: { positionSec: 30, durationSec: 65, at: 5 } })]));
    await tick(300);
    p.w.document.querySelector('#video-grid .video-card[data-id="short"] .card-media').click();
    await tick(1200);
    assert.strictEqual(p.fake.of('audio.load').pop().positionSec, 0);
  } finally { await closeLater(p); }
});

test('native\'s audioState and audioTick drive the real player\'s time labels: no script error', async () => {
  const p = bootWithViews();
  try {
    p.fake.emit(SNAP([ROW({ id: 'a', durationSec: 125 })]));
    await tick(300);
    p.w.document.querySelector('#video-grid .video-card[data-id="a"] .card-media').click();
    await tick(1200);
    const load = p.fake.of('audio.load').pop();
    p.fake.emit({ v: 1, type: 'audioState', rev: load.rev, queue: load.queue, index: 0, state: 'playing', positionSec: 65, durationSec: 125, rate: 1, modes: load.modes, sleep: { mode: 'off' } });
    p.fake.emit({ v: 1, type: 'audioTick', rev: load.rev, positionSec: 66 });
    await tick(100);
    assert.deepStrictEqual(p.errors, []);
  } finally { await closeLater(p); }
});

test('the offline strip: "Try the server again" and the back-online banner send offline.goOnline; the banner follows the network event', async () => {
  const p = boot();
  try {
    const doc = p.w.document;
    assert.match(doc.getElementById('ov-label').textContent, /Offline/);
    doc.getElementById('ov-online').click();
    assert.strictEqual(p.fake.of('offline.goOnline').length, 1);
    assert.strictEqual(doc.getElementById('ov-banner').hidden, true);
    p.fake.emit({ v: 1, type: 'network', connection: 'wifi' });
    assert.strictEqual(doc.getElementById('ov-banner').hidden, false);
    doc.getElementById('ov-banner-go').click();
    assert.strictEqual(p.fake.of('offline.goOnline').length, 2);
    p.fake.emit({ v: 1, type: 'network', connection: 'none' });
    assert.strictEqual(doc.getElementById('ov-banner').hidden, true);
  } finally { await closeLater(p); }
});

test('a snapshot with a bad row drops that row, a data version it does not speak drops the snapshot, an unknown kind is never kept', async () => {
  const p = boot();
  try {
    p.fake.emit(SNAP([ROW({ id: 'ok', title: 'Fine' }), { kind: 'track', id: 'bad' }, ROW({ id: 'bk', kind: 'book', title: 'Not a kind' })]));
    await tick(300);
    assert.deepStrictEqual(titles(p), ['Fine']);
    p.fake.emit(Object.assign(SNAP([ROW({ id: 'x1' }), ROW({ id: 'x2' })]), { data: 2 }));
    await tick(300);
    assert.deepStrictEqual(titles(p), ['Fine'], 'data 2 is dropped whole');
  } finally { await closeLater(p); }
});

test('offline-boot: mirrored preferences are written to localStorage (mirrored keys only) and set the era, mode and icon set before first paint; Modern is forced', async () => {
  const p = boot({ offlinePrefs: { 'ft-era': '2009', 'ft-mode': 'dark', 'ft-icons': 'filled', 'ft-modern-mode': 'off', 'not-a-key': 'x' } });
  try {
    const root = p.w.document.documentElement;
    assert.strictEqual(root.getAttribute('data-theme'), '2009');
    assert.strictEqual(root.getAttribute('data-mode'), 'dark');
    assert.strictEqual(root.getAttribute('data-icons'), 'filled');
    assert.strictEqual(p.w.localStorage.getItem('not-a-key'), null);
    assert.strictEqual(p.w.localStorage.getItem('ft-modern-mode'), 'on', 'Modern is forced even when the user\'s online preference is off');
    assert.strictEqual(root.getAttribute('data-modern'), 'on');
    assert.ok(root.classList.contains('ft-offline') && root.classList.contains('ft-offline-page'));
    assert.ok(p.w.document.body.classList.contains('ft-offline-page'));
  } finally { await closeLater(p); }
  const q = boot();
  try { assert.strictEqual(q.w.document.documentElement.getAttribute('data-theme'), '2021'); } finally { await closeLater(q); }
});

test('offline-boot: all 13 mirrored keys land in localStorage (each one named, so dropping one from MIRROR_KEYS fails); an unlisted key does not', async () => {
  const KEYS = ['ft-era', 'ft-mode', 'ft-modern-mode', 'ft-icons', 'ft-music-skin', 'ft-music-shuffle', 'ft-star-ratings',
    'ft-sticker', 'ft-rate', 'ft-tray-mode', 'ft-pocket-sideways', 'ft-wheel-config', 'ft-pocket-lighting'];
  assert.strictEqual(KEYS.length, 13);
  const prefs = {};
  const VALID = { 'ft-era': '2009', 'ft-mode': 'dark', 'ft-icons': 'filled', 'ft-music-skin': 'classic', 'ft-star-ratings': 'on', 'ft-music-shuffle': 'on' }; // the page normalizes these; the rest are opaque strings
  for (const k of KEYS) prefs[k] = VALID[k] || 'mirror-' + k;
  prefs['ft-not-mirrored'] = 'x';
  const p = boot({ offlinePrefs: prefs });
  try {
    for (const k of KEYS) {
      // ft-modern-mode is written, then forced to 'on' (Modern is the only offline look); every other key keeps the mirrored value.
      assert.strictEqual(p.w.localStorage.getItem(k), k === 'ft-modern-mode' ? 'on' : prefs[k], k);
    }
    assert.strictEqual(p.w.localStorage.getItem('ft-not-mirrored'), null);
  } finally { await closeLater(p); }
});

test('offline-boot runs before anything reads the URL or the last session: ft-last-session is cleared and the entry path is replaced by "/" (findings 1 and 7)', async () => {
  // A stale pointer to a deep path, planted before offline-boot.js runs, is gone the instant it has run (nothing after it can read it).
  const { JSDOM } = require('jsdom');
  const src = fs.readFileSync(path.join(PUB, 'js', 'offline-boot.js'), 'utf8');
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'http://localhost/offline-view.html', runScripts: 'outside-only' });
  const w = dom.window;
  w.localStorage.setItem('ft-last-session', JSON.stringify({ url: '/music?play=zz', at: Date.now() }));
  w.FileTubeHost = { offlinePrefs: { 'ft-era': '2014' } };
  w.eval(src);
  assert.strictEqual(w.localStorage.getItem('ft-last-session'), null);
  assert.strictEqual(w.location.pathname, '/');
  assert.strictEqual(w.localStorage.getItem('ft-era'), '2014');
  // no host at all (a plain browser opening the page): still boots, Modern still forced
  const bare = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'http://localhost/offline-view.html', runScripts: 'outside-only' }).window;
  bare.eval(src);
  assert.strictEqual(bare.localStorage.getItem('ft-modern-mode'), 'on');
  // and the whole page, booted from the entry path /offline-view.html, ends on "/" (the router never saw the entry path)
  const p = boot();
  try { assert.strictEqual(p.w.location.pathname, '/'); } finally { await closeLater(p); }
});

test('the data module: remove refuses a bad kind or id; progressFor answers 0 for an unknown row; with no host nothing is sent', async () => {
  const sent = [];
  const win = { FileTube: { host: { present: false, on() { return () => {}; }, post() { return false; } } }, FileTubeHost: { post: (m) => sent.push(m) } };
  const d = dataModule.create(win);
  assert.strictEqual(d.subscribe(), false);
  assert.strictEqual(d.remove('book', 'x'), false);
  assert.strictEqual(d.remove('track', ''), false);
  assert.strictEqual(d.remove('track', 'x'.repeat(513)), false);
  assert.strictEqual(d.remove('album', 'k'), true);
  assert.deepStrictEqual(sent, [{ v: 1, type: 'downloads.remove', kind: 'album', id: 'k' }]);
  assert.deepStrictEqual(await d.progressFor('/api/music/progress', 'nope'), { timestamp: 0, position: 0, duration: 0 });
});

test('the player\'s own reads stay the same fetches online: without FileTube.data a music load still asks the route (byte-identical)', async () => {
  const src = fs.readFileSync(path.join(PUB, 'js', 'player.js'), 'utf8');
  assert.match(src, /function readSavedProgress\(base, id\) \{\s+var data = window\.FileTube && window\.FileTube\.data;\s+if \(data && typeof data\.progressFor === 'function'\) return data\.progressFor\(base, id\);\s+return fetch\(base \+ '\/' \+ id\)\.then\(function \(res\) \{ return res\.json\(\); \}\);/);
});

test('before the first snapshot the real skeleton shows and "Nothing here yet" does not; the empty text appears only once the library is known empty (no blank-then-pop)', async () => {
  const p = boot();
  try {
    const doc = p.w.document;
    await tick(200);
    assert.ok(doc.querySelectorAll('#video-grid .skeleton-card').length > 0, 'a reserved-space skeleton stands in');
    assert.ok(!/Nothing here yet/.test(doc.getElementById('library-content').textContent));
    p.fake.emit(SNAP([]));
    await tick(300);
    assert.strictEqual(doc.querySelectorAll('#video-grid .skeleton-card').length, 0);
    assert.match(doc.getElementById('library-content').textContent, /Nothing here yet/);
  } finally { await closeLater(p); }
});

test('no snapshot ever (E9 follow-up 2): the skeleton clears into the empty state after the 3 s wait, host.ready is sent once, nothing hangs', async () => {
  const p = boot();
  try {
    const doc = p.w.document;
    await tick(1200);
    assert.ok(doc.querySelectorAll('#video-grid .skeleton-card').length > 0, 'still waiting at 1.2 s');
    await tick(2600);
    assert.strictEqual(doc.querySelectorAll('#video-grid .skeleton-card').length, 0, 'the skeleton is gone after the wait');
    assert.match(doc.getElementById('library-content').textContent, /Nothing here yet/);
    assert.strictEqual(p.fake.of('host.ready').length, 1);
    assert.deepStrictEqual(p.net, []);
    assert.deepStrictEqual(p.errors, []);
  } finally { await closeLater(p); }
});

test('offline-data keeps the four kinds the page draws and nothing else (a snapshot of any other kind never reaches items())', async () => {
  const p = boot();
  try {
    p.fake.emit(SNAP([ROW({ id: 'm' }), ROW({ id: 'v', kind: 'video' }), ROW({ id: 'tv', kind: 'tvEpisode' }), ROW({ id: 'e', kind: 'podcastEpisode' }), ROW({ id: 'b', kind: 'book' })]));
    assert.deepStrictEqual(JSON.parse(JSON.stringify(p.w.FileTube.offlineData.items().map((r) => r.id).sort())), ['e', 'm', 'tv', 'v']);
    assert.ok(p.w.FileTube.offlineData.item('video', 'v'));
    assert.strictEqual(p.w.FileTube.offlineData.item('book', 'b'), null);
  } finally { await closeLater(p); }
});

// P1 (plan 2026-12-03-offline-polish, acceptance 1): the DERIVED watch shell, booted with the real scripts, must settle: no skeleton-shimmer
// stays, Location reads "On this iPhone" (the responder's display label), the description skeleton is hidden, the comments stay hidden.
// The responder omitted filePath, so deriveWatchPaintPlan read every offline record as partial and the shimmer never cleared.
async function watchPage(href, rows) {
  const p = boot(); // the real router swaps the derived watch shell in, as a tap on a card does
  p.fake.emit(SNAP(rows));
  await tick(400);
  await p.w.FileTube.navigate(href);
  await tick(1200);
  return p;
}
const settled = (p) => {
  const d = p.w.document;
  return {
    shimmer: [...d.querySelectorAll('.skeleton-shimmer')].map((e) => e.id || e.className),
    path: d.getElementById('file-path-text') && d.getElementById('file-path-text').textContent,
    descSkelHidden: (() => { const s = d.getElementById('video-desc-skel'); return !s || s.hidden || s.style.display === 'none' || getComputedStyle0(p, s); })(),
  };
};
function getComputedStyle0(p, el) { const cs = p.w.getComputedStyle(el); return cs.display === 'none' || cs.visibility === 'hidden'; }

test('P1: an offline video watch page settles: no .skeleton-shimmer, Location "On this iPhone", description skeleton hidden, Location copy copies exactly the label, comments hidden', async () => {
  const p = await watchPage('/watch.html?v=v1', [ROW({ id: 'v1', kind: 'video', title: 'Video', subtitle: 'Channel', album: undefined, durationSec: 100, bytes: 5000, addedAt: Date.now() - 86400000 })]);
  try {
    const s = settled(p);
    assert.deepStrictEqual(s.shimmer, [], 'nothing keeps the shimmer');
    assert.strictEqual(s.path, 'On this iPhone');
    assert.strictEqual(s.descSkelHidden, true, 'the description skeleton is hidden');
    const copied = [];
    Object.defineProperty(p.w.navigator, 'clipboard', { configurable: true, value: { writeText: (t) => { copied.push(t); return Promise.resolve(); } } });
    const btn = [...p.w.document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Copy the file path');
    assert.ok(btn, 'the Location copy button exists');
    btn.click();
    await tick(100);
    assert.deepStrictEqual(copied, ['On this iPhone'], 'Location copy copies the label and nothing else');
    // jsdom loads no stylesheet: the offline sheet's own rule is what hides the section (display: none under html.ft-offline)
    assert.match(fs.readFileSync(path.join(PUB, 'css', 'offline.css'), 'utf8'), /html\.ft-offline \.comments-section[^{]*\{[^}]*display:\s*none/, 'comments stay hidden offline');
    assert.ok(p.w.document.documentElement.classList.contains('ft-offline'));
    assert.deepStrictEqual(p.net, []);
  } finally { await closeLater(p); }
});

test('P1: an offline TV episode watch page settles the same way: no .skeleton-shimmer, Location filled, description skeleton hidden', async () => {
  const p = await watchPage('/watch.html?tv=tv1', [ROW({ id: 'tv1', kind: 'tvEpisode', title: 'TV Pilot', subtitle: 'TV Show', album: undefined, durationSec: 100, bytes: 5000, addedAt: 4 })]);
  try {
    const s = settled(p);
    assert.deepStrictEqual(s.shimmer, [], 'nothing keeps the shimmer');
    assert.ok(s.path && s.path.length > 0, 'Location is filled');
    assert.strictEqual(s.descSkelHidden, true);
  } finally { await closeLater(p); }
});

// ---- offline polish P2: the REAL FileTube.data.stickerSources on the real derived page ----
test('P2: the real stickerSources: custom -> brand/sticker then the FileTube mark, logo -> the mark; never favicon.svg or /api/me/sticker', async () => {
  const p = boot();
  try {
    const d = p.w.FileTube.data;
    assert.deepStrictEqual(Array.from(d.stickerSources('custom')), ['/brand/sticker', '/icons/icon-192.png']);
    assert.deepStrictEqual(Array.from(d.stickerSources('logo')), ['/icons/icon-192.png']);
    for (const k of ['custom', 'logo', 'anything']) for (const u of d.stickerSources(k)) assert.ok(!/favicon\.svg|\/api\/me\/sticker|brand\/logo-/.test(u), u);
  } finally { await closeLater(p); }
});
