'use strict';

// v1.413.0: the EXPLICIT exemption list for the every-shell census tests (the "census pattern": a test enumerates public/*.html and holds
// each page to a convention). public/offline-view.html is a first-class shell: it satisfies every census convention except the ones below,
// each with its reason. A new exemption is a new line here, with a reason, reviewed; never a bumped count or a skipped file in a test.
const EXEMPT = {
  'offline-view.html': {
    // The sprite is injected by the first inline <script> in <body> on every other shell. The derived offline page carries NO inline script at
    // all (its CSP is script-src 'self', so one would be blocked, structurally); the sprite is injected by the lifted
    // public/js/offline-inline/index-3.js (not offline-boot.js). The census test looks for the inline form, so this one rule stays exempt.
    'icons-inline-inject': 'derived page has no inline scripts (CSP script-src self); the lifted public/js/offline-inline/index-3.js (not offline-boot.js) injects the sprite',
    // The dock census pins the 9 shells of the online app; the offline page carries its own #fs-stage and is checked by
    // test/unit/offline-bundle.test.js (a dedicated assertion) instead of widening the online count.
    // The boot error recorder is an inline ES5 script, first in <head>, on every other shell. The offline page cannot carry an inline script
    // (CSP), so the SAME bytes are lifted to js/offline-inline/index-1.js and loaded as the first head script; boot-error-recorder.test.js
    // checks that lifted form for this page (same body as the reference, first in head, exactly once) instead of the inline one.
    'boot-recorder-inline': 'derived page has no inline scripts (CSP); the recorder is the lifted file, checked as such',
    // The pre-paint header / nav reserves are inline scripts behind a comment marker on every other shell. Derivation lifts the scripts to
    // files (same position, same bytes) and drops comments, so the marker form cannot exist; app-look-l2.test.js checks the lifted bodies.
    'chrome-reserve-inline': 'derived page has no inline scripts or comments; the reserves are lifted files, checked as such',
    // remote.js is the PC Listen-Control channel (a server stream). The offline page has no server and no network (connect-src none), so
    // the channel cannot exist there; remote-shell-inclusion.test.js asserts the page does NOT load it.
    'remote-js': 'server-only script, dropped on the offline page by design (DROPPED in build-offline-shell.js)',
    // prefs-sync.js mirrors synced prefs to the server and adopts newer server rows; its "load before common.js" floor protects that mirror.
    // Offline there is no server: offline-boot.js (first script) writes the app's mirrored prefs from FileTubeHost.offlinePrefs into
    // localStorage before common.js reads them, and nothing is posted anywhere. prefs-sync-client.test.js asserts the page does NOT load it.
    'prefs-sync': 'server-only script, dropped on the offline page by design; offline-boot.js writes offlinePrefs instead',
    'fs-stage-census': 'counted separately: offline-bundle.test.js asserts #fs-stage once, outside #view-root',
  },
};

function exempt(file, rule) {
  const base = String(file).split('/').pop();
  return !!(EXEMPT[base] && EXEMPT[base][rule]);
}

module.exports = { EXEMPT, exempt };
