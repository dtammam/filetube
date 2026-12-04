'use strict';

// [UNIT] offline polish P2: brand/sticker rides the bundle for the device token's OWN user only (plan 2026-12-03-offline-polish P2).
// Present, absent, changed (new bundle id), two users (each sees only their own; B fetching A's sticker hash is a 404), and a non-raster,
// oversize, empty or vanished file is skipped. The routes are driven with a fake app and fake requests: no server, no network.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const bundle = require('../../lib/offline/bundle');

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const PNG = (n, fill = 7) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(n, fill)]);
const JPG = (n) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(n, 5)]);
// the server's own sniffers (server.js STICKER_TYPES), raster only
const sniff = (buf) => (buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 ? 'image/png' : buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 ? 'image/jpeg' : null);
const CAP = 1024 * 1024;

function rig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-stk-'));
  const put = (uid, buf) => { const p = path.join(dir, `${uid}.bin`); fs.writeFileSync(p, buf); return p; };
  const sticker = { file: (uid) => path.join(dir, `${uid}.bin`), sniff, maxBytes: CAP };
  const pub = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-stk-pub-'));
  fs.writeFileSync(path.join(pub, 'a.html'), 'x');
  const make = () => bundle.createBundle('1', { publicDir: pub, files: [{ path: 'a.html', mime: 'text/html' }], entry: 'a.html', sticker });
  return { dir, put, make, done: () => { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(pub, { recursive: true, force: true }); } };
}
const stk = (m) => m.files.find((f) => f.path === 'brand/sticker');

test('sticker: present for the user who has one (raster mime, sha, bytes), absent for one who has none, absent with no user', () => {
  const r = rig();
  try {
    const cur = r.make();
    const bytes = PNG(300);
    r.put(1, bytes);
    const e = stk(cur(1).manifest);
    assert.ok(e, 'user 1 has it');
    assert.strictEqual(e.sha256, sha(bytes));
    assert.strictEqual(e.bytes, bytes.length);
    assert.strictEqual(e.mime, 'image/png');
    assert.strictEqual(stk(cur(2).manifest), undefined, 'user 2 has none');
    assert.strictEqual(stk(cur().manifest), undefined, 'no user: none');
    assert.strictEqual(cur(1).byHash.get(e.sha256).buf.equals(bytes), true);
  } finally { r.done(); }
});

test('sticker: a changed sticker is a new bundle id, a removed one returns the base id', () => {
  const r = rig();
  try {
    const cur = r.make();
    const base = cur(1).manifest.id;
    const p = r.put(1, PNG(100));
    const a = cur(1).manifest.id;
    assert.notStrictEqual(a, base);
    assert.strictEqual(cur(1).manifest.id, a, 'stable while unchanged');
    fs.writeFileSync(p, PNG(100, 9)); // same size, new bytes, new mtime
    fs.utimesSync(p, new Date(2020, 1, 1), new Date(2020, 1, 1));
    const b = cur(1).manifest.id;
    assert.notStrictEqual(b, a, 'same size, new mtime and bytes');
    fs.writeFileSync(p, JPG(50));
    assert.strictEqual(stk(cur(1).manifest).mime, 'image/jpeg');
    fs.unlinkSync(p);
    assert.strictEqual(cur(1).manifest.id, base, 'deleted: back to the base id');
  } finally { r.done(); }
});

