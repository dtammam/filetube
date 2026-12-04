'use strict';

// [UNIT] v1.413.0 offline view (plan D3, D4, D7): the adapter side of the two-host bridge. The offline types need their capability, the
// mirror is bounded and key-limited, librarySnapshot is data (a bad row is dropped, a wrong data version drops the event), host.offlinePrefs
// is cleaned, and the schema's x-hosts annotation agrees with the offline allow-list and with which capability a type needs.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { installFakeHost, loadAdapter } = require('../helpers/fake-host');
const adapter = require('../../public/js/host-adapter.js');

const SCHEMA = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'docs', 'references', 'native-bridge.v1.schema.json'), 'utf8'));
const win = () => new JSDOM('<!doctype html><p>x', { runScripts: 'outside-only' }).window;

function hostWith(caps, extra) {
  const w = win();
  const fake = installFakeHost(w, { capabilities: caps });
  if (extra) Object.assign(fake.host, extra);
  const host = loadAdapter(w);
  fake.clear();
  return { w, fake, host };
}

test('library.subscribe, library.unsubscribe and offline.goOnline need offlineLibrary; prefs.mirror needs offlineView', () => {
  const none = hostWith(['network']);
  for (const t of ['library.subscribe', 'library.unsubscribe', 'offline.goOnline']) assert.strictEqual(none.host.post(t), false, t);
  assert.strictEqual(none.host.post('prefs.mirror', { values: { 'ft-era': '2009' } }), false);
  assert.deepStrictEqual(none.fake.posts, []);
  const off = hostWith(['offlineLibrary']);
  for (const t of ['library.subscribe', 'library.unsubscribe', 'offline.goOnline']) assert.strictEqual(off.host.post(t), true, t);
  assert.strictEqual(off.host.post('prefs.mirror', { values: {} }), false, 'the offline host does not announce offlineView');
  const srv = hostWith(['downloads', 'offlineView']);
  assert.strictEqual(srv.host.post('prefs.mirror', { values: { 'ft-era': '2009' } }), true);
  assert.strictEqual(srv.host.post('library.subscribe'), false, 'the server host does not announce offlineLibrary');
});

test('prefs.mirror: only the thirteen mirrored keys, string values of at most 4096 characters, at most 32 keys; anything else is never sent', () => {
  const { host, fake } = hostWith(['offlineView']);
  assert.deepStrictEqual(adapter.MIRROR_KEYS, ['ft-era', 'ft-mode', 'ft-modern-mode', 'ft-icons', 'ft-music-skin', 'ft-music-shuffle', 'ft-star-ratings', 'ft-sticker', 'ft-rate', 'ft-tray-mode', 'ft-pocket-sideways', 'ft-wheel-config', 'ft-pocket-lighting']);
  assert.strictEqual(host.post('prefs.mirror', { values: { 'ft-era': '2021', 'ft-mode': 'dark' } }), true);
  assert.strictEqual(host.post('prefs.mirror', { values: { 'ft-home-feed': 'x' } }), false, 'an unmirrored key');
  assert.strictEqual(host.post('prefs.mirror', { values: { 'ft-era': 5 } }), false, 'a non-string value');
  assert.strictEqual(host.post('prefs.mirror', { values: { 'ft-era': 'x'.repeat(4097) } }), false);
  assert.strictEqual(host.post('prefs.mirror', { values: { 'ft-era': 'x'.repeat(4096) } }), true);
  assert.strictEqual(host.post('prefs.mirror', {}), false);
  assert.strictEqual(host.post('prefs.mirror', { values: [] }), false);
  assert.strictEqual(fake.of('prefs.mirror').length, 2);
  assert.ok(!adapter.mirrorValuesOk(Object.fromEntries(Array.from({ length: 33 }, (_, i) => ['k' + i, 'v']))));
});

test('librarySnapshot is data: a good one arrives, a bad row is dropped (never the snapshot), data 2 or a missing storage drops the event', () => {
  const { w, fake, host } = hostWith(['offlineLibrary']);
  const got = [];
  host.on('librarySnapshot', (s) => got.push(s));
  const row = { kind: 'track', id: 't', title: 'T', src: '/media/track/x', position: { positionSec: 1, durationSec: 2, at: 3 }, bogus: 1 };
  const storage = { usedBytes: 1, capBytes: null, freeBytes: 2 };
  fake.emit({ v: 1, type: 'librarySnapshot', data: 1, items: [row, { kind: 'track', id: 'bad' }, { kind: 'cd', id: 'x', title: 't', src: '/s' }], storage });
  assert.strictEqual(got.length, 1);
  assert.strictEqual(got[0].items.length, 1);
  assert.ok(!('bogus' in got[0].items[0]), 'an unknown field never reaches the page');
  assert.strictEqual(got[0].storage.capBytes, null);
  fake.emit({ v: 1, type: 'librarySnapshot', data: 2, items: [row], storage });
  fake.emit({ v: 1, type: 'librarySnapshot', data: 1, items: [row] });
  assert.strictEqual(got.length, 1);
  w.close();
});

