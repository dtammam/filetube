'use strict';

// [UNIT] v1.418.0 js/chapter-parts.js by itself: the chain of parts over a fake element, a fake player and a fake server,
// on a clock the test moves. What the reader and the player do with it is in reader-read-along and player-listening-bar.

const { test, mock, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const { createChapterParts, partSource, CP_ASK_EVERY_MS, CP_GIVE_UP_MS } = require('../../public/js/chapter-parts.js');

const URL0 = '/book/b/tts/0';
const flush = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); };
const pass = async (ms) => { for (let t = 0; t < ms; t += CP_ASK_EVERY_MS) { mock.timers.tick(CP_ASK_EVERY_MS); await flush(); } };
// Paragraph n: 10 s each; a part from block n holds `n` paragraphs.
const partOf = (from, count, last = 9) => ({ work: 'w', from, next: from + count > last ? null : { block: from + count, char: 0 }, spoken: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  blocks: Array.from({ length: count }, (_, i) => ({ blockIndex: from + i, startSec: i * 10, f0: 0, f1: 1 })) });

beforeEach(() => { mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1e9 }); global.window = { FileTubeReadAlong: require('../../public/js/read-along.js') }; });
afterEach(() => { mock.timers.reset(); delete global.window; delete global.fetch; });

function setup(first = partOf(0, 2)) {
  const h = { asks: [], ensures: [], on: [], heard: [], answer: () => ({ status: 'processing', part: null }) };
  const listeners = {};
  const el = { currentTime: 0, duration: 20, playbackRate: 1, paused: false, ended: false, error: null,
    addEventListener: (t, f) => { listeners[t] = f; }, removeEventListener: (t, f) => { if (listeners[t] === f) delete listeners[t]; } };
  const player = { currentId: 'x', src: `${URL0}/part/w/${first.from}`, getSource: () => player.src, pause: () => { el.paused = true; },
    continueWith: (id, src, sec, play) => { player.src = src; h.on.push([src.replace(URL0, ''), sec, play]); Object.assign(el, { currentTime: 0, ended: false, error: null, paused: !play }); return true; } };
  global.fetch = async (url, o) => {
    if (o && o.method === 'POST') { h.ensures.push(url.split('block=')[1]); if (h.ensureFails) throw new Error('down'); return { ok: true }; }
    if (/blocks$/.test(url)) return { ok: true, json: async () => Array.from({ length: 10 }, (_, i) => ({ blockIndex: i, startSec: i * 10 })) };
    const q = /block=(\d+)&char=(\d+)/.exec(url); h.asks.push(Number(q[1]));
    const got = await h.answer(Number(q[1]), Number(q[2]));
    return { ok: true, json: async () => got };
  };
  const chain = createChapterParts({ book: 'b', spine: 0, id: 'x', player: () => player, media: () => el, onChange: (w) => h.heard.push(w) });
  chain.begin(partSource(URL0, first));
  Object.assign(h, { el, player, chain, fire: (t) => listeners[t] && listeners[t](), listeners,
    at: async (t) => { el.currentTime = t; h.fire('timeupdate'); await flush(); },
    end: async () => { Object.assign(el, { currentTime: el.duration, ended: true, paused: true }); const more = chain.ended(); await flush(); return more; },
    breaks: async () => { el.error = { code: 4 }; h.fire('error'); await flush(); } });
  return h;
}

test('asked for 8 s of LISTENING before the end: at double speed that is 16 s of sound', async () => {
  const h = setup();
  await h.at(5);
  assert.deepStrictEqual(h.asks, []);
  h.el.playbackRate = 2;
  await h.at(5);
  assert.deepStrictEqual(h.asks, [2]);
});

test('another paragraph asked for: the part that was ready is forgotten, and so is an answer still on its way', async () => {
  const h = setup();
  h.answer = (b) => ({ status: 'processing', part: partOf(b, 1) });
  await h.at(15); // the next part is ready
  h.chain.goTo(7); await flush();
  assert.deepStrictEqual(h.on.map((x) => x[0]), ['/part/w/7'], 'and the wait ends');

  const g = setup();
  let late; g.answer = (b) => (b === 2 ? new Promise((r) => { late = r; }) : { status: 'processing', part: null });
  await g.at(15);
  g.chain.goTo(7); await flush();
  late({ status: 'processing', part: partOf(2, 1) }); await flush();
  assert.deepStrictEqual([g.on, g.chain.waiting], [[], true]);
});

