'use strict';

// [INTEGRATION] offline polish P2: brand/sticker in the REAL bundle routes, per device-token user. Two members upload their own stickers
// through POST /api/me/sticker; each device token's manifest lists only that member's sticker, the by-hash route serves a sticker to its
// owner and 404s it for the other member, and a member with none sees no brand/sticker.

const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'filetube-offline-stk-'));
const DATA_DIR = process.env.DATA_DIR;

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { app, userStore, __mintTestSession } = require('../../server');
const { authenticateFetch } = require('../helpers/auth');
const authCrypto = require('../../lib/auth/crypto');

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const PNG = (n, fill) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(n, fill)]);
let server, base, auth;
const people = {};

async function member(name) {
  const k0 = __mintTestSession({ username: name, role: 'member' });
  userStore.updatePassword(k0.user.id, await authCrypto.hashPassword(name + '-password-1'));
  const s = __mintTestSession({ username: name, role: 'member' });
  const paired = await fetch(`${base}/api/devices`, { method: 'POST', headers: { Cookie: s.cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: name + ' phone', platform: 'ios', password: name + '-password-1' }) });
  assert.strictEqual(paired.status, 201);
  return { cookie: s.cookie, token: (await paired.json()).token };
}
const bearer = (p) => ({ Cookie: '', Authorization: `Bearer ${p.token}` });
const manifest = async (p) => (await fetch(`${base}/api/offline/bundle`, { headers: bearer(p) })).json();
const upload = (p, bytes) => fetch(`${base}/api/me/sticker`, { method: 'POST', headers: { Cookie: p.cookie, 'Content-Type': 'image/png' }, body: bytes });

before(async () => {
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  auth = authenticateFetch(server, base);
  for (const n of ['amy', 'ben', 'cat']) people[n] = await member(n);
});
after(async () => {
  auth.restore();
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

test('brand/sticker: each member sees only their own, a member with none sees none, a new upload is a new bundle id', async () => {
  const { amy, ben, cat } = people;
  const A = PNG(200, 1), B = PNG(300, 2);
  const before0 = await manifest(amy);
  assert.ok(!before0.files.some((f) => f.path === 'brand/sticker'));
  assert.strictEqual((await upload(amy, A)).status, 200);
  assert.strictEqual((await upload(ben, B)).status, 200);
  const mA = await manifest(amy), mB = await manifest(ben), mC = await manifest(cat);
  const eA = mA.files.find((f) => f.path === 'brand/sticker'), eB = mB.files.find((f) => f.path === 'brand/sticker');
  assert.strictEqual(eA.sha256, sha(A));
  assert.strictEqual(eA.mime, 'image/png');
  assert.strictEqual(eB.sha256, sha(B));
  assert.ok(!mC.files.some((f) => f.path === 'brand/sticker'), 'cat has none');
  assert.notStrictEqual(mA.id, before0.id);
  assert.notStrictEqual(mA.id, mB.id);
  // the by-hash route: the owner gets the bytes, the other member a 404 (no cross-user fetch)
  const own = await fetch(`${base}/api/offline/bundle/file/${eA.sha256}`, { headers: bearer(amy) });
  assert.strictEqual(own.status, 200);
  assert.ok(Buffer.from(await own.arrayBuffer()).equals(A));
  for (const other of [ben, cat]) assert.strictEqual((await fetch(`${base}/api/offline/bundle/file/${eA.sha256}`, { headers: bearer(other) })).status, 404);
  // a changed sticker is a new id
  assert.strictEqual((await upload(amy, PNG(250, 3))).status, 200);
  assert.notStrictEqual((await manifest(amy)).id, mA.id);
  // a removed sticker leaves the bundle
  assert.strictEqual((await fetch(`${base}/api/me/sticker`, { method: 'DELETE', headers: { Cookie: amy.cookie } })).status, 200);
  assert.strictEqual((await manifest(amy)).id, before0.id);
});
