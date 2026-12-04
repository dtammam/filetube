'use strict';

// [UNIT] v1.413.0 offline view (plan D1, D2) and the full offline view (2026-12-03 plan E1, E6): the bundle list, the manifest and its two device-token
// routes, the logo entries (present, absent, changed, served by hash), and the page's own rules (no inline script, the CSP, no /api, every file the
// derived shells load in the list and nothing else). Prints the real total so growth shows in every PR.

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
const shellBuild = require('../../scripts/build-offline-shell');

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

test('the size budget: at most 64 files, under the 7 MiB target and the 16 MiB hard cap, logos included (the total is printed)', () => {
  assert.strictEqual(TARGET_BYTES, 7 * 1024 * 1024);
  assert.strictEqual(HARD_CAP_BYTES, 16 * 1024 * 1024);
  const { manifest } = bundle.createBundle('x')();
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

test('the derived shells load exactly the files in the list (every <script src>, <link href> and stylesheet url() is listed; every listed file is loaded, lazy-loaded or the entry)', () => {
  const loaded = new Set(['js/tv.js', 'icons/icon-192.png']); // tv.js: common.js VIEW_SCRIPT_SRC, the one view script no shell names; icon-192.png: the default Pocket sticker (FileTube.data.stickerSources), an <img> set by script
  for (const html of Object.values(shellBuild.build().shells)) {
    for (const m of html.matchAll(/<script[^>]*\ssrc="([^"]+)"/g)) loaded.add(m[1].replace(/^\//, ''));
    for (const m of html.matchAll(/<link[^>]*\shref="([^"]+)"/g)) loaded.add(m[1].replace(/^\//, ''));
  }
  const listed = new Set(FILES.map((f) => f.path));
  // fonts and skin photos load through the stylesheets' url(); the mask icons (assets/icons/*.svg) are SVG and deliberately not bundled
  for (const p of [...loaded].filter((x) => x.endsWith('.css'))) {
    const css = fs.readFileSync(path.join(PUB, p), 'utf8');
    for (const m of css.matchAll(/url\(["']?([^)"']+)["']?\)/g)) {
      const u = m[1];
      if (u.startsWith('data:') || u.startsWith('#') || u.includes('assets/icons/')) continue;
      const file = u.startsWith('/') ? u.slice(1) : path.posix.join(path.posix.dirname(p), u);
      loaded.add(file);
    }
  }
  for (const p of loaded) assert.ok(listed.has(p), `${p} is loaded by the offline shells but not in lib/offline/bundle-files.js`);
  for (const p of listed) {
    if (p === ENTRY) continue;
    assert.ok(loaded.has(p), `${p} is in the bundle list but no offline shell loads it`);
  }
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

// ---- the routes ----------------------------------------------------------------------------------------------

function listen(authVia, opts = {}) {
  const app = express();
  app.use((req, res, next) => { if (authVia) req.authVia = authVia; next(); });
  const { manifest } = bundle.registerRoutes(app, { version: '1.2.3', ...opts });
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
      assert.strictEqual(res.headers.get('content-type'), f.mime);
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

test('offline-view.html is a first-class shell: #fs-stage once, the dock, the shared body lock and ambient host before player.js, the geist preload, boot first in the head', () => {
  const head = PAGE.slice(PAGE.indexOf('<head>'), PAGE.indexOf('</head>'));
  const headScripts = head.match(/<script src="[^"]+"><\/script>/g);
  assert.match(headScripts[0], /offline-inline\/index-1\.js/, 'the lifted boot error recorder is the first script in <head> (boot errors are recorded from the first moment)');
  assert.strictEqual(headScripts[1], '<script src="/js/offline-boot.js"></script>', 'offline-boot.js is the second script in <head>, right after the recorder, before anything reads localStorage or the URL');
  assert.ok(head.indexOf('Content-Security-Policy') < head.indexOf('<script'), 'the CSP meta precedes every script');
  assert.strictEqual((PAGE.match(/id="fs-stage"/g) || []).length, 1);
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

test('offline.css (derived real home): every rule is scoped to html.ft-offline, the server-only controls are display:none without !important, the strip and Storage sheet keep their sizing', () => {
  const css = fs.readFileSync(path.join(PUB, 'css', 'offline.css'), 'utf8');
  const body = css.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/!important/.test(body), 'no !important (the display-ownership census forbids it)');
  for (const sel of body.replace(/\{[^}]*\}/g, '|').split('|').map((x) => x.trim()).filter(Boolean).join(',').split(',').map((x) => x.trim()).filter(Boolean)) {
    assert.ok(/^html\.ft-offline\b|^\.ft-offline\b/.test(sel), 'unscoped selector: ' + sel);
  }
  const hidden = body.match(/([^{}]+)\{\s*display:\s*none;\s*\}/g).join(',');
  for (const s of ['header .header-search', '.card-kebab', '.sidebar', '.watch-action-bar', '.comments-section', '#subscribe-btn-mock', '#music-scan-btn', '.bottom-nav > :not([data-nav="home"])']) assert.ok(hidden.includes(s), 'server-only control not hidden: ' + s);
  assert.match(body, /\.ft-offline \.ov-banner\[hidden\] \{ display: none; \}/, 'the banner honours [hidden] against its own display:flex');
  assert.match(body, /\.ft-offline \.ov-strip \{[^}]*display: flex;[^}]*flex-wrap: wrap;/, 'the strip wraps at 320');
  assert.match(body, /\.ft-offline \.ov-storage \{[^}]*display: grid;[^}]*padding:/);
  assert.match(body, /\.ft-offline \.ov-item \{[^}]*min-width: 0;/);
  assert.match(body, /\.ft-offline \.ov-item__text \{[^}]*flex: 1;[^}]*min-width: 0;/);
  assert.match(body, /\.ft-offline \.ov-item__title \{[^}]*overflow-wrap: anywhere;/);
  assert.match(body, /\.ft-offline \.ov-remove \{[^}]*flex: none;/);
});

// ---- the logo (plan E6) --------------------------------------------------------------------------------------

const PNG = (n) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(n, 7)]);
const WEBP = (n) => Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(n, 3)]);
const logoEntries = (m) => m.files.filter((f) => f.path.startsWith('brand/'));

