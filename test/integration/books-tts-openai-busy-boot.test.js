'use strict';

// [INTEGRATION] v1.416.1 - a healthy TTS server and a FileTube whose boot blocks
// the event loop past the probe timeout (a large library's synchronous boot
// work). v1.416.0 armed AbortSignal.timeout at module load; when the loop came
// free the TIMERS phase ran before POLL, so the abort beat the answer that had
// already arrived and "Listen from Here" stayed dark until the next restart.
// The fake server runs in its OWN process so it really answers meanwhile.

const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { fork } = require('node:child_process');

const PROBE_TIMEOUT_MS = 2000; // production is 10 s (it was 5 s at module load)
const BLOCK_MS = 2600;

const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'filetube-fake-ffmpeg-'));
fs.writeFileSync(path.join(binDir, 'ffmpeg'), `#!/bin/bash
if [[ "$1" == "-version" ]]; then echo "ffmpeg test stub"; exit 0; fi
head -c 256 /dev/zero > "\${@: -1}"; exit 0
`, { mode: 0o755 });
process.env.PATH = `${binDir}${path.delimiter}${process.env.PATH}`;
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'filetube-tts-openai-busy-'));
process.env.FILETUBE_TTS_ENGINE = 'openai';
process.env.FILETUBE_TTS_OPENAI_VOICE = 'alloy';
process.env.FILETUBE_TTS_OPENAI_PROBE_TIMEOUT_MS = String(PROBE_TIMEOUT_MS);
delete process.env.FILETUBE_TTS_OPENAI_KEY;

const { test, before, after } = require('node:test');
const assert = require('node:assert');

let fake;
let host;
let server;
let boot;
let hits = '';

before(async () => {
  fake = fork(path.join(__dirname, '../helpers/fake-tts-server.js'), [], { silent: true });
  const port = await new Promise((resolve) => fake.stdout.on('data', (d) => { hits += d; const m = /port (\d+)\n/.exec(hits); if (m) resolve(m[1]); }));
  host = `127.0.0.1:${port}`;
  process.env.FILETUBE_TTS_OPENAI_URL = `http://${host}/v1`;
});
after(async () => {
  if (boot) boot.kill('SIGKILL');
  fake.kill();
  if (server) {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('a boot that blocks the event loop past the probe timeout still lights Listen', async () => {
  const srv = require('../../server');
  const until = Date.now() + BLOCK_MS;
  while (Date.now() < until) { /* the synchronous boot work */ }
  await new Promise((resolve) => { server = srv.app.listen(0, '127.0.0.1', resolve); });
  const base = `http://127.0.0.1:${server.address().port}`;
  require('../helpers/auth').authenticateFetch(server, base);
  await new Promise((r) => setTimeout(r, 300)); // the ffmpeg probe, and any TTS probe, settle
  assert.deepStrictEqual(await (await fetch(`${base}/api/books/tts/config`)).json(), { available: true, engine: 'openai' });
});

test('a REAL `node server.js` boot, blocked before its listen: the probe starts after the listen and says reachable first time', async () => {
  // The preload burns the loop inside listen(), after every module loaded.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'filetube-tts-openai-realboot-'));
  const preload = path.join(dir, 'block.js');
  fs.writeFileSync(preload, `const { Server } = require('node:net'); const real = Server.prototype.listen;
Server.prototype.listen = function (...a) { const t = Date.now() + ${BLOCK_MS}; while (Date.now() < t); return real.apply(this, a); };`);
  const hitsBefore = hits.split('hit ').length;
  boot = fork(path.join(__dirname, '../../server.js'), [], {
    silent: true, execArgv: ['--require', preload], env: { ...process.env, DATA_DIR: path.join(dir, 'data'), PORT: '0' },
  });
  let out = '';
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no probe line:\n${out}`)), 30000);
    const onData = (d) => { out += d; if (/TTS engine 'openai' at .*\n/.test(out)) { clearTimeout(timer); resolve(); } };
    boot.stdout.on('data', onData);
    boot.stderr.on('data', onData);
    boot.on('exit', (code) => { clearTimeout(timer); reject(new Error(`server.js exited ${code}:\n${out}`)); });
  });
  const lines = out.split('\n');
  const listening = lines.findIndex((l) => l.includes('FileTube server running'));
  const probe = lines.findIndex((l) => l.includes("TTS engine 'openai'"));
  assert.strictEqual(lines[probe], `TTS engine 'openai' at ${host} is reachable.`);
  assert.ok(listening !== -1 && listening < probe, 'the probe ran after the listen');
  await new Promise((r) => setTimeout(r, 300)); // the fake's own pipe may lag the server's
  assert.strictEqual(hits.split('hit ').length - hitsBefore, 1, 'one probe request');
});
