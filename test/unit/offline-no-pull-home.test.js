'use strict';

// [UNIT] Offline view: (1) the pull-down-from-top gesture does nothing on the offline page (no indicator, no rescan request, no
// toast) while the online page keeps it; (2) the offline page always opens on Home with the All chip, whatever chip was stored on this
// origin, while the online page still restores the stored chip. Online is the same derived page booted without offline-boot.js (so
// no ft-offline-page class), which runs the real main.js pull wiring exactly as the server-served page does.

const { test } = require('node:test');
const assert = require('node:assert');
const { boot, ROW, SNAP } = require('../helpers/offline-page');

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

function touch(w, type, y) {
  const e = new w.Event(type, { bubbles: true });
  e.touches = type === 'touchend' ? [] : [{ clientX: 100, clientY: y }];
  w.dispatchEvent(e);
}
// a full pull: well past the 70px threshold, then release
async function pull(w) {
  touch(w, 'touchstart', 100);
  touch(w, 'touchmove', 130);
  touch(w, 'touchmove', 220);
  touch(w, 'touchend', 220);
  await tick(50);
}
async function settled(opts) {
  const p = boot(opts);
  p.fake.emit(SNAP([ROW({ id: 'a' })]));
  await tick(400);
  return p;
}
// every request the page tries, whichever fetch layer sees it
function recordFetch(p) {
  const seen = [];
  const inner = p.w.fetch;
  p.w.fetch = function (url, init) { seen.push(String(url) + ' ' + ((init && init.method) || 'GET')); return inner.apply(this, arguments); };
  return seen;
}

test('offline page: a full pull past the threshold sends no request and shows no indicator', async () => {
  const p = await settled();
  try {
    assert.ok(p.w.document.documentElement.classList.contains('ft-offline-page'));
    const seen = recordFetch(p);
    const before = p.net.length;
    await pull(p.w);
    assert.deepStrictEqual(seen.filter((s) => /api\/scan/.test(s)), [], 'no rescan request');
    assert.strictEqual(p.net.length, before, 'no real network call');
    const ind = p.w.document.querySelector('.ptr-indicator');
    assert.ok(!ind || (!ind.isConnected && !ind.classList.contains('visible') && !ind.classList.contains('refreshing')), 'no indicator');
    // ui.js builds toasts as .ui-toast (the reverted guard shows "Network error trigger scanner." there; gate r1 adversary).
    assert.strictEqual(p.w.document.querySelector('.ui-toast'), null, 'no toast');
  } finally { await tick(300); p.close(); }
});

test('online page: the same pull still triggers the rescan request', async () => {
  const p = await settled({ skip: ['/js/offline-boot.js'], dataModern: true, url: 'http://localhost/' });
  try {
    assert.ok(!p.w.document.documentElement.classList.contains('ft-offline-page'));
    const seen = recordFetch(p);
    await pull(p.w);
    assert.ok(seen.some((s) => s === '/api/scan POST'), 'rescan POST sent: ' + JSON.stringify(seen));
  } finally { await tick(300); p.close(); }
});

const activeChip = (p) => {
  const b = p.w.document.querySelector('.modern-chip-row .ui-chip[aria-pressed="true"]');
  return b ? b.dataset.chip : null;
};

test('offline page: a stored Audio chip opens as All, and a pick during the session still works', async () => {
  const q = boot({ seedStorage: { filetube_modern_chip: 'audio' } });
  try {
    q.fake.emit(SNAP([ROW({ id: 'a' })]));
    await tick(400);
    assert.strictEqual(q.w.localStorage.getItem('filetube_modern_chip'), 'all');
    assert.strictEqual(activeChip(q), 'all');
    q.w.document.querySelector('.modern-chip-row .ui-chip[data-chip="audio"]').click();
    await tick(50);
    assert.strictEqual(activeChip(q), 'audio', 'a pick in the session still applies');
    assert.strictEqual(q.w.localStorage.getItem('filetube_modern_chip'), 'audio');
  } finally { await tick(300); q.close(); }
});

test('online page: a stored chip is still restored', async () => {
  const q = boot({ seedStorage: { filetube_modern_chip: 'audio', 'ft-modern-mode': 'on' }, skip: ['/js/offline-boot.js'], dataModern: true, url: 'http://localhost/' });
  try {
    q.fake.emit(SNAP([ROW({ id: 'a' })]));
    await tick(400);
    assert.strictEqual(activeChip(q), 'audio');
  } finally { await tick(300); q.close(); }
});
