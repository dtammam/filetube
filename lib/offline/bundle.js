'use strict';

// lib/offline/bundle.js - the offline bundle routes (plan docs/exec-plans/completed/2026-12-02-offline-view.md D1; offline-api.md section 9;
// the logo entries: plan 2026-12-03-offline-view-full E6).
// The iOS app saves the offline page from the user's own server: GET /api/offline/bundle answers the manifest (the exact files, each with
// its SHA-256 and size), GET /api/offline/bundle/file/:sha256 answers one file by its hash. DEVICE TOKEN ONLY: a cookie session, a media
// token and a shortcut token are all refused (403), so the browser never reaches them and a token minted for media never fetches code.
// The static manifest is built once at startup from lib/offline/bundle-files.js (hashing a few MB takes milliseconds) and held in memory.
// The two logo entries (brand/logo-light, brand/logo-dark) are composed per request on top of it, cached by (path, size, mtime).
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { FILES, ENTRY, MAX_FILES, HARD_CAP_BYTES } = require('./bundle-files');

const PUBLIC_DIR = path.join(__dirname, '..', '..', 'public');
const PATH_RE = /^[a-z0-9._/-]+$/;
// Names the app keeps for its own files in a bundle folder (manifest.json, the pointer, the staging folder): a bundle path may not be one, or start
// with one as a folder. The app enforces the same rule (gate r1, adversary S2); a segment of "." or ".." or an empty one is refused too.
const RESERVED = Object.freeze(['manifest.json', 'current.json', 'staging']);
function pathOk(p) {
  if (typeof p !== 'string' || !PATH_RE.test(p) || p.startsWith('/') || p.endsWith('/')) return false;
  const parts = p.split('/');
  if (parts.some((seg) => seg === '' || seg === '.' || seg === '..')) return false;
  return !RESERVED.includes(parts[0]);
}
const BUNDLE_VERSION = 1; // the manifest's `bundle` (its own shape)
const BRIDGE = Object.freeze({ min: 1, max: 1 }); // the bridge contract versions this page speaks
const DATA_VERSION = 1; // the librarySnapshot `data` version this page reads

// Build the manifest and the by-hash file table. `publicDir` and `files` are injectable for the tests. Throws on a list that breaks the
// rules the app enforces (so a bad list fails at startup and in CI, never on a phone).
function build(version, { publicDir = PUBLIC_DIR, files: list = FILES, entry = ENTRY } = {}) {
  if (list.length > MAX_FILES) throw new Error('offline bundle: more than ' + MAX_FILES + ' files');
  const files = [];
  const byHash = new Map();
  const seen = new Set();
  for (const f of list) {
    if (!pathOk(f.path)) throw new Error('offline bundle: bad path ' + f.path);
    if (seen.has(f.path)) throw new Error('offline bundle: duplicate path ' + f.path);
    seen.add(f.path);
    const buf = fs.readFileSync(path.join(publicDir, f.path));
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    files.push({ path: f.path, sha256, bytes: buf.length, mime: f.mime });
    byHash.set(sha256, { buf, mime: f.mime });
  }
  if (!seen.has(entry)) throw new Error('offline bundle: the entry ' + entry + ' is not in the list');
  return { manifest: finish(files, version, entry), byHash };
}

// The manifest object for a file list (static files plus any composed logos). Enforces the totals the app enforces.
function finish(files, version, entry) {
  if (files.length > MAX_FILES) throw new Error('offline bundle: more than ' + MAX_FILES + ' files');
  const totalBytes = files.reduce((n, f) => n + f.bytes, 0);
  if (totalBytes > HARD_CAP_BYTES) throw new Error('offline bundle: ' + totalBytes + ' bytes is over the hard cap');
  // The id: the SHA-256 of the sorted "path:sha256" lines, so it changes exactly when a file's path or content does.
  const id = crypto.createHash('sha256').update(files.map((f) => `${f.path}:${f.sha256}`).sort().join('\n')).digest('hex');
  return { bundle: BUNDLE_VERSION, id, version, bridge: { ...BRIDGE }, data: DATA_VERSION, entry, files, totalBytes };
}

