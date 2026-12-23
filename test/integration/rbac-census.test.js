'use strict';

// [INTEGRATION] v1.80 RBAC T3 - the COMPLETENESS net. Three checks that a
// restricted account cannot reach content THROUGH THE SURFACES EXERCISED HERE,
// plus a tripwire that forces a human to review any NEW route:
//   1. Serve-route SWEEP: a member blocked from ALL FOUR libraries gets 404 on
//      every content-serving route (each consults the gate); admin gets non-404.
//   2. LIST SWEEP: the same member sees NO seeded content in any browse /
//      aggregation surface (videos/music/books/channels/podcast lists + shows,
//      stats counts+mostWatched, the feed, notifications) - the security-gate
//      round added this after finding stats/trash/notifications leaked titles.
//   3. Route-count LOCK: the live count is pinned. A new route changes it and
//      fails here, forcing the author to confirm a new content route enforces
//      visibility. NOTE: this is a TRIPWIRE (forces a human to look), NOT a
//      classification proof - a new LIST route not added to the sweep above
//      could still leak until someone extends this file. (Spec AC4's full
//      classification map is the stronger form; tracked as follow-up.)
// Enables ytdlp + podcasts so the full route set (and their serve routes)
// register. Isolated DATA_DIR.

const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'filetube-rbac-census-'));
process.env.FILETUBE_YTDLP_ENABLED = 'true';
process.env.FILETUBE_YTDLP_POLL_MINUTES = '0';
process.env.FILETUBE_YTDLP_DOWNLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'filetube-census-dl-'));
const DATA_DIR = process.env.DATA_DIR;

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { app, updateDatabase, userStore, __mintTestSession, viewCountStore, musicDb, booksDb, podcastsDb, ytdlpDb } = require('../../server');
const { seedState } = require('../helpers/seed-state'); // Wave 2: relational seeding/reads
const musicStore = require('../../lib/music/store');
const podcastStore = require('../../lib/podcasts/store');
const booksStore = require('../../lib/books/store');
const { authenticateFetch } = require('../helpers/auth');

