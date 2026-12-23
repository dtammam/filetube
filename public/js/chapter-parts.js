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
const CP_LOSSES_MAX = 2;     // a file that will not play is fetched again this often, then said

// o: { book, spine, id (the player's item), player, media (() => the element), onChange(what) }
//   what: 'source' (another file is on; see .source) | 'waiting' | 'failed'
// -> { source, waiting, wanted (it plays when it comes), broken (the file on now stopped loading), begin(source), ended(),
//      more(), goTo(block), back(), resume(), transport(what), nextBlock(), stop() }
//   source = { src, startSec, part | null, blocks }: part null = the whole chapter
function createChapterParts(o) {
  const url = `/book/${encodeURIComponent(o.book)}/tts/${o.spine}`;
  const api = `/api/books/${encodeURIComponent(o.book)}/tts/${o.spine}/next`;
  let place = null;     // where the next file begins: { block, char }; null = the chapter ends with this one
  let upcoming = null;  // { source, at }: the next source, ready to go on, and the place it begins
  let begun = null;     // the place the file on now begins
  let heard = 0;        // the clock's last word on that file
  let losses = 0;       // files that would not load, since the voice last got past the paragraph of one
  let lostIn = -1;      // that paragraph
  let jumped = false;   // this wait is for a paragraph somebody asked for, not for the next part
  let asking = null;    // the one question in flight, by identity: a newer one makes an older answer nothing
  let timer = null;
  let since = 0;        // when this wait began
  let retried = false;
  let stopped = false;
  const chain = { source: null, waiting: false, wanted: true, broken: false };
  const after = (source) => (source.part ? source.part.next : null);
  // The player's own controls (lock screen, mini player) show a wait as playing: they are told first.
  const tell = (what) => { const player = o.player(); if (player && player.transportChanged) player.transportChanged(); o.onChange(what); };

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
    const at = place;
    find(at).catch((err) => ({ status: 'error', err })).then(async (got) => {
      if (asking !== mine || !alive()) return;
      // 'error' = no answer (the network, a server on its way back up): "nothing yet", until the wait is given up.
      if (!got.source && (got.status === 'failed' || got.status === 'none')) {
        // Failed, or the server was restarted and knows nothing of it: ask for the rest of the chapter once more.
        if (retried) { fail(); return; }
        retried = await ensure(at.block).then(() => true, () => false);
        if (asking !== mine) return;
      }
      asking = null;
      if (got.source) { upcoming = { source: got.source, at }; since = 0; retried = false; if (chain.waiting) swap(); return; }
      if (got.status === 'pending') since = Date.now(); // somebody else's chapter goes first; the server comes back to this one
      if (Date.now() - since > CP_GIVE_UP_MS) { if (got.err) console.error('Chapter parts:', got.err); fail(); return; }
      timer = setTimeout(ask, CP_ASK_EVERY_MS);
    });
  }
  function fail() {
    asking = null;
    since = 0;
    retried = false;
    chain.failed = true;
    if (jumped) { place = chain.broken ? spot() : after(chain.source); jumped = false; } // what is on goes on where it was, to ITS next part
    if (chain.waiting) { chain.waiting = false; tell('failed'); }
  }
  function swap() {
    const { source, at } = upcoming;
    upcoming = null;
    chain.waiting = false;
    take(source, at);
    o.player().continueWith(o.id, source.src, source.startSec, chain.wanted);
    tell('source');
  }
  function take(source, at) {
    Object.assign(chain, { source, failed: false, broken: false });
    place = after(source);
    begun = at;
    heard = 0;
    jumped = false;
  }
  function wait() {
    chain.waiting = true;
    chain.failed = false;
    tell('waiting');
    ask();
  }
  // The start of the paragraph the voice is in, in the file on now.
  function spot() {
    const blocks = chain.source.blocks;
    const on = blocks.filter((b) => b.startSec <= heard).pop();
    return !(heard > 0) || !on || on === blocks[0] ? begun : { block: on.blockIndex, char: 0 };
  }
  // The file on now will not load: its part was deleted while the listener paused, or the network or the server went away.
  // No 'ended' ever comes of that, so the paragraph it was in is asked for again (by then maybe the whole chapter).
  function lost() {
    const el = o.media();
    if (!alive() || !el.error || o.player().getSource() !== chain.source.src) return;
    chain.broken = true;
    if (chain.waiting) return;
    if (heard > 0) chain.wanted = !el.paused;
    place = spot();
    lostIn = place.block;
    upcoming = null;
    asking = null;
    losses += 1;
    if (losses > CP_LOSSES_MAX) { losses = 0; chain.waiting = true; fail(); } else wait();
  }
  function look() {
    if (!alive()) { chain.stop(); return; }
    const el = o.media();
    if (el && !chain.broken && !el.ended) { heard = el.currentTime; if (losses && heard > 0 && spot().block > lostIn) losses = 0; }
    if (!place || chain.failed || !el || !Number.isFinite(el.duration)) return;
    if ((el.duration - el.currentTime) / (el.playbackRate || 1) < CP_ASK_AHEAD_SEC) ask();
  }

  // The first file, already on in the player.
  chain.begin = (source) => {
    take(source, { block: source.blocks[0].blockIndex, char: 0 });
    const el = o.media();
    if (el) { el.addEventListener('timeupdate', look); el.addEventListener('error', lost); }
  };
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
    jumped = true;
    losses = 0;
    upcoming = null;
    asking = null;
    since = 0;
    const el = o.media();
    if (el && !el.paused) o.player().pause();
    chain.wanted = true; // after the pause, which says otherwise (transport)
    chain.waiting = true;
    chain.failed = false;
    tell('waiting');
    ensure(block).catch(() => {}).then(() => { if (place && place.block === block && alive()) ask(); });
  };
  // The voice stays with the file that is on after all (a paragraph it holds was asked for during a wait).
  chain.back = () => {
    clearTimeout(timer);
    chain.waiting = false;
    asking = null;
    since = 0;
    retried = false;
    jumped = false;
    place = after(chain.source);
    tell('back');
  };
  // Every play and pause of the player (its button, the lock screen, the mini player) asks here first. what: 'play' |
  // 'pause' | 'toggle' | null (only asks). -> null: nothing is waited for, do it yourself; else whether sound is wanted.
  chain.transport = (what) => {
    const el = o.media();
    if (!alive() || !el) return null;
    if (chain.waiting) {
      if (what) { chain.wanted = what === 'toggle' ? !chain.wanted : what === 'play'; tell('waiting'); }
      return chain.wanted;
    }
    if (what) chain.wanted = what === 'toggle' ? el.paused : what === 'play';
    if (!what || !chain.wanted || !place || !(chain.broken || el.ended)) return null;
    chain.resume();
    return true;
  };
  chain.nextBlock = () => (place ? place.block : -1);
  // Play pressed at a part's end: the sleep timer stopped it there, or the rest failed.
  chain.resume = () => { chain.wanted = true; if (!chain.waiting && place) { if (upcoming) swap(); else wait(); } };
  chain.more = () => Boolean(place); // the chapter does not end with this file
  chain.stop = () => {
    stopped = true;
    asking = null;
    clearTimeout(timer);
    const el = o.media();
    if (el) { el.removeEventListener('timeupdate', look); el.removeEventListener('error', lost); }
  };
  return chain;
}

function partSource(url, part) { return { src: `${url}/part/${part.work}/${part.from}`, startSec: 0, part, blocks: part.blocks }; }

const CHAPTER_PARTS = { CP_ASK_AHEAD_SEC, CP_ASK_EVERY_MS, CP_GIVE_UP_MS, createChapterParts, partSource };
if (typeof module !== 'undefined' && module.exports) module.exports = CHAPTER_PARTS;
if (typeof window !== 'undefined') window.FileTubeChapterParts = CHAPTER_PARTS;
