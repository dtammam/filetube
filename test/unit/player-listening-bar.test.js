'use strict';

// [UNIT] v1.417.0: what the reader's listening bar asks of the shared player - the speed, the sleep timer, a chapter's
// natural end, and a Loop left on by a song. The REAL public/js/player.js in a jsdom realm from the real read.html.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');

const REPO = path.join(__dirname, '..', '..');
const settle = () => new Promise((r) => setTimeout(r, 20));
const CHAPTER = { type: 'audio', title: 'Book', folderName: '', streamSrc: '/book/b/tts/0', readerHref: '/read.html?b=b', suppressProgress: true, autoAdvanceViaTrackNav: true, ignoreLoop: true };

function realm({ volume = true, data = CHAPTER } = {}) {
  const dom = new JSDOM(fs.readFileSync(path.join(REPO, 'public', 'read.html'), 'utf8'), { url: 'http://localhost/read.html?b=b', runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: new VirtualConsole() });
  const w = dom.window;
  w.matchMedia = (q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
  const P = w.HTMLMediaElement.prototype;
  const st = { paused: true, time: 0, volume: 1, now: 1e6 };
  P.load = function () {};
  Object.defineProperty(P, 'paused', { get: () => st.paused, configurable: true });
  Object.defineProperty(P, 'currentTime', { get: () => st.time, set: (v) => { st.time = v; }, configurable: true });
  Object.defineProperty(P, 'duration', { get: () => 60, configurable: true });
  Object.defineProperty(P, 'volume', { get: () => st.volume, set(v) { if (!volume) return; st.volume = v; this.dispatchEvent(new w.Event('volumechange')); }, configurable: true });
  P.play = function () { st.paused = false; this.dispatchEvent(new w.Event('play')); return Promise.resolve(); };
  P.pause = function () { if (st.paused) return; st.paused = true; this.dispatchEvent(new w.Event('pause')); };
  w.resolveAudioArtUrl = () => '/x'; w.formatDuration = () => '';
  const handlers = {};
  w.navigator.mediaSession = { metadata: null, playbackState: 'none', setActionHandler(n, h) { handlers[n] = h; }, setPositionState() {} };
  w.MediaMetadata = function (i) { Object.assign(this, i); };
  w.fetch = (u) => Promise.resolve({ ok: true, json: async () => (String(u).startsWith('/api/queue') ? { entries: [], pointerUid: null } : {}) });
  w.Date.now = () => st.now;
  const ticks = [];
  w.setInterval = (fn) => { ticks.push(fn); return ticks.length; };
  w.clearInterval = (n) => { if (n) ticks[n - 1] = null; };
  w.eval(fs.readFileSync(path.join(REPO, 'public', 'js', 'player.js'), 'utf8'));
  const player = w.FileTube.player;
  const slot = w.document.getElementById('player-slot');
  player.load('booktts:b:0', { ...data }, { slot });
  const nav = { next: 0, prev: 0 };
  player.setTrackNav({ onNext: () => { nav.next += 1; }, onPrev: () => { nav.prev += 1; } });
  const el = w.document.getElementById('media-player');
  const fire = (t) => el.dispatchEvent(new w.Event(t));
  return { w, player, st, nav, el, fire, handlers, slot, ticks: () => ticks.slice().forEach((f) => f && f()), end() { st.time = 60; st.paused = true; fire('pause'); fire('ended'); }, close: () => w.close() };
}
const run = (name, fn) => test(name, async () => { const made = []; try { await fn((o) => { const r = realm(o); made.push(r); return r; }); } finally { made.forEach((r) => r.close()); } });

run('setRate changes the pace of the same audio and survives the next chapter (default rate, stored)', async (mk) => {
  const r = mk();
  const src = r.el.getAttribute('src');
  r.player.setRate(1.5);
  assert.strictEqual(r.el.playbackRate, 1.5);
  assert.strictEqual(r.el.defaultPlaybackRate, 1.5, 'the next chapter\'s load keeps it');
  assert.strictEqual(r.player.getRate(), 1.5);
  assert.strictEqual(r.el.getAttribute('src'), src, 'never a new synthesis or a new source');
  for (const bad of [0, -1, NaN, '2', 99]) r.player.setRate(bad);
  assert.strictEqual(r.player.getRate(), 1.5);
});

run('a chapter that ends goes on to the next one, even with a song\'s Loop on; Loop still holds a song', async (mk) => {
  const r = mk();
  r.player.setLoop(true);
  await r.player.play();
  r.end(); await settle();
  assert.strictEqual(r.nav.next, 1, 'the book goes on');
  assert.strictEqual(r.st.paused, true, 'and the ended chapter is not replayed');
  const s = mk({ data: { ...CHAPTER, ignoreLoop: undefined } });
  s.player.setLoop(true);
  await s.player.play();
  s.end(); await settle();
  assert.strictEqual(s.nav.next, 0);
  assert.strictEqual(s.st.paused, false, 'a looped song replays');
});

run('sleep timer: fades, stops, and puts the volume back without storing the fade', async (mk) => {
  const r = mk();
  await r.player.play();
  r.player.setVolume(0.8);
  assert.strictEqual(r.player.setSleepTimer('15'), true);
  assert.strictEqual(r.player.getSleepTimer(), 15);
  r.st.now += 15 * 60000 - 1; r.fire('timeupdate'); r.ticks();
  assert.deepStrictEqual([r.st.paused, r.st.volume], [false, 0.8], 'not a moment early');
  r.st.now += 1; r.fire('timeupdate');
  r.st.now += 1500; r.ticks();
  assert.ok(r.st.volume > 0.3 && r.st.volume < 0.5, `half way down (${r.st.volume})`);
  assert.strictEqual(r.w.localStorage.getItem('ft-volume'), '0.8', 'the fade is not the reader\'s volume');
  r.st.now += 1600; r.ticks();
  assert.deepStrictEqual([r.st.paused, r.st.volume], [true, 0.8]);
  assert.strictEqual(r.player.getSleepTimer(), 'off');
  await r.player.play(); r.fire('timeupdate'); r.ticks();
  assert.strictEqual(r.st.paused, false, 'spent: it does not stop the next listen');
});

run('sleep timer: a phone whose volume a page cannot set just stops', async (mk) => {
  const r = mk({ volume: false });
  await r.player.play();
  r.player.setSleepTimer('30');
  r.st.now += 30 * 60000; r.fire('timeupdate');
  assert.strictEqual(r.st.paused, true);
});

run('sleep at the end of the chapter: stops there, once', async (mk) => {
  const r = mk();
  await r.player.play();
  r.player.setSleepTimer('end');
  r.end(); await settle();
  assert.strictEqual(r.nav.next, 0, 'no next chapter');
  assert.strictEqual(r.player.getSleepTimer(), 'off');
  await r.player.play(); r.end(); await settle();
  assert.strictEqual(r.nav.next, 1, 'the next end goes on again');
});

run('the timer rides the book\'s next chapter, and is dropped by other media, Off and close', async (mk) => {
  const r = mk();
  r.player.setSleepTimer('60');
  r.player.load('booktts:b:1', { ...CHAPTER }, { slot: r.slot });
  assert.strictEqual(r.player.getSleepTimer(), 60, 'the next chapter keeps it');
  r.player.setSleepTimer('off');
  assert.strictEqual(r.player.getSleepTimer(), 'off');
  r.player.setSleepTimer('60');
  r.player.load('song', { type: 'audio', title: 'S', streamSrc: '/video/s', readerHref: '/music?nowplaying=1' }, { slot: r.slot });
  assert.strictEqual(r.player.getSleepTimer(), 'off', 'a song is not the book');
  r.player.load('booktts:b:1', { ...CHAPTER }, { slot: r.slot });
  r.player.setSleepTimer('60');
  r.player.close();
  assert.strictEqual(r.player.getSleepTimer(), 'off');
});

run('the lock screen keeps chapter previous / next, play / pause', async (mk) => {
  const r = mk();
  r.handlers.nexttrack(); r.handlers.previoustrack();
  assert.deepStrictEqual(r.nav, { next: 1, prev: 1 });
  r.handlers.play(); assert.strictEqual(r.st.paused, false);
  r.handlers.pause(); assert.strictEqual(r.st.paused, true);
});

// ---- Gate round 1: the timer around a chapter's end.
run('sleep timer that runs out while the next chapter is being made stops that chapter as it starts, once', async (mk) => {
  const r = mk();
  await r.player.play();
  r.player.setSleepTimer('15');
  r.st.now += 14 * 60000; r.end(); await settle();
  assert.strictEqual(r.nav.next, 1);
  r.st.now += 2 * 60000; r.fire('timeupdate');
  assert.strictEqual(r.player.getSleepTimer(), 15, 'it has stopped nothing yet');
  r.player.load('booktts:b:1', { ...CHAPTER }, { slot: r.slot });
  r.player.play(); await settle();
  assert.strictEqual(r.st.paused, true, 'the book does not read on all night');
  assert.strictEqual(r.player.getSleepTimer(), 'off');
  r.st.now += 1500;
  r.player.play(); await settle();
  assert.strictEqual(r.st.paused, false, 'asked again, it reads');
});

run('a play long after that gap is somebody asking for sound', async (mk) => {
  const r = mk();
  await r.player.play();
  r.player.setSleepTimer('15');
  r.st.now += 14 * 60000; r.end(); await settle();
  r.st.now += 8 * 3600000;
  r.player.play(); await settle();
  assert.strictEqual(r.st.paused, false);
  assert.strictEqual(r.player.getSleepTimer(), 'off');
});

run('a chapter that ends inside the sleep fade does not go on; the volume comes back', async (mk) => {
  const r = mk();
  r.player.setVolume(0.8);
  await r.player.play();
  r.player.setSleepTimer('15');
  r.st.now += 15 * 60000; r.fire('timeupdate');
  r.st.now += 1500; r.ticks();
  assert.ok(r.st.volume < 0.6);
  r.end(); await settle();
  assert.strictEqual(r.nav.next, 0);
  assert.strictEqual(r.st.volume, 0.8);
  assert.strictEqual(r.player.getSleepTimer(), 'off');
});

run('a timer that ran out unheard (a held-back page) stops at the chapter\'s end', async (mk) => {
  const r = mk();
  await r.player.play();
  r.player.setSleepTimer('15');
  r.st.now += 16 * 60000; r.end(); await settle();
  assert.strictEqual(r.nav.next, 0);
});

run('a pause by hand uses the timer up; a volume moved in the fade stops it and is kept', async (mk) => {
  const r = mk();
  await r.player.play();
  r.player.setSleepTimer('15');
  r.player.pause(); r.st.now += 16 * 60000; r.fire('timeupdate');
  assert.strictEqual(r.player.getSleepTimer(), 'off');
  await r.player.play();
  r.player.setSleepTimer('15');
  r.st.now += 15 * 60000; r.fire('timeupdate');
  r.el.volume = 0.3; r.ticks();
  assert.deepStrictEqual([r.st.paused, r.st.volume, r.w.localStorage.getItem('ft-volume')], [true, 0.3, '0.3']);
});

run('the arrow keys never seek a book (they turn its pages); they still seek a song', async (mk) => {
  const key = (r, k) => r.w.document.dispatchEvent(new r.w.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
  const r = mk();
  r.st.time = 20; key(r, 'ArrowRight'); key(r, 'ArrowLeft'); key(r, 'ArrowLeft');
  assert.strictEqual(r.st.time, 20);
  const s = mk({ data: { type: 'audio', title: 'S', streamSrc: '/video/s' } });
  s.player.load('song', { type: 'audio', title: 'S', streamSrc: '/video/s' }, { slot: s.slot });
  s.st.time = 20; key(s, 'ArrowRight');
  assert.strictEqual(s.st.time, 25);
});

// ---- v1.418.0: a chapter that comes in parts (js/chapter-parts.js answers onSourceEnd) ----
const partly = (more) => ({ data: { ...CHAPTER, streamSrc: '/book/b/tts/0/part/w/0', onSourceEnd: more } });
run('a part\'s end is not the chapter\'s: nothing advances, rewinds or stops at "End of chapter"; the last one\'s end is', async (mk) => {
  let more = true; let asked = 0;
  const r = mk(partly(() => { asked += 1; return more; }));
  r.player.setSleepTimer('end');
  r.end(); await settle();
  assert.deepStrictEqual([asked, r.nav.next, r.st.time, r.player.getSleepTimer()], [1, 0, 60, 'end']);
  more = false;
  r.end(); await settle();
  assert.deepStrictEqual([r.nav.next, r.player.getSleepTimer()], [0, 'off'], 'stopped at the chapter\'s end');
  r.end(); await settle();
  assert.strictEqual(r.nav.next, 1);
});
run('a sleep timer that ran out stops at a part\'s end: the chain is not asked', async (mk) => {
  let asked = 0;
  const r = mk(partly(() => { asked += 1; return true; }));
  r.player.play(); r.player.setSleepTimer('15');
  r.st.now += 15 * 60000 + 1;
  r.end(); await settle();
  assert.deepStrictEqual([asked, r.nav.next, r.player.getSleepTimer()], [0, 0, 'off']);
});
run('continueWith: another file for the same item, at its place, at the same pace; never for another item', async (mk) => {
  const r = mk(partly(() => true));
  r.player.setRate(1.5);
  assert.strictEqual(r.player.continueWith('booktts:b:9', '/x', 0), false);
  assert.strictEqual(r.player.getSource(), '/book/b/tts/0/part/w/0');
  assert.strictEqual(r.player.continueWith('booktts:b:0', '/book/b/tts/0', 42), true);
  assert.deepStrictEqual([r.el.getAttribute('src'), r.player.getSource(), r.player.currentId, r.st.paused], ['/book/b/tts/0', '/book/b/tts/0', 'booktts:b:0', false]);
  r.fire('loadedmetadata');
  assert.deepStrictEqual([r.st.time, r.el.defaultPlaybackRate], [42, 1.5]);
  r.st.paused = true;
  r.player.continueWith('booktts:b:0', '/y', 0, false);
  assert.strictEqual(r.st.paused, true, 'put on, not started');
});
