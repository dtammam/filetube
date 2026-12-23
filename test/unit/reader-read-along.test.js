'use strict';

// [UNIT] v1.417.0 read-along, wired: the REAL read.js + page-turn.js + read-along.js over a fake epub.js whose chapters
// are real documents, with the block timings the SERVER's chunker gives for the same markup. jsdom has no layout, so each
// paragraph names its page (data-page="2", or "0,1" for one that runs over the foot) and the frame measures from that;
// the real geometry is proven by scripts/read-along-probe.js in Chromium and WebKit.

const { test, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const ui = require('../../public/js/ui.js');
const { chunkChapter } = require('../../lib/books/tts-chunk.js');
const RA = require('../../public/js/read-along.js');

const W = 400;
const HTML = fs.readFileSync(path.join(__dirname, '../../public/read.html'), 'utf8');
const CH = [
  '<h1 data-page="0">Alpha</h1><p data-page="0" id="a1">First paragraph.</p><blockquote><p data-page="0" id="a2">A quoted line.</p></blockquote><p data-page="0,1" id="a3">This one runs over the foot of the page and ends on the next.</p><p data-page="1" id="a4">With a <a href="c1.xhtml">link</a> inside.</p><p data-page="2" id="a45">Two pages on.</p><p data-page="3" id="a5">Three pages on.</p>',
  '<h1 data-page="0">Beta</h1><p data-page="0" id="b1">Second chapter.</p><p data-page="1" id="b2">Its next page.</p><figure data-page="1" id="b3"></figure>',
];
const PAGES = [4, 2];
const timing = (html) => { let t = 0; const blocks = chunkChapter(html).map((b) => { const o = { blockIndex: b.blockIndex, startSec: t }; t += b.text.length; return o; }); return { blocks, duration: t }; };
const T = CH.map(timing);
const startOf = (ch, id) => { const d = new JSDOM(CH[ch]).window.document; const list = [...d.querySelectorAll('p, h1, h2, h3, h4, h5, h6, li, blockquote, pre, figure, td')]; return T[ch].blocks.find((b) => b.blockIndex === list.findIndex((x) => x.id === id)).startSec; };

let live = null;
const nodeAbort = global.AbortController;
afterEach(async () => {
  if (!live) return;
  live.view.destroy();
  live.player.currentId = null; // a chain of parts outlives the reader: this ends it
  await new Promise((r) => setTimeout(r, 30));
  live.dom.window.close();
  global.AbortController = nodeAbort;
  for (const k of ['window', 'document', 'localStorage', 'fetch', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'fetchCurrentUser']) delete global[k];
  live = null;
});
const wait = (ms = 0) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what, ms = 4000) {
  const end = Date.now() + ms;
  for (;;) { if (fn()) return; if (Date.now() > end) throw new Error('never: ' + what); await wait(10); }
}

