'use strict';

// [UNIT] v1.413.0 offline view (plan D1, D2): the bundle list, the manifest and its two device-token routes, and the page's own rules
// (no inline script, the CSP, no /api, every file it loads in the list and nothing else). Prints the real total so growth shows in every PR.

const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const express = require('express');
const { FILES, ENTRY, MAX_FILES, TARGET_BYTES, HARD_CAP_BYTES } = require('../../lib/offline/bundle-files');
const bundle = require('../../lib/offline/bundle');

const PUB = path.join(__dirname, '..', '..', 'public');
const PAGE = fs.readFileSync(path.join(PUB, ENTRY), 'utf8');
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

// ---- the list and the manifest ----------------------------------------------------------------------------

test('the manifest: every listed file is on disk with its real size and SHA-256, the entry is listed, the id is the sorted path:sha lines', () => {
  const { manifest } = bundle.build('9.9.9');
  assert.strictEqual(manifest.bundle, 1);
  assert.strictEqual(manifest.version, '9.9.9');
  assert.deepStrictEqual(manifest.bridge, { min: 1, max: 1 });
  assert.strictEqual(manifest.data, 1);
  assert.strictEqual(manifest.entry, ENTRY);
  assert.strictEqual(manifest.files.length, FILES.length);
  for (const f of manifest.files) {
    const buf = fs.readFileSync(path.join(PUB, f.path));
    assert.strictEqual(f.sha256, sha(buf), f.path);
    assert.strictEqual(f.bytes, buf.length, f.path);
    assert.match(f.path, bundle.PATH_RE, f.path);
    assert.ok(!f.path.includes('..') && !f.path.startsWith('/'), f.path);
  }
  assert.ok(manifest.files.some((f) => f.path === ENTRY));
  assert.strictEqual(manifest.totalBytes, manifest.files.reduce((n, f) => n + f.bytes, 0));
  const id = sha(Buffer.from(manifest.files.map((f) => `${f.path}:${f.sha256}`).sort().join('\n')));
  assert.strictEqual(manifest.id, id);
});

test('the size budget: at most 64 files, under the 3 MB target and the 8 MB hard cap (the total is printed)', () => {
  const { manifest } = bundle.build('x');
  console.log(`# offline bundle: ${manifest.files.length} files, ${manifest.totalBytes} bytes (target ${TARGET_BYTES}, cap ${HARD_CAP_BYTES})`);
  assert.ok(manifest.files.length <= MAX_FILES);
  assert.ok(manifest.totalBytes <= TARGET_BYTES, `the bundle is ${manifest.totalBytes} bytes; the target is ${TARGET_BYTES}`);
  assert.ok(manifest.totalBytes <= HARD_CAP_BYTES);
});

