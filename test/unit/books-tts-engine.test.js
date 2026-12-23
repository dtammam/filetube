'use strict';

// [UNIT] v1.38.0 T5/T6 — pure engine + encode argv builders. Asserts the exact
// (verified-against-source) flag shapes and the rate mapping, with NO binary.

const { test } = require('node:test');
const assert = require('node:assert');

const eng = require('../../lib/books/tts-engine');

// ---- rate mapping ------------------------------------------------------------

test('clampRate: bounds to 0.5..2.0 and defaults garbage to 1.0', () => {
  assert.strictEqual(eng.clampRate(1), 1);
  assert.strictEqual(eng.clampRate(3), 2.0);
  assert.strictEqual(eng.clampRate(0.1), 0.5);
  assert.strictEqual(eng.clampRate(0), 1.0);
  assert.strictEqual(eng.clampRate(-2), 1.0);
  assert.strictEqual(eng.clampRate('nope'), 1.0);
});

test('mapRate: piper uses length_scale = 1/rate (>1 slower), espeak uses wpm = 175*rate', () => {
  assert.deepStrictEqual(eng.mapRate('piper', 1), { lengthScale: 1 });
  assert.deepStrictEqual(eng.mapRate('piper', 2), { lengthScale: 0.5 }); // 2x faster
  assert.deepStrictEqual(eng.mapRate('piper', 0.5), { lengthScale: 2 }); // half speed
  assert.deepStrictEqual(eng.mapRate('espeak-ng', 1), { wpm: 175 });
  assert.deepStrictEqual(eng.mapRate('espeak-ng', 2), { wpm: 350 });
  // Unknown engine falls back to the piper mapping.
  assert.deepStrictEqual(eng.mapRate('whatever', 1), { lengthScale: 1 });
});

// ---- Piper argv (verified: stdin text, --model/--config/--length_scale/--output_file;
// ---- deliberately NO --quiet -- piper1-gpl would speak it as text)

test('buildPiperArgs: exact flag shape; --config omitted when absent; NO --rate and NO --quiet', () => {
  const args = eng.buildPiperArgs({ model: '/m/voice.onnx', wavOut: '/tmp/b0.wav', rate: 1 });
  assert.deepStrictEqual(args, [
    '--model', '/m/voice.onnx',
    '--length_scale', '1',
    '--sentence_silence', '0.4',
    '--output_file', '/tmp/b0.wav',
  ]);
  assert.ok(!args.includes('--rate') && !args.includes('--speed'), 'piper has no --rate/--speed flag');
  // piper1-gpl (the maintained fork) treats an unrecognized flag as SPOKEN
  // TEXT, so --quiet would make it say "quiet" and never read stdin.
  assert.ok(!args.includes('--quiet'), 'NEVER pass --quiet: it is inert-and-worse on piper1-gpl');
});

test('buildPiperArgs: includes --config when given and maps rate to length_scale', () => {
  const args = eng.buildPiperArgs({ model: '/m/v.onnx', config: '/m/v.onnx.json', wavOut: '/o.wav', rate: 2 });
  const ci = args.indexOf('--config');
  assert.ok(ci >= 0 && args[ci + 1] === '/m/v.onnx.json');
  const li = args.indexOf('--length_scale');
  assert.strictEqual(args[li + 1], '0.5');
});

