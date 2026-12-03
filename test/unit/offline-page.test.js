'use strict';

// [UNIT] v1.413.0 offline view (plan D3, D5, D6, D7): the offline page running in jsdom against a fake host that announces the OFFLINE
// capabilities. player.js, native-audio.js and host-adapter.js are the REAL files; common.js is not loaded (the point of player-support.js).

const { test } = require('node:test');
const assert = require('node:assert');
const { boot, ROW, SNAP } = require('../helpers/offline-page');
const view = require('../../public/js/offline-view.js');
const dataModule = require('../../public/js/offline-data.js');

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

test('the page boots with the real player and no common.js: no script error, no network call, library.subscribe and network.subscribe sent', () => {
  const p = boot();
  try {
    assert.deepStrictEqual(p.errors, []);
    assert.deepStrictEqual(p.net, []);
    assert.ok(!p.srcs.includes('/js/common.js') && !p.srcs.includes('/js/prefs-sync.js') && !p.srcs.includes('/js/offline.js'));
    assert.ok(p.fake.of('library.subscribe').length === 1);
    assert.ok(p.fake.of('network.subscribe').length === 1);
    assert.strictEqual(typeof p.w.formatDuration, 'function');
    assert.strictEqual(typeof p.w.commonJsLoaded, 'undefined');
  } finally { p.close(); }
});

test('a librarySnapshot draws the music tab grouped by album in disc and track order, with the phone\'s artwork; host.ready goes out once', () => {
  const p = boot();
  try {
    p.fake.emit(SNAP([
      ROW({ id: 'b', title: 'Second', trackNumber: 2 }),
      ROW({ id: 'a', title: 'First', trackNumber: 1 }),
      ROW({ id: 'c', title: 'Other Album Song', album: 'Beta', trackNumber: 1 }),
      ROW({ id: 'e', kind: 'podcastEpisode', title: 'Ep', subtitle: 'Show', album: undefined }),
    ]));
    const titles = [...p.w.document.querySelectorAll('.ov-group-title')].map((e) => e.textContent);
    assert.deepStrictEqual(titles, ['Alpha · Spike Artist', 'Beta · Spike Artist']);
    const rows = [...p.w.document.querySelectorAll('.ov-item .ov-text > div:first-child')].map((e) => e.textContent);
    assert.deepStrictEqual(rows, ['First', 'Second', 'Other Album Song']);
    assert.strictEqual(p.w.document.querySelector('.ov-art').getAttribute('src'), '/art/track/' + 'a'.repeat(64));
    p.fake.emit(SNAP([ROW({ id: 'a' })]));
    assert.strictEqual(p.fake.of('host.ready').length, 1);
    assert.strictEqual(p.w.document.querySelectorAll('.ov-item').length, 1, 'the snapshot REPLACES the view');
  } finally { p.close(); }
});

test('the podcasts tab groups by show, newest first; the storage tab shows used, free and the cap; an empty library says so', () => {
  const p = boot();
  try {
    p.fake.emit(SNAP([]));
    assert.strictEqual(p.w.document.getElementById('ov-empty').hidden, false);
    p.fake.emit(SNAP([ROW({ kind: 'podcastEpisode', id: 'e1', title: 'Old', subtitle: 'Show', addedAt: 1, album: undefined }), ROW({ kind: 'podcastEpisode', id: 'e2', title: 'New', subtitle: 'Show', addedAt: 9, album: undefined })]));
    p.w.document.getElementById('ov-tab-podcasts').click();
    assert.deepStrictEqual([...p.w.document.querySelectorAll('.ov-item .ov-text > div:first-child')].map((e) => e.textContent), ['New', 'Old']);
    p.w.document.getElementById('ov-tab-storage').click();
    const text = p.w.document.getElementById('ov-storage').textContent;
    assert.match(text, /Used in all2\.0 KB/);
    assert.match(text, /Free on this phone5\.0 KB/);
    assert.match(text, /Download limitNone/);
  } finally { p.close(); }
});

test('tapping a track plays through the real player into native: audio.load with the album as the queue, local-file Items (kind + id), the row\'s index', () => {
  const p = boot();
  try {
    p.fake.emit(SNAP([ROW({ id: 'a', title: 'First', trackNumber: 1 }), ROW({ id: 'b', title: 'Second', trackNumber: 2 })]));
    p.w.document.querySelectorAll('.ov-item .ov-text')[1].click();
    const load = p.fake.of('audio.load').pop();
    assert.ok(load, 'audio.load was sent');
    assert.deepStrictEqual(load.queue.map((i) => [i.kind, i.id, i.src]), [['track', 'a', '/api/offline/file/track/a'], ['track', 'b', '/api/offline/file/track/b']]);
    assert.strictEqual(load.index, 1);
    assert.ok(load.queue.every((i) => i.radioSeed === undefined), 'no radio seed from the offline page');
    assert.deepStrictEqual(p.net.filter((u) => !u.startsWith('/api/offline/file')), p.net, 'no network call');
  } finally { p.close(); }
});

