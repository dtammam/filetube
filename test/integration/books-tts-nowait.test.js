'use strict';

// [INTEGRATION] v1.418.0 "Listen without the wait": a chapter can be played while it is still being made. Through the
// reader's real routes (ensure, next, part, status, blocks) against a FAKE speech server that holds every request until
// the test lets it go, so the ORDER and the number at once are seen, not timed. Each clip is as long as its text (0.05 s
// a character) and comes the way Dean's relay streams it: several small complete WAV files in a row.

const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'filetube-fake-nowait-'));
fs.writeFileSync(path.join(binDir, 'ffmpeg'), `#!/bin/bash
if [[ "$1" == "-version" ]]; then echo "ffmpeg test stub"; exit 0; fi
head -c 256 /dev/zero > "\${@: -1}"; exit 0
`, { mode: 0o755 });
process.env.PATH = `${binDir}${path.delimiter}${process.env.PATH}`;
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'filetube-nowait-'));
process.env.FILETUBE_TTS_ENGINE = 'openai';
process.env.FILETUBE_TTS_OPENAI_VOICE = 'musey';

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert');

const SEC = 0.05; // of sound per character
function wav(seconds) {
  const size = Math.round(24000 * seconds) * 2;
  const b = Buffer.alloc(44 + size);
  b.write('RIFF', 0); b.writeUInt32LE(36 + size, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(24000, 24); b.writeUInt32LE(48000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(size, 40);
  return b;
}

let auto = false;       // answer at once
let refuseStream = false;
let breakNext = 0;      // drop this many replies half way
let open = [];          // { text, res } not answered yet
let asked = [];         // every request body, in order
let most = 0;           // the most open at once
let gaveUp = [];        // texts whose client went away
const fake = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (d) => { raw += d; });
  req.on('end', () => {
    const body = JSON.parse(raw || '{}');
    if (!body.input) { res.end('{}'); return; }
    asked.push(body);
    if (refuseStream && body.stream) { res.writeHead(400); res.end('unknown field: stream'); return; }
    const job = { text: body.input, res };
    open.push(job);
    most = Math.max(most, open.length);
    res.on('close', () => { if (open.includes(job)) { open = open.filter((j) => j !== job); gaveUp.push(job.text); } });
    if (auto) answer(job);
  });
});
function answer(job) {
  open = open.filter((j) => j !== job);
  job.res.writeHead(200, { 'Content-Type': 'audio/wav' });
  const third = wav(job.text.length * SEC / 4);
  job.res.write(third);
  if (breakNext > 0) { breakNext -= 1; setTimeout(() => job.res.destroy(), 20); return; }
  job.res.write(third);
  job.res.write(third);
  job.res.end(third);
}

const LINE = 'The tide had gone out further than anyone in the village could remember. '; // 73 characters
const para = (name) => `${name} starts here. ${LINE.repeat(5).trim()}`; // 3 pieces or so
const CHAPTERS = 20;
const PARAS = ['alpha', 'bravo', 'cedar', 'delta', 'ember'];

