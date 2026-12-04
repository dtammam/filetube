'use strict';

// [UNIT] v1.238 (Dean): the "sticker" quick-menu -> v1.388.0 the sticker SHEET. A FileTube-logo sticker in the
// bottom-left of every music skin (+ the desktop pop-out) opens a FileTube bottom sheet (ui.sheet) = a tile grid of the
// daily controls (speed, loop, ...) + the Skin page. The menu items PROXY the existing controls so player.js
// stays byte-unchanged: speed -> #media-player.playbackRate + 'ft-rate'; loop ->
// player.setLoop/isLoopEnabled; skin -> SKINS.setActiveSkin. Boots real music.js with a
// mobile viewport + an expanded music track so the skin panel actually renders, and binds
// the sticker's presence on EVERY skin, the three actions behaviourally (anti-INERT: each
// drives the REAL target), and a source-lock of the speed rows to player.js PLAYBACK_RATES.

const { test } = require('node:test');
const assert = require('node:assert');
const { unscopePocket } = require('../helpers/stylesheets.js'); // UI pass D7: the Pocket takeover's device-class scope
const { JSDOM } = require('jsdom');
const SS = require('../helpers/sticker-sheet.js');

const musicPath = require.resolve('../../public/js/music.js');
const skinsApi = require('../../public/js/music-skins.js');
const playerPure = require('../../public/js/player.js'); // module.exports carries buildSpeedMenuModel
require('../../public/js/common.js');

const AK = 'The Band␟Great Album';
const TRACKS = [
  { id: 's1', title: 'Song One', artist: 'The Band', album: 'Great Album', albumKey: AK, durationSec: 180, source: 'library', streamSrc: '/audio/s1' },
  { id: 's2', title: 'Song Two', artist: 'The Band', album: 'Great Album', albumKey: AK, durationSec: 200, source: 'library', streamSrc: '/audio/s2' },
];
const RECENT = [TRACKS[0]];

const VIEW_HTML = `<body><div id="view-root" data-view="music">
  <select id="music-sort-select"></select>
  <button id="music-view-toggle" hidden><i></i></button>
  <div id="player-slot"></div>
  <video id="media-player"></video>
  <div id="music-nowplaying-panel" class="music-nowplaying-panel"></div>
  <section id="music-jumpback" hidden></section>
  <div class="music-tabs" id="music-tabs" role="tablist">
    <button type="button" class="music-tab active" data-tab="albums" role="tab">Albums</button>
  </div>
  <div id="music-crumb" hidden></div><div id="music-status" role="status" hidden></div>
  <div id="music-content"></div><div id="music-empty" hidden></div>
</div></body>`;

const settle = () => new Promise((r) => setImmediate(r));

function fetchMap(url, init) {
  const method = (init && init.method) || 'GET';
  if (method === 'POST') return Promise.resolve({ ok: true, json: async () => ({}) });
  if (String(url).indexOf('album=') !== -1) return Promise.resolve({ ok: true, json: async () => ({ items: TRACKS }) });
  if (String(url).indexOf('filter=recent-listening') !== -1) return Promise.resolve({ ok: true, json: async () => ({ items: RECENT }) });
  const idm = String(url).match(/\/api\/music\/([^?]+)$/);
  if (idm) { const t = TRACKS.find((x) => x.id === decodeURIComponent(idm[1])); return Promise.resolve({ ok: true, json: async () => (t || {}) }); }
  return Promise.resolve({ ok: true, json: async () => ({ items: [] }) });
}

