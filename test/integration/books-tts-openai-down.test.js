'use strict';

// [INTEGRATION] v1.416.1 R1-R3 - the TTS server is DOWN when FileTube starts (a
// connection refused): Listen is lit all the same, the probe only LOGS (one
// host-only line per try, never the key), a chapter asked for meanwhile fails,
// and once the server is up the next ensure reads it. (v1.416.0 went dark here
// until a restart.)

const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const http = require('node:http');

const KEY = 'sk-CANARY-down-4e1b';
const logLines = [];
for (const m of ['log', 'info', 'warn', 'error']) {
  const orig = console[m].bind(console);
  console[m] = (...args) => { logLines.push(args.map((a) => (typeof a === 'string' ? a : require('node:util').inspect(a))).join(' ')); orig(...args); };
}

const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'filetube-fake-ffmpeg-'));
fs.writeFileSync(path.join(binDir, 'ffmpeg'), `#!/bin/bash
if [[ "$1" == "-version" ]]; then echo "ffmpeg test stub"; exit 0; fi
head -c 256 /dev/zero > "\${@: -1}"; exit 0
`, { mode: 0o755 });
process.env.PATH = `${binDir}${path.delimiter}${process.env.PATH}`;
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'filetube-tts-openai-down-'));
process.env.FILETUBE_TTS_ENGINE = 'openai';
process.env.FILETUBE_TTS_OPENAI_VOICE = 'alloy';
process.env.FILETUBE_TTS_OPENAI_KEY = KEY;
process.env.FILETUBE_TTS_OPENAI_PROBE_RETRY_MS = '500'; // production is 30 s

const { test, before, after } = require('node:test');
const assert = require('node:assert');

// One second of silence as a plain sized WAV (24 kHz mono 16-bit).
function wav() {
  const b = Buffer.alloc(44 + 48000);
  b.write('RIFF', 0); b.writeUInt32LE(b.length - 8, 4); b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(24000, 24); b.writeUInt32LE(48000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(48000, 40);
  return b;
}
const fake = http.createServer((req, res) => {
  req.resume();
  req.on('end', () => { if (req.method === 'POST') { res.setHeader('Content-Type', 'audio/wav'); res.end(wav()); } else res.end('{}'); });
});

let srv;
let server;
let base;
let deadPort;
let bookId;

before(async () => {
  // A port that was just free and is now closed: connection refused.
  deadPort = await new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
  process.env.FILETUBE_TTS_OPENAI_URL = `http://127.0.0.1:${deadPort}/v1`;
  srv = require('../../server');
  const booksStore = require('../../lib/books/store');
  const booksDir = path.join(process.env.DATA_DIR, 'books');
  fs.mkdirSync(booksDir, { recursive: true });
  fs.writeFileSync(path.join(booksDir, 'b.epub'), require('../helpers/build-zip').buildEpub({ title: 'B', chapters: ['<p>Hello.</p>'] }));
  await srv.updateDatabase(() => srv.booksDb.mutate((db) => { booksStore.ensureBooks(db).folders = [booksDir]; return true; }));
  await srv.scanBooks();
  bookId = Object.keys(srv.booksDb.read().items)[0];
  await new Promise((resolve) => { server = srv.app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  require('../helpers/auth').authenticateFetch(server, base);
  await new Promise((r) => setTimeout(r, 100)); // the ffmpeg probe
});

after(async () => {
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
  fake.closeAllConnections?.();
  if (fake.listening) await new Promise((resolve) => fake.close(resolve));
});

const probeLines = () => logLines.filter((l) => l.includes("TTS engine 'openai'"));
const config = async () => (await fetch(`${base}/api/books/tts/config`)).json();
const unreachable = (n) => `TTS engine 'openai' at 127.0.0.1:${deadPort} is unreachable (ECONNREFUSED), try ${n} of 3 -- "Listen from Here" stays on; a chapter asked for while the server is down fails and can be retried.`;
async function ensureAndSettle() {
  const e = await fetch(`${base}/book/${bookId}/tts/0/ensure`, { method: 'POST' });
  assert.strictEqual(e.status, 200, 'ensure is accepted, never 503');
  const deadline = Date.now() + 5000;
  for (;;) {
    const st = await (await fetch(`${base}/api/books/${bookId}/tts/0/status`)).json();
    if (['ready', 'failed'].includes(st.status) || Date.now() > deadline) return st.status;
    await new Promise((r) => setTimeout(r, 30));
  }
}

test('down for every try: three host-only log lines, then it stops; Listen and Stats stay available', { timeout: 20000 }, async () => {
  assert.strictEqual(await srv.startTtsServerProbe(), false);
  await new Promise((r) => setTimeout(r, 700)); // past one more retry interval
  assert.deepStrictEqual(probeLines(), [unreachable(1), unreachable(2), unreachable(3)]);
  assert.deepStrictEqual(await config(), { available: true, engine: 'openai' });
  const stats = await (await fetch(`${base}/api/stats`)).json();
  assert.deepStrictEqual(stats.system.tts, { available: true, engine: 'openai', version: null });
});

test('down, a chapter fails; the server comes up: the probe retry says reachable and the next ensure reads it', { timeout: 20000 }, async () => {
  assert.strictEqual(await ensureAndSettle(), 'failed');
  const from = probeLines().length;
  const probe = srv.startTtsServerProbe();
  while (probeLines().length === from) await new Promise((r) => setTimeout(r, 5));
  await new Promise((resolve) => fake.listen(deadPort, '127.0.0.1', resolve));
  assert.strictEqual(await probe, true);
  const lines = probeLines().slice(from);
  assert.strictEqual(lines[0], unreachable(1));
  assert.strictEqual(lines.at(-1), `TTS engine 'openai' at 127.0.0.1:${deadPort} is reachable.`);
  assert.deepStrictEqual(await config(), { available: true, engine: 'openai' });
  assert.strictEqual(await ensureAndSettle(), 'ready');
  const stats = await (await fetch(`${base}/api/stats`)).text();
  assert.ok(!stats.includes(KEY));
  for (const l of logLines) assert.ok(!l.includes(KEY), `log leaks the key: ${l}`);
});
