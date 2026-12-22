'use strict';

// reader-inset-probe - v1.415.2 W1/W2/W3. Boots this tree on a scratch DATA_DIR with one seeded book and opens it in /read on a
// phone shape with a CDP safe-area inset (iPhone 15 Pro: top 59, bottom 34). Records the reader top bar against the inset, the
// document's scroll extent, whether a real touch drag moves scrollY, the overscroll-behavior on html/body, and (after) Home's scroll.
//   node scripts/reader-inset-probe.js [FT_ROOT=<tree>]
// Cases: 393x852 portrait, 852x393 sideways (is-phone, inset 0), desktop 1440x900 (no inset, must be unchanged).

const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = process.env.FT_ROOT ? path.resolve(process.env.FT_ROOT) : path.join(__dirname, '..');
const DEBUG_PORT = 9333 + Math.floor(Math.random() * 400);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findChrome() {
  if (process.env.CHROME) return process.env.CHROME;
  const base = path.join(os.homedir(), '.cache', 'ms-playwright');
  if (!fs.existsSync(base)) return null;
  const dirs = fs.readdirSync(base).filter((d) => /^chromium-\d+$/.test(d)).sort();
  for (const d of dirs.reverse()) {
    const bin = path.join(base, d, 'chrome-linux64', 'chrome');
    if (fs.existsSync(bin)) return bin;
  }
  return null;
}


const CASES = [
  { name: 'phone 393x852 inset59', w: 393, h: 852, mobile: true, phone: true, inset: { top: 59, bottom: 34, left: 0, right: 0 } },
  { name: 'phone 393x852 narrow-class only inset59', w: 393, h: 852, mobile: true, phone: false, inset: { top: 59, bottom: 34, left: 0, right: 0 } },
  { name: 'phone sideways 852x393 inset0', w: 852, h: 393, mobile: true, phone: true, inset: { top: 0, bottom: 21, left: 59, right: 59 } },
  { name: 'desktop 1440x900', w: 1440, h: 900, mobile: false, phone: false, inset: null },
];

const MEASURE = `(function () {
  var r = function (el) { if (!el) return null; var b = el.getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height), bottom: Math.round(b.bottom) }; };
  var de = document.documentElement;
  var probe = document.createElement('div'); probe.style.cssText = 'position:absolute;visibility:hidden;height:env(safe-area-inset-top, 0px)'; document.body.appendChild(probe);
  var inset = probe.getBoundingClientRect().height; probe.remove();
  var chassis = document.getElementById('reader-chassis');
  var nav = document.getElementById('bottom-nav');
  return JSON.stringify({
    path: location.pathname, immersive: de.classList.contains('reader-immersive'), inset: inset,
    topbar: r(document.querySelector('.reader-topbar')), chassis: r(chassis), bottombar: r(document.querySelector('.reader-bottombar')),
    nav: nav ? r(nav) : null, navDisplay: nav ? getComputedStyle(nav).display : null,
    readerH: chassis ? chassis.style.getPropertyValue('--reader-h') : null,
    innerHeight: innerHeight, scrollExtent: de.scrollHeight - innerHeight, bodyExtent: document.body.scrollHeight - innerHeight, scrollY: scrollY,
    htmlOverflow: getComputedStyle(de).overflowY, bodyOverflow: getComputedStyle(document.body).overflowY,
    htmlOverscroll: getComputedStyle(de).overscrollBehaviorY, bodyOverscroll: getComputedStyle(document.body).overscrollBehaviorY
  });
})()`;