test('host.offlinePrefs keeps only mirrored keys with string values; with none it is an empty object', () => {
  const a = hostWith(['offlineLibrary'], { offlinePrefs: { 'ft-era': '2009', 'ft-mode': 5, 'other': 'x', 'ft-icons': 'x'.repeat(5000) } });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(a.host.offlinePrefs)), { 'ft-era': '2009' });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(hostWith(['offlineLibrary']).host.offlinePrefs)), {});
  const w = win();
  assert.deepStrictEqual(JSON.parse(JSON.stringify(loadAdapter(w).offlinePrefs)), {}, 'no host at all');
});

// ---- the schema's x-hosts annotation ----------------------------------------------------------------------------

const OFFLINE_ALLOW = ['host.hello', 'host.ready', 'orientation.lock', 'orientation.unlock', 'statusBar.hide', 'statusBar.show', 'haptics.prepare', 'haptics.tick', 'display.hold', 'display.dim',
  'battery.subscribe', 'battery.unsubscribe', 'network.subscribe', 'network.unsubscribe', 'library.subscribe', 'library.unsubscribe',
  'audio.load', 'audio.play', 'audio.pause', 'audio.stop', 'audio.seek', 'audio.skip', 'audio.jump', 'audio.setModes', 'audio.setRate', 'audio.sleep', 'audio.subscribe', 'audio.unsubscribe',
  'downloads.remove', 'offline.goOnline', 'video.surface', 'video.pip'];

test('the schema annotates every message and event with x-hosts; the offline-sendable set is exactly the plan\'s D4 table', () => {
  for (const key of ['webToNative', 'nativeToWeb']) {
    for (const b of SCHEMA.$defs[key].oneOf) {
      const t = b.properties.type.const;
      assert.ok(Array.isArray(b['x-hosts']) && b['x-hosts'].length > 0 && b['x-hosts'].every((h) => h === 'server' || h === 'offline'), `${key} ${t} has x-hosts`);
    }
  }
  const sendable = SCHEMA.$defs.webToNative.oneOf.filter((b) => b['x-hosts'].includes('offline')).map((b) => b.properties.type.const).sort();
  assert.deepStrictEqual(sendable, OFFLINE_ALLOW.slice().sort());
});

test('the server-only list is explicit: downloads.add / subscribe / unsubscribe / show, host.openServerSettings, nav.bar, prefs.mirror (x-revision 3: video.surface and video.pip moved to offline)', () => {
  const serverOnly = SCHEMA.$defs.webToNative.oneOf.filter((b) => !b['x-hosts'].includes('offline')).map((b) => b.properties.type.const).sort();
  assert.deepStrictEqual(serverOnly, ['downloads.add', 'downloads.show', 'downloads.subscribe', 'downloads.unsubscribe', 'host.openServerSettings', 'nav.bar', 'prefs.mirror']);
  const eventsOffline = SCHEMA.$defs.nativeToWeb.oneOf.filter((b) => b['x-hosts'].includes('offline')).map((b) => b.properties.type.const).sort();
  assert.deepStrictEqual(eventsOffline, ['audioError', 'audioState', 'audioTick', 'battery', 'librarySnapshot', 'network', 'serverState', 'videoPip']);
});

test('the offline-only types (library.*, offline.goOnline, librarySnapshot) are never server-sendable, prefs.mirror never offline-sendable', () => {
  const by = (t) => SCHEMA.$defs.webToNative.oneOf.find((b) => b.properties.type.const === t);
  for (const t of ['library.subscribe', 'library.unsubscribe', 'offline.goOnline']) assert.deepStrictEqual(by(t)['x-hosts'], ['offline'], t);
  assert.deepStrictEqual(by('prefs.mirror')['x-hosts'], ['server']);
  assert.deepStrictEqual(SCHEMA.$defs.nativeToWeb.oneOf.find((b) => b.properties.type.const === 'librarySnapshot')['x-hosts'], ['offline']);
  assert.deepStrictEqual(SCHEMA.$defs.nativeToWeb.oneOf.find((b) => b.properties.type.const === 'serverState')['x-hosts'], ['offline']);
  assert.strictEqual(SCHEMA['x-revision'], 4);
  assert.ok(SCHEMA.$defs.host.properties.offlinePrefs);
});

test('serverState (x-revision 4): reachable must be a boolean, a bad one is dropped; the capability is only present when announced', () => {
  const on = hostWith(['serverState']);
  const got = [];
  on.host.on('serverState', (s) => got.push(s.reachable));
  on.fake.emit({ v: 1, type: 'serverState', reachable: true });
  on.fake.emit({ v: 1, type: 'serverState', reachable: 'yes' });
  on.fake.emit({ v: 1, type: 'serverState' });
  on.fake.emit({ v: 1, type: 'serverState', reachable: false });
  assert.deepStrictEqual(got, [true, false]);
  assert.strictEqual(on.host.has('serverState'), true);
  assert.strictEqual(hostWith(['offlineLibrary']).host.has('serverState'), false);
});
