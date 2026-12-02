'use strict';

// [UNIT] v1.342 Clean up page (FULL GATE: it moves files to Trash). Drives the REAL cleanup.js view
// in jsdom with the real ui.js. What is bound: nothing is pre-selected; no request leaves before the
// ui.confirm says yes; Cancel/Esc send nothing; a yes sends ONLY `DELETE /api/videos/<id>` for the
// ids the user ticked (no body, no query, no criteria); a shortlist that changed under the user
// aborts with nothing deleted; a double tap asks once; the pure helpers hold their contracts.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..', '..');
const SRC = fs.readFileSync(path.join(ROOT, 'public', 'js', 'cleanup.js'), 'utf8');
const UI_SRC = fs.readFileSync(path.join(ROOT, 'public', 'js', 'ui.js'), 'utf8');
const ICONS_SRC = fs.readFileSync(path.join(ROOT, 'public', 'js', 'icons.js'), 'utf8');
const helpers = require('../../public/js/cleanup.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const item = (id, size, extra) => Object.assign({ id, title: 'T-' + id, size, reason: 'r', addedAt: '2020-01-01T00:00:00.000Z' }, extra || {});
const SHORTLIST = () => ({
  days: 30,
  watched: [item('w1', 1000, { lastPlayedAt: '2020-02-01T00:00:00.000Z' })],
  stale_subscriptions: [],
  duplicates: [item('d1', 500, { keepId: 'k1', keepTitle: 'Original' })],
  largest: [item('l1', 4000)],
});

const BIG = () => ({
  days: 30,
  watched: [item('w1', 1000), item('w2', 2000), item('w3', 3000)],
  stale_subscriptions: [],
  duplicates: [item('d1', 500, { keepId: 'k1', keepTitle: 'Original' }), item('d2', 700, { keepId: 'k1', keepTitle: 'Original' })],
  largest: [item('l1', 4000), item('l2', 6000)],
});

function boot({ fresh, shortlist } = {}) {
  const dom = new JSDOM(`<!doctype html><html><body><div id="view-root">
    <div id="cleanup-days"></div><nav id="cleanup-index" hidden></nav><div id="cleanup-groups"></div>
    <div id="cleanup-bar" hidden><span id="cleanup-summary"></span>
    <button id="cleanup-trash-btn" type="button" disabled>Move to Trash</button></div></div></body></html>`,
  { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://localhost/cleanup' });
  const w = dom.window;
  const calls = [];
  const scrolled = [];
  w.Element.prototype.scrollIntoView = function (opts) { scrolled.push({ group: this.getAttribute('data-group'), opts }); };
  let shortlists = 0;
  w.fetch = (url, init) => {
    const method = (init && init.method) || 'GET';
    calls.push({ url: String(url), method, body: init && init.body });
    if (String(url).indexOf('/api/cleanup/suggestions') === 0) {
      shortlists += 1;
      const body = shortlists > 1 && fresh ? fresh() : (shortlist ? shortlist() : SHORTLIST());
      return Promise.resolve({ ok: true, status: 200, json: async () => body });
    }
    if (method === 'DELETE') return Promise.resolve({ ok: true, status: 200, json: async () => ({ success: true }) });
    return Promise.resolve({ ok: false, status: 404, json: async () => ({}) });
  };
  let initFn = null;
  w.FileTube = { registerView: (name, v) => { if (name === 'cleanup') initFn = v.init; } };
  w.eval(ICONS_SRC);
  w.eval(UI_SRC);
  w.eval(SRC);
  assert.ok(initFn, 'cleanup.js registered its view');
  initFn(w.document.getElementById('view-root'));
  return { dom, w, calls, doc: w.document, scrolled };
}
const deletes = (calls) => calls.filter((c) => c.method === 'DELETE');
const confirmOpen = (doc) => Array.from(doc.querySelectorAll('.ui-sheet.is-open')).find((s) => s.querySelector('.ui-confirm__actions')) || null;
const click = (w, el) => {
  const e = new w.MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 });
  if (el.closest('.ui-sheet, .ui-scrim')) Object.defineProperty(e, 'timeStamp', { value: Date.now() + 1000 });
  return el.dispatchEvent(e);
};
const sec = (doc, key) => doc.querySelector(`#cleanup-groups .cleanup-group[data-group="${key}"]`);
const selAll = (doc, key) => sec(doc, key).querySelector('.cleanup-group-all');
const secTrash = (doc, key) => sec(doc, key).querySelector('.cleanup-group-trash');
const checked = (doc) => Array.from(doc.querySelectorAll('#cleanup-groups .ui-switch[aria-checked="true"]')).map((b) => b.closest('.ui-row').getAttribute('data-id'));
const tick = (doc, w, id) => click(w, doc.querySelector(`#cleanup-groups .ui-row[data-id="${id}"] .ui-switch`));

test('renders the four kinds of suggestion with nothing pre-selected and the button disabled', async () => {
  const { dom, doc } = boot();
  try {
    await sleep(50);
    assert.strictEqual(doc.querySelectorAll('#cleanup-groups .ui-row[data-id]').length, 3);
    assert.strictEqual(doc.querySelectorAll('#cleanup-groups .ui-switch[aria-checked="true"]').length, 0, 'nothing pre-selected');
    assert.strictEqual(doc.getElementById('cleanup-trash-btn').disabled, true);
    assert.ok(/keeping "Original"/.test(doc.querySelector('[data-id="d1"]').textContent), 'a duplicate names the copy that stays');
  } finally { dom.window.close(); }
});

test('Move to Trash: the confirm names count + size; Cancel and Esc send nothing; OK sends only DELETE /api/videos/<id> for the ticked ids', async () => {
  const { dom, w, calls, doc } = boot();
  try {
    await sleep(50);
    const btn = doc.getElementById('cleanup-trash-btn');
    tick(doc, w, 'w1'); tick(doc, w, 'l1');
    assert.strictEqual(btn.disabled, false);
    assert.ok(/2 items - 4\.9 KB/.test(doc.getElementById('cleanup-summary').textContent), doc.getElementById('cleanup-summary').textContent);
    click(w, btn);
    await sleep(40);
    let dlg = confirmOpen(doc);
    assert.ok(dlg, 'the confirm opened');
    assert.ok(/Move 2 items \(4\.9 KB\) to Trash\?/.test(dlg.textContent));
    assert.strictEqual(deletes(calls).length, 0, 'nothing sent before the answer');
    click(w, dlg.querySelector('.ui-confirm__actions .ui-btn--secondary'));
    await sleep(400);
    assert.strictEqual(deletes(calls).length, 0, 'Cancel sent nothing');
    click(w, btn);
    await sleep(40);
    w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await sleep(400);
    assert.strictEqual(deletes(calls).length, 0, 'Esc sent nothing');
    click(w, btn);
    await sleep(40);
    dlg = confirmOpen(doc);
    click(w, dlg.querySelector('.ui-confirm__actions .ui-btn--primary'));
    await sleep(150);
    assert.deepStrictEqual(deletes(calls).map((c) => c.url), ['/api/videos/w1', '/api/videos/l1']);
    for (const c of deletes(calls)) assert.strictEqual(c.body, undefined, 'no body: ids in the path, never criteria');
    assert.strictEqual(doc.querySelector('[data-id="w1"]'), null, 'a moved row leaves');
    assert.ok(doc.querySelector('[data-id="d1"]'), 'an unticked row stays');
  } finally { dom.window.close(); }
});

test('a shortlist that changed under the user deletes NOTHING (the ticked id dropped off the fresh list)', async () => {
  const { dom, w, calls, doc } = boot({ fresh: () => Object.assign(SHORTLIST(), { largest: [] }) });
  try {
    await sleep(50);
    tick(doc, w, 'w1'); tick(doc, w, 'l1');
    click(w, doc.getElementById('cleanup-trash-btn'));
    await sleep(40);
    click(w, confirmOpen(doc).querySelector('.ui-confirm__actions .ui-btn--primary'));
    await sleep(150);
    assert.strictEqual(deletes(calls).length, 0, 'not even the still-valid id was sent');
    assert.strictEqual(doc.querySelector('[data-id="l1"]'), null, 'the list re-rendered from the fresh answer');
  } finally { dom.window.close(); }
});

test('a duplicate whose kept copy changed under the user deletes NOTHING (same reason and keeper are re-checked)', async () => {
  const { dom, w, calls, doc } = boot({ fresh: () => Object.assign(SHORTLIST(), { duplicates: [item('d1', 500, { keepId: 'k2', keepTitle: 'Other' })] }) });
  try {
    await sleep(50);
    tick(doc, w, 'd1');
    click(w, doc.getElementById('cleanup-trash-btn'));
    await sleep(40);
    click(w, confirmOpen(doc).querySelector('.ui-confirm__actions .ui-btn--primary'));
    await sleep(150);
    assert.strictEqual(deletes(calls).length, 0, 'd1 is still listed, but for a different keeper: not sent');
  } finally { dom.window.close(); }
});

test('a double tap on Move to Trash opens ONE confirm', async () => {
  const { dom, w, doc } = boot();
  try {
    await sleep(50);
    tick(doc, w, 'w1');
    const btn = doc.getElementById('cleanup-trash-btn');
    click(w, btn); click(w, btn);
    await sleep(60);
    assert.strictEqual(doc.querySelectorAll('.ui-sheet--dialog').length, 1);
  } finally { dom.window.close(); }
});

test('helpers: byte labels, days choices, still-suggested, the delete runner stops on 403', async () => {
  assert.strictEqual(helpers.cleanupFormatBytes(0), '0 B');
  assert.strictEqual(helpers.cleanupFormatBytes(1536), '1.5 KB');
  assert.strictEqual(helpers.cleanupNormalizeDays('90'), 90);
  assert.strictEqual(helpers.cleanupNormalizeDays('45'), 30);
  assert.strictEqual(helpers.cleanupNormalizeDays(null), 30);
  const s = helpers.cleanupStillSuggested(['w1', 'gone'], SHORTLIST());
  assert.deepStrictEqual(s, { keep: ['w1'], dropped: 1 });
  const moved = helpers.cleanupStillSuggested(['d1'], { duplicates: [{ id: 'd1', reason: 'r', keepId: 'k2' }] },
    { d1: { id: 'd1', reason: 'r', keepId: 'k1' } });
  assert.deepStrictEqual(moved, { keep: [], dropped: 1 }, 'a changed keeper is a different decision');
  const urls = [];
  await helpers.cleanupRunDeletes(['a/b?c'], (url) => { urls.push(url); return Promise.resolve({ ok: true, status: 200 }); });
  assert.deepStrictEqual(urls, ['/api/videos/a%2Fb%3Fc'], 'ids are encoded, never spliced into the path');
  const seen = [];
  const statuses = { a: 200, b: 404, c: 403, d: 200 };
  const res = await helpers.cleanupRunDeletes(['a', 'b', 'c', 'd'], (url) => {
    const id = url.split('/').pop(); seen.push(id);
    return Promise.resolve({ ok: statuses[id] === 200, status: statuses[id] });
  });
  assert.deepStrictEqual(res, { done: ['a'], gone: ['b'], failed: ['c'], stopped: true });
  assert.deepStrictEqual(seen, ['a', 'b', 'c'], 'nothing after the 403 was attempted');
});

// ---- v1.412: clean a section, the bar that stays, the section index ---------------------------------------

test('Select all selects only that section, shows the partial state, and a second tap clears it', async () => {
  const { dom, w, doc } = boot({ shortlist: BIG });
  try {
    await sleep(50);
    click(w, selAll(doc, 'watched'));
    assert.deepStrictEqual(checked(doc), ['w1', 'w2', 'w3'], 'only the watched rows');
    assert.strictEqual(sec(doc, 'watched').getAttribute('data-select'), 'all');
    assert.strictEqual(selAll(doc, 'watched').getAttribute('aria-pressed'), 'true');
    assert.strictEqual(sec(doc, 'largest').getAttribute('data-select'), 'none');
    tick(doc, w, 'w2'); // untick one: partial
    assert.strictEqual(sec(doc, 'watched').getAttribute('data-select'), 'partial');
    assert.strictEqual(selAll(doc, 'watched').getAttribute('aria-pressed'), 'false', 'partial offers Select all again');
    assert.ok(/2 of 3 selected/.test(sec(doc, 'watched').querySelector('.cleanup-group-count').textContent));
    click(w, selAll(doc, 'watched'));
    assert.deepStrictEqual(checked(doc), ['w1', 'w2', 'w3'], 'from partial it selects the rest');
    click(w, selAll(doc, 'watched'));
    assert.deepStrictEqual(checked(doc), [], 'a second tap on a full section clears it');
    assert.strictEqual(sec(doc, 'watched').getAttribute('data-select'), 'none');
    assert.strictEqual(secTrash(doc, 'watched').disabled, true, 'nothing selected: the section Trash is off');
  } finally { dom.window.close(); }
});

test('a section\'s Move these to Trash confirms ONCE with that section\'s count and size; Cancel and Esc send nothing; OK sends only its ids', async () => {
  const { dom, w, calls, doc } = boot({ shortlist: BIG });
  try {
    await sleep(50);
    click(w, selAll(doc, 'largest'));
    tick(doc, w, 'w1'); // a selection in ANOTHER section must not ride along
    click(w, secTrash(doc, 'largest'));
    click(w, secTrash(doc, 'largest')); // a double tap asks once
    await sleep(40);
    assert.strictEqual(doc.querySelectorAll('.ui-sheet--dialog').length, 1, 'one confirm');
    let dlg = confirmOpen(doc);
    assert.ok(/Move 2 items \(9\.8 KB\) to Trash\?/.test(dlg.textContent), dlg.textContent);
    assert.strictEqual(deletes(calls).length, 0, 'nothing sent before the answer');
    click(w, dlg.querySelector('.ui-confirm__actions .ui-btn--secondary'));
    await sleep(400);
    assert.strictEqual(deletes(calls).length, 0, 'Cancel sent nothing');
    click(w, secTrash(doc, 'largest'));
    await sleep(40);
    w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await sleep(400);
    assert.strictEqual(deletes(calls).length, 0, 'Esc sent nothing');
    click(w, secTrash(doc, 'largest'));
    await sleep(40);
    dlg = confirmOpen(doc);
    click(w, dlg.querySelector('.ui-confirm__actions .ui-btn--primary'));
    await sleep(150);
    assert.deepStrictEqual(deletes(calls).map((c) => c.url), ['/api/videos/l1', '/api/videos/l2'], 'only that section\'s ids, one DELETE each, in order');
    for (const c of deletes(calls)) assert.strictEqual(c.body, undefined, 'no body: ids in the path, never criteria');
    assert.strictEqual(calls.filter((c) => c.method !== 'GET' && c.method !== 'DELETE').length, 0, 'no other verb');
    assert.strictEqual(sec(doc, 'largest'), null, 'the emptied section leaves');
    assert.deepStrictEqual(checked(doc), ['w1'], 'the other section\'s tick stays');
    assert.strictEqual(doc.getElementById('cleanup-summary').textContent, '1 item - 1000 B');
    assert.deepStrictEqual(Array.from(doc.querySelectorAll('#cleanup-index [data-target]')).map((b) => b.getAttribute('data-target')), ['watched', 'duplicates'], 'the index drops the emptied section');
  } finally { dom.window.close(); }
});

test('a section Trash on a shortlist that changed deletes NOTHING, for a dropped id and for a changed keeper', async () => {
  const dropped = boot({ shortlist: BIG, fresh: () => Object.assign(BIG(), { largest: [BIG().largest[0]] }) });
  try {
    await sleep(50);
    click(dropped.w, selAll(dropped.doc, 'largest'));
    click(dropped.w, secTrash(dropped.doc, 'largest'));
    await sleep(40);
    click(dropped.w, confirmOpen(dropped.doc).querySelector('.ui-confirm__actions .ui-btn--primary'));
    await sleep(150);
    assert.strictEqual(deletes(dropped.calls).length, 0, 'l2 dropped off: not even l1 was sent');
  } finally { dropped.dom.window.close(); }
  const moved = boot({ shortlist: BIG, fresh: () => Object.assign(BIG(), { duplicates: [item('d1', 500, { keepId: 'k9' }), item('d2', 700, { keepId: 'k1' })] }) });
  try {
    await sleep(50);
    click(moved.w, selAll(moved.doc, 'duplicates'));
    click(moved.w, secTrash(moved.doc, 'duplicates'));
    await sleep(40);
    click(moved.w, confirmOpen(moved.doc).querySelector('.ui-confirm__actions .ui-btn--primary'));
    await sleep(150);
    assert.strictEqual(deletes(moved.calls).length, 0, 'd1\'s keeper changed: nothing sent');
  } finally { moved.dom.window.close(); }
});

test('Select all never selects a keeper, and a keeper ticked by hand is still never sent', async () => {
  // a keeper that (wrongly) appears in a list: the server never does this, so the client holds the line too
  const list = () => Object.assign(BIG(), { watched: [item('w1', 1000), item('k1', 9000)] });
  const { dom, w, calls, doc } = boot({ shortlist: list });
  try {
    await sleep(50);
    click(w, selAll(doc, 'watched'));
    assert.deepStrictEqual(checked(doc), ['w1'], 'k1 is the keeper of d1 and d2: not selected');
    tick(doc, w, 'k1'); // by hand
    click(w, doc.getElementById('cleanup-trash-btn'));
    await sleep(40);
    click(w, confirmOpen(doc).querySelector('.ui-confirm__actions .ui-btn--primary'));
    await sleep(150);
    assert.deepStrictEqual(deletes(calls).map((c) => c.url), ['/api/videos/w1'], 'the keeper was never sent');
  } finally { dom.window.close(); }
});

test('Select all over a REAL suggestion set never selects a keeper in any section', async () => {
  const { computeSuggestions } = require('../../lib/cleanup/suggest');
  const DAY = 86400000;
  const NOW = Date.UTC(2026, 8, 29);
  const mk = (id, over) => Object.assign({ id, title: 'T ' + id, filePath: `/lib/${id}/x.mp4`, size: 100, duration: 100, addedAt: NOW - 90 * DAY, type: 'video' }, over || {});
  const metadata = {
    a: mk('a', { youtubeId: 'AAAAAAAAAAA', addedAt: NOW - 200 * DAY }),
    b: mk('b', { youtubeId: 'AAAAAAAAAAA', addedAt: NOW - 100 * DAY }),
    c: mk('c', { youtubeId: 'AAAAAAAAAAA', addedAt: NOW - 50 * DAY }),
    big: mk('big', { size: 9000 }),
  };
  const real = () => JSON.parse(JSON.stringify(computeSuggestions({
    metadata, days: 30, nowMs: NOW, viewerId: 'u1', users: [{ userId: 'u1', progress: {}, watched: { a: new Date(NOW - 100 * DAY).toISOString() }, liked: [] }],
  })));
  assert.ok(real().duplicates.length >= 2 && real().duplicates.every((d) => d.keepId === 'a'), 'the fixture has a keeper');
  const { dom, w, doc } = boot({ shortlist: real });
  try {
    await sleep(50);
    for (const g of doc.querySelectorAll('.cleanup-group')) click(w, g.querySelector('.cleanup-group-all'));
    const picked = checked(doc);
    assert.ok(picked.length >= 2);
    assert.ok(!picked.includes('a'), 'the keeper is never selected');
  } finally { dom.window.close(); }
});

test('the bar tracks the selection: hidden at zero, then the count and size, then hidden again', async () => {
  const { dom, w, doc } = boot({ shortlist: BIG });
  try {
    await sleep(50);
    const bar = doc.getElementById('cleanup-bar');
    const html = doc.documentElement;
    assert.strictEqual(bar.hidden, true, 'nothing selected: the bar is hidden');
    assert.strictEqual(doc.getElementById('cleanup-groups').classList.contains('has-bar'), false);
    tick(doc, w, 'w1');
    assert.strictEqual(bar.hidden, false);
    assert.strictEqual(doc.getElementById('cleanup-summary').textContent, '1 item - 1000 B');
    assert.ok(doc.getElementById('cleanup-groups').classList.contains('has-bar'), 'the list leaves clearance for the bar');
    click(w, selAll(doc, 'largest'));
    assert.strictEqual(doc.getElementById('cleanup-summary').textContent, '3 items - 10.7 KB', 'across sections: 1000 + 4000 + 6000');
    assert.strictEqual(doc.getElementById('cleanup-trash-btn').disabled, false);
    click(w, selAll(doc, 'largest'));
    tick(doc, w, 'w1');
    assert.strictEqual(bar.hidden, true, 'cleared: hidden again');
    assert.strictEqual(html.classList.contains('has-select-bar'), false);
    assert.strictEqual(doc.getElementById('cleanup-trash-btn').disabled, true);
  } finally { dom.window.close(); }
});

test('the index lists only the non-empty sections with correct totals, and a tap scrolls that section into view', async () => {
  const { dom, w, doc, scrolled } = boot({ shortlist: BIG });
  try {
    await sleep(50);
    const idx = doc.getElementById('cleanup-index');
    assert.strictEqual(idx.hidden, false);
    const labels = Array.from(idx.querySelectorAll('.ui-btn')).map((b) => b.textContent);
    assert.deepStrictEqual(labels, ['Watched 3 - 5.9 KB', 'Duplicates 2 - 1.2 KB', 'Biggest 2 - 9.8 KB'], 'Unopened is empty so it is not listed');
    click(w, idx.querySelector('[data-target="duplicates"]'));
    assert.deepStrictEqual(scrolled.map((s) => s.group), ['duplicates']);
    assert.strictEqual(scrolled[0].opts.block, 'start');
  } finally { dom.window.close(); }
  const one = boot({ shortlist: () => ({ days: 30, watched: [], stale_subscriptions: [], duplicates: [], largest: [item('l1', 10)] }) });
  try {
    await sleep(50);
    assert.strictEqual(one.doc.getElementById('cleanup-index').hidden, true, 'one section needs no index');
  } finally { one.dom.window.close(); }
});

test('source lock: the one DELETE is inside cleanupRunDeletes, reached only from moveToTrash after a confirm that resolved exactly true', () => {
  const code = SRC.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/.*$/gm, '$1');
  assert.strictEqual((code.match(/method: 'DELETE'/g) || []).length, 1, 'one DELETE call site');
  const runner = code.slice(code.indexOf('function cleanupRunDeletes('), code.indexOf('function cleanupWhenLabel('));
  assert.match(runner, /method: 'DELETE'/, 'and it is in the runner');
  assert.strictEqual((code.match(/cleanupRunDeletes\(/g) || []).length, 2, 'the definition + the one call');
  const mv = code.slice(code.indexOf('function moveToTrash('), code.indexOf('if (daysEl && u.segmented)'));
  assert.match(mv, /u\.confirm\(\{[\s\S]*?\}\)\.then\(function \(ok\) \{\s*if \(ok !== true \|\| signal\.aborted\) \{ busy = false; refreshChrome\(\); return; \}[\s\S]*?cleanupStillSuggested\([\s\S]*?cleanupRunDeletes\(/, 'confirm === true, then the fresh shortlist check, then the runner');
  assert.match(mv, /!\(id in keepers\)/, 'a keeper is dropped before the confirm');
  // the callers of moveToTrash: the bar's button and a section's own button, nothing else
  assert.strictEqual((code.match(/moveToTrash\(/g) || []).length, 3, 'the definition + the bar + the section');
  assert.match(code, /trashBtn\.addEventListener\('click', function \(\) \{ moveToTrash\(Array\.from\(selected\)\); \}/);
  assert.match(code, /trash\.addEventListener\('click', function \(\) \{ moveToTrash\(selectedInSection\(g\.key\)\); \}/);
  assert.ok(!/fetch\([^)]*DELETE|XMLHttpRequest|sendBeacon/.test(code), 'no other transport');
  // and the server never grows a delete route for the shortlist
  const routes = fs.readFileSync(path.join(ROOT, 'lib', 'cleanup', 'routes.js'), 'utf8');
  assert.ok(!/app\.(delete|post|put|patch)\(/.test(routes), 'routes.js registers no mutating route');
});
