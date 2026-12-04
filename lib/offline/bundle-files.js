'use strict';

// lib/offline/bundle-files.js - the offline bundle (plan 2026-12-03-offline-view-full E1, E6; Phase 1 plan
// docs/exec-plans/completed/2026-12-02-offline-view.md D1): the page the iOS app saves and serves while the server is unreachable, and EXACTLY
// the files it loads. An explicit list, never a glob, so a new file never rides in by accident; test/unit/offline-bundle.test.js binds it to
// what the derived page (public/offline-view.html, built from index.html by scripts/build-offline-shell.js) and its three sibling shells
// load, to the size budget, and prints the total so growth shows in every PR.
// Paths are relative to public/ and use [a-z0-9._/-] only; `mime` is what the app's scheme handler answers with.
// NOT here: the two logo entries brand/logo-light and brand/logo-dark (lib/offline/bundle.js composes them at request time from the files on
// disk, so an upload changes the bundle id), and the 119 mask icons in assets/icons (SVG, which the app refuses).
const JS = 'text/javascript; charset=utf-8';
const CSS = 'text/css; charset=utf-8';
const WEBP = 'image/webp';
const FILES = Object.freeze([
  { path: 'offline-view.html', mime: 'text/html; charset=utf-8' },
  { path: 'css/tokens.css', mime: CSS },
  { path: 'css/ui.css', mime: CSS },
  { path: 'css/style.css', mime: CSS },
  { path: 'css/offline.css', mime: CSS },
  { path: 'fonts/geist.woff2', mime: 'font/woff2' },
  { path: 'fonts/roboto.woff2', mime: 'font/woff2' },
  { path: 'fonts/jersey10.woff2', mime: 'font/woff2' },
  { path: 'assets/skins/transparent-board.webp', mime: WEBP },
  { path: 'assets/skins/transparent-board-r90.webp', mime: WEBP },
  { path: 'assets/skins/transparent-board-r270.webp', mime: WEBP },
  { path: 'assets/skins/transparent-ring.webp', mime: WEBP },
  // the default Pocket sticker offline: the square FileTube mark (online it is /favicon.svg, which the bundle cannot carry), as the 192px PNG
  { path: 'icons/icon-192.png', mime: 'image/png' },
  // the head, in page order: boot first, then the responder and the shell table, then the lifted inline scripts
  { path: 'js/offline-boot.js', mime: JS },
  { path: 'js/offline-fetch.js', mime: JS },
  { path: 'js/offline-shells.js', mime: JS },
  { path: 'js/offline-inline/index-1.js', mime: JS },
  { path: 'js/offline-inline/index-2.js', mime: JS },
  { path: 'js/icons.js', mime: JS },
  { path: 'js/offline-inline/index-3.js', mime: JS },
  { path: 'js/offline-inline/index-4.js', mime: JS },
  { path: 'js/offline-inline/index-5.js', mime: JS },
  { path: 'js/offline-inline/music-2.js', mime: JS },
  { path: 'js/offline-inline/music-5.js', mime: JS },
  // the body's scripts, in page order
  { path: 'js/host-adapter.js', mime: JS },
  { path: 'js/offline-data.js', mime: JS },
  { path: 'js/native-audio.js', mime: JS },
  { path: 'js/glyph-pool.js', mime: JS },
  { path: 'js/wheel-config.js', mime: JS },
  { path: 'js/body-scroll-lock.js', mime: JS },
  { path: 'js/music-skins.js', mime: JS },
  { path: 'js/skin-surface.js', mime: JS },
  { path: 'js/pocket-lighting.js', mime: JS },
  { path: 'js/ipod-brick.js', mime: JS },
  { path: 'js/ui.js', mime: JS },
  { path: 'js/interaction.js', mime: JS },
  { path: 'js/player-support.js', mime: JS },
  { path: 'js/common.js', mime: JS },
  { path: 'js/main.js', mime: JS },
  { path: 'js/ambient.js', mime: JS },
  { path: 'js/rich-text.js', mime: JS },
  { path: 'js/watch.js', mime: JS },
  { path: 'js/player.js', mime: JS },
  { path: 'js/offline-view.js', mime: JS },
  // the views the router lazy-loads (common.js VIEW_SCRIPT_SRC)
  { path: 'js/music.js', mime: JS },
  { path: 'js/podcasts.js', mime: JS },
  { path: 'js/tv.js', mime: JS },
]);

const ENTRY = 'offline-view.html';
const MAX_FILES = 64; // the app refuses a manifest with more (the two logo entries count)
const TARGET_BYTES = 7 * 1024 * 1024; // 7 MiB: the test fails above it, so growth is looked at about every four months
const HARD_CAP_BYTES = 16 * 1024 * 1024; // the app refuses a manifest above this; a cap is a refusal, not a budget

module.exports = { FILES, ENTRY, MAX_FILES, TARGET_BYTES, HARD_CAP_BYTES };
