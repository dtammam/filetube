'use strict';

// [E2] The online surface stays byte-identical: the offline data seam and the page's fetch (offline-data.js, offline-fetch.js) exist only on the
// offline page. This census binds that three ways: (1) no online shell loads the offline files (or the derived shells / lifted inline scripts);
// (2) the FileTube.data read sites in the shared modules are an exact list, so a new read is a reviewed change; (3) offline-fetch.js never calls
// the real network fetch, for a listed route, an unknown route, a shell, a write or a foreign URL (a recorder stands where the real fetch was,
// and the mutation test below shows the recorder would catch a call).

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const PUB = path.join(__dirname, '..', '..', 'public');
// line comments dropped: a comment naming the seam is not a read of it
const code = (s) => s.replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/ .*$/gm, '');
const OFFLINE_ENTRY = 'offline-view.html';
const OFFLINE_FILES = ['offline-data.js', 'offline-fetch.js', 'offline-shells.js', 'offline-inline/'];

test('no online shell loads the offline data seam, the offline fetch, the derived shells or the lifted inline scripts', () => {
  const shells = fs.readdirSync(PUB).filter((f) => f.endsWith('.html') && f !== OFFLINE_ENTRY);
  assert.ok(shells.length >= 10, 'the census sees the online shells');
  for (const f of shells) {
    const html = fs.readFileSync(path.join(PUB, f), 'utf8');
    for (const name of OFFLINE_FILES) assert.ok(!html.includes(name), `${f} must not reference ${name}`);
  }
  // and no JS module outside the offline files loads them by name either (a loader or a lazy-load list)
  for (const f of fs.readdirSync(path.join(PUB, 'js')).filter((n) => n.endsWith('.js') && !/^offline-/.test(n))) {
    const src = code(fs.readFileSync(path.join(PUB, 'js', f), 'utf8'));
    for (const name of ['offline-data.js', 'offline-fetch.js', 'offline-shells.js']) assert.ok(!src.includes(name), `js/${f} must not load ${name}`);
  }
});

// skin-surface.js: 1 (offline polish P2): the Pocket sticker reads FileTube.data.stickerSources so the offline image is a bundle path, never /api/me/sticker or /favicon.svg
test('the FileTube.data read sites in the shared modules are exactly these (a new read is a reviewed change)', () => {
  const found = {};
  for (const f of fs.readdirSync(path.join(PUB, 'js')).filter((n) => n.endsWith('.js') && !/^offline-/.test(n))) {
    const src = code(fs.readFileSync(path.join(PUB, 'js', f), 'utf8'));
    const n = (src.match(/FileTube\.data\b/g) || []).length;
    if (n) found[f] = n;
  }
  assert.deepStrictEqual(found, { 'native-audio.js': 2, 'player.js': 1, 'skin-surface.js': 1 });
});

// ---- never the real fetch ----
function pageWith(realFetch) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/offline-view.html', runScripts: 'outside-only' });
  const w = dom.window;
  w.fetch = realFetch;
  w.Response = Response;
  w.__OFFLINE_SHELLS = { '/': '<html></html>', '/music': '<html></html>', '/podcasts': '<html></html>', '/watch.html': '<html></html>' };
  w.eval(fs.readFileSync(path.join(PUB, 'js', 'offline-fetch.js'), 'utf8'));
  return w;
}
const PROBES = [
  ['GET', '/api/config'], ['GET', '/api/home?view=grid&filter=all'], ['GET', '/api/music/albums'], ['GET', '/api/music/radio?seed=track:x'], ['GET', '/api/videos/zzz'],
  ['GET', '/api/tv/nope'], ['GET', '/api/progress/zzz'], ['GET', '/api/podcasts/shows'],
  ['GET', '/'], ['GET', '/music?play=x'], ['HEAD', '/watch.html?v=1'], ['GET', '/podcasts'],
  ['GET', '/api/books/config'], ['HEAD', '/logo'], ['GET', '/js/music.js'], ['GET', '/api/queue'],
  ['GET', '/api/never-heard-of-it'], ['GET', '/some/unknown/shell.html'], ['GET', 'https://example.com/api/config'], ['GET', '//example.com/x'],
  ['POST', '/api/music/resume'], ['POST', '/api/videos/abc123abc123abc/view'], ['DELETE', '/api/videos/zzz'], ['PUT', '/api/settings'],
];

