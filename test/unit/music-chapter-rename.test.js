'use strict';

// [UNIT] v1.273 (Dean) - "the ability to rename chapters as if they were the song
// names... It's just a string in a text block effectively."
//
// A chaptered album's "tracks" are the `::c` chapters of ONE backing file, so their
// names live in that file's chapter list - which the watch page's editor already
// writes. This wave puts the same editor where the names are actually read: the
// album header. These tests bind the two things that can go wrong quietly - WHICH
// drills offer it (a mixed or ordinary album must not), and WHAT is handed to the
// editor (time order, and a 0:00 stamp that survives the round trip).

const { test } = require('node:test');
const assert = require('node:assert');

require('../../public/js/common.js'); // window-gated boot is inert here
const M = require('../../public/js/music.js');

const chap = (i, start, title) => ({
  id: 'file9::c' + i, source: 'library-chapter', chapterStartSec: start, title: title,
});

test('v1.273: only a SINGLE-FILE chapter album is renameable - the editor writes one media id, so a mixed drill must not offer it', () => {
  assert.strictEqual(M.chapterAlbumBaseId([chap(0, 0, 'Intro'), chap(1, 90, 'Two')]), 'file9',
    'every track is a ::c chapter of one file -> that file is the edit target');
  assert.strictEqual(M.isChapterAlbum([chap(0, 0, 'Intro'), chap(1, 90, 'Two')]), true);

  // an ordinary album: real files with tag titles, not editable here
  assert.strictEqual(M.isChapterAlbum([
    { id: 't1', source: 'library', title: 'In the Flesh' },
    { id: 't2', source: 'library', title: 'The Thin Ice' },
  ]), false, 'a real album\'s track titles are file tags - no button');

  // TWO files' chapters in one drill: there is no single list to write
  assert.strictEqual(M.isChapterAlbum([chap(0, 0, 'A'), { id: 'other::c0', source: 'library-chapter', chapterStartSec: 0, title: 'B' }]), false,
    'chapters of two different files cannot be one editable list');

  // a MIXED drill (a chapter track sitting beside a real track) is the subtle one.
  // The `source` conjunct gets its OWN divergent case: adversarial S1 measured that
  // `{id:'t1', source:'library'}` fails BOTH conjuncts, so deleting the source check
  // shipped green (the v1.254 per-conjunct lesson).
  assert.strictEqual(M.isChapterAlbum([chap(0, 0, 'A'), { id: 't1', source: 'library', title: 'Real' }]), false,
    'one non-chapter track disqualifies the whole drill');
  assert.strictEqual(M.isChapterAlbum([chap(0, 0, 'A'), { id: 'file9::c9', source: 'library', title: 'Looks like one' }]), false,
    'a row whose ID looks like a chapter but whose SOURCE is not disqualifies it too - the id shape alone is not the test');

  assert.strictEqual(M.isChapterAlbum([]), false, 'an empty drill offers nothing');
  assert.strictEqual(M.isChapterAlbum(null), false, 'and neither does a missing one');
  // source alone is not enough - the id must actually carry a ::c index
  assert.strictEqual(M.isChapterAlbum([{ id: 'file9', source: 'library-chapter', title: 'A' }]), false,
    'a library-chapter row with no ::c index is not a chapter track');
  // adversarial S2: both call sites test truthiness, so returning '' instead of null was
  // behaviourally inert and its guard survived every mutant. Assert the RETURN, which is
  // the only thing that can tell the two apart.
  assert.strictEqual(M.chapterAlbumBaseId([{ id: '::c0', source: 'library-chapter', title: 'A' }]), null,
    "an id of exactly '::c0' has no file behind it - null, never the empty string");
});

