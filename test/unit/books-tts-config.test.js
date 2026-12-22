'use strict';

// [UNIT] v1.38.0 T3 — pure FILETUBE_TTS_* env parsing (yt-dlp opt-in posture).

const { test } = require('node:test');
const assert = require('node:assert');

const { parseTtsConfig, activeBin } = require('../../lib/books/tts-config');

test('defaults: piper engine, PATH-literal binaries, NO model (opt-in stays dark)', () => {
  const c = parseTtsConfig({});
  assert.strictEqual(c.engine, 'piper');
  assert.strictEqual(c.piperBin, 'piper');
  assert.strictEqual(c.piperModel, null, 'no default model — Piper only lights when a model is configured');
  assert.strictEqual(c.piperConfig, null, 'null lets piper derive <model>.json');
  assert.strictEqual(c.espeakBin, 'espeak-ng');
  assert.strictEqual(c.espeakVoice, 'en');
  assert.strictEqual(activeBin(c), 'piper');
});

test('env overrides are honored; unknown engine falls back to piper', () => {
  const c = parseTtsConfig({
    FILETUBE_TTS_ENGINE: 'espeak-ng',
    FILETUBE_TTS_PIPER_BIN: '/opt/piper/piper',
    FILETUBE_TTS_PIPER_MODEL: '/models/en_US-amy.onnx',
    FILETUBE_TTS_PIPER_CONFIG: '/models/en_US-amy.onnx.json',
    FILETUBE_TTS_ESPEAK_BIN: '/usr/bin/espeak-ng',
    FILETUBE_TTS_ESPEAK_VOICE: 'en-us',
  });
  assert.strictEqual(c.engine, 'espeak-ng');
  assert.strictEqual(c.piperBin, '/opt/piper/piper');
  assert.strictEqual(c.piperModel, '/models/en_US-amy.onnx');
  assert.strictEqual(c.piperConfig, '/models/en_US-amy.onnx.json');
  assert.strictEqual(activeBin(c), '/usr/bin/espeak-ng', 'active engine espeak-ng => espeak binary is probed');

  assert.strictEqual(parseTtsConfig({ FILETUBE_TTS_ENGINE: 'bogus' }).engine, 'piper');
});

test('empty-string env values fall back to defaults (never "" paths)', () => {
  const c = parseTtsConfig({ FILETUBE_TTS_PIPER_BIN: '', FILETUBE_TTS_PIPER_MODEL: '' });
  assert.strictEqual(c.piperBin, 'piper');
  assert.strictEqual(c.piperModel, null);
});

// ---- v1.416.0: the openai engine (an OpenAI-compatible TTS server) ----------

const { openaiConfigured, parseEngineVersion } = require('../../lib/books/tts-config');

test('v1.416.0 openai: selected only by FILETUBE_TTS_ENGINE=openai; the default env is unchanged (piper)', () => {
  assert.strictEqual(parseTtsConfig({ FILETUBE_TTS_ENGINE: 'openai' }).engine, 'openai');
  assert.strictEqual(parseTtsConfig({}).engine, 'piper', 'no env => piper, exactly as before');
  assert.strictEqual(parseTtsConfig({ FILETUBE_TTS_ENGINE: 'OpenAI' }).engine, 'piper', 'exact value only');
  // The openai vars alone never switch the engine.
  const c = parseTtsConfig({ FILETUBE_TTS_OPENAI_URL: 'http://kokoro:8880/v1', FILETUBE_TTS_OPENAI_VOICE: 'af_bella' });
  assert.strictEqual(c.engine, 'piper');
  assert.strictEqual(openaiConfigured(c), false);
});

test('v1.416.0 openai: the five vars parse; model defaults to tts-1; no voice default; key absent => null', () => {
  const c = parseTtsConfig({ FILETUBE_TTS_ENGINE: 'openai', FILETUBE_TTS_OPENAI_URL: 'http://kokoro:8880/v1' });
  assert.strictEqual(c.openaiUrl, 'http://kokoro:8880/v1');
  assert.strictEqual(c.openaiModel, 'tts-1');
  assert.strictEqual(c.openaiVoice, null, 'no default voice');
  assert.strictEqual(c.openaiKey, null, 'no key');
  assert.strictEqual(openaiConfigured(c), false, 'missing voice => not lit');
  assert.strictEqual(activeBin(c), null, 'no binary to spawn');
  assert.strictEqual(parseEngineVersion('openai', 'v 1.2.3'), null, 'no version for a server engine');

  const full = parseTtsConfig({
    FILETUBE_TTS_ENGINE: 'openai',
    FILETUBE_TTS_OPENAI_URL: ' https://tts.example.lan/v1/ ',
    FILETUBE_TTS_OPENAI_MODEL: 'kokoro',
    FILETUBE_TTS_OPENAI_VOICE: 'af_bella',
    FILETUBE_TTS_OPENAI_KEY: 'sk-secret-123',
  });
  assert.strictEqual(full.openaiUrl, 'https://tts.example.lan/v1', 'trimmed, trailing slash dropped');
  assert.strictEqual(full.openaiModel, 'kokoro');
  assert.strictEqual(full.openaiVoice, 'af_bella');
  assert.strictEqual(full.openaiKey, 'sk-secret-123');
  assert.strictEqual(openaiConfigured(full), true);
});