async function main() {
  const chromeBin = findChrome();
  if (!chromeBin) throw new Error('no Chromium found (set CHROME=<binary>)');
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-reader-inset-'));
  const s = require(path.join(ROOT, 'server'));
  const { app, __mintTestSession, getMediaId } = s;
  const server = await new Promise((resolve) => { const sv = app.listen(0, '127.0.0.1', () => resolve(sv)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const { cookie } = __mintTestSession();
  const [cname, cvalue] = cookie.split(';')[0].split('=');
  const booksRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-reader-inset-books-'));
  const fp = path.join(booksRoot, 'Probe Book.pdf');
  fs.writeFileSync(fp, '%PDF-1.4');
  const id = getMediaId(fp);
  s.booksDb.replaceAll({ folders: [booksRoot], items: { [id]: { id, title: 'Probe Book', author: 'Probe', format: 'pdf', filePath: fp,
    folderName: path.basename(booksRoot), rootFolder: booksRoot, size: 8, addedAt: Date.now(), hasCover: false, pageCount: 10 } }, progress: {}, pins: [], settings: {}, audio: {} });

  let chrome = null;
  const killChrome = () => { try { if (chrome) chrome.kill('SIGKILL'); } catch (_) { /* gone */ } chrome = null; };
  process.on('exit', () => { killChrome(); server.close(); });
  async function launch() {
    killChrome();
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-reader-inset-chrome-'));
    chrome = spawn(chromeBin, [
      '--headless=new', `--remote-debugging-port=${DEBUG_PORT}`, `--user-data-dir=${profile}`, '--no-sandbox', '--disable-dev-shm-usage',
      '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--hide-scrollbars', 'about:blank',
    ], { stdio: 'ignore' });
    let list = null;
    for (let i = 0; i < 60 && !list; i++) {
      await sleep(250);
      try { const l = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json`)).json(); if (l.find((t) => t.type === 'page')) list = l; } catch (_) { /* not up */ }
    }
    if (!list) throw new Error('Chromium never exposed its debug endpoint');
    const ws = new WebSocket(list.find((t) => t.type === 'page').webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    let mid = 0; const pending = new Map();
    ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
    const send = (method, params) => new Promise((resolve, reject) => {
      const i = ++mid;
      const t = setTimeout(() => { pending.delete(i); reject(new Error(`CDP timeout: ${method}`)); }, 60000);
      pending.set(i, (m) => { clearTimeout(t); if (m.error) reject(new Error(`${method}: ${m.error.message}`)); else resolve(m.result); });
      ws.send(JSON.stringify({ id: i, method, params: params || {} }));
    });
    return { ws, send };
  }

  const results = [];
  for (const c of CASES) {
    const cdp = await launch();
    const { send } = cdp;
    const ev = async (expression) => { const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error('evaluate: ' + JSON.stringify(r.exceptionDetails)); return r.result.value; };
    const waitFor = async (expression, label) => { const end = Date.now() + 20000; while (Date.now() < end) { try { if (await ev(expression)) return true; } catch (_) { /* navigating */ } await sleep(100); } console.error('WARNING [' + c.name + ']: timed out waiting for ' + label); return false; };
    await send('Page.enable');
    await send('Network.enable');
    await send('Network.setCookie', { name: cname, value: cvalue, url: base });
    await send('Emulation.setDeviceMetricsOverride', { width: c.w, height: c.h, deviceScaleFactor: c.mobile ? 3 : 1, mobile: c.mobile });
    if (c.mobile) await send('Emulation.setTouchEmulationEnabled', { enabled: true });
    if (c.inset) await send('Emulation.setSafeAreaInsetsOverride', { insets: c.inset });
    if (c.phone) await send('Page.addScriptToEvaluateOnNewDocument', { source: "document.documentElement.classList.add('is-phone')" });
    await send('Page.navigate', { url: base + '/read.html?b=' + encodeURIComponent(id) });
    await waitFor("!!document.getElementById('reader-chassis')", 'reader');
    await sleep(1500);
    const m = JSON.parse(await ev(MEASURE));
    // a real touch drag (finger moves up 300px, then down 300px) from the middle of the screen; does the document move?
    let dragY = null;
    if (c.mobile) {
      for (const dy of [-300, 300]) {
        await send('Input.synthesizeScrollGesture', { x: Math.round(c.w / 2), y: Math.round(c.h / 2), yDistance: dy, gestureSourceType: 'touch', speed: 800 });
        await sleep(400);
      }
      dragY = await ev('scrollY');
      // force the document to scroll programmatically too (what a bounce / overflow would allow)
    }
    const scrolled = await ev('(function () { window.scrollTo(0, 500); return scrollY; })()');
    // nav-away: go to Home via the SPA (history back is a full load here, so use the router link) and measure Home's scroll extent
    await send('Page.navigate', { url: base + '/' });
    await waitFor("!!document.querySelector('.main-content')", 'home');
    await sleep(1000);
    const home = await ev("(function () { var de = document.documentElement; window.scrollTo(0, 400); return JSON.stringify({ immersive: de.classList.contains('reader-immersive'), scrollHeightMinusInner: de.scrollHeight - innerHeight, scrollYAfterScrollTo400: scrollY, htmlOverflow: getComputedStyle(de).overflowY, bodyOverflow: getComputedStyle(document.body).overflowY, osb: getComputedStyle(de).overscrollBehaviorY }); })()");
    results.push({ case: c.name, reader: m, dragScrollY: dragY, scrollToResult: scrolled, home: JSON.parse(home) });
    cdp.ws.close();
  }
  console.log(JSON.stringify(results, null, 2));
  killChrome();
}

main().then(() => process.exit(0), (err) => { console.error(err && err.stack ? err.stack : err); process.exit(1); });