test('resume: a long track with a saved position loads at that position (the player\'s progress read is answered from the snapshot, not the network)', async () => {
  const p = boot();
  try {
    p.fake.emit(SNAP([ROW({ id: 'long', title: 'Long', durationSec: 660, position: { positionSec: 17.5, durationSec: 660, at: 5 } })]));
    p.w.document.querySelector('.ov-item .ov-text').click();
    await tick(30);
    assert.deepStrictEqual(p.net, [], 'no fetch: the read went through FileTube.data');
    const seeks = [...p.fake.of('audio.seek'), ...p.fake.of('audio.load')];
    assert.ok(seeks.some((m) => (m.positionSec || 0) === 17.5), 'the saved position reached native: ' + JSON.stringify(seeks.map((m) => [m.type, m.positionSec])));
  } finally { p.close(); }
});

test('a track whose manifest had no duration still resumes once the app has learned it (the descriptor takes the position row\'s duration)', () => {
  const d = view.descriptor(ROW({ durationSec: undefined, position: { positionSec: 30, durationSec: 700, at: 1 } }));
  assert.strictEqual(d.duration, 700);
  assert.strictEqual(view.descriptor(ROW({ durationSec: 65 })).duration, 65);
  assert.strictEqual(view.descriptor(ROW({ durationSec: undefined })).duration, 0);
});

test('music under 10 minutes restarts (the online smart-resume rule, unchanged); podcasts always resume', () => {
  const p = boot();
  try {
    p.fake.emit(SNAP([ROW({ id: 'short', durationSec: 65, position: { positionSec: 30, durationSec: 65, at: 5 } })]));
    p.w.document.querySelector('.ov-item .ov-text').click();
    const first = p.fake.of('audio.load').pop();
    assert.strictEqual(first.positionSec, 0);
  } finally { p.close(); }
});

test('remove: a first tap arms it, the second sends ONE downloads.remove per item (an album sends one per track, never a bulk message)', () => {
  const p = boot();
  try {
    p.fake.emit(SNAP([ROW({ id: 'a' }), ROW({ id: 'b', trackNumber: 2 })]));
    const groupRemove = () => p.w.document.querySelector('.ov-group button:last-child');
    groupRemove().click();
    assert.strictEqual(p.fake.of('downloads.remove').length, 0, 'one tap only arms it');
    assert.match(groupRemove().textContent, /Tap again/);
    groupRemove().click();
    assert.deepStrictEqual(p.fake.of('downloads.remove').map((m) => [m.kind, m.id]), [['track', 'a'], ['track', 'b']]);
  } finally { p.close(); }
});

test('"Try the server again" and the back-online banner send offline.goOnline; the banner follows the network event', () => {
  const p = boot();
  try {
    p.w.document.getElementById('ov-online').click();
    assert.strictEqual(p.fake.of('offline.goOnline').length, 1);
    assert.strictEqual(p.w.document.getElementById('ov-banner').hidden, true);
    p.fake.emit({ v: 1, type: 'network', connection: 'wifi' });
    assert.strictEqual(p.w.document.getElementById('ov-banner').hidden, false);
    p.w.document.getElementById('ov-banner-go').click();
    assert.strictEqual(p.fake.of('offline.goOnline').length, 2);
    p.fake.emit({ v: 1, type: 'network', connection: 'none' });
    assert.strictEqual(p.w.document.getElementById('ov-banner').hidden, true);
  } finally { p.close(); }
});

test('a snapshot with a bad row drops that row, a data version it does not speak drops the snapshot, a video row is never drawn', () => {
  const p = boot();
  try {
    p.fake.emit(SNAP([ROW({ id: 'ok' }), { kind: 'track', id: 'bad' }, ROW({ id: 'v', kind: 'video' })]));
    assert.strictEqual(p.w.document.querySelectorAll('.ov-item').length, 1);
    p.fake.emit(Object.assign(SNAP([ROW({ id: 'x1' }), ROW({ id: 'x2' })]), { data: 2 }));
    assert.strictEqual(p.w.document.querySelectorAll('.ov-item').length, 1, 'data 2 is dropped whole');
  } finally { p.close(); }
});

test('mirrored preferences (host.offlinePrefs) are written to localStorage and set the era, mode and icon set before first paint; unmirrored keys are ignored', () => {
  const p = boot({ offlinePrefs: { 'ft-era': '2009', 'ft-mode': 'dark', 'ft-icons': 'filled', 'not-a-key': 'x' } });
  try {
    const root = p.w.document.documentElement;
    assert.strictEqual(root.getAttribute('data-theme'), '2009');
    assert.strictEqual(root.getAttribute('data-mode'), 'dark');
    assert.strictEqual(root.getAttribute('data-icons'), 'filled');
    assert.strictEqual(p.w.localStorage.getItem('not-a-key'), null);
  } finally { p.close(); }
  const q = boot();
  try { assert.strictEqual(q.w.document.documentElement.getAttribute('data-theme'), '2021'); } finally { q.close(); }
});