test('v1.273: the button appears ONLY on a chapter album, ONLY with write-RBAC, and the header is otherwise unchanged', () => {
  const chapters = [chap(0, 0, 'Intro'), chap(1, 90, 'Two')];
  const CAN = { canEditChapters: true };
  const withBtn = M.buildDrillHeaderHtml({ type: 'album', label: 'A Long Talk' }, chapters, CAN);
  assert.match(withBtn, /class="[^"]*\bmusic-drill-chapters\b/, 'a chaptered album offers the editor (UI pass S7: a ui-btn carrying the hook class)');
  assert.match(withBtn, />\s*Edit chapters</, 'labelled for what it does');

  // QA WARNING-3: the watch page has gated its chapters entry on write-RBAC since
  // v1.81. A member without it who retypes thirty titles and is then 403'd has lost
  // all of it to an affordance nothing else in the app would have shown them.
  assert.doesNotMatch(M.buildDrillHeaderHtml({ type: 'album', label: 'A Long Talk' }, chapters, { canEditChapters: false }),
    /music-drill-chapters/, 'a member who may not modify the library is not offered it');
  assert.doesNotMatch(M.buildDrillHeaderHtml({ type: 'album', label: 'A Long Talk' }, chapters),
    /music-drill-chapters/, 'and it FAILS CLOSED - no opts at all means no button, not a default-on');
  assert.doesNotMatch(M.buildDrillHeaderHtml({ type: 'album', label: 'A Long Talk' }, chapters, {}),
    /music-drill-chapters/, '...as does an opts object that never resolved the capability');

  const plain = M.buildDrillHeaderHtml({ type: 'album', label: 'The Wall' }, [
    { id: 't1', source: 'library', title: 'In the Flesh' },
  ], CAN);
  assert.doesNotMatch(plain, /music-drill-chapters/, 'an ordinary album does not, even with the capability');
  // the pre-existing controls survive on both (this header is shared with the sticky bar's classes)
  for (const html of [withBtn, plain]) {
    assert.match(html, /music-drill-play/, 'Play still there');
    assert.match(html, /music-drill-shuffle/, 'Shuffle still there');
    assert.match(html, /music-drill-back/, 'Back still there');
  }
});

test('v1.273: a 0:00 chapter keeps its timestamp - the stamp mirrors the watch page, not the track formatter', () => {
  // THE BUG THIS PREVENTS: music.js's own formatTrackDuration returns '' for 0, so a
  // first chapter at 0:00 would be handed over as " Intro". QA S1 corrected my account
  // of what happens next: the line does not match the server's CHAPTER_LINE at all, so
  // it is SKIPPED - you lose the first chapter, not the whole list. The guard is right
  // and load-bearing; only my description of the damage was wrong.
  assert.strictEqual(M.formatTrackDuration(0), '', 'the track formatter really does blank a zero (non-vacuous)');
  assert.strictEqual(M.chapterStamp(0), '0:00', '...and the chapter stamp must not');
  assert.strictEqual(M.chapterStamp(9), '0:09');
  assert.strictEqual(M.chapterStamp(90), '1:30');
  assert.strictEqual(M.chapterStamp(3600), '1:00:00', 'an hour in, minutes are zero-padded behind the hour');
  assert.strictEqual(M.chapterStamp(3671), '1:01:11');
  // PARITY with the editor's own producer. common.js does not export formatDuration,
  // so lift the real function out of the file rather than re-typing it here - a copy
  // would drift the moment common.js changed, which is the whole failure this guards.
  const fs = require('node:fs');
  const path = require('node:path');
  const commonSrc = (fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'js', 'common.js'), 'utf8') + '\n' + fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'js', 'player-support.js'), 'utf8'));
  const m = commonSrc.match(/function formatDuration\(seconds\) \{[\s\S]*?\n\}/);
  assert.ok(m, 'found formatDuration in common.js (if this fails the parity check below is vacuous)');
  const watchStamp = new Function(m[0] + '; return formatDuration;')();
  assert.strictEqual(typeof watchStamp, 'function', 'and it evaluates');
  for (const s of [0, 5, 59, 60, 61, 599, 600, 3599, 3600, 7325]) {
    assert.strictEqual(M.chapterStamp(s), watchStamp(s),
      `chapterStamp(${s}) must equal what the watch page writes, or a round trip shifts every timestamp`);
  }
});

