#!/usr/bin/env node
'use strict';
/* global document, window, requestAnimationFrame, innerWidth */
// v1.417.0 read-along (plan 2026-12-22-listen-revamp): the real-browser proof of "Listen from Here" following the
// page. It boots the real server with a generated prose EPUB and a FAKE speech server shaped like Dean's relay
// (bearer auth, OpenAI-compatible, a WAV whose length follows the text), so the real worker synthesizes, the real
// chunker times the blocks and the real reader plays them. ffmpeg is the box's static build behind a wrapper that
// encodes Opus instead of AAC (Playwright's Chromium ships no AAC decoder; the container and the routes are the
// real ones).
//
//   node scripts/read-along-probe.js <mode> [chromium|webkit|both]
//
// Not a CI gate: a proof tool. Prints one line per case and a PASS/FAIL summary; exit 1 on any failure.

const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const REPO = path.resolve(__dirname, '..');
const KEY = 'probe-key';

// ---- the fixture: three prose chapters. A <blockquote> and a list give the chapter ancestor-only blocks (they
// share the next block's start), as real books do.
const PROSE = [
  'The tide had gone out further than anyone in the village could remember, and the harbour lay open like a hand. Boats leaned on their keels in the mud. Along the wall the old men stood without speaking, each of them doing the same sum and none of them liking the answer.',
  'Marrin came down the steps two at a time with her boots unlaced. She had heard the bell from the top road and had known, before she reached the chapel, that it was not for a wedding.',
  '“How long?” she asked.',
  'Nobody turned. Her uncle took the pipe out of his mouth, looked at it as if it belonged to somebody else, and put it in his pocket still lit. “An hour,” he said. “Perhaps a little more. It was gone before the light came up.”',
  'She walked to the end of the wall, where the stones were green and the ladder went down into nothing. Out past the bar, where there should have been forty feet of water, a line of black posts stood up from the sand. They were too even to be rocks. They had been cut, and set, and there were a great many of them.',
  '<blockquote><p>When the sea gives back the road, let no one born here walk it.</p></blockquote>',
  'It was the sort of thing grandmothers said, and like most of the sort it had been worn smooth by saying until there was nothing left on it to hold. Marrin had never once thought of it as an instruction.',
  'She sat on the top rung and laced her boots, properly, with a double knot.',
  '“Don’t be a fool,” said her uncle, though he said it quietly, and he did not come any closer to the edge to say it.',
  'The mud took her to the ankle and then, further out, to the shin. After the last of the boats it firmed, and after that it was sand, ribbed and hard and shining, with the sky lying in every hollow of it. She counted the posts as she came up to them. At sixty she stopped counting. They ran in two rows, a cart’s width apart, straight out toward the place where the horizon ought to have been.',
  '<ul><li><p>A length of rope, tarred, and cut at both ends.</p></li><li><p>A lantern with its glass whole.</p></li></ul>',
  'These were at the foot of the first post, set down side by side with some care. The lantern was warm. She held her palm over it for longer than she needed to, because she did not want to be a person who had only imagined it, and then she looked back.',
  'The village was very small. She could cover it with her thumb. The bell had stopped, and in the quiet she could hear the water, a long way off, turning over in its sleep.',
];
const CHAPTER_TITLES = ['The Low Water', 'The Road', 'What Was Set Down'];
const chapterBody = (t) => `<h1>${t}</h1>${PROSE.map((p) => (p.startsWith('<') ? p : `<p>${p}</p>`)).join('')}`;
const CHAPTERS = CHAPTER_TITLES.map(chapterBody);