function logoRig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-logo-'));
  const uploads = { light: null, dark: null };
  const put = (variant, buf, mime) => { const p = path.join(dir, `up-${variant}.bin`); fs.writeFileSync(p, buf); uploads[variant] = { path: p, mime }; return p; };
  return { dir, put, uploads, logo: { uploaded: (v) => uploads[v] }, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('logo: no upload rides the shipped banners as brand/logo-light and brand/logo-dark (the bytes GET /logo serves), image/png', () => {
  const m = bundle.createBundle('1')().manifest;
  const logos = logoEntries(m);
  assert.deepStrictEqual(logos.map((f) => f.path).sort(), ['brand/logo-dark', 'brand/logo-light']);
  for (const f of logos) {
    assert.strictEqual(f.mime, 'image/png');
    const src = f.path.endsWith('dark') ? 'filetube-banner-white.png' : 'filetube-banner-black.png';
    assert.strictEqual(f.sha256, sha(fs.readFileSync(path.join(PUB, 'assets', 'brand', src))), f.path);
    assert.ok(bundle.pathOk(f.path));
  }
  assert.strictEqual(m.totalBytes, m.files.reduce((n, f) => n + f.bytes, 0));
});

test('logo: an upload replaces the banner for its variant, the other variant falls back to it (as GET /logo does), and the stored mime is kept', () => {
  const rig = logoRig();
  try {
    const bytes = WEBP(300);
    rig.put('light', bytes, 'image/webp');
    const m = bundle.createBundle('1', { logo: rig.logo })().manifest;
    const by = Object.fromEntries(logoEntries(m).map((f) => [f.path, f]));
    assert.strictEqual(by['brand/logo-light'].sha256, sha(bytes));
    assert.strictEqual(by['brand/logo-light'].mime, 'image/webp');
    assert.strictEqual(by['brand/logo-dark'].sha256, sha(bytes), 'light-only upload is used for dark too');
    // a dark upload wins for dark
    const dark = PNG(500);
    rig.put('dark', dark, 'image/png');
    const m2 = bundle.createBundle('1', { logo: rig.logo })().manifest;
    const by2 = Object.fromEntries(logoEntries(m2).map((f) => [f.path, f]));
    assert.strictEqual(by2['brand/logo-dark'].sha256, sha(dark));
    assert.strictEqual(by2['brand/logo-light'].sha256, sha(bytes));
  } finally { rig.done(); }
});

test('logo: a file swapped for an oversize one between the stat and the read is skipped (the cap is checked on the bytes read)', () => {
  const rig = logoRig();
  const realRead = fs.readFileSync;
  try {
    const small = rig.put('light', PNG(100), 'image/png');
    fs.readFileSync = function (f, ...rest) { return f === small ? PNG(bundle.LOGO_MAX_BYTES + 10) : realRead.call(this, f, ...rest); };
    const m = bundle.createBundle('1', { logo: rig.logo })().manifest;
    const by = Object.fromEntries(logoEntries(m).map((f) => [f.path, f]));
    assert.ok(by['brand/logo-light'], 'the logo falls back (to the shipped banner), never to the oversize bytes');
    assert.ok(by['brand/logo-light'].bytes <= bundle.LOGO_MAX_BYTES);
    assert.notStrictEqual(by['brand/logo-light'].sha256, sha(PNG(bundle.LOGO_MAX_BYTES + 10)));
  } finally { fs.readFileSync = realRead; rig.done(); }
});

test('logo: absent means no file (neither an upload nor a readable shipped banner), and a bad mime, an empty file and an oversize file are never bundled', () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-pub-'));
  const rig = logoRig();
  try {
    fs.writeFileSync(path.join(empty, 'a.html'), 'x');
    const mk = (opts) => bundle.createBundle('1', { publicDir: empty, files: [{ path: 'a.html', mime: 'text/html' }], entry: 'a.html', ...opts })().manifest;
    assert.deepStrictEqual(logoEntries(mk({})), [], 'no upload, no shipped banner: no logo entry');
    rig.put('light', Buffer.from('<svg/>'), 'image/svg+xml');
    assert.deepStrictEqual(logoEntries(mk({ logo: rig.logo })), [], 'svg is refused');
    rig.put('light', Buffer.alloc(0), 'image/png');
    assert.deepStrictEqual(logoEntries(mk({ logo: rig.logo })), [], 'an empty file');
    rig.put('light', PNG(bundle.LOGO_MAX_BYTES + 10), 'image/png');
    assert.deepStrictEqual(logoEntries(mk({ logo: rig.logo })), [], 'over the upload cap');
    rig.uploads.light = { path: path.join(rig.dir, 'gone.bin'), mime: 'image/png' };
    assert.deepStrictEqual(logoEntries(mk({ logo: rig.logo })), [], 'the bytes are gone');
    // an upload whose bytes are gone still falls back to the shipped banner when there is one
    assert.strictEqual(logoEntries(bundle.createBundle('1', { logo: rig.logo })().manifest).length, 2);
  } finally { rig.done(); fs.rmSync(empty, { recursive: true, force: true }); }
});