// ---------------------------------------------------------------------------
// INTEGRATION - the destructive path itself. QA S3: the three tests above only
// exercise the helpers, so swapping chapterStamp back to formatTrackDuration inside
// the handler kept them all green. This boots the REAL music.js, clicks the REAL
// button, and reads what the editor was actually handed.
const { JSDOM } = require('jsdom');
const musicPath = require.resolve('../../public/js/music.js');

const VIEW_HTML = `<body><div id="view-root" data-view="music">
  <select id="music-sort-select"></select>
  <button id="music-view-toggle" hidden><i></i></button>
  <div id="player-slot"></div><div id="media-player"></div>
  <div id="music-nowplaying-panel"></div>
  <section id="music-jumpback" hidden></section>
  <div class="music-tabs" id="music-tabs" role="tablist">
    <button type="button" class="music-tab active" data-tab="albums" role="tab">Albums</button>
  </div>
  <div id="music-crumb" hidden></div><div id="music-status" role="status" hidden></div>
  <div id="music-content"></div><div id="music-empty" hidden></div>
</div></body>`;

const settle = () => new Promise((resolve) => setImmediate(resolve));

// The file has THREE chapters. `visibleTracks` is what the drill query returns - the
// search case returns a SUBSET, which is exactly the data-loss shape.
// Deliberately OUT OF ORDER: the seat measured that a sorted fixture leaves the
// handler's sort unbound (`sort_off` shipped green), so the order claim was decoration.
const FILE_CHAPTERS = [
  { startTime: 240, title: 'Outro' },
  { startTime: 0, title: 'Intro' },
  { startTime: 120, title: 'Middle Part' },
];
const chapTrack = (i, start, title) => ({
  id: 'film::c' + i, source: 'library-chapter', chapterStartSec: start, title,
  album: 'A Long Talk', albumKey: 'A Long Talk', artist: 'Someone',
});

async function bootMusic({ visibleTracks, canModify = true, holdVideoFetch = null, holdUserProbe = null, holdAlbumQuery = null }, run) {
  const dom = new JSDOM(VIEW_HTML, { url: 'http://localhost/music?play=film::c0' });
  const saved = {
    window: global.window, document: global.document,
    localStorage: global.localStorage, fetch: global.fetch, AbortController: global.AbortController,
  };
  global.window = dom.window;
  global.document = dom.window.document;
  global.localStorage = dom.window.localStorage;
  global.AbortController = dom.window.AbortController;
  const seen = { editor: null, onSaved: null, videoFetches: [], musicQueries: [] };
  let registered = null;
  dom.window.FileTube = {
    registerView: (n, mod) => { registered = mod; },
    encodeListContext: (c) => JSON.stringify(c),
    decodeListContext: (s) => { try { return JSON.parse(s); } catch (_) { return null; } },
    shimmerArt: () => {},
    player: {
      currentId: null, getState: () => 'docked', expand: () => {},
      getCurrentMeta: () => null, load: () => {}, setTrackNav: () => {},
    },
  };
  dom.window.addToQueue = () => {};
  dom.window.fetchCurrentUser = () => {
    const me = { user: { role: canModify ? 'admin' : 'member' } };
    return holdUserProbe ? holdUserProbe.then(() => me) : Promise.resolve(me);
  };
  dom.window.showChaptersEditor = (mediaId, lines, onSaved) => { seen.editor = { mediaId, lines }; seen.onSaved = onSaved; };
  global.fetch = (url) => {
    if (String(url).indexOf('/api/videos/') === 0) {
      seen.videoFetches.push(String(url));
      const body = { ok: true, json: async () => ({ id: 'film', chapters: FILE_CHAPTERS }) };
      return holdVideoFetch ? holdVideoFetch.then(() => body) : Promise.resolve(body);
    }
    if (String(url).indexOf('/api/music/albums') === 0) return Promise.resolve({ ok: true, json: async () => ({ items: [] }) });
    if (String(url).indexOf('/api/music/artists') === 0) return Promise.resolve({ ok: true, json: async () => ({ items: [] }) });
    const m = String(url).match(/\/api\/music\/([^?]+)$/);
    if (m) return Promise.resolve({ ok: true, json: async () => (visibleTracks[0] || {}) });
    seen.musicQueries.push(String(url));
    // a held album query models the window where `drill` is the NEW album but `queue`
    // is still the previous one - the whole point of the W1 binding below
    if (holdAlbumQuery && holdAlbumQuery.match && String(url).indexOf(holdAlbumQuery.match) !== -1) {
      return holdAlbumQuery.gate.then(() => ({ ok: true, json: async () => ({ items: holdAlbumQuery.items }) }));
    }
    return Promise.resolve({ ok: true, json: async () => ({ items: visibleTracks }) });
  };
  try {
    delete require.cache[musicPath];
    require(musicPath);
    assert.ok(registered && typeof registered.init === 'function', 'the music view registered');
    dom.window.__ftMusicModule = registered;
    registered.init(dom.window.document.getElementById('view-root'));
    for (let i = 0; i < 10; i++) await settle();
    await run(dom, seen);
    registered.destroy();
  } finally {
    delete require.cache[musicPath];
    Object.assign(global, saved);
  }
}

