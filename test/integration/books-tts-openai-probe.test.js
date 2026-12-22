'use strict';

// [INTEGRATION] v1.416.0 R5 - the boot probe's 401 arm (its own server.js
// process): a server that answers the probe with 401 still LIGHTS the engine
// (any HTTP answer is reachable) and the boot line hints at the key. The
// no-voice arm is books-tts-openai-novoice.test.js.

const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

const logLines = [];
for (const m of ['log', 'info', 'warn', 'error']) {
  const orig = console[m].bind(console);
  console[m] = (...args) => { logLines.push(args.map(String).join(' ')); orig(...args); };
}
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'filetube-tts-openai-probe-'));
process.env.FILETUBE_TTS_ENGINE = 'openai';
process.env.FILETUBE_TTS_OPENAI_VOICE = 'alloy';
delete process.env.FILETUBE_TTS_OPENAI_KEY;

const { test, before, after } = require('node:test');
const assert = require('node:assert');

const hits = [];
const fake = http.createServer((req, res) => { hits.push({ url: req.url, headers: req.headers }); res.statusCode = 401; res.end('{"detail":"no key"}'); });
let srv;

before(async () => {
  await new Promise((resolve) => fake.listen(0, '127.0.0.1', resolve));
  process.env.FILETUBE_TTS_OPENAI_URL = `http://127.0.0.1:${fake.address().port}/v1`;
  srv = require('../../server');
});
after(async () => { fake.closeAllConnections?.(); await new Promise((r) => fake.close(r)); });

test('a 401 on the probe lights the engine and the boot line hints at FILETUBE_TTS_OPENAI_KEY; no key = no Authorization header', async () => {
  assert.strictEqual(await srv.ttsServerProbe, true);
  assert.deepStrictEqual(hits.map((h) => h.url), ['/v1/models']);
  assert.ok(!('authorization' in hits[0].headers), 'keyless config sends no Authorization');
  const lines = logLines.filter((l) => l.includes("TTS engine 'openai'"));
  assert.deepStrictEqual(lines, [`TTS engine 'openai' at 127.0.0.1:${fake.address().port} is reachable -- "Listen from Here" enabled (it answered the probe with HTTP 401: check FILETUBE_TTS_OPENAI_KEY).`]);
});