async function mount({ admin = true, paneW = W, spine = 2, blocks = T, ...rest } = {}) {
  const main = new JSDOM(HTML).window.document.getElementById('view-root').outerHTML;
  const dom = new JSDOM(`<!DOCTYPE html><head></head><body>${main}</body>`, { url: 'http://localhost/read.html?b=b1', pretendToBeVisual: true });
  const w = dom.window; const d = w.document;
  Object.assign(global, { AbortController: w.AbortController, window: w, document: d, localStorage: w.localStorage, getComputedStyle: w.getComputedStyle.bind(w), requestAnimationFrame: w.requestAnimationFrame.bind(w), cancelAnimationFrame: w.cancelAnimationFrame.bind(w) });
  w.ui = ui;
  for (const t of ['paper', 'sepia', 'night']) for (const k of ['fg', 'bg', 'spoken']) d.documentElement.style.setProperty(`--reader-${t}-${k}`, k === 'spoken' ? { paper: 'rgb(5, 1, 1)', sepia: 'rgb(6, 1, 1)', night: 'rgb(7, 1, 1)' }[t] : '#123456');
  for (const src of ['/vendor/jszip/jszip.min.js', '/vendor/epubjs/epub.min.js', '/js/page-turn.js', '/js/read-along.js', '/js/chapter-parts.js']) { const s = d.createElement('script'); s.setAttribute('src', src); d.head.appendChild(s); }
  w.FileTubePageTurn = require('../../public/js/page-turn.js');
  w.FileTubeReadAlong = RA;
  w.FileTubeChapterParts = require('../../public/js/chapter-parts.js');
  w.matchMedia = (q) => ({ matches: !rest.motion && /prefers-reduced-motion: reduce/.test(q), addEventListener() {}, removeEventListener() {} });
  Object.defineProperty(d.getElementById('reader-pane'), 'clientWidth', { value: paneW });
  Object.defineProperty(d.getElementById('reader-pane'), 'clientHeight', { value: 700 });

  const log = { jumps: [], turns: 0, posts: [], player: [], polls: 0 };
  const rends = [];
  const rectsFor = (el, share) => {
    const holder = el.closest('[data-page]') || el.querySelector('[data-page]');
    const pages = holder.dataset.page.split(',').map(Number);
    const pick = share == null ? pages : [pages[Math.min(pages.length - 1, Math.floor(share * pages.length))]];
    return pick.map((p) => ({ left: p * W + 10, top: 0, width: 100, height: 20 }));
  };
  function makeRendition(el, _opts) {
    const box = d.createElement('div'); box.className = 'epub-container';
    Object.defineProperty(box, 'clientWidth', { value: W });
    el.appendChild(box);
    let spine = null; let pg = 0; let contents = null; const hooks = []; const on = {};
    const load = (i) => {
      if (spine === i) return;
      spine = i; box.replaceChildren();
      const f = d.createElement('iframe'); box.appendChild(f);
      const cd = f.contentDocument; cd.open(); cd.write(`<html><head></head><body>${CH[i]}</body></html>`); cd.close();
      const E = f.contentWindow.Element.prototype;
      E.getClientRects = function () { return rectsFor(this, null); };
      f.contentWindow.Range.prototype.getClientRects = function () {
        const host = this.startContainer.parentElement.closest('p, h1'); const all = host.textContent;
        let before = 0; const tw = cd.createTreeWalker(host, 4); for (let n = tw.nextNode(); n && n !== this.startContainer; n = tw.nextNode()) before += n.data.length;
        return rectsFor(host, (before + this.startOffset) / all.length);
      };
      contents = { document: cd, window: f.contentWindow, sectionIndex: i,
        cfiFromNode: (n) => `at:${i}:${rectsFor(n, null)[0].left}`, cfiFromRange: (rg) => `at:${i}:${rg.getClientRects()[0].left}`, range: () => null };
      hooks.forEach((h) => h(contents));
    };
    const show = () => { Object.defineProperty(box, 'scrollLeft', { value: pg * W, configurable: true }); };
    const r = {
      themes: { override() {}, fontSize() {} }, hooks: { content: { register: (fn) => hooks.push(fn) } },
      on: (e, fn) => { (on[e] = on[e] || []).push(fn); },
      display: async (x) => {
        if (typeof x === 'string' && x.startsWith('at:')) { const [, i, left] = x.split(':'); load(Number(i)); pg = Math.floor(Number(left) / W); log.jumps.push(x); } else { const file = /^c(\d)\.xhtml/.exec(String(x)); load(typeof x === 'number' ? x : (file ? Number(file[1]) - 1 : 0)); pg = 0; }
        show();
      },
      next: async () => { if (pg < PAGES[spine] - 1) pg += 1; else { load(spine + 1); pg = 0; } show(); },
      prev: async () => { if (pg > 0) pg -= 1; else { load(spine - 1); pg = PAGES[spine] - 1; } show(); },
      currentLocation: () => ({ start: { cfi: `cfi:${spine}:${pg}`, index: spine }, atStart: spine === 0 && pg === 0, atEnd: spine === 1 && pg === PAGES[1] - 1 }),
      resize() {}, getContents: () => (contents ? [contents] : []), destroy() {}, where: () => `${spine}:${pg}`, el,
    };
    rends.push(r);
    return r;
  }
  w.ePub = () => ({
    on() {}, renderTo: makeRendition,
    spine: { spineItems: [{ href: 'c1.xhtml' }, { href: 'c2.xhtml' }], hooks: { content: { register() {} }, serialize: { register() {} } } },
    ready: Promise.resolve(), locations: { length: () => 0, generate: async () => {}, save: () => '', load() {} },
    loaded: { navigation: Promise.resolve({ toc: [{ label: 'One: Alpha', href: 'c1.xhtml' }, { label: 'Two: Beta', href: 'c2.xhtml' }] }) }, destroy() {},
  });

  const mp = d.createElement('div'); mp.id = 'media-player';
  Object.assign(mp, { currentTime: 0, duration: NaN, paused: true, ended: false, readyState: 0 });
  const fire = (t) => mp.dispatchEvent(new w.Event(t));
  mp.play = () => { mp.paused = false; fire('play'); return Promise.resolve(); };
  let nav = null; let rate = 1; let sleep = 'off';
  const player = {
    currentId: null,
    load(id, data, { slot }) {
      if (player.currentId === id) { slot.appendChild(mp); return true; } // as isAdoptLoad: the file that is on stays on
      player.currentId = id; player.data = data; slot.appendChild(mp); mp.currentTime = 0; mp.readyState = 0; mp.ended = false; mp.paused = true; mp.duration = NaN; log.player.push(['load', id]); return true; },
    setTrackNav: (n) => { nav = n; }, seek: (s) => { mp.currentTime = s; mp.ended = false; log.player.push(['seek', s]); fire('seeked'); },
    play: () => mp.play(), pause: () => { mp.paused = true; fire('pause'); },
    getRate: () => rate, setRate: (x) => { rate = x; fire('ratechange'); }, getSleepTimer: () => sleep, setSleepTimer: (x) => { sleep = x; },
    close: () => { player.currentId = null; log.player.push(['close']); },
    getSource: () => (player.data ? player.data.streamSrc : null),
    continueWith(id, src, sec, play) {
      if (player.currentId !== id) return false;
      player.data.streamSrc = src; log.player.push(['source', src, sec, play !== false]);
      Object.assign(mp, { currentTime: 0, readyState: 0, ended: false, paused: true, duration: NaN });
      if (sec > 0) mp.addEventListener('loadedmetadata', () => { mp.currentTime = sec; }, { once: true });
      if (play !== false) mp.play();
      return true;
    },
  };
  const json = (b) => ({ ok: true, status: 200, json: async () => b });
  global.fetchCurrentUser = async () => ({ user: { role: admin ? 'admin' : 'member' } });
  global.fetch = async (u, o) => {
    const url = String(u); const m = /\/tts\/(\d+)\/blocks/.exec(url);
    if (o && o.method && o.method !== 'GET') log.posts.push(`${o.method} ${url}`);
    if (/\/next\?/.test(url)) log.polls += 1;
    if (m && rest.blocksHeld) await rest.blocksHeld;
    if (url === '/api/books/tts/config') return json({ available: true });
    if (url === '/api/books/b1') return json({ id: 'b1', title: 'Book', format: 'epub', size: 1, spine: Array(spine).fill({}) });
    if (m) return json((blocks[Number(m[1])] || T[1]).blocks);
    if (/\/next\?/.test(url)) return json({ part: null, ...h.status(Number(/tts\/(\d+)/.exec(url)[1]), new URL(url, 'http://x').searchParams) });
    if (/\/narration$/.test(url)) return json({ success: true, removed: 4, kept: 0 });
    return json({});
  };
  const h = { status: rest.status || (() => ({ status: 'ready' })) };
  let view = null;
  w.FileTube = { registerView: (n, v) => { view = v; }, navigate() {}, player };
  const READ = require.resolve('../../public/js/read.js'); delete require.cache[READ]; require(READ);
  view.init(d.getElementById('view-root'));
  live = { view, dom, player };
  const pane = d.getElementById('reader-pane');
  const atRest = () => pane.dataset.ptPlace && pane.dataset.ptTurning === '0' && /q0 f1 b1 s0 d0/.test(pane.dataset.ptState || '');
  Object.assign(h, {
    w, d, mp, player, log, rends, fire, nav: () => nav,
    page: () => h.current().where(), // the page in front
    marked: () => { const s = new Set(); for (const r of rends) for (const c of r.getContents()) for (const m of c.document.querySelectorAll('[data-ft-spoken]')) s.add(m.id || m.textContent); return [...s]; },
    chip: () => { const c = d.getElementById('reader-voice'); return c.hidden ? '' : c.textContent; },
    click: (sel) => d.querySelector(sel).click(),
    rest: () => until(atRest, 'the book at rest'),
    at: async (t) => { mp.currentTime = t; fire('timeupdate'); await wait(5); await h.rest(); },
    press(id, ms, opts = {}) {
      const c = h.current().getContents()[0]; const el = opts.el ? c.document.querySelector(opts.el) : c.document.getElementById(id);
      const ev = (type, x) => { const e = new c.window.Event(type, { bubbles: true, composed: true }); Object.assign(e, { screenX: x, screenY: 0, clientX: x, clientY: 0, pointerType: 'touch', pointerId: 1, isPrimary: true, button: 0 }); el.dispatchEvent(e); };
      ev('pointerdown', 50); if (opts.drag) ev('pointermove', 50 + opts.drag);
      return wait(ms || 0).then(() => { ev('pointerup', 50 + (opts.drag || 0)); });
    },
    async listen(id) {
      if (id) { await h.press(id, 500); await until(() => h.chip() === 'Read from here', 'the offer'); h.click('#reader-voice button'); } else h.click('#reader-listen-btn');
      await h.loaded(0);
    },
    async loaded(ch) {
      await until(() => player.currentId === `booktts:b1:${ch}`, `chapter ${ch} loaded`);
      mp.duration = T[ch].duration; mp.readyState = 1; fire('loadedmetadata'); await wait(80); await h.rest();
    },
  });
  h.view = view;
  h.current = () => rends.find((r) => engineOf.current().rendition === r);
  return h;
}
// The reader builds its engine through window.FileTubePageTurn.createPageTurn: keep a handle on it.
const realPT = require('../../public/js/page-turn.js');
const realCreate = realPT.createPageTurn;
let engineOf = null;
realPT.createPageTurn = (o) => { engineOf = realCreate(o); return engineOf; };
async function reader(o) {
  const h = await mount(o);
  await until(() => !h.d.getElementById('reader-listen-btn').hidden, 'Listen');
  await h.rest();
  return h;
}

