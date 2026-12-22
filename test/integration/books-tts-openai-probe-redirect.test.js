'use strict';

// [INTEGRATION] v1.416.0 R5 - the boot probe's 3xx arm (gate r1 Q5; its own
// server.js process): a probe answered with a redirect still LIGHTS the engine
// (a server is there), is NOT followed, and the boot line says synthesis will
// not follow it either.

const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

const logLines = [];
for (const m of ['log', 'info', 'warn', 'error']) {
  const orig = console[m].bind(console);
  console[m] = (...args) => { logLines.push(args.map(String).join(' ')); orig(...args); };
}
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'filetube-tts-openai-probe3xx-'));
process.env.FILETUBE_TTS_ENGINE = 'openai';
process.env.FILETUBE_TTS_OPENAI_VOICE = 'alloy';
delete process.env.FILETUBE_TTS_OPENAI_KEY;

const { test, before, after } = require('node:test');
const assert = require('node:assert');

const hits = [];
const fake = http.createServer((req, res) => { hits.push({ url: req.url, headers: req.headers }); res.writeHead(308, { Location: 'https://elsewhere.invalid/v1/models' }); res.end(); });
let srv;

before(async () => {
  await new Promise((resolve) => fake.listen(0, '127.0.0.1', resolve));
  process.env.FILETUBE_TTS_OPENAI_URL = `http://127.0.0.1:${fake.address().port}/v1`;
  srv = require('../../server');
});
after(async () => { fake.closeAllConnections?.(); await new Promise((r) => fake.close(r)); });

test('a 308 on the probe lights the engine, is not followed, and the boot line names the redirect', async () => {
  assert.strictEqual(await srv.ttsServerProbe, true);
  assert.deepStrictEqual(hits.map((h) => h.url), ['/v1/models']);
  assert.ok(!('authorization' in hits[0].headers), 'keyless config sends no Authorization');
  const lines = logLines.filter((l) => l.includes("TTS engine 'openai'"));
  assert.deepStrictEqual(lines, [`TTS engine 'openai' at 127.0.0.1:${fake.address().port} is reachable -- "Listen from Here" enabled (it answered the probe with a redirect, HTTP 308, which synthesis will not follow: set FILETUBE_TTS_OPENAI_URL to the final address).`]);
});