test('v1.273 QA CRITICAL-1: the editor is seeded from the FILE, so a search inside the album cannot delete the chapters it filtered out', async () => {
  // The measured loss: searching "Outro" leaves the drill holding ONE row - still a
  // ::c of the same file, so the button still renders - and POST /chapters REPLACES
  // the list, deleting the other 39 chapters of a DJ set. The album then drops below
  // the 2-chapter threshold and disappears from Music with no recovery the user sees.
  await bootMusic({ visibleTracks: [chapTrack(2, 240, 'Outro')] }, async (dom, seen) => {
    const btn = dom.window.document.querySelector('.music-drill-chapters');
    assert.ok(btn, 'the button rendered on the (filtered) chapter album - non-vacuous: this is the state that lost data');
    btn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    for (let i = 0; i < 10; i++) await settle();
    assert.ok(seen.editor, 'the editor opened');
    assert.strictEqual(seen.editor.mediaId, 'film', 'against the backing FILE, not a ::c track id');
    assert.ok(seen.videoFetches.some((u) => u.indexOf('/api/videos/film') === 0),
      'and it ASKED THE SERVER for the file\'s chapters instead of trusting the screen');
    assert.strictEqual(seen.editor.lines, '0:00 Intro\n2:00 Middle Part\n4:00 Outro',
      'all THREE chapters reach the editor, in time order, with 0:00 intact - seeding from the one visible row would have written "4:00 Outro" alone and destroyed the other two');
  });
});

test('v1.273 QA WARNING-3: a member who may not modify the library never sees the button', async () => {
  await bootMusic({ visibleTracks: [chapTrack(0, 0, 'Intro'), chapTrack(1, 120, 'Middle Part')], canModify: false },
    async (dom) => {
      assert.ok(dom.window.document.querySelector('.music-drill'), 'the drill rendered (non-vacuous)');
      assert.strictEqual(dom.window.document.querySelector('.music-drill-chapters'), null,
        'no Edit chapters affordance - the server would 403 the save and the retyping would be lost');
    });
});

test('v1.273 QA delta S: the editor open is ASYNC, so it must not land over a view the user already left', async () => {
  // showChaptersEditor appends to document.body, which survives a #view-root swap, so
  // a slow /api/videos fetch could drop the modal over whatever page the user navigated
  // to. Not data loss (baseId and every line come from the file), but a confusing modal.
  // Bound rather than trusted: the seat's note that an unbound guard is how this class
  // comes back is the reason this test exists.
  let release = null;
  const held = new Promise((r) => { release = r; });
  await bootMusic({
    visibleTracks: [chapTrack(0, 0, 'Intro'), chapTrack(1, 120, 'Middle Part')],
    holdVideoFetch: held,
  }, async (dom, seen) => {
    const btn = dom.window.document.querySelector('.music-drill-chapters');
    assert.ok(btn, 'the button rendered (non-vacuous)');
    btn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    await settle();
    assert.strictEqual(seen.editor, null, 'the editor has NOT opened yet - the fetch is still in flight (the shape this guards)');
    // the user leaves: the view's content node is detached, exactly as a router swap does
    const root = dom.window.document.getElementById('view-root');
    root.innerHTML = '<div>some other view</div>';
    release();
    for (let i = 0; i < 10; i++) await settle();
    assert.strictEqual(seen.editor, null,
      'and the editor never opens over the new view - it noticed its own view was gone');
  });
});