// boot with a MOBILE viewport (matchMedia matches) + an EXPANDED music track, so the skin
// panel renders (and with it the sticker). `skin` seeds ft-music-skin. Returns {dom, loop, setLoopCalls}.
async function boot(run, opts) {
  opts = opts || {};
  const dom = new JSDOM(VIEW_HTML, { url: 'http://localhost/music?play=s1' });
  const saved = { window: global.window, document: global.document, localStorage: global.localStorage, fetch: global.fetch, AbortController: global.AbortController };
  dom.window.matchMedia = () => ({ matches: true, media: '(max-width: 768px)', addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent() { return false; } });
  global.window = dom.window; global.document = dom.window.document;
  global.localStorage = dom.window.localStorage; global.AbortController = dom.window.AbortController;
  if (opts.skin) { try { dom.window.localStorage.setItem('ft-music-skin', opts.skin); } catch (_) { /* ignore */ } }
  if (opts.sticker) { try { dom.window.localStorage.setItem('ft-sticker', JSON.stringify(opts.sticker)); } catch (_) { /* ignore */ } }
  const metaById = (id) => { const t = TRACKS.find((x) => x.id === id); return t ? { isMusic: true, id: t.id, title: t.title, artist: t.artist, album: t.album, albumKey: t.albumKey } : null; };
  const state = { s: 'full', loop: false, setLoopCalls: [] };
  let registered = null;
  dom.window.FileTube = {
    registerView: (n, m) => { registered = m; },
    encodeListContext: (c) => JSON.stringify(c), decodeListContext: (s) => { try { return JSON.parse(s); } catch (_) { return null; } }, shimmerArt: () => {},
    player: {
      currentId: 's1', getState: () => state.s, expand: () => { state.s = 'full'; }, dock: () => { state.s = 'docked'; },
      getCurrentMeta: () => metaById(dom.window.FileTube.player.currentId),
      // load() mirrors the browser's HTML resource-load reset: playbackRate snaps back to
      // defaultPlaybackRate (the ONLY mid-session carry - player.js reads ft-rate once at
      // init). So a sticker-set rate survives an advance ONLY if defaultPlaybackRate was set.
      load: (id) => { dom.window.FileTube.player.currentId = id; const mp = dom.window.document.getElementById('media-player'); if (mp) mp.playbackRate = mp.defaultPlaybackRate; },
      setTrackNav: () => {},
      isLoopEnabled: () => state.loop,
      setLoop: (on) => { state.loop = !!on; state.setLoopCalls.push(!!on); },
    },
  };
  global.window.addToQueue = () => {};
  SS.installUi(dom); // the sheet is built with the real ui.js (v1.388.0)
  global.fetch = (u, init) => fetchMap(u, init);
  // Load music-skins.js INTO the jsdom window (its IIFE attaches window.FileTubeMusicSkins),
  // mirroring music.html loading it before music.js - music.js reads it at init time.
  delete require.cache[require.resolve('../../public/js/music-skins.js')];
  require('../../public/js/music-skins.js');
  // v1.250 (F-UNIFY): the sticker menu renders through the shared engine now - load it into
  // this window exactly as music.html does (after music-skins.js, before music.js).
  delete require.cache[require.resolve('../../public/js/skin-surface.js')];
  require('../../public/js/skin-surface.js');
  const root = () => dom.window.document.getElementById('view-root');
  const ctx = { state, reinit: async () => { registered.destroy(); registered.init(root()); for (let i = 0; i < 12; i++) await settle(); } };
  try {
    delete require.cache[musicPath];
    require(musicPath);
    registered.init(root());
    for (let i = 0; i < 12; i++) await settle();
    await run(dom, ctx);
    registered.destroy();
  } finally { delete require.cache[musicPath]; Object.assign(global, saved); }
}

const panel = SS.panelOf;
const sticker = SS.stickerOf;
const menu = SS.menuOf; // the OPEN sheet's content node (null while closed)
const click = SS.clickEl;

test('T2: the sticker renders on the panel with a hidden menu (default skin)', async () => {
  await boot(async (dom) => {
    assert.ok(panel(dom).classList.contains('mms-full'), 'the skin panel rendered (mobile + expanded music)');
    assert.ok(sticker(dom), 'a sticker button is present');
    assert.strictEqual(menu(dom), null, 'no sheet is open until the sticker is tapped');
    assert.strictEqual(panel(dom).querySelector('[data-skin-sticker-menu]'), null, 'and the panel carries no menu of its own (the sheet lives on <body>)');
    assert.strictEqual(sticker(dom).getAttribute('aria-expanded'), 'false');
    // default icon = the FileTube logo mark
    assert.ok(sticker(dom).querySelector('img.mms-sticker-ic[src="/favicon.svg"]'), 'default icon is the FileTube favicon logo');
  });
});

test('T2 (shell coverage): the sticker renders on EVERY registered skin', async () => {
  for (const id of skinsApi.IDS) {
    await boot(async (dom) => {
      assert.ok(panel(dom).classList.contains('mms-' + id.replace('ipod-black', 'ipod-black')), 'panel carries the skin id class for ' + id);
      assert.ok(sticker(dom), 'sticker present on skin ' + id);
      click(dom, sticker(dom));
      assert.ok(menu(dom), 'the sheet opens on skin ' + id);
      assert.ok(menu(dom).querySelector('[data-skin-speedtoggle]'), 'with its tile grid on skin ' + id);
    }, { skin: id });
  }
});

