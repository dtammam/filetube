'use strict';

// [UNIT] v1.418.0: lib/books/tts-plan.js - what is recorded, in which order, and what can already be played.

const { test } = require('node:test');
const assert = require('node:assert');
const { PIECE_MAX, FIRST_PIECE_MAX, splitSpeech, chapterPieces, firstSpokenFrom, pieceAt, workOrder, soloPieces, nextPart, piecesTimeline, chapterTimeline } = require('../../lib/books/tts-plan.js');

const S = 'The tide had gone out further than anyone in the village could remember. ';
const B = (blockIndex, text) => ({ blockIndex, text });

test('splitSpeech: pieces of at most the limit, cut at sentences, nothing lost, each knowing where it starts', () => {
  const text = S.repeat(9).trim();
  const out = splitSpeech(text, 220, 100);
  assert.ok(out[0].text.length <= 100 && out.slice(1).every((p) => p.text.length <= 220));
  assert.ok(out.every((p) => /remember\.$/.test(p.text)), 'whole sentences');
  assert.strictEqual(out.map((p) => p.text).join(' '), text);
  for (const p of out) assert.strictEqual(text.slice(p.from, p.from + p.text.length), p.text);
  assert.deepStrictEqual(splitSpeech('Short.'), [{ text: 'Short.', from: 0 }]);
  assert.deepStrictEqual(splitSpeech(''), []);
});

test('splitSpeech: a long sentence is cut at a clause, then a space; one endless word still ends', () => {
  assert.deepStrictEqual(splitSpeech('one two, three four five', 12).map((p) => p.text), ['one two,', 'three four', 'five']);
  const word = splitSpeech('x'.repeat(50), 20);
  assert.deepStrictEqual(word.map((p) => p.text.length), [20, 20, 10]);
  const emoji = splitSpeech('\u{1F600}'.repeat(15), 5);
  assert.ok(emoji.every((p) => !/^[\udc00-\udfff]|[\ud800-\udbff]$/.test(p.text)), 'never half a character');
  assert.strictEqual(emoji.map((p) => p.text).join(''), '\u{1F600}'.repeat(15));
  assert.deepStrictEqual(splitSpeech('He said "stop." Then he left the room.', 20).map((p) => p.text), ['He said "stop."', 'Then he left the', 'room.']);
});

test('the asked paragraph is made first, its first piece short; then on to the end; then what came before', () => {
  const blocks = [B(0, 'Title'), B(1, S.repeat(4).trim()), B(2, ''), B(3, S.repeat(4).trim()), B(4, 'End.')];
  const pieces = chapterPieces(blocks, 3, { split: true });
  const order = workOrder(pieces, blocks, 3).map((id) => pieces[id]);
  assert.strictEqual(order[0].blockIndex, 3);
  assert.ok(order[0].text.length <= FIRST_PIECE_MAX);
  assert.ok(pieces.filter((p) => p.blockIndex === 1)[0].text.length > FIRST_PIECE_MAX && pieces.every((p) => p.text.length <= PIECE_MAX), 'only that one is short');
  assert.deepStrictEqual([...new Set(order.map((p) => p.blockIndex))], [3, 4, 0, 1]);
  assert.deepStrictEqual(order.map((p) => p.id).sort((a, b) => a - b), pieces.map((p) => p.id), 'each once');
});

test('an engine that is not a server gets whole paragraphs', () => {
  const blocks = [B(0, S.repeat(9).trim()), B(1, 'Two.')];
  assert.deepStrictEqual(chapterPieces(blocks, 0).map((p) => p.text), [blocks[0].text, 'Two.']);
});

test('where the voice starts: past an empty block, the last words when nothing follows, null for a picture page', () => {
  const blocks = [B(0, ''), B(1, 'One.'), B(2, ''), B(3, 'Two.'), B(4, '')];
  assert.deepStrictEqual([0, 1, 2, 3, 4, undefined].map((b) => firstSpokenFrom(blocks, b)), [1, 1, 3, 3, 3, 1]);
  assert.strictEqual(firstSpokenFrom([B(0, '')], 0), null);
  assert.deepStrictEqual(workOrder([], [B(0, '')], 0), []);
});