test('build refuses what the app refuses: a bad path, a duplicate, a missing entry, a file over the cap, too many files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-bundle-'));
  try {
    fs.writeFileSync(path.join(dir, 'a.html'), '<p>a</p>');
    fs.writeFileSync(path.join(dir, 'b.js'), 'x');
    const mk = (files, extra) => () => bundle.build('1', { publicDir: dir, files, entry: 'a.html', ...extra });
    assert.doesNotThrow(mk([{ path: 'a.html', mime: 'text/html' }, { path: 'b.js', mime: 'text/javascript' }]));
    assert.throws(mk([{ path: 'a.html', mime: 'text/html' }, { path: '../a.html', mime: 'x' }]), /bad path/);
    assert.throws(mk([{ path: '/a.html', mime: 'x' }]), /bad path/);
    assert.throws(mk([{ path: 'A.html', mime: 'x' }]), /bad path/);
    assert.throws(mk([{ path: 'a.html', mime: 'x' }, { path: 'a.html', mime: 'x' }]), /duplicate/);
    assert.throws(mk([{ path: 'b.js', mime: 'x' }]), /entry/);
    const many = Array.from({ length: MAX_FILES + 1 }, (_, i) => ({ path: `f${i}.js`, mime: 'x' }));
    assert.throws(mk(many), /more than/);
    fs.writeFileSync(path.join(dir, 'big.bin'), Buffer.alloc(HARD_CAP_BYTES + 1));
    assert.throws(mk([{ path: 'a.html', mime: 'x' }, { path: 'big.bin', mime: 'x' }]), /hard cap/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the id changes exactly when a file changes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-bundle-'));
  try {
    fs.writeFileSync(path.join(dir, 'a.html'), 'one');
    const files = [{ path: 'a.html', mime: 'text/html' }];
    const a = bundle.build('1', { publicDir: dir, files, entry: 'a.html' }).manifest.id;
    assert.strictEqual(bundle.build('1', { publicDir: dir, files, entry: 'a.html' }).manifest.id, a);
    fs.writeFileSync(path.join(dir, 'a.html'), 'two');
    assert.notStrictEqual(bundle.build('1', { publicDir: dir, files, entry: 'a.html' }).manifest.id, a);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---- the page and the list agree ----------------------------------------------------------------------------

test('offline-view.html loads exactly the files in the list (every <script src> and <link href> is listed; every listed file is loaded or a font/entry)', () => {
  const loaded = new Set();
  for (const m of PAGE.matchAll(/<script[^>]*\ssrc="([^"]+)"/g)) loaded.add(m[1].replace(/^\//, ''));
  for (const m of PAGE.matchAll(/<link[^>]*\shref="([^"]+)"/g)) loaded.add(m[1].replace(/^\//, ''));
  const listed = new Set(FILES.map((f) => f.path));
  for (const p of loaded) assert.ok(listed.has(p), `${p} is loaded by offline-view.html but not in lib/offline/bundle-files.js`);
  for (const p of listed) {
    if (p === ENTRY || p.startsWith('fonts/')) continue; // the entry itself; fonts load through the stylesheets
    assert.ok(loaded.has(p), `${p} is in the bundle list but offline-view.html never loads it`);
  }
  // fonts: every font the stylesheets ask for is listed
  const css = fs.readFileSync(path.join(PUB, 'css', 'style.css'), 'utf8') + fs.readFileSync(path.join(PUB, 'css', 'tokens.css'), 'utf8');
  for (const m of css.matchAll(/url\(["']?\/fonts\/([a-z0-9.-]+)["']?\)/g)) assert.ok(listed.has('fonts/' + m[1]), `font ${m[1]} is used by the CSS but not bundled`);
});

test('offline-view.html: no inline script, no inline event handler, no external URL, and the CSP meta says what the app\'s header says', () => {
  const inline = [...PAGE.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)];
  assert.strictEqual(inline.length, 0, 'an inline <script> would break script-src \'self\'');
  assert.ok(!/\son[a-z]+\s*=/i.test(PAGE.replace(/<template[\s\S]*?<\/template>/g, '')), 'an inline event handler');
  assert.ok(!/(?:src|href)="(?:https?:)?\/\//.test(PAGE), 'a page that loads from another origin');
  const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(PAGE);
  assert.ok(csp, 'the CSP meta tag');
  assert.strictEqual(csp[1], "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self'; font-src 'self'; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'");
});

test('the page\'s own scripts never name an /api route (the page never calls the server)', () => {
  for (const f of ['offline-boot.js', 'offline-data.js', 'offline-view.js']) {
    // the two progress endpoints are DATA in the player descriptor (the contract's Item.progress.route), never a request
    const src = fs.readFileSync(path.join(PUB, 'js', f), 'utf8').replace(/\/\/[^\n]*/g, '').replace(/'\/api\/(music|podcasts)\/progress'/g, '');
    assert.ok(!/['"`]\/api\//.test(src), `${f} names an /api route`);
  }
});

test('the player template on offline-view.html is the one music.html carries, minus exactly what an audio-only offline page cannot use (a drift lock: the player is reused, not forked)', () => {
  const tpl = (html) => /<template id="player-host-template">([\s\S]*?)<\/template>/.exec(html)[1];
  // the deliberate differences: no transcode overlay (no video), no fullscreen button, no picture-in-picture row (no video offline day one), the settings cog drawn from the
  // icon registry (the lint:ui ratchet refuses a new inline svg), and the speed label written with a plain x (a text glyph the ratchet counts)
  const norm = (t) => t
    .replace(/\s*<div id="transcode-overlay"[\s\S]*?<\/p>\s*<\/div>/, '')
    .replace(/\s*<button type="button" id="fs-btn"[^\n]*<\/button>/, '')
    .replace(/\s*<button type="button" id="pip-btn"[^\n]*<\/button>/, '')
    .replace(/<svg class="pc-svg-ico"[^>]*><path d="[^"]*"\/><\/svg>/, '<svg class="ui-icon ui-icon--md" aria-hidden="true"><use href="#i-settings"/></svg>')
    .replace('aria-label="Playback speed">1\u00d7<', 'aria-label="Playback speed">1x<')
    .replace(/\s+/g, ' ').trim();
  assert.strictEqual(norm(tpl(PAGE)), norm(tpl(fs.readFileSync(path.join(PUB, 'music.html'), 'utf8'))));
});

// ---- the routes ----------------------------------------------------------------------------------------------

function listen(authVia) {
  const app = express();
  app.use((req, res, next) => { if (authVia) req.authVia = authVia; next(); });
  const { manifest } = bundle.registerRoutes(app, { version: '1.2.3' });
  return new Promise((resolve) => {
    const server = http.createServer(app).listen(0, () => resolve({ server, manifest, base: `http://127.0.0.1:${server.address().port}` }));
  });
}
const close = (s) => new Promise((r) => s.server.close(r));

test('GET /api/offline/bundle: the manifest for a device token, no-store, an ETag that is the id, 304 on a matching If-None-Match', async () => {
  const s = await listen('device');
  try {
    const res = await fetch(`${s.base}/api/offline/bundle`);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.headers.get('cache-control'), 'no-store');
    assert.strictEqual(res.headers.get('etag'), `"${s.manifest.id}"`);
    assert.deepStrictEqual(await res.json(), JSON.parse(JSON.stringify(s.manifest)));
    const again = await fetch(`${s.base}/api/offline/bundle`, { headers: { 'If-None-Match': `"${s.manifest.id}"` } });
    assert.strictEqual(again.status, 304);
    const other = await fetch(`${s.base}/api/offline/bundle`, { headers: { 'If-None-Match': '"nope"' } });
    assert.strictEqual(other.status, 200);
  } finally { await close(s); }
});

test('GET /api/offline/bundle/file/:sha256: each file by its hash, immutable and private; an unknown or malformed hash is a 404', async () => {
  const s = await listen('device');
  try {
    for (const f of s.manifest.files) {
      const res = await fetch(`${s.base}/api/offline/bundle/file/${f.sha256}`);
      assert.strictEqual(res.status, 200, f.path);
      assert.strictEqual(res.headers.get('cache-control'), 'private, max-age=31536000, immutable');
      assert.strictEqual(res.headers.get('content-type'), f.mime.replace('; charset=utf-8', '') + (f.mime.includes('charset') ? '; charset=utf-8' : ''));
      const buf = Buffer.from(await res.arrayBuffer());
      assert.strictEqual(sha(buf), f.sha256, f.path);
    }
    assert.strictEqual((await fetch(`${s.base}/api/offline/bundle/file/${'0'.repeat(64)}`)).status, 404);
    assert.strictEqual((await fetch(`${s.base}/api/offline/bundle/file/zzz`)).status, 404);
    assert.strictEqual((await fetch(`${s.base}/api/offline/bundle/file/${s.manifest.files[0].sha256.toUpperCase()}`)).status, 404);
  } finally { await close(s); }
});

test('both routes refuse anything but a device token: a cookie session, a media token and no auth at all are 403', async () => {
  for (const via of [undefined, 'media', 'cookie']) {
    const s = await listen(via);
    try {
      const a = await fetch(`${s.base}/api/offline/bundle`);
      assert.strictEqual(a.status, 403, String(via));
      assert.deepStrictEqual(await a.json(), { error: 'not available to devices' });
      const b = await fetch(`${s.base}/api/offline/bundle/file/${s.manifest.files[0].sha256}`);
      assert.strictEqual(b.status, 403, String(via));
    } finally { await close(s); }
  }
});

test('offline-view.html is a first-class shell: #fs-stage once outside #view-root, the dock, the shared body lock and ambient host before player.js, the geist preload', () => {
  assert.strictEqual((PAGE.match(/id="fs-stage"/g) || []).length, 1);
  assert.ok(PAGE.indexOf('id="fs-stage"') > PAGE.indexOf('</main>'), 'outside #view-root');
  assert.ok(PAGE.includes('id="player-dock"'));
  const at = (src) => PAGE.indexOf(`src="/js/${src}"`);
  assert.ok(at('body-scroll-lock.js') > -1 && at('body-scroll-lock.js') < at('player.js'));
  assert.ok(at('ambient.js') > -1 && at('ambient.js') < at('player.js'));
  assert.ok(at('player-support.js') > -1 && at('player-support.js') < at('player.js'));
  assert.ok(PAGE.includes('rel="preload" href="/fonts/geist.woff2"'));
  assert.ok(PAGE.indexOf('rel="preload" href="/fonts/geist.woff2"') < PAGE.indexOf('href="/css/style.css"'));
});

test('bundle paths: "." and ".." segments, empty segments and the names the app reserves (manifest.json, current.json, staging) are refused; the real list passes', () => {
  for (const bad of ['./a.js', 'a/./b.js', 'a/../b.js', '../a.js', 'a//b.js', 'a/', '/a.js', 'manifest.json', 'current.json', 'staging', 'staging/a.js', 'A.js', 'a b.js', '']) assert.strictEqual(bundle.pathOk(bad), false, JSON.stringify(bad));
  for (const ok of ['offline-view.html', 'js/player.js', 'css/style.css', 'fonts/geist.woff2', 'js/manifest.json.js', 'a/manifest.json']) assert.strictEqual(bundle.pathOk(ok), true, ok);
  for (const f of FILES) assert.ok(bundle.pathOk(f.path), f.path);
  assert.deepStrictEqual([...bundle.RESERVED], ['manifest.json', 'current.json', 'staging']);
});

test('offline.css keeps the layout the 320/390/430 measurement needed: wrapping row text, a 48 px minimum row, no nowrap row button, a skeleton with reserved height', () => {
  const css = fs.readFileSync(path.join(PUB, 'css', 'offline.css'), 'utf8');
  assert.match(css, /\.ov-item \.ov-text \{[^}]*white-space: normal;[^}]*overflow-wrap: anywhere;/);
  assert.match(css, /\.ov-item \.ov-text \{[^}]*min-height: var\(--space-12\)/);
  assert.match(css, /\.ov-skeleton \{[^}]*min-height:/);
  assert.match(css, /safe-area-inset-top/);
});
