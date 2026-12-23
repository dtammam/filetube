'use strict';

// [UNIT] v1.417.0 read-along: the pure timeline and follow rules (public/js/read-along.js), fed the block timings in
// the shape the server's own chunker gives them (an ancestor-only block shares the next spoken block's start).

const { test } = require('node:test');
const assert = require('node:assert');
const ra = require('../../public/js/read-along.js');
const { chunkChapter } = require('../../lib/books/tts-chunk.js');

// one second a character, exactly as runChapterSynthesis lays the offsets out
function offsets(xhtml) {
  let cursor = 0;
  const blocks = chunkChapter(xhtml).map((b) => { const o = { blockIndex: b.blockIndex, startSec: cursor }; cursor += b.text.length; return o; });
  return { blocks, duration: cursor };
}
const CH = offsets('<h1>abcd</h1><p>0123456789</p><blockquote><p>quote</p></blockquote><p>last one</p><figure></figure>');
// h1:0 p:4 blockquote:14 p:14 p:19 figure:27(end)

test('the fixture is the shape the server emits: a wordless block shares the next start, a trailing one sits at the end', () => {
  assert.deepStrictEqual(CH.blocks.map((b) => b.startSec), [0, 4, 14, 14, 19, 27]);
  assert.strictEqual(CH.duration, 27);
});

const TL = ra.raTimeline(CH.blocks);
const SP = ra.raSpoken(TL, CH.duration);

test('spoken blocks: of equal starts the one with words wins; a wordless tail is never "being read"', () => {
  assert.deepStrictEqual(SP.map((b) => b.blockIndex), [0, 1, 3, 4]);
  assert.deepStrictEqual(ra.raSpoken(TL, NaN).map((b) => b.blockIndex), [0, 1, 3, 4, 5], 'an unknown duration drops nothing');
});

test('raIndexAt: every edge - before the first, exact starts, inside, past the end, a seek backwards', () => {
  const at = (t) => SP[ra.raIndexAt(SP, t)].blockIndex;
  assert.strictEqual(at(-3), 0);
  assert.strictEqual(at(0), 0);
  assert.strictEqual(at(3.99), 0);
  assert.strictEqual(at(4), 1);
  assert.strictEqual(at(14), 3);
  assert.strictEqual(at(18.9), 3);
  assert.strictEqual(at(500), 4);
  assert.strictEqual(at(5), 1, 'a seek backwards is just another lookup');
  assert.strictEqual(ra.raIndexAt([], 5), -1);
});

test('raIndexAt agrees with a plain scan at every tenth of a second', () => {
  for (let t = 0; t < 30; t += 0.1) {
    let want = 0;
    SP.forEach((b, i) => { if (b.startSec <= t) want = i; });
    assert.strictEqual(ra.raIndexAt(SP, t), want, `t=${t}`);
  }
});

test('raFraction: 0 at the start, half way, 1 at most; the last block ends at the duration', () => {
  assert.strictEqual(ra.raFraction(SP, 1, 4, 27), 0);
  assert.strictEqual(ra.raFraction(SP, 1, 9, 27), 0.5);
  assert.strictEqual(ra.raFraction(SP, 3, 23, 27), 0.5);
  assert.strictEqual(ra.raFraction(SP, 3, 99, 27), 1);
  assert.strictEqual(ra.raFraction(SP, 3, 23, NaN), 0);
  assert.strictEqual(ra.raFraction([], -1, 3, 27), 0);
});

test('raStartOf: a block\'s own start, a wordless block\'s first words, a block past the server\'s count takes the last', () => {
  assert.strictEqual(ra.raStartOf(TL, 1), 4);
  assert.strictEqual(ra.raStartOf(TL, 2), 14);
  assert.strictEqual(ra.raStartOf(TL, 4), 19);
  assert.strictEqual(ra.raStartOf(TL, 40), 27);
  assert.strictEqual(ra.raStartOf([], 1), null);
});

test('previous paragraph restarts this one after 2 s, else goes one back; next is the next SPOKEN start', () => {
  assert.strictEqual(ra.raPrevStart(SP, 7), 4);
  assert.strictEqual(ra.raPrevStart(SP, 6), 4, 'exactly 2 s in restarts');
  assert.strictEqual(ra.raPrevStart(SP, 5.9), 0);
  assert.strictEqual(ra.raPrevStart(SP, 1), 0, 'the first paragraph has nothing before it');
  assert.strictEqual(ra.raNextStart(SP, 5), 14);
  assert.strictEqual(ra.raNextStart(SP, 14), 19, 'the blockquote wrapper is not a stop of its own');
  assert.strictEqual(ra.raNextStart(SP, 20), null, 'the last paragraph');
  assert.strictEqual(ra.raPrevStart([], 1), null);
  assert.strictEqual(ra.raNextStart([], 1), null);
});

