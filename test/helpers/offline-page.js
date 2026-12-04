'use strict';

// v1.413.0: boots public/offline-view.html in jsdom the way the app's second web view does: the fake host announces the OFFLINE capabilities,
// every <script src> of the page is evaluated in the page's own order, and every network call is recorded (the page must make none).
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { installFakeHost } = require('./fake-host');

const PUB = path.join(__dirname, '..', '..', 'public');
const PAGE = fs.readFileSync(path.join(PUB, 'offline-view.html'), 'utf8');

function boot(opts = {}) {
  const html = PAGE.replace(/<script[\s\S]*?<\/script>/g, '');
  const dom = new JSDOM(html, { url: opts.url || 'http://localhost/offline-view.html', runScripts: 'dangerously', pretendToBeVisual: true });
  const w = dom.window;
  if (opts.seedStorage) for (const k of Object.keys(opts.seedStorage)) w.localStorage.setItem(k, opts.seedStorage[k]);
  if (opts.dataModern) w.document.documentElement.setAttribute('data-modern', 'on');
  w.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} });
  const net = [];
  // The REAL network fetch, recorded: offline-fetch.js replaces window.fetch before any other script runs and must never call this one
  // (net stays empty). jsdom has no Response, so the Node one stands in for the responder's answers.
  const realFetch = (url) => { net.push(String(url)); return Promise.reject(new TypeError('offline: connect-src none')); };
  w.fetch = realFetch;
  w.Response = Response;
  w.XMLHttpRequest = function () { throw new Error('offline: no xhr'); };
  w.HTMLMediaElement.prototype.play = function () { return Promise.resolve(); };
  w.HTMLMediaElement.prototype.pause = function () {};
  w.HTMLMediaElement.prototype.load = function () {};
  const errors = [];
  w.addEventListener('error', (e) => errors.push(String(e.message)));
  const fake = installFakeHost(w, { capabilities: opts.capabilities || ['network', 'battery', 'nativeAudio', 'offlineLibrary'] });
  if (opts.offlinePrefs) fake.host.offlinePrefs = opts.offlinePrefs;
  const srcs = [...PAGE.matchAll(/<script[^>]*\ssrc="([^"]+)"/g)].map((m) => m[1]);
  for (const src of srcs) {
    if (opts.skip && opts.skip.includes(src)) continue;
    // a real <script> element, so top-level declarations become globals exactly as in the page (an eval of strict code would not)
    const el = w.document.createElement('script');
    el.textContent = fs.readFileSync(path.join(PUB, src.replace(/^\//, '')), 'utf8');
    w.document.head.appendChild(el);
  }
  w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
  return { dom, w, fake, net, errors, srcs, realFetch, close() { dom.window.close(); } };
}

const ROW = (over) => Object.assign({ kind: 'track', id: 't1', title: 'First Song', subtitle: 'Spike Artist', album: 'Alpha', trackNumber: 1, durationSec: 65, bytes: 1000, addedAt: 1, src: '/media/track/' + 'a'.repeat(64), artworkSrc: '/art/track/' + 'a'.repeat(64), updateAvailable: false }, over || {});
const SNAP = (items, storage) => ({ v: 1, type: 'librarySnapshot', data: 1, items, storage: storage || { usedBytes: 2000, capBytes: null, freeBytes: 5000, byKind: { track: 2000, podcastEpisode: 0, video: 0, tvEpisode: 0 } } });

module.exports = { boot, ROW, SNAP, PAGE, PUB };