test('v1.273 adversarial W2: the onSaved arm actually RUNS - it re-fetches and re-renders, and refuses to when the user has left the album', async () => {
  // Gutting this whole callback left the FULL 8337-test suite green, because the
  // harness's editor stub never invoked the third argument. Everything the fix round
  // put in it - the re-fetch, the drill-change bail, the isConnected re-check - was
  // decoration. Drive it.
  await bootMusic({ visibleTracks: [chapTrack(0, 0, 'Intro'), chapTrack(1, 120, 'Middle Part')] },
    async (dom, seen) => {
      const btn = dom.window.document.querySelector('.music-drill-chapters');
      assert.ok(btn, 'the button rendered (non-vacuous)');
      btn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
      for (let i = 0; i < 10; i++) await settle();
      assert.ok(typeof seen.onSaved === 'function', 'the editor really was handed a save callback');

      // (a) the happy arm: a save re-fetches the album and repaints it
      const before = seen.musicQueries.length;
      seen.onSaved({});
      for (let i = 0; i < 10; i++) await settle();
      assert.ok(seen.musicQueries.length > before,
        'saving re-fetched the album - a rename can ADD or REMOVE chapters, so the row list changes shape and cannot be patched in place');
      assert.ok(dom.window.document.querySelector('.music-drill'), 'and the drill is still rendered');

      // (b) the guard arm: an OS back gesture while the modal is open moves the drill,
      // and the save must NOT then reload the album the user walked away from.
      const mod = dom.window.__ftMusicModule;
      if (mod && typeof mod.onPopState === 'function') {
        mod.onPopState({ viewState: { t: 'drill', drill: null } });
        for (let i = 0; i < 6; i++) await settle();
      }
      const beforeGuard = seen.musicQueries.length;
      seen.onSaved({});
      for (let i = 0; i < 10; i++) await settle();
      assert.strictEqual(seen.musicQueries.length, beforeGuard,
        'the abandoned scope was NOT reloaded - it would overwrite the module queue with the old album while the browse grid is on screen');
    });
});

test('v1.273 adversarial W1: the RBAC repaint must NOT paint album B\'s header over album A\'s rows - that header\'s button writes A\'s FILE', () => {
  // The seat's measured repro, and it is a WRITE TO THE WRONG MEDIA RECORD:
  //   header: "Album of film2 ... Edit chapters"   rows: film1::c0, film1::c1
  //   >>> EDITOR OPENED AGAINST mediaId = film1
  // renderDrillView() paints the module `queue` under whatever `drill` currently is,
  // and render()'s drill branch awaits loadSongs BETWEEN setting drill and painting.
  // This wave's RBAC probe is the first out-of-band caller that can land inside that
  // window. Bound at the seam rather than through the DOM race, because the guard is
  // a single condition and a source lock on it would be presence-not-binding: this
  // asserts the ORDER of the two operations, which is the actual invariant.
  const fs = require('node:fs');
  const path = require('node:path');
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'js', 'music.js'), 'utf8');

  // 1. the drill branch must MARK the window (increment before the await, decrement after)
  const branch = src.match(/if \(drill\) \{[\s\S]{0,600}?renderDrillView\(\);/);
  assert.ok(branch, 'found render()\'s drill branch (non-vacuous)');
  assert.match(branch[0], /drillLoadInFlight \+= 1;[\s\S]{0,200}?await loadSongs\(\{\}\);[\s\S]{0,120}?drillLoadInFlight -= 1;/,
    'the drill load is BRACKETED by the in-flight marker - `drill` is ahead of `queue` for exactly that span');

  // 2. and the out-of-band repaint must consult it
  const cap = src.match(/musicCanModifyLibrary = true;[\s\S]{0,600}?renderDrillView\(\);/);
  assert.ok(cap, 'found the RBAC repaint (non-vacuous)');
  assert.match(cap[0], /!drillLoadInFlight/,
    'the capability repaint refuses to run mid-load - otherwise it paints the new album\'s header over the old album\'s rows, and Edit chapters then targets the OLD file');
  // the decrement must be in a finally, or a failed load strands the flag and the
  // button never appears again
  assert.match(branch[0], /finally \{ drillLoadInFlight -= 1; \}/,
    'the marker clears in a FINALLY - a rejected load would otherwise strand it set forever');
});

