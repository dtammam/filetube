'use strict';

// [INTEGRATION] v1.416.0 - "Listen from Here" through an OpenAI-compatible TTS
// SERVER (FILETUBE_TTS_ENGINE=openai), end to end through the reader's REAL
// routes (config, ensure, status, serve, blocks, /api/stats) against a FAKE
// local server (http.createServer in this process). The fake answers like
// Kokoro-FastAPI's default: a CHUNKED WAV whose RIFF and data sizes are the
// 0xFFFFFFFF placeholders a streaming writer leaves (24 kHz mono 16-bit, exactly
// 1.000 s per block), so the block timings prove the worker reads that shape.
// ffmpeg is a stub on PATH (CI has none), as in books-tts.test.js.
//
// The KEY is a canary: every console line, every API response, every status
// row and every byte under DATA_DIR is checked for it.

const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

const KEY = 'sk-CANARY-7f3a9c-do-not-leak';

// Capture every console line from the very start (the boot probe logs too).
const logLines = [];
for (const m of ['log', 'info', 'warn', 'error']) {
  const orig = console[m].bind(console);
  console[m] = (...args) => {
    logLines.push(args.map((a) => (a instanceof Error ? `${a.message} ${a.stack}` : (typeof a === 'string' ? a : require('node:util').inspect(a)))).join(' '));
    orig(...args);
  };
}

const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'filetube-fake-openai-tts-'));
fs.writeFileSync(path.join(binDir, 'ffmpeg'), `#!/bin/bash
if [[ "$1" == "-version" ]]; then echo "ffmpeg test stub"; exit 0; fi
head -c 256 /dev/zero > "\${@: -1}"; exit 0
`, { mode: 0o755 });
process.env.PATH = `${binDir}${path.delimiter}${process.env.PATH}`;
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'filetube-tts-openai-'));
process.env.FILETUBE_TTS_ENGINE = 'openai';
process.env.FILETUBE_TTS_OPENAI_MODEL = 'kokoro';
process.env.FILETUBE_TTS_OPENAI_VOICE = 'af_bella';
process.env.FILETUBE_TTS_OPENAI_KEY = KEY;
process.env.FILETUBE_TTS_WORK_KEEP_MS = '60'; // a chapter's work dir stays this long after it ended; production is 10 min
process.env.FILETUBE_TTS_OPENAI_TIMEOUT_MS = '400'; // the hang test; production is 120 s
process.env.FILETUBE_TTS_OPENAI_MAX_BYTES = String(256 * 1024); // the huge test; production is 64 MB

const { test, before, after } = require('node:test');
const assert = require('node:assert');

// ---- the fake OpenAI-compatible server -------------------------------------

// A streamed-style WAV in the layout ffmpeg's wav muxer (what Kokoro's PyAV
// writer drives) emits on a pipe, measured with the static ffmpeg: RIFF, fmt,
// a LIST/INFO chunk (ISFT encoder tag), then data; RIFF size and data size are
// the 0xFFFFFFFF placeholders. HEADER_BYTES = 78 (12 + 24 + 34 + 8).
const HEADER_BYTES = 78;
function streamedWav(seconds) {
  const rate = 24000;
  const dataSize = rate * 2 * seconds;
  const head = Buffer.alloc(HEADER_BYTES);
  head.write('RIFF', 0); head.writeUInt32LE(0xFFFFFFFF, 4); head.write('WAVE', 8);
  head.write('fmt ', 12); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34);
  head.write('LIST', 36); head.writeUInt32LE(26, 40); head.write('INFOISFT', 44); head.writeUInt32LE(14, 52);
  head.write('Lavf61.7.100', 56); // 12 chars + 2 NUL pad = 14
  head.write('data', 70); head.writeUInt32LE(0xFFFFFFFF, 74);
  return Buffer.concat([head, Buffer.alloc(dataSize)]);
}