test('T3: tapping the sticker opens the sheet; its Close button, the scrim and Escape each close it', async () => {
  await boot(async (dom) => {
    assert.ok(!SS.isOpen(dom));
    click(dom, sticker(dom));
    assert.ok(SS.isOpen(dom), 'opened');
    assert.strictEqual(sticker(dom).getAttribute('aria-expanded'), 'true');
    click(dom, SS.inSheet(dom, '.ui-sheet__close'));
    assert.ok(!SS.isOpen(dom), 'the Close button closes it');
    assert.strictEqual(sticker(dom).getAttribute('aria-expanded'), 'false');
    await SS.settle();
    click(dom, sticker(dom));
    assert.ok(SS.isOpen(dom), 'reopens');
    // the scrim: ui.sheet's own dismissal (a pointer-free click is not time-gated)
    const scrims = dom.window.document.querySelectorAll('.ui-scrim'); // the first sheet's scrim may still be sliding out
    click(dom, scrims[scrims.length - 1]);
    assert.ok(!SS.isOpen(dom), 'the scrim closes it');
    await SS.settle();
    click(dom, sticker(dom));
    assert.ok(SS.isOpen(dom));
    dom.window.document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.ok(!SS.isOpen(dom), 'Escape closes it');
  });
});

test('T3 (source-lock): the Speed strip is EXACTLY player.js PLAYBACK_RATES', async () => {
  const expected = playerPure.buildSpeedMenuModel(1).map((r) => r.rate);
  await boot(async (dom) => {
    click(dom, sticker(dom)); // open (builds the tiles fresh)
    click(dom, menu(dom).querySelector('[data-skin-speedtoggle]')); // the strip opens under the grid
    assert.strictEqual(menu(dom).querySelector('.mms-ss__strip').hidden, false, 'the strip is shown');
    const rows = [...menu(dom).querySelectorAll('[data-skin-speed]')].map((b) => Number(b.getAttribute('data-skin-speed')));
    assert.deepStrictEqual(rows, expected, 'sticker speed rows match player.js PLAYBACK_RATES exactly (order + values)');
  });
});

test('T3 (anti-INERT): picking a speed sets playbackRate AND defaultPlaybackRate AND persists ft-rate', async () => {
  await boot(async (dom) => {
    const mp = dom.window.document.getElementById('media-player');
    click(dom, sticker(dom));
    click(dom, menu(dom).querySelector('[data-skin-speedtoggle]'));
    const opt = menu(dom).querySelector('[data-skin-speed="1.5"]');
    assert.ok(opt, 'a 1.5x pill exists');
    click(dom, opt);
    assert.strictEqual(mp.playbackRate, 1.5, 'the real media element rate changed');
    // v1.238 gate CRITICAL: defaultPlaybackRate MUST be set too, else the rate reverts on
    // the next load(). This is the axis that both seats found unbound.
    assert.strictEqual(mp.defaultPlaybackRate, 1.5, 'defaultPlaybackRate set (the survives-a-load carry)');
    assert.strictEqual(dom.window.localStorage.getItem('ft-rate'), '1.5', 'persisted for a page-reload re-apply');
    assert.strictEqual(menu(dom).querySelector('.mms-ss__strip').hidden, true, 'a pick closes the strip');
    const tile = menu(dom).querySelector('[data-skin-speedtoggle]');
    assert.strictEqual(tile.querySelector('.mms-ss__glyph').textContent, '1.5\u00d7', 'the tile\'s big glyph is the live rate');
    assert.strictEqual(tile.getAttribute('aria-pressed'), 'true', 'R3: a rate off 1x shows the tile selected');
    click(dom, menu(dom).querySelector('[data-skin-speedtoggle]'));
    assert.strictEqual(menu(dom).querySelector('[data-skin-speed="1.5"]').getAttribute('aria-pressed'), 'true', 'the 1.5x pill is marked selected when the strip reopens');
    assert.strictEqual(menu(dom).querySelector('[data-skin-speed="1"]').getAttribute('aria-pressed'), 'false');
    click(dom, menu(dom).querySelector('[data-skin-speedtoggle]')); // the tile is redrawn on every state change: re-read it
    assert.strictEqual(menu(dom).querySelector('.mms-ss__strip').hidden, true, 'tapping the tile again closes the strip');
  });
});

test('T3 (gate CRITICAL): a sticker-set speed SURVIVES a track-change load() (the v1.22.1 revert class)', async () => {
  await boot(async (dom) => {
    const mp = dom.window.document.getElementById('media-player');
    click(dom, sticker(dom));
    click(dom, menu(dom).querySelector('[data-skin-speedtoggle]'));
    click(dom, menu(dom).querySelector('[data-skin-speed="2"]'));
    assert.strictEqual(mp.playbackRate, 2, 'plays at 2x on the current track');
    // Simulate the player auto-advancing to a separate-file track: load() snaps playbackRate
    // back to defaultPlaybackRate (the browser's real behaviour, mirrored in the fake load).
    dom.window.FileTube.player.load('s2');
    assert.strictEqual(mp.playbackRate, 2, 'the chosen 2x SURVIVES the load() (would be 1 if defaultPlaybackRate were unset)');
  });
});