test('Listen: the paragraph the clock is on is marked in the live chapter, from the server\'s own timings', async () => {
  const h = await reader();
  await h.listen();
  assert.deepStrictEqual(h.marked(), ['Alpha']);
  assert.strictEqual(h.d.getElementById('reader-nowplaying').hidden, false);
  assert.strictEqual(h.d.getElementById('reader-np-chapter').textContent, 'One: Alpha', 'the book\'s own chapter name');
  await h.at(startOf(0, 'a2') + 0.5);
  assert.deepStrictEqual(h.marked(), ['a2'], 'the quoted paragraph, not the blockquote around it');
  const c = h.current().getContents()[0];
  assert.match(c.document.getElementById('ft-read-along').textContent, /rgb\(5, 1, 1\)/, 'the paper tint');
  assert.doesNotMatch(c.document.getElementById('ft-read-along').textContent, /padding|margin|border-width|font/, 'paint only');
});

test('follow: a paragraph over the foot turns the page mid-way; far away jumps to the voice', async () => {
  const h = await reader();
  await h.listen();
  const a3 = startOf(0, 'a3'); const a4 = startOf(0, 'a4');
  await h.at(a3 + 1);
  assert.strictEqual(h.page(), '0:0', 'its first half is on this page');
  h.log.jumps.length = 0;
  await h.at(a4 - 2);
  assert.strictEqual(h.page(), '0:1', 'its second half is on the next');
  assert.strictEqual(h.log.jumps.length, 0, 'an ordinary turn, not a jump');
  await h.at(startOf(0, 'a5') + 1);
  await until(() => h.page() === '0:3', 'the jump two pages on');
  assert.ok(h.log.jumps.length > 0);
});

test('a page turned by hand suspends following behind the chip; Back to the voice returns', async () => {
  const h = await reader();
  await h.listen();
  h.click('#reader-tap-next'); await h.rest(); h.click('#reader-tap-next'); await h.rest();
  await until(() => h.chip() === 'Back to the voice', 'the chip');
  const held = h.page();
  for (let i = 1; i < 5; i++) await h.at(i);
  assert.strictEqual(h.page(), held, 'never yanked');
  h.click('#reader-voice button');
  await until(() => h.page() === '0:0', 'back');
  await until(() => h.chip() === '', 'the chip goes');
});

