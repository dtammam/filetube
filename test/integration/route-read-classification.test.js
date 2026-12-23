'use strict';

// [INTEGRATION] v1.128 Wave B (S5) - the READ-surface completeness net, the
// sibling of route-write-classification. Wave B's census (S1) found 11 read
// routes leaking hidden titles/paths/counts to a restricted member. This net
// makes the census un-rottable: it enumerates EVERY live GET route from the
// Express table and fails if any is unclassified - so a NEW read surface
// cannot ship without a human deciding whether it exposes per-content data.
// It classifies (it does not, and cannot soundly, mechanically verify the
// filtering - the write net's #151 lesson); the behavioral proof that the
// GATED routes actually filter lives in the rbac-*-surfaces / rbac-queue /
// rbac-config / rbac-report suites. The 11 fixed leaks are regression-pinned
// GATED below. ytdlp + podcasts enabled so the full set registers.

const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'filetube-route-read-'));
process.env.FILETUBE_YTDLP_ENABLED = 'true';
process.env.FILETUBE_YTDLP_POLL_MINUTES = '0';
process.env.FILETUBE_YTDLP_DOWNLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'filetube-route-read-dl-'));

const { test } = require('node:test');
const assert = require('node:assert');
const { app } = require('../../server');

// Category meaning:
//   GATED     - applies the canonical visibility decision to content output
//               (list filter, single-item 404, or byte-serve 404); a restricted
//               member cannot learn a hidden title/path/count through it. All
//               11 Wave B fixes land here.
//   OWN_STATE - returns ONLY the caller's own per-user rows (progress, liked
//               ids, pins, search history, resume, me); no library content.
//   NO_CONTENT- body carries nothing library-content-derived (config toggles,
//               scan-state booleans, aggregate disk size, static assets/pages,
//               keys, avatar/logo bytes, the shared channel-registry names).
//   ADMIN     - requireAdmin-gated.
//   TRACKED   - a KNOWN, disclosed residual (aggregate count-oracle, general
//               root path, or shared-registry job-log title) deferred with a
//               tracker row; NOT a silent leak.
const READ = {
  '*': 'NO_CONTENT',
  '/albumart/:id': 'GATED',
  '/api/admin/backup': 'ADMIN',
  '/api/attribution-targets': 'GATED',
  '/api/auth/me': 'OWN_STATE',
  '/api/books': 'GATED',
  '/api/books/:id': 'GATED',
  '/api/books/:id/excerpt': 'GATED', // v1.379.0 Feed: the book card's plain text; bookVisibleTo -> neutral 404, proven in feed-progress.test.js
  '/api/feed': 'GATED', // v1.379.0 Feed W2: cards built from the viewer's VISIBLE items only (every kind's own gate); zero hidden items over 500 cards proven in feed-api.test.js
  '/api/feed/start-over/place': 'GATED', // v1.383.0 Feed reels K7 c: the caller's own stored place in ONE item, behind the kind's visibility gate (a hidden or missing item one neutral 404) - proven in feed-reels-books.test.js ("K7 c")
  '/api/feed/hidden': 'GATED', // v1.382.0 Feed D11: the caller's hidden rows, each re-checked through its kind's visibility gate (a since-hidden item is skipped) - proven in feed-api.test.js (\"v1.382.0 D11 access\")
  '/api/feed/sessions/week': 'OWN_STATE', // v1.379.0 Feed W2: the caller's own session count and time this week; no library content
  '/api/books/:id/tts/:spineIndex/status': 'NO_CONTENT',
  '/api/books/config': 'GATED',
  '/api/books/folders': 'GATED',
  '/api/books/pins': 'OWN_STATE',
  '/api/books/scan-status': 'NO_CONTENT',
  '/api/books/tts/config': 'NO_CONTENT',
  '/api/cache/size': 'NO_CONTENT',
  '/api/host-info': 'NO_CONTENT', // v1.384.0: public; app name, version and bridge range only (the iOS app's pre-load check)
  '/api/channels': 'GATED',
  '/api/config': 'GATED',
  '/api/duplicates': 'GATED',
  '/api/cleanup/suggestions': 'GATED', // v1.342: the Clean up shortlist (modify-library first, then visibility-scoped)
  '/api/duplicates.csv': 'GATED',
  '/api/critters': 'NO_CONTENT', // v1.166: decorative critter-folder listing (asset filenames only, no library/user data)
  '/api/critters/archive': 'ADMIN', // v1.171 (QA S1): requireAdmin-gated zip of the decorative asset pool; behavioral member-403 probe in critter-admin-gate.test.js
  // Perf-diagnostics suite (Settings > Experimental, requireAdmin + feature
  // gate): synthetic probes and diagnostic run data, NO library/user content.
  // 404 when the feature is off, requireAdmin when on - never content-serving.
  '/api/diag/blob': 'ADMIN',
  '/api/diag/payload': 'ADMIN',
  '/api/diag/ping': 'ADMIN',
  '/api/diag/runs': 'ADMIN',
  '/api/diag/runs/:id': 'ADMIN',
  '/api/feed-hidden': 'GATED',
  '/api/folders/music-flag': 'GATED', // Wave G: per-folder "show in Music" state, scoped to the user's VISIBLE audio (mediaVisibleTo)
  '/api/handoff': 'GATED',
  '/api/remote/poll': 'GATED', // v1.348 Listen Control: the caller's own devices; a now-playing title resolves through trackVisibleTo
  '/api/remote/stream': 'GATED', // v1.348: the SSE stream; every title it carries resolves through the viewer's own visibility
  '/api/remote/targets': 'GATED', // v1.348: the caller's own live targets, titles visibility-resolved
  '/api/history': 'GATED',
  '/api/home': 'GATED',
  '/api/liked': 'GATED',
  '/api/watch-later': 'GATED', // v1.343: the caller's own list, filtered through mediaVisibleTo
  '/api/watch-later/ids': 'OWN_STATE', // v1.343: echoes only the caller's own stored ids
  '/api/library-items': 'GATED', // v1.159: visibility-scoped A/V list for the Stats table (titles/sizes)
  '/api/me/sticker': 'NO_CONTENT', // v1.238: the caller's OWN custom player-sticker image bytes (self-only serve; no library content, same class as avatar/logo bytes)
  '/api/search': 'GATED', // v1.205 Wave B: unified cross-content search - aggregates every provider, each routed through its per-kind *VisibleTo gate
  '/api/music': 'GATED',
  '/api/tv': 'GATED',
  '/api/tv/episode/:id': 'GATED', // v1.196: per-episode detail/status for the shared player; 404 on restricted
  '/api/tv/continue': 'GATED', // v1.196: the requester's in-progress episodes (visibility-filtered)
  '/api/tv/:showId': 'GATED',
  '/tvposter/:showId': 'GATED',
  '/tvepisode/:id': 'GATED',
  '/tvthumb/:id': 'GATED', // v1.198.1: per-episode art for the Up-next rail; restricted -> 404 like /tvepisode
  '/tvaudio/:id': 'GATED', // v1.197: the episode's extracted-audio sidecar; restricted -> 404 like /tvepisode
  '/api/music/:id': 'GATED',
  '/api/music/albums': 'GATED',
  '/api/music/artists': 'GATED',
  '/api/music/channels': 'GATED', // v1.211: the "Channels in Music" manager list - visibility-scoped (only channels with visible audio; count is the visible count)
  '/api/music/config': 'GATED',
  '/api/tv/config': 'GATED',
  '/api/music/liked': 'GATED',
  '/api/music/progress/:id': 'OWN_STATE',
  '/api/music/radio': 'GATED', // v1.368.0: a station's next batch, picked over visibleMusicList (the /api/music visible list); proven in music-radio-api.test.js
  '/api/music/stations': 'GATED', // v1.378.0: the viewer's stations, counts and art, all built over visibleMusicList (D9); proven in music-stations-api.test.js
  '/api/music/resume': 'OWN_STATE',
  '/api/prefs': 'OWN_STATE', // v1.265: the caller's own preference rows, nothing else

  '/api/music/scan-status': 'NO_CONTENT',
  '/api/tv/scan-status': 'NO_CONTENT',
  '/api/notifications': 'GATED',
  '/api/notifications/badge': 'OWN_STATE',
  '/api/podcasts/episodes': 'GATED',
  '/api/podcasts/episodes/:id': 'GATED',
  '/api/podcasts/health': 'TRACKED', // #152: total show+episode count-oracle
  '/api/podcasts/liked': 'OWN_STATE',
  '/api/podcasts/pins': 'OWN_STATE',
  '/api/podcasts/progress/:episodeId': 'OWN_STATE',
  '/api/podcasts/settings': 'TRACKED', // #152: the general podcasts root abs path
  '/api/podcasts/shows': 'GATED',
  '/api/podcasts/shows/:id/episodes': 'GATED',
  '/api/podcasts/status': 'TRACKED', // #152: activity map keyed by subId + "N/M" poll count = per-hidden-show count-oracle
  '/api/podcasts/subscriptions': 'GATED',
  '/api/progress/:id': 'OWN_STATE',
  '/api/push/key': 'NO_CONTENT',
  '/api/queue': 'GATED',
  '/api/scan-status': 'GATED',
  '/api/search-history': 'OWN_STATE',
  '/api/settings': 'NO_CONTENT',
  '/api/stats': 'GATED',
  '/api/storage-summary': 'GATED', // v1.158: visibility-scoped total bytes (same scoping as /api/stats)
  '/api/subscriptions': 'NO_CONTENT', // shared channel registry: names/avatars, not per-content
  '/api/subscriptions/failures': 'TRACKED', // #150: registry job-log titles
  '/api/subscriptions/health': 'NO_CONTENT',
  '/api/subscriptions/history': 'TRACKED', // #150: registry job-log titles
  '/api/subscriptions/pins': 'OWN_STATE',
  '/api/subscriptions/settings': 'NO_CONTENT',
  '/api/subscriptions/status': 'TRACKED', // #150: in-flight download title
  '/api/subtitles/:id': 'GATED',
  '/api/transcript/:id': 'GATED',
  '/api/trash': 'GATED',
  '/api/users': 'ADMIN',
  '/api/users/:id/avatar': 'NO_CONTENT',
  '/api/users/:id/restrictions': 'ADMIN',
  '/api/users/:id/devices': 'ADMIN', // v1.387.0 offline D1: a user's paired phones (name, platform, dates - never the token or its hash); requireAdmin; proven in device-tokens.test.js
  '/api/devices': 'OWN_STATE', // v1.387.0 offline D1: the caller's own paired phones (cookie only; a device token is 403); never the token or its hash; proven in device-tokens.test.js
  '/api/offline/bundle': 'NO_CONTENT', // v1.413.0 offline view: the manifest of static code files from public/ (no library or user data); device token ONLY; proven in offline-bundle.test.js
  '/api/offline/bundle/file/:sha256': 'NO_CONTENT', // v1.413.0: one of those files by its hash; same
  '/api/offline/manifest': 'GATED', // v1.387.0 offline D2: every item through its kind's visibility wrapper; a hidden or missing single item is a neutral 404, an album / season omits hidden members; proven in offline-manifest.test.js
  '/api/offline/file/:kind/:id': 'GATED', // v1.387.0 offline D3: the bytes the iOS rule picks, gated like the matching byte route (404 hidden); proven in offline-manifest.test.js
  '/api/videos': 'GATED',
  '/api/videos/:id': 'GATED',
  '/api/pages': 'OWN_STATE', // v1.395.0 Pages: the caller's OWN saved items (views, a list, full-text search scoped by user_id in SQL) - pages-api.test.js "isolation (P9)"
  '/api/pages/lists': 'OWN_STATE', // v1.395.0 Pages: the caller's own lists
  '/api/pages/lists/:id/items': 'OWN_STATE', // v1.395.0 Pages: one of the caller's own lists (another user's list is the neutral 404)
  '/api/pages/lists/:id/share': 'OWN_STATE', // v1.395.0 Pages: the Share with AI text of the caller's own list
  '/api/pages/:id': 'OWN_STATE', // v1.395.0 Pages: one of the caller's own items + its Reader HTML
  '/api/pages/:id/share': 'OWN_STATE', // v1.395.0 Pages: the Share with AI text of the caller's own item
  '/api/pages/:id/original': 'OWN_STATE', // v1.395.0 Pages: the caller's OWN saved page (another user's id is the neutral 404); no library content - pages-render.test.js
  '/api/pages/:id/assets/:name': 'OWN_STATE', // v1.395.0 Pages: one stored image/font of the caller's OWN saved page - pages-render.test.js
  '/api/videos/:id/comments': 'GATED', // v1.394.0: mediaVisibleTo FIRST (neutral 404), and a restricted account gets none (R2); comments-api.test.js
  '/api/videos/:id/chapter-snap': 'GATED', // Chapter Snap (2026-09-24): requireModifyLibrary + the single-item 404 (chapter-snap.test.js RBAC)
  '/api/ytdlp/playlist': 'GATED', // v1.370.0 W2: one page of a YouTube playlist for the picker; requireManageSubscriptions first-line; its only library-derived field (inLibrary) is computed over mediaVisiblePredicate(req) - a hidden folder's copy reads false (ytdlp-playlist-listing.test.js)
  '/api/ytdlp/oneshot-trace.txt': 'ADMIN', // v1.365.0: the one-off download trace file; requireAdmin first-line (fail-closed in lib/ytdlp/index.js)
  '/api/ytdlp/engine': 'ADMIN', // v1.146: downloader-engine status; requireAdmin first-line (fail-closed gate in lib/ytdlp/index.js)
  '/audio/:id': 'GATED',
  '/book/:id/file': 'GATED',
  '/book/:id/tts/:spineIndex': 'GATED',
  '/book/:id/tts/:spineIndex/blocks': 'GATED',
  '/book/:id/tts/:spineIndex/part/:work/:piece': 'GATED',
  '/api/books/:id/tts/:spineIndex/next': 'GATED',
  '/bookcover/:id': 'GATED',
  '/books': 'NO_CONTENT',
  '/diag': 'ADMIN', // perf-diagnostics control page (requireAdmin + feature gate); no library/user content
  '/episode/:id': 'GATED',
  '/js/subscriptions.js': 'NO_CONTENT',
  '/logo': 'NO_CONTENT',
  '/music': 'NO_CONTENT',
  '/tv': 'NO_CONTENT',
  '/podcastart/:subId': 'GATED',
  '/podcasts': 'NO_CONTENT',
  '/preview/:id': 'GATED',
  '/storyboard/:id': 'GATED',
  '/subscriptions': 'NO_CONTENT',
  '/thumbnail/:id': 'GATED',
  '/track/:id': 'GATED',
  '/video/:id': 'GATED',
};