test('raTimeline drops what is not a timing, and never throws', () => {
  assert.deepStrictEqual(ra.raTimeline(null), []);
  assert.deepStrictEqual(ra.raTimeline([null, { blockIndex: 'x', startSec: 1 }, { blockIndex: 1 }, { blockIndex: 2, startSec: -1 }, { blockIndex: 3, startSec: 2 }]), [{ blockIndex: 3, startSec: 2 }]);
});

test('follow: turns for the next page, jumps for anywhere else, holds while the page is unknown', () => {
  const s = ra.raFollowState();
  assert.strictEqual(ra.raFollowStep(s, 'visible', 0).act, 'none');
  assert.strictEqual(ra.raFollowStep(s, 'next', 0).act, 'turn');
  assert.strictEqual(ra.raFollowStep(s, 'far', 0).act, 'jump');
  assert.strictEqual(ra.raFollowStep(s, 'unknown', 0).act, 'none');
});

test('follow: a page moved by hand suspends it for good, with the chip, however long it takes', () => {
  const s = ra.raUserMoved(ra.raFollowState(), 1000);
  for (const now of [1001, 1000 + ra.RA_FOLLOW_GRACE_MS, 9e6]) {
    for (const where of ['next', 'far']) assert.deepStrictEqual(ra.raFollowStep(s, where, now), { state: s, act: 'none', chip: true }, `${where} at ${now}`);
  }
  assert.strictEqual(ra.raFollowStep(s, 'unknown', 1001).chip, true, 'the chip does not blink while the page moves');
});

test('follow: the voice reaching the page resumes, but it turns nothing until the grace time is over', () => {
  let s = ra.raUserMoved(ra.raFollowState(), 1000);
  const seen = ra.raFollowStep(s, 'visible', 2000);
  assert.strictEqual(seen.chip, false);
  s = seen.state;
  assert.strictEqual(ra.raFollowStep(s, 'next', 1000 + ra.RA_FOLLOW_GRACE_MS - 1).act, 'none');
  assert.strictEqual(ra.raFollowStep(s, 'next', 1000 + ra.RA_FOLLOW_GRACE_MS).act, 'turn');
});

test('follow: Back to the voice resumes at once, inside the grace time', () => {
  assert.strictEqual(ra.raFollowStep(ra.raResume(ra.raUserMoved(ra.raFollowState(), 1000)), 'far', 1001).act, 'jump');
});

test('the bar\'s words: time left honours the speed; the chapter label comes from the contents', () => {
  assert.strictEqual(ra.raTimeLeftLabel(0, 1200, 1), '20 min left');
  assert.strictEqual(ra.raTimeLeftLabel(0, 1200, 2), '10 min left');
  assert.strictEqual(ra.raTimeLeftLabel(1190, 1200, 1), 'Under 1 min left');
  assert.strictEqual(ra.raTimeLeftLabel(0, 7500, 1), '2 h 5 min left');
  assert.strictEqual(ra.raTimeLeftLabel(0, NaN, 1), '');
  assert.strictEqual(ra.raRateLabel(1.25), '1.25x');
  const toc = [{ spine: 0, label: 'Cover' }, { spine: 5, label: 'I' }, { spine: 7, label: 'II' }];
  assert.strictEqual(ra.raChapterLabel(toc, 5, 10), 'I');
  assert.strictEqual(ra.raChapterLabel(toc, 6, 10), 'I', 'a split chapter keeps its name');
  assert.strictEqual(ra.raChapterLabel([], 5, 10), 'Section 6 of 10');
  assert.strictEqual(ra.raChapterLabel(null, 5, null), 'Section 6');
});

test('raSeekTarget: a block after the last spoken one never lands on the end of the audio', () => {
  const spoken = [{ blockIndex: 0, startSec: 0 }, { blockIndex: 1, startSec: 12 }];
  assert.strictEqual(ra.raSeekTarget(spoken, 33), 12);
  assert.strictEqual(ra.raSeekTarget(spoken, 5), 5);
  assert.strictEqual(ra.raSeekTarget([], 5), 5);
  assert.strictEqual(ra.raSeekTarget(null, 5), 5);
  assert.strictEqual(ra.raSeekTarget(spoken, null), null);
});

test('raPlaceSec: a place inside a paragraph is the last cut at or before it', () => {
  const blocks = [{ blockIndex: 1, startSec: 4, cuts: [[0, 4], [90, 9], [180, 14]] }, { blockIndex: 2, startSec: 20 }];
  assert.deepStrictEqual([[1, 0], [1, 89], [1, 90], [1, 200], [2, 50], [7, 0]].map(([block, char]) => ra.raPlaceSec(blocks, { block, char })), [4, 4, 9, 14, 20, 0]);
});