test('Contents while listening counts as a page moved by hand', async () => {
  const h = await reader();
  await h.listen();
  h.click('#reader-toc-btn'); await wait(500);
  [...h.d.querySelectorAll('.ui-row')].find((r) => /Two: Beta/.test(r.textContent)).click();
  await until(() => h.current() && h.page() === '1:0', 'chapter two on the page');
  await h.rest(); await h.at(2);
  assert.strictEqual(h.page(), '1:0');
  await until(() => h.chip() === 'Back to the voice', 'the chip');
});

test('a tapped paragraph takes the voice; a link, a drag and a tap in another chapter do not', async () => {
  const h = await reader();
  await h.listen();
  const seeks = () => h.log.player.filter((x) => x[0] === 'seek');
  await h.press('a2');
  assert.deepStrictEqual(seeks(), [['seek', startOf(0, 'a2')]]);
  assert.deepStrictEqual(h.marked(), ['a2']);
  await h.press('a1', 0, { drag: 40 }); await h.rest();
  assert.strictEqual(seeks().length, 1, 'a drag');
  await h.at(startOf(0, 'a4') + 1); await until(() => h.page() === '0:1', 'page two');
  await h.press(null, 0, { el: '#a4 a' });
  assert.strictEqual(seeks().length, 1, 'a link');
});

test('a long press offers Read from here only where a tap would not already do it, and starts at that paragraph', async () => {
  const h = await reader();
  await h.press('a1', 100);
  assert.strictEqual(h.chip(), '', 'a tap while nothing is read does nothing');
  await h.listen('a2');
  assert.strictEqual(h.mp.currentTime, startOf(0, 'a2'));
  assert.deepStrictEqual(h.marked(), ['a2']);
  await h.press('a1', 500);
  assert.strictEqual(h.chip(), '', 'being read: a tap does it');
});

test('a chapter\'s end: the player\'s next goes on and the page goes with it; the reset clock does not run it back', async () => {
  const h = await reader();
  await h.listen();
  assert.strictEqual(h.player.data.autoAdvanceViaTrackNav, true);
  assert.strictEqual(h.player.data.ignoreLoop, true);
  await h.at(startOf(0, 'a5') + 1); await until(() => h.page() === '0:3', 'the last page');
  h.mp.paused = true; h.mp.ended = true; h.fire('ended');
  h.mp.currentTime = 0; h.fire('timeupdate'); await wait(150);
  assert.strictEqual(h.page(), '0:3', 'the player put the ended chapter back to 0');
  h.nav().onNext();
  await h.loaded(1);
  await until(() => h.page() === '1:0', 'the next chapter\'s page');
  assert.deepStrictEqual(h.marked(), ['Beta']);
  assert.strictEqual(h.d.getElementById('reader-np-chapter').textContent, 'Two: Beta');
});

test('a chapter\'s end while the reader is paged away leaves the page alone', async () => {
  const h = await reader();
  await h.listen();
  h.click('#reader-tap-next'); await h.rest();
  await until(() => h.chip() === 'Back to the voice', 'the chip');
  h.mp.paused = true; h.mp.ended = true; h.fire('ended');
  h.nav().onNext();
  await h.loaded(1); await h.at(1);
  assert.strictEqual(h.page(), '0:1');
  assert.strictEqual(h.chip(), 'Back to the voice');
});

test('locked, the page waits; shown again, it catches up', async () => {
  const h = await reader();
  await h.listen();
  let vis = 'hidden';
  Object.defineProperty(h.d, 'visibilityState', { get: () => vis, configurable: true });
  h.mp.currentTime = startOf(0, 'a5') + 1; h.fire('timeupdate'); await wait(150);
  assert.strictEqual(h.page(), '0:0');
  vis = 'visible'; h.d.dispatchEvent(new h.w.Event('visibilitychange'));
  await until(() => h.page() === '0:3', 'caught up');
});

test('the bar: paragraph steps, and past the last one the next chapter', async () => {
  const h = await reader();
  await h.listen();
  const last = () => h.log.player.filter((x) => x[0] === 'seek').pop()[1];
  h.click('#reader-np-next'); assert.strictEqual(last(), startOf(0, 'a1'));
  h.click('#reader-np-next'); assert.strictEqual(last(), startOf(0, 'a2'));
  h.click('#reader-np-prev'); assert.strictEqual(last(), startOf(0, 'a1'), 'within two seconds: the one before');
  await h.at(startOf(0, 'a5') + 3);
  h.click('#reader-np-next');
  await h.loaded(1);
});

test('the bar: Speed sets the player\'s rate, Sleep its timer, play and pause its state', async () => {
  const h = await reader();
  await h.listen();
  const pick = async (sel, text) => { h.click(sel); await wait(500); [...h.d.querySelectorAll('.ui-row')].find((r) => r.textContent.trim() === text).click(); await wait(300); };
  await pick('#reader-np-speed', '1.5x');
  assert.strictEqual(h.player.getRate(), 1.5);
  assert.strictEqual(h.d.querySelector('#reader-np-speed .ui-btn__label').textContent, '1.5x');
  await pick('#reader-np-sleep', 'End of chapter');
  assert.strictEqual(h.player.getSleepTimer(), 'end');
  assert.strictEqual(h.d.getElementById('reader-np-sleep').getAttribute('aria-pressed'), 'true');
  h.click('#reader-np-play'); assert.strictEqual(h.mp.paused, true);
  assert.strictEqual(h.d.getElementById('reader-np-play').getAttribute('aria-label'), 'Play');
  h.click('#reader-np-play'); assert.strictEqual(h.mp.paused, false);
});

test('somebody else\'s media on the shared player is never marked, followed or seeked', async () => {
  const h = await reader();
  await h.listen();
  h.player.currentId = 'a-song';
  await h.at(startOf(0, 'a5') + 1); await wait(100);
  assert.deepStrictEqual(h.marked(), []);
  assert.strictEqual(h.page(), '0:0');
  assert.strictEqual(h.d.getElementById('reader-nowplaying').hidden, true, 'the bar goes');
});