let server; let base; let bookId; let srv;
before(async () => {
  await new Promise((resolve) => fake.listen(0, '127.0.0.1', resolve));
  process.env.FILETUBE_TTS_OPENAI_URL = `http://127.0.0.1:${fake.address().port}/v1`;
  srv = require('../../server');
  const booksDir = path.join(process.env.DATA_DIR, 'books');
  fs.mkdirSync(booksDir, { recursive: true });
  const chapters = Array.from({ length: CHAPTERS }, (_, c) => PARAS.map((n) => `<p>${para(`${n}${c}`)}</p>`).join(''));
  fs.writeFileSync(path.join(booksDir, 'b.epub'), require('../helpers/build-zip').buildEpub({ title: 'NoWait', chapters }));
  await srv.updateDatabase(() => srv.booksDb.mutate((db) => { require('../../lib/books/store').ensureBooks(db).folders = [booksDir]; return true; }));
  await srv.scanBooks();
  bookId = Object.keys(srv.booksDb.read().items)[0];
  await new Promise((resolve) => { server = srv.app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  require('../helpers/auth').authenticateFetch(server, base);
  await until(async () => (await (await fetch(`${base}/api/books/tts/config`)).json()).available);
});
after(async () => {
  auto = true;
  for (const j of open.slice()) answer(j);
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
  fake.closeAllConnections?.();
  await new Promise((resolve) => fake.close(resolve));
});
// Nothing of one test is still being made in the next: let the queue run dry.
beforeEach(async () => {
  auto = true;
  for (const j of open.slice()) answer(j);
  await until(() => { const rows = Object.values(srv.booksDb.parts.audio.get(bookId) || {}); return rows.every((r) => r.status === 'ready' || r.status === 'failed') && !open.length; });
  auto = false; refuseStream = false; breakNext = 0; asked = []; gaveUp = []; most = 0;
});

async function until(fn, what = 'condition', ms = 8000) {
  for (const end = Date.now() + ms; ;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) assert.fail(`timed out waiting for: ${what}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}
const json = async (url, opts) => (await fetch(base + url, opts)).json();
const ensure = (c, q = '') => json(`/book/${bookId}/tts/${c}/ensure${q}`, { method: 'POST' });
const next = (c, q) => json(`/api/books/${bookId}/tts/${c}/next?${q}`);
const ready = (c) => until(async () => (await json(`/api/books/${bookId}/tts/${c}/status`)).status === 'ready', `chapter ${c} ready`);
const held = (n) => until(() => open.length === n, `${n} requests held (now ${open.length})`);
const texts = () => open.map((j) => j.text);

test('Listen from the middle: that paragraph is made first, alone and short, and plays while nothing else is made', async () => {
  await ensure(0, '?block=2');
  await held(1);
  assert.match(open[0].text, /^cedar0 starts here\./);
  assert.ok(open[0].text.length <= 100);
  assert.strictEqual(asked[0].stream, true, 'streamed: the relay gives up on a server that is silent for 20 s');
  assert.strictEqual((await next(0, 'block=2')).part, null, 'nothing yet, said honestly');
  const len = open[0].text.length;
  answer(open[0]);
  const { status, part } = await until(async () => { const r = await next(0, 'block=2'); return r.part && r; }, 'the first part');
  assert.strictEqual(status, 'processing');
  assert.strictEqual(part.blocks.length, 1);
  assert.deepStrictEqual([part.blocks[0].blockIndex, part.blocks[0].startSec, part.blocks[0].f0], [2, 0, 0]);
  assert.ok(part.blocks[0].f1 > 0 && part.blocks[0].f1 < 1);
  assert.deepStrictEqual(part.next.block, 2);
  assert.ok(part.next.char >= len);
  assert.deepStrictEqual(part.spoken, [0, 1, 2, 3, 4]);
  assert.ok(Math.abs(part.durationSec - len * SEC) < 0.01, 'all four small files of the stream count');
  const audio = await fetch(`${base}/book/${bookId}/tts/0/part/${part.work}/${part.from}`, { headers: { Range: 'bytes=0-9' } });
  assert.deepStrictEqual([audio.status, audio.headers.get('content-type'), audio.headers.get('content-range')], [206, 'audio/mp4', 'bytes 0-9/256']);
  await audio.arrayBuffer();
  for (const bad of [`${part.work}/${part.from + 1}`, `nope/${part.from}`, `${part.work}/x`, `${part.work}/..%2f..`]) {
    assert.strictEqual((await fetch(`${base}/book/${bookId}/tts/0/part/${bad}`)).status, 404, bad);
  }
  assert.strictEqual((await fetch(`${base}/book/${bookId}/tts/1/part/${part.work}/${part.from}`)).status, 404, 'another chapter\'s url');
});

test('two pieces go alone, then four at once and never more; reading order from the asked paragraph, then what came before', async () => {
  await ensure(2, '?block=3');
  await held(1); answer(open[0]);
  await held(1); answer(open[0]);
  await held(4);
  await new Promise((r) => setTimeout(r, 60));
  assert.strictEqual(most, 4);
  while (asked.length < 15 || open.length) {
    if (open.length) answer(open[0]);
    await new Promise((r) => setTimeout(r, 10));
    if ((await json(`/api/books/${bookId}/tts/2/status`)).status === 'ready') break;
  }
  await ready(2);
  assert.ok(most <= 4);
  const mine = asked.map((b) => b.input).slice(0, asked.findIndex((b) => /alpha3/.test(b.input)));
  const starts = mine.filter((t) => /starts here/.test(t)).map((t) => t.split(' ')[0]);
  assert.deepStrictEqual(starts, ['delta2', 'ember2', 'alpha2', 'bravo2', 'cedar2']);
  assert.ok(mine.every((t) => t.length <= 220));
});

test('part after part, without a gap or a repeat, to the chapter\'s end; the finished chapter is their sum', async () => {
  auto = true;
  await ensure(4, '?block=1');
  let q = 'block=1'; let sound = 0; const seen = [];
  for (;;) {
    const r = await until(async () => { const got = await next(4, q); return (got.part || got.status === 'ready') && got; }, 'the next part');
    if (!r.part) break;
    sound += r.part.durationSec;
    for (const b of r.part.blocks) seen.push([b.blockIndex, b.f0, b.f1]);
    if (!r.part.next) break;
    q = `block=${r.part.next.block}&char=${r.part.next.char}`;
  }
  for (let i = 1; i < seen.length; i++) {
    const [a, b] = [seen[i - 1], seen[i]];
    if (a[0] === b[0]) assert.ok(b[1] > a[2] - 1e-9 && b[1] - a[2] < 0.01, 'goes on where it stopped');
    else assert.deepStrictEqual([a[2], b[1], b[0]], [1, 0, a[0] + 1]);
  }
  await ready(4);
  const st = await json(`/api/books/${bookId}/tts/4/status`);
  const blocks = await json(`/book/${bookId}/tts/4/blocks`);
  assert.deepStrictEqual(blocks.map((b) => b.blockIndex), [0, 1, 2, 3, 4]);
  const chars = PARAS.reduce((n, name) => n + para(`${name}4`).length, 0); // less the space at each cut
  assert.ok(st.durationSec <= chars * SEC && st.durationSec > (chars - 25) * SEC, `${st.durationSec} vs ${chars * SEC}`);
  if (seen[seen.length - 1][0] === 4 && seen[seen.length - 1][2] === 1) assert.ok(Math.abs(sound - (st.durationSec - blocks[1].startSec)) < 0.1);
  assert.ok(blocks[2].cuts.length > 1 && blocks[2].cuts[0][1] === blocks[2].startSec);
  assert.strictEqual((await next(4, 'block=0')).part, null, 'a ready chapter is played whole');
});

test('another paragraph of the same chapter goes next: the requests in flight are given up, nothing made is made twice', async () => {
  await ensure(6);
  await held(1); answer(open[0]);
  await held(1); answer(open[0]);
  await held(4);
  const was = texts();
  await ensure(6, '?block=4');
  await until(() => gaveUp.length === 4, 'the four in flight were given up');
  await held(1);
  assert.match(open[0].text, /^ember6/);
  assert.deepStrictEqual(gaveUp.slice().sort(), was.sort());
  await ensure(6, '?block=4');
  await new Promise((r) => setTimeout(r, 60));
  assert.strictEqual(gaveUp.length, 4, 'asking again for what is being made changes nothing');
  auto = true; for (const j of open.slice()) answer(j);
  await ready(6);
  const twice = asked.map((b) => b.input).filter((t, i, all) => /6 starts/.test(t) && all.indexOf(t) !== i && !was.includes(t));
  assert.deepStrictEqual(twice, []);
});

test('back to a paragraph that is made: what follows it is made next, and nothing in flight is given up', async () => {
  await ensure(16, '?block=0');
  await held(1);
  answer(open[0]); await held(1); // alpha16's first piece is made
  await ensure(16, '?block=1');
  await until(() => /^bravo16/.test(texts()[0] || ''), 'bravo');
  answer(open[0]); await held(1); answer(open[0]);
  await held(4); // cedar and delta
  const before = asked.length; gaveUp = [];
  await ensure(16, '?block=0');
  answer(open[0]);
  await until(() => asked.length > before, 'the next request');
  assert.ok(para('alpha16').includes(asked[before].input), `not the paragraph after the ones in flight: ${asked[before].input}`);
  assert.deepStrictEqual(gaveUp, []);
});

test('another chapter goes first; the one that gave way goes on after it with what it has. Warming ahead never does that', async () => {
  await ensure(8);
  await held(1); const first = open[0].text; answer(open[0]);
  await held(1);
  await ensure(10, '?ahead=1');
  await new Promise((r) => setTimeout(r, 80));
  assert.match(texts()[0], /^(?!alpha10)/);
  assert.strictEqual(gaveUp.length, 0, 'the reader warming a chapter does not stop this one');
  await ensure(12);
  await until(() => /^alpha12/.test(texts()[0] || ''), 'the asked chapter');
  assert.strictEqual((await json(`/api/books/${bookId}/tts/8/status`)).status, 'pending');
  const { part } = await next(8, 'block=0');
  assert.deepStrictEqual([part.from, part.blocks.length], [0, 1], 'what was made of it can still be played');
  auto = true; for (const j of open.slice()) answer(j);
  await ready(12); await ready(8); await ready(10);
  const firsts = asked.map((b) => b.input).filter((t) => /starts here/.test(t)).map((t) => t.split(' ')[0]);
  assert.ok(firsts.indexOf('alpha10') > firsts.lastIndexOf('ember8'), 'the warmed chapter last');
  assert.strictEqual(asked.filter((b) => b.input === first).length, 1, 'the made piece was kept');
});

test('a reply that breaks half way is asked for once more; a second break fails the chapter, and the next Listen goes on', async () => {
  fs.rmSync(path.join(process.env.DATA_DIR, 'tts-cache'), { recursive: true, force: true });
  await ensure(1);
  await held(1);
  breakNext = 1; const text = open[0].text; answer(open[0]);
  await held(1);
  assert.strictEqual(open[0].text, text);
  answer(open[0]);
  await held(1);
  breakNext = 2; answer(open[0]); await held(1); answer(open[0]);
  await until(async () => (await json(`/api/books/${bookId}/tts/1/status`)).status === 'failed', 'failed');
  auto = true;
  await ensure(1);
  await ready(1);
  assert.strictEqual(asked.filter((b) => b.input === text).length, 2, 'the piece made before the failure was kept');
});

test('narration cleared while a chapter waits its turn: none of its old sound is used', async () => {
  await ensure(3);
  await held(1); const old = open[0].text; answer(open[0]);
  await held(1);
  await ensure(5);
  await until(() => /^alpha5/.test(texts()[0] || ''), 'chapter 5');
  assert.strictEqual((await fetch(`${base}/api/books/${bookId}/narration`, { method: 'DELETE' })).status, 200);
  auto = true; for (const j of open.slice()) answer(j);
  await ready(5); await ready(3);
  assert.strictEqual(asked.filter((b) => b.input === old).length, 2);
});

test('a server that refuses `stream` is asked without it, from then on', async () => {
  auto = true; refuseStream = true;
  await fetch(`${base}/api/books/${bookId}/narration`, { method: 'DELETE' });
  await ensure(7);
  await ready(7);
  assert.strictEqual(asked.filter((b) => b.stream).length, 1);
  assert.ok(asked.length > 10);
});