let mode = 'ok';
const speechRequests = []; // {method, url, headers, body}
const redirectHits = [];
const probeHits = [];
let hung = [];
let endlessTicks = 0;
let endlessClosedAtTick = null;
const fake = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (d) => { raw += d; });
  req.on('end', () => {
    if (req.url === '/elsewhere') { redirectHits.push({ headers: req.headers }); res.end('moved'); return; }
    if (req.method === 'GET' && req.url === '/v1/models') {
      // ANY HTTP answer proves reachability, a server without /models (404) too.
      probeHits.push({ headers: req.headers });
      res.statusCode = 404; res.end('no models route');
      return;
    }
    if (req.method !== 'POST' || req.url !== '/v1/audio/speech') { res.statusCode = 404; res.end('nope'); return; }
    let body = null;
    try { body = JSON.parse(raw); } catch (_) { /* recorded as null */ }
    speechRequests.push({ method: req.method, url: req.url, headers: req.headers, body, mode });
    if (mode === 'ok') {
      // Chunked (no Content-Length), header first then the samples in pieces.
      const wav = streamedWav(1);
      res.writeHead(200, { 'Content-Type': 'audio/wav', 'Transfer-Encoding': 'chunked' });
      res.write(wav.subarray(0, HEADER_BYTES));
      for (let o = HEADER_BYTES; o < wav.length; o += 8192) res.write(wav.subarray(o, o + 8192));
      res.end();
    } else if (mode === 'sized') {
      const wav = streamedWav(1);
      wav.writeUInt32LE(wav.length - 8, 4); wav.writeUInt32LE(wav.length - HEADER_BYTES, 74); // real sizes
      res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': wav.length });
      res.end(wav);
    } else if (mode === 'error500') {
      // A hostile server that ECHOES the Authorization header into its error body.
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ detail: `boom; you sent ${req.headers.authorization}` }));
    } else if (mode === 'error500-endless') {
      // A 500 whose body never ends (gate r1 A1): only the first 4 KB is read.
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.on('error', () => {});
      res.write('endless-start ');
      endlessTicks = 0;
      const iv = setInterval(() => { endlessTicks++; res.write(Buffer.alloc(65536, 0x61)); }, 5);
      res.on('close', () => { clearInterval(iv); endlessClosedAtTick = endlessTicks; });
      hung.push(res);
    } else if (mode === 'error500-straddle') {
      // The key echoed so the 4096-byte capture cap CUTS it (gate r1 A2): a run
      // of newlines collapses away, so a cut prefix would land in the snippet.
      const pre = 'x' + '\n'.repeat(4096 - 1 - 'Bearer '.length - 9);
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end(`${pre}Bearer ${KEY} and more text after the key`);
    } else if (mode === 'hang') {
      hung.push(res); // never answers
    } else if (mode === 'huge') {
      res.writeHead(200, { 'Content-Type': 'audio/wav', 'Transfer-Encoding': 'chunked' });
      const wav = streamedWav(1);
      res.write(wav.subarray(0, HEADER_BYTES));
      let sent = 0;
      const pump = () => {
        while (sent < 4 * 1024 * 1024) {
          sent += 65536;
          if (!res.write(Buffer.alloc(65536))) { res.once('drain', pump); return; }
        }
        res.end();
      };
      res.on('error', () => {});
      pump();
    } else if (mode === 'declared-huge') {
      // Declares more than the cap up front: refused before the body is read.
      res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': 1048576 });
      res.on('error', () => {});
      res.end(Buffer.alloc(1048576));
    } else if (mode === 'riff-avi') {
      // RIFF, but not WAVE (an AVI header): refused.
      const b = Buffer.alloc(64); b.write('RIFF', 0); b.writeUInt32LE(56, 4); b.write('AVI ', 8);
      res.writeHead(200, { 'Content-Type': 'audio/wav' });
      res.end(b);
    } else if (mode === 'error400') {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'input too long' } }));
    } else if (mode === 'html') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html>not audio</html>');
    } else if (mode === 'redirect') {
      res.writeHead(307, { Location: `http://127.0.0.1:${fake.address().port}/elsewhere` });
      res.end();
    }
  });
});

let srv; // server.js exports
let server;
let base;
let bookId;

