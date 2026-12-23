'use strict';
// FileTube read-along (v1.417.0, plan 2026-12-22-listen-revamp). The pure half of "Listen from Here" following the
// page: which paragraph (block) the voice is on, where the previous and next paragraphs start, whether the page may
// follow the voice, and the listening bar's words. No DOM and no player here; read.js feeds it the server's block
// timings (GET /book/:id/tts/:spine/blocks) and the media clock. Loaded by read.js with the EPUB reader; node:test
// reads it through module.exports (test/unit/read-along.test.js).

// R3: after a page turned by hand, the page does not follow the voice for this long, even once the voice is back on
// the page the reader is looking at.
const RA_FOLLOW_GRACE_MS = 8000;
// R5: "previous paragraph" within this many seconds of a paragraph's start goes to the one before it.
const RA_PREV_RESTART_SEC = 2;
const RA_RATES = [0.75, 1, 1.25, 1.5, 1.75, 2];
const RA_SLEEP_CHOICES = [
  { value: 'off', label: 'Off' },
  { value: 'end', label: 'End of chapter' },
  { value: '15', label: '15 minutes' },
  { value: '30', label: '30 minutes' },
  { value: '60', label: '60 minutes' },
];

// The server's [{ blockIndex, startSec }] as a clean, ordered timeline. A malformed entry is dropped, never thrown on.
function raTimeline(blocks) {
  return (Array.isArray(blocks) ? blocks : [])
    .filter((b) => b && Number.isInteger(b.blockIndex) && b.blockIndex >= 0 && Number.isFinite(b.startSec) && b.startSec >= 0)
    .map((b) => ({ blockIndex: b.blockIndex, startSec: b.startSec, ...(Number.isFinite(b.f0) && Number.isFinite(b.f1) ? { f0: b.f0, f1: b.f1 } : {}) }))
    .sort((a, b) => a.startSec - b.startSec || a.blockIndex - b.blockIndex);
}

// A block that holds only other blocks has no words of its own and shares the start of the next spoken one
// (tts-chunk.js), so among equal starts the LAST entry is the one being read. The exception is the chapter's tail:
// wordless blocks after the last spoken one start where the audio ends and are never "being read"; `duration` drops
// them (unknown duration: nothing is dropped).
function raSpoken(timeline, duration) {
  const end = Number.isFinite(duration) && duration > 0 ? duration - 0.05 : Infinity;
  const out = [];
  for (const b of timeline) {
    if (b.startSec >= end && out.length) break;
    if (out.length && out[out.length - 1].startSec === b.startSec) out[out.length - 1] = b;
    else out.push(b);
  }
  return out;
}

// The index in `spoken` of the paragraph at time t (binary search); 0 before the first start, -1 for no timeline.
function raIndexAt(spoken, t) {
  if (!spoken.length) return -1;
  let lo = 0; let hi = spoken.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (spoken[mid].startSec <= t) lo = mid; else hi = mid - 1;
  }
  return lo;
}

// How far into the paragraph the voice is, 0..1 of its time (a paragraph longer than a page is read across the turn).
function raFraction(spoken, index, t, duration) {
  const cur = spoken[index];
  if (!cur) return 0;
  const end = spoken[index + 1] ? spoken[index + 1].startSec : duration;
  const f0 = cur.f0 || 0; // a part of a chapter may hold only a stretch of its first or last paragraph (v1.418.0)
  if (!Number.isFinite(end) || end <= cur.startSec) return f0;
  return f0 + ((cur.f1 === undefined ? 1 : cur.f1) - f0) * Math.min(1, Math.max(0, (t - cur.startSec) / (end - cur.startSec)));
}

// The second of the finished chapter (its blocks.json) where a place in the text is: the paragraph's start, or the piece of
// it that begins at that character.
function raPlaceSec(blocks, place) {
  const b = (Array.isArray(blocks) ? blocks : []).find((x) => x && x.blockIndex === place.block);
  if (!b) return 0;
  const cut = (Array.isArray(b.cuts) ? b.cuts : []).filter((c) => c[0] <= place.char).pop();
  return cut ? cut[1] : b.startSec;
}
// The paragraph with words before or after this one; null at the chapter's ends.
function raNeighbour(spokenBlocks, block, delta) {
  const list = spokenBlocks || [];
  return delta > 0 ? (list.find((b) => b > block) ?? null) : (list.filter((b) => b < block).pop() ?? null);
}