test('stopped, or another item in the player: nothing is asked, and a late answer changes nothing', async () => {
  for (const how of ['stop', 'song']) {
    const h = setup();
    let late; h.answer = () => new Promise((r) => { late = r; });
    await h.end();
    if (how === 'stop') h.chain.stop(); else h.player.currentId = 'song';
    late({ status: 'processing', part: partOf(2, 1) }); await flush();
    await pass(3000);
    assert.deepStrictEqual([h.on, h.asks.length, h.chain.transport('play'), h.chain.ended()], [[], 1, null, false], how);
    if (how === 'stop') assert.deepStrictEqual(Object.keys(h.listeners), []);
  }
});

test('no answer at all (the network, a server coming back) is "nothing yet": it goes on by itself; two minutes of it is a failure', async () => {
  const h = setup();
  h.answer = () => { throw new Error('offline'); };
  await h.end();
  await pass(30000);
  assert.deepStrictEqual([h.chain.waiting, h.heard], [true, ['waiting']]);
  h.answer = (b) => ({ status: 'processing', part: partOf(b, 1) });
  await pass(CP_ASK_EVERY_MS);
  assert.deepStrictEqual(h.on, [['/part/w/2', 0, true]]);

  const g = setup();
  const err = mock.method(console, 'error', () => {});
  g.answer = () => { throw new Error('offline'); };
  await g.end(); await pass(CP_GIVE_UP_MS + 2000);
  err.mock.restore();
  assert.deepStrictEqual([g.chain.waiting, g.heard], [false, ['waiting', 'failed']]);
});

test('behind somebody else\'s chapter it waits as long as it takes; a server that never gets on with it is given up', async () => {
  const h = setup();
  h.answer = () => ({ status: 'pending', part: null });
  await h.end(); await pass(CP_GIVE_UP_MS * 2);
  assert.strictEqual(h.chain.waiting, true);
  h.answer = () => ({ status: 'processing', part: null });
  await pass(CP_GIVE_UP_MS + 2000);
  assert.deepStrictEqual(h.heard, ['waiting', 'failed']);
});

test('a chapter the server knows nothing of is asked for once more, however often the asking itself fails', async () => {
  const h = setup();
  h.answer = () => ({ status: 'none', part: null }); h.ensureFails = true;
  await h.end(); await pass(5000);
  assert.strictEqual(h.chain.waiting, true);
  h.ensureFails = false; await pass(CP_ASK_EVERY_MS); await pass(CP_ASK_EVERY_MS);
  assert.deepStrictEqual(h.heard, ['waiting', 'failed']);
  assert.ok(h.ensures.every((b) => b === '2'));
});

test('a paragraph that cannot be made: what was on goes on, and to ITS next part', async () => {
  const h = setup();
  await h.at(3);
  h.answer = () => ({ status: 'failed', part: null });
  h.el.paused = false; h.player.pause = () => { h.el.paused = true; h.chain.transport('pause'); };
  h.chain.goTo(7);
  assert.strictEqual(h.chain.wanted, true, 'its own pause is not the listener\'s');
  await flush(); await pass(2000);
  assert.deepStrictEqual(h.heard, ['waiting', 'failed']);
  h.answer = (b) => ({ status: 'processing', part: partOf(b, 1) });
  h.el.paused = false;
  assert.strictEqual(h.chain.transport('play'), null, 'the file on now is fine: the element plays');
  await h.end();
  assert.deepStrictEqual(h.on, [['/part/w/2', 0, true]]);
});

test('a file that will not load is asked for again from the paragraph it was in; twice more, then it is said', async () => {
  const h = setup();
  h.answer = (b) => ({ status: 'processing', part: partOf(b, 2) });
  await h.at(12);
  await h.breaks();
  assert.deepStrictEqual(h.on, [['/part/w/1', 0, true]]);
  await h.breaks(); await h.breaks();
  assert.deepStrictEqual([h.on.length, h.heard.at(-1), h.chain.waiting], [2, 'failed', false]);
  assert.strictEqual(h.chain.transport('play'), true, 'Play tries again');
  await flush();
  assert.deepStrictEqual(h.on.at(-1), ['/part/w/1', 0, true]);
});