before(async () => {
  await new Promise((resolve) => fake.listen(0, '127.0.0.1', resolve));
  process.env.FILETUBE_TTS_OPENAI_URL = `http://127.0.0.1:${fake.address().port}/v1/`; // trailing slash on purpose
  srv = require('../../server');
  const { app, updateDatabase, scanBooks, booksDb } = srv;
  const booksStore = require('../../lib/books/store');
  const { buildEpub } = require('../helpers/build-zip');
  const booksDir = path.join(process.env.DATA_DIR, 'books');
  fs.mkdirSync(booksDir, { recursive: true });
  // Chapter 0: two spoken blocks; chapter 1: the one-ahead. Chapters 2..24 are
  // one paragraph each, for the failure modes (a failure never prefetches).
  const chapters = ['<p>First para.</p><p>Second para.</p>', '<p>Chapter two.</p>'];
  for (let i = 2; i < 25; i++) chapters.push(`<p>Chapter ${i + 1}.</p>`);
  fs.writeFileSync(path.join(booksDir, 'served.epub'), buildEpub({ title: 'Served', chapters }));
  await updateDatabase(() => booksDb.mutate((db) => { booksStore.ensureBooks(db).folders = [booksDir]; return true; }));
  await scanBooks();
  bookId = Object.keys(booksDb.read().items)[0];
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  require('../helpers/auth').authenticateFetch(server, base);
  assert.strictEqual(probeHits.length, 0, 'loading server.js sends no probe (v1.416.1: it starts after the listen)');
  assert.strictEqual(await srv.startTtsServerProbe(), true, 'the probe reached the fake server');
  await new Promise((r) => setTimeout(r, 100)); // the ffmpeg probe
});

after(async () => {
  for (const r of hung) { try { r.destroy(); } catch (_) { /* gone */ } }
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
  fake.closeAllConnections?.();
  await new Promise((resolve) => fake.close(resolve));
});

async function pollStatus(spineIndex, want, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const body = await (await fetch(`${base}/api/books/${bookId}/tts/${spineIndex}/status`)).json();
    if (want.includes(body.status) || Date.now() > deadline) return body;
    await new Promise((res) => setTimeout(res, 30));
  }
}
const ensure = async (i) => (await fetch(`${base}/book/${bookId}/tts/${i}/ensure`, { method: 'POST' })).json();

test('boot: the probe logged the HOST only, config and Stats report the openai engine as available', async () => {
  const host = `127.0.0.1:${fake.address().port}`;
  const bootLines = logLines.filter((l) => l.includes("TTS engine 'openai'"));
  assert.deepStrictEqual(bootLines, [`TTS engine 'openai' at ${host} is reachable.`], 'one boot line naming the host');
  assert.strictEqual(probeHits.length, 1, 'one probe, GET /v1/models');
  assert.strictEqual(probeHits[0].headers.authorization, `Bearer ${KEY}`, 'the probe carries the key (same origin, redirect not followed)');
  const cfg = await (await fetch(`${base}/api/books/tts/config`)).json();
  assert.deepStrictEqual(cfg, { available: true, engine: 'openai' }, 'never the URL or the key');
  const stats = await (await fetch(`${base}/api/stats`)).json();
  assert.deepStrictEqual(stats.system.tts, { available: true, engine: 'openai', version: null });
});

test('ensure -> pending -> ready through the server: the m4a and blocks.json exist, timings come from the streamed WAV', async () => {
  const e = await ensure(0);
  assert.ok(['pending', 'ready'].includes(e.status));
  // R6: the key folds in engine + model + voice + rate + ttsRev, not the URL.
  const { READER_TTS_REV } = require('../../lib/books/tts-chunk');
  const expected = crypto.createHash('sha1').update(`${bookId}:0:openai:${JSON.stringify(['kokoro', 'af_bella'])}:1:${READER_TTS_REV}`).digest('hex');
  assert.strictEqual(e.key, expected);
  const st = await pollStatus(0, ['ready', 'failed']);
  assert.strictEqual(st.status, 'ready', JSON.stringify(st));
  const cacheDir = path.join(process.env.DATA_DIR, 'tts-cache');
  assert.ok(fs.existsSync(path.join(cacheDir, `${e.key}.m4a`)));
  const blocks = JSON.parse(fs.readFileSync(path.join(cacheDir, `${e.key}.blocks.json`), 'utf8'));
  // Two blocks of exactly 1.000 s each, read through the 0xFFFFFFFF placeholder sizes.
  assert.deepStrictEqual(blocks, [{ blockIndex: 0, startSec: 0 }, { blockIndex: 1, startSec: 1 }]);
  assert.strictEqual(st.durationSec, 2);

  // The requests the server got: path, method, headers, body (R1, R4).
  const reqs = speechRequests.filter((r) => r.body && r.body.input && /para/.test(r.body.input));
  assert.strictEqual(reqs.length, 2, 'one request per spoken block');
  for (const r of reqs) {
    assert.strictEqual(r.method, 'POST');
    assert.strictEqual(r.url, '/v1/audio/speech', 'trailing slash on the base joined cleanly');
    assert.strictEqual(r.headers.authorization, `Bearer ${KEY}`);
    assert.match(r.headers['content-type'], /^application\/json/);
    assert.deepStrictEqual(Object.keys(r.body).sort(), ['input', 'model', 'response_format', 'speed', 'stream', 'voice']);
    assert.strictEqual(r.body.model, 'kokoro');
    assert.strictEqual(r.body.voice, 'af_bella');
    assert.strictEqual(r.body.response_format, 'wav');
    assert.strictEqual(r.body.speed, 1);
  }
  assert.deepStrictEqual(reqs.map((r) => r.body.input), ['First para.', 'Second para.']);

  // The reader's serve + blocks routes answer.
  const audio = await fetch(`${base}/book/${bookId}/tts/0`);
  assert.strictEqual(audio.status, 200);
  assert.strictEqual(audio.headers.get('content-type'), 'audio/mp4');
  await audio.arrayBuffer();
  const br = await fetch(`${base}/book/${bookId}/tts/0/blocks`);
  assert.strictEqual(br.status, 200);
  assert.deepStrictEqual(await br.json(), blocks);

  // One chapter ahead still works.
  assert.strictEqual((await pollStatus(1, ['ready', 'failed'])).status, 'ready', 'chapter 1 prepared one-ahead');
});

