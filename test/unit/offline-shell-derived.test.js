'use strict';

// [UNIT] The offline page is DERIVED (plan docs/exec-plans/active/2026-12-03-offline-view-full.md E1): public/offline-view.html, public/js/offline-inline/*
// and public/js/offline-shells.js are generated from index.html, music.html, podcasts.html and watch.html by scripts/build-offline-shell.js and committed.
// This test runs the script in memory and fails when a committed output differs (a shell changed and `node scripts/build-offline-shell.js` was not
// run), when an inline script survives, when a dropped script is still loaded, and when the online shells are touched by the derivation.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const shellBuild = require('../../scripts/build-offline-shell');

const PUB = shellBuild.PUBLIC_DIR;
const { outputs, shells } = shellBuild.build();

test('drift: every generated file on disk equals the script\'s output (run `node scripts/build-offline-shell.js` after changing a shell)', () => {
  for (const [rel, body] of outputs) {
    const file = path.join(PUB, rel);
    assert.ok(fs.existsSync(file), `${rel} is missing: run node scripts/build-offline-shell.js`);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), body, `${rel} is stale: index.html / music.html / podcasts.html / watch.html changed; run node scripts/build-offline-shell.js`);
  }
});

test('drift: no stale file sits in js/offline-inline/ (every file there is a current output)', () => {
  const dir = path.join(PUB, shellBuild.INLINE_DIR);
  for (const f of fs.readdirSync(dir)) assert.ok(outputs.has(`${shellBuild.INLINE_DIR}/${f}`), `${f} is not an output of the build any more`);
});

test('no inline script, no inline handler, no comment, and the CSP meta precedes every script, in all four derived shells', () => {
  for (const [name, html] of Object.entries(shells)) {
    assert.strictEqual([...html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>/g)].length, 0, `${name}: an inline <script> breaks script-src 'self'`);
    assert.ok(!/\son[a-z]+\s*=/i.test(html.replace(/<template[\s\S]*?<\/template>/g, '')), `${name}: an inline event handler`);
    assert.ok(!/<!--/.test(html.replace(/^<!DOCTYPE html>\n<!-- GENERATED[^\n]*-->\n/, '')), `${name}: a comment survived`);
    const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html);
    assert.ok(csp && csp[1] === shellBuild.CSP, `${name}: the CSP meta`);
    assert.ok(html.indexOf('Content-Security-Policy') < html.indexOf('<script'), `${name}: CSP before scripts`);
    assert.match(html, /<html lang="en" class="ft-offline">/, name);
  }
});

test('the boot error recorder, then offline-boot.js, are the first scripts in <head> of every derived shell; the server-only scripts are gone; the responder and shell table follow', () => {
  for (const [name, html] of Object.entries(shells)) {
    const head = html.slice(html.indexOf('<head>'), html.indexOf('</head>'));
    const heads = [...head.matchAll(/<script[^>]*src="([^"]+)"/g)].map((m) => m[1]);
    assert.ok(/^\/js\/offline-inline\/[^/]+\.js$/.test(heads[0]) && fs.readFileSync(path.join(PUB, heads[0]), 'utf8').startsWith('/* ft-boot-errors v1 '), `${name}: the lifted boot error recorder is first`);
    assert.strictEqual(heads[1], '/js/offline-boot.js', name);
    for (const gone of shellBuild.DROPPED) assert.ok(!html.includes(`/${gone}"`), `${name}: ${gone} must be dropped`);
    const at = (s) => html.indexOf(`src="/js/${s}"`);
    assert.ok(at('offline-boot.js') < at('offline-fetch.js') && at('offline-fetch.js') < at('offline-shells.js'), name);
    assert.ok(at('host-adapter.js') > -1 && at('host-adapter.js') < at('offline-data.js') && at('offline-data.js') < at('common.js'), `${name}: offline-data.js right after host-adapter.js`);
    assert.ok(!/<link rel="(?:icon|apple-touch-icon|manifest)"/.test(html), `${name}: server-only head links`);
  }
  assert.ok(shells.index.lastIndexOf('src="/js/offline-view.js"') > shells.index.lastIndexOf('src="/js/player.js"'), 'offline-view.js last');
});

test('the lifted inline scripts keep their order and bodies: re-inlining the derived index gives index.html minus comments, dropped scripts and server-only links', () => {
  const orig = fs.readFileSync(path.join(PUB, 'index.html'), 'utf8');
  const inlineBodies = [...orig.replace(/<!--[\s\S]*?-->/g, (m) => (m.includes('<script') ? '' : m)).matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  const lifted = [...shells.index.matchAll(/<script src="\/(js\/offline-inline\/[^"]+)"><\/script>/g)].map((m) => fs.readFileSync(path.join(PUB, m[1]), 'utf8'));
  assert.deepStrictEqual(lifted, inlineBodies);
  assert.ok(lifted.length >= 5);
});

test('index.html and every other shell are untouched by the derivation (the build only reads them)', () => {
  const before = Object.fromEntries(fs.readdirSync(PUB).filter((f) => f.endsWith('.html')).map((f) => [f, fs.readFileSync(path.join(PUB, f), 'utf8')]));
  shellBuild.build();
  for (const [f, text] of Object.entries(before)) assert.strictEqual(fs.readFileSync(path.join(PUB, f), 'utf8'), text, f);
  for (const f of ['index.html', 'music.html', 'podcasts.html', 'watch.html']) assert.ok(!before[f].includes('ft-offline'), f);
});

test('offline-shells.js evaluates to the router table: / and /index.html the same document, /music, /podcasts and /watch.html, each equal to its derived shell', () => {
  const sandbox = { window: {} };
  vm.runInNewContext(outputs.get(shellBuild.OUT_SHELLS), sandbox);
  const t = sandbox.window.__OFFLINE_SHELLS;
  assert.deepStrictEqual(Object.keys(t).sort(), ['/', '/index.html', '/music', '/podcasts', '/watch.html']);
  assert.strictEqual(t['/'], shells.index);
  assert.strictEqual(t['/index.html'], shells.index);
  assert.strictEqual(t['/music'], shells.music);
  assert.strictEqual(t['/podcasts'], shells.podcasts);
  assert.strictEqual(t['/watch.html'], shells.watch);
});

test('the derivation fails loudly when a shell no longer has what it rewrites (a changed anchor is a red build, not a silent miss)', () => {
  assert.throws(() => shellBuild.deriveShell('x', '<html lang="en"><head></head></html>', new Map()), /not found/);
});