// The EXPECTED live route count (ytdlp + podcasts enabled). Bump ONLY together
// with confirming any new content-serving route enforces per-user visibility
// (rbac-*-enforcement.test.js) - that confirmation is the whole point of this
// lock. See docs/exec-plans/completed/2026-08-05-v1.80-rbac.md.
// v1.81: 184 -> 185 for POST /api/users/:id/modify-library-flag - an ADMIN
// management route (requireAdmin), not content-serving, so no visibility check;
// the write-capability enforcement it controls is bound by
// rbac-write-enforcement.test.js.
// v1.82: 185 -> 188 for the per-user avatar routes (POST + DELETE /api/me/avatar,
// GET /api/users/:id/avatar) - self-service profile photo, not content-serving;
// bound by avatar-upload.test.js + route-write-classification.test.js.
// v1.85: 188 -> 192 for the per-user search-history routes (GET + POST +
// DELETE/:term + DELETE /api/search-history) - the member's OWN state, never
// capability-gated (classified 'personal' in route-write-classification.test.js)
// and not content-serving (no per-user visibility check needed); bound by
// search-history-api.test.js.
// v1.92: 192 -> 193 for GET /storyboard/:id (the scrub/card storyboard sprite).
// It is CONTENT-SERVING (reveals frames of the media) so it carries the same
// mediaVisibleTo RBAC guard as /thumbnail and /video - a restricted member 404s
// like a missing item; bound by storyboard-serve.test.js's RBAC assertion.
// v1.94: 193 -> 194 for GET /preview/:id (the hover PREVIEW CLIP, a muted MP4).
// Also CONTENT-SERVING (reveals moments of the media) -> same mediaVisibleTo
// guard; a restricted member 404s like a missing item; bound by
// preview-clip.test.js's RBAC assertion.
// v1.97: 194 -> 197 for the "Hide from feed" routes (POST + DELETE + GET
// /api/feed-hidden) - the member's OWN modern-feed prune, never capability-gated
// (POST/DELETE classified 'personal' in route-write-classification.test.js). The
// mutating pair carries the restricted-id guard (no oracle/persist); GET is
// RBAC-filtered (mediaVisibleTo) so a since-restricted item never leaks. Bound by
// feed-hidden-api.test.js.
// +8 = the perf-diagnostics suite (Settings > Experimental), registered
// unconditionally so it flips live with the toggle: GET /diag, GET /api/diag/
// ping|blob|payload, POST + GET /api/diag/runs, GET + DELETE /api/diag/runs/:id.
// ALL requireAdmin (member-403 first, then the feature 404s while off) and NON
// content-serving (synthetic probes + diagnostic run data, no library/user
// content) - so no per-user visibility check: the GETs are ADMIN in
// route-read-classification, the POST/DELETE are 'admin' + na() in
// route-write-classification (which binds the member-403).
// v1.417.0: +2 writes, POST /api/cache/clear-narration and DELETE /api/books/:id/narration (requireModifyLibrary; the
// book one is 404 when hidden): rbac-write-enforcement + rbac-books-enforcement.
const EXPECTED_ROUTE_COUNT = 327; // v1.418.0 Listen without the wait: +2 = GET /api/books/:id/tts/:spineIndex/next + GET /book/:id/tts/:spineIndex/part/:work/:piece (the parts of a chapter still being made; bookVisibleTo FIRST, neutral 404; GATED in route-read-classification; proven in rbac-books-enforcement.test.js). // v1.413.0 offline view: +2 = GET /api/offline/bundle + GET /api/offline/bundle/file/:sha256 (the offline page's manifest and files; device token ONLY, a cookie session or media token is a 403; static code from public/, no library or user data: NO_CONTENT in route-read-classification; proven in offline-bundle.test.js). // v1.397.0 native audio D7: +1 = POST /api/devices/media-token (the paired phone's short-lived media token for its native engine's byte and art fetches; behind deviceAuth, a cookie 403, rate-bound per device; personal in route-write-classification; serves no content itself - the TOKEN is a credential at the gate that sets req.user from the device's row, accepted only on GET/HEAD of /api/offline/file/{track,podcastEpisode}/:id, /albumart/:id and /podcastart/:subId, each applying the account's visibility; a kid's token 404s on a hidden track, its art, a hidden show - proven in media-token.test.js). // v1.395.0 Pages step 4 (D-API): +15 = POST + GET /api/pages (save; the library / unread / trash / a list / full-text search) + GET/POST /api/pages/lists + PATCH/DELETE /api/pages/lists/:id + GET/PUT /api/pages/lists/:id/items (membership + order, compare-and-set) + GET /api/pages/lists/:id/share + GET/PATCH/DELETE /api/pages/:id + GET /api/pages/:id/share + POST /api/pages/:id/restore + POST /api/pages/rebuild (requireAdmin FIRST). Every one but rebuild is the caller's OWN rows only (another user's item or list is the neutral 404; a list-add of another user's item a 400) - personal / OWN_STATE in the classifications; proven in pages-api.test.js ("isolation (P9)"). // v1.395.0 Pages step 3 (D-RENDER): +2 = GET /api/pages/:id/original (the sanitized Original under the strict CSP + sandbox, its assets inlined) + GET /api/pages/:id/assets/:name (one stored image or font by a strict content-hashed name); both the caller's OWN saved item only (another user's id is the neutral 404); OWN_STATE in route-read-classification; proven in pages-render.test.js. // v1.394.0 real comments: +1 = GET /api/videos/:id/comments (a video's saved top comments; mediaVisibleTo FIRST, a hidden or missing item the neutral 404; a restricted account - a non-admin with any user_restrictions row - gets none, R2; GATED in route-read-classification; proven in comments-api.test.js). // v1.387.0 offline playback D4: +1 = POST /api/offline/progress (the phone's queued positions: each event through its kind's visibility wrapper first, hidden = gone with nothing written; newer wins per item against the stored row AND the live coalescer buffer, inside one updateDatabase mutator; personal + enforced; proven in offline-progress.test.js). // v1.387.0 offline playback D2 + D3: +3 = GET /api/offline/manifest + GET /api/offline/file/:kind/:id (GATED: every item through its kind's visibility wrapper, a hidden or missing item the neutral 404, an album / season omits hidden members) + POST /api/offline/status (a read by POST, personal + enforced: a hidden item answers 'gone'); all proven in offline-manifest.test.js. // v1.387.0 offline playback D1: +6 = POST /api/devices + GET /api/devices + DELETE /api/devices/:id (the caller's OWN paired phones: pair with the account password, list, revoke; cookie only, a device token is 403 by the gate's scope; personal / OWN_STATE in the classifications) + GET /api/users/:id/devices + DELETE /api/users/:id/devices/:deviceId + DELETE /api/users/:id/devices (an admin's view of a user's phones, one revoke, Remove all = device_epoch bump; requireAdmin FIRST; ADMIN / admin + na). None serves content; the device TOKEN itself is a new credential at the gate that sets req.user, so every existing content route's visibility applies to it (proven in device-tokens.test.js: a kid's token 404s on hidden bytes, thumbnail, track and album art). // v1.384.0 native bridge D4: +1 = GET /api/host-info (the iOS app's pre-load check: app name, version and bridge range only, no library, user, path or config data; PUBLIC on the gate's ALLOW_EXACT, proven in host-info.test.js and route-census.test.js; NO_CONTENT in route-read-classification). // // v1.383.0 Feed reels K7 c: +1 = GET /api/feed/start-over/place (the caller's OWN stored place in ONE item, read for the Start over confirm; the kind's visibility gate FIRST, a hidden or missing item one neutral 404; read-only; GATED in route-read-classification; proven in feed-reels-books.test.js, "K7 c"). // v1.382.0 Feed D11: +3 = POST /api/feed/hidden + DELETE /api/feed/hidden + GET /api/feed/hidden (Hide this for every kind: the caller's own user_feed_hidden rows; the POST checks the kind's visibility gate first - a hidden or missing item is one neutral 404 - and the GET re-checks every row, a since-hidden item skipped; personal + enforced / GATED in the classifications; proven in feed-api.test.js, "v1.382.0 D11" tests). // v1.381.0 Feed D9: +2 = POST /api/feed/start-over + POST /api/feed/start-over/undo (the caller's OWN place in ONE item, forgotten after it is recorded, and put back exactly; each checks the kind's visibility first, the undo again, a hidden or missing item is one neutral 404, another user's session or token a 404; personal + enforced in route-write-classification; proven in feed-start-over.test.js). // v1.379.0 Feed mode W2: +5 = GET /api/feed (the next batch of cards, built from the viewer's visible items only - every kind's own gate; GATED in route-read-classification; zero hidden items over 500 cards proven in feed-api.test.js) + POST /api/feed/sessions + GET /api/feed/sessions/week + POST /api/feed/sessions/:id/extend + POST /api/feed/sessions/:id/finish (the caller's own session record, plan D13; OWN_STATE / personal + na in the classifications; another user's id is a neutral 404, proven in feed-api.test.js). // v1.379.0 Feed mode W1: +4 = GET /api/books/:id/excerpt (the book card's plain text; bookVisibleTo FIRST, neutral 404; GATED in route-read-classification) + POST /api/feed/progress/book/:id + POST /api/feed/progress/podcast + POST /api/feed/progress/media (the feed's forward-only, never-over-another-device writes of the caller's own place, plan D5; each checks the kind's visibility first; personal + enforced in route-write-classification; refusals, visibility and the derived CFI proven in feed-progress.test.js). // v1.370.0 playlist picker W4: +1 = POST /api/ytdlp/waiting/:id/dismiss (a playlist the Shortcut left waiting; requireManageSubscriptions FIRST, the API token refused; manage-subs + na in route-write-classification; the status poll lists waiting playlists only to a caller allowed to download - both proven in ytdlp-playlist-waiting.test.js). // v1.370.0 playlist picker W3: +1 = POST /api/ytdlp/download-playlist (ONE job over the one-off pipeline; requireManageSubscriptions FIRST, the API token refused outright; manage-subs + na in route-write-classification; proven in ytdlp-playlist-job.test.js). // v1.370.0 playlist picker W2: +1 = GET /api/ytdlp/playlist (one page of a YouTube playlist; requireManageSubscriptions FIRST; GATED in route-read-classification - inLibrary is computed over mediaVisiblePredicate(req), a member's hidden-folder copy reads false, proven in ytdlp-playlist-listing.test.js). // v1.368.0 music radio: +1 = GET /api/music/radio (the next batch of a station; GATED in route-read-classification, reads ONLY visibleMusicList - the same visible list GET /api/music serves; a member's hidden-folder track is never picked and never a seed, proven in music-radio-api.test.js). // v1.366.0 VR / 360: +1 = POST /api/videos/:id/projection (the owner's video-type pick; requireModifyLibrary FIRST, then restrictedVideoMutation, ownMediaItem; library-write + enforced in route-write-classification, proven in video-projection.test.js). // v1.365.0: +1 = GET /api/ytdlp/oneshot-trace.txt (the one-off download trace file; requireAdmin FIRST, fail-closed, ADMIN in route-read-classification; member 403 + admin attachment proven in ytdlp-oneshot-trace.test.js; a log, never in the backup bundle). // v1.348 Listen Control: +6 = GET /api/remote/stream + /targets + /poll (GATED, same-user only) and POST /api/remote/command + /state + /off (personal; every track id resolved through the caller own visibility before it reaches another device, proven in remote-api.test.js). // v1.342: +1 = GET /api/cleanup/suggestions (the Clean up shortlist; requireModifyLibrary FIRST, then visibility-scoped per item, read-only and path-free - proven in cleanup-suggestions.test.js). // Chapter Snap (2026-09-24): +4 = GET /api/videos/:id/chapter-snap (GATED in route-read-classification) + POST .../chapter-snap/scan + POST .../chapter-snap + POST .../chapter-snap/revert (library-write + enforced in route-write-classification); every one requireModifyLibrary FIRST then the single-item 404 for a restricted item, the writes re-checking visibility inside the write tick - proven in chapter-snap.test.js (403 without modify, 404 restricted on all four, no ffmpeg run started for a restricted item). // v1.265: +2 = GET + POST /api/prefs (cross-device preference sync; per-CALLER only - no user param exists; GET is OWN_STATE in route-read-classification, POST is 'personal' in route-write-classification + VISIBILITY; the 21-key server allowlist, byte/batch caps, LWW, and second-session scoping proven in prefs-api.test.js; the store axes incl. the backup carrier in prefs-store.test.js). // v1.238: +3 = POST + GET + DELETE /api/me/sticker (per-user custom player sticker; self-service, disk-only, mirrors the v1.82 avatar routes; GET self-only NO_CONTENT in route-read-classification, POST/DELETE 'personal' in route-write-classification + VISIBILITY; upload/serve/delete/cascade proven in sticker-upload.test.js). // v1.211: +1 GET /api/music/channels (the "Channels in Music" manager list; GATED, visibility-scoped - only channels with visible audio, count is the visible count; proven in music-library-projection.test.js). // Wave G: +2 = GET + POST /api/folders/music-flag (the per-folder "show in Music" mark). GET is GATED (scoped to the user's VISIBLE audio); POST is library-write + enforced visibility (requireModifyLibrary AND a visible-audio existence probe, 404 otherwise) - classified in route-read/write-classification.test.js, behavioral member-403 + visibility proof in music-library-projection.test.js. // v1.205 Wave B: +1 GET /api/search - the UNIFIED cross-content search. CONTENT-AGGREGATING (returns titles of every media type), so it is the highest-leak-risk read surface; each provider routes through its EXISTING per-kind *VisibleTo gate (never a divergent second gate), proven by the /api/search leak assertions in the LIST SWEEP above + search-api.test.js. // transcript export: + GET /api/transcript/:id (GATED, mirrors /api/subtitles/:id) // v1.198.1: +1 GET /tvthumb/:id (per-episode art for the Up-next rail; GATED, 404-on-restricted proven in rbac-tv-enforcement.test.js). v1.198: -2 (the v1.196 admin set-poster POST/DELETE routes REMOVED per Dean - posters are folder-image/generated only). v1.197 TV wrap wave: +2 = POST /api/tv/episode/:id/prepare-audio (the bg-audio sidecar pre-warm; personal write + enforced visibility) + GET /tvaudio/:id (GATED; both 404-on-restricted proven in rbac-tv-enforcement.test.js). v1.196 TV player integration: +7 = GET /api/tv/episode/:id (detail/status, GATED) + POST /api/tv/progress + POST /api/tv/played + DELETE /api/tv/played (personal writes) + GET /api/tv/continue (GATED, visibility-filtered) + (the poster POST/DELETE pair, since REMOVED in v1.198). All proven in rbac-tv-enforcement.test.js. v1.195 TV Shows: +9 total = +4 config/scan (Phase 3a) + 4 browse/serve (Phase 3c: GET /api/tv, GET /api/tv/:showId, GET /tvposter/:showId, GET /tvepisode/:id - all GATED, visibility-filtered, proven in rbac-tv-enforcement.test.js) + 1 GET /tv shell (Phase 4, classified NO_CONTENT in route-read-classification.test.js - a static HTML shell, no library/user content). The progress/played/liked routes land in a later wave. v1.171: +4 critter pool management (POST /api/critters/upload + DELETE /api/critters/item + DELETE /api/critters/all - all admin on BOTH axes in route-write-classification.test.js; GET /api/critters/archive - NO_CONTENT in route-read-classification.test.js + requireAdmin in-route; decorative assets under public/critters/ only, no library/user content). v1.166: +1 (GET /api/critters - decorative critter-folder asset listing, NO library/user content; behind the session gate like every /api route, classified NO_CONTENT in route-read-classification.test.js; serves filenames from public/critters/ only). v1.159: +1 (GET /api/library-items - visibility-scoped A/V list for the Stats table, GATED in route-read-classification.test.js + proven in library-items.test.js). v1.158: +2 (POST /api/trash/purge-all - library-write + enforced/visibility-filtered in route-write-classification.test.js + proven in trash-purge-all.test.js; GET /api/storage-summary - GATED in route-read-classification.test.js + proven visibility-scoped in storage-summary.test.js). v1.146: +3 downloader-engine (GET /api/ytdlp/engine + POST /api/ytdlp/engine + POST /api/ytdlp/engine/update; the POSTs classified admin on BOTH axes in route-write-classification.test.js). v1.126 history: +1 folders/display-name. // v1.378.0 music stations W2: +6 = GET /api/music/stations (GATED in route-read-classification: every station, count and art tile built over visibleMusicList, D9) + POST /api/music/stations + PUT /api/music/stations/:id + DELETE /api/music/stations/:id + POST /api/music/stations/preview + POST /api/music/stations/hidden (all 'personal' in route-write-classification: the session user's own definitions and hides, bounded and rate-limited; proven in music-stations-api.test.js, incl. the LIST SWEEP below). // v1.378.0 music stations W1: +1 = POST /api/music/plays (the caller's own play / skip / finish counts; 'personal' in route-write-classification; a hidden or invented id is a 404 with nothing written and a flood is a 429 - proven in music-plays-api.test.js). // v1.370.0 playlist picker W4: +1 = POST /api/ytdlp/waiting/:id/dismiss (a playlist the Shortcut left waiting; requireManageSubscriptions FIRST, the API token refused; manage-subs + na in route-write-classification; the status poll lists waiting playlists only to a caller allowed to download - both proven in ytdlp-playlist-waiting.test.js). // v1.370.0 playlist picker W3: +1 = POST /api/ytdlp/download-playlist (ONE job over the one-off pipeline; requireManageSubscriptions FIRST, the API token refused outright; manage-subs + na in route-write-classification; proven in ytdlp-playlist-job.test.js). // v1.370.0 playlist picker W2: +1 = GET /api/ytdlp/playlist (one page of a YouTube playlist; requireManageSubscriptions FIRST; GATED in route-read-classification - inLibrary is computed over mediaVisiblePredicate(req), a member's hidden-folder copy reads false, proven in ytdlp-playlist-listing.test.js). // v1.368.0 music radio: +1 = GET /api/music/radio (the next batch of a station; GATED in route-read-classification, reads ONLY visibleMusicList - the same visible list GET /api/music serves; a member's hidden-folder track is never picked and never a seed, proven in music-radio-api.test.js). // v1.366.0 VR / 360: +1 = POST /api/videos/:id/projection (the owner's video-type pick; requireModifyLibrary FIRST, then restrictedVideoMutation, ownMediaItem; library-write + enforced in route-write-classification, proven in video-projection.test.js). // v1.365.0: +1 = GET /api/ytdlp/oneshot-trace.txt (the one-off download trace file; requireAdmin FIRST, fail-closed, ADMIN in route-read-classification; member 403 + admin attachment proven in ytdlp-oneshot-trace.test.js; a log, never in the backup bundle). // v1.348 Listen Control: +6 = GET /api/remote/stream + /targets + /poll (GATED, same-user only) and POST /api/remote/command + /state + /off (personal; every track id resolved through the caller own visibility before it reaches another device, proven in remote-api.test.js). // v1.342: +1 = GET /api/cleanup/suggestions (the Clean up shortlist; requireModifyLibrary FIRST, then visibility-scoped per item, read-only and path-free - proven in cleanup-suggestions.test.js). // Chapter Snap (2026-09-24): +4 = GET /api/videos/:id/chapter-snap (GATED in route-read-classification) + POST .../chapter-snap/scan + POST .../chapter-snap + POST .../chapter-snap/revert (library-write + enforced in route-write-classification); every one requireModifyLibrary FIRST then the single-item 404 for a restricted item, the writes re-checking visibility inside the write tick - proven in chapter-snap.test.js (403 without modify, 404 restricted on all four, no ffmpeg run started for a restricted item). // v1.265: +2 = GET + POST /api/prefs (cross-device preference sync; per-CALLER only - no user param exists; GET is OWN_STATE in route-read-classification, POST is 'personal' in route-write-classification + VISIBILITY; the 21-key server allowlist, byte/batch caps, LWW, and second-session scoping proven in prefs-api.test.js; the store axes incl. the backup carrier in prefs-store.test.js). // v1.238: +3 = POST + GET + DELETE /api/me/sticker (per-user custom player sticker; self-service, disk-only, mirrors the v1.82 avatar routes; GET self-only NO_CONTENT in route-read-classification, POST/DELETE 'personal' in route-write-classification + VISIBILITY; upload/serve/delete/cascade proven in sticker-upload.test.js). // v1.211: +1 GET /api/music/channels (the "Channels in Music" manager list; GATED, visibility-scoped - only channels with visible audio, count is the visible count; proven in music-library-projection.test.js). // Wave G: +2 = GET + POST /api/folders/music-flag (the per-folder "show in Music" mark). GET is GATED (scoped to the user's VISIBLE audio); POST is library-write + enforced visibility (requireModifyLibrary AND a visible-audio existence probe, 404 otherwise) - classified in route-read/write-classification.test.js, behavioral member-403 + visibility proof in music-library-projection.test.js. // v1.205 Wave B: +1 GET /api/search - the UNIFIED cross-content search. CONTENT-AGGREGATING (returns titles of every media type), so it is the highest-leak-risk read surface; each provider routes through its EXISTING per-kind *VisibleTo gate (never a divergent second gate), proven by the /api/search leak assertions in the LIST SWEEP above + search-api.test.js. // transcript export: + GET /api/transcript/:id (GATED, mirrors /api/subtitles/:id) // v1.198.1: +1 GET /tvthumb/:id (per-episode art for the Up-next rail; GATED, 404-on-restricted proven in rbac-tv-enforcement.test.js). v1.198: -2 (the v1.196 admin set-poster POST/DELETE routes REMOVED per Dean - posters are folder-image/generated only). v1.197 TV wrap wave: +2 = POST /api/tv/episode/:id/prepare-audio (the bg-audio sidecar pre-warm; personal write + enforced visibility) + GET /tvaudio/:id (GATED; both 404-on-restricted proven in rbac-tv-enforcement.test.js). v1.196 TV player integration: +7 = GET /api/tv/episode/:id (detail/status, GATED) + POST /api/tv/progress + POST /api/tv/played + DELETE /api/tv/played (personal writes) + GET /api/tv/continue (GATED, visibility-filtered) + (the poster POST/DELETE pair, since REMOVED in v1.198). All proven in rbac-tv-enforcement.test.js. v1.195 TV Shows: +9 total = +4 config/scan (Phase 3a) + 4 browse/serve (Phase 3c: GET /api/tv, GET /api/tv/:showId, GET /tvposter/:showId, GET /tvepisode/:id - all GATED, visibility-filtered, proven in rbac-tv-enforcement.test.js) + 1 GET /tv shell (Phase 4, classified NO_CONTENT in route-read-classification.test.js - a static HTML shell, no library/user content). The progress/played/liked routes land in a later wave. v1.171: +4 critter pool management (POST /api/critters/upload + DELETE /api/critters/item + DELETE /api/critters/all - all admin on BOTH axes in route-write-classification.test.js; GET /api/critters/archive - NO_CONTENT in route-read-classification.test.js + requireAdmin in-route; decorative assets under public/critters/ only, no library/user content). v1.166: +1 (GET /api/critters - decorative critter-folder asset listing, NO library/user content; behind the session gate like every /api route, classified NO_CONTENT in route-read-classification.test.js; serves filenames from public/critters/ only). v1.159: +1 (GET /api/library-items - visibility-scoped A/V list for the Stats table, GATED in route-read-classification.test.js + proven in library-items.test.js). v1.158: +2 (POST /api/trash/purge-all - library-write + enforced/visibility-filtered in route-write-classification.test.js + proven in trash-purge-all.test.js; GET /api/storage-summary - GATED in route-read-classification.test.js + proven visibility-scoped in storage-summary.test.js). v1.146: +3 downloader-engine (GET /api/ytdlp/engine + POST /api/ytdlp/engine + POST /api/ytdlp/engine/update; the POSTs classified admin on BOTH axes in route-write-classification.test.js). v1.126 history: +1 folders/display-name.