async function runProbes(w) {
  const results = [];
  for (const [method, url] of PROBES) {
    try { const r = await w.fetch(url, { method }); results.push([method, url, r.status]); } catch (e) { results.push([method, url, 'rejected:' + e.name]); }
  }
  return results;
}

test('offline-fetch.js replaces window.fetch and never calls the real one (listed, dead, unknown, shell, write, foreign)', async () => {
  const calls = [];
  const w = pageWith((u) => { calls.push(String(u)); return Promise.resolve(new Response('real network')); });
  const real = w.fetch;
  assert.ok(w.FileTube.offlineFetch, 'installed');
  const results = await runProbes(w);
  assert.deepStrictEqual(calls, [], 'the real fetch was never called');
  const by = Object.fromEntries(results.map(([m, u, s]) => [m + ' ' + u, s]));
  assert.strictEqual(by['GET /api/config'], 200);
  assert.strictEqual(by['GET /'], 200);
  assert.strictEqual(by['GET /api/books/config'], 404, 'a known-dead probe is a silent 404');
  assert.strictEqual(by['GET /api/never-heard-of-it'], 'rejected:TypeError', 'an unlisted read is rejected like the CSP would');
  assert.strictEqual(by['POST /api/music/resume'], 'rejected:TypeError', 'a write is refused');
  assert.strictEqual(by['GET https://example.com/api/config'], 'rejected:TypeError', 'a foreign origin is refused');
  assert.ok(real !== undefined);
});

test('the known-dead list is silent (no log) and any other unlisted read is logged once per route', async () => {
  const w = pageWith(() => { throw new Error('real fetch'); });
  const f = w.FileTube.offlineFetch;
  for (const [m, u] of PROBES.slice(12, 16)) await w.fetch(u, { method: m });
  assert.strictEqual(f.unlisted().length, 0, 'dead probes log nothing');
  assert.strictEqual(f.DEAD.length, 20, 'the 20 dead probes M1 measured');
  for (let i = 0; i < 3; i++) await w.fetch('/api/never-heard-of-it').catch(() => {});
  await w.fetch('/api/never-heard-of-it/abcdef0123456789').catch(() => {});
  await w.fetch('/api/never-heard-of-it/0123456789abcdef').catch(() => {});
  const log = f.unlisted();
  assert.strictEqual(log.length, 2, 'once per route (ids normalized): ' + JSON.stringify(log));
  const stored = JSON.parse(w.localStorage.getItem('ft-boot-errors'));
  assert.strictEqual(stored.length, 2, 'and once in the boot-error recorder store');
});

test('mutation check: a responder that falls back to the real fetch is caught by this census', async () => {
  const src = fs.readFileSync(path.join(PUB, 'js', 'offline-fetch.js'), 'utf8');
  // the mutant: an unlisted read goes to the page's original fetch instead of being rejected
  const mutated = src.replace("return reject(method, path, 'unlisted');", "return win.__realFetch(input, init);");
  assert.notStrictEqual(mutated, src, 'the mutation applied');
  const calls = [];
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/offline-view.html', runScripts: 'outside-only' });
  const w = dom.window;
  w.__realFetch = (u) => { calls.push(String(u)); return Promise.resolve(new Response('real network')); };
  w.Response = Response;
  w.eval(mutated);
  await w.fetch('/api/never-heard-of-it').catch(() => {});
  assert.deepStrictEqual(calls, ['/api/never-heard-of-it'], 'the recorder sees the mutant call, so it would fail the real check');
});

test('the source holds no reference to the real fetch (it is not captured, wrapped or called)', () => {
  const src = fs.readFileSync(path.join(PUB, 'js', 'offline-fetch.js'), 'utf8').replace(/\/\/[^\n]*/g, '');
  assert.ok(!/\bfetch\s*\(/.test(src.replace(/root\.fetch = function/, '')), 'no fetch( call');
  assert.ok(!/(?:win|window|root|self|globalThis)\.fetch\b(?!\s*=)/.test(src), 'window.fetch is only ever assigned');
  assert.ok(!/XMLHttpRequest|sendBeacon|EventSource|WebSocket/.test(src), 'no other transport');
});