test('T3 (anti-INERT): the loop toggle drives player.setLoop and reflects state', async () => {
  await boot(async (dom, ctx) => {
    click(dom, sticker(dom));
    assert.strictEqual(menu(dom).querySelector('[data-skin-loop]').getAttribute('aria-pressed'), 'false', 'loop starts Off');
    assert.strictEqual(menu(dom).querySelector('[data-skin-loop] .mms-ss__cap').textContent, 'Off');
    click(dom, menu(dom).querySelector('[data-skin-loop]'));
    assert.deepStrictEqual(ctx.state.setLoopCalls, [true], 'player.setLoop(true) was called');
    assert.strictEqual(ctx.state.loop, true, 'loop is now on');
    assert.strictEqual(menu(dom).querySelector('[data-skin-loop]').getAttribute('aria-pressed'), 'true', 'R3: the Loop tile reflects On as its selected state');
    assert.strictEqual(menu(dom).querySelector('[data-skin-loop] .mms-ss__cap').textContent, 'On');
    click(dom, menu(dom).querySelector('[data-skin-loop]'));
    assert.deepStrictEqual(ctx.state.setLoopCalls, [true, false], 'a second tap turns it back off');
  });
});

test('T3 (anti-INERT): picking a skin chip calls SKINS.setActiveSkin and re-renders that skin', async () => {
  await boot(async (dom) => {
    click(dom, sticker(dom));
    click(dom, menu(dom).querySelector('[data-skin-skins]')); // v1.333: Skin is its own page
    const chip = menu(dom).querySelector('.ui-row[data-skin-pick="ipod"]');
    assert.ok(chip, 'an iPod row exists on the Skin page');
    click(dom, chip);
    assert.strictEqual(dom.window.localStorage.getItem('ft-music-skin'), 'ipod', 'setActiveSkin persisted the choice');
    assert.ok(panel(dom).classList.contains('mms-ipod'), 'the panel re-rendered as the iPod skin');
    // the freshly re-rendered iPod panel still carries its sticker
    assert.ok(sticker(dom), 'sticker survives the skin re-render');
  });
});

test('v1.240: an IMAGE sticker (logo default / custom) marks the button mms-sticker--img (un-circled); an emoji does NOT', async () => {
  // default (logo) -> image
  await boot(async (dom) => {
    assert.ok(sticker(dom).classList.contains('mms-sticker--img'), 'default logo is an image -> un-circled marker present');
  });
  // custom upload -> image
  await boot(async (dom) => {
    assert.ok(sticker(dom).classList.contains('mms-sticker--img'), 'custom image -> un-circled marker present');
    assert.ok(sticker(dom).querySelector('img.mms-sticker-ic'), 'renders the uploaded image');
  }, { sticker: { kind: 'custom', v: 123 } });
  // emoji -> NOT an image (keeps the round chip)
  await boot(async (dom) => {
    assert.ok(!sticker(dom).classList.contains('mms-sticker--img'), 'emoji keeps the circular chip (no un-circle marker)');
    assert.ok(sticker(dom).querySelector('.mms-sticker-emoji'), 'renders the emoji');
  }, { sticker: { kind: 'emoji', value: '🎵' } });
  // a PARTIAL emoji pref with no value falls through to the logo image -> must be marked img
  // (both gate seats: the marker keys off what's rendered, not off kind alone).
  await boot(async (dom) => {
    assert.ok(sticker(dom).querySelector('img.mms-sticker-ic'), 'no-value emoji renders the logo image');
    assert.ok(sticker(dom).classList.contains('mms-sticker--img'), 'and is un-circled (not a chip around a logo)');
  }, { sticker: { kind: 'emoji' } });
});

test('v1.240 source-lock (CSS): an image sticker drops the circle/clip', () => {
  const fs = require('node:fs'); const path = require('node:path');
  const css = unscopePocket(fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'css', 'style.css'), 'utf8'));
  assert.match(css, /\.mms-sticker--img\{[^}]*background:transparent[^}]*border-radius:0/, 'an image sticker drops the circular background + radius');
  assert.match(css, /\.mms-sticker--img \.mms-sticker-ic\{[^}]*border-radius:0/, 'the image itself is not round-clipped');
});