test('v1.273 adversarial delta: BEHAVIOURAL W1 - the Edit chapters button always targets the album ON SCREEN', async () => {
  // The seam lock above binds the ORDER of two operations, and the seat proved that is
  // porous: shadowing `drillLoadInFlight` with a render()-local, or commenting the three
  // lines out, leaves every textual assert green while fully restoring the wrong-record
  // write. Both are one line. So bind the SENTENCE the finding was actually about -
  // "the button targets the album on screen" - which no textual edit can satisfy while
  // lying. Kept alongside the seam asserts, which catch a missing `finally` this cannot.
  //
  // Nothing here is wall-clock: the interleaving is driven by promises we release by
  // hand plus setImmediate, so it is deterministic (the v1.272 flake lesson was about
  // TIMING constants, and does not transfer).
  let releaseProbe = null, releaseAlbumB = null;
  const probeGate = new Promise((r) => { releaseProbe = r; });
  const bGate = new Promise((r) => { releaseAlbumB = r; });
  const albumB = [
    { id: 'filmB::c0', source: 'library-chapter', chapterStartSec: 0, title: 'B one', album: 'TalkB', albumKey: 'TalkB', artist: 'Someone' },
    { id: 'filmB::c1', source: 'library-chapter', chapterStartSec: 90, title: 'B two', album: 'TalkB', albumKey: 'TalkB', artist: 'Someone' },
  ];
  await bootMusic({
    visibleTracks: [chapTrack(0, 0, 'Intro'), chapTrack(1, 120, 'Middle Part')],
    holdUserProbe: probeGate,
    holdAlbumQuery: { match: 'album=TalkB', gate: bGate, items: albumB },
  }, async (dom, seen) => {
    const doc = dom.window.document;
    const rowIds = () => Array.from(doc.querySelectorAll('[data-id]')).map((e) => e.getAttribute('data-id')).join(',');
    assert.ok(doc.querySelector('.music-drill'), 'album A is on screen (non-vacuous)');
    assert.strictEqual(doc.querySelector('.music-drill-chapters'), null,
      'and no button yet - the capability probe is unanswered, so it fails closed');
    const aRows = rowIds();
    assert.ok(aRows.indexOf('film::c') !== -1, `album A's rows really are rendered: ${aRows}`);

    // navigate to album B; its query is HELD, so `drill` is B while `queue` is still A
    dom.window.__ftMusicModule.onPopState({ viewState: { t: 'drill', drill: { type: 'album', key: 'TalkB', label: 'Album of filmB' } } });
    for (let i = 0; i < 4; i++) await settle();
    assert.strictEqual(rowIds(), aRows, 'album A\'s rows are still the ones on screen while B loads');

    // the capability lands INSIDE that window - the exact race
    releaseProbe();
    for (let i = 0; i < 8; i++) await settle();
    assert.strictEqual(doc.querySelector('.music-drill-chapters'), null,
      'NO button while the album on screen and the album in `drill` disagree - a button here carries B\'s header and writes A\'s FILE');

    // B lands: now the header, the rows and the button all agree
    releaseAlbumB();
    for (let i = 0; i < 10; i++) await settle();
    const btn = doc.querySelector('.music-drill-chapters');
    assert.ok(btn, 'once B is loaded the button appears - without a navigation, which is the point of repainting at all');
    assert.ok(rowIds().indexOf('filmB::c') !== -1, `and B's rows are on screen: ${rowIds()}`);
    btn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    for (let i = 0; i < 10; i++) await settle();
    assert.ok(seen.editor, 'the editor opened');
    assert.strictEqual(seen.editor.mediaId, 'filmB',
      'and it targets the album ON SCREEN - this is the assert the whole finding was about');
  });
});