test('logo: a changed logo is a new bundle id, composed per request (no restart), cached by (path, size, mtime)', () => {
  const rig = logoRig();
  try {
    const current = bundle.createBundle('1', { logo: rig.logo });
    const base = current().manifest.id;
    assert.strictEqual(current().manifest.id, base, 'stable while nothing changes');
    const p = rig.put('light', PNG(100), 'image/png');
    const a = current().manifest.id;
    assert.notStrictEqual(a, base, 'an upload');
    assert.strictEqual(current().manifest.id, a);
    fs.writeFileSync(p, PNG(101)); // size change
    const b = current().manifest.id;
    assert.notStrictEqual(b, a, 'a replaced upload');
    const same = Buffer.alloc(PNG(101).length, 9); same[0] = 0x89; same[1] = 0x50; same[2] = 0x4e; same[3] = 0x47;
    fs.writeFileSync(p, same); fs.utimesSync(p, new Date(2020, 1, 1), new Date(2020, 1, 1)); // same size, new mtime
    const c = current().manifest.id;
    assert.notStrictEqual(c, b, 'same size, new mtime');
    rig.uploads.light = null; // reset: back to the shipped banner
    assert.strictEqual(current().manifest.id, base, 'a reset returns to the banner bundle id');
  } finally { rig.done(); }
});

