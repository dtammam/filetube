'use strict';

// v1.418.0 (plan 2026-12-22-listen-revamp, R9 / R10): what the synthesis worker makes, in which order, and which finished
// audio can already be played. PURE: no fs, no network, no clock.
//
// A chapter's blocks (tts-chunk.js) become PIECES: a server engine gets sentences of at most PIECE_MAX characters (a piece
// never crosses a block), espeak-ng and piper get the whole block as before. The piece the listener asked for comes first and
// is short, so that sound starts soon; the rest of the chapter follows, then what lies before it.

const PIECE_MAX = 220;      // the relay's own export chunk; well inside its 45 s timeout
// The first LEAD_CHARS from the asked place (about 7 s of speech) are made in pieces no longer than that: they are the wait
// before the first sound. A chapter's title alone is under a second, so it is not the lead by itself.
const FIRST_PIECE_MAX = 100;
const LEAD_CHARS = 100;
// Made one at a time: the lead and what follows it. A server that batches gives a batch's clips back together, so the
// first sound would wait for all of them.
const SOLO_CHARS = 250;

// The last good place to cut `text` within `max` characters: a sentence's end, else a clause's, else a space, else `max`.
function cutAt(text, max) {
  const head = text.slice(0, max + 1);
  for (const re of [/[.!?\u2026]["'\u201d\u2019)\]]*\s/g, /[,;:\u2014\u2013]["'\u201d\u2019)\]]*\s/g, /\s/g]) {
    let at = -1;
    for (const m of head.matchAll(re)) if (m.index + m[0].trimEnd().length <= max) at = m.index + m[0].length;
    if (at > 0) return at;
  }
  const pair = /[\ud800-\udbff]/.test(text[max - 1]) ? 1 : 0; // never through a surrogate pair
  return Math.max(1, max - pair);
}

// -> [{ text, from }]: the pieces in order, `from` = the piece's first character in the block. Their texts, joined by the
// spaces they were cut at, are the block's text.
function splitSpeech(text, max = PIECE_MAX, firstMax = max) {
  const out = [];
  let from = 0;
  while (from < text.length) {
    const limit = out.length ? max : firstMax;
    const rest = text.slice(from);
    const len = rest.length <= limit ? rest.length : cutAt(rest, limit);
    const piece = rest.slice(0, len).trim();
    if (piece) out.push({ text: piece, from: from + rest.slice(0, len).search(/\S/) });
    from += len;
  }
  return out;
}

// Every piece of the chapter in READING order: { id, blockIndex, from, chars (the block's length), text }.
function chapterPieces(blocks, startBlock, { split = false } = {}) {
  const pieces = [];
  const first = firstSpokenFrom(blocks, startBlock);
  let lead = 0;
  for (const b of blocks) {
    if (!b.text) continue;
    const leads = b.blockIndex >= first && lead < LEAD_CHARS;
    if (leads) lead += b.text.length;
    const parts = split ? splitSpeech(b.text, PIECE_MAX, leads ? FIRST_PIECE_MAX : PIECE_MAX) : [{ text: b.text, from: 0 }];
    for (const p of parts) pieces.push({ id: pieces.length, blockIndex: b.blockIndex, from: p.from, chars: b.text.length, text: p.text });
  }
  return pieces;
}

// The block the voice starts on: the asked one, or the next with words (a heading's empty wrapper, a picture), or the
// chapter's last spoken one. null = nothing to read.
function firstSpokenFrom(blocks, startBlock) {
  const spoken = blocks.filter((b) => b.text);
  if (!spoken.length) return null;
  return (spoken.find((b) => b.blockIndex >= (startBlock || 0)) || spoken[spoken.length - 1]).blockIndex;
}

// The piece that holds a place in the chapter: a block (or the next with words) and a character in it. -1 = none.
function pieceAt(pieces, blocks, block, char = 0) {
  const spoken = firstSpokenFrom(blocks, block);
  const at = spoken === block ? char : 0;
  return pieces.findIndex((p) => p.blockIndex === spoken && at < p.from + p.text.length);
}

// The order to make them in: from the asked block to the chapter's end, then the ones before it.
function workOrder(pieces, blocks, startBlock) {
  const first = firstSpokenFrom(blocks, startBlock);
  const at = pieces.findIndex((p) => p.blockIndex === first);
  return at <= 0 ? pieces.map((p) => p.id) : [...pieces.slice(at), ...pieces.slice(0, at)].map((p) => p.id);
}

// How many of `order` go alone.
function soloPieces(order, pieces) {
  let chars = 0;
  let n = 0;
  while (n < order.length && chars < SOLO_CHARS) { chars += pieces[order[n]].text.length; n += 1; }
  return n;
}

// The next part that can be played: the pieces from `next` on that are made, without a gap, up to about PART_MAX_SEC of
// sound (a longer one would only take longer to encode) and no less than PART_MIN_SEC, or it would be over before there is
// more (the chapter's end excepted). -> { ids, end } (end = the piece after it) or null.
const PART_MAX_SEC = 60;
const PART_MIN_SEC = 4;
function nextPart(pieces, durations, next) {
  const ids = [];
  let sec = 0;
  for (let i = next; i < pieces.length && durations.has(i) && sec < PART_MAX_SEC; i++) { ids.push(i); sec += durations.get(i); }
  const end = next + ids.length;
  return ids.length && (sec >= PART_MIN_SEC || end === pieces.length) ? { ids, end } : null;
}

// Where each paragraph is in a stretch of audio made of `ids`: [{ blockIndex, startSec, f0, f1 }], one entry per block.
// f0..f1 is how much of the paragraph is in it (0..1 of its characters): a part may begin or end inside one.
function piecesTimeline(pieces, durations, ids) {
  const out = [];
  let sec = 0;
  for (const id of ids) {
    const p = pieces[id];
    const last = out[out.length - 1];
    const f1 = Math.min(1, (p.from + p.text.length) / p.chars);
    if (last && last.blockIndex === p.blockIndex) last.f1 = f1;
    else out.push({ blockIndex: p.blockIndex, startSec: Math.round(sec * 1000) / 1000, f0: p.from / p.chars, f1 });
    sec += durations.get(id);
  }
  return { blocks: out, durationSec: Math.round(sec * 1000) / 1000 };
}

// The finished chapter's <key>.blocks.json: EVERY block's start (a block without words points at the next sound, as it
// always has). A paragraph made in several pieces also keeps where each begins: cuts = [[first character, second], ...].
function chapterTimeline(blocks, pieces, durations) {
  const out = [];
  let sec = 0;
  let i = 0;
  const at = () => Math.round(sec * 1000) / 1000;
  for (const b of blocks) {
    const entry = { blockIndex: b.blockIndex, startSec: at() };
    const cuts = [];
    for (; i < pieces.length && pieces[i].blockIndex === b.blockIndex; i++) { cuts.push([pieces[i].from, at()]); sec += durations.get(i); }
    if (cuts.length > 1) entry.cuts = cuts;
    out.push(entry);
  }
  return { blocks: out, durationSec: at() };
}

module.exports = {
  PIECE_MAX, FIRST_PIECE_MAX, PART_MAX_SEC, PART_MIN_SEC, soloPieces, splitSpeech, chapterPieces, firstSpokenFrom, pieceAt, workOrder, nextPart, piecesTimeline, chapterTimeline,
};
