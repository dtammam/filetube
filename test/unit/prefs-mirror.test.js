'use strict';

// [UNIT] v1.413.0 offline view (plan D7, Dean's ruling 3): prefs-sync.js mirrors the look and player preferences to the app (prefs.mirror),
// only when the host announces offlineView; with no host or the setting off it sends nothing (the online pages are unchanged).

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { installFakeHost, loadAdapter } = require('../helpers/fake-host');

const SRC = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'js', 'prefs-sync.js'), 'utf8');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function page(caps) {
  const dom = new JSDOM('<!doctype html><p>x', { url: 'http://localhost/', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  w.fetch = () => Promise.resolve({ ok: false, status: 401, json: async () => ({}) }); // signed out: the sync goes dormant, the mirror is separate
  const fake = caps ? installFakeHost(w, { capabilities: caps }) : null;
  loadAdapter(w);
  w.eval(SRC);
  return { w, fake };
}

test('with offlineView announced: the first mirror follows the boot, and a change of a mirrored key mirrors again; an unmirrored synced key does not', async () => {
  const { w, fake } = page(['downloads', 'offlineView']);
  w.localStorage.setItem('ft-era', '2009');
  await wait(1250);
  const first = fake.of('prefs.mirror');
  assert.strictEqual(first.length >= 1, true);
  assert.strictEqual(first[first.length - 1].values['ft-era'], '2009');
  assert.deepStrictEqual(Object.keys(first[0].values).filter((k) => !['ft-era', 'ft-mode', 'ft-modern-mode', 'ft-icons', 'ft-music-skin', 'ft-music-shuffle', 'ft-star-ratings', 'ft-sticker', 'ft-rate', 'ft-tray-mode', 'ft-pocket-sideways', 'ft-wheel-config', 'ft-pocket-lighting'].includes(k)), []);
  const n = fake.of('prefs.mirror').length;
  w.localStorage.setItem('ft-home-feed', 'x'); // synced to the server, not mirrored to the phone
  await wait(1250);
  assert.strictEqual(fake.of('prefs.mirror').length, n);
  w.localStorage.setItem('ft-mode', 'dark');
  await wait(1250);
  const last = fake.of('prefs.mirror').pop();
  assert.strictEqual(last.values['ft-mode'], 'dark');
  w.close();
});

test('setting off (no offlineView), no host, or a host without it: nothing is ever posted', async () => {
  for (const caps of [['downloads'], null]) {
    const { w, fake } = page(caps);
    w.localStorage.setItem('ft-era', '2014');
    await wait(1250);
    if (fake) assert.deepStrictEqual(fake.of('prefs.mirror'), []);
    w.close();
  }
});

test('x-revision 3: a Pocket key (per device, never synced) mirrors on a changed write and a removal, not on an equal write', async () => {
  const { w, fake } = page(['downloads', 'offlineView']);
  await wait(1250);
  const n0 = fake.of('prefs.mirror').length;
  w.localStorage.setItem('ft-tray-mode', 'open');
  await wait(1250);
  const a = fake.of('prefs.mirror');
  assert.strictEqual(a.length, n0 + 1);
  assert.strictEqual(a[a.length - 1].values['ft-tray-mode'], 'open');
  w.localStorage.setItem('ft-tray-mode', 'open'); // equal write
  await wait(1250);
  assert.strictEqual(fake.of('prefs.mirror').length, n0 + 1);
  w.localStorage.removeItem('ft-tray-mode');
  await wait(1250);
  const b = fake.of('prefs.mirror');
  assert.strictEqual(b.length, n0 + 2);
  assert.ok(!('ft-tray-mode' in b[b.length - 1].values));
  w.close();
});