test('a sized (non-streamed) WAV reads the same', async () => {
  mode = 'sized';
  await ensure(2);
  const st = await pollStatus(2, ['ready', 'failed']);
  assert.strictEqual(st.status, 'ready');
  assert.strictEqual(st.durationSec, 1);
  await pollStatus(3, ['ready', 'failed']); // drain the one-ahead before switching mode
});

async function failsThenRetries(chapter, failMode, messageRe) {
  mode = failMode;
  const before = logLines.length;
  await ensure(chapter);
  const st = await pollStatus(chapter, ['ready', 'failed']);
  assert.strictEqual(st.status, 'failed', `${failMode} marks the chapter failed`);
  const lines = logLines.slice(before).filter((l) => l.includes('TTS synthesis failed'));
  assert.strictEqual(lines.length, 1, `one failure line for ${failMode}: ${JSON.stringify(logLines.slice(before))}`);
  assert.match(lines[0], messageRe);
  // Availability did NOT flip: the next ensure is accepted and retries.
  assert.strictEqual((await (await fetch(`${base}/api/books/tts/config`)).json()).available, true);
  mode = 'ok';
  const again = await ensure(chapter);
  assert.ok(['pending', 'ready'].includes(again.status), 'a failed chapter is re-queued');
  assert.strictEqual((await pollStatus(chapter, ['ready', 'failed'])).status, 'ready', 'retry succeeds');
  await pollStatus(chapter + 1, ['ready', 'failed']); // drain the one-ahead
  const temps = () => fs.readdirSync(path.join(process.env.DATA_DIR, 'tts-cache')).filter((n) => n.startsWith('.tmp-') || n.endsWith('.part'));
  let left = temps();
  for (const end = Date.now() + 3000; left.length && Date.now() < end; left = temps()) await new Promise((r) => setTimeout(r, 20)); // FILETUBE_TTS_WORK_KEEP_MS
  assert.deepStrictEqual(left, [], 'no temp left behind');
  return lines[0];
}

test('a 500 fails the chapter with the status and a key-free body; the next ensure retries', async () => {
  const line = await failsThenRetries(4, 'error500', /returned HTTP 500: .*boom; you sent Bearer \[redacted\]/);
  assert.ok(!line.includes(KEY));
});

test('a hung server times out (the named timeout), fails the chapter, and the next ensure retries', async () => {
  await failsThenRetries(6, 'hang', /request failed: timed out after 400 ms/);
  assert.strictEqual(speechRequests.filter((r) => r.mode === 'hang').length, 1, 'a server that hangs is not asked twice');
});

test('a reply past the size cap fails the chapter and leaves no file', async () => {
  await failsThenRetries(8, 'huge', /sent more than 262144 bytes for one block/);
});