test('buildPiperArgs: text is never an argv token (injection-safe by construction)', () => {
  const args = eng.buildPiperArgs({ model: '/m.onnx', wavOut: '/o.wav', rate: 1 });
  // No positional text; the worker pipes it to stdin. Every token is a flag or a value.
  assert.ok(!args.some((a) => /passwd|; rm|\$\(/.test(a)));
});

// ---- espeak-ng argv ----------------------------------------------------------

test('buildEspeakArgs: --stdin + -v + -s(wpm) + -w, default voice en', () => {
  assert.deepStrictEqual(
    eng.buildEspeakArgs({ wavOut: '/o.wav', rate: 1 }),
    ['--stdin', '-v', 'en', '-s', '175', '-w', '/o.wav'],
  );
  assert.deepStrictEqual(
    eng.buildEspeakArgs({ voice: 'en-us', wavOut: '/o.wav', rate: 2 }),
    ['--stdin', '-v', 'en-us', '-s', '350', '-w', '/o.wav'],
  );
});

// ---- WAV→m4a encode ----------------------------------------------------------

test('buildTtsEncodeArgs: concat demuxer -> mono 96k AAC + faststart, no shell interpolation', () => {
  assert.deepStrictEqual(
    eng.buildTtsEncodeArgs('/tmp/list.txt', '/tmp/out.tmp.m4a'),
    ['-f', 'concat', '-safe', '0', '-i', '/tmp/list.txt',
     '-c:a', 'aac', '-b:a', '96k', '-ac', '1',
     '-movflags', '+faststart',
     '-y', '/tmp/out.tmp.m4a'],
  );
});

// ---- v1.416.0: the OpenAI-compatible speech request (pure, no network) -----

test('v1.416.0 buildOpenAiSpeechRequest: method, path join, JSON body fields, speed = clamped rate', () => {
  for (const base of ['http://kokoro:8880/v1', 'http://kokoro:8880/v1/', 'http://kokoro:8880/v1//']) {
    const { url } = eng.buildOpenAiSpeechRequest({ url: base, model: 'm', voice: 'v', text: 't', rate: 1 });
    assert.strictEqual(url, 'http://kokoro:8880/v1/audio/speech', `join from ${base}`);
  }
  const { url, init } = eng.buildOpenAiSpeechRequest({
    url: 'https://tts.lan/v1', model: 'kokoro', voice: 'af_bella', text: 'Hello "world".\nLine two.', rate: 1.5,
  });
  assert.strictEqual(url, 'https://tts.lan/v1/audio/speech');
  assert.strictEqual(init.method, 'POST');
  assert.strictEqual(init.redirect, 'error', 'never follow a redirect with the request');
  assert.strictEqual(init.headers['Content-Type'], 'application/json');
  const body = JSON.parse(init.body);
  assert.deepStrictEqual(body, {
    model: 'kokoro', voice: 'af_bella', input: 'Hello "world".\nLine two.', response_format: 'wav', speed: 1.5,
  });
  // speed is the CLAMPED rate (R4): our 0.5..2.0 clamp, garbage => 1.
  const speed = (rate) => JSON.parse(eng.buildOpenAiSpeechRequest({ url: 'http://k/v1', model: 'm', voice: 'v', text: 't', rate }).init.body).speed;
  assert.strictEqual(speed(3), 2.0);
  assert.strictEqual(speed(0.1), 0.5);
  assert.strictEqual(speed('nope'), 1.0);
  assert.strictEqual(speed(undefined), 1.0);
  assert.strictEqual(speed(0.75), 0.75);
});

test('v1.416.0 buildOpenAiSpeechRequest: Authorization Bearer only when a key is set', () => {
  const withKey = eng.buildOpenAiSpeechRequest({ url: 'http://k/v1', model: 'm', voice: 'v', key: 'sk-abc', text: 't', rate: 1 });
  assert.strictEqual(withKey.init.headers.Authorization, 'Bearer sk-abc');
  assert.ok(!withKey.init.body.includes('sk-abc'), 'the key is never in the body');
  assert.ok(!withKey.url.includes('sk-abc'), 'the key is never in the URL');
  for (const key of [undefined, null, '']) {
    const r = eng.buildOpenAiSpeechRequest({ url: 'http://k/v1', model: 'm', voice: 'v', key, text: 't', rate: 1 });
    assert.ok(!('Authorization' in r.init.headers), `no Authorization header for key=${JSON.stringify(key)}`);
  }
});

test('v1.416.0 buildOpenAiProbeRequest: GET <base>/models, redirect not followed, key only when set', () => {
  const p = eng.buildOpenAiProbeRequest({ url: 'http://kokoro:8880/v1/', key: 'sk-abc' });
  assert.strictEqual(p.url, 'http://kokoro:8880/v1/models');
  assert.strictEqual(p.init.method, 'GET');
  assert.strictEqual(p.init.redirect, 'manual');
  assert.strictEqual(p.init.headers.Authorization, 'Bearer sk-abc');
  assert.ok(!('Authorization' in eng.buildOpenAiProbeRequest({ url: 'http://k/v1' }).init.headers));
});

test('joinWavs: small WAV files in a row become one with all their sound; a single one is left as it came', () => {
  const { joinWavs } = require('../../lib/books/tts-engine');
  const one = (bytes, { rate = 24000, size = bytes.length, list = false } = {}) => {
    const h = Buffer.alloc(36);
    h.write('RIFF', 0); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
    h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
    const d = Buffer.alloc(8); d.write('data', 0); d.writeUInt32LE(size, 4);
    return Buffer.concat([h, ...(list ? [Buffer.from('LIST\x02\0\0\0ab', 'latin1')] : []), d, Buffer.from(bytes)]);
  };
  assert.deepStrictEqual(joinWavs(Buffer.concat([one([1, 2, 3, 4]), one([5, 6], { list: true }), one([7, 8], { size: 0xFFFFFFFF })])), (() => {
    const whole = one([1, 2, 3, 4, 5, 6, 7, 8]); whole.writeUInt32LE(whole.length - 8, 4); return whole;
  })());
  assert.strictEqual(joinWavs(one([1, 2])), null);
  assert.strictEqual(joinWavs(one([1, 2], { size: 0xFFFFFFFF })), null);
  assert.strictEqual(joinWavs(Buffer.from('not a wav')), null);
  assert.throws(() => joinWavs(Buffer.concat([one([1, 2]), one([3, 4], { rate: 22050 })])), /changed its audio format/);
});

test('joinWavs: a clip in absurdly many chunks is refused, not worked through', () => {
  const head = Buffer.alloc(12); head.write('RIFF', 0); head.write('WAVE', 8);
  const empty = Buffer.alloc(8); empty.write('data', 0);
  assert.throws(() => eng.joinWavs(Buffer.concat([head, ...Array(20001).fill(empty)])), /too many pieces/);
});