test('v1.241: injectSticker applies the SIZE and TILT classes (defaults, and an explicit pref)', async () => {
  // default pref -> default size + left tilt
  await boot(async (dom) => {
    const cl = sticker(dom).classList;
    assert.ok(cl.contains('mms-sticker-sz-default'), 'default size class');
    assert.ok(cl.contains('mms-sticker-tilt-left'), 'default tilt = left');
  });
  // explicit size + tilt (preserved alongside kind)
  await boot(async (dom) => {
    const cl = sticker(dom).classList;
    assert.ok(cl.contains('mms-sticker-sz-3x'), 'size 3x class applied');
    assert.ok(!sticker(dom).parentElement.classList.contains('mms-sticker-sz-3x'), 'v1.388.0: the wrap no longer carries the size (the sheet is not capped by the sticker; only the button needs it)');
    assert.ok(cl.contains('mms-sticker-tilt-right'), 'tilt right class applied');
  }, { sticker: { kind: 'logo', size: '3x', tilt: 'right' } });
  // an unknown size/tilt falls back to the defaults
  await boot(async (dom) => {
    const cl = sticker(dom).classList;
    assert.ok(cl.contains('mms-sticker-sz-default'), 'unknown size -> default');
    assert.ok(cl.contains('mms-sticker-tilt-left'), 'unknown tilt -> left');
  }, { sticker: { kind: 'logo', size: 'huge', tilt: 'sideways' } });
});

test('v1.241 source-lock (CSS): size classes scale via --mms-sticker-px; tilt classes rotate; base bumped to 52px', () => {
  const fs = require('node:fs'); const path = require('node:path');
  const css = unscopePocket(fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'css', 'style.css'), 'utf8'));
  assert.match(css, /\.mms-sticker\{[^}]*--mms-sticker-px:52px/, 'base size var is 52px (bumped from 44)');
  assert.match(css, /\.mms-sticker-sz-2x\{[^}]*--mms-sticker-px:104px/, '2x doubles the size var');
  assert.match(css, /\.mms-sticker-sz-3x\{[^}]*--mms-sticker-px:156px/, '3x = 3 x base');
  assert.doesNotMatch(css, /\.mms-sticker-sz-5x/, 'v1.243: 5x removed (overlapped the wheel)');
  // the corner sticker's own position: the wrap sits over the bottom inset (the iPod portrait lock: each inset reads
  // --mms-up-* first, set only on the turned Upright player, else today's env())
  const wrapRule = (css.match(/\n {2}\.mms-sticker-wrap\{[^}]*\}/) || [''])[0];
  assert.match(wrapRule, /bottom:calc\(var\(--mms-up-bottom, env\(safe-area-inset-bottom,0px\)\) \+ var\(--space-6\)\)/, 'the wrap sits var(--space-6) over the bottom inset');
  // v1.388.0 (D8): the popover is gone - its anchor and its height cap (the space ABOVE the sticker) retire with it. The sheet is a
  // ui.sheet on <body>, capped by ui.css (90dvh) and never by the sticker.
  assert.doesNotMatch(css, /\.mms-sticker-wrap > \.mms-sticker-menu/, 'no rule caps a menu above the sticker any more');
  assert.doesNotMatch(css, /--mms-sm-anchor/, 'no side-anchor data is set or read: nothing hangs from the wrap');
  assert.doesNotMatch(css, /\n {2}\.mms-sticker-menu\{ position:absolute;/, 'the phone positioning of the old popover is retired');
  assert.match(css, /\.mms-sticker-tilt-straight\{[^}]*transform:rotate\(0deg\)/, 'straight = no rotation');
  assert.match(css, /\.mms-sticker-tilt-left\{[^}]*transform:rotate\(-14deg\)/, 'left tilt');
  assert.match(css, /\.mms-sticker-tilt-right\{[^}]*transform:rotate\(14deg\)/, 'right tilt');
});

test('T3: a repaint of the panel (a skin change) closes an open sheet - it described the surface that was replaced', async () => {
  await boot(async (dom) => {
    click(dom, sticker(dom));
    assert.ok(SS.isOpen(dom), 'open');
    click(dom, menu(dom).querySelector('[data-skin-skins]'));
    click(dom, menu(dom).querySelector('.ui-row[data-skin-pick="ipod"]'));
    assert.ok(!SS.isOpen(dom), 'a pick closes the sheet');
    assert.ok(panel(dom).classList.contains('mms-ipod'), 'and the panel repainted');
  });
});