// ---- the fake speech server: 24 kHz mono 16-bit, SEC_PER_CHAR seconds a character (a quiet tone, so the audio is real).
// The `parts` mode speaks at a person's pace and makes the sound as slowly as Dean's relay is documented to: one queue, up to
// four waiting requests in a batch, 0.34 s of work per second of speech alone down to 0.19 in a batch of four, each clip
// streamed as small WAV files from 0.3 s of its audio on.
const PACED = process.argv[2] === 'parts';
const SEC_PER_CHAR = Number(process.env.RA_SEC_PER_CHAR || (PACED ? 0.07 : 0.02));
const RTF = [0, 0.34, 0.27, 0.22, 0.19];
let paceQueue = []; let paceBusy = false;
function pace() {
  if (paceBusy || !paceQueue.length) return;
  paceBusy = true;
  const batch = paceQueue.splice(0, 4);
  const work = batch.reduce((n, j) => n + j.sec, 0) * RTF[batch.length] * 1000;
  for (const j of batch) {
    const steps = Math.ceil(j.sec / 0.64);
    for (let i = 0; i < steps; i++) setTimeout(() => { j.res.write(wav(j.sec / steps)); if (i === steps - 1) j.res.end(); }, 100 + (work - 100) * (i + 1) / steps);
  }
  setTimeout(() => { paceBusy = false; pace(); }, work + 20);
}
function wav(seconds) {
  const rate = 24000; const n = Math.round(rate * seconds); const head = Buffer.alloc(44); const data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) data.writeInt16LE(Math.round(Math.sin(i / 20) * 800), i * 2);
  head.write('RIFF', 0); head.writeUInt32LE(36 + data.length, 4); head.write('WAVEfmt ', 8); head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write('data', 36); head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}
function startRelay() {
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      if (req.headers.authorization !== `Bearer ${KEY}`) { res.statusCode = 401; res.end('unauthorized'); return; }
      if (req.url !== '/v1/audio/speech') { res.statusCode = 404; res.end('no'); return; }
      const body = JSON.parse(raw);
      res.writeHead(200, { 'Content-Type': 'audio/wav' });
      const sec = Math.max(0.3, body.input.length * SEC_PER_CHAR);
      if (!PACED) { res.end(wav(sec)); return; }
      const job = { sec, res };
      res.on('close', () => { paceQueue = paceQueue.filter((j) => j !== job); });
      paceQueue.push(job); setTimeout(pace, 5);
    });
  });
  return new Promise((resolve) => { srv.listen(0, '127.0.0.1', () => resolve(srv)); });
}

async function boot({ chapters = CHAPTERS, title = 'The Low Water', author = 'A. Harbour' } = {}) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'filetube-readalong-'));
  const bin = path.join(scratch, 'bin');
  fs.mkdirSync(bin);
  const real = process.env.RA_FFMPEG || path.join(os.homedir(), '.local/bin/ffmpeg-static/ffmpeg');
  fs.writeFileSync(path.join(bin, 'ffmpeg'), `#!/bin/bash\nargs=()\nfor a in "$@"; do if [[ "$a" == "aac" ]]; then args+=(libopus); else args+=("$a"); fi; done\nif [[ "$1" == "-f" ]]; then args=("\${args[@]:0:\${#args[@]}-1}" -f mp4 "\${args[-1]}"); fi\nexec "${real}" "\${args[@]}"\n`, { mode: 0o755 });
  process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;
  const relay = await startRelay();
  Object.assign(process.env, {
    DATA_DIR: path.join(scratch, 'data'), PROGRESS_FLUSH_MS: '50', FILETUBE_TTS_ENGINE: 'openai', FILETUBE_TTS_OPENAI_VOICE: 'musey',
    FILETUBE_TTS_OPENAI_KEY: KEY, FILETUBE_TTS_OPENAI_URL: `http://127.0.0.1:${relay.address().port}/v1`,
  });
  fs.mkdirSync(process.env.DATA_DIR, { recursive: true });
  const { buildEpub } = require(path.join(REPO, 'test/helpers/build-zip'));
  const server = require(path.join(REPO, 'server.js'));
  const { app, updateDatabase, scanBooks, booksDb, __mintTestSession } = server;
  const booksDir = path.join(scratch, 'books');
  fs.mkdirSync(booksDir);
  fs.writeFileSync(path.join(booksDir, 'probe.epub'), buildEpub({ title, author, chapters }));
  await updateDatabase(() => booksDb.mutate((db) => { require(path.join(REPO, 'lib/books/store')).ensureBooks(db).folders = [booksDir]; return true; }));
  await scanBooks();
  const id = Object.values(booksDb.read().items)[0].id;
  const listening = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  return { server, listening, relay, id, base: `http://127.0.0.1:${listening.address().port}`, cookie: __mintTestSession().cookie, scratch };
}

