'use strict';

// [INTEGRATION] v1.38.0 T3/T7/T8/T9 — the TTS "Listen from Here" synthesis
// pipeline end to end, against STUB engines on PATH (CI has no piper/ffmpeg),
// exactly like the fake-ffmpeg harness in transcode-execution.test.js.
//
// Fake `piper`: --version -> exit 0; reads the block text on stdin; writes a
// deterministic 1.000s 16 kHz mono 16-bit PCM WAV to its --output_file arg, so
// each spoken block advances startSec by exactly 1.0 (asserted below).
// Fake `ffmpeg`: -version -> exit 0; the concat encode writes bytes to its
// output arg so the worker's atomic .tmp->rename finalize succeeds (the worker
// computes durationSec from the summed WAV durations, not from ffprobe).

const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'filetube-fake-tts-'));
fs.writeFileSync(path.join(binDir, 'piper'), `#!/usr/bin/env node
const fs = require('fs');
const a = process.argv.slice(2);
if (a.includes('--version')) { console.log('piper test stub'); process.exit(0); }
const oi = a.indexOf('--output_file');
const out = oi >= 0 ? a[oi + 1] : null;
let text = '';
process.stdin.on('data', (d) => { text += d; });
process.stdin.on('end', () => {
  if (!out || text.trim() === '') { process.exit(1); }
  const sampleRate = 16000, dataSize = 32000; // exactly 1.000s mono 16-bit
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + dataSize, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24); buf.writeUInt32LE(sampleRate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(dataSize, 40);
  fs.appendFileSync(__dirname + '/LOG', text.trim() + '\\n');
  const go = () => { if (text.includes('One.') && fs.existsSync(__dirname + '/HOLD')) { setTimeout(go, 20); return; } fs.writeFileSync(out, buf); process.exit(0); };
  go();
});
`, { mode: 0o755 });
fs.writeFileSync(path.join(binDir, 'ffmpeg'), `#!/bin/bash
if [[ "$1" == "-version" ]]; then echo "ffmpeg test stub"; exit 0; fi
last="\${@: -1}"
head -c 256 /dev/zero > "$last"
exit 0
`, { mode: 0o755 });
process.env.PATH = `${binDir}${path.delimiter}${process.env.PATH}`;

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'filetube-tts-data-'));
const modelPath = path.join(binDir, 'voice.onnx');
fs.writeFileSync(modelPath, 'fake-onnx');
process.env.FILETUBE_TTS_PIPER_MODEL = modelPath;
process.env.FILETUBE_TTS_DEFER_POLL_MS = '100'; // fast defer re-check for the T8 test

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { app, updateDatabase, scanBooks, reconcileTtsCacheAtBoot, booksDb } = require('../../server');
const { authenticateFetch } = require('../helpers/auth');
const booksStore = require('../../lib/books/store');
const ytdlp = require('../../lib/ytdlp');
const { buildEpub } = require('../helpers/build-zip');

let server;
let base;
let bookId;
const originalIsHeavy = ytdlp.isHeavyJobActive;

before(async () => {
  const booksDir = path.join(process.env.DATA_DIR, 'books');
  fs.mkdirSync(booksDir, { recursive: true });
  // 3 chapters so "one chapter ahead" is observable. Chapter 0 has a nested
  // block (blockquote>p) to exercise the ancestor-only-slot offset rule.
  fs.writeFileSync(path.join(booksDir, 'novel.epub'), buildEpub({
    title: 'Novel',
    chapters: [
      '<h1>Chapter One</h1><p>First para.</p><blockquote><p>Quoted.</p></blockquote>',
      '<p>Chapter two, first.</p><p>Chapter two, second.</p>',
      '<p>Chapter three.</p>',
      '<figure><img src="plate.jpg" alt=""/></figure>', // chapter 3: image-only, NO speakable text
    ],
  }));
  await updateDatabase(() => booksDb.mutate((db) => { booksStore.ensureBooks(db).folders = [booksDir]; return true; }));
  await scanBooks();
  const items = booksDb.read().items;
  bookId = Object.keys(items).find((id) => items[id].title === 'Novel');

  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  authenticateFetch(server, base); // v1.43: auth through the real gate
  // Let the async engine-availability probe settle.
  await new Promise((r) => setTimeout(r, 150));
});