test('v1.252 L1 -> v1.388.0 source-lock: the rows that remain (the desktop actions menu\'s action rows) are thumb-sized; the tray\'s Color chips are the sheet\'s own pills', () => {
  // Dean's friction report: the action rows were too small to tap. The size pass floors every interactive row at the
  // touch token. v1.388.0 retired the speed options, the loop / Extras / Back rows (the sheet draws FileTube rows and tiles,
  // sized by ui.css); what is left of this surface is the desktop /music actions menu and the tray's chips.
  const fs = require('node:fs'); const path = require('node:path');
  const css = unscopePocket(fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'css', 'style.css'), 'utf8'));
  assert.match(css, /\.mms-sticker-menu\{[^}]*min-width:min\(320px, var\(--mms-up-88vw, 88vw\)\)/, 'the desktop menu is wide enough for thumb rows');
  assert.match(css, /\.mms-sm-act\{[^}]*min-height:var\(--size-touch\)/, 'action rows = the touch height');
  assert.doesNotMatch(css, /\.mms-sm-[a-z]+\{[^}]*min-height:4[48]px/, 'no row keeps a raw height');
  for (const gone of ['mms-sm-opt', 'mms-sm-loop', 'mms-sm-extras', 'mms-sm-back', 'mms-sm-speed', 'mms-sm-glyph', 'mms-sm-lbl', 'mms-sm-state', 'mms-sm-chip', 'mms-sm-skins', 'mms-sm-h']) {
    assert.ok(css.indexOf('.' + gone) === -1, '.' + gone + ' has no user left and no rule');
  }
  assert.match(require('../helpers/stylesheets.js').readTokensCss(), /--size-touch: 44px;/, 'the touch token is 44px');
  assert.match(css, /\.mms-sm-act\{[^}]*font-size:var\(--fs-md\)/, 'action text = fs-md');
});

