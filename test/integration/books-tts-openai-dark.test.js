'use strict';

// [INTEGRATION] v1.416.0 R5 - the openai engine stays DARK when its server is
// unreachable at boot (a connection refused here), with ONE log line naming
// the host and never the key; ensure answers 503 like any unavailable engine.

const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');

const KEY = 'sk-CANARY-dark-4e1b';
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
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'filetube-tts-openai-dark-'));
process.env.FILETUBE_TTS_ENGINE = 'openai';
process.env.FILETUBE_TTS_OPENAI_VOICE = 'alloy';
process.env.FILETUBE_TTS_OPENAI_KEY = KEY;

const { test, before, after } = require('node:test');
const assert = require('node:assert');

let srv;
let server;
let base;
let deadPort;

before(async () => {
  // A port that was just free and is now closed: connection refused.
  deadPort = await new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
  process.env.FILETUBE_TTS_OPENAI_URL = `http://127.0.0.1:${deadPort}/v1`;
  srv = require('../../server');
  await new Promise((resolve) => { server = srv.app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  require('../helpers/auth').authenticateFetch(server, base);
});

after(async () => {
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
});

test('an unreachable server at boot: dark, one host-only log line, ensure 503, no key anywhere', async () => {
  assert.strictEqual(await srv.ttsServerProbe, false, 'the probe resolved unreachable');
  const lines = logLines.filter((l) => l.includes("TTS engine 'openai'"));
  assert.deepStrictEqual(lines, [`TTS engine 'openai' at 127.0.0.1:${deadPort} is unreachable (ECONNREFUSED) -- "Listen from Here" disabled (books still work).`]);
  const cfg = await (await fetch(`${base}/api/books/tts/config`)).json();
  assert.deepStrictEqual(cfg, { available: false, engine: 'openai' });
  const ensure = await fetch(`${base}/book/anybook/tts/0/ensure`, { method: 'POST' });
  assert.strictEqual(ensure.status, 503);
  const stats = await (await fetch(`${base}/api/stats`)).text();
  assert.ok(!stats.includes(KEY));
  for (const l of logLines) assert.ok(!l.includes(KEY), `log leaks the key: ${l}`);
});