// The 11 census leaks Wave B fixed - pinned GATED so a regression that drops a
// filter (and re-classifies the route) fails loudly here as well as in the
// behavioral suite.
const WAVE_B_FIXED = [
  '/api/config', '/api/books/config', '/api/music/config', '/api/books/folders',
  '/api/scan-status', '/api/duplicates', '/api/duplicates.csv',
  '/api/attribution-targets', '/api/queue', '/api/podcasts/shows',
  '/api/podcasts/shows/:id/episodes',
];

function liveGetRoutes() {
  const out = [];
  for (const layer of (app._router && app._router.stack) || []) {
    if (!layer.route) continue;
    if (layer.route.methods && layer.route.methods.get) out.push(layer.route.path);
  }
  return out.sort();
}

test('COMPLETENESS: every live GET route is classified (a new read surface fails until categorized)', () => {
  const live = liveGetRoutes();
  const unclassified = live.filter((r) => !(r in READ));
  assert.deepStrictEqual(unclassified, [],
    `unclassified GET route(s) - classify each in READ: GATED (applies visibility) |\n`
    + `OWN_STATE (own per-user rows) | NO_CONTENT (no library content in body) | ADMIN |\n`
    + `TRACKED (a disclosed residual + a tracker row):\n  ${unclassified.join('\n  ')}`);
  const liveSet = new Set(live);
  const stale = Object.keys(READ).filter((r) => !liveSet.has(r));
  assert.deepStrictEqual(stale, [], `stale READ entrie(s) - route no longer exists:\n  ${stale.join('\n  ')}`);
  const VALID = new Set(['GATED', 'OWN_STATE', 'NO_CONTENT', 'ADMIN', 'TRACKED']);
  const bad = Object.entries(READ).filter(([, v]) => !VALID.has(v)).map(([r, v]) => `${r} -> ${v}`);
  assert.deepStrictEqual(bad, [], `READ value must be GATED|OWN_STATE|NO_CONTENT|ADMIN|TRACKED:\n  ${bad.join('\n  ')}`);
});

test('REGRESSION PIN: the 11 Wave B census leaks stay GATED', () => {
  for (const r of WAVE_B_FIXED) {
    assert.strictEqual(READ[r], 'GATED', `${r} must stay GATED (Wave B census leak fix)`);
  }
});
