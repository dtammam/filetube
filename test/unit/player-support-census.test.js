'use strict';

// [UNIT] v1.413.0 (gate r1 QA W2): player-support.js defines three globals common.js and player.js read. Any shell that loads /js/common.js must
// load /js/player-support.js EARLIER (classic scripts: a later load leaves the first call a ReferenceError), and it must be a plain script tag.
// A new shell that forgets it fails here, not on a phone. The offline page loads it without common.js (offline-page.test.js).

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const PUB = path.join(__dirname, '..', '..', 'public');
const shells = fs.readdirSync(PUB).filter((f) => f.endsWith('.html'));

test('every shell that loads common.js loads player-support.js before it (the census over public/*.html)', () => {
  let checked = 0;
  for (const f of shells) {
    const html = fs.readFileSync(path.join(PUB, f), 'utf8');
    const common = html.indexOf('<script src="/js/common.js"></script>');
    if (common < 0) continue;
    checked++;
    const support = html.indexOf('<script src="/js/player-support.js"></script>');
    assert.ok(support >= 0, `${f} loads common.js but not player-support.js`);
    assert.ok(support < common, `${f} loads player-support.js AFTER common.js`);
  }
  assert.ok(checked >= 12, `expected at least 12 shells that load common.js, found ${checked}`);
});

test('every shell that loads player.js has the three globals before it: via player-support.js or common.js (which needs it)', () => {
  for (const f of shells) {
    const html = fs.readFileSync(path.join(PUB, f), 'utf8');
    if (!html.includes('<script src="/js/player.js"></script>')) continue;
    assert.ok(html.includes('<script src="/js/player-support.js"></script>'), `${f} loads player.js without player-support.js`);
    assert.ok(html.indexOf('<script src="/js/player-support.js"></script>') < html.indexOf('<script src="/js/player.js"></script>'), `${f}: player-support.js must come before player.js`);
  }
});

test('player-support.js is on the login allowlist (login.html and welcome.html load common.js)', () => {
  const gate = fs.readFileSync(path.join(__dirname, '..', '..', 'lib', 'auth', 'gate.js'), 'utf8');
  assert.match(gate, /'\/js\/player-support\.js'/);
});