let server, base, auth, member;
const vidFile = path.join(DATA_DIR, 'v.mp4');
const trkFile = path.join(DATA_DIR, 't.mp3');
const bookFile = path.join(DATA_DIR, 'b.epub');
const subId = 'c'.repeat(32);
let epId;

before(async () => {
  fs.writeFileSync(vidFile, 'V'); fs.writeFileSync(trkFile, 'T'); fs.writeFileSync(bookFile, 'B');
  const showDir = path.join(DATA_DIR, 'podcasts', 'Show'); fs.mkdirSync(showDir, { recursive: true });
  const epFile = path.join(showDir, 'ep.mp3'); fs.writeFileSync(epFile, 'E');
  epId = podcastStore.episodeIdFor(subId, 'g1');

  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  auth = authenticateFetch(server, base);
  viewCountStore.replaceAll({ vid: 42 }); // Wave 1: the global view counter is relational; seeded through the store
  seedState({
    // v1.81 (#127a): seed GLOBAL watch + inventory namespaces so the stats
    // scoping is provable - without scoping a blocked member's inventory would
    // count these (viewCounts/scanFolders/tombstones/users all > 0).
    folders: [DATA_DIR], folderSettings: {},
    metadata: { vid: { id: 'vid', title: 'V', filePath: vidFile, folderName: 'F', rootFolder: DATA_DIR, type: 'video', ext: '.mp4', duration: 1, size: 1, addedAt: 1 } },
    deleteTombstones: { gone: { originalId: 'gone', item: { id: 'gone', title: 'Gone', filePath: path.join(DATA_DIR, 'gone.mp4'), folderName: 'F', rootFolder: DATA_DIR, type: 'video', ext: '.mp4' } } },
    liked: [], settings: { scanIntervalMinutes: 30, pruneMissing: true, cacheMaxBytes: null, cacheMaxAgeDays: 30 },
  });
  await updateDatabase((db) => {
    musicDb.mutate((h) => { // Wave 5: the music namespace is a feature store
    musicStore.ensureMusic(h).tracks = { trk: { id: 'trk', title: 'T', artist: 'A', album: 'Al', filePath: trkFile, rootFolder: DATA_DIR, folderName: 'F', ext: '.mp3', codec: 'mp3', durationSec: 1, albumArtKey: null, addedAt: '2026-01-01T00:00:00Z' } };
    return true; });
    podcastsDb.mutate((h) => { // Wave 5: the podcasts namespace is a feature store
    const p = podcastStore.ensurePodcasts(h); p.subscriptions = []; p.episodes = {};
    podcastStore.reduceAddSubscription(p, { id: subId, name: 'Show', feedUrl: 'https://e.com/f.xml' });
    podcastStore.reduceUpsertEpisodes(p, subId, [{ guid: 'g1', title: 'Ep', pubDateMs: 1, durationSec: 1 }], 'pending', 5000);
    podcastStore.reduceEpisodeDownloaded(p, epId, { fileName: 'ep.mp3', filePath: path.join(DATA_DIR, 'podcasts', 'Show', 'ep.mp3'), bytes: 1, nowMs: 6000 });
    return true; });
    booksDb.mutate((h) => { // Wave 5: the books namespace is a feature store
    booksStore.ensureBooks(h).items = { bk: { id: 'bk', title: 'B', author: 'A', filePath: bookFile, folderName: 'F', format: 'epub', addedAt: 1 } };
    return true; });
    // A ytdlp subscription enables the notifications feature (subs>=1).
    ytdlpDb.mutate((h) => { h.ytdlp.subscriptions = [{ id: 'subChan', name: 'Chan', order: 0 }]; return true; }); // Wave 5: a feature store (records need ids)
    return true;
  });
  // Seed a notification for the restricted media item (the bell CRITICAL).
  userStore.seedNotifications([{ mediaId: 'vid', createdAt: 1000 }], 2000);
  member = __mintTestSession({ username: 'lockeddown', role: 'member' });
  // Block ALL FOUR libraries - this member may reach NO content anywhere.
  userStore.setRestrictions(member.user.id, [
    { kind: 'library', value: 'video' }, { kind: 'library', value: 'music' },
    { kind: 'library', value: 'podcasts' }, { kind: 'library', value: 'books' },
  ]);
  // v1.81 (#127a): even the member's OWN watch data on a now-restricted item
  // must drop out of their inventory counts (visible-scoped).
  userStore.addLiked(member.user.id, 'vid', '2026-08-05T00:00:00Z');
  userStore.setProgress(member.user.id, 'vid', { timestamp: 1, duration: 2, updatedAt: '2026-08-05T00:00:00Z' });
});
after(async () => {
  auth.restore();
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

const asMember = (p) => fetch(`${base}${p}`, { headers: { Cookie: member.cookie } });
const asAdmin = (p) => fetch(`${base}${p}`);

test('SWEEP: a member blocked from all libraries gets 404 on EVERY serve route; admin does not', async () => {
  const routes = [
    '/video/vid', '/video/vid?download=1', '/audio/vid', '/thumbnail/vid', '/api/subtitles/vid', '/api/transcript/vid', '/api/videos/vid',
    '/track/trk', '/track/trk?download=1', '/albumart/trk', '/api/music/trk',
    `/episode/${epId}`, `/podcastart/${subId}`, `/api/podcasts/episodes/${epId}`, `/api/podcasts/shows/${subId}/episodes`,
    '/book/bk/file', '/book/bk/file?download=1', '/bookcover/bk', '/api/books/bk', '/book/bk/tts/0', '/book/bk/tts/0/blocks',
  ];
  for (const r of routes) {
    assert.strictEqual((await asMember(r)).status, 404, `member blocked from all libraries must 404 on ${r}`);
  }
  // admin reaches them (non-404 proves the gate discriminates, not blanket-denies)
  for (const r of ['/video/vid', '/track/trk', `/episode/${epId}`, '/book/bk/file', '/api/videos/vid', '/api/books/bk']) {
    assert.notStrictEqual((await asAdmin(r)).status, 404, `admin must reach ${r}`);
  }
});

test('LIST SWEEP: a member blocked from all libraries sees NO seeded content in any list', async () => {
  // The gap the security gate found: serve routes 404'd but LIST routes leaked
  // titles/counts. This asserts every browse/aggregation surface omits the
  // blocked content (the member is restricted from all four libraries).
  const json = (p) => asMember(p).then((r) => r.json());
  const ids = (arr) => (arr || []).map((x) => x.id);

  assert.ok(!ids((await json('/api/videos?limit=50')).items).includes('vid'), '/api/videos');
  assert.ok(!ids((await json('/api/music?limit=50')).items).includes('trk'), '/api/music');
  // v1.368.0: the radio route - neither as a seed nor as a pick (admin discriminates below)
  for (const seed of ['track:trk', 'artist:A', 'album:A\u241fAl', 'genre:x']) {
    assert.ok(!ids((await json('/api/music/radio?count=20&seed=' + encodeURIComponent(seed))).items).includes('trk'), '/api/music/radio ' + seed);
  }
  assert.ok(ids((await asAdmin('/api/music/radio?count=20&seed=' + encodeURIComponent('artist:A')).then((r) => r.json())).items).includes('trk'), 'admin /api/music/radio picks the track (discrimination)');
  // v1.378.0: the station list - a blocked member sees no station at all (every station is built from the visible list), admin sees some
  assert.deepStrictEqual((await json('/api/music/stations')).stations, [], '/api/music/stations');
  assert.ok(((await asAdmin('/api/music/stations').then((r) => r.json())).stations || []).length > 0, 'admin /api/music/stations lists a station (discrimination)');
  assert.ok(!ids((await json('/api/books?limit=50')).items).includes('bk'), '/api/books');
  assert.ok(!((await json('/api/channels')).channels || []).some((c) => c.folder === 'F'), '/api/channels');
  assert.ok(!((await json('/api/podcasts/subscriptions')).subscriptions || []).some((s) => s.id === subId), '/api/podcasts/subscriptions');
  assert.ok(!((await json('/api/podcasts/shows')).shows || []).some((s) => s.id === subId), '/api/podcasts/shows');

  // v1.205 Wave B: the UNIFIED /api/search aggregates every provider, so it is
  // the highest-leak-risk surface - a blocked member must see NONE of the
  // seeded titles of ANY type through it, while admin does (discrimination, not
  // blanket-empty). Each provider routes through its EXISTING *VisibleTo gate.
  const searchIds = (q) => json(`/api/search?q=${encodeURIComponent(q)}&limit=50`).then((r) => ids(r.items));
  assert.ok(!(await searchIds('V')).includes('vid'), '/api/search video leak');
  assert.ok(!(await searchIds('T')).includes('trk'), '/api/search music leak');
  assert.ok(!(await searchIds('B')).includes('bk'), '/api/search book leak');
  assert.ok(!(await searchIds('Ep')).includes(epId), '/api/search podcast-episode leak');
  assert.ok(!(await searchIds('Show')).includes(subId), '/api/search podcast-show leak');
  const adminSearchIds = (q) => asAdmin(`/api/search?q=${encodeURIComponent(q)}&limit=50`).then((r) => r.json()).then((r) => ids(r.items));
  assert.ok((await adminSearchIds('V')).includes('vid'), 'admin /api/search finds the video (discrimination)');
  assert.ok((await adminSearchIds('Show')).includes(subId), 'admin /api/search finds the podcast show (discrimination)');

  // /api/stats: the content counts + mostWatched reflect only what the member sees (nothing).
  const stats = await json('/api/stats');
  assert.strictEqual(stats.inventory.videos, 0, '/api/stats inventory.videos');
  assert.ok(!(stats.mostWatched || []).some((m) => m.id === 'vid'), '/api/stats mostWatched');

  // v1.81 (#127a): the inventory watch-aggregate + folder sub-counts are ALSO
  // scoped - a blocked member sees zero of everything and NO account roster,
  // even though the global namespaces are non-empty (proven against admin below).
  assert.strictEqual(stats.inventory.viewCounts, 0, 'inventory.viewCounts scoped');
  assert.strictEqual(stats.inventory.scanFolders, 0, 'inventory.scanFolders scoped (raw list had 1 root)');
  assert.strictEqual(stats.inventory.deleteTombstones, 0, 'inventory.deleteTombstones scoped (raw had 1)');
  assert.strictEqual(stats.inventory.watchProgress, 0, 'inventory.watchProgress scoped (own progress on a restricted item excluded)');
  assert.strictEqual(stats.inventory.liked, 0, 'inventory.liked scoped (own like on a restricted item excluded)');
  assert.strictEqual(stats.inventory.music.folders, 0, 'inventory.music.folders scoped');
  assert.strictEqual(stats.inventory.users, null, 'inventory.users omitted for a non-admin (system-only)');

  // The ADMIN still sees the real global numbers - proving the scoping
  // DISCRIMINATES, not blanket-zeros.
  const astats = await (await asAdmin('/api/stats')).json();
  assert.strictEqual(astats.inventory.videos, 1, 'admin inventory.videos');
  assert.strictEqual(astats.inventory.viewCounts, 1, 'admin sees the global view counter');
  assert.strictEqual(astats.inventory.scanFolders, 1, 'admin sees the configured root');
  assert.strictEqual(astats.inventory.deleteTombstones, 1, 'admin sees the tombstone');
  assert.ok(astats.inventory.users >= 2, 'admin sees the account roster');

  // /api/home: no feed row surfaces any blocked item.
  const rows = (await json('/api/home')).rows || [];
  for (const row of rows) {
    assert.ok(!row.items.some((i) => ['vid', 'trk', epId].includes(i.id)), `/api/home row ${row.id}`);
  }

  // /api/notifications: the bell must not carry a restricted item's title.
  const notifs = (await json('/api/notifications')).items || [];
  assert.ok(!notifs.some((n) => n.mediaId === 'vid'), '/api/notifications omits the restricted item');
  const adminNotifs = ((await (await asAdmin('/api/notifications')).json()).items) || [];
  assert.ok(adminNotifs.some((n) => n.mediaId === 'vid'), 'admin bell shows the item');

  // admin still sees the content in lists (proves it discriminates).
  const adminVids = ((await (await asAdmin('/api/videos?limit=50')).json()).items || []).map((x) => x.id);
  assert.ok(adminVids.includes('vid'), 'admin /api/videos includes the item');
});

test('LOCK: the live route count is pinned (a new route forces an RBAC review)', () => {
  const stack = (app._router && app._router.stack) || [];
  let count = 0;
  for (const layer of stack) {
    if (!layer.route || typeof layer.route.path !== 'string') continue;
    if (layer.route.path === '*' || layer.route.path === '/*') continue;
    for (const m of Object.keys(layer.route.methods)) { if (m !== '_all') count++; }
  }
  assert.strictEqual(count, EXPECTED_ROUTE_COUNT,
    `route count changed (${count} vs ${EXPECTED_ROUTE_COUNT}). If you ADDED a content-serving route, add a `
    + `visibility check + an rbac-*-enforcement assertion, THEN bump EXPECTED_ROUTE_COUNT.`);
});
