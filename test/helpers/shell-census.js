'use strict';

// v1.413.0: the EXPLICIT exemption list for the every-shell census tests (the "census pattern": a test enumerates public/*.html and holds
// each page to a convention). public/offline-view.html is a first-class shell: it satisfies every census convention except the ones below,
// each with its reason. A new exemption is a new line here, with a reason, reviewed; never a bumped count or a skipped file in a test.
const EXEMPT = {
  'offline-view.html': {
    // The sprite is injected by the first inline <script> in <body> on every other shell. The offline page's CSP is script-src 'self'
    // (an inline script is blocked, structurally, so a tampered bundle cannot run one), so public/js/offline-boot.js injects it instead.
    'icons-inline-inject': 'CSP script-src self forbids the inline FTIcons.inject() script; offline-boot.js injects at DOMContentLoaded',
    // The dock census pins the 9 shells of the online app; the offline page carries its own #fs-stage and is checked by
    // test/unit/offline-bundle.test.js (a dedicated assertion) instead of widening the online count.
    'fs-stage-census': 'counted separately: offline-bundle.test.js asserts #fs-stage once, outside #view-root',
  },
};

function exempt(file, rule) {
  const base = String(file).split('/').pop();
  return !!(EXEMPT[base] && EXEMPT[base][rule]);
}

module.exports = { EXEMPT, exempt };
