'use strict';

// lib/offline/bundle-files.js - the offline bundle (plan docs/exec-plans/active/2026-12-02-offline-view.md D1): the page the iOS app
// saves and serves while the server is unreachable, and EXACTLY the files it loads. An explicit list, never a glob, so a new file never
// rides in by accident; test/unit/offline-bundle.test.js binds it to offline-view.html's own <script> / <link> tags (nothing the page loads
// is missing, nothing is listed that it does not load), to the size budget, and prints the total so growth shows in every PR.
// Paths are relative to public/ and use [a-z0-9._/-] only; `mime` is what the app's scheme handler answers with.
const JS = 'text/javascript; charset=utf-8';
const CSS = 'text/css; charset=utf-8';
const FILES = Object.freeze([
  { path: 'offline-view.html', mime: 'text/html; charset=utf-8' },
  { path: 'css/tokens.css', mime: CSS },
  { path: 'css/ui.css', mime: CSS },
  { path: 'css/style.css', mime: CSS },
  { path: 'css/offline.css', mime: CSS },
  { path: 'fonts/geist.woff2', mime: 'font/woff2' },
  { path: 'fonts/roboto.woff2', mime: 'font/woff2' },
  { path: 'fonts/jersey10.woff2', mime: 'font/woff2' },
  { path: 'js/host-adapter.js', mime: JS },
  { path: 'js/offline-boot.js', mime: JS },
  { path: 'js/icons.js', mime: JS },
  { path: 'js/player-support.js', mime: JS },
  { path: 'js/body-scroll-lock.js', mime: JS },
  { path: 'js/ambient.js', mime: JS },
  { path: 'js/native-audio.js', mime: JS },
  { path: 'js/offline-data.js', mime: JS },
  { path: 'js/offline-player-template.js', mime: JS },
  { path: 'js/player.js', mime: JS },
  { path: 'js/offline-view.js', mime: JS },
]);

const ENTRY = 'offline-view.html';
const MAX_FILES = 64; // the app refuses a manifest with more
const TARGET_BYTES = 3 * 1024 * 1024; // the budget the plan names: 3 MB raw
const HARD_CAP_BYTES = 8 * 1024 * 1024; // the app refuses a manifest above this

module.exports = { FILES, ENTRY, MAX_FILES, TARGET_BYTES, HARD_CAP_BYTES };