after(async () => {
  ytdlp.isHeavyJobActive = originalIsHeavy;
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
});

async function pollStatus(spineIndex, want, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const r = await fetch(`${base}/api/books/${bookId}/tts/${spineIndex}/status`);
    const body = await r.json();
    if (body.status === want || (want === 'ready' && body.status === 'failed')) return body;
    if (Date.now() > deadline) return body;
    await new Promise((res) => setTimeout(res, 40));
  }
}

test('T3: GET /api/books/tts/config reports available with a configured engine + model', async () => {
  const r = await fetch(`${base}/api/books/tts/config`);
  const body = await r.json();
  assert.strictEqual(body.available, true, 'fake piper + model + fake ffmpeg => available');
  assert.strictEqual(body.engine, 'piper');
});

test('T7/T9: ensure -> ready writes <key>.m4a + <key>.blocks.json; blocks map is aligned to the chunker', async () => {
  const ensure = await (await fetch(`${base}/book/${bookId}/tts/0/ensure`, { method: 'POST' })).json();
  assert.ok(['pending', 'ready'].includes(ensure.status));
  assert.ok(ensure.key, 'ensure returns the cache key');
  // v1.416.0 (R6): the piper key is the SAME raw string as before the openai
  // engine joined, so every existing cached chapter stays valid.
  const { READER_TTS_REV } = require('../../lib/books/tts-chunk');
  const expectedKey = require('node:crypto').createHash('sha1').update(`${bookId}:0:piper::1:${READER_TTS_REV}`).digest('hex');
  assert.strictEqual(ensure.key, expectedKey, 'piper cache key unchanged');

  const status = await pollStatus(0, 'ready');
  assert.strictEqual(status.status, 'ready', `chapter 0 should reach ready, got ${status.status}`);
  assert.strictEqual(typeof status.durationSec, 'number');

  const cacheDir = path.join(process.env.DATA_DIR, 'tts-cache');
  assert.ok(fs.existsSync(path.join(cacheDir, `${ensure.key}.m4a`)), 'the m4a is finalized');
  const blocks = JSON.parse(fs.readFileSync(path.join(cacheDir, `${ensure.key}.blocks.json`), 'utf8'));
  // Chapter 0 blocks (chunker doc order): h1(0), p(1), blockquote(2, ancestor-only), p(3).
  // 3 SPOKEN blocks (h1,p,p) at 1.0s each -> startSecs 0,1, [2 empty->2], 2.
  assert.deepStrictEqual(blocks, [
    { blockIndex: 0, startSec: 0 },
    { blockIndex: 1, startSec: 1 },
    { blockIndex: 2, startSec: 2 }, // ancestor-only blockquote -> start of next real audio
    { blockIndex: 3, startSec: 2 },
  ]);
  assert.strictEqual(status.durationSec, 3, 'three spoken blocks x 1.0s');
});

test('T7: synthesizing chapter 0 auto-prepares chapter 1 (one chapter ahead)', async () => {
  const status1 = await pollStatus(1, 'ready');
  assert.strictEqual(status1.status, 'ready', 'chapter 1 should be prepared one-ahead without an explicit ensure');
});