test('Re-record narration: offered to who may clear the cache, asks first, stops this book, then deletes', async () => {
  const h = await reader();
  await h.listen();
  await wait(20);
  h.click('#reader-more-btn'); await wait(500);
  [...h.d.querySelectorAll('.ui-row')].find((r) => /Re-record narration/.test(r.textContent)).click(); await wait(500);
  const sent = () => h.log.posts.filter((p) => /narration/.test(p));
  assert.deepStrictEqual(sent(), [], 'not before the answer');
  [...h.d.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Re-record').click();
  await until(() => sent().length === 1, 'the delete');
  assert.deepStrictEqual(sent(), ['DELETE /api/books/b1/narration']);
  assert.deepStrictEqual(h.log.player.pop(), ['close'], 'stopped');
  assert.strictEqual(h.d.getElementById('reader-nowplaying').hidden, true);
});

test('Re-record narration is not offered to a member who may not clear the cache', async () => {
  const h = await reader({ admin: false });
  await wait(20);
  h.click('#reader-more-btn'); await wait(500);
  const rows = [...h.d.querySelectorAll('.ui-row')].map((r) => r.textContent.trim());
  assert.ok(rows.includes('Share'), 'the menu is open');
  assert.ok(!rows.some((t) => /Re-record/.test(t)));
});

// ---- Gate round 1: chapter boundaries, the wait before a chapter, the two-page view.

test('paged away while the FIRST chapter prepares: the page stays, the chip shows, the voice reads on', async () => {
  let st = 'processing';
  const h = await reader({ status: () => ({ status: st }) });
  h.click('#reader-listen-btn'); await wait(30);
  h.click('#reader-tap-next'); await h.rest(); h.click('#reader-tap-next'); await h.rest();
  assert.strictEqual(h.page(), '0:2');
  st = 'ready'; await h.loaded(0); await h.at(1);
  assert.strictEqual(h.page(), '0:2');
  assert.strictEqual(h.chip(), 'Back to the voice');
});

test('paged away while the NEXT chapter prepares after a chapter\'s end: the page stays, the chip shows', async () => {
  let st = 'ready';
  const h = await reader({ status: () => ({ status: st }) });
  await h.listen();
  h.mp.paused = true; h.mp.ended = true; h.fire('ended');
  st = 'processing'; h.nav().onNext(); await wait(30);
  h.click('#reader-tap-next'); await h.rest(); h.click('#reader-tap-next'); await h.rest();
  st = 'ready'; await h.loaded(1); await h.at(1);
  assert.strictEqual(h.page(), '0:2');
  assert.strictEqual(h.chip(), 'Back to the voice');
});

test('a chapter with nothing to read aloud is passed over, both ways; an engine failure is not', async () => {
  let two = { status: 'failed', durationSec: 0 };
  const h = await reader({ spine: 3, status: (c) => (c === 1 ? two : { status: 'ready' }) });
  await h.listen();
  h.nav().onNext();
  await until(() => h.player.currentId === 'booktts:b1:2', 'the chapter after the picture page');
  await wait(20);
  h.nav().onPrev();
  await until(() => h.player.currentId === 'booktts:b1:0', 'and back over it');
  await wait(20);
  two = { status: 'failed', durationSec: null };
  const before = h.log.posts.length;
  h.nav().onNext();
  await until(() => /isn.t available for this chapter/.test((h.d.querySelector('.ui-toast__text') || {}).textContent || ''), 'said so');
  assert.deepStrictEqual(h.log.posts.slice(before), ['POST /book/b1/tts/1/ensure?block=0'], 'a server that is down never races through the book');
});

test('a tap on the picture that closes a chapter goes to its last words, never to the chapter\'s end', async () => {
  const h = await reader();
  await h.listen();
  h.nav().onNext(); await h.loaded(1); await until(() => h.page() === '1:0', 'chapter two');
  await h.at(startOf(1, 'b2') + 1); await until(() => h.page() === '1:1', 'its last page');
  h.mp.duration = T[1].duration;
  await h.press('b3');
  assert.deepStrictEqual(h.log.player.pop(), ['seek', startOf(1, 'b2')]);
});

test('a Listen left behind never starts: not in another book, not in the same one opened again', async () => {
  let st = 'processing';
  const h = await reader({ status: () => ({ status: st }) });
  h.click('#reader-listen-btn'); await wait(30);
  h.view.destroy();
  h.view.init(h.d.getElementById('view-root'));
  await until(() => !h.d.getElementById('reader-listen-btn').hidden, 'the reader again'); await h.rest();
  await wait(1100);
  const polls = h.log.polls;
  await wait(1200);
  assert.strictEqual(h.log.polls, polls, 'and it stops asking');
  st = 'ready'; await wait(1200);
  assert.deepStrictEqual(h.log.player.filter((x) => x[0] === 'load'), []);
  h.click('#reader-listen-btn'); await h.loaded(0); // and the new view is not blocked by the old one
});

test('left on the very last step (the timings on their way): nothing starts', async () => {
  let release;
  const h = await reader({ blocksHeld: new Promise((r) => { release = r; }) });
  h.click('#reader-listen-btn'); await wait(100);
  h.view.destroy();
  h.view.init(h.d.getElementById('view-root'));
  await until(() => !h.d.getElementById('reader-listen-btn').hidden, 'the reader again'); await h.rest();
  release(); await wait(100);
  assert.deepStrictEqual(h.log.player.filter((x) => x[0] === 'load'), []);
});

test('Re-record while a chapter prepares: it does not start on its own afterwards', async () => {
  let st = 'processing';
  const h = await reader({ status: () => ({ status: st }) });
  await wait(20);
  h.click('#reader-listen-btn'); await wait(30);
  h.click('#reader-more-btn'); await wait(500);
  [...h.d.querySelectorAll('.ui-row')].find((r) => /Re-record narration/.test(r.textContent)).click(); await wait(500);
  [...h.d.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Re-record').click();
  await until(() => h.log.posts.some((p) => /narration/.test(p)), 'the delete');
  st = 'ready'; await wait(1200);
  assert.deepStrictEqual(h.log.player.filter((x) => x[0] === 'load'), []);
});

test('two pages: the voice on the right-hand page turns nothing; past it, one ordinary turn', async () => {
  const h = await reader({ paneW: 1000 });
  assert.ok(h.d.querySelector('.pt-desk').classList.contains('is-spread'));
  await h.listen();
  const place = () => h.d.getElementById('reader-pane').dataset.ptPlace;
  const at0 = place();
  await h.at(startOf(0, 'a4') + 1); await wait(100);
  assert.strictEqual(place(), at0, 'page two is on the screen');
  const jumps = h.log.jumps.length;
  await h.at(startOf(0, 'a45') + 1);
  await until(() => place() !== at0, 'the turn'); await h.rest();
  const at1 = place();
  await h.at(startOf(0, 'a5') + 1); await wait(100);
  assert.strictEqual(place(), at1, 'page four is beside page three');
  assert.strictEqual(h.log.jumps.length, jumps, 'a turn, not a jump: page three is on the next two');
  assert.strictEqual(h.chip(), '');
});

test('a server that counts more blocks than the page has marks the chapter\'s last one', async () => {
  const more = [{ blocks: [...T[0].blocks, { blockIndex: 40, startSec: T[0].duration }], duration: T[0].duration + 10 }, T[1]];
  const h = await reader({ blocks: more });
  await h.listen();
  h.mp.duration = T[0].duration + 10; h.fire('durationchange');
  await h.at(T[0].duration + 1); await until(() => h.page() === '0:3', 'its page');
  assert.deepStrictEqual(h.marked(), ['a5']);
});

test('a theme changed while it reads repaints the mark; a book\'s own element with our id is left alone', async () => {
  const h = await reader();
  const cdoc = h.current().getContents()[0].document;
  const own = cdoc.createElement('div'); own.id = 'ft-read-along'; own.textContent = 'The book\'s words'; cdoc.body.appendChild(own);
  await h.listen();
  assert.strictEqual(own.textContent, 'The book\'s words');
  h.click('#reader-settings-btn'); await wait(500);
  [...h.d.querySelectorAll('button, [role=radio]')].find((b) => b.textContent.trim() === 'Night').click(); await wait(50);
  assert.match(cdoc.querySelector('style#ft-read-along').textContent, /rgb\(7, 1, 1\)/);
  assert.strictEqual(own.textContent, 'The book\'s words');
});

test('the voice\'s own page turn, caught by a finger and put back, is a page moved by hand', async () => {
  const h = await reader({ motion: true });
  await h.listen();
  const pane = h.d.getElementById('reader-pane');
  const input = h.d.querySelector('.reader-content');
  const ev = (type, x) => { const e = new h.w.Event(type, { bubbles: true }); Object.assign(e, { clientX: x, clientY: 300, screenX: x, screenY: 300, pointerType: 'touch', pointerId: 7, isPrimary: true, button: 0 }); input.dispatchEvent(e); };
  h.mp.currentTime = startOf(0, 'a4') + 1; h.fire('timeupdate');
  await until(() => pane.dataset.ptTurning === '1', 'the voice turns the page');
  ev('pointerdown', 100); ev('pointermove', 200); ev('pointermove', 1100);
  await wait(150); // a finger at rest has no speed
  ev('pointermove', 1100); ev('pointerup', 1100);
  await h.rest();
  assert.strictEqual(h.page(), '0:0', 'put back');
  for (let i = 0; i < 5; i++) { h.fire('timeupdate'); await wait(80); }
  assert.strictEqual(h.page(), '0:0', 'and it stays');
  assert.strictEqual(h.chip(), 'Back to the voice');
});

test('a link followed inside the book suspends following, as any page moved by hand', async () => {
  const h = await reader();
  await h.listen();
  const r = h.current();
  const { document: doc, window: win } = r.getContents()[0];
  const a = doc.querySelector('#a4 a');
  a.addEventListener('click', () => { r.display('c2.xhtml'); }); // what epub.js does with a tapped link
  a.dispatchEvent(new win.Event('click', { bubbles: true, cancelable: true, composed: true }));
  await until(() => h.page() === '1:0', 'the linked chapter'); await h.rest(); await h.at(2);
  assert.strictEqual(h.page(), '1:0');
  assert.strictEqual(h.chip(), 'Back to the voice');
});

// ---- v1.418.0: a chapter that is still being recorded, in parts ----
const SPOKEN = T[0].blocks.filter((b, i) => chunkChapter(CH[0])[i].text).map((b) => b.blockIndex);
const blockOf = (id) => { const d = new JSDOM(CH[0]).window.document; return [...d.querySelectorAll('p, h1, h2, h3, h4, h5, h6, li, blockquote, pre, figure, td')].findIndex((x) => x.id === id); };
// The server: each spoken block is 10 s; `h.made` = the ones it has. A part holds everything made from the asked one on.
async function recording(made, opts = {}) {
  const sv = { made, whole: false, asked: [], fail: false };
  const c = await reader({ ...opts, status: (spine, q) => {
    if (spine !== 0) return { status: 'processing' };
    const from = Number(q.get('block')); sv.asked.push([from, Number(q.get('char') || 0)]);
    if (sv.whole) return { status: 'ready' };
    if (sv.fail) return { status: 'failed', durationSec: null };
    const at = SPOKEN.findIndex((b) => b >= from); const ids = [];
    for (let i = at; i < SPOKEN.length && sv.made.includes(SPOKEN[i]); i++) ids.push(SPOKEN[i]);
    if (!ids.length) return { status: 'processing', part: null };
    const after = SPOKEN[at + ids.length];
    return { status: 'processing', part: { work: 'w', from: ids[0], next: after === undefined ? null : { block: after, char: 0 }, spoken: SPOKEN, durationSec: ids.length * 10,
      blocks: ids.map((b, i) => ({ blockIndex: b, startSec: i * 10, f0: 0, f1: 1 })) } };
  } });
  c.sv = sv;
  c.src = () => c.player.getSource();
  c.meta = async (sec) => { c.mp.duration = sec; c.mp.readyState = 1; c.fire('loadedmetadata'); await wait(20); await c.rest(); };
  c.end = () => { c.mp.currentTime = c.mp.duration; c.mp.ended = true; c.mp.paused = true; c.fire('pause'); const more = c.player.data.onSourceEnd(); c.fire('ended'); return more; };
  c.start = async (id, sec = 10) => {
    if (id) { await c.press(id, 500); await until(() => c.chip() === 'Read from here', 'the offer'); c.click('#reader-voice button'); } else c.click('#reader-listen-btn');
    await until(() => c.player.currentId === 'booktts:b1:0', 'the first part is on'); await c.meta(sec);
  };
  c.icon = () => c.d.querySelector('#reader-np-play use').getAttribute('href');
  c.left = () => c.d.getElementById('reader-np-left').textContent;
  return c;
}
const P = (id) => `/book/b1/tts/0/part/w/${id}`;

test('parts: the first part plays while the chapter is recorded, and says so; a long press starts at that paragraph', async () => {
  const c = await recording([blockOf('a2')]);
  await c.start('a2');
  assert.strictEqual(c.src(), P(blockOf('a2')));
  assert.deepStrictEqual(c.log.posts, [`POST /book/b1/tts/0/ensure?block=${blockOf('a2')}`], 'and the next chapter is not asked for yet');
  assert.deepStrictEqual(c.marked(), ['a2']);
  assert.strictEqual(c.left(), 'Still recording');
  assert.strictEqual(c.icon(), '#i-pause');
  assert.strictEqual(Number(c.d.getElementById('reader-np-fill').style.getPropertyValue('--p')).toFixed(3), (SPOKEN.indexOf(blockOf('a2')) / SPOKEN.length).toFixed(3));
});

test('parts: "Preparing audio" is the pill at the page\'s foot, never text over the words', async () => {
  const c = await recording([]);
  c.click('#reader-listen-btn');
  await until(() => c.chip() === 'Preparing audio', 'the pill');
  assert.ok(c.d.querySelector('#reader-voice .reader-wait'));
  assert.strictEqual(c.d.getElementById('reader-status').hidden, true);
  c.sv.made = [0];
  await until(() => c.player.currentId, 'on'); await c.meta(10);
  await until(() => c.chip() === '', 'the pill is gone');
});

test('parts: the next one is asked for near the end only, and goes on by itself; then the whole chapter from that place', async () => {
  const c = await recording([0]);
  await c.start();
  const n = c.sv.asked.length;
  await c.at(1);
  assert.strictEqual(c.sv.asked.length, n, 'a long next part needs time to be made');
  c.sv.made = [0, SPOKEN[1]];
  await c.at(5);
  await until(() => c.sv.asked.length === n + 1, 'asked');
  await wait(20);
  assert.strictEqual(c.end(), true);
  assert.deepStrictEqual(c.log.player.slice(-1), [['source', P(SPOKEN[1]), 0, true]]);
  await c.meta(10);
  assert.deepStrictEqual(c.marked(), ['a1']);
  c.sv.whole = true;
  await c.at(5); await wait(40);
  assert.strictEqual(c.end(), true);
  const sec = T[0].blocks.find((b) => b.blockIndex === SPOKEN[2]).startSec;
  assert.deepStrictEqual(c.log.player.slice(-1), [['source', '/book/b1/tts/0', sec, true]]);
  await c.meta(T[0].duration);
  assert.deepStrictEqual(c.marked(), ['a2']);
  assert.match(c.left(), /left$/);
  assert.strictEqual(c.end(), false, 'the end of the whole file is the chapter\'s');
});

test('parts: at the end of what is made it waits, says so, and goes on when there is more; pause and play while it waits', async () => {
  const c = await recording([0]);
  await c.start();
  await c.at(5); assert.strictEqual(c.end(), true);
  await until(() => c.chip() === 'Preparing audio', 'waiting');
  assert.strictEqual(c.icon(), '#i-pause');
  c.click('#reader-np-play');
  assert.deepStrictEqual([c.icon(), c.chip()], ['#i-play_arrow', '']);
  c.sv.made = SPOKEN.slice();
  await until(() => c.src() === P(SPOKEN[1]), 'the next part');
  assert.strictEqual(c.log.player.slice(-1)[0][3], false, 'paused stays paused');
  await c.meta(50);
  assert.strictEqual(c.icon(), '#i-play_arrow');
  c.click('#reader-np-play');
  assert.strictEqual(c.mp.paused, false);
});

test('parts: a tapped paragraph that is not made yet is made next, and marked at once; one in this part is just a seek', async () => {
  const c = await recording([0, SPOKEN[1]]);
  await c.start(null, 20);
  await c.press('a1', 0);
  await until(() => c.mp.currentTime === 10, 'a seek');
  assert.strictEqual(c.log.player.filter((x) => x[0] === 'source').length, 0);
  await c.press('a3', 0);
  await until(() => c.log.posts.includes(`POST /book/b1/tts/0/ensure?block=${blockOf('a3')}`), 'asked for');
  assert.strictEqual(c.mp.paused, true, 'silent, not reading on somewhere else');
  await until(() => c.chip() === 'Preparing audio' && c.marked()[0] === 'a3', 'said and marked');
  c.sv.made.push(blockOf('a3'));
  await until(() => c.src() === P(blockOf('a3')), 'on');
  await c.meta(10);
  assert.deepStrictEqual(c.marked(), ['a3']);
});

test('parts: paragraph steps cross the parts\' edges; past the last paragraph the next chapter', async () => {
  const c = await recording(SPOKEN.slice());
  await c.start('a2', (SPOKEN.length - 2) * 10);
  c.click('#reader-np-next');
  assert.strictEqual(c.mp.currentTime, 10, 'inside this part');
  await c.at(0.5);
  c.click('#reader-np-prev');
  await until(() => c.src() === P(blockOf('a1')), 'the paragraph before the part');
  await c.meta((SPOKEN.length - 1) * 10);
  await c.at((SPOKEN.length - 2) * 10 + 1);
  c.click('#reader-np-next');
  await until(() => c.log.posts.includes('POST /book/b1/tts/1/ensure?block=0'), 'chapter two');
});

test('parts: the reader is left - the chain goes on in the mini player to the chapter\'s end', async () => {
  const c = await recording([0]);
  await c.start();
  c.view.destroy();
  c.sv.made = SPOKEN.slice();
  await wait(10); c.mp.currentTime = 5; c.fire('timeupdate'); await wait(30);
  assert.strictEqual(c.end(), true);
  assert.strictEqual(c.src(), P(SPOKEN[1]));
  assert.strictEqual(c.end(), false, 'the last part\'s end is the chapter\'s');
});

test('parts: somebody else\'s media on the player ends the chain', async () => {
  const c = await recording([0]);
  await c.start();
  c.player.currentId = 'song';
  const n = c.sv.asked.length;
  c.mp.currentTime = 9; c.fire('timeupdate'); await wait(30);
  assert.strictEqual(c.sv.asked.length, n);
});

test('parts: a chapter that fails half way is asked for once more, then says so; Play tries again', async () => {
  const c = await recording([0]);
  await c.start();
  c.sv.fail = true;
  await c.at(5); c.end();
  await until(() => /could not be recorded/.test((c.d.querySelector('.ui-toast__text') || {}).textContent || ''), 'said so');
  assert.strictEqual(c.log.posts.filter((p) => p.endsWith(`ensure?block=${SPOKEN[1]}`)).length, 1);
  assert.strictEqual(c.icon(), '#i-play_arrow');
  c.sv.fail = false; c.sv.made = SPOKEN.slice();
  c.click('#reader-np-play');
  await until(() => c.src() === P(SPOKEN[1]), 'goes on');
});

for (const how of ['prev', 'tap']) {
  test(`parts: a part's end where it waits: ${how === 'prev' ? 'Previous goes' : 'a tap goes'} to what this part holds, and plays`, async () => {
    const c = await recording([0, SPOKEN[1]]);
    await c.start(null, 20);
    await c.at(15); assert.strictEqual(c.end(), true);
    await until(() => c.chip() === 'Preparing audio', 'waiting');
    if (how === 'prev') c.click('#reader-np-prev'); else await c.press('a1', 0);
    await until(() => !c.mp.paused, 'it plays');
    assert.deepStrictEqual([c.mp.currentTime, c.chip(), c.src()], [10, '', P(0)], how);
    c.sv.made = SPOKEN.slice(); await wait(800);
    assert.strictEqual(c.src(), P(0), 'the next part waits for this one\'s end');
    assert.strictEqual(c.end(), true);
    await until(() => c.src() === P(SPOKEN[2]), 'then goes on');
  });
}

test('parts: Listen on the paragraph the part on now begins with goes back to it', async () => {
  const c = await recording([0, SPOKEN[1], SPOKEN[2]]);
  await c.start(null, 30);
  await c.at(25);
  assert.deepStrictEqual(c.marked(), ['a2']);
  c.click('#reader-listen-btn');
  await until(() => c.mp.currentTime === 0, 'the start');
  await until(() => c.marked()[0] !== 'a2', 'and its mark');
});

test('parts: a part that will not load is fetched again; the bar never goes dead', async () => {
  const c = await recording([0, SPOKEN[1]]);
  await c.start(null, 20);
  await c.at(12);
  c.mp.error = { code: 4 }; c.sv.made = []; c.fire('error');
  await until(() => c.chip() === 'Preparing audio', 'said');
  c.sv.made = SPOKEN.slice(); c.mp.error = null;
  await until(() => c.src() === P(SPOKEN[1]), 'from the paragraph it was in');
});

test('parts: opened again on the chapter the player holds: the asked part is put on over the old one', async () => {
  const c = await recording([0, SPOKEN[1]]);
  c.player.currentId = 'booktts:b1:0'; c.player.data = { streamSrc: '/book/b1/tts/0/part/old/3' };
  c.click('#reader-listen-btn');
  await until(() => c.src() === P(0), 'on');
  assert.deepStrictEqual(c.log.player.filter((x) => x[0] === 'source'), [['source', P(0), 0, false]]);
});

test('parts: Listen pressed again leaves ONE chain asking for the next part', async () => {
  const c = await recording([0]);
  await c.start();
  c.click('#reader-listen-btn');
  await wait(50); await c.meta(10);
  c.sv.made = [0, SPOKEN[1]];
  const n = c.sv.asked.length;
  await c.at(5); await wait(30);
  assert.strictEqual(c.sv.asked.length, n + 1);
});