test('logo: served by hash through the real routes (an upload, then a changed upload); the old hash stops resolving; the manifest ETag follows', async () => {
  const rig = logoRig();
  const s = await listen('device', { logo: rig.logo });
  try {
    const first = PNG(200);
    rig.put('light', first, 'image/png');
    let res = await fetch(`${s.base}/api/offline/bundle`);
    const m1 = await res.json();
    assert.strictEqual(res.headers.get('etag'), `"${m1.id}"`);
    const l1 = m1.files.find((f) => f.path === 'brand/logo-light');
    assert.strictEqual(l1.sha256, sha(first));
    res = await fetch(`${s.base}/api/offline/bundle/file/${l1.sha256}`);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.headers.get('content-type'), 'image/png');
    assert.strictEqual(sha(Buffer.from(await res.arrayBuffer())), l1.sha256);
    // an If-None-Match for the old id no longer matches once the logo changes
    const second = WEBP(400);
    rig.put('light', second, 'image/webp');
    res = await fetch(`${s.base}/api/offline/bundle`, { headers: { 'If-None-Match': `"${m1.id}"` } });
    assert.strictEqual(res.status, 200);
    const m2 = await res.json();
    assert.notStrictEqual(m2.id, m1.id);
    const l2 = m2.files.find((f) => f.path === 'brand/logo-light');
    assert.strictEqual(l2.mime, 'image/webp');
    res = await fetch(`${s.base}/api/offline/bundle/file/${l2.sha256}`);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.headers.get('content-type'), 'image/webp');
    assert.strictEqual((await fetch(`${s.base}/api/offline/bundle/file/${l1.sha256}`)).status, 404);
    // the device-only rule holds for logo hashes too
    for (const f of m2.files.filter((x) => x.path.startsWith('brand/'))) assert.ok(f.bytes > 0);
  } finally { await close(s); rig.done(); }
});

test('logo: no static file may use the reserved brand/ folder (the composer owns it), and a manifest with logos stays within 64 files', () => {
  assert.ok(FILES.every((f) => !f.path.startsWith('brand/')));
  assert.ok(FILES.length + 2 <= MAX_FILES);
});

// server.js boots a whole app, so the wiring is bound by shape (the composer's behaviour is held by the logo tests above): the bundle routes get
// a logo.uploaded that reads the per-variant mime key, gates it on CUSTOM_LOGO_TYPES and answers customLogoPath(variant); and the call sits AFTER
// the const CUSTOM_LOGO_TYPES (registerRoutes composes the manifest eagerly, so an earlier call would read it in its temporal dead zone).
test('logo: server.js wires the uploaded logo into the bundle routes, after the logo helpers are defined', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'server.js'), 'utf8');
  const call = src.indexOf("require('./lib/offline/bundle').registerRoutes(app, {");
  assert.ok(call > 0, 'registerRoutes call present');
  assert.ok(call > src.indexOf('const CUSTOM_LOGO_TYPES = {'), 'registered after CUSTOM_LOGO_TYPES');
  assert.ok(call > src.indexOf('function customLogoPath('), 'registered after customLogoPath');
  const block = src.slice(call, call + 700);
  assert.match(block, /logo:\s*\{\s*uploaded:/);
  assert.match(block, /settingsStore\.getKey\(customLogoMimeKey\(variant\)\)/);
  assert.match(block, /hasOwnProperty\.call\(CUSTOM_LOGO_TYPES, mime\)/);
  assert.match(block, /path: customLogoPath\(variant\), mime/);
});