// ---- the logo (plan E6) ------------------------------------------------------------------------------------------
// brand/logo-light and brand/logo-dark are exactly the bytes GET /logo (and GET /logo?variant=dark) would serve: the upload for that variant,
// else the other variant's upload (cross-fallback), else the shipped banner; with the stored mime. Only image/png, image/jpeg and image/webp
// ride (the app refuses SVG). When no candidate is readable the entry is left out and the page shows the text wordmark, as online does.
const LOGO_PATHS = Object.freeze({ light: 'brand/logo-light', dark: 'brand/logo-dark' });
const LOGO_TYPES = Object.freeze(['image/png', 'image/jpeg', 'image/webp']);
const LOGO_MAX_BYTES = 1024 * 1024; // the upload cap (server.js CUSTOM_LOGO_MAX_BYTES); a larger file is ignored, never bundled
const DEFAULT_LOGOS = Object.freeze({ light: 'assets/brand/filetube-banner-black.png', dark: 'assets/brand/filetube-banner-white.png' });

// `uploaded(variant)` answers { path, mime } for that variant's own upload (absolute path, the stored mime) or null. Optional: without it
// only the shipped banners ride. The cache key is (path, size, mtimeMs): an upload, a reset or a restore changes it without a hook.
function createLogoComposer({ publicDir = PUBLIC_DIR, uploaded = null } = {}) {
  let cache = new Map(); // key -> { sha256, buf, mime }
  function load(file, mime, seen) {
    let st;
    try { st = fs.statSync(file); } catch (_) { return null; }
    if (!st.isFile() || st.size === 0 || st.size > LOGO_MAX_BYTES) return null;
    const key = `${file}|${st.size}|${st.mtimeMs}`;
    let hit = cache.get(key);
    if (!hit) {
      let buf;
      try { buf = fs.readFileSync(file); } catch (_) { return null; }
      if (buf.length === 0 || buf.length > LOGO_MAX_BYTES) return null; // the file changed between the stat and the read: the cap holds on the bytes actually read
      hit = { sha256: crypto.createHash('sha256').update(buf).digest('hex'), buf, mime };
    }
    seen.set(key, hit);
    return hit;
  }
  function up(variant) {
    if (!uploaded) return null;
    let u = null;
    try { u = uploaded(variant); } catch (_) { u = null; }
    return u && typeof u.path === 'string' && LOGO_TYPES.includes(u.mime) ? u : null;
  }
  // -> [{ path, sha256, bytes, mime, buf }] for the variants that resolve (0, 1 or 2 entries)
  return function compose() {
    const seen = new Map();
    const out = [];
    for (const variant of ['light', 'dark']) {
      const other = variant === 'dark' ? 'light' : 'dark';
      let hit = null;
      for (const u of [up(variant), up(other)]) {
        if (u && (hit = load(u.path, u.mime, seen))) break;
      }
      if (!hit) hit = load(path.join(publicDir, DEFAULT_LOGOS[variant]), 'image/png', seen);
      if (hit) out.push({ path: LOGO_PATHS[variant], sha256: hit.sha256, bytes: hit.buf.length, mime: hit.mime, buf: hit.buf });
    }
    cache = seen; // drop entries for files no longer current
    return out;
  };
}