test('T9: GET /book/:id/tts/:spineIndex serves audio/mp4 with byte ranges; /blocks serves JSON', async () => {
  const full = await fetch(`${base}/book/${bookId}/tts/0`);
  assert.strictEqual(full.status, 200);
  assert.strictEqual(full.headers.get('content-type'), 'audio/mp4');
  assert.strictEqual(full.headers.get('accept-ranges'), 'bytes', 'sendFile advertises ranges');

  const ranged = await fetch(`${base}/book/${bookId}/tts/0`, { headers: { Range: 'bytes=0-9' } });
  assert.strictEqual(ranged.status, 206, 'a Range request returns 206');

  const blocksRes = await fetch(`${base}/book/${bookId}/tts/0/blocks`);
  assert.strictEqual(blocksRes.status, 200);
  assert.ok(Array.isArray(await blocksRes.json()));
});

test('T9: a non-canonical index ("00") addresses the SAME cache key as ensure normalized it', async () => {
  // chapter 0 is already ready; the serve route must normalize "00" -> 0 and
  // find the file ensure synthesized under the numeric index (cache-key parity).
  const res = await fetch(`${base}/book/${bookId}/tts/00`);
  assert.strictEqual(res.status, 200, 'a leading-zero index must resolve to the same cached audio, not 404');
  const status = await (await fetch(`${base}/api/books/${bookId}/tts/00/status`)).json();
  assert.strictEqual(status.status, 'ready', 'status normalizes the index too');
});

test('T9: unknown book / out-of-range chapter -> 404; not-yet-synthesized file -> 404', async () => {
  assert.strictEqual((await fetch(`${base}/book/nope/tts/0`)).status, 404);
  assert.strictEqual((await fetch(`${base}/book/${bookId}/tts/99`)).status, 404);
  assert.strictEqual((await fetch(`${base}/book/${bookId}/tts/99/ensure`, { method: 'POST' })).status, 404);
  // Chapter 2 exists but nothing requested it yet (and one-ahead only reached 1).
  const notReady = await fetch(`${base}/book/${bookId}/tts/2`);
  assert.strictEqual(notReady.status, 404, 'a chapter with no cache file 404s until synthesized');
});

test('T8: synthesis DEFERS while a yt-dlp download/poll is active, then proceeds', async () => {
  // Force the defer gate true; a fresh chapter must NOT reach ready.
  ytdlp.isHeavyJobActive = () => true;
  await fetch(`${base}/book/${bookId}/tts/2/ensure`, { method: 'POST' });
  const deferred = await pollStatus(2, 'ready', 800);
  assert.notStrictEqual(deferred.status, 'ready', 'must not synthesize while a download is active');
  assert.ok(['pending', 'processing', 'none'].includes(deferred.status));

  // Release the gate; it now proceeds.
  ytdlp.isHeavyJobActive = () => false;
  const proceeded = await pollStatus(2, 'ready');
  assert.strictEqual(proceeded.status, 'ready', 'synthesis resumes once downloads are idle');
});

test('an image-only chapter (no speakable text) settles to "failed", never stuck "processing"', async () => {
  await fetch(`${base}/book/${bookId}/tts/3/ensure`, { method: 'POST' });
  const status = await pollStatus(3, 'ready'); // pollStatus returns on ready OR failed
  assert.strictEqual(status.status, 'failed', 'a chapter with nothing to speak must end failed, not hang in processing');
  assert.strictEqual(status.durationSec, 0, 'and says there is nothing to read (the reader goes past it), unlike an engine failure');
});

