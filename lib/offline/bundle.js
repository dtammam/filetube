'use strict';

// lib/offline/bundle.js - the offline bundle routes (plan docs/exec-plans/active/2026-12-02-offline-view.md D1; offline-api.md section 9).
// The iOS app saves the offline page from the user's own server: GET /api/offline/bundle answers the manifest (the exact files, each with
// its SHA-256 and size), GET /api/offline/bundle/file/:sha256 answers one file by its hash. DEVICE TOKEN ONLY: a cookie session, a media
// token and a shortcut token are all refused (403), so the browser never reaches them and a token minted for media never fetches code.
// The manifest is built once at startup from lib/offline/bundle-files.js (hashing a few MB takes milliseconds) and held in memory.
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
  const totalBytes = files.reduce((n, f) => n + f.bytes, 0);
  if (totalBytes > HARD_CAP_BYTES) throw new Error('offline bundle: ' + totalBytes + ' bytes is over the hard cap');
  // The id: the SHA-256 of the sorted "path:sha256" lines, so it changes exactly when a file's path or content does.
  const id = crypto.createHash('sha256').update(files.map((f) => `${f.path}:${f.sha256}`).sort().join('\n')).digest('hex');
  const manifest = { bundle: BUNDLE_VERSION, id, version, bridge: { ...BRIDGE }, data: DATA_VERSION, entry, files, totalBytes };
  return { manifest, byHash };
}

function registerRoutes(app, { version }) {
  const { manifest, byHash } = build(version);
  const deviceOnly = (req, res) => {
    // Gate r1 shape (offline-api.md section 1): a cookie session or a media token on a device-only route is a 403 with the neutral body.
    if (req.authVia !== 'device') { res.status(403).json({ error: 'not available to devices' }); return false; }
    return true;
  };
  app.get('/api/offline/bundle', (req, res) => {
    if (!deviceOnly(req, res)) return;
    res.set('Cache-Control', 'no-store');
    res.set('ETag', `"${manifest.id}"`);
    if (req.headers['if-none-match'] === `"${manifest.id}"`) return res.status(304).end();
    res.json(manifest);
  });
  app.get('/api/offline/bundle/file/:sha256', (req, res) => {
    if (!deviceOnly(req, res)) return;
    const hit = /^[0-9a-f]{64}$/.test(req.params.sha256) ? byHash.get(req.params.sha256) : null;
    if (!hit) return res.status(404).json({ error: 'not found' });
    res.set('Cache-Control', 'private, max-age=31536000, immutable');
    res.type(hit.mime).send(hit.buf);
  });
  return { manifest };
}

module.exports = { registerRoutes, build, PATH_RE, RESERVED, pathOk };