// Where a tap on a paragraph sends the voice: that block's own start (a wordless block's is its first words'). A
// block past the timeline's end (the browser counted more blocks than the server) takes the last one's; null = no
// timeline.
function raStartOf(timeline, blockIndex) {
  let best = null;
  for (const b of timeline) {
    if (b.blockIndex > blockIndex) continue;
    if (!best || b.blockIndex > best.blockIndex) best = b;
  }
  return best ? best.startSec : null;
}

// A block after the last spoken one (a closing picture, an empty paragraph) starts where the audio ends: sending the voice
// there would end the chapter. It gets the last spoken paragraph instead.
function raSeekTarget(spoken, sec) {
  if (sec == null || !spoken || !spoken.length) return sec;
  return Math.min(sec, spoken[spoken.length - 1].startSec);
}

function raPrevStart(spoken, t) {
  const i = raIndexAt(spoken, t);
  if (i < 0) return null;
  if (i > 0 && t - spoken[i].startSec < RA_PREV_RESTART_SEC) return spoken[i - 1].startSec;
  return spoken[i].startSec;
}
// null = the voice is on the chapter's last paragraph (the bar then goes to the next chapter).
function raNextStart(spoken, t) {
  const i = raIndexAt(spoken, t);
  return i >= 0 && spoken[i + 1] ? spoken[i + 1].startSec : null;
}

// ---- Following (R3), a plain state machine: { following, userAt }.
//   raUserMoved      the reader moved the page (a swipe, a tap zone, a key, Contents, a link): following stops
//   raResume         "Back to the voice", or a tap that sent the voice somewhere: follow again at once
//   raFollowStep     one look at the page. `where`: 'visible' (the voice's words are on the page), 'next' (one turn
//                    ahead), 'far' (anywhere else), 'unknown' (the page is moving or not painted: look again later)
//                    -> { state, act: 'none' | 'turn' | 'jump', chip }
function raFollowState() { return { following: true, userAt: -Infinity }; }
function raUserMoved(state, now) { return { following: false, userAt: now }; }
function raResume() { return raFollowState(); }
function raFollowStep(state, where, now) {
  if (where === 'unknown') return { state, act: 'none', chip: !state.following };
  if (where === 'visible') return { state: state.following ? state : { following: true, userAt: state.userAt }, act: 'none', chip: false };
  if (!state.following) return { state, act: 'none', chip: true };
  if (now - state.userAt < RA_FOLLOW_GRACE_MS) return { state, act: 'none', chip: false };
  return { state, act: where === 'next' ? 'turn' : 'jump', chip: false };
}

// ---- The bar's words.
function raTimeLeftLabel(t, duration, rate) {
  if (!Number.isFinite(duration) || duration <= 0) return '';
  const sec = Math.max(0, duration - (Number.isFinite(t) ? t : 0)) / (rate > 0 ? rate : 1);
  if (sec < 60) return 'Under 1 min left';
  const min = Math.round(sec / 60);
  if (min < 60) return `${min} min left`;
  return `${Math.floor(min / 60)} h ${min % 60} min left`;
}
function raRateLabel(rate) { return `${Number(rate) || 1}x`; }

// The chapter's own name from the book's table of contents ([{ spine, label }]): the entry for this spine item, else
// the last one before it (a chapter split over several files keeps its name). A spine index is a place in the file
// list, not a chapter number, so without an entry the label says "Section".
function raChapterLabel(entries, spine, count) {
  let best = null;
  for (const e of entries || []) {
    if (!e || !Number.isInteger(e.spine) || e.spine > spine || !e.label) continue;
    if (!best || e.spine > best.spine) best = e;
  }
  if (best) return best.label;
  return count ? `Section ${spine + 1} of ${count}` : `Section ${spine + 1}`;
}

const READ_ALONG = {
  RA_FOLLOW_GRACE_MS, RA_PREV_RESTART_SEC, RA_RATES, RA_SLEEP_CHOICES,
  raTimeline, raSpoken, raIndexAt, raFraction, raStartOf, raSeekTarget, raPrevStart, raNextStart, raPlaceSec, raNeighbour,
  raFollowState, raUserMoved, raResume, raFollowStep, raTimeLeftLabel, raRateLabel, raChapterLabel,
};
if (typeof module !== 'undefined' && module.exports) module.exports = READ_ALONG;
if (typeof window !== 'undefined') window.FileTubeReadAlong = READ_ALONG;
