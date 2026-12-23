'use strict';
// FileTube chapter parts (v1.418.0, plan 2026-12-22-listen-revamp). A chapter of "Listen from Here" that is still being
// recorded plays as a chain of short files: the server cuts what is made (GET .../tts/:spine/next), this asks for the next
// one shortly before the current one ends and puts it on in the player's own end-of-file moment. When the whole chapter is
// recorded it goes over to that file at the next boundary, and from then on everything is as it always was.
//
// The chain belongs to the PLAYER's item, not to the reader page: narration goes on in the mini player after the reader is
// left, so it holds no page state. The reader listens through `onChange`. Loaded by read.js with the EPUB reader.

const CP_ASK_AHEAD_SEC = 8;  // ask this long before a part ends: late enough for a long next part, early enough to have it
const CP_ASK_EVERY_MS = 700; // while the server has nothing yet
const CP_GIVE_UP_MS = 120000;

// o: { book, spine, id (the player's item), player, media (() => the element), onChange(what) }
//   what: 'source' (another file is on; see .source) | 'waiting' | 'failed'
// -> { source, waiting, wanted (it plays when it comes), begin(source), ended(), more(), goTo(block), resume(), hold(), stop() }
//   source = { src, startSec, part | null, blocks }: part null = the whole chapter
function createChapterParts(o) {
  const url = `/book/${encodeURIComponent(o.book)}/tts/${o.spine}`;
  const api = `/api/books/${encodeURIComponent(o.book)}/tts/${o.spine}/next`;
  let place = null;     // where the next file begins: { block, char }; null = the chapter ends with this one
  let upcoming = null;  // the next source, ready to go on
  let asking = null;    // the one question in flight, by identity: a newer one makes an older answer nothing
  let timer = null;
  let since = 0;        // when this wait began
  let retried = false;
  let stopped = false;
  const chain = { source: null, waiting: false, wanted: true };

  const alive = () => !stopped && Boolean(o.player()) && o.player().currentId === o.id;
  const ensure = (block) => fetch(`${url}/ensure?block=${block}`, { method: 'POST' }).then((r) => { if (!r.ok) throw new Error(`ensure ${r.status}`); });

  async function find(at) {
    const got = await fetch(`${api}?block=${at.block}&char=${at.char}`).then((r) => { if (!r.ok) throw new Error(`next ${r.status}`); return r.json(); });
    if (got.part) return { status: got.status, source: partSource(url, got.part) };
    if (got.status !== 'ready') return { status: got.status, durationSec: got.durationSec, source: null };
    const blocks = await fetch(`${url}/blocks`).then((r) => { if (!r.ok) throw new Error(`blocks ${r.status}`); return r.json(); });
    return { status: 'ready', source: { src: url, startSec: window.FileTubeReadAlong.raPlaceSec(blocks, at), part: null, blocks } };
  }

  function ask() {
    clearTimeout(timer);
    if (asking || upcoming || !place || !alive()) return;
    const mine = {};
    asking = mine;
    if (!since) since = Date.now();
    find(place).catch((err) => ({ status: 'error', err })).then(async (got) => {
      if (asking !== mine || !alive()) return;
      if (!got.source && got.status !== 'processing' && got.status !== 'pending') {
        // Failed, or the server was restarted and knows nothing of it: ask for the rest of the chapter once more.
        if (retried) { if (got.err) console.error('Chapter parts:', got.err); fail(); return; }
        retried = true;
        await ensure(place.block).catch(() => {});
        if (asking !== mine) return;
      }
      asking = null;
      if (got.source) { upcoming = got.source; since = 0; retried = false; if (chain.waiting) swap(); return; }
      if (Date.now() - since > CP_GIVE_UP_MS) { fail(); return; }
      timer = setTimeout(ask, CP_ASK_EVERY_MS);
    });
  }
  function fail() {
    asking = null;
    since = 0;
    retried = false;
    chain.failed = true;
    if (chain.waiting) { chain.waiting = false; o.onChange('failed'); }
  }
  function swap() {
    const source = upcoming;
    upcoming = null;
    chain.waiting = false;
    take(source);
    o.player().continueWith(o.id, source.src, source.startSec, chain.wanted);
    o.onChange('source');
  }
  function take(source) { chain.source = source; chain.failed = false; place = source.part ? source.part.next : null; }
  function wait() {
    chain.waiting = true;
    chain.failed = false;
    o.onChange('waiting');
    ask();
  }
  function look() {
    if (!alive()) { chain.stop(); return; }
    const el = o.media();
    if (!place || chain.failed || !el || !Number.isFinite(el.duration)) return;
    if ((el.duration - el.currentTime) / (el.playbackRate || 1) < CP_ASK_AHEAD_SEC) ask();
  }

  // The first file, already on in the player.
  chain.begin = (source) => { take(source); const el = o.media(); if (el) el.addEventListener('timeupdate', look); };
  // The player's file ended. true = there is more of this chapter (it is on, or comes when it is made).
  chain.ended = () => {
    if (!alive() || !place) return false;
    chain.wanted = true;
    if (upcoming) swap(); else wait();
    return true;
  };
  // The voice to a paragraph this file does not hold: it is made next, and the player waits for it, silent.
  chain.goTo = (block) => {
    place = { block, char: 0 };
    upcoming = null;
    asking = null;
    since = 0;
    chain.wanted = true;
    const el = o.media();
    if (el && !el.paused) o.player().pause();
    chain.waiting = true;
    chain.failed = false;
    o.onChange('waiting');
    ensure(block).catch(() => {}).then(() => { if (place && place.block === block && alive()) ask(); });
  };
  // Play pressed at a part's end (the sleep timer stopped it there, or the rest failed); pause pressed while it waits.
  chain.resume = () => { chain.wanted = true; if (!chain.waiting && place) { if (upcoming) swap(); else wait(); } };
  chain.more = () => Boolean(place); // the chapter does not end with this file
  chain.hold = () => { chain.wanted = false; };
  chain.stop = () => {
    stopped = true;
    asking = null;
    clearTimeout(timer);
    const el = o.media();
    if (el) el.removeEventListener('timeupdate', look);
  };
  return chain;
}

function partSource(url, part) { return { src: `${url}/part/${part.work}/${part.from}`, startSec: 0, part, blocks: part.blocks }; }

const CHAPTER_PARTS = { CP_ASK_AHEAD_SEC, CP_ASK_EVERY_MS, createChapterParts, partSource };
if (typeof module !== 'undefined' && module.exports) module.exports = CHAPTER_PARTS;
if (typeof window !== 'undefined') window.FileTubeChapterParts = CHAPTER_PARTS;