const pw = require(require.resolve('playwright', { paths: [path.join(REPO, 'tools/capture'), '/home/coder/projects/filetube/tools/capture'] }));

async function openReader(env, engine, opts = {}) {
  const browser = await pw[engine].launch(engine === 'chromium' ? { args: ['--autoplay-policy=no-user-gesture-required'] } : {});
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 393, height: 852 }, deviceScaleFactor: opts.dpr || 1, hasTouch: opts.touch !== false, isMobile: engine === 'chromium' && opts.mobile !== false });
  const [name, value] = env.cookie.split(';')[0].split('=');
  await ctx.addCookies([{ name, value, url: env.base }]);
  if (opts.prefs) await ctx.addInitScript((prefs) => { for (const [k, v] of Object.entries(prefs)) localStorage.setItem(k, v); }, opts.prefs);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e && e.message)));
  await page.goto(`${env.base}/read.html?b=${encodeURIComponent(env.id)}`, { waitUntil: 'load' });
  await page.waitForFunction(() => { const p = document.getElementById('reader-pane'); return p && p.dataset.ptPlace; }, null, { timeout: 30000 });
  await settle(page);
  return { browser, ctx, page, errors };
}
async function settle(page, ms = 400) {
  await page.waitForFunction(() => document.getElementById('reader-pane').dataset.ptTurning === '0', null, { timeout: 15000 });
  await page.waitForTimeout(ms);
}

module.exports = { boot, openReader, settle, PROSE, CHAPTERS, CHAPTER_TITLES };

// ---- the modes. Each drives the real reader; `voiceState` reads the page as a person would see it.
const results = [];
function check(name, ok, detail) { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === undefined ? '' : `  ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`); }

const voiceState = (page) => page.evaluate(() => {
  const mp = document.getElementById('media-player');
  const pages = [...document.querySelectorAll('.pt-page')].map((pg) => {
    const f = pg.querySelector('iframe');
    if (!f || !f.contentDocument) return null;
    const box = f.closest('.epub-container');
    const m = f.contentDocument.querySelectorAll('[data-ft-spoken]');
    const on = m[0] && [...m[0].getClientRects()].some((q) => Math.floor((q.left + 1) / box.clientWidth) === Math.round(box.scrollLeft / box.clientWidth));
    return { marks: m.length, text: m[0] ? m[0].textContent.slice(0, 40) : null, on: Boolean(on), title: (f.contentDocument.querySelector('h1') || {}).textContent };
  }).filter(Boolean);
  const host = document.getElementById('reader-pane');
  const box = host.getBoundingClientRect();
  // what is painted in the middle of the page
  const el = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
  const f = el && el.closest && (el.tagName === 'IFRAME' ? el : null);
  let shown = null;
  if (f) { const b = f.closest('.epub-container'); shown = { page: Math.round(b.scrollLeft / b.clientWidth), title: (f.contentDocument.querySelector('h1') || {}).textContent, mark: null };
    const m = f.contentDocument.querySelector('[data-ft-spoken]');
    if (m) shown.mark = { text: m.textContent.slice(0, 40), on: [...m.getClientRects()].some((q) => Math.floor((q.left + 1) / b.clientWidth) === shown.page) }; }
  const chip = document.getElementById('reader-voice');
  return { t: mp && mp.currentTime, d: mp && mp.duration, paused: mp && mp.paused, rate: mp && mp.playbackRate, vol: mp && mp.volume, place: host.dataset.ptPlace, shown, pages, chip: chip.hidden ? '' : chip.textContent,
    bar: !document.getElementById('reader-nowplaying').hidden, chapter: document.getElementById('reader-np-chapter').textContent, left: document.getElementById('reader-np-left').textContent };
});
const seekTo = (page, sec) => page.evaluate((s) => window.FileTube.player.seek(s), sec);
const blocksJson = (env, spine) => fetch(`${env.base}/book/${encodeURIComponent(env.id)}/tts/${spine}/blocks`, { headers: { cookie: env.cookie.split(';')[0] } }).then((r) => r.json());
async function until(page, fn, ms = 12000) {
  const end = Date.now() + ms; let s;
  while (Date.now() < end) { s = await voiceState(page); if (fn(s)) return s; await page.waitForTimeout(120); }
  return Object.assign(s || {}, { timedOut: true });
}
// The other modes are about a chapter that is recorded: `parts` is about one that is not.
async function recorded(env, spine = 0) {
  const headers = { cookie: env.cookie.split(';')[0] }; const url = `${env.base}/api/books/${encodeURIComponent(env.id)}/tts/${spine}/status`;
  await fetch(`${env.base}/book/${encodeURIComponent(env.id)}/tts/${spine}/ensure`, { method: 'POST', headers });
  while ((await (await fetch(url, { headers })).json()).status !== 'ready') await new Promise((r) => setTimeout(r, 100));
}
async function listen(page) {
  await page.click('#reader-listen-btn');
  return until(page, (s) => s.bar && !s.paused && s.t > 0 && s.shown && s.shown.mark, 30000);
}
// A tap / hold on a paragraph of the page in front, by its text.
async function pressText(page, text, ms = 0) {
  const at = await page.evaluate((want) => {
    const box = document.getElementById('reader-pane').getBoundingClientRect();
    const f = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    const fr = f.getBoundingClientRect(); const c = f.closest('.epub-container').getBoundingClientRect();
    const p = [...f.contentDocument.querySelectorAll('p, h1')].find((x) => x.textContent.includes(want) && [...x.getClientRects()].some((q) => fr.left + q.left >= c.left - 1 && fr.left + q.left < c.right));
    if (!p) return null;
    const q = [...p.getClientRects()].find((r) => fr.left + r.left >= c.left - 1 && fr.left + r.left < c.right);
    return { x: box.left + box.width / 2, y: fr.top + q.top + Math.min(12, q.height / 2) };
  }, text);
  if (!at) throw new Error(`"${text}" is not on the page`);
  await page.mouse.move(at.x, at.y); await page.mouse.down();
  if (ms) await page.waitForTimeout(ms);
  await page.mouse.up();
}