test('v1.255 (Dean\'s parity pass) source-lock: the sticker menu speaks the APP\'s design language', () => {
  // Dean: "the font, the vibe... doesn't match the design language of anything else."
  // Root cause: buttons don't inherit the body font, and this block never set one - the
  // whole menu rendered in the UA default. Lock the parity pillars: the font on container
  // AND controls, the app's caps tracking token (not the 3x-wide mms one), the
  // settings-menu label idiom (semibold row labels; the Extras song title is a TITLE,
  // not an 11px uppercase heading), the app-accent selected state, and the interactive
  // states every reference surface has.
  const fs = require('node:fs'); const path = require('node:path');
  const css = unscopePocket(fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'css', 'style.css'), 'utf8'));
  assert.match(css, /\.mms-sticker-menu\{[^}]*font-family:var\(--font-ui\)/, 'the menu container carries the app font');
  assert.match(css, /\.mms-sticker-menu button, \.mms-sticker-menu a\{ font-family:var\(--font-ui\); \}/, 'buttons/anchors get it explicitly (they do not inherit)');
  assert.match(css, /\.mms-sm-title\{[^}]*font-weight:var\(--fw-semibold\)/, 'the Extras song title is a real title');
  // UI pass S7 (F70, D8.8: red is brand / primary / progress / danger only; selected is ink or a
  // tonal fill). Selected = the overlay's tonal fill (its lighter grey on the #222 surface) with an
  // ink border and semibold text - NOT red, which now only means Delete (.mms-sm-danger).
  const SEL = /\{ background:var\(--overlay-border\); color:inherit; border-color:currentColor; font-weight:var\(--fw-semibold\); \}/;
  assert.match(css, new RegExp('\\.mms-sm-act\\.is-on' + SEL.source), 'active action row = tonal + ink');
  assert.doesNotMatch(css, /\.mms-sm-act\.is-on[^{]*\{[^}]*--yt-red/, 'no selected / on state paints red');
  assert.match(css, /\.mms-sm-danger\{ color:var\(--yt-red\); border-color:var\(--yt-red\); \}/, 'red stays the DANGER role (Delete)');
  assert.match(css, /\.mms-sm-act:hover\{ background:var\(--hover-bg, rgba\(128,128,128,0\.15\)\);/, 'rows hover like .account-menu-item');
  assert.match(css, /\.mms-sticker-menu button:focus-visible, \.mms-sticker-menu a:focus-visible\{ outline:var\(--ring-w\) solid var\(--focus-ring\)/, 'keyboard focus = the focus ring role (red is not a focus colour)');
  // slim-gate S2: the two parity pillars the first lock missed
  // slim-gate S3: hover is gated to hover-capable inputs (the pop-out mouse), so a
  // phone tap never sticks a grey row (the Like/Watched rows neither close nor rebuild).
  assert.match(css, /@media \(hover: hover\)\{\n {2}\.mms-sticker-menu \.mms-sm-act:hover/, 'hover rules live behind (hover: hover)');
  // v1.255 (Dean): the Extras page grows instead of scrolling on normal phones
  assert.match(css, /\.mms-sticker-menu\{[^}]*max-height:86vh/, 'the menu may grow to 86vh (the Extras list fits without scroll)');
});

test('v1.388.0: every tile carries its glyph from the app icon registry (rendered, not just source)', async () => {
  // Dean (v1.255): "watch should probably have a glyph. You should probably have the same matching glyphs." The sheet's tiles
  // draw ui.icon sprite glyphs (ui.icon THROWS on an unknown name: LESSONS 2, v1.387.2), so a tile whose glyph is missing from
  // the registry would blank the whole sheet - this binds every tile through the real registry.
  await boot(async (dom) => {
    click(dom, sticker(dom));
    const m = menu(dom);
    const tiles = [...m.querySelectorAll('.mms-ss__tile')];
    assert.strictEqual(tiles.length, 8, 'the grid holds 8 tiles');
    const names = tiles.map((t) => (t.querySelector('use') || { getAttribute: () => '' }).getAttribute('href'));
    assert.deepStrictEqual(names, ['#i-favorite', '#i-toc', '#i-repeat', '#i-shuffle', '', '#i-share', '#i-download', '#i-more_horiz'], 'each tile draws its own glyph (Speed draws its rate instead)');
    assert.match(m.querySelector('[data-skin-loop]').textContent, /Loop/, 'the labels still read right with the icons in place');
  });
});

test('v1.269 source-lock: the wheel scrubber wears the MEASURED tube (vertical striation, darkest at 46%, lighter base), not the flat blue ramp', () => {
  // Dean v1.255: "the blue line that shows progress should probably have an old
  // school macOS aqua style graphic... instead of flat blue." Then v1.269, from a
  // reference image: "it's almost like an audio waveform." Lock the recipe's
  // load-bearing parts as they stand NOW - the 7px VERTICAL striation and the
  // glass-tube ramp (darkest at 46%, base lighter) on the fill, and the groove's
  // inner shadow, without which the fill sits ON the track rather than IN it. The
  // v1.255-v1.260 recipe this sentence used to describe - a 48/52 hard cut with a
  // bottom glow under a 135deg candy stripe - is GONE; that was Aqua's
  // indeterminate barber pole, the wrong control's costume. All stops are var()
  // tokens, the census idiom this file's own iPod body gloss established.
  const fs = require('node:fs'); const path = require('node:path');
  const css = unscopePocket(fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'css', 'style.css'), 'utf8'));
  // v1.269 slim W1: the previous regex used [^}]* between the striation head and
  // the 46% stop, which swallowed BOTH the second gradient's axis and the
  // striation's period - so `linear-gradient(0deg, ...)` (the lighting INVERTED,
  // i.e. the gel lozenge this wave replaced) passed, as did a 40px period. The
  // whole declaration is pinned now; the wildcard only spans the middle stops.
  // v1.353: the speaker volume bar's fill (.ip-vol-fill) wears the SAME measured tube (one rule, a selector list).
  assert.match(css, /\.mms-ipod :is\(\.mms-fill, \.ip-vol-fill\)\{ background:repeating-linear-gradient\(90deg, var\(--mms-aqua-striate\) 0 1px, var\(--mms-aqua-striate-0\) 1px 3px, var\(--mms-aqua-striate-d\) 3px 4px, var\(--mms-aqua-striate-0\) 4px 7px\), linear-gradient\(var\(--mms-aqua-t0\) 0%,[^)]*\) 12%,[^)]*\) 24%,[^)]*\) 38%, var\(--mms-aqua-t4\) 46%,[^)]*\) 56%,[^)]*\) 66%,[^)]*\) 76%,[^)]*\) 86%, var\(--mms-aqua-t9\) 100%\); box-shadow:var\(--mms-aqua-fill-shadow\); \}/, 'the MEASURED fill (v1.269): a 7px VERTICAL striation (90deg) over a top-to-bottom ramp with NO axis argument - an explicit 0deg/90deg on the second gradient inverts or rotates the tube and must red; all ten stop POSITIONS pinned so the measured shape cannot be thinned out');
  assert.match(css, /\.mms-ipod :is\(\.ip-track, \.ip-vol-track\)\{[^}]*box-shadow:var\(--mms-aqua-groove-shadow\)/, 'the groove has the Aqua inner shadow (v1.353: the speaker volume bar shares it)');
  assert.match(css, /--mms-aqua-fill-shadow:inset 0 1px 0 rgba\(255,255,255,\.6\);/, 'a single soft top highlight - the measured bar has no dark bottom edge');
  assert.match(css, /\.mms-ipod :is\(\.ip-track, \.ip-vol-track\)\{[^}]*background:var\(--mms-aqua-track\);/, 'the empty track is the measured flat neutral (a COOL grey - R is its lowest channel), not the old white-to-grey gradient');
  // the tube's shape is the finding, so bind its DIRECTION: the darkest stop must sit
  // in the upper-middle and the base must be LIGHTER than it (a gel lozenge inverts this).
  // slim S2: presence was decorative (the token contract already pins both values).
  // Bind the SHAPE instead - the tube's darkest point sits above its base, which is
  // exactly what a gel lozenge inverts.
  // slim D1: strip comments ONCE at read (v1.50/v1.77/v1.133). Reading the raw
  // sheet and taking the FIRST match meant a purely explanatory comment naming a
  // token could red this - a false RED, so fail-safe, but it would accuse a
  // docs-only commit of inverting the tube. This wave itself just added a 20-line
  // comment block that names --mms-aqua-t1.
  const cssNC = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const hex = (name) => {
    const m = new RegExp('--mms-aqua-' + name + ':#([0-9a-f]{6})').exec(cssNC);
    assert.ok(m, `--mms-aqua-${name} is defined`);
    const n = parseInt(m[1], 16);
    return 0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255);
  };
  assert.ok(hex('t4') < hex('t9'), 'the 46% stop is DARKER than the base - a glass tube, not a gel lozenge (invert these and this reds)');
  assert.ok(hex('t0') > hex('t4'), 'and the top edge is lighter than it');
});