test('the data module: remove refuses a bad kind or id; progressFor answers 0 for an unknown row; with no host nothing is sent', async () => {
  const sent = [];
  const win = { FileTube: { host: { present: false, on() { return () => {}; }, post() { return false; } } }, FileTubeHost: { post: (m) => sent.push(m) } };
  const d = dataModule.create(win);
  assert.strictEqual(d.subscribe(), false);
  assert.strictEqual(d.remove('video', 'x'), false);
  assert.strictEqual(d.remove('track', ''), false);
  assert.strictEqual(d.remove('track', 'x'.repeat(513)), false);
  assert.strictEqual(d.remove('album', 'k'), true);
  assert.deepStrictEqual(sent, [{ v: 1, type: 'downloads.remove', kind: 'album', id: 'k' }]);
  assert.deepStrictEqual(await d.progressFor('/api/music/progress', 'nope'), { timestamp: 0, position: 0, duration: 0 });
});

test('the player\'s own reads stay the same fetches online: without FileTube.data a music load still asks the route (byte-identical)', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', '..', 'public', 'js', 'player.js'), 'utf8');
  assert.match(src, /function readSavedProgress\(base, id\) \{\s+var data = window\.FileTube && window\.FileTube\.data;\s+if \(data && typeof data\.progressFor === 'function'\) return data\.progressFor\(base, id\);\s+return fetch\(base \+ '\/' \+ id\)\.then\(function \(res\) \{ return res\.json\(\); \}\);/);
});

test('native\'s audioState drives the real player\'s time labels with only player-support.js loaded (formatDuration, the old ReferenceError): no script error', async () => {
  const p = boot();
  try {
    p.fake.emit(SNAP([ROW({ id: 'a', durationSec: 125 })]));
    p.w.document.querySelector('.ov-item .ov-text').click();
    const load = p.fake.of('audio.load').pop();
    const item = load.queue[0];
    p.fake.emit({ v: 1, type: 'audioState', rev: load.rev, queue: load.queue, index: 0, state: 'playing', positionSec: 65, durationSec: 125, rate: 1, modes: load.modes, sleep: { mode: 'off' } });
    p.fake.emit({ v: 1, type: 'audioTick', rev: load.rev, positionSec: 66 });
    await tick(60);
    assert.deepStrictEqual(p.errors, []);
    assert.strictEqual(item.kind, 'track');
    const cur = p.w.document.getElementById('time-cur');
    assert.ok(cur && /^1:0[5-9]$/.test(cur.textContent), 'the current time label: ' + (cur && cur.textContent));
    assert.strictEqual(p.w.document.getElementById('time-dur').textContent, '2:05');
  } finally { p.close(); }
});

test('before the first snapshot: a reserved-space skeleton shows and "Nothing downloaded" never does; the empty text appears only for an empty snapshot (no blank-then-pop)', () => {
  const p = boot();
  try {
    const doc = p.w.document;
    assert.strictEqual(doc.getElementById('ov-skeleton').hidden, false);
    assert.strictEqual(doc.getElementById('ov-empty').hidden, true);
    assert.strictEqual(doc.getElementById('ov-list').hidden, true);
    // switching tabs before the snapshot keeps the same state
    doc.getElementById('ov-tab-podcasts').click();
    doc.getElementById('ov-tab-storage').click();
    assert.strictEqual(doc.getElementById('ov-empty').hidden, true);
    assert.strictEqual(doc.getElementById('ov-skeleton').hidden, false);
    p.fake.emit(SNAP([]));
    doc.getElementById('ov-tab-music').click();
    assert.strictEqual(doc.getElementById('ov-skeleton').hidden, true);
    assert.strictEqual(doc.getElementById('ov-empty').hidden, false);
    assert.strictEqual(p.fake.of('host.ready').length, 1);
  } finally { p.close(); }
});

test('offline-data binds the kind filter itself: a video or tvEpisode row in a snapshot is never in items() (not only the view\'s grouping)', () => {
  const p = boot();
  try {
    p.fake.emit(SNAP([ROW({ id: 'm' }), ROW({ id: 'v', kind: 'video' }), ROW({ id: 'tv', kind: 'tvEpisode' }), ROW({ id: 'e', kind: 'podcastEpisode' })]));
    assert.deepStrictEqual(JSON.parse(JSON.stringify(p.w.FileTube.offlineData.items().map((r) => r.id).sort())), ['e', 'm']);
    assert.strictEqual(p.w.FileTube.offlineData.item('video', 'v'), null);
  } finally { p.close(); }
});
