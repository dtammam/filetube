'use strict';

// [UNIT] Offline view, full (plan 2026-12-03-offline-view-full E7, ruling 2): the offline CHROME on the derived page. (a) css/offline.css:
// every rule is scoped to html.ft-offline (an online page never loads it, and nothing here can leak), carries no !important and no raw
// colour, and every id / class its hide list names still exists in the shells or the modules (a renamed control must not quietly come
// back); (b) offline-view.js in jsdom: the strip, the logo, the Storage sheet with its two-tap Remove, the home refresh on a changed
// snapshot. The layout numbers (320, 390, 430, light and dark) are measured in a real browser, not here.
// (Named offline-chrome, not offline-ui: test/unit/offline-ui.test.js already exists and covers the online offline.js module.)

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { boot, ROW, SNAP, PUB } = require('../helpers/offline-page');

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
async function closeLater(p) { await tick(350); p.close(); }
const CSS = fs.readFileSync(path.join(PUB, 'css', 'offline.css'), 'utf8');
const rules = [...CSS.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selectors: m[1].split(',').map((s) => s.trim()), body: m[2].trim() }));

test('offline.css: every selector is scoped to html.ft-offline; no !important, no raw colour literal', () => {
  assert.ok(rules.length > 10);
  for (const r of rules) for (const s of r.selectors) assert.match(s, /^(html)?\.ft-offline[\s.#:]|^html\.ft-offline\b/, 'unscoped selector: ' + s);
  assert.ok(!/!important/.test(CSS.replace(/\/\*[\s\S]*?\*\//g, '')), 'no !important (the display-ownership census forbids it)');
  assert.ok(!/#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(CSS.replace(/\/\*[\s\S]*?\*\//g, '')), 'tokens only');
});

test('offline.css: the hide list (ruling 2) names the server-only controls, and every id and class it names still exists in the shells or the modules', () => {
  const hide = rules.filter((r) => /^display:\s*none;?$/.test(r.body));
  const selectors = hide.flatMap((r) => r.selectors);
  for (const must of ['.menu-toggle', '.header-search', '#select-mode-btn', '#rescan-library-btn', '.sidebar', '.watch-action-bar', '#subscribe-btn-mock', '.comments-section', '#queue-upnext-box', '#music-scan-btn', '#podcasts-add-btn', '#podcasts-check-btn', '.card-kebab']) {
    assert.ok(selectors.some((s) => s.includes(must)), 'the hide list lacks ' + must);
  }
  assert.ok(selectors.some((s) => /\.header-right > :not\(\.modern-view-toggle\):not\(\.modern-sort\)/.test(s)), 'the header keeps only the view toggle and the sort');
  assert.ok(selectors.some((s) => /\.bottom-nav > :not\(\[data-nav="home"\]\)/.test(s)), 'the bottom bar keeps Home only');
  const hay = [...fs.readdirSync(PUB).filter((f) => f.endsWith('.html')).map((f) => path.join(PUB, f)), ...fs.readdirSync(path.join(PUB, 'js')).filter((f) => f.endsWith('.js')).map((f) => path.join(PUB, 'js', f))]
    .map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  const names = new Set();
  for (const s of selectors) {
    for (const m of s.replace(/\[[^\]]*\]/g, '').matchAll(/([#.])([A-Za-z][\w-]*)/g)) if (m[2] !== 'ft-offline') names.add(m[2]);
  }
  for (const n of names) assert.ok(hay.includes(n), 'the hide list names "' + n + '", which no shell or module has any more');
});

test('the strip and the banner are built into #main-content, before #view-root (the router swaps only #view-root, so they survive navigation); no inline style, no inline handler', async () => {
  const p = boot();
  try {
    const main = p.w.document.getElementById('main-content');
    const kids = [...main.children].map((c) => c.id);
    assert.deepStrictEqual(kids.slice(0, 3), ['ov-strip', 'ov-banner', 'view-root']);
    assert.ok(![...p.w.document.querySelectorAll('#ov-strip, #ov-strip *, #ov-banner, #ov-banner *')].some((e) => e.hasAttribute('style') || e.hasAttribute('onclick')));
    assert.ok([...p.w.document.querySelectorAll('#ov-strip button, #ov-banner button')].every((b) => b.classList.contains('ui-btn') && b.type === 'button'));
  } finally { await closeLater(p); }
});

test('the logo: an <img> from brand/logo-<mode> replaces the text wordmark once it LOADS; a missing logo (error) leaves the text; dark mode asks for the dark one', async () => {
  const p = boot({ offlinePrefs: { 'ft-mode': 'light' } });
  try {
    const doc = p.w.document;
    const logo = doc.querySelector('header .logo');
    assert.match(logo.textContent, /FileTube/);
    // the img exists only in memory until it loads: find it through the constructor spy-free route, the page's src for the mode
    assert.strictEqual(p.w.FileTube.offlineView !== undefined, true);
    await tick(50);
    assert.ok(!logo.querySelector('img.logo-img'), 'nothing swaps before the image loads (a 404 never leaves a broken-image glyph)');
  } finally { await closeLater(p); }
  // the swap itself, with the Image the page creates intercepted
  const q = boot({ offlinePrefs: { 'ft-mode': 'dark' } });
  try {
    const doc = q.w.document;
    const made = [];
    const orig = doc.createElement.bind(doc);
    doc.createElement = (t) => { const e = orig(t); if (String(t).toLowerCase() === 'img') made.push(e); return e; };
    const mode = () => (doc.documentElement.getAttribute('data-mode') === 'dark' ? 'dark' : 'light');
    const logoImgs = () => made.filter((e) => e.className === 'logo-img');
    // flip the mode: the page's observer asks for the logo of the mode that is current once the page has settled
    doc.documentElement.setAttribute('data-mode', 'light');
    await tick(80);
    const img = logoImgs().pop();
    assert.ok(img, 'a logo image was requested');
    assert.strictEqual(img.getAttribute('src'), '/brand/logo-' + mode());
    img.dispatchEvent(new q.w.Event('error'));
    assert.ok(!doc.querySelector('header .logo img'), 'error: the text wordmark stays');
    img.dispatchEvent(new q.w.Event('load'));
    assert.ok(doc.querySelector('header .logo img.logo-img'), 'load: the image replaces the text');
    assert.ok(doc.documentElement.classList.contains('ft-custom-logo'));
    const other = mode() === 'dark' ? 'light' : 'dark';
    doc.documentElement.setAttribute('data-mode', other);
    await tick(80);
    assert.strictEqual(logoImgs().pop().getAttribute('src'), '/brand/logo-' + mode());
    assert.deepStrictEqual(q.net, [], 'the logo is an <img> from the bundle, never a fetch');
  } finally { await closeLater(q); }
});

const BY_KIND = { track: 5000, podcastEpisode: 2000, video: 27000, tvEpisode: 27000 };
const FOUR = () => [
  ROW({ id: 't1', title: 'Song', bytes: 5000, addedAt: 1 }),
  ROW({ id: 'e1', kind: 'podcastEpisode', title: 'Episode', subtitle: 'Show', album: undefined, bytes: 2000, addedAt: 2 }),
  ROW({ id: 'v1', kind: 'video', title: 'Video', subtitle: 'Channel', album: undefined, bytes: 27000, addedAt: 3 }),
  ROW({ id: 'tv1', kind: 'tvEpisode', title: 'TV Pilot', subtitle: 'TV Show', album: undefined, bytes: 27000, addedAt: 4 }),
];

test('the Storage sheet: used per kind, in all, free, the cap, and one row per item newest first', async () => {
  const p = boot();
  try {
    p.fake.emit(SNAP(FOUR(), { usedBytes: 61000, capBytes: 2e9, freeBytes: 5e9, byKind: BY_KIND }));
    await tick(300);
    const doc = p.w.document;
    doc.getElementById('ov-storage-btn').click();
    await tick(100);
    const sheet = doc.querySelector('.ui-sheet');
    assert.ok(sheet && /Storage/.test(sheet.textContent));
    const text = doc.getElementById('ov-storage').textContent;
    assert.match(text, /Downloaded videos27 KB/);
    assert.match(text, /Downloaded TV27 KB/);
    assert.match(text, /Downloaded music5\.0 KB/);
    assert.match(text, /Downloaded podcasts2\.0 KB/);
    assert.match(text, /Used in all61 KB/);
    assert.match(text, /Free on this phone5\.0 GB/);
    assert.match(text, /Download limit2\.0 GB/);
    assert.deepStrictEqual([...doc.querySelectorAll('.ov-item__title')].map((e) => e.textContent), ['TV Pilot', 'Video', 'Episode', 'Song']);
    // a new snapshot refreshes the open sheet's numbers
    p.fake.emit(SNAP([ROW({ id: 't1', title: 'Song', bytes: 5000 })], { usedBytes: 5000, capBytes: null, freeBytes: 5e9, byKind: { track: 5000, podcastEpisode: 0, video: 0, tvEpisode: 0 } }));
    await tick(100);
    assert.match(doc.getElementById('ov-storage').textContent, /Used in all5\.0 KB/);
    assert.match(doc.getElementById('ov-storage').textContent, /Download limitNone/);
    assert.strictEqual(doc.querySelectorAll('.ov-item').length, 1);
  } finally { await closeLater(p); }
});

test('Storage remove: the first tap only arms the button, the second sends ONE downloads.remove for that item (never a bulk message)', async () => {
  const p = boot();
  try {
    p.fake.emit(SNAP(FOUR()));
    await tick(300);
    const doc = p.w.document;
    doc.getElementById('ov-storage-btn').click();
    await tick(100);
    const btn = (key) => doc.querySelector('.ov-remove[data-key="' + key + '"]');
    btn('track:t1').click();
    assert.strictEqual(p.fake.of('downloads.remove').length, 0, 'one tap only arms it');
    assert.match(btn('track:t1').textContent, /Tap again to remove/);
    // arming another item moves the arm (no two buttons armed)
    btn('podcastEpisode:e1').click();
    assert.match(btn('track:t1').textContent, /^Remove$/);
    btn('podcastEpisode:e1').click();
    assert.deepStrictEqual(p.fake.of('downloads.remove').map((m) => [m.kind, m.id]), [['podcastEpisode', 'e1']]);
  } finally { await closeLater(p); }
});

test('Storage remove for a video and a TV episode sends downloads.remove', async () => {
  const p = boot();
  try {
    p.fake.emit(SNAP(FOUR()));
    await tick(300);
    const doc = p.w.document;
    doc.getElementById('ov-storage-btn').click();
    await tick(100);
    for (const key of ['video:v1', 'tvEpisode:tv1']) { const b = doc.querySelector('.ov-remove[data-key="' + key + '"]'); b.click(); doc.querySelector('.ov-remove[data-key="' + key + '"]').click(); }
    assert.deepStrictEqual(p.fake.of('downloads.remove').map((m) => [m.kind, m.id]), [['video', 'v1'], ['tvEpisode', 'tv1']]);
  } finally { await closeLater(p); }
});

test('a snapshot that changes the SET of rows redraws the home grid once (debounced); a position-only snapshot and the first snapshot do not', async () => {
  const p = boot();
  try {
    let calls = 0;
    p.fake.emit(SNAP([ROW({ id: 'a' }), ROW({ id: 'b', trackNumber: 2 })]));
    await tick(400);
    assert.strictEqual(typeof p.w.__filetubeRefreshLibrary, 'function', 'the real home exposes its refresh hook');
    p.w.__filetubeRefreshLibrary = () => { calls++; }; // after the home's init has set its own
    assert.strictEqual(calls, 0, 'the first snapshot is what the first load already waited for');
    p.fake.emit(SNAP([ROW({ id: 'a', position: { positionSec: 5, durationSec: 60, at: 1 } }), ROW({ id: 'b', trackNumber: 2 })]));
    await tick(400);
    assert.strictEqual(calls, 0, 'a position tick changes no row');
    p.fake.emit(SNAP([ROW({ id: 'a' })]));
    p.fake.emit(SNAP([ROW({ id: 'a' }), ROW({ id: 'c', trackNumber: 3 })]));
    await tick(400);
    assert.strictEqual(calls, 1, 'two quick changes redraw once');
  } finally { await closeLater(p); }
});

test('offline-view.js sends no /api call of its own and the page leaves no script error across a library change and a Storage open', async () => {
  const p = boot();
  try {
    p.fake.emit(SNAP(FOUR()));
    await tick(300);
    p.w.document.getElementById('ov-storage-btn').click();
    await tick(100);
    p.fake.emit(SNAP([ROW({ id: 't1' })]));
    await tick(500);
    assert.deepStrictEqual(p.net, []);
    assert.deepStrictEqual(p.errors, []);
  } finally { await closeLater(p); }
});

test('the back-online banner (R2): with serverState only serverState drives it; without it (an older app) network does, and other counts as offline', async () => {
  const withCap = boot({ capabilities: ['network', 'battery', 'nativeAudio', 'offlineLibrary', 'serverState'] });
  try {
    const b = () => withCap.w.document.getElementById('ov-banner').hidden;
    assert.strictEqual(b(), true, 'starts hidden');
    withCap.fake.emit({ v: 1, type: 'network', connection: 'wifi' });
    assert.strictEqual(b(), true, 'a path change alone never shows it');
    withCap.fake.emit({ v: 1, type: 'serverState', reachable: true });
    assert.strictEqual(b(), false, 'reachable true shows it');
    withCap.fake.emit({ v: 1, type: 'network', connection: 'none' });
    assert.strictEqual(b(), false, 'a network event does not hide it either');
    withCap.fake.emit({ v: 1, type: 'serverState', reachable: false });
    assert.strictEqual(b(), true, 'reachable false hides it');
  } finally { await closeLater(withCap); }
  const old = boot();
  try {
    const b = () => old.w.document.getElementById('ov-banner').hidden;
    old.fake.emit({ v: 1, type: 'network', connection: 'other' });
    assert.strictEqual(b(), true, 'other keeps it hidden');
    old.fake.emit({ v: 1, type: 'network', connection: 'none' });
    assert.strictEqual(b(), true);
    old.fake.emit({ v: 1, type: 'network', connection: 'wifi' });
    assert.strictEqual(b(), false, 'wifi shows it');
    old.fake.emit({ v: 1, type: 'network', connection: 'other' });
    assert.strictEqual(b(), true, 'other hides it again');
    old.fake.emit({ v: 1, type: 'network', connection: 'cellular' });
    assert.strictEqual(b(), false, 'cellular shows it');
    old.fake.emit({ v: 1, type: 'network', connection: 'none' });
    old.fake.emit({ v: 1, type: 'network', connection: 'wired' });
    assert.strictEqual(b(), false, 'wired shows it');
    old.fake.emit({ v: 1, type: 'network', connection: 'other' });
    old.fake.emit({ v: 1, type: 'serverState', reachable: true });
    assert.strictEqual(b(), true, 'without the capability serverState is ignored here');
  } finally { await closeLater(old); }
});