// ---- offline polish P2: the sticker image source goes through the offline seam ONLY when FileTube.data exists ----
test('P2: online the sticker src is unchanged (custom -> /api/me/sticker?v=, logo -> /favicon.svg); offline it is the bundle paths', async () => {
  await boot(async (dom) => {
    assert.ok(sticker(dom).querySelector('img.mms-sticker-ic[src="/api/me/sticker?v=123"]'), 'online custom');
  }, { sticker: { kind: 'custom', v: 123 } });
  await boot(async (dom) => {
    assert.ok(sticker(dom).querySelector('img.mms-sticker-ic[src="/favicon.svg"]'), 'online logo');
    assert.strictEqual(sticker(dom).querySelector('img.mms-sticker-ic').getAttribute('data-fallbacks'), null);
  });
  const realSeam = (w) => require('../../public/js/offline-data.js').create(w); // the REAL stickerSources, not a stand-in
  // online the guard keeps the error listener off: a failing image is left alone (src unchanged, no data-fallbacks)
  await boot(async (dom) => {
    const img = sticker(dom).querySelector('img.mms-sticker-ic');
    img.dispatchEvent(new dom.window.Event('error'));
    assert.strictEqual(img.getAttribute('src'), '/api/me/sticker?v=123');
    assert.strictEqual(img.isConnected, true, 'online: no handler removes the image');
    assert.strictEqual(img.getAttribute('data-fallbacks'), null);
  }, { sticker: { kind: 'custom', v: 123 } });
  await boot(async (dom, ctx) => {
    dom.window.FileTube.data = realSeam(dom.window);
    await ctx.reinit();
    const img = sticker(dom).querySelector('img.mms-sticker-ic');
    assert.strictEqual(img.getAttribute('src'), '/brand/sticker', 'offline custom -> brand/sticker');
    assert.strictEqual(img.getAttribute('data-fallbacks'), '/icons/icon-192.png');
    img.dispatchEvent(new dom.window.Event('error'));
    assert.strictEqual(img.getAttribute('src'), '/icons/icon-192.png', 'a 404 moves to the FileTube mark');
  }, { sticker: { kind: 'custom', v: 123 } });
  await boot(async (dom, ctx) => {
    dom.window.FileTube.data = realSeam(dom.window);
    await ctx.reinit();
    const img = sticker(dom).querySelector('img.mms-sticker-ic');
    assert.strictEqual(img.getAttribute('src'), '/icons/icon-192.png', 'offline logo kind -> the bundled mark, never /favicon.svg');
    for (let i = 0; i < 2; i++) img.dispatchEvent(new dom.window.Event('error'));
    assert.strictEqual(img.isConnected, false, 'nothing left: the image is removed, no broken glyph');
  });
});