test('T12: boot reconcile clears a stale "processing" and a file-less "ready", keeps a valid ready', async () => {
  // A crashed-mid-synth 'processing' entry + a 'ready' whose file was deleted.
  await updateDatabase(() => booksDb.mutate((db) => {
    const ns = booksStore.ensureBooks(db);
    ns.audio.ghost = { 0: { status: 'processing', key: 'nofile-processing' } };
    ns.audio[bookId] = ns.audio[bookId] || {};
    ns.audio[bookId]['5'] = { status: 'ready', key: 'nofile-ready', durationSec: 9 };
    return true;
  }));
  const left = path.join(process.env.DATA_DIR, 'tts-cache', '.tmp-somekey-abc1'); // a chapter's pieces and parts (v1.418.0)
  fs.mkdirSync(left, { recursive: true }); fs.writeFileSync(path.join(left, 'part0.m4a'), 'x');
  reconcileTtsCacheAtBoot();
  await new Promise((r) => setTimeout(r, 100)); // let the reconcile updateDatabase land
  assert.ok(!fs.existsSync(left), 'a crash leaves no pieces behind');

  const audio = booksDb.read().audio;
  assert.strictEqual(audio.ghost, undefined, 'a stale processing book is swept (and its empty map dropped)');
  assert.strictEqual(audio[bookId] && audio[bookId]['5'], undefined, 'a file-less ready entry is cleared');
  // Chapter 0's genuinely-ready entry (real file on disk) survives.
  assert.ok(audio[bookId] && audio[bookId]['0'] && audio[bookId]['0'].status === 'ready', 'a valid ready entry is kept');
});

test('T12: POST /api/cache/clear purges unprotected tts-cache + resets status, but spares a recently-served chapter', async () => {
  const cacheDir = path.join(process.env.DATA_DIR, 'tts-cache');
  const audioBefore = booksDb.read().audio[bookId];
  const key0 = audioBefore['0'].key; // chapter 0 was served in earlier tests
  const key1 = audioBefore['1'].key; // chapter 1 (one-ahead) was never served
  const m4a0 = path.join(cacheDir, `${key0}.m4a`);
  const m4a1 = path.join(cacheDir, `${key1}.m4a`);
  assert.ok(fs.existsSync(m4a0) && fs.existsSync(m4a1), 'precondition: both chapters have audio');

  await fetch(`${base}/book/${bookId}/tts/0`); // freshly mark chapter 0 as actively served
  const res = await fetch(`${base}/api/cache/clear`, { method: 'POST' });
  assert.strictEqual(res.status, 200);
  await new Promise((r) => setTimeout(r, 100)); // let the audio-reset updateDatabase land

  assert.ok(fs.existsSync(m4a0), 'a recently-served chapter is SPARED (active-stream protection)');
  assert.ok(!fs.existsSync(m4a1), 'an unprotected chapter IS purged');
  const audio = booksDb.read().audio;
  // The spared chapter keeps its status row (truthful while it plays on); the
  // purged chapters' rows are dropped.
  assert.ok(audio[bookId] && audio[bookId]['0'] && audio[bookId]['0'].status === 'ready', 'spared chapter keeps its ready status');
  assert.strictEqual(audio[bookId]['1'], undefined, 'a purged chapter\'s status row is dropped');
});