// ---- the sticker (offline polish P2) -----------------------------------------------------------------------------
// brand/sticker is the device token's OWN user's uploaded player sticker (the bytes GET /api/me/sticker serves), composed per request for
// that user and never for another. `sticker.file(userId)` answers the absolute path (or null); `sticker.sniff(buf)` answers the mime from the
// magic bytes (raster only: the server's STICKER_TYPES, never SVG) or null; `sticker.maxBytes` is the upload cap, checked on the stat and on
// the bytes read. The cache holds one entry per user, keyed (userId, path, size, mtimeMs): a new upload changes it without a hook.
const STICKER_PATH = 'brand/sticker';
function createStickerComposer(cfg = {}) {
  const cap = () => (Number.isInteger(cfg.maxBytes) && cfg.maxBytes > 0 ? cfg.maxBytes : 1024 * 1024); // read per call: the server's cap is a late-declared const
  const { file = null, sniff = null } = cfg;
  const cache = new Map(); // userId -> { key, hit }
  // -> { path, sha256, bytes, mime, buf } or null
  return function compose(userId) {
    if (!file || !sniff || !Number.isInteger(userId) || userId <= 0) return null;
    let p = null;
    try { p = file(userId); } catch (_) { p = null; }
    if (typeof p !== 'string') { cache.delete(userId); return null; }
    let st;
    try { st = fs.statSync(p); } catch (_) { cache.delete(userId); return null; }
    if (!st.isFile() || st.size === 0 || st.size > cap()) { cache.delete(userId); return null; }
    const key = `${p}|${st.size}|${st.mtimeMs}`;
    const held = cache.get(userId);
    let hit = held && held.key === key ? held.hit : null;
    if (!hit) {
      let buf;
      try { buf = fs.readFileSync(p); } catch (_) { cache.delete(userId); return null; }
      if (buf.length === 0 || buf.length > cap()) { cache.delete(userId); return null; } // the cap holds on the bytes actually read
      let mime = null;
      try { mime = sniff(buf); } catch (_) { mime = null; }
      if (!mime || !LOGO_TYPES.includes(mime)) { cache.delete(userId); return null; } // raster allow-list only
      hit = { path: STICKER_PATH, sha256: crypto.createHash('sha256').update(buf).digest('hex'), bytes: buf.length, mime, buf };
      cache.set(userId, { key, hit });
    }
    return hit;
  };
}

// The bundle as the routes serve it: the static build plus the logos as they are right now, plus (given a userId) that user's own sticker.
function createBundle(version, { publicDir = PUBLIC_DIR, files: list = FILES, entry = ENTRY, logo = null, sticker = null } = {}) {
  const base = build(version, { publicDir, files: list, entry });
  const compose = createLogoComposer({ publicDir, uploaded: logo && logo.uploaded });
  const composeSticker = createStickerComposer(sticker || {});
  return function current(userId) {
    const logos = compose();
    const own = composeSticker(userId);
    if (own) logos.push(own);
    const files = base.manifest.files.concat(logos.map(({ path: p, sha256, bytes, mime }) => ({ path: p, sha256, bytes, mime })));
    for (const l of logos) if (!pathOk(l.path)) throw new Error('offline bundle: bad path ' + l.path);
    const byHash = new Map(base.byHash);
    for (const l of logos) byHash.set(l.sha256, { buf: l.buf, mime: l.mime });
    return { manifest: finish(files, version, entry), byHash };
  };
}

function registerRoutes(app, { version, logo = null, sticker = null, publicDir, files, entry }) {
  const opts = { logo, sticker };
  if (publicDir) opts.publicDir = publicDir;
  if (files) opts.files = files;
  if (entry) opts.entry = entry;
  const current = createBundle(version, opts);
  const first = current();
  const deviceOnly = (req, res) => {
    // Gate r1 shape (offline-api.md section 1): a cookie session or a media token on a device-only route is a 403 with the neutral body.
    if (req.authVia !== 'device') { res.status(403).json({ error: 'not available to devices' }); return false; }
    return true;
  };
  app.get('/api/offline/bundle', (req, res) => {
    if (!deviceOnly(req, res)) return;
    const { manifest } = current(req.user && req.user.id);
    res.set('Cache-Control', 'no-store');
    res.set('ETag', `"${manifest.id}"`);
    if (req.headers['if-none-match'] === `"${manifest.id}"`) return res.status(304).end();
    res.json(manifest);
  });
  app.get('/api/offline/bundle/file/:sha256', (req, res) => {
    if (!deviceOnly(req, res)) return;
    const hit = /^[0-9a-f]{64}$/.test(req.params.sha256) ? current(req.user && req.user.id).byHash.get(req.params.sha256) : null;
    if (!hit) return res.status(404).json({ error: 'not found' });
    res.set('Cache-Control', 'private, max-age=31536000, immutable');
    res.type(hit.mime).send(hit.buf);
  });
  return { manifest: first.manifest, current: () => current().manifest };
}

module.exports = { registerRoutes, build, createBundle, createLogoComposer, createStickerComposer, STICKER_PATH, PATH_RE, RESERVED, pathOk, LOGO_PATHS, LOGO_TYPES, LOGO_MAX_BYTES, DEFAULT_LOGOS };