const MODES = {
  // The whole read-along on the real chain: Listen, the mark, a page turned by the voice, by hand, Back, tap, chapter end.
  async follow(env, engine) {
    await recorded(env);
    const r = await openReader(env, engine); const { page } = r;
    await listen(page);
    await settle(page, 1500); // the bar's arrival re-fits the book once
    let s = await voiceState(page);
    check('Listen marks the paragraph being read', s.shown && s.shown.mark && s.shown.mark.on, s.shown);
    check('one mark in every view of the chapter, none elsewhere', s.pages.every((p) => p.marks === (p.title === CHAPTER_TITLES[0] ? 1 : 0)), s.pages.map((p) => p.marks));
    const layout = () => page.evaluate(() => { const f = [...document.querySelectorAll('.pt-page iframe')][0]; return [...f.contentDocument.querySelectorAll('p')].map((p) => [...p.getClientRects()].map((q) => [q.left, q.top, q.width, q.height].map(Math.round))); });
    const marked = await layout();
    await page.evaluate(() => { for (const f of document.querySelectorAll('.pt-page iframe')) for (const m of f.contentDocument.querySelectorAll('[data-ft-spoken]')) m.removeAttribute('data-ft-spoken'); });
    check('the mark moves no line (stop rule c)', JSON.stringify(marked) === JSON.stringify(await layout()));
    const blocks = await blocksJson(env, 0);
    // follow the voice to the end of the chapter and record every page change with the paint state around it
    const start = s.place;
    await page.evaluate(() => { window.__p = []; const h = document.getElementById('reader-pane'); const tick = () => { const b = h.getBoundingClientRect(); const e = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); const cd = e && e.tagName === 'IFRAME' && e.contentDocument; const blank = !(cd && cd.body && cd.body.childElementCount); window.__p.push([h.dataset.ptPlace, h.dataset.ptTurning, blank ? 1 : 0]); requestAnimationFrame(tick); }; tick(); });
    await seekTo(page, blocks[3].startSec);
    s = await until(page, (x) => x.place !== start && x.shown && x.shown.mark && x.shown.mark.on, 25000);
    const trace = await page.evaluate(() => window.__p);
    check('the page turned by itself, animated, onto the voice', !s.timedOut && trace.some((q) => q[1] === '1'), { from: start, to: s.place, turningFrames: trace.filter((q) => q[1] === '1').length });
    check('no blank frame on the follow (stop rule b)', trace.filter((q) => q[1] === '0' && q[2]).length === 0, { frames: trace.length, blankAtRest: trace.filter((q) => q[1] === '0' && q[2]).length });
    // by hand
    await settle(page); await page.keyboard.press('ArrowLeft'); await settle(page, 600);
    s = await voiceState(page); const held = s.place;
    check('a page turned back by hand shows the chip', s.chip === 'Back to the voice', s.chip);
    await page.waitForTimeout(3000);
    check('and is not yanked away', (await voiceState(page)).place === held);
    await page.click('#reader-voice button');
    s = await until(page, (x) => x.shown && x.shown.mark && x.shown.mark.on && x.chip === '');
    check('Back to the voice returns', !s.timedOut, { place: s.place, chip: s.chip });
    // tap
    await page.evaluate(() => window.FileTube.player.pause()); await settle(page);
    const visible = await page.evaluate(() => { const b = document.getElementById('reader-pane').getBoundingClientRect(); const f = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); const c = f.closest('.epub-container'); const pg = Math.round(c.scrollLeft / c.clientWidth); const all = [...f.contentDocument.querySelectorAll('p')].filter((p) => !p.hasAttribute('data-ft-spoken') && Math.floor((p.getClientRects()[0].left + 1) / c.clientWidth) === pg); const p = all[all.length - 1]; return p && p.textContent.slice(0, 40); });
    await pressText(page, visible);
    s = await until(page, (x) => x.shown && x.shown.mark && x.shown.mark.text === visible, 4000);
    check('a tapped paragraph takes the voice', !s.timedOut, { tapped: visible, marked: s.shown && s.shown.mark });
    // chapter end
    await page.evaluate(() => { const mp = document.getElementById('media-player'); window.FileTube.player.seek(mp.duration - 1.2); window.FileTube.player.play(); });
    s = await until(page, (x) => x.shown && x.shown.title === CHAPTER_TITLES[1] && x.shown.mark && !x.paused, 30000);
    check('the chapter\'s end goes on to the next chapter\'s page', !s.timedOut, { shown: s.shown, chapter: s.chapter, t: s.t });
    // Loop left on by a song does not trap the book; a jump far away has no blank frame
    await page.evaluate(() => { window.FileTube.player.setLoop(true); window.__p.length = 0; });
    const b1 = await blocksJson(env, 1);
    const lastText = 'The village was very small.';
    await seekTo(page, b1[b1.length - 1].startSec);
    s = await until(page, (x) => x.shown && x.shown.mark && x.shown.mark.on && x.shown.mark.text.startsWith(lastText));
    check('a paragraph on a later page is followed', !s.timedOut, { place: s.place, mark: s.shown && s.shown.mark });
    await page.evaluate(() => window.FileTube.player.pause()); await settle(page, 1200);
    await page.evaluate(() => { window.__p.length = 0; });
    const gen = (await voiceState(page)).place;
    await seekTo(page, 0);
    s = await until(page, (x) => x.place !== gen && x.shown && x.shown.mark && x.shown.mark.on && x.shown.mark.text === CHAPTER_TITLES[1]);
    await page.waitForTimeout(600);
    const t2 = await page.evaluate(() => window.__p);
    check('a jump back (sound paused) lands on the voice without a blank frame', !s.timedOut && t2.length > 30 && t2.filter((q) => q[2] && q[1] === '0').length === 0, { from: gen, to: s.place, blank: t2.filter((q) => q[2] && q[1] === '0').length, frames: t2.length });
    await page.evaluate(() => window.FileTube.player.play());
    await seekTo(page, s.d - 0.8);
    s = await until(page, (x) => x.shown && x.shown.title === CHAPTER_TITLES[2] && x.shown.mark, 30000);
    check('Loop on: the book still goes on', !s.timedOut, s.shown);
    check('no page errors', r.errors.length === 0, r.errors);
    await r.browser.close();
  },
  // The bar: speed, sleep (end of chapter, a time), paragraph steps; a long press while nothing is read.
  async bar(env, engine) {
    await recorded(env);
    const r = await openReader(env, engine); const { page } = r;
    await page.waitForSelector('#reader-listen-btn:not([hidden])');
    await pressText(page, 'How long?', 650);
    await page.waitForTimeout(200);
    let s = await voiceState(page);
    check('a long press offers "Read from here"', s.chip === 'Read from here', s.chip);
    await page.click('#reader-voice button');
    s = await until(page, (x) => x.bar && !x.paused && x.shown && x.shown.mark && x.shown.mark.text.includes('How long'), 30000);
    check('and starts at that paragraph', !s.timedOut, { t: s.t, mark: s.shown && s.shown.mark });
    await page.evaluate(() => window.FileTube.player.pause()); await page.waitForTimeout(200);
    const blocks = await blocksJson(env, 0);
    await page.click('#reader-np-next'); s = await voiceState(page);
    check('next paragraph', blocks.some((b) => Math.abs(b.startSec - s.t) < 0.06) && s.t > blocks[3].startSec, { t: s.t });
    const at = s.t; await page.click('#reader-np-prev'); s = await voiceState(page);
    check('previous paragraph', s.t < at && blocks.some((b) => Math.abs(b.startSec - s.t) < 0.06), { t: s.t });
    const src = await page.evaluate(() => document.getElementById('media-player').currentSrc);
    await page.click('#reader-np-speed'); await page.waitForTimeout(700); await page.getByText('1.5x', { exact: true }).click(); await page.waitForTimeout(500);
    s = await voiceState(page);
    check('speed 1.5x on the same audio', s.rate === 1.5 && src === await page.evaluate(() => document.getElementById('media-player').currentSrc), { rate: s.rate });
    await page.click('#reader-np-play'); await page.waitForTimeout(400);
    check('play', !(await voiceState(page)).paused);
    if (process.env.RA_SHOT) await page.screenshot({ path: `${process.env.RA_SHOT}-${engine}.png` });
    const wrap = await page.evaluate(() => { const v = window.FileTube.player; v.setSleepTimer(0.02); return v.getSleepTimer(); });
    const vol0 = (await voiceState(page)).vol;
    s = await until(page, (x) => x.paused, 8000); await page.waitForTimeout(200); s = await voiceState(page);
    check('sleep timer stops it and the volume is back', s.paused && s.vol === vol0, { wrap, vol: s.vol, stored: await page.evaluate(() => localStorage.getItem('ft-volume')) });
    await page.click('#reader-np-sleep'); await page.waitForTimeout(700); await page.getByText('End of chapter', { exact: true }).click(); await page.waitForTimeout(500);
    check('sleep armed shows on the bar', await page.getAttribute('#reader-np-sleep', 'aria-pressed') === 'true');
    await page.evaluate(() => { const mp = document.getElementById('media-player'); window.FileTube.player.seek(mp.duration - 1); window.FileTube.player.play(); });
    await page.waitForTimeout(4000); s = await voiceState(page);
    check('End of chapter stops there', s.paused && s.shown && s.shown.title === CHAPTER_TITLES[0], { t: s.t, d: s.d, title: s.shown && s.shown.title });
    await page.click('#reader-np-play');
    s = await until(page, (x) => x.shown && x.shown.title === CHAPTER_TITLES[1] && !x.paused, 30000);
    check('Play then goes on with the next chapter', !s.timedOut, s.shown);
    const g = await page.evaluate(() => { const q = (x) => { const b = document.querySelector(x).getBoundingClientRect(); return [b.left, b.top, b.width, b.height].map(Math.round); }; return { bar: q('#reader-nowplaying'), foot: q('.reader-bottombar'), nav: q('#bottom-nav'), play: q('#reader-np-play'), overflow: document.documentElement.scrollWidth - innerWidth }; });
    check('the bar sits between the page and the bottom bar', g.foot[1] + g.foot[3] <= g.bar[1] + 1 && (g.nav[3] === 0 || g.bar[1] + g.bar[3] <= g.nav[1] + 1) && g.overflow <= 0, g);
    check('no page errors', r.errors.length === 0, r.errors);
    await r.browser.close();
  },
  // The two-page view, with a real mouse: a paragraph on either page takes the voice (also after a turn), both pages count
  // as visible, and past them one ordinary turn. The voice's own turn, caught and put back, stays put.
  async spread(env, engine) {
    await recorded(env);
    const r = await openReader(env, engine, { viewport: { width: 1280, height: 800 }, mobile: false, touch: false }); const { page } = r;
    await listen(page);
    await settle(page, 1500);
    const side = (want) => page.evaluate((w) => {
      const pane = document.getElementById('reader-pane').getBoundingClientRect(); const mid = pane.left + pane.width / 2;
      for (let y = pane.top + 60; y < pane.bottom - 60; y += 8) {
        const x = w === 'left' ? mid - 180 : mid + 180;
        const f = document.elementFromPoint(x, y);
        if (!f || f.tagName !== 'IFRAME') return { x, y, covered: f && f.className };
        const b = f.getBoundingClientRect(); const p = f.contentDocument.elementFromPoint(x - b.left, y - b.top);
        const node = p && p.closest('p'); if (!node || node.hasAttribute('data-ft-spoken')) continue;
        const box = f.closest('.epub-container'); const starts = Math.floor((node.getClientRects()[0].left + 1) / box.clientWidth) === Math.round(box.scrollLeft / box.clientWidth);
        if (starts) return { x, y, text: node.textContent.slice(0, 40), chapter: (f.contentDocument.querySelector('h1') || {}).textContent }; // begins on this page
      }
      return null;
    }, want);
    const markedText = () => page.evaluate(() => { for (const f of document.querySelectorAll('.pt-page iframe')) { const m = f.contentDocument.querySelector('[data-ft-spoken]'); if (m) return m.textContent.slice(0, 40); } return null; });
    const place = () => page.evaluate(() => document.getElementById('reader-pane').dataset.ptPlace);
    const clock = () => page.evaluate(() => document.getElementById('media-player').currentTime);
    check('two pages', await page.evaluate(() => document.querySelector('.pt-desk').classList.contains('is-spread')));
    for (const when of ['at the start', 'after a turn']) {
      if (when === 'after a turn') { await page.keyboard.press('ArrowRight'); await settle(page, 1200); }
      for (const w of ['right', 'left']) {
        const at = await side(w); const before = await place(); const was = await clock();
        if (at && at.text) { await page.mouse.click(at.x, at.y); await page.waitForTimeout(500); }
        const got = await markedText();
        if (at && at.text && at.chapter !== CHAPTER_TITLES[0]) check(`a tap in a chapter that is not being read moves nothing (${w} page, ${when})`, Math.abs(await clock() - was) < 3 && await place() === before, { at });
        else check(`a tap on the ${w} page takes the voice there, ${when}`, Boolean(at && at.text && got === at.text) && await place() === before, { at, got });
      }
    }
    const t0 = await clock(); await page.keyboard.press('ArrowLeft'); await settle(page, 1200);
    check('an arrow key turns the page and leaves the clock alone', Math.abs(await clock() - t0) < 4 && await clock() >= t0, { t0, now: await clock() });
    check('no page errors', r.errors.length === 0, r.errors);
    await r.browser.close();
  },
  // A chapter that is still being recorded: the wait for the first sound, the silence at each part's edge, the move to the
  // whole chapter, a paragraph asked for that is not made yet. RA_SHOT=<path prefix> saves the "Preparing audio" pill.
  async parts(env, engine) {
    const r = await openReader(env, engine, { dpr: process.env.RA_SHOT ? 2 : 1 }); const { page } = r;
    await page.evaluate(() => {
      const w = window.__p = { files: [], gaps: [], ended: 0, tap: 0, first: 0 };
      const look = () => {
        const m = document.getElementById('media-player');
        if (!m) { setTimeout(look, 20); return; }
        m.addEventListener('ended', () => { w.ended = performance.now(); }, true);
        m.addEventListener('loadstart', () => { const f = m.getAttribute('src'); if (f && w.files[w.files.length - 1] !== f) w.files.push(f); });
        const moving = () => {
          if (!m.paused && m.currentTime > 0) {
            if (!w.first) w.first = performance.now();
            if (w.ended) { w.gaps.push(Math.round(performance.now() - w.ended)); w.ended = 0; }
          }
          setTimeout(moving, 5);
        };
        moving();
      };
      look();
    });
    await page.evaluate(() => { window.__p.tap = performance.now(); document.getElementById('reader-listen-btn').click(); });
    await until(page, (x) => /Preparing audio/.test(x.chip), 3000);
    check('the wait is said by the pill', /Preparing audio/.test((await voiceState(page)).chip) && await page.evaluate(() => document.getElementById('reader-status').hidden));
    if (process.env.RA_SHOT) await page.screenshot({ path: `${process.env.RA_SHOT}-${engine}.png` });
    let s = await until(page, (x) => x.bar && !x.paused && x.t > 0 && x.shown && x.shown.mark, 30000);
    const first = await page.evaluate(() => Math.round(window.__p.first - window.__p.tap));
    check('first sound within 5 s (3 s is the target on the real server)', !s.timedOut && first < 5000, `${first} ms`);
    check('the bar says it is still recording', s.left === 'Still recording' && s.chip === '', { left: s.left, chip: s.chip });
    const marks = []; const end = Date.now() + 26000;
    while (Date.now() < end) { s = await voiceState(page); const m = s.shown && s.shown.mark && s.shown.mark.text; if (m && marks[marks.length - 1] !== m) marks.push(m); await page.waitForTimeout(150); }
    const order = ['The Low Water', ...PROSE].map((t) => t.replace(/<[^>]+>/g, '').slice(0, 40));
    const at = marks.map((m) => order.findIndex((t) => t.startsWith(m.slice(0, 20))));
    check('the marked paragraph only ever goes on, none passed over', at.length > 1 && at.every((v, i) => i === 0 || v === at[i - 1] + 1), at);
    let p = await page.evaluate(() => window.__p);
    check('parts followed each other', p.files.filter((f) => /part/.test(f)).length > 1, p.files.map((f) => f.split('/').slice(4).join('/')));
    check('no wait between them, and little silence', p.gaps.length > 0 && Math.max(...p.gaps) < 400, `ms ${JSON.stringify(p.gaps)}`);
    // A step past what this part holds, over and over: the voice lands on that paragraph, made or not.
    const was = at[at.length - 1];
    for (let i = 0; i < 3; i++) { await page.click('#reader-np-next'); await page.waitForTimeout(60); }
    s = await until(page, (x) => !x.paused && x.t > 0 && x.shown && x.shown.mark && order.findIndex((t) => t.startsWith(x.shown.mark.text.slice(0, 20))) >= was + 3 && x.chip === '', 25000);
    check('three paragraphs on: the voice and the page are there', !s.timedOut, s.shown);
    await recorded(env);
    await page.evaluate(() => { const m = document.getElementById('media-player'); window.FileTube.player.seek(Math.max(m.currentTime, m.duration - 9)); });
    s = await until(page, (x) => /left$/.test(x.left), 30000); // over the part's edge
    p = await page.evaluate(() => window.__p);
    check('recorded: it went over to the whole chapter by itself', !s.timedOut && /\/tts\/0$/.test(p.files[p.files.length - 1]) && !s.paused, { left: s.left, t: s.t, last: p.files[p.files.length - 1] });
    check('no page errors', r.errors.length === 0, r.errors);
    await r.browser.close();
  },
};

async function main() {
  const [mode, which = 'chromium'] = process.argv.slice(2);
  if (!MODES[mode]) { console.log(`usage: node scripts/read-along-probe.js <${Object.keys(MODES).join('|')}> [chromium|webkit|both]`); process.exit(2); }
  // One process and one library per engine: the book reopens where the last reader left it, and every mode starts at chapter one.
  if (which === 'both') {
    const codes = ['chromium', 'webkit'].map((engine) => require('node:child_process').spawnSync(process.execPath, [__filename, mode, engine], { stdio: 'inherit' }).status);
    process.exit(codes.every((c) => c === 0) ? 0 : 1);
  }
  const env = await boot();
  console.log(`--- ${mode} ${which}`);
  try { await MODES[mode](env, which); } catch (e) { check(`${mode} ${which} ran to its end`, false, String(e && e.message).slice(0, 400)); }
  console.log(`${results.filter(Boolean).length}/${results.length} passed`);
  process.exit(results.every(Boolean) ? 0 : 1);
}
if (require.main === module) main();