test('v1.416.0 openai: missing URL, empty strings, or a non-http URL => not lit', () => {
  const base = { FILETUBE_TTS_ENGINE: 'openai', FILETUBE_TTS_OPENAI_VOICE: 'alloy' };
  assert.strictEqual(openaiConfigured(parseTtsConfig(base)), false, 'no URL');
  assert.strictEqual(openaiConfigured(parseTtsConfig({ ...base, FILETUBE_TTS_OPENAI_URL: '' })), false);
  assert.strictEqual(openaiConfigured(parseTtsConfig({ ...base, FILETUBE_TTS_OPENAI_URL: 'file:///etc/passwd' })), false);
  assert.strictEqual(openaiConfigured(parseTtsConfig({ ...base, FILETUBE_TTS_OPENAI_URL: 'kokoro:8880/v1' })), false);
  assert.strictEqual(openaiConfigured(parseTtsConfig({ ...base, FILETUBE_TTS_OPENAI_URL: 'http://' })), false);
  assert.strictEqual(openaiConfigured(parseTtsConfig({ ...base, FILETUBE_TTS_OPENAI_URL: 'http://u:sk-x@k:8880/v1' })), false, 'credentials in the URL');
  // gate r1 A6: a query or fragment cannot be joined to /audio/speech.
  assert.strictEqual(openaiConfigured(parseTtsConfig({ ...base, FILETUBE_TTS_OPENAI_URL: 'http://k:8880/v1?x=1' })), false, 'a query');
  assert.strictEqual(openaiConfigured(parseTtsConfig({ ...base, FILETUBE_TTS_OPENAI_URL: 'http://k:8880/v1#f' })), false, 'a fragment');
  assert.strictEqual(openaiConfigured(parseTtsConfig({ ...base, FILETUBE_TTS_OPENAI_URL: 'http://k:8880/v1', FILETUBE_TTS_OPENAI_VOICE: '  ' })), false, 'blank voice');
  const c = parseTtsConfig({ ...base, FILETUBE_TTS_OPENAI_URL: 'http://k:8880/v1', FILETUBE_TTS_OPENAI_MODEL: '', FILETUBE_TTS_OPENAI_KEY: '' });
  assert.strictEqual(c.openaiModel, 'tts-1', 'empty model => default');
  assert.strictEqual(c.openaiKey, null, 'empty key => none');
  // A key pasted with a trailing newline (a common .env slip) is trimmed, else the
  // server sees `Bearer sk-x\n` and refuses it.
  assert.strictEqual(parseTtsConfig({ ...base, FILETUBE_TTS_OPENAI_KEY: ' sk-x\n' }).openaiKey, 'sk-x');
  assert.strictEqual(parseTtsConfig({ ...base, FILETUBE_TTS_OPENAI_KEY: '   ' }).openaiKey, null, 'blank key => none');
  assert.strictEqual(openaiConfigured(c), true);
});

test('v1.416.0 openai (R7): the key is not enumerable - JSON, spread, keys and inspect never carry it', () => {
  const util = require('node:util');
  const c = parseTtsConfig({
    FILETUBE_TTS_ENGINE: 'openai', FILETUBE_TTS_OPENAI_URL: 'http://k/v1',
    FILETUBE_TTS_OPENAI_VOICE: 'alloy', FILETUBE_TTS_OPENAI_KEY: 'sk-LEAKCANARY',
  });
  assert.strictEqual(c.openaiKey, 'sk-LEAKCANARY', 'readable directly (the request builder)');
  assert.ok(!JSON.stringify(c).includes('LEAKCANARY'), 'JSON.stringify');
  assert.ok(!JSON.stringify({ ...c }).includes('LEAKCANARY'), 'spread');
  assert.ok(!Object.keys(c).includes('openaiKey'), 'Object.keys');
  assert.ok(!util.inspect(c).includes('LEAKCANARY'), 'console.log / util.inspect');
});

test('v1.416.0 envPositiveInt (gate r1 A6/Q6): a positive integer up to max, else the fallback', () => {
  const { envPositiveInt } = require('../../lib/books/tts-config');
  assert.strictEqual(envPositiveInt('400', 120000, 2147483647), 400);
  assert.strictEqual(envPositiveInt(undefined, 120000, 2147483647), 120000);
  assert.strictEqual(envPositiveInt('', 120000, 2147483647), 120000);
  assert.strictEqual(envPositiveInt('-5', 120000, 2147483647), 120000, 'negative');
  assert.strictEqual(envPositiveInt('0', 120000, 2147483647), 120000, 'zero');
  assert.strictEqual(envPositiveInt('1.5', 120000, 2147483647), 120000, 'not an integer');
  assert.strictEqual(envPositiveInt('abc', 120000, 2147483647), 120000, 'text');
  assert.strictEqual(envPositiveInt('4294967296', 120000, 2147483647), 120000, 'past max');
  assert.strictEqual(envPositiveInt('2147483647', 120000, 2147483647), 2147483647, 'max itself');
});