test('a 500 with an endless body: only its first 4 KB is read, the chapter fails with that text (not a timeout)', async () => {
  const line = await failsThenRetries(20, 'error500-endless', /returned HTTP 500: endless-start a+$/);
  assert.ok(!/timed out/.test(line));
  assert.ok(line.length < 400, 'the snippet is capped');
  // The client CANCELS after 4 KB, so the connection closes within a few 5 ms
  // ticks; reading the whole body would keep it open to the 400 ms timeout
  // (~80 ticks). Bound loosely for a loaded box.
  assert.ok(endlessClosedAtTick !== null && endlessClosedAtTick < 40, `the endless body was read for ${endlessClosedAtTick} ticks`);
});

test('a key the capture cap cuts is still redacted: no prefix of it reaches the log', async () => {
  const line = await failsThenRetries(22, 'error500-straddle', /returned HTTP 500: x Bearer \[redacted\]$/);
  assert.ok(!line.includes(KEY.slice(0, 5)), `a key prefix leaked: ${line}`);
});

test('a declared Content-Length past the cap is refused before the body is read', async () => {
  await failsThenRetries(14, 'declared-huge', /sent 1048576 bytes for one block \(the cap is 262144\)/);
});

test('a 200 that is not WAV audio fails the chapter, and the temp file descriptor is closed exactly once', async () => {
  // gate r1 A3: an fd closed twice can close ANOTHER file that reused the number.
  const realOpen = fs.openSync;
  const realClose = fs.closeSync;
  const state = new Map(); // fd -> 'open' | 'closed', for fds opened during the window
  const doubleCloses = [];
  let opened = 0;
  fs.openSync = function (...a) {
    const fd = realOpen.apply(fs, a);
    // Any OTHER open that reuses a number makes it someone else's fd: forget it.
    if (String(a[0]).endsWith('.part')) { state.set(fd, 'open'); opened++; } else state.delete(fd);
    return fd;
  };
  fs.closeSync = function (fd) {
    if (state.has(fd)) { if (state.get(fd) !== 'open') doubleCloses.push(fd); state.set(fd, 'closed'); }
    return realClose.call(fs, fd);
  };
  try {
    await failsThenRetries(10, 'html', /did not send WAV audio \(22 bytes, content-type text\/html\)/);
  } finally { fs.openSync = realOpen; fs.closeSync = realClose; }
  assert.ok(opened >= 2, `the spy saw the .part opens (non-vacuity): ${opened}`);
  assert.deepStrictEqual(doubleCloses, [], 'no .part fd closed twice');
});

test('RIFF that is not WAVE (an AVI header) fails the chapter', async () => {
  await failsThenRetries(16, 'riff-avi', /did not send WAV audio \(64 bytes, content-type audio\/wav\)/);
});

test('a 4xx is reported as the HTTP status, never read as audio', async () => {
  await failsThenRetries(18, 'error400', /returned HTTP 400: \{"error":\{"message":"input too long"\}\}/);
});

test('a 3xx redirect is refused: the redirect target never receives the request (or the key)', async () => {
  await failsThenRetries(12, 'redirect', /request failed: /);
  assert.deepStrictEqual(redirectHits, [], 'the redirect was never followed');
});

test('R7: the key appears in no log line, API response, status row, or file under DATA_DIR', async () => {
  assert.ok(logLines.length > 0, 'the console was captured (non-vacuity)');
  assert.ok(logLines.some((l) => l.includes('[redacted]')), 'the hostile echo reached the log, scrubbed (non-vacuity)');
  for (const l of logLines) assert.ok(!l.includes(KEY), `log line leaks the key: ${l}`);
  const responses = [
    await (await fetch(`${base}/api/books/tts/config`)).text(),
    await (await fetch(`${base}/api/stats`)).text(),
    await (await fetch(`${base}/api/books/${bookId}/tts/4/status`)).text(),
    await (await fetch(`${base}/api/books/${bookId}/tts/6/status`)).text(),
    JSON.stringify(await ensure(4)),
  ];
  for (const r of responses) assert.ok(!r.includes(KEY), `a response leaks the key: ${r.slice(0, 200)}`);
  assert.ok(!JSON.stringify(srv.booksDb.read()).includes(KEY), 'books namespace (status rows)');
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name);
    if (d.name.includes(KEY)) assert.fail(`a file NAME carries the key: ${p}`);
    return d.isDirectory() ? walk(p) : [p];
  });
  const files = walk(process.env.DATA_DIR);
  assert.ok(files.length > 3, 'DATA_DIR has files to check (non-vacuity)');
  for (const f of files) assert.ok(!fs.readFileSync(f).includes(KEY), `a file under DATA_DIR holds the key: ${f}`);
});