test('sticker: a non-raster (svg, text), an oversize, an empty and a vanished file are skipped', () => {
  const r = rig();
  try {
    const cur = r.make();
    r.put(1, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'));
    assert.strictEqual(stk(cur(1).manifest), undefined, 'svg');
    r.put(1, Buffer.from('hello world, not an image'));
    assert.strictEqual(stk(cur(1).manifest), undefined, 'text');
    r.put(1, PNG(CAP + 10));
    assert.strictEqual(stk(cur(1).manifest), undefined, 'over the sticker cap');
    r.put(1, Buffer.alloc(0));
    assert.strictEqual(stk(cur(1).manifest), undefined, 'empty');
    assert.strictEqual(stk(cur(99).manifest), undefined, 'no file');
  } finally { r.done(); }
});

test('sticker: a sniffer that answers a non-allow-listed mime (svg) is refused by the LOGO_TYPES re-check', () => {
  const r = rig();
  try {
    const p = r.put(1, PNG(100));
    assert.strictEqual(bundle.createStickerComposer({ file: () => p, sniff: () => 'image/svg+xml', maxBytes: CAP })(1), null);
    assert.ok(bundle.createStickerComposer({ file: () => p, sniff: () => 'image/png', maxBytes: CAP })(1));
  } finally { r.done(); }
});

test('sticker: a file swapped for an oversize one between the stat and the read is skipped (cap on the bytes read)', () => {
  const r = rig();
  try {
    const p = r.put(1, PNG(100));
    const real = fs.readFileSync;
    const mk = (cap) => bundle.createStickerComposer({ file: () => p, sniff, maxBytes: cap });
    // a cap below the file's real size on the read side only: stat passes (size 108 <= 200) but the read returns more than the cap
    fs.writeFileSync(p, PNG(100));
    const compose = mk(200);
    fs.readFileSync = (f, ...a) => (f === p ? PNG(500) : real(f, ...a));
    try { assert.strictEqual(compose(1), null); } finally { fs.readFileSync = real; }
  } finally { r.done(); }
});

// ---- the routes: two users, by-hash is owner-only ----
function routes(r) {
  const handlers = {};
  const app = { get: (route, fn) => { handlers[route] = fn; } };
  bundle.registerRoutes(app, { version: '1', publicDir: r.pub, files: [{ path: 'a.html', mime: 'text/html' }], entry: 'a.html', sticker: r.sticker });
  const call = (route, userId, params = {}) => new Promise((resolve) => {
    const res = { code: 200, headers: {}, set(k, v) { this.headers[k] = v; return this; }, status(c) { this.code = c; return this; }, json(b) { resolve({ code: this.code, body: b }); }, end() { resolve({ code: this.code }); }, type(m) { this.mime = m; return this; }, send(b) { resolve({ code: this.code, body: b, mime: this.mime }); } };
    handlers[route]({ authVia: 'device', user: { id: userId }, params, headers: {} }, res);
  });
  return { call };
}

test('sticker routes: each user sees only their own; user B fetching user A\'s sticker hash gets 404, A gets the bytes', async () => {
  const r = rig();
  try {
    const A = PNG(200, 1), B = JPG(150);
    r.put(1, A); r.put(2, B);
    r.sticker = { file: (uid) => path.join(r.dir, `${uid}.bin`), sniff, maxBytes: CAP };
    r.pub = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-stk-pub2-'));
    fs.writeFileSync(path.join(r.pub, 'a.html'), 'x');
    const { call } = routes(r);
    const mA = (await call('/api/offline/bundle', 1)).body;
    const mB = (await call('/api/offline/bundle', 2)).body;
    assert.strictEqual(stk(mA).sha256, sha(A));
    assert.strictEqual(stk(mB).sha256, sha(B));
    assert.notStrictEqual(mA.id, mB.id);
    const own = await call('/api/offline/bundle/file/:sha256', 1, { sha256: sha(A) });
    assert.strictEqual(own.code, 200);
    assert.ok(own.body.equals(A));
    const cross = await call('/api/offline/bundle/file/:sha256', 2, { sha256: sha(A) });
    assert.strictEqual(cross.code, 404, 'B never fetches A\'s sticker by hash');
    const cross2 = await call('/api/offline/bundle/file/:sha256', 1, { sha256: sha(B) });
    assert.strictEqual(cross2.code, 404);
    const none = await call('/api/offline/bundle/file/:sha256', 3, { sha256: sha(A) });
    assert.strictEqual(none.code, 404, 'a user with no sticker gets nothing either');
    fs.rmSync(r.pub, { recursive: true, force: true });
  } finally { r.done(); }
});
