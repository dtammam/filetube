'use strict';

// [INTEGRATION] v1.80 RBAC T7 - BOOKS enforcement (the "private book libraries"
// use-case). A member restricted on a book root is 404'd on /book/:id/file,
// /bookcover, and the TTS text/audio routes (the private-text leak the original
// plan nearly missed), and the book is omitted from /api/books; an unrestricted
// book and the admin are unaffected. Isolated DATA_DIR; own process.

const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'filetube-rbac-books-'));
const DATA_DIR = process.env.DATA_DIR;

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { app, updateDatabase, userStore, __mintTestSession, booksDb } = require('../../server');
const { seedState } = require('../helpers/seed-state');
const booksStore = require('../../lib/books/store');
const { authenticateFetch } = require('../helpers/auth');

let server, base, auth, member;
const privDir = path.join(DATA_DIR, 'Private');
const kidsDir = path.join(DATA_DIR, 'Kids');
const blockedFile = path.join(privDir, 'secret.epub');
const allowedFile = path.join(kidsDir, 'nursery.epub');

before(async () => {
  fs.mkdirSync(privDir, { recursive: true });
  fs.mkdirSync(kidsDir, { recursive: true });
  fs.writeFileSync(blockedFile, 'BOOKBYTES');
  fs.writeFileSync(allowedFile, 'BOOKBYTES');
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  auth = authenticateFetch(server, base);
  seedState({ folders: [], folderSettings: {}, metadata: {}, liked: [], settings: { scanIntervalMinutes: 30, pruneMissing: true, cacheMaxBytes: null, cacheMaxAgeDays: 30 } });
  await updateDatabase(() => booksDb.mutate((db) => {
    const ns = booksStore.ensureBooks(db);
    ns.items = {
      blk: { id: 'blk', title: 'Secret', author: 'A', filePath: blockedFile, folderName: 'Private', format: 'epub', addedAt: 20, spine: [{ href: 'c.xhtml' }] },
      ok: { id: 'ok', title: 'Nursery Rhymes', author: 'B', filePath: allowedFile, folderName: 'Kids', format: 'epub', addedAt: 10 },
    };
    return true;
  }));
  member = __mintTestSession({ username: 'kidbooks', role: 'member' });
  // Restrict on the Private book root (prefix) - everything under it is private.
  userStore.setRestrictions(member.user.id, [{ kind: 'path', value: privDir }]);
});
after(async () => {
  auth.restore();
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});
const asMember = (p) => fetch(`${base}${p}`, { headers: { Cookie: member.cookie } });
const asAdmin = (p) => fetch(`${base}${p}`);

test('BOOKS: restricted member 404 on file/cover/tts + omitted from list; admin ok', async () => {
  assert.strictEqual((await asMember('/book/blk/file')).status, 404, 'private book file');
  assert.strictEqual((await asMember('/book/ok/file')).status, 200, 'allowed book file');
  assert.strictEqual((await asMember('/book/blk/file?download=1')).status, 404, 'download not an escape');
  assert.strictEqual((await asMember('/bookcover/blk')).status, 404);
  assert.strictEqual((await asMember('/api/books/blk')).status, 404);
  // the private-text leak routes
  assert.strictEqual((await asMember('/book/blk/tts/0/blocks')).status, 404, 'private book TEXT blocks');
  assert.strictEqual((await asMember('/book/blk/tts/0')).status, 404, 'private book TTS audio');
  assert.strictEqual((await asMember('/api/books/blk/tts/0/next?block=0')).status, 404, 'private book: the parts of a chapter being made');
  assert.strictEqual((await asAdmin('/api/books/blk/tts/0/next?block=0')).status, 200, '(which is there for who may see it)');
  assert.strictEqual((await asMember('/book/blk/tts/0/part/w/0')).status, 404, 'private book: a part\'s audio');

  const ids = ((await (await asMember('/api/books?limit=50')).json()).items || []).map((i) => i.id);
  assert.deepStrictEqual(ids, ['ok'], '/api/books omits the private book');

  // admin unaffected
  assert.strictEqual((await asAdmin('/book/blk/file')).status, 200);
  const adminIds = ((await (await asAdmin('/api/books?limit=50')).json()).items || []).map((i) => i.id).sort();
  assert.deepStrictEqual(adminIds, ['blk', 'ok']);
});

// v1.123 T3 (gate, both seats W1): the book-cover POST writes a SHARED cover and
// was fixed to check bookVisibleTo, but shipped with NO behavioral binding - a
// mutant removing the guard survived the whole suite. This binds it: a restricted
// member must 404 and NO cover file may be written for the hidden book; a visible
// book reaches the handler (cover POST is not capability-gated, so a 200 there
// proves the block was visibility). Runs after the read test above.
test('BOOKS MUTATION: restricted member 404s on cover POST of a hidden book; no cover written; visible book reaches the handler', async () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]); // minimal valid-magic JPEG
  const coverDir = path.join(DATA_DIR, '.bookcovers');
  const post = (id, cookie) => fetch(`${base}/api/books/${id}/cover`, {
    method: 'POST',
    headers: { 'Content-Type': 'image/jpeg', ...(cookie ? { Cookie: cookie } : {}) },
    body: jpeg,
  });

  // Hidden book (Private): 404 on the visibility axis, and the write never ran.
  assert.strictEqual((await post('blk', member.cookie)).status, 404, 'restricted cover POST -> 404 (visibility)');
  assert.ok(!fs.existsSync(path.join(coverDir, 'blk.jpg')), 'no cover written for the hidden book');

  // Visible book (Kids): reaches the handler (200 applied) - proves the block was
  // visibility, not a missing capability (cover POST is not capability-gated).
  assert.strictEqual((await post('ok', member.cookie)).status, 200, 'visible cover POST reaches the handler');
});

// v1.417.0 (R11): Re-record narration deletes files, so it checks the capability AND the visibility, before anything goes.
test('BOOKS MUTATION: Re-record narration needs the library permission and a visible book; a refusal deletes nothing', async () => {
  const dir = path.join(DATA_DIR, 'tts-cache');
  fs.mkdirSync(dir, { recursive: true });
  const files = {};
  await updateDatabase(() => booksDb.mutate((db) => {
    const ns = booksStore.ensureBooks(db);
    for (const id of ['blk', 'ok']) {
      ns.audio[id] = { 0: { status: 'ready', key: `key-${id}`, durationSec: 1 } };
      files[id] = path.join(dir, `key-${id}.m4a`);
      fs.writeFileSync(files[id], 'AUDIO');
    }
    return true;
  }));
  const del = (id, cookie) => fetch(`${base}/api/books/${id}/narration`, { method: 'DELETE', headers: { Cookie: cookie } });
  assert.strictEqual((await del('ok', member.cookie)).status, 403, 'no permission');
  userStore.setCanModifyLibrary(member.user.id, true);
  assert.strictEqual((await del('blk', member.cookie)).status, 404, 'a hidden book is not there');
  assert.ok(fs.existsSync(files.blk) && fs.existsSync(files.ok), 'nothing went');
  assert.strictEqual((await del('ok', member.cookie)).status, 200);
  assert.ok(!fs.existsSync(files.ok) && fs.existsSync(files.blk), 'only the asked book');
});
