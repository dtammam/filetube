'use strict';

// [INTEGRATION] v1.416.0 R2/R5 - engine=openai with a URL but NO voice stays
// dark WITHOUT contacting the server, and the boot line names the missing var.

const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

const logLines = [];
for (const m of ['log', 'info', 'warn', 'error']) {
  const orig = console[m].bind(console);
  console[m] = (...args) => { logLines.push(args.map(String).join(' ')); orig(...args); };
}
const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'filetube-fake-ffmpeg-'));
fs.writeFileSync(path.join(binDir, 'ffmpeg'), `#!/bin/bash
if [[ "$1" == "-version" ]]; then echo "ffmpeg test stub"; exit 0; fi
head -c 256 /dev/zero > "\${@: -1}"; exit 0
`, { mode: 0o755 });
// A stub ffmpeg on PATH, so ffmpeg is NOT why the engine is dark (non-vacuity).
process.env.PATH = `${binDir}${path.delimiter}${process.env.PATH}`;
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'filetube-tts-openai-novoice-'));
process.env.FILETUBE_TTS_ENGINE = 'openai';
delete process.env.FILETUBE_TTS_OPENAI_VOICE;

const { test, before, after } = require('node:test');
const assert = require('node:assert');

const hits = [];
const fake = http.createServer((req, res) => { hits.push(req.url); res.end('{}'); });
let srv;
let server;
let base;

before(async () => {
  await new Promise((resolve) => fake.listen(0, '127.0.0.1', resolve));
  process.env.FILETUBE_TTS_OPENAI_URL = `http://127.0.0.1:${fake.address().port}/v1`;
  srv = require('../../server');
  await new Promise((resolve) => { server = srv.app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  require('../helpers/auth').authenticateFetch(server, base);
});
after(async () => {
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
  fake.closeAllConnections?.();
  await new Promise((r) => fake.close(r));
});

test('no voice: dark, the server is never contacted, the boot line names FILETUBE_TTS_OPENAI_VOICE', async () => {
  assert.strictEqual(await srv.startTtsServerProbe(), false, 'not configured: the probe declines');
  await new Promise((r) => setTimeout(r, 100));
  assert.deepStrictEqual(hits, [], 'no request reached the server');
  const lines = logLines.filter((l) => l.includes("TTS: engine 'openai'"));
  assert.deepStrictEqual(lines, [`TTS: engine 'openai' needs FILETUBE_TTS_OPENAI_VOICE -- "Listen from Here" disabled (books still work).`]);
  assert.deepStrictEqual(await (await fetch(`${base}/api/books/tts/config`)).json(), { available: false, engine: 'openai' });
});