test('paused, the part gone, the chapter finished meanwhile: the whole file from there, still paused; Play plays it', async () => {
  const h = setup();
  await h.at(3); h.el.paused = true;
  h.answer = () => ({ status: 'ready', part: null });
  await h.breaks();
  assert.deepStrictEqual(h.on, [['', 0, false]]);
  h.el.paused = true;
  assert.strictEqual(h.chain.transport('play'), null);
  assert.strictEqual(h.chain.more(), false);
  await h.at(42); h.el.paused = false;
  await h.breaks();
  assert.deepStrictEqual(h.on.at(-1), ['', 40, true], 'the whole file too');
});

test('an error of a file this chain did not put on is not its business', async () => {
  const h = setup();
  h.player.src = '/other'; await h.breaks();
  assert.deepStrictEqual([h.chain.broken, h.asks], [false, []]);
});

test('play and pause during a wait are about the wait', async () => {
  const h = setup();
  assert.deepStrictEqual([h.chain.transport(null), h.chain.transport('pause'), h.chain.transport('toggle')], [null, null, null]);
  await h.end();
  assert.deepStrictEqual([h.chain.transport(null), h.chain.transport('pause'), h.chain.transport(null), h.chain.transport('toggle'), h.chain.transport('toggle')], [true, false, false, true, false]);
  h.answer = (b) => ({ status: 'processing', part: partOf(b, 1) });
  await pass(CP_ASK_EVERY_MS);
  assert.deepStrictEqual(h.on, [['/part/w/2', 0, false]], 'paused: put on, silent');
});

test('a file that keeps breaking at one place is given up, wherever that is; one that got past it starts counting again', async () => {
  for (const at of [55, 40.2]) {
    const h = setup();
    h.answer = () => ({ status: 'ready', part: null });
    await h.at(12); await h.breaks(); // the whole chapter is on, from paragraph 1
    let n = 0;
    while (h.heard.at(-1) !== 'failed' && n < 20) { n += 1; await h.at(10.1); await h.at(at); await h.breaks(); }
    assert.ok(n <= 4, `${n} reloads`);
    h.answer = (b) => ({ status: 'ready', part: null, b });
    h.chain.transport('play'); await flush();
    assert.deepStrictEqual(h.on.at(-1), ['', at === 55 ? 50 : 40, true]);
  }
  const g = setup();
  g.answer = () => ({ status: 'ready', part: null });
  for (const t of [12, 25, 35, 45, 55, 65]) { await g.at(t); await g.breaks(); }
  assert.ok(!g.heard.includes('failed'), 'a bad network, but the book goes on');
});

test('a jump that fails after the file on broke: Play fetches the paragraph the voice was in', async () => {
  const h = setup(partOf(8, 2)); // the chapter's last part
  await h.at(12);
  h.answer = () => ({ status: 'failed', part: null });
  h.chain.goTo(1);
  await h.breaks(); await pass(2000);
  assert.strictEqual(h.heard.at(-1), 'failed');
  h.answer = (b) => ({ status: 'processing', part: partOf(b, 1) });
  assert.strictEqual(h.chain.transport('play'), true); await flush();
  assert.deepStrictEqual(h.on, [['/part/w/9', 0, true]]);
});

test('a part that begins inside a paragraph is lost: asked for again from that very character; back() keeps the next part', async () => {
  const h = setup({ ...partOf(0, 2), next: { block: 2, char: 90 } });
  const chars = [];
  h.answer = (b, c) => { chars.push([b, c]); return { status: 'processing', part: { ...partOf(b, 1), next: { block: 2, char: 180 } } }; };
  await h.end(); await h.breaks();
  assert.deepStrictEqual(chars, [[2, 90], [2, 90]]);
  h.answer = (b, c) => { chars.push([b, c]); return { status: 'processing', part: null }; };
  h.chain.goTo(7); h.chain.back(); await flush();
  await h.end();
  assert.deepStrictEqual(chars.at(-1), [2, 180]);
});