// ---- v1.417.0 (R11): Re-record narration + Clear narration audio ----------------------------------------------------
// Two books with every chapter cached on disk, a transcode beside them, and nothing recently served unless a test serves it.
const cacheDirOf = () => path.join(process.env.DATA_DIR, 'tts-cache');
async function narrationReady(id, spine) {
  await fetch(`${base}/book/${id}/tts/${spine}/ensure`, { method: 'POST' });
  for (let i = 0; i < 200; i++) {
    const s = await (await fetch(`${base}/api/books/${id}/tts/${spine}/status`)).json();
    if (s.status === 'ready') return booksDb.read().audio[id][String(spine)].key;
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error('never ready');
}
const filesOf = (key) => ['.m4a', '.blocks.json'].map((x) => path.join(cacheDirOf(), key + x));
const onDisk = (key) => filesOf(key).every((p) => fs.existsSync(p));
async function twoBooks(name) {
  const dir = path.join(process.env.DATA_DIR, 'books');
  for (const n of ['a', 'b']) {
    fs.writeFileSync(path.join(dir, `${name}-${n}.epub`), buildEpub({ title: `${name} ${n}`, chapters: ['<p>One.</p>', '<p>Two.</p>', '<p>Three.</p>'] }));
  }
  await scanBooks();
  const items = Object.values(booksDb.read().items);
  return ['a', 'b'].map((n) => items.find((b) => b.filePath.endsWith(`${name}-${n}.epub`)).id);
}

test('R11: Re-record narration deletes THIS book\'s chapters and rows, never another book\'s, and the next Listen makes them again', async () => {
  const [a, b] = await twoBooks('rerec');
  const a0 = await narrationReady(a, 0); const a2 = await narrationReady(a, 2);
  const b0 = await narrationReady(b, 0);
  fs.writeFileSync(path.join(cacheDirOf(), '.tmp-other'), 'x');
  const res = await fetch(`${base}/api/books/${a}/narration`, { method: 'DELETE' });
  assert.strictEqual(res.status, 200);
  const out = await res.json();
  assert.ok(out.removed >= 4, `both files of each chapter (${out.removed})`);
  assert.strictEqual(out.kept, 0);
  assert.ok(!onDisk(a0) && filesOf(a2).every((p) => !fs.existsSync(p)), 'this book\'s audio is gone');
  assert.strictEqual(booksDb.read().audio[a], undefined, 'and its status rows');
  assert.ok(onDisk(b0), 'the other book keeps its audio');
  assert.strictEqual(booksDb.read().audio[b]['0'].status, 'ready', 'and its row');
  assert.ok(fs.existsSync(path.join(cacheDirOf(), '.tmp-other')), 'an in-flight temp is the worker\'s');
  assert.strictEqual(await narrationReady(a, 0), a0, 'made again under the same key');
  assert.ok(onDisk(a0));
});

test('R11: a chapter being streamed is spared, keeps its row, and is made again at the first Listen after it goes idle', async () => {
  const [a] = await twoBooks('spare');
  const k0 = await narrationReady(a, 0); const k1 = await narrationReady(a, 1);
  await fetch(`${base}/book/${a}/tts/0`); // somebody is hearing chapter 0
  const out = await (await fetch(`${base}/api/books/${a}/narration`, { method: 'DELETE' })).json();
  assert.strictEqual(out.kept, 1);
  assert.ok(onDisk(k0), 'never yanked from under a listener');
  assert.strictEqual(booksDb.read().audio[a]['0'].status, 'ready');
  assert.ok(!fs.existsSync(filesOf(k1)[0]), 'the idle chapter went');
  fs.writeFileSync(filesOf(k0)[0], 'OLD VOICE');
  await narrationReady(a, 0);
  assert.strictEqual(fs.readFileSync(filesOf(k0)[0], 'utf8'), 'OLD VOICE', 'still being served: it plays on as it is');
  const realNow = Date.now;
  Date.now = () => realNow() + 11 * 60 * 1000; // the ten minutes pass
  try { await fetch(`${base}/book/${a}/tts/0/ensure`, { method: 'POST' }); } finally { Date.now = realNow; }
  await narrationReady(a, 0);
  assert.notStrictEqual(fs.readFileSync(filesOf(k0)[0], 'utf8'), 'OLD VOICE', 'made again');
  fs.writeFileSync(filesOf(k0)[0], 'NEW VOICE');
  Date.now = () => realNow() + 30 * 60 * 1000;
  try { await narrationReady(a, 0); } finally { Date.now = realNow; }
  assert.strictEqual(fs.readFileSync(filesOf(k0)[0], 'utf8'), 'NEW VOICE', 'once: the next idle Listen keeps it');
});

test('R11: Clear narration audio empties the narration of every book and leaves transcodes alone', async () => {
  const [a, b] = await twoBooks('clearall');
  const ka = await narrationReady(a, 0); const kb = await narrationReady(b, 0);
  const transcodes = path.join(process.env.DATA_DIR, 'transcoded');
  fs.mkdirSync(transcodes, { recursive: true });
  const kept = ['aaaa.mp4', 'bbbb.m4a'].map((n) => path.join(transcodes, n));
  for (const p of kept) fs.writeFileSync(p, 'transcode');
  const temps = ['.tmp-work', 'k.tmp.m4a', 'k.blocks.json.tmp'].map((n) => path.join(cacheDirOf(), n));
  for (const p of temps) fs.writeFileSync(p, 'the worker is writing this');
  const size = async () => (await (await fetch(`${base}/api/cache/size`)).json());
  const before = await size();
  const res = await fetch(`${base}/api/cache/clear-narration`, { method: 'POST' });
  assert.strictEqual(res.status, 200);
  assert.ok(!onDisk(ka) && !onDisk(kb));
  assert.ok(kept.every((p) => fs.existsSync(p)), 'no transcode was touched');
  assert.ok(JSON.stringify(before).length > 2, 'the size read still answers');
  assert.ok(temps.every((p) => fs.existsSync(p)), 'nor a file the worker is writing');
  for (const p of [...kept, ...temps]) fs.unlinkSync(p);
});

test('R11: Clear narration audio re-makes a chapter it had to spare, too', async () => {
  const [a] = await twoBooks('spareall');
  const k = await narrationReady(a, 0);
  await fetch(`${base}/book/${a}/tts/0`);
  const out = await (await fetch(`${base}/api/cache/clear-narration`, { method: 'POST' })).json();
  assert.ok(out.kept >= 1);
  fs.writeFileSync(filesOf(k)[0], 'OLD VOICE');
  const realNow = Date.now;
  Date.now = () => realNow() + 11 * 60 * 1000;
  try { await narrationReady(a, 0); } finally { Date.now = realNow; }
  assert.notStrictEqual(fs.readFileSync(filesOf(k)[0], 'utf8'), 'OLD VOICE');
});

test('R11: files with no status row (a database restored without them) go with the book too', async () => {
  const [a] = await twoBooks('norow');
  const k = await narrationReady(a, 0); await narrationReady(a, 1);
  await updateDatabase(() => booksDb.mutate((db) => { delete booksStore.ensureBooks(db).audio[a]; return true; }));
  await fetch(`${base}/api/books/${a}/narration`, { method: 'DELETE' });
  assert.ok(!onDisk(k));
});

// The stub engine holds while HOLD exists, and records every text it is given.
for (const scope of ['book', 'all', 'other book']) {
  test(`R11: a clear while a chapter is being recorded (${scope})`, async () => {
    const [a, b] = await twoBooks(`mid${scope.replace(' ', '')}`);
    const hold = path.join(binDir, 'HOLD'); const log = path.join(binDir, 'LOG');
    fs.rmSync(log, { force: true }); fs.writeFileSync(hold, '');
    await fetch(`${base}/book/${a}/tts/0/ensure`, { method: 'POST' });
    const spoken = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter((t) => /One\./.test(t)).length : 0);
    try {
      for (let i = 0; i < 200 && !spoken(); i++) await new Promise((r) => setTimeout(r, 20));
      assert.strictEqual(spoken(), 1, 'recording');
      const url = scope === 'all' ? [`${base}/api/cache/clear-narration`, 'POST'] : [`${base}/api/books/${scope === 'book' ? a : b}/narration`, 'DELETE'];
      assert.strictEqual((await fetch(url[0], { method: url[1] })).status, 200);
    } finally { fs.rmSync(hold); }
    for (let i = 0; i < 200; i++) {
      if ((await (await fetch(`${base}/api/books/${a}/tts/0/status`)).json()).status === 'ready') break;
      await new Promise((r) => setTimeout(r, 30));
    }
    assert.ok(onDisk(booksDb.read().audio[a]['0'].key));
    assert.strictEqual(spoken(), scope === 'other book' ? 1 : 2, 'what was half recorded in the old voice is thrown away');
  });
}

test('R11: an unknown book is 404', async () => {
  assert.strictEqual((await fetch(`${base}/api/books/nope/narration`, { method: 'DELETE' })).status, 404);
});