test('a chapter\'s title is not the lead by itself: the paragraph after it is cut short too, and all of that goes alone', () => {
  const blocks = [B(0, 'The Low Water'), B(1, S.repeat(9).trim()), B(2, S.repeat(9).trim())];
  const pieces = chapterPieces(blocks, 0, { split: true });
  assert.ok(pieces[1].text.length <= FIRST_PIECE_MAX && pieces[2].text.length > FIRST_PIECE_MAX);
  assert.ok(pieces.find((p) => p.blockIndex === 2).text.length > FIRST_PIECE_MAX);
  assert.strictEqual(soloPieces(workOrder(pieces, blocks, 0), pieces), 3);
  assert.strictEqual(soloPieces([0], pieces), 1);
});

test('nextPart: only what is made without a gap, enough of it to go on from, and never more than about a minute', () => {
  const pieces = Array.from({ length: 5 }, (_, id) => ({ id }));
  const made = new Map([[1, 7], [3, 9]]);
  assert.strictEqual(nextPart(pieces, made, 0), null);
  assert.deepStrictEqual(nextPart(pieces, made, 1), { ids: [1], end: 2 }, 'piece 2 is not there yet');
  made.set(2, 60); made.set(4, 1);
  assert.deepStrictEqual(nextPart(pieces, made, 1), { ids: [1, 2], end: 3 });
  assert.deepStrictEqual(nextPart(pieces, made, 3), { ids: [3, 4], end: 5 });
  assert.strictEqual(nextPart(pieces, made, 5), null);
  assert.deepStrictEqual(nextPart(pieces, made, 4), { ids: [4], end: 5 }, 'the chapter\'s end is as short as it is');
  made.set(0, 0.9); made.delete(1);
  assert.strictEqual(nextPart(pieces, made, 0), null, 'a title alone would be over before there is more');
});

test('the timelines: a part knows how much of a paragraph it holds; the whole chapter is the sum, every block in it', () => {
  const blocks = [B(0, ''), B(1, S.repeat(6).trim()), B(2, 'Two.'), B(3, '')];
  const pieces = chapterPieces(blocks, 0, { split: true });
  const n = pieces.filter((p) => p.blockIndex === 1).length;
  assert.ok(n >= 3);
  const made = new Map(pieces.map((p) => [p.id, 2]));
  const part = piecesTimeline(pieces, made, pieces.slice(1).map((p) => p.id));
  assert.deepStrictEqual(part.blocks.map((b) => [b.blockIndex, b.startSec]), [[1, 0], [2, 2 * (n - 1)]]);
  assert.ok(part.blocks[0].f0 > 0 && part.blocks[0].f0 < 0.4 && part.blocks[0].f1 === 1);
  assert.deepStrictEqual([part.blocks[1].f0, part.blocks[1].f1, part.durationSec], [0, 1, 2 * n]);
  const whole = chapterTimeline(blocks, pieces, made);
  assert.deepStrictEqual(whole.blocks.map((b) => [b.blockIndex, b.startSec]), [[0, 0], [1, 0], [2, 2 * n], [3, 2 * n + 2]]);
  assert.strictEqual(whole.durationSec, 2 * n + 2);
  assert.deepStrictEqual(whole.blocks[1].cuts, pieces.slice(0, n).map((p, i) => [p.from, 2 * i]));
  assert.strictEqual(whole.blocks[2].cuts, undefined);
});

test('pieceAt: a place in the text finds its piece however the chapter was cut', () => {
  const text = S.repeat(6).trim();
  const blocks = [B(0, 'One.'), B(1, ''), B(2, text)];
  for (const start of [0, 2]) {
    const pieces = chapterPieces(blocks, start, { split: true });
    const p = pieces[pieceAt(pieces, blocks, 2, 200)];
    assert.ok(p.blockIndex === 2 && p.from <= 200 && 200 <= p.from + p.text.length);
    assert.strictEqual(pieces[pieceAt(pieces, blocks, 1, 50)].from, 0, 'a block without words: the next one\'s start');
    assert.strictEqual(pieceAt(pieces, blocks, 2, 99999), -1);
  }
  assert.strictEqual(pieceAt([], [B(0, '')], 0), -1);
});
