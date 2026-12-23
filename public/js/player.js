'use strict';

// Persistent player controller (FR-1, T2).
//
// Owns a SINGLE live #player-host (cloned exactly once, ever, from the
// shell's `#player-host-template`) for the entire life of the app shell.
// Implements the FULL <-> DOCKED <-> CLOSED state machine by REPARENTING
// (appendChild) that one host between the current watch view's inline
// `#player-slot` (FULL) and the shell's fixed `#player-dock` (DOCKED) --
// the host and every listener wired to it are created exactly once and
// never re-created by navigation, so every existing player feature (inline
// iOS playback, +-15s skip controls, audio-bg-art, the transcode overlay +
// polling, the resume toast (UI pass D8.2), Media Session, progress saving, live
// transcode) is preserved automatically across FULL <-> DOCKED "by
// construction" (see the exec plan's "Approach").
//
// This file replaces the player HALF of the old watch.js (T1 left that half
// in place as a per-visit clone; T2 extracts + makes it persistent).
// watch.js (the *view*) now only owns per-visit surrounding DOM (metadata,
// related sidebar, comments, star rating, delete) and calls into the API
// exposed here (`window.FileTube.player`) to get its media mounted/playing.
//
// ---- Public API: window.FileTube.player -----------------------------------
//   load(id, data, { slot })   -- mount `id` in `slot` (the watch view's
//                                  `#player-slot`). If `id` already matches
//                                  the currently-loaded media (e.g. the user
//                                  tapped the dock, or a re-render happens to
//                                  call load() again for the same video),
//                                  this is EQUIVALENT to expand(slot): the
//                                  host is only reparented -- `<video>` src/
//                                  currentTime are never touched, so there is
//                                  no restart. Otherwise this is a genuine
//                                  (re)load: any in-flight timers/overlays for
//                                  the PREVIOUS media are torn down first.
//                                  Returns `true` if the host is mounted,
//                                  `false` if the template/host is missing
//                                  (caller should show its own fatal error).
//   expand(slot)                -- reparent the host into `slot` (FULL),
//                                  without touching src/currentTime. Used
//                                  internally by load()'s adopt path; exposed
//                                  directly too (matches the exec plan's
//                                  named state-machine entry points).
//   dock()                      -- FULL -> DOCKED. No-op if nothing is
//                                  loaded/already CLOSED/already DOCKED (so
//                                  navigating away with nothing playing never
//                                  produces a dock, per the hard constraint).
//   close()                     -- any -> CLOSED: pause, release the media
//                                  resource, hide + detach the dock, and tear
//                                  down every player-scoped timer. No orphaned
//                                  playing <video>.
//   getState()                  -- 'closed' | 'full' | 'docked'.
//   currentId                   -- (getter) id of the loaded media, or null.
//   isLoopEnabled()/setLoop(on) -- FR-7 (TF, v1.22.0): read/write the
//                                  watch-page-local loop/repeat preference
//                                  (`localStorage['ft-loop']`), acted on by
//                                  the persistent 'ended' listener below;
//                                  watch.js's setupLoopToggle drives these
//                                  rather than duplicating the storage key.
//
// ---- The docked-player state machine -------------------------------------
// See docs/exec-plans/completed/2026-07-06-v1.16-watch-experience.md, "The
// docked-player state machine (FR-1)". The router's `applyPlayerTransition`
// hook in common.js calls `dock()` whenever the user navigates AWAY from the
// watch view (home/setup/subscriptions/etc.); entering/returning to the watch
// view is instead driven by watch.js's own `init()` calling `load()` (see
// that file) -- by the time `load()` runs, the new view's `#player-slot`
// already exists in the (already-swapped-in) live document.
//
// ---- iOS reparent risk (the design's #1 unknown) ---------------------------
// Moving a playing <video> in the DOM can pause/reset playback on some iOS
// Safari versions. Mitigation implemented below: every reparent
// (`mountInSlot`/`dock`) happens SYNCHRONOUSLY (no `await`/timer in between)
// relative to the navigation that triggered it, and is immediately followed
// by `if (wasPlaying && el.paused) el.play().catch(() => {})` --
// `currentTime` is retained by the browser across a same-document reparent
// regardless of whether playback itself paused, so this resumes seamlessly.
// This is "inside the user gesture" in the sense the SPA-lite router allows
// (the navigate()->fetch->swap chain is a direct consequence of the
// click/tap) ONLY IF the reparent itself runs with no further AWAITED work
// in between -- W1 remediation (v1.16.0): for the DOCKED -> FULL "adopt"
// path specifically (tapping the dock to expand the SAME video), watch.js's
// init() calls `load()` SYNCHRONOUSLY, before its own /api/config and
// /api/videos/:id fetches (which an adopt-load doesn't need at all -- see
// `load()`'s adopt branch below, which ignores `data` entirely) -- this is
// what keeps this reparent's `play()` re-assertion gesture-chained; gating
// it behind two MORE awaited network round-trips (as a prior version of
// this code did) reintroduces exactly the intervening idle time this
// mitigation depends on not having, and iOS may then silently leave the
// expanded player paused. A genuine NEW load (a fresh watch entry, a
// different video) still necessarily awaits its own metadata fetch first
// (it needs `data` to set up transcoding/audio-mode/Media Session), so this
// synchronous guarantee is specific to the adopt path, not every load().
// FALLBACK (documented, NOT wired up): if Dean's on-device pass shows iOS
// still pauses on reparent, replace the two reparent call sites
// (`mountInSlot`/`dock`) with a "measured geometry" approach instead: never
// move `host` out of a single fixed container in the shell; instead give it
// `position: fixed` always, and on every mount/dock, read the target
// element's `getBoundingClientRect()` and set the host's `top/left/width/
// height` (and `z-index`) to match it, updating on resize/scroll. That keeps
// the host permanently attached to the SAME parent (no DOM move at all) while
// still visually appearing "docked" or "in the slot". This is a bigger,
// riskier change (scroll-tracking, resize observers) so it is deliberately
// NOT implemented here -- only sketched -- pending Dean's on-device verdict.

// ---- Pure state-machine helpers (node:test-covered directly) --------------
// Hoisted above the browser-only runtime below (same "pure helpers first"
// split common.js's router uses -- see test/unit/router-helpers.test.js) so
// the actual FULL/DOCKED/CLOSED decisions are verifiable without a DOM/
// browser harness (this codebase has none; see CONTRIBUTING.md).

// v1.406.1 switch-click (plan docs/exec-plans/active/2026-11-08-switch-click.md): does a media element hold anything a reset would
// drop? A reset (pause, removeAttribute('src') + load()) of an element that holds nothing changes nothing on the page, so it is
// skipped; a browser's element (a src) resets as before. Why it matters on the iPhone app (a HYPOTHESIS, not proven): native owns
// the sound there and the shared element and the sidecar are src-less, yet a switch from a seeded card (v1.406.0) ran their eight
// pause / src-removal / load() calls inside the tap's user gesture, and Dean heard a click on such a switch. The same click from a
// Search result, whose resets run at hydration exactly as on v1.405.0, is NOT explained by this; the app's own item swap is the
// other suspect (relayed to the iOS Root). The device check "Switch click (v1.406.1)" is the arbiter.
function mediaElementHoldsMedia(el) {
  if (!el) return false;
  if (typeof el.hasAttribute === 'function' && el.hasAttribute('src')) return true;
  if (el.currentSrc) return true;
  if (el.srcObject) return true;
  return typeof el.networkState === 'number' && el.networkState !== 0; // NETWORK_EMPTY: nothing loading, nothing loaded
}

// Is a `load(id, ...)` call an ADOPT (a pure reparent -- no `<video>` src/
// currentTime touch, no restart) rather than a genuine (re)load? True only
// when the requested id already matches what's currently loaded AND the
// controller isn't CLOSED (a CLOSED controller has released its source, so
// even a matching id always needs a fresh load).
function isAdoptLoad(currentId, requestedId, state) {
  return currentId != null && currentId === requestedId && state !== 'closed';
}

// v1.352 L1: an explicit start (`/watch?v=<id>&t=90`): the seconds to start at, 0 when it is at or
// past the end (never seek past the duration), null when there is none. `duration` may be unknown yet.
function resolveExplicitStart(t, duration) {
  if (typeof t !== 'number' || !isFinite(t) || t < 0) return null;
  var d = Number(duration);
  if (isFinite(d) && d > 0 && t >= d) return 0;
  return t;
}

// v1.344.2 (Dean, 2026-09-29: keep "the fidelity of the time, the position" between Watch and Listen,
// and a paused one stays paused): loading a chaptered file's BASE id while the player holds one of its
// `<id>::c<n>` rows (Listen -> Watch) re-opens the same media under another name, so it is a fresh load,
// never an adopt. Returns the place to carry, { t, paused }, or null (not that file, a live source, or
// no real position). The Watch -> Listen direction is music.js's handoffFrom.
function resolveBaseHandoff(prevId, nextId, t, paused, live) {
  if (live || typeof prevId !== 'string' || nextId == null) return null;
  var m = /^(.+)::c\d+$/.exec(prevId);
  if (!m || m[1] !== String(nextId)) return null;
  if (typeof t !== 'number' || !isFinite(t) || t <= 0) return null;
  return { t: t, paused: paused === true };
}

// v1.253 (Dean's listen<->watch mapping): an adopt reuses the loaded media
// untouched, but the SURFACE FLAVOR legitimately changes when the SAME media
// re-opens on a different surface - a Listen play stamps readerHref
// '/music?nowplaying=1' + resumeMode 'music'; tapping "Watch" then ADOPTS
// (same id), the stale readerHref survived, and the mini-bar tap returned to
// the Click player view (the return target always belonged to whichever surface last
// did a GENUINE load - Dean's "not fully mapped" device repro). Same
// carried-field contract as the adopt branch's browseCtx refresh: a caller
// that DECLARES a field owns it (music/podcasts/tv/read data carry real
// values; watch.js stamps null to claim the plain-video flavor); a caller
// that omits both (any legacy partial adopt call) changes nothing. Mutates
// and returns currentData - the shape the adopt branch consumes; pure over
// its inputs (no player state), so the binding is unit-testable.
// v1.317 gate r2 (adversary W1): `channelFolder` (the music view's "Go to
// channel" folder, read back by getCurrentMeta after a re-init) rides the
// same contract. Watch -> Listen re-opens the SAME id, so music's load ADOPTS
// and the watch load's data (which never declares the field) stayed - the
// row and the listen artist line died on the next re-init. Music always
// declares it (a string, '' = no channel); watch.js never does, so a Listen
// -> Watch adopt keeps it (harmless: resumeMode null ends isMusic).
// Tracker #237 (music follow-ups, 2026-09-24): the contract now covers the FULL surface-flavor
// set, enumerated from what the loaders pass (music.js loadTrack, podcasts.js, watch.js
// initWatch) - every field that says how the item is PRESENTED, how it ENDS or WHERE IT SAVES,
// never a field that drives the loaded media (type/duration/streamSrc/chapter offsets: the
// adopt keeps the media untouched, which is why adopt exists):
//   - presentation strings: title, channelName, folderName, album, albumKey, channelFolder,
//     artUrl, subId (getCurrentMeta, the music/podcasts re-init seeds, the lock screen);
//   - autoAdvanceViaTrackNav (the 'ended' cascade's queue branch vs the video autoplay path);
//   - progressEndpoint (v1.379.0, gate r1 adversary C1: a feed card saves through the feed's
//     forward-only route; the watch / podcasts page that ADOPTS the same media must save through
//     its own again - measured: a seek back on the watch page was refused as "backward" and the
//     place stopped following the user. Declared null by watch.js = the default /api/progress).
// MEASURED in headless Chromium before this: an audio item opened on the watch page, then
// /music?play=<id>, ADOPTED with the watch load's title / channel (the re-init read "file-a1
// Uploader"), album '' / albumKey '' (no album to rebuild) and no autoAdvanceViaTrackNav (the
// natural end took the VIDEO path and the album never advanced). Gate r1 (qa W2 = adversary W3):
// the reverse, Listen -> Watch, kept music's `autoAdvanceViaTrackNav: true`, so a watch-page end
// advanced through the watch context's track nav even with Autoplay OFF (the v1.253 ledger's
// known quirk, measured a2 -> a1, a3 -> a2); watch.js now DECLARES it false beside its
// readerHref/resumeMode null stamps, so that adopt clears it.
var ADOPT_FLAVOR_STRING_FIELDS = ['title', 'channelName', 'folderName', 'album', 'albumKey', 'channelFolder', 'artUrl', 'subId'];
// v1.382.0 (Feed settings D4 + D7; gate r1 adversary C1): a Feed card played "From the beginning" behind its saved place
// declares that place as a FLOOR (load data `placeFloorSec`): no progress save for that ITEM at or below it until playback
// passes it. The floor is the player's own state keyed by the SAVE id (the base media id a chapter track saves under), NOT a
// field of the load data: it must survive every later load of the same item - an adopt (Keep watching, the podcasts page)
// AND a fresh load of a slice of it (Listen's `<id>::cN`, Watch from Listen), which replace the load data. Measured in r1: a
// floor on the load data was dropped by Listen's fresh load and music's chapter save moved the place from 25 s to 24.3 s.
// A load that DECLARES `placeFloorSec` (every Feed card) sets or clears it; a load of another item, or a close, ends it.
function validPlaceFloor(v) {
  return typeof v === 'number' && isFinite(v) && v > 0 ? v : undefined;
}
// The id a load's progress saves under (saveProgressToServer's own rule: a chapter track saves under its base file id).
function placeFloorSaveId(id, data) {
  return data && typeof data.chapterStartSec === 'number' && data.baseMediaId ? String(data.baseMediaId) : String(id);
}
// The floor after a load of (saveId, data): { id, sec } or null.
function nextPlaceFloor(floor, saveId, data) {
  if (data && Object.prototype.hasOwnProperty.call(data, 'placeFloorSec')) {
    var sec = validPlaceFloor(data.placeFloorSec);
    return sec === undefined ? null : { id: saveId, sec: sec };
  }
  return floor && floor.id === saveId ? floor : null;
}
// May a save of `saveId` at `time` go out? Not at or below the floor (the forward-only rule's boundary: an equal position is
// not a move). Returns { allow, floor }: the first save past the floor ends it for good.
function placeFloorAllows(floor, saveId, time) {
  if (!floor || floor.id !== String(saveId)) return { allow: true, floor: floor || null };
  if (!(typeof time === 'number' && isFinite(time) && time > floor.sec)) return { allow: false, floor: floor };
  return { allow: true, floor: null };
}
function applyAdoptFlavor(currentData, data) {
  if (!currentData || !data) return currentData;
  if (Object.prototype.hasOwnProperty.call(data, 'readerHref')) {
    currentData.readerHref = (typeof data.readerHref === 'string' && data.readerHref) ? data.readerHref : undefined;
  }
  if (Object.prototype.hasOwnProperty.call(data, 'resumeMode')) {
    currentData.resumeMode = (typeof data.resumeMode === 'string' && data.resumeMode) ? data.resumeMode : undefined;
  }
  if (Object.prototype.hasOwnProperty.call(data, 'progressEndpoint')) {
    currentData.progressEndpoint = (typeof data.progressEndpoint === 'string' && data.progressEndpoint) ? data.progressEndpoint : undefined;
  }
  // v1.380.0: the progress gate belongs to the surface that DECLARED it (a Feed card); a surface that adopts the same media
  // without declaring one (the watch page) must not inherit the feed's - it would never save.
  currentData.progressGate = (typeof data.progressGate === 'function') ? data.progressGate : undefined;
  currentData.playedSec = (typeof data.playedSec === 'function') ? data.playedSec : undefined;
  for (var f = 0; f < ADOPT_FLAVOR_STRING_FIELDS.length; f++) {
    var key = ADOPT_FLAVOR_STRING_FIELDS[f];
    if (Object.prototype.hasOwnProperty.call(data, key)) {
      currentData[key] = (typeof data[key] === 'string') ? data[key] : undefined;
    }
  }
  if (Object.prototype.hasOwnProperty.call(data, 'autoAdvanceViaTrackNav')) {
    currentData.autoAdvanceViaTrackNav = data.autoAdvanceViaTrackNav === true;
  }
  return currentData;
}

// v1.304 handoff modality: which SURFACE flavor a progress ping should stamp,
// derived from the loaded item's resumeMode. 'music'/'podcast' are the
// audio/listening surfaces (the Click/music and podcasts skins, and a VIDEO
// played via Listen - which stamps resumeMode 'music'); 'tv', plain video
// (null/absent), and anything else are watched. The presence store defaults a
// missing value to 'watch', so only 'listen' is load-bearing - but returning
// both spellings keeps the single ping writer branch-free. Pure over its one
// input, so the resume-in-the-right-player rule is unit-bindable without a
// browser (the INERT-FEATURE guard: this helper's output is the field the
// server routes on).
function presenceSurfaceForResumeMode(resumeMode) {
  return (resumeMode === 'music' || resumeMode === 'podcast') ? 'listen' : 'watch';
}

// Should leaving `fromView` for `toView` dock the persistent player? This is
// the pure half of `applyPlayerTransition` (public/js/common.js) -- only
// ever true when actually leaving the watch view for a DIFFERENT known view.
// The caller additionally guards on "is anything loaded" (see `dock()`,
// which no-ops when nothing is loaded/already docked/closed) -- that half is
// state, not a pure function of the two view names, so it stays in `dock()`.
function shouldDockOnTransition(fromView, toView) {
  // v1.39.0: 'read' joins 'watch' as a view that hosts the FULL player (book
  // narration mounts FULL into the reader's #player-slot). v1.44: 'music' joins
  // them (a track mounts FULL into /music's #player-slot). Leaving ANY of these
  // for a different view docks the persistent host into the shell #player-dock
  // so playback survives the #view-root swap (Dean: tapping Home while a track
  // plays keeps the mini-player going); staying in the same view adopts instead
  // of docking. v1.71: 'podcasts' joins them (the expanded now-playing view
  // mounts FULL into /podcasts' #player-slot). MUST match common.js's copy.
  // v1.379.0: 'feed' joins them (the card stack hosts the player FULL in a card's slot).
  return (fromView === 'watch' || fromView === 'read' || fromView === 'music' || fromView === 'podcasts' || fromView === 'feed') && typeof toView === 'string' && toView !== fromView;
}

// The FULL/DOCKED/CLOSED transition a NAVIGATION (not a direct dock [x]/tap
// gesture) should produce, given the state immediately before it. Mirrors
// the exec plan's state table; a thin summary of the same rules `dock()`/
// `load()` apply for real via DOM side effects. `hasMedia` is whether a
// media id is currently loaded (`currentId != null`). CLOSE is deliberately
// never a return value here -- closing is only ever a direct user action on
// the dock's `[x]`, never a side effect of navigating.
function nextPlayerState(fromView, toView, currentState, hasMedia) {
  if (!hasMedia || currentState === 'closed') return 'closed'; // nothing loaded -- navigation never produces a dock
  if (shouldDockOnTransition(fromView, toView)) return 'docked';
  if (toView === 'watch') return 'full'; // entering/returning to watch always ends up FULL (load()'s adopt path reparents in place)
  return currentState; // watch -> watch (different media) or an unrecognized transition: unchanged by this hook
}

// Should this PWA-lifecycle event pause + persist the currently-loaded media
// (FR-5, T4)? Dean's locked "smart" behavior (2026-07-06): backgrounding the
// whole app pauses+persists a playing VIDEO (so it doesn't keep going
// invisibly), but lets playing AUDIO/background-music keep going (lock-
// screen/screen-off background audio is a core use case, not a bug). A true
// close/unload ends the audio session anyway once the page is torn down --
// there is nothing further for this decision to do in that case beyond not
// fighting it. `eventType` is one of 'pagehide' | 'freeze' |
// 'visibilitychangeHidden' (an unrecognized type is always false -- this
// helper is only ever consulted from those three listeners, so an unknown
// value indicates a caller bug, not a real lifecycle transition). `ctx.isAudio`
// is whether the CURRENTLY LOADED media is audio (not video); `ctx.isPlaying`
// is whether it is currently playing (a paused/never-started player has
// nothing to pause or persist -- a deliberate no-op).
//
// FR-8(a) (TG, v1.22.0, AC55-AC57): `ctx.isMobile` scopes the VIDEO branch to
// mobile/PWA form factors only -- reusing the SAME `isMobileFormFactor()`
// signal FR-1 introduces (AC78, never a second/divergent "is this mobile"
// implementation; see the call site, `handleBackgroundLifecycle` below). On
// DESKTOP, backgrounding the tab (switching tabs, a second monitor, minimizing)
// no longer pauses a playing video -- Dean's cross-tab-playback ask -- while
// the existing MOBILE "smart" behavior (pause+persist a backgrounded video,
// keep audio going) is completely unchanged (AC57). Audio stays exempt either
// way via the `ctx.isAudio` check above, untouched.
var LIFECYCLE_PAUSE_EVENTS = { pagehide: true, freeze: true, visibilitychangeHidden: true };
function shouldPauseForLifecycleEvent(eventType, ctx) {
  if (!LIFECYCLE_PAUSE_EVENTS[eventType]) return false;
  if (!ctx || !ctx.isPlaying) return false; // nothing playing -- no-op
  // Native-controls lifecycle guard (mobile-native-controls round): a VIDEO
  // actually presenting in the OS's native fullscreen/PiP surface (iOS
  // `webkitDisplayingFullscreen`/`webkitPresentationMode ===
  // 'picture-in-picture'`, or the standard Fullscreen/Picture-in-Picture
  // APIs -- see `inNativeFullscreen()`) is the one reachable path to real
  // iOS background-audio-for-video: never auto-pause it here. This is
  // deliberately checked BEFORE the `isAudio`/`isMobile` verdict below, so it
  // applies uniformly regardless of media type -- in practice `ctx.
  // inNativePresentation` is only ever true for video (audio has no native
  // fullscreen/PiP surface), so this is a no-op widening for audio, not a
  // behavior change. Inline (non-fullscreen) playback is completely
  // unaffected: `ctx.inNativePresentation` is false there, so mobile inline
  // video still pauses+persists exactly as before, and audio still keeps
  // playing via the `isAudio` check below either way.
  if (ctx.inNativePresentation) return false;
  if (ctx.isAudio) return false; // audio/background-music: keep playing in the background
  return !!ctx.isMobile; // video: pause + persist only on mobile/PWA form factors (desktop keeps playing across tabs)
}

// PART A (player-lifecycle round, force-quit background-audio fix): should a
// PWA-lifecycle event RELEASE (stop + tear down the OS media/audio session)
// the currently-loaded media, on top of whatever `shouldPauseForLifecycleEvent`
// above already decides? `shouldPauseForLifecycleEvent` intentionally lets a
// playing AUDIO track (and a native-fullscreen/PiP VIDEO) keep running when
// the app is merely BACKGROUNDED -- that's the whole point of FR-5's "smart"
// behavior and must never regress. But a real hard-kill (force-quit, not a
// bfcache-suspend) has no such exemption: nothing will ever run again to stop
// it, so the audio session should be released rather than left dangling.
//
// The ONE lifecycle signal that reliably distinguishes "genuinely going away"
// from "merely suspended, may resume" is `pagehide`'s own `event.persisted`
// flag: `true` means the page is entering the back/forward cache (it may
// resume exactly where it left off -- releasing here would be wrong, and
// would also fight `pageshow`'s eventual resume); `false` means a true,
// terminal unload (tab/app closed, navigated away for good). `freeze` and a
// `visibilitychange`-to-hidden are both routine backgrounding, not unload
// signals at all, so neither ever qualifies here even though both feed
// `shouldPauseForLifecycleEvent` above -- this is a strictly ADDITIVE check,
// never a replacement for the pause decision.
function shouldReleaseForLifecycleEvent(eventType, ctx) {
  if (eventType !== 'pagehide') return false;
  return !!ctx && ctx.persisted === false;
}

// ---- Background audio for video (v1.27.0, EXPERIMENTAL, default OFF) ------
// On iOS, an inline (non-fullscreen) mobile <video> is suspended the moment
// the app backgrounds -- `shouldPauseForLifecycleEvent` above pauses it
// cleanly (today's behavior, unchanged). When the `backgroundAudioForVideo`
// setting is ON, that exact case instead hands off to a hidden <audio>
// element playing an audio-only extraction of the same item, video-site-
// Premium-style, then swaps back on foreground. This is a small, explicit
// state machine (mirrors `shouldPauseForLifecycleEvent`'s own "pure
// decision, impure caller" split) so the transition table is directly
// node:test-able with no DOM/browser harness -- see
// `attemptBackgroundAudioHandoff`/`handleForegroundSwapBack` in the
// browser-only runtime below for where it's actually driven.
var BG_AUDIO_STATES = {
  INLINE_VIDEO: 'inline_video',       // the normal, default state -- <video> is the active surface
  HANDING_OFF: 'handing_off',         // a handoff has been triggered; audio.play() is in flight
  BACKGROUND_AUDIO: 'background_audio', // the hidden <audio> element is the active, playing surface
};

// Pure: (state, event, ctx) -> next state. `event` is one of:
//   'BACKGROUND'         -- a background-lifecycle event wants to hand off;
//                            `ctx.eligible` (from `shouldHandOffToBackgroundAudio`,
//                            below) decides whether this actually transitions.
//   'HANDOFF_SUCCEEDED'  -- the hidden audio element's play() promise resolved.
//   'HANDOFF_FAILED'     -- the hidden audio element's play() promise rejected
//                            (e.g. the iOS gesture wall) -- the caller has
//                            already fallen back to today's pause behavior by
//                            this point; this only resets the state machine.
//   'FOREGROUND'          -- the app returned to the foreground (SWAP_BACK).
//   'TEARDOWN'            -- a genuine new load(), close(), or a force-close
//                            release -- always resets to INLINE_VIDEO.
// Any (state, event) pair not explicitly handled below returns `state`
// unchanged (a deliberate no-op, never a thrown error) -- mirrors this
// file's other pure helpers' "unrecognized input never crashes" discipline.
function nextBackgroundAudioState(state, event, ctx) {
  switch (event) {
    case 'BACKGROUND':
      return (state === BG_AUDIO_STATES.INLINE_VIDEO && ctx && ctx.eligible)
        ? BG_AUDIO_STATES.HANDING_OFF : state;
    case 'HANDOFF_SUCCEEDED':
      return state === BG_AUDIO_STATES.HANDING_OFF ? BG_AUDIO_STATES.BACKGROUND_AUDIO : state;
    case 'HANDOFF_FAILED':
      return state === BG_AUDIO_STATES.HANDING_OFF ? BG_AUDIO_STATES.INLINE_VIDEO : state;
    case 'FOREGROUND':
      return (state === BG_AUDIO_STATES.BACKGROUND_AUDIO || state === BG_AUDIO_STATES.HANDING_OFF)
        ? BG_AUDIO_STATES.INLINE_VIDEO : state;
    case 'TEARDOWN':
      return BG_AUDIO_STATES.INLINE_VIDEO;
    default:
      return state;
  }
}

// Pure eligibility gate, DELIBERATELY excluding `isPlaying`/mobile/video/
// native-presentation -- those are each trigger's OWN responsibility to
// check before ever consulting this shared gate (see the two call sites
// below). Originally consulted from EXACTLY one place -- INSIDE
// `handleBackgroundLifecycle`'s `shouldPauseForLifecycleEvent(...)` truthy
// branch, where every one of those preconditions already held by
// construction. F-D (v1.27.1) added a SECOND call site,
// `handlePossibleIOSPrePauseHandoff` (wired on `mediaPlayer`'s own 'pause'
// event, below): investigation found iOS can system-pause an inline video
// BEFORE `visibilitychangeHidden` ever fires, so `ctx.isPlaying` is already
// false by the time `handleBackgroundLifecycle` runs its own gate -- the
// handoff was never even attempted for that specific interleaving. Both call
// sites re-derive their OWN preconditions independently (video-only, mobile
// form factor -- F4, two-reviewer gate, v1.27.1 post-release: explicit in
// BOTH triggers now, never left as an implicit coupling in either -- not
// already native-presenting, not already mid-handoff) and only THEN consult
// this shared setting/status/state-machine gate, so it stays the single
// source of truth for "is background audio itself eligible right now" no
// matter which trigger fired.
function shouldHandOffToBackgroundAudio(ctx) {
  if (!ctx || !ctx.settingOn) return false;
  if (ctx.audioStatus !== 'ready') return false;
  return ctx.bgAudioState === BG_AUDIO_STATES.INLINE_VIDEO;
}

// v1.121 (Dean, the lock-blip tuning): pure gate for the POSITION PRE-SYNC --
// periodically nudging the (paused, pre-armed) background-audio sidecar's
// currentTime to track the playing video, so its buffer window follows the live
// position and the handoff's seek (attemptBackgroundAudioHandoff's
// `bgAudioEl.currentTime = resumeTime`) lands in an ALREADY-BUFFERED range
// instead of fetching at lock-time. All SIX conditions required, fail-safe
// false on garbage:
//   - presyncOn: the NEW experimental setting (bgAudioSyncPosition) -- Dean's
//     kill-switch; a disabled install never pays the periodic range-requests.
//   - bgAudioOn + statusReady: the same eligibility the handoff itself needs --
//     no point warming a sidecar that could never be handed off to (and the
//     F3b invariant: never touch /audio/:id with the feature off).
//   - mobile + isVideo: the handoff only exists for mobile video.
//   - INLINE_VIDEO only: NEVER while HANDING_OFF/BACKGROUND_AUDIO -- a sync
//     then would SCRUB the element that is actually playing (or about to).
function shouldPresyncBgAudio(ctx) {
  var c = ctx || {};
  return !!(c.presyncOn && c.bgAudioOn && c.statusReady && c.mobile && c.isVideo
    && c.bgAudioState === BG_AUDIO_STATES.INLINE_VIDEO);
}

// Pure (v1.27.2, pre-pause candidate bridge): is a previously-armed
// pre-pause candidate still fresh enough for the arriving
// `visibilitychangeHidden` to consume it as "iOS system-paused us on the
// way to background"? `candidateAt` is the arming timestamp (0/absent =
// never armed); `windowMs` defaults to PRE_PAUSE_CANDIDATE_WINDOW_MS at the
// impure call site -- injectable here for deterministic tests. Malformed
// input never throws: non-finite/nonpositive values simply read as "not
// fresh" (fail safe -- no handoff, today's plain pause).
function isFreshPrePauseCandidate(candidateAt, nowMs, windowMs) {
  if (typeof candidateAt !== 'number' || !isFinite(candidateAt) || candidateAt <= 0) return false;
  if (typeof nowMs !== 'number' || !isFinite(nowMs)) return false;
  if (typeof windowMs !== 'number' || !isFinite(windowMs) || windowMs <= 0) return false;
  var age = nowMs - candidateAt;
  return age >= 0 && age <= windowMs;
}

// ---- Lock-to-audio phase 1 (MEASURE): the background-audio timing log -------
// Dean (2026-09-24): with "Background audio for video" ON, what still fails is
// the audio GAP at lock. iOS pauses the video before any page code runs, so a
// switch can shrink the gap but never remove it; the next build is chosen from
// his iPhone's numbers. One RECORD per hide cycle (lock, app switch, tab
// switch) of a playing mobile VIDEO: `t` is the wall clock (Date.now) at the
// first hide event and every mark is a performance.now() offset in ms from it
// (negative = before it, e.g. iOS's own pause of the video). Device-local, OFF
// by default, collected only while the Setup toggle is on; the last
// BG_TIMING_LOG_CAP records live in localStorage and Setup > Experimental
// renders them. Both keys MUST match setup.js (BG_TIMING_ENABLED_KEY /
// BG_TIMING_LOG_KEY), the cross-file string-literal convention.
var BG_TIMING_ENABLED_STORAGE_KEY = 'filetube_bg_timing_log_enabled';
var BG_TIMING_LOG_STORAGE_KEY = 'filetube_bg_timing_log';
var BG_TIMING_LOG_CAP = 20;

function bgTimingNum(v) {
  return (typeof v === 'number' && isFinite(v)) ? v : null;
}
function bgTimingSpan(later, earlier) {
  var a = bgTimingNum(later);
  var b = bgTimingNum(earlier);
  return (a === null || b === null) ? null : Math.round(a - b);
}

// Pure: the derived numbers the Setup readout shows, from one raw record.
// Stored on the record (`m`) at every write, so the readout never re-derives.
//   hideToAudioMs    first hide event -> the sidecar's first real currentTime
//                    advance (the first-audible-progress proxy; timeupdate
//                    granularity makes it an UPPER bound)
//   hideToPlayingMs  first hide event -> the sidecar's 'playing' event
//   pauseToPlayingMs the video stopping (its 'pause' event or our own pause()
//                    call, whichever came first; iOS's system pause is usually
//                    BEFORE the hide) -> the sidecar's 'playing'
//   silenceMs        the video stopping -> the sidecar's first advance (the gap
//                    Dean hears, as closely as a web page can see it)
//   playCallToPlayingMs  our play() call -> 'playing' (the element's own start-up)
//   driftSec         the sidecar's position at 'playing' minus the video
//                    position handed over (+ = audio resumed AHEAD of the video)
//   backMs           return: visible again -> the video moving again
//   outcome          ok | playing | pending | failed:<error> | skipped:<reason> | no-handoff
function bgTimingMetrics(rec) {
  var r = rec || {};
  var ret = r.ret || {};
  var stops = [bgTimingNum(r.pause), bgTimingNum(r.pauseCall)].filter(function (v) { return v !== null; });
  var stoppedAt = stops.length ? Math.min.apply(null, stops) : null;
  var videoPos = bgTimingNum(r.resumeTime) !== null ? r.resumeTime : bgTimingNum(r.pausePos);
  var startPos = bgTimingNum(r.startPos);
  var outcome;
  if (r.decision && r.decision.eligible === false) outcome = 'skipped:' + (r.decision.reason || 'unknown');
  else if (r.err) outcome = 'failed:' + r.err;
  else if (bgTimingNum(r.advance) !== null) outcome = 'ok';
  else if (bgTimingNum(r.playing) !== null) outcome = 'playing';
  else if (bgTimingNum(r.playCall) !== null) outcome = 'pending';
  else outcome = 'no-handoff';
  return {
    hideToAudioMs: bgTimingSpan(r.advance, 0),
    hideToPlayingMs: bgTimingSpan(r.playing, 0),
    pauseToPlayingMs: bgTimingSpan(r.playing, stoppedAt),
    silenceMs: bgTimingSpan(r.advance, stoppedAt),
    playCallToPlayingMs: bgTimingSpan(r.playing, r.playCall),
    driftSec: (startPos !== null && videoPos !== null) ? Math.round((startPos - videoPos) * 100) / 100 : null,
    backMs: bgTimingSpan(bgTimingNum(ret.videoAdvance) !== null ? ret.videoAdvance : ret.videoPlaying, ret.visible),
    outcome: outcome,
  };
}

// Pure: the ring-buffer write. A record re-written as it gains marks (same
// `id`) is replaced IN PLACE (the log stays in hide order); a new one is
// appended; only the newest `cap` survive. Garbage entries are dropped.
function appendBgTimingRecord(log, rec, cap) {
  var out = Array.isArray(log) ? log.filter(function (r) { return r && typeof r === 'object'; }) : [];
  var at = -1;
  for (var i = 0; i < out.length; i++) { if (out[i].id === rec.id) { at = i; break; } }
  if (at >= 0) out[at] = rec; else out.push(rec);
  var n = (typeof cap === 'number' && cap > 0) ? Math.floor(cap) : BG_TIMING_LOG_CAP;
  return out.length > n ? out.slice(out.length - n) : out;
}

// F3b (two-reviewer follow-up, v1.27.0): a tiny (52-byte), LOCAL, silent
// mono 8-bit/8kHz PCM WAV clip (8 samples of silence), inlined as a `data:`
// URI so `primeBackgroundAudioElement` (below) can "bless" `bgAudioEl` for a
// later gesture-less `.play()` WITHOUT ever touching the network -- no
// request to `/audio/:id`, and therefore no chance of enqueuing a
// server-side FFmpeg extraction, on every mobile video's first gesture. This
// matters even when the `backgroundAudioForVideo` setting is OFF (the
// default): `bgAudioEl` used to be pre-pointed at the REAL `/audio/:id` URL
// unconditionally (see setupForMedia's OLD comment, removed) and priming
// used to play THAT, so a disabled install still paid for real extraction
// jobs + shared-LRU-cache churn on every mobile video watch. iOS's
// autoplay-gesture unlock is scoped to the <audio> ELEMENT itself, not
// whatever `src` it happened to be playing when unlocked -- so blessing the
// element with this inert clip is exactly as effective for a LATER real
// handoff (`attemptBackgroundAudioHandoff`, the ONLY other `bgAudioEl.src`
// assignment site, which swaps in the real `/audio/:id` URL at THAT point,
// already gated on the setting being on) as priming with the real audio
// ever was.
var SILENT_PRIME_SRC = 'data:audio/wav;base64,UklGRiwAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQgAAACAgICAgICAgA==';

// v1.161.4 (Dean): a runtime-built silent WAV data URI of arbitrary length. The
// background keep-alive (v1.161.3) originally looped SILENT_PRIME_SRC, but that is
// an ~1ms (8-sample) clip - as a keep-alive it restarts its loop ~1000x/second,
// and iOS throttles that in the background so the keep-alive sustained only ONE
// pause/resume cycle before the process was reclaimed (Dean's device report:
// "worked after the first pause/play but then stopped"). A long, rarely-restarting
// silent clip reads to iOS as sustained audio. 8-bit mono PCM, every sample = 128
// (unsigned silence). Pure + exported; encodes via btoa in BOTH the browser and
// node:test (btoa is a Node global) - no Buffer (which the browser ruleset rejects).
function buildSilentWavDataUri(seconds, sampleRate) {
  var rate = (sampleRate > 0) ? Math.floor(sampleRate) : 8000;
  var n = Math.max(1, Math.floor(((seconds > 0) ? seconds : 1) * rate)); // 8-bit mono sample bytes
  var buffer = new ArrayBuffer(44 + n);
  var view = new DataView(buffer);
  var bytes = new Uint8Array(buffer);
  function putStr(off, s) { for (var i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); }
  putStr(0, 'RIFF'); view.setUint32(4, 36 + n, true); putStr(8, 'WAVE');
  putStr(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate, true); view.setUint16(32, 1, true); view.setUint16(34, 8, true);
  putStr(36, 'data'); view.setUint32(40, n, true);
  for (var k = 0; k < n; k++) bytes[44 + k] = 128;
  var bin = '';
  for (var m = 0; m < bytes.length; m++) bin += String.fromCharCode(bytes[m]);
  // btoa exists in the browser AND in node:test (Node 16+ global), so no Buffer
  // fallback is needed - and Buffer would trip the browser ruleset's no-undef.
  return 'data:audio/wav;base64,' + ((typeof btoa === 'function') ? btoa(bin) : '');
}

// D2 (v1.24.0, T13): the resume threshold, in seconds, applied by
// `shouldShowResumeOverlay` below. UI pass sweep S3 (D8.2): saved progress AT
// OR ABOVE this is ANNOUNCED: in auto mode it resumes WITH the "Resumed at 12:34 -
// Start over" toast, in ask mode (v1.363) it opens the "Resume playback?" prompt;
// progress below it (and over 5s) resumes silently in both modes (the resume itself
// never depended on the threshold, only whether it is announced). Configurable via the Setup page's "Playback" section
// (`RESUME_THRESHOLD_STORAGE_KEY` below); this is just the fallback default.
var DEFAULT_RESUME_THRESHOLD_SECONDS = 60;

// D2 (v1.24.0, T13): pure validator for a RAW (string/number/null/undefined)
// resume-threshold value -- either a `localStorage`-read raw string (see
// `getStoredResumeThreshold` below) or a caller-supplied `ctx.threshold` that
// hasn't been pre-validated. Mirrors `clampVolume`'s "garbage/missing ->
// documented fallback, never a silent NaN/negative" contract: anything that
// doesn't parse to a finite, non-negative number (missing, `localStorage`
// disabled, a corrupt/tampered value, a stray negative) falls back to
// `DEFAULT_RESUME_THRESHOLD_SECONDS`; a genuine `0` (a user opting into
// "always prompt, even for 1s of progress") is valid and passed through.
// This is the SINGLE source of truth both `shouldShowResumeOverlay` (when no
// -- or an invalid -- `ctx.threshold` is supplied) and the live
// `localStorage` reader below fall back through, so the two can never
// disagree on what "missing/garbage" resolves to.
function resolveResumeThreshold(raw) {
  var n = typeof raw === 'number' ? raw : parseFloat(raw);
  if (!isFinite(n) || n < 0) return DEFAULT_RESUME_THRESHOLD_SECONDS;
  return n;
}

// Should this load's resume be ANNOUNCED (FR-4b, T3; threshold made
// configurable in D2, v1.24.0, T13; UI pass sweep S3, D8.2: the answer picks the
// "Resumed at" toast in auto mode, v1.363: the "Resume playback?" prompt in ask mode -
// the name is the pre-D8.2 one, when it only ever opened the modal)? True whenever there's saved progress AT
// OR ABOVE the configurable threshold (`ctx.threshold`, default ~60s, see
// `DEFAULT_RESUME_THRESHOLD_SECONDS`/`resolveResumeThreshold` above) --
// UNLESS this specific load was reached by autoplay advancing to the next
// video (see `handleAutoplayNext`, which sets the one-shot
// `autoplayAdvancePending` flag immediately before navigating; `load()` then
// captures it into a per-load snapshot at load START -- see
// `captureAutoplayAdvanceForLoad` -- which `handleResumePlayback` reads). An
// autoplay-advanced load resumes with neither the "Resumed at" toast nor the prompt
// and just plays on, so the autoplay flow is never interrupted.
// A normal navigation (autoplayAdvance falsy) to a video with saved progress
// is announced against the (configurable) threshold instead of a fixed 5s. Deliberately NOT
// keyed off the `autoplayNext` SETTING itself: a manual navigation while the
// setting happens to be ON must still be announced (see the exec plan's
// "Alternatives considered"). `ctx.threshold` is expected to be READ LIVE
// from `localStorage` by the caller at decision time (see
// `getStoredResumeThreshold` below, called fresh from `handleResumePlayback`
// on every load) -- NEVER cached at module load -- so a change on the Setup
// page takes effect on the very next video open, no page reload required.
function shouldShowResumeOverlay(ctx) {
  var savedProgress = (ctx && ctx.savedProgress) || 0;
  var autoplayAdvance = !!(ctx && ctx.autoplayAdvance);
  var threshold = resolveResumeThreshold(ctx && ctx.threshold);
  // A resume prompt only makes sense against GENUINE saved progress: a
  // never-watched video (savedProgress 0) must never prompt, even when the
  // user has opted the threshold down to 0 ("always prompt") -- without this
  // `> 0` guard, `0 >= 0` would surface a pointless "Resume at 0:00" overlay
  // on every fresh video for anyone who set the threshold to 0 (v1.24.4 gate).
  return savedProgress > 0 && savedProgress >= threshold && !autoplayAdvance;
}

// v1.44 music SMART RESUME (the >10-min rule, ONE pure helper). A music track
// restarts from the TOP by default -- a song is meant to be heard whole -- but
// a LONG track (a mix, DJ set, or long-form piece) resumes mid-track like a
// video. `ctx.durationSeconds` is the track's own duration; the threshold
// defaults to 600s (10 min). Returns true iff the track should resume at its
// saved position rather than restart. A missing/NaN duration -> restart (the
// safe default: a song we can't size is treated as a song, not a mix).
var MUSIC_MIDTRACK_RESUME_THRESHOLD_SECONDS = 600;
function shouldResumeMidTrack(ctx) {
  var dur = Number(ctx && ctx.durationSeconds);
  var threshold = Number(ctx && ctx.thresholdSeconds);
  if (!isFinite(threshold) || threshold <= 0) threshold = MUSIC_MIDTRACK_RESUME_THRESHOLD_SECONDS;
  if (!isFinite(dur) || dur <= 0) return false;
  return dur > threshold;
}

// v1.363 (Dean's rulings R1-R3): the resume mode, the countdown and the dock rules. The
// "Resume playback?" prompt (v1.24 / v1.132 / v1.161, replaced by auto-resume + a toast in the
// UI pass, D8.2) is back as a Settings choice beside today's auto-resume. Everything below is
// pure and exported for node:test; the DOM half reads each stored value LIVE at the decision.
//
// The mode (`filetube_resume_mode`): ONLY the literal 'ask' selects the prompt; absent,
// garbage and 'auto' are today's auto-resume, so nobody who never chooses sees a change.
function resolveResumeMode(raw) {
  return raw === 'ask' ? 'ask' : 'auto';
}

// The countdown config from the two raw stored values (read LIVE at every prompt). Absent or
// garbage enabled-flag -> ON (only the literal '0' the Settings switch writes turns it off);
// absent or garbage action -> 'resume' (only the literal 'beginning' selects start-over).
function resolveResumeCountdownConfig(rawEnabled, rawAction) {
  return {
    enabled: rawEnabled !== '0',
    action: rawAction === 'beginning' ? 'beginning' : 'resume',
  };
}

// The countdown length in seconds: an integer clamped to [0, 30]; absent or garbage -> 5.
// ZERO is special: with the countdown on, 0 acts at once with no prompt at all.
var RESUME_COUNTDOWN_SECONDS_DEFAULT = 5;
var RESUME_COUNTDOWN_SECONDS_MAX = 30;
function resolveResumeCountdownSeconds(raw) {
  var n = parseInt(raw, 10);
  if (!isFinite(n)) return RESUME_COUNTDOWN_SECONDS_DEFAULT; // absent/garbage
  if (n < 0) return 0;
  if (n > RESUME_COUNTDOWN_SECONDS_MAX) return RESUME_COUNTDOWN_SECONDS_MAX;
  return n;
}

// The armed button's ticking label, e.g. "Resume · 4". One builder so the arm and every tick
// can never drift in format.
function resumeCountdownLabel(baseLabel, secondsLeft) {
  return String(baseLabel) + ' · ' + secondsLeft;
}

// D3 (v1.24.0, R3): what a pending prompt does given where the host is. The docked mini-player
// (160/280px) is too small to read or tap a two-button choice, so DOCKED resumes instead of
// asking; FULL asks. 'none' = no decision pending.
function resolveDockedResumeAction(ctx) {
  var opts = ctx || {};
  if (!opts.resumeDecisionPending) return 'none';
  return opts.dockState === 'docked' ? 'auto-resume' : 'prompt';
}

// v1.24.5 (R3): the opposite ordering. A prompt already showing when the host docks must not
// strand a full-size prompt in the mini-player: dock() dismisses it and resumes, exactly what
// would have happened had the decision been made after docking.
function resolveDockTransitionResumeAction(ctx) {
  var opts = ctx || {};
  return opts.resumeOverlayVisible ? 'dismiss-and-auto-resume' : 'none';
}

// The ONE pure resume decision for a plain video load (UI pass D8.2, extended v1.363 with the
// mode). Returns { action: 'resume' | 'start' | 'prompt', toast: boolean }:
//   - no announced progress, over 5s     -> resume, quiet (both modes, unchanged since D2);
//   - none                               -> start (from 0);
//   - announced (> 0, at/over the threshold, not an autoplay advance):
//       auto mode -> resume, with the "Resumed at" toast unless DOCKED;
//       ask mode  -> DOCKED: resume (never a prompt); countdown on with length 0: the default
//                    action at once ('resume', or 'start' with `restart: true` = from the
//                    beginning, saved position cleared), no prompt; otherwise 'prompt'.
// `ctx.countdown` = { enabled, action, seconds } as the stored readers resolve them.
// The caller applies it through the EXISTING seek (resumeDirectly, or the start-over path).
function resolveResumeStart(ctx) {
  var savedProgress = Number(ctx && ctx.savedProgress) || 0;
  if (shouldShowResumeOverlay(ctx)) {
    var docked = !!(ctx && ctx.dockState === 'docked');
    if (resolveResumeMode(ctx && ctx.mode) !== 'ask') return { action: 'resume', toast: !docked };
    if (resolveDockedResumeAction({ dockState: ctx && ctx.dockState, resumeDecisionPending: true }) === 'auto-resume') {
      return { action: 'resume', toast: false };
    }
    var cd = (ctx && ctx.countdown) || {};
    if (cd.enabled !== false && resolveResumeCountdownSeconds(cd.seconds) === 0) {
      return cd.action === 'beginning' ? { action: 'start', toast: false, restart: true } : { action: 'resume', toast: false };
    }
    return { action: 'prompt', toast: false };
  }
  if (savedProgress > 5) return { action: 'resume', toast: false };
  return { action: 'start', toast: false };
}

// v1.50 (Dean): the resume keyboard shortcuts. `ctx.promptVisible` = the "Resume playback?"
// prompt is up: R = Resume, S = Start from beginning. `ctx.overlayVisible` = the "Resumed at"
// toast is up: S = Start over (R has nothing to do, the load already resumed). Pure decision
// table (exported for node:test); the DOM listener routes the verdict through the REAL
// buttons' .click(), so the keyboard path and the click path can never diverge. Deliberately
// NOT folded into the main FULL-only shortcut switch: that switch early-returns on a focused
// BUTTON (same reasoning as the audio-expand Escape listener). No Escape binding: "dismiss"
// is ambiguous between the two choices.
function resolveResumeShortcutAction(ctx) {
  var opts = ctx || {};
  if (!opts.overlayVisible && !opts.promptVisible) return 'none';
  if (opts.hasModifier) return 'none';
  if (opts.isTypingContext) return 'none';
  var key = String(opts.key || '');
  if (opts.promptVisible && (key === 'r' || key === 'R')) return 'resume';
  if (key === 's' || key === 'S') return 'restart';
  return 'none';
}

// v1.50 (Dean, item 6): the rotate-to-landscape auto-fullscreen now requires
// the media to actually be PLAYING. Before this, `onOrientationChange` fired
// enterFullscreen() on ANY landscape rotation while the player was FULL --
// even paused, even before a first play -- which fought the new bounded
// landscape layout: rotating a phone to read the page sideways yanked a
// paused player fullscreen. Rotating while playing keeps the immersive
// auto-fullscreen exactly as before; the caller's `state !== STATE_FULL`
// guard (a DOCKED mini-player never yanks fullscreen) stays where it is.
// Pure + exported for node:test.
function shouldAutoFullscreenOnRotate(ctx) {
  var opts = ctx || {};
  return !!(opts.landscape && !opts.inFullscreen && opts.playing);
}

// v1.118 (Dean): CUSTOM-mode mobile video makes OUR faux fullscreen supersede
// Apple's native player on rotate. These two pure decisions drive
// onOrientationChange's custom-video branch (the native-controls/desktop branch
// still uses shouldAutoFullscreenOnRotate above, unchanged):
//   - ENTER faux: rotate to landscape while PLAYING and not already faux. (iOS
//     also auto-enters its native player here; the webkitbeginfullscreen intercept
//     bounces that onto this faux surface.)
//   - EXIT faux: rotate BACK to portrait while in faux -> drop it. Faux is pure
//     CSS, so this is a setCssFullscreen(false) with NO webkitExitFullscreen() --
//     which is exactly why it can't hit the iOS "programmatic exit pauses the
//     video" wall the 2026-07-10 native auto-exit did (see
//     player-orientation-fs-resume.test.js). Zero taps, still playing.
// Both fail safe to `false` on missing/garbage context. Exported for node:test.
function shouldEnterFauxOnRotate(ctx) {
  var opts = ctx || {};
  return !!(opts.landscape && opts.playing && !opts.fauxOn);
}
function shouldExitFauxOnRotate(ctx) {
  var opts = ctx || {};
  return !!(!opts.landscape && opts.fauxOn);
}

// v1.389.0 (Dean, 2026-10-13: tapping a video while the phone is ALREADY sideways must open it fullscreen, as
// rotating a playing one does): the pure decision for a LOAD's one-shot entry, driven by trySidewaysFullscreen.
//   'enter' - a custom-player mobile video in the FULL state, sideways, not already faux, not in a Feed card;
//   'wait'  - everything but the custom-vs-native verdict says enter: the mobileCustomPlayer setting is read
//             asynchronously (a cold page), so keep the one shot until the settings fetch re-runs us;
//   'skip'  - anything else: the one shot is spent (a portrait load, an audio item, a Feed card, a docked mount,
//             a faux already on - an auto-advanced next video that carried its fullscreen).
// It does NOT look at whether playback started: an autoplay a browser refused (the iOS "Tap to play" case) still
// enters, with the paused control bar up. Native-controls mode never enters from here: iOS only honors
// webkitEnterFullscreen inside a user gesture, so a load-time call would silently no-op there.
function sidewaysFullscreenDecision(ctx) {
  var o = ctx || {};
  if (!(o.pending && o.full && o.video && o.mobile && o.landscape) || o.fauxOn || o.feedHost) return 'skip';
  return o.custom ? 'enter' : 'wait';
}

// v1.381.0 (Dean, 2026-10-09: "It should not rotate when going sideways"): a FULL player hosted in a Feed card
// (its slot) ignores rotation - no faux fullscreen for a video, no expanded now-playing for audio, and iOS's own
// rotate-into-native-fullscreen is bounced back to the card without arming faux. The card is the surface there.
// Keyed on WHERE the host is (its parent is a .feed-card__slot), never on a load field: a watch page that adopts
// the same media gets its rotate behaviour back at once. Exported for node:test.
function rotateIgnoredForHost(hostParentClassList) {
  return !!(hostParentClassList && typeof hostParentClassList.contains === 'function' && hostParentClassList.contains('feed-card__slot'));
}

// v1.277 (Dean, iOS music stuck-state): the reconcile GATE. iOS routinely DROPS
// the matchMedia 'change'/orientationchange that onOrientationChange keys on, so
// a rotate-to-landscape-then-back can strand a FULL audio player - host parked in
// #fs-stage (a stale stagedFullscreen), or out of #player-slot's flow, or a
// `.audio-expanded` the portrait-collapse never cleared - leaving the now-playing
// panel below the slot rendered ALONE with no transport ("no control over the
// player"). reconcileAudioSurface() re-asserts the canonical FULL-in-slot inline
// surface, but ONLY for a FULL, mobile, audio player in PORTRAIT: landscape is
// the intended immersive overlay and must be left alone. Fails safe to false on
// missing/garbage context. Exported for node:test.
function shouldForceInlineAudioOnReconcile(ctx) {
  var opts = ctx || {};
  return !!(opts.isFull && opts.mobile && opts.audio && !opts.landscape);
}

// v1.277: the reconcile's audio-expand CLEAR decision. Drop the immersive
// `.audio-expanded` ONLY when this pass just un-stranded the host (a stale stage
// exited, or an out-of-slot host re-seated) - it is then a leftover of the strand.
// A CLEANLY-seated host that is expanded in portrait is the DELIBERATE #fs-btn
// expand (v1.22.2 FR-1, orientation-independent - toggleAudioExpand is gated on
// STATE_FULL only) and must be left alone: both gate seats caught an unconditional
// portrait clear as a regression (it collapsed the manual overlay on the next
// foreground/resize). Fails safe to false. Exported for node:test.
function shouldClearStuckAudioExpand(ctx) {
  var opts = ctx || {};
  return !!(opts.audioExpanded && opts.healed);
}

// Bug-fix (v1.17.0 two-reviewer gate, FR-4b leak): pure helper for the
// "capture-then-reset" step every NEW (non-adopt) load must perform on the
// one-shot `autoplayAdvancePending` flag, at load START -- not deferred to
// whenever `handleResumePlayback` happens to run for that load (which may be
// well after load start if a transcode is pending). Given the flag's CURRENT
// value at the moment a new load begins, returns the per-load snapshot to use
// for THIS load's resume decision (`value`) and what the module-level flag
// must be reset to right away (`nextPending`, always `false`). The call site
// (see `load()`) does:
//   var captured = captureAutoplayAdvanceForLoad(autoplayAdvancePending);
//   loadAutoplayAdvance = captured.value;
//   autoplayAdvancePending = captured.nextPending;
// Doing this unconditionally at load start -- rather than reading/consuming
// the global lazily inside `handleResumePlayback` -- is what prevents the
// flag from leaking into a LATER, unrelated load: if an autoplay-advanced
// load needs a transcode that then fails (or the user navigates away before
// the transcode finishes), `handleResumePlayback` never runs again for that
// load, but the global has ALREADY been cleared by this load's own capture
// step, so a subsequent manual load can never observe a stale `true`.
function captureAutoplayAdvanceForLoad(pending) {
  return { value: !!pending, nextPending: false };
}

// ---- v1.130 immersive carry-on-advance pure helpers ------------------------
// Dean (2026-08-15): a playback CONTINUATION (autoplay 'ended', queue
// advance, manual track Next/Prev, lock-screen next) must keep the immersive
// overlay - faux CSS video fullscreen or the expanded audio now-playing view
// - across the load boundary, instead of dumping him onto the raw landscape
// page (the teardown's v1.34.2 "never leak the fixed overlay" drop is right
// for a fresh browse pick, wrong for a continuation). Keyed on the immersive
// STATE at advance time, never orientation (Dean ruling 3).
//
// Same leak-proof one-shot shape as `captureAutoplayAdvanceForLoad` above:
// the module-level `immersiveCarryPending` arm is captured + unconditionally
// cleared at the START of every genuine new load. Two extra guards live in
// the capture itself:
//  - `liveKind` (the host's immersive class AT LOAD START, or null) must be
//    present: an arm that outlived a manual fullscreen exit (e.g. an edge
//    tap whose handler no-op'd, then the user exited and browsed) is INERT.
//  - conversely, a live immersive class WITHOUT the arm still gets dropped
//    by the teardown - the v1.34.2 belt survives for every non-continuation
//    load, leaked classes included.
function captureImmersiveCarryForLoad(pending, liveKind) {
  var kind = liveKind === 'video' || liveKind === 'audio' ? liveKind : null;
  return { value: pending ? kind : null, nextPending: false };
}

// Which immersive surface the NEW item gets when a carry rode in: the new
// item's own overlay (Dean ruling 2 - cross-kind advances stay immersive on
// the destination's surface). `null` carried -> no reconcile at all.
function resolveImmersiveCarryTarget(carriedKind, newType) {
  if (carriedKind !== 'video' && carriedKind !== 'audio') return null;
  return newType === 'audio' ? 'audio-expanded' : 'video-fs';
}

// ---- v1.131 CarPlay pause-provenance diagnostics pure helper ---------------
// Dean's car repro (2026-08-16, wired CarPlay, physical knob/steering wheel):
// changing volume from the car pauses playback until he presses play IN THE
// APP - the car's own play button does NOT resume. A web app receives NO
// volume events on iOS, so something between the head unit and WebKit
// delivers a real pause: either a MediaSession 'pause' action (a car-sent
// transport command) or a bare element pause (an audio-session interruption,
// which iOS never auto-resumes for web media). The ?debugLifecycle=1 overlay
// recorded NEITHER raw element pause/play arrivals NOR MediaSession action
// invocations - exactly the distinguishing evidence. This formats the
// per-pause provenance detail line the overlay shows.
// gestureAgeMs: ms since the last in-page gesture, or null/non-finite when
// none has happened - a system pause has no adjacent gesture; a user tap
// does. Ages above the readable window collapse to '>99s' (the exact number
// stops mattering; "long ago" is the signal).
function formatPauseProvenance(ctx) {
  var c = ctx || {};
  var age = (typeof c.gestureAgeMs === 'number' && isFinite(c.gestureAgeMs) && c.gestureAgeMs >= 0)
    ? (c.gestureAgeMs > 99999 ? '>99s' : Math.round(c.gestureAgeMs) + 'ms')
    : 'none';
  return 'el=' + (c.el || '?')
    + ' gestureAge=' + age
    + ' suppressed=' + (c.suppressed ? '1' : '0')
    + ' ended=' + (c.ended ? '1' : '0')
    + ' state=' + (c.state || '?');
}

// v1.336 (Dean, D1: "after I pause or resume, pause and resume again, the screen of
// the video goes black"; audio playing, controls up, STILL black after leaving
// fullscreen, so the video element itself stopped showing frames). The detail line
// for the video's OWN state at a media event, in the ?debugLifecycle=1 log. On the
// iPhone `f` is the AVPlayerLayer's own frame count (WebKit
// MediaPlayerPrivateAVFoundationObjC::videoPlaybackQualityMetrics reads the LAYER's
// videoPerformanceMetrics), relayed from the GPU process as a CACHED copy that
// refreshes about every 2s while the page keeps asking and freezes with no layer
// (MediaPlayerPrivateRemote / RemoteMediaPlayerProxy). So one reading means little;
// the `video:check` SERIES (`fser`, one read a second for six seconds after a
// 'playing') is the answer: it climbs = frames reach the layer (a black picture is
// then the layer not being shown); it stays flat while `t` runs = no frames reach it,
// or there is no layer. `act`/`bg` = which element the player treats as sounding;
// `bgp` = the sidecar audio element's OWN paused flag (bgp=0 while act=video = the
// sound is not the video's), `mu`/`vol` = the video's own mute and volume; `pm` not
// inline = iOS moved the video into a native presentation; an `ld` change = a
// reload. `dec` (webkitDecodedFrameCount) is compiled out of iOS WebKit
// (MEDIA_STATISTICS off) and reads '-' there; `dc` (display-composited frames)
// appears only where WebKit's setting exposes it. Pure so it is testable; the format
// mirrors formatPauseProvenance.
function formatVideoStateDetail(s) {
  var c = s || {};
  var num = function (v) { return (typeof v === 'number' && isFinite(v)) ? String(Math.round(v)) : '-'; };
  var t = (typeof c.t === 'number' && isFinite(c.t)) ? c.t.toFixed(1) : '-';
  var out = 'rs=' + num(c.rs) + ' ns=' + num(c.ns)
    + ' p=' + (c.paused ? '1' : '0')
    + ' wh=' + num(c.vw) + 'x' + num(c.vh)
    + ' t=' + t
    + ' f=' + num(c.frames) + '/' + num(c.dropped)
    + ' dec=' + num(c.decoded)
    + (typeof c.composited === 'number' ? ' dc=' + num(c.composited) : '')
    + ' pm=' + (c.pm || '-')
    + ' act=' + (c.act || '?')
    + ' bg=' + (c.bg || '?')
    + ' bgp=' + (c.bgp === true ? '1' : c.bgp === false ? '0' : '-')
    + ' mu=' + (c.muted ? '1' : '0')
    + ' vol=' + ((typeof c.vol === 'number' && isFinite(c.vol)) ? c.vol.toFixed(2) : '-')
    + ' fs=' + (c.fs ? '1' : '0')
    + ' ah=' + (c.ah ? '1' : '0')
    + ' amb=' + (c.amb ? '1' : '0')
    + ' lock=' + (c.lock ? '1' : '0')
    + ' ld=' + num(c.ld);
  if (c.err) out += ' err=' + num(c.err);
  if (c.delta) out += ' +f=' + num(c.delta.frames) + ' +dec=' + num(c.delta.decoded) + ' +t=' + ((typeof c.delta.t === 'number' && isFinite(c.delta.t)) ? c.delta.t.toFixed(1) : '-');
  if (c.series) out += ' fser=' + c.series;
  return out;
}
// v1.376.0 (W5, an INSTRUMENT, not a fix): Dean saw a thin line of the picture's colours under the phone
// player's control bar (iPhone, watch page). The headless probe (Chromium and WebKit, DPR 3, 390 wide) did
// NOT reproduce a 1-2 px line: the bar's bottom, the player's bottom and the stage's bottom coincide
// (371.375 CSS px, no sub-pixel gap), and the only paint under the bar is the ambient glow's bloom (dark
// mode, Ambient on, while it runs), a ~50 px fade in the sampled picture colours starting at the bar's
// edge. The lifecycle log already says whether ambient ran (`amb=` on every video:* line); this line adds
// what the device's own layout says about the strip, so an exported log taken when the line shows tells
// the two causes apart. `m` (CSS px from getBoundingClientRect): vid / bar / wrap / stage = {t, b} boxes,
// next = the top of the first thing after the stage, glow = the glow's bottom when it is on; dpr, vw,
// mode, era, ctl ('native' | 'custom'), amb (the glow is on). gap = wrap.b - bar.b (anything but 0 is a
// strip the bar does not cover); dev = the bar's and the player's bottom edge in DEVICE px (a fraction is
// an edge the screen must round). Pure so it is testable; the format mirrors formatVideoStateDetail.
function formatPlayerStripDetail(m) {
  var c = m || {};
  var n3 = function (v) { return (typeof v === 'number' && isFinite(v)) ? v.toFixed(3) : '-'; };
  var box = function (b) { return b ? n3(b.t) + '-' + n3(b.b) : '-'; };
  var dpr = (typeof c.dpr === 'number' && isFinite(c.dpr) && c.dpr > 0) ? c.dpr : null;
  var gap = (c.wrap && c.bar && typeof c.wrap.b === 'number' && typeof c.bar.b === 'number') ? c.wrap.b - c.bar.b : null;
  var dev = function (b) { return (b && dpr !== null && typeof b.b === 'number' && isFinite(b.b)) ? n3(b.b * dpr) : '-'; };
  return 'dpr=' + (dpr === null ? '-' : String(dpr))
    + ' vw=' + ((typeof c.vw === 'number' && isFinite(c.vw)) ? String(Math.round(c.vw)) : '-')
    + ' m=' + (c.mode || '-') + ' e=' + (c.era || '-')
    + ' ctl=' + (c.ctl || '-')
    + ' amb=' + (c.amb ? '1' : '0')
    + ' vid=' + box(c.vid)
    + ' bar=' + box(c.bar)
    + ' wrap=' + box(c.wrap)
    + ' stage=' + box(c.stage)
    + ' next=' + n3(c.next)
    + ' gap=' + n3(gap)
    + ' dev=' + dev(c.bar) + '/' + dev(c.wrap)
    + (c.amb ? ' glow=' + n3(c.glow) : '');
}
// v1.336: what moved between two readings (b minus a); a counter either side lacks is null.
function videoStateDelta(a, b) {
  var d = function (k) { return (a && b && typeof a[k] === 'number' && typeof b[k] === 'number' && isFinite(a[k]) && isFinite(b[k])) ? b[k] - a[k] : null; };
  return { frames: d('frames'), decoded: d('decoded'), t: d('t') };
}
// v1.336: the check's frame series - each sample's layer frame count relative to the
// 'playing' reading ('-' where a sample had none), e.g. '0,0,48,48,96,96'.
function formatFrameSeries(startFrames, samples) {
  return (samples || []).map(function (f) {
    return (typeof f === 'number' && isFinite(f) && typeof startFrames === 'number' && isFinite(startFrames)) ? String(Math.round(f - startFrames)) : '-';
  }).join(',');
}

// v1.362.2 (D5): is the picture frozen while the clock runs? `samples` = one reading a second,
// oldest first, `{ wall, t, f, run }` (wall ms, media time s, the layer's frame count, the play run;
// v1.362.3: only steps inside one run count, so short pause/play rounds add up). iOS relays that
// count as a cached copy that refreshes about every 2 s, so a healthy stream can read flat for 2 s;
// frozen therefore needs the TRAILING run of equal counts to span at least 3 s of wall time while
// the media time advanced at least 2 s inside it (LESSONS 1: a series, never one reading). Only PLAYED
// time counts: a step whose clock moved backwards or faster than FROZEN_MAX_RATE x its wall time is a
// seek, not playback (gate r1, qa + adversary: a skip into an unbuffered range sat flat at its target
// and read as frozen).
var FROZEN_MIN_WALL_MS = 3000;
var FROZEN_MIN_MEDIA_S = 2;
var FROZEN_MAX_RATE = 4;
function frozenPictureDecision(samples) {
  var list = Array.isArray(samples) ? samples : [];
  if (list.length < 2) return false;
  var last = list[list.length - 1];
  var num = function (v) { return typeof v === 'number' && isFinite(v); };
  if (!last || !num(last.f) || !num(last.t) || !num(last.wall)) return false;
  var wallMs = 0;
  var played = 0;
  var later = last;
  for (var i = list.length - 2; i >= 0; i--) {
    var s = list[i];
    if (!s || !num(s.f) || !num(s.t) || !num(s.wall) || s.f !== last.f) break;
    // v1.362.3 (I1.1): a step across a pause (two runs) adds neither wall nor played time.
    if (s.run === later.run) {
      var dt = later.t - s.t;
      var dw = (later.wall - s.wall) / 1000;
      wallMs += later.wall - s.wall;
      if (dt > 0 && dt <= dw * FROZEN_MAX_RATE) played += dt;
    }
    later = s;
  }
  return wallMs >= FROZEN_MIN_WALL_MS && played >= FROZEN_MIN_MEDIA_S;
}

// v1.161.1 (Dean device bug: AirPods/lock-screen play-pause inconsistent during
// background play). The detail line for a MediaSession action ARRIVAL - records
// WHICH element the handler will act on (`bgAudio` sidecar vs the paused `video`)
// and the background-audio state at that instant, so a single lifecycle-log
// screenshot distinguishes the two root causes: (a) the command arrived but we
// acted on the wrong/paused element (our bug), vs (b) no msAction entry at all =
// iOS never routed the command to us (session-ownership / sibling-domain class).
// Pure so it is testable; the format mirrors formatPauseProvenance.
function formatMsActionDetail(ctx) {
  var c = ctx || {};
  return 'el=' + (c.el || '?')
    + ' state=' + (c.state || '?')
    + ' ' + (c.hidden ? 'hidden' : 'visible');
}

// ---- v1.139 autoplay playlist wrap pure helper -----------------------------
// Dean (2026-08-16): autoplay in a playlist/folder context WRAPS - the last
// item's 'ended' advances back to the FIRST. Wrap only when: there is no
// natural next, the ended item is genuinely IN the order (a stale/foreign id
// must never teleport playback to someone else's list head), and the order
// has MORE than one item (a single-item context replaying forever is the
// Loop toggle's explicit job, not autoplay's surprise). The QUEUE stays
// finite by design - this decision only serves the browse-context advance.
// Gate W1 (v1.139 fix round): `listComplete` gates the WRAP only, never the
// natural next - the ctx endpoints clamp at MAX_LIMIT (10k), so a >10k
// context fetches a truncated PREFIX; wrapping there would loop the prefix
// forever and MASK the truncation (pre-wave it visibly stopped, the v1.30
// documented degradation - preserved for the truncated case). Absent/unknown
// totals count as complete (the pre-cap common case).
function resolveAutoplayAdvanceTarget(nextId, orderedIds, endedId, listComplete) {
  if (nextId) return nextId;
  if (listComplete === false) return null;
  if (!Array.isArray(orderedIds) || orderedIds.length < 2) return null;
  if (orderedIds.indexOf(endedId) === -1) return null;
  return orderedIds[0];
}

// ---- v1.138 desktop fullscreen stage pure helpers --------------------------
// Where does a genuine new load MOUNT? While staged fullscreen is live the
// host must stay inside the never-moving #fs-stage (reparenting it force-
// exits fullscreen - the whole bug); staged WINS over a dock request (the
// user's fullscreen intent persists until they exit). Otherwise the v1.44.2
// dock/slot split is unchanged.
// v1.387.0 offline playback (plan D6): the phone's copy to play ONLINE for this load, or null - the pure decision
// (resolveOfflineLocalSrc, exported for its unit test) over the descriptor the view built: a tv source has a statusUrl,
// an episode streams /episode/, a track /track/; a media id is a `video` to the library and a `track` to Music, so both
// are tried. Never for a 360 video (vr-view.js's texImage2D would be tainted by a cross-origin source) and never for a
// book chapter (not an offline item). The URL is used ONLY as the media element's src.
// v1.397.0 native audio (plan docs/exec-plans/completed/2026-10-28-native-audio.md): the ONE door to the native engine.
// public/js/native-audio.js claims a music / podcast load at the setupForMedia choke point (nothing is set on the element;
// the element becomes a proxy of native's state) and every stand-down below asks nativeActive() first. With no host, or a
// host without the capability, the api is absent or inert and every call here is a no-op (D10).
function nativeAudioApi() {
  var n = (typeof window !== 'undefined' && window.FileTube) ? window.FileTube.nativeAudio : null;
  return (n && n.enabled) ? n : null;
}
function nativeActive() { var n = nativeAudioApi(); return !!(n && n.active()); }
// v1.399.0 native video surface (plan docs/exec-plans/completed/2026-10-28-native-video-surface.md): the host also announces
// `nativeVideo` - a watch-page video is native's with its picture; false in every browser and on every older app build (S11).
function nativeVideoOn() { var n = nativeAudioApi(); return !!(n && n.videoSurface); }
// ...and native plays the CURRENT video with its picture (the web's controls, captions and skins are on top; the element is the proxy)
function nativeSurfaceOwned() { var n = nativeAudioApi(); return !!(n && typeof n.surfaceOwned === 'function' && n.surfaceOwned()); }
// v1.401.0 (plan docs/exec-plans/completed/2026-11-01-live-dock-picture.md): the host also announces `nativeVideoDock` - a docked surface
// video shows LIVE above the web view, so the dock carries the bar layout (the X in the bar) and the caption strip (R3)
function nativeDockLive() { var n = nativeAudioApi(); return !!(n && typeof n.dockLive === 'function' && n.dockLive()); }
// v1.404.0 (plan 2026-11-05-ios-pip, R1-R3): which door the picture-in-picture row uses. 'native' = video.pip (the
// element has nothing loaded: a native-owned video without the capability has no PiP at all, so no row); 'presentation' = WebKit's
// webkitSetPresentationMode, phones and tablets only (WebKit's standard call ends in that same method, behind more gates:
// HTMLVideoElementPictureInPicture.cpp); 'standard' = requestPictureInPicture, desktop byte-identical; 'none' = no row. A host with
// nativeVideo while the element is still empty (the deferred early load, a rendition transcoding) has nothing to float yet.
// webkitSaysNo: media is loaded and WebKit still answers no (an embedder that disallows PiP, a player without it). Only then: before media
// loads its no means nothing, and pictureInPictureEnabled ignores the embedder (WebKit DocumentPictureInPicture.cpp, MediaElementSession.cpp).
function pipRouteDecision(s) {
  if (s.nativeOwned) return s.nativePip ? 'native' : 'none';
  if (s.nativeVideo && s.elementEmpty) return 'none';
  if (s.mobile && s.webkitSaysNo) return 'none';
  if (s.mobile && s.supportsPresentation) return 'presentation';
  return s.standardEnabled ? 'standard' : 'none';
}
var PIP_START_WATCHDOG_MS = 3000; // WebKit's webkitSetPresentationMode returns nothing and its refusals are silent; native's video.pip has no failure event
// v1.401.0 (gate r1 adversary C2): the live dock's layout class (html.ft-native-dock) is set at the reparent, before the fly-in pose
// and the first docked measure read the dock's box (the caption strip is part of both); a no-op without the capability or a surface video
function nativeDockMark(on) { var n = nativeAudioApi(); if (n && typeof n.markDocked === 'function') { try { n.markDocked(on); } catch (_) { /* inert */ } } }
// v1.398.0 (plan docs/exec-plans/completed/2026-10-28-native-video-audio.md, S1): a same-id load that takes an item BACK from native
// to the web element - the watch page re-opening a Listen row native plays (Listen -> Watch). An adopt would keep the src-less
// proxy; so it is a fresh web load, carrying the position and the paused state read from the proxy (LESSONS 5, v1.344.2).
// Gate r1 (adversary A-W1): only a load that DESCRIBES the media hands back (`data.type` is a string: the watch page's full
// load; its bare early-adopt call carries no type and stays an adopt of the proxy until the metadata arrives), and only when the
// Item native plays is a `video` (a Listen row): a library AUDIO file native plays as a track Item keeps the proxy on the watch
// page, exactly as in v1.397.0 (V3 byte-identity for a v0.14.0 build).
// v1.399.0 (S1): never for a SURFACE video (native plays the web's video with its picture): the watch page's same-id re-open
// stays an adopt of the proxy, as a track's does.
function isNativeHandBackLoad(adopt, nativeOwnsId, data, ownedKind, ownedSurface) {
  if (ownedSurface === true) return false;
  if (!adopt || !nativeOwnsId || ownedKind !== 'video') return false;
  if (!data || typeof data.type !== 'string') return false;
  return typeof data.nativeQueue !== 'function';
}
function nativeHandBackCarry(t, paused) {
  if (typeof t !== 'number' || !isFinite(t) || t <= 0) return null;
  return { t: t, paused: paused === true };
}

function resolveOfflineLocalSrc(id, data, off) {
  if (!off || !off.enabled || !data || typeof off.localSrcFor !== 'function') return null;
  if (typeof data.projection === 'string' && data.projection !== '' && data.projection !== 'flat') return null;
  var src = typeof data.streamSrc === 'string' ? data.streamSrc : '';
  if (src.indexOf('/book/') === 0) return null;
  if (data.statusUrl && String(data.statusUrl).indexOf('/api/tv/') === 0) return off.localSrcFor(['tvEpisode'], id) || null;
  if (src.indexOf('/episode/') === 0) return off.localSrcFor(['podcastEpisode'], id) || null;
  if (src.indexOf('/track/') === 0) return off.localSrcFor(['track'], id) || null;
  // a media item (incl. a library-audio or chapter row descriptor whose streamSrc is /video/<base>)
  var m = /^\/video\/([^/?#]+)/.exec(src);
  var mediaId = m ? decodeURIComponent(m[1]) : id;
  return off.localSrcFor(['video', 'track'], mediaId) || null;
}

function resolveLoadMountTarget(stagedFullscreen, wantDock) {
  if (stagedFullscreen) return 'stage';
  return wantDock ? 'dock' : 'slot';
}

// Where does the host land when staged fullscreen EXITS? The current view's
// #player-slot when it has one (watch/read/music), else the shell dock -
// the same placement a normal navigation would have produced.
function resolveStageExitPlacement(viewHasSlot) {
  return viewHasSlot ? 'slot' : 'dock';
}

// ---- v1.134 video tap-to-pause pure helper ---------------------------------
// Was THIS single tap already consumed by its own touch-down's blind reveal
// of a hidden immersive bar? (See videoSingleTapOrReveal's header for the
// race.) `stampAt` 0/absent = no pending consume; a stamp only counts while
// fresh (the same gesture's touchstart -> classified-single-tap span - the
// per-gesture rewrite makes staleness structurally impossible, the window is
// the belt). Pure so the comparison DIRECTION and the zero-stamp semantics
// are bound by tests (the v1.132 W2 lesson: unbound arithmetic mutates green).
function shouldConsumeTapAsReveal(stampAt, now, windowMs) {
  return typeof stampAt === 'number' && stampAt > 0 && (now - stampAt) < windowMs;
}

// Gate C1 (v1.134 fix round) - the next stamp value for a video down event.
// ONE physical touch fires BOTH pointerdown AND touchstart on every modern
// touch browser, and the naive ternary was not idempotent across the pair:
// the FIRST invocation's reveal removed the very `controls-autohidden` class
// the SECOND invocation's read keyed on, so the second ZEROED the stamp the
// first wrote - "a reveal that pauses" came back through the double-fire
// (the reviewer's sim proved it end-to-end). The primary fix is a single
// registration (one down event, see the listener), and THIS pure function is
// the idempotence belt either way: a visible bar clears the stamp EXCEPT
// when a fresh stamp from this same gesture's other down event exists.
function nextVideoTapStamp(barHidden, prevStamp, now, sameGestureMs) {
  if (barHidden) return now;
  return (typeof prevStamp === 'number' && prevStamp > 0 && (now - prevStamp) < sameGestureMs) ? prevStamp : 0;
}

// ---- FR-2 (T2, v1.21.0): custom control-bar pure helpers -------------------
// Both hoisted above the browser-only runtime below, same "pure helpers
// first" split every other state-machine decision in this file already uses
// (see the module comment above `isAdoptLoad`) -- this is what makes them
// directly `node:test`-able with no DOM/browser harness.

// Clamp a raw (string or number) volume value into [0, 1]. Returns `null`
// for anything that doesn't parse to a finite number at all (garbage, NaN,
// an empty string, `null`/`undefined` -- e.g. a corrupt/tampered
// `localStorage['ft-volume']` entry, or no stored value yet); the caller
// treats `null` as "no usable stored preference" and leaves the element's
// current/default volume alone rather than silently coercing garbage to 0.
// An out-of-range but otherwise-numeric value (e.g. `1.5`, `-0.2`, a stale
// value from a future version with a wider range) is clamped to the nearest
// bound instead of being rejected -- only genuinely unparseable input
// produces `null` (AC10, unit-tested against both cases).
function clampVolume(raw) {
  var n = typeof raw === 'number' ? raw : parseFloat(raw);
  if (!isFinite(n)) return null;
  return Math.max(0, Math.min(1, n));
}

// Pure reducer for the seek bar's `change` (commit) handler (AC15/AC16):
// given the slider's [0,1] ratio and the source's duration, returns the
// absolute target time in seconds to seek (or, for a live-transcode source,
// restart the stream) to. `liveMode`/`liveTotal` mirror the existing skip()
// live-transcode handling above -- for a desktop live-transcode source,
// `duration` (typically `mediaPlayer.duration`) reflects only the SHORT,
// currently-live-restarted stream, not the full original source, so the
// ratio must instead be applied against `liveTotal` (the full source
// duration, e.g. `currentData.duration`). `ratio` is clamped to [0,1] and
// the result is clamped to [0, total] so an out-of-range ratio, or a total
// that hasn't resolved yet (0/NaN/Infinity), can never produce a negative or
// NaN seek target -- it degrades to `0` instead.
//
// v1.21 FIX 5 (post-gate hardening, optional): in live mode, an absent/
// unresolved `liveTotal` NO LONGER falls back to `duration` -- `duration`
// (the short live-restarted stream's own length, e.g. a few buffered
// seconds) is a completely different quantity than the full source length a
// ratio must be resolved against here, so silently substituting it could
// compute a wildly WRONG absolute seek target (e.g. a "seek to the middle"
// tap landing seconds from the very start of a long video, because the
// ratio was applied against the short buffered window instead of the real
// total). Treating an unresolved `liveTotal` the SAME as an unresolved
// `duration` in the non-live branch below -- degrade to `0` -- is honest
// about not yet knowing the real total, rather than confidently returning a
// plausible-looking but incorrect number.
function seekCommitTarget(ctx) {
  var opts = ctx || {};
  var liveMode = !!opts.liveMode;
  var total = liveMode ? opts.liveTotal : opts.duration;
  if (!isFinite(total) || total <= 0) return 0;
  var ratio = opts.ratio;
  if (!isFinite(ratio)) ratio = 0;
  ratio = Math.max(0, Math.min(1, ratio));
  return Math.max(0, Math.min(total, ratio * total));
}

// v1.34 T6 (Dean, drag scrubbing): pure pointer-position -> seek-ratio map
// behind the seek bar's pointer-capture drag handlers (see the seekBar
// wiring below). Clamped to [0,1]; `null` for a degenerate/zero-width rect
// (mid-teardown, display:none) so the caller skips the frame instead of
// dividing by zero.
function scrubRatioFromPointer(clientX, rectLeft, rectWidth) {
  if (!isFinite(clientX) || !isFinite(rectLeft) || !isFinite(rectWidth) || rectWidth <= 0) return null;
  return Math.max(0, Math.min(1, (clientX - rectLeft) / rectWidth));
}

// v1.92 storyboard geometry (PURE). Drives the seek-bar SCRUB preview here.
// (v1.94: the grid CARD preview moved to a muted /preview/:id video clip in
// main.js and no longer uses this, so `window.FileTube.storyboard` below is now
// consumed only within player.js.) The sprite is a `cols` x `rows` grid of
// frames; `geom` is the per-item descriptor { interval, count, cols, rows,
// tileW, tileH } from the server.

// Scrub time (s) -> frame index, clamped to [0, count-1]. Frame i was sampled
// at i*interval, so floor(t/interval) is the frame covering time t.
function storyboardFrameForTime(t, geom, duration) {
  if (!geom || !(geom.count > 0)) return 0;
  const interval = geom.interval > 0 ? geom.interval : (Number(duration) / geom.count);
  if (!(interval > 0)) return 0;
  let idx = Math.floor(Number(t) / interval);
  if (!Number.isFinite(idx) || idx < 0) idx = 0;
  if (idx > geom.count - 1) idx = geom.count - 1;
  return idx;
}

// Frame index -> CSS background placement as PERCENTAGES (resolution- and
// display-size-independent, so the same descriptor drives a 160px scrub
// thumbnail and a full-width card tile). With background-size cols*100% x
// rows*100%, each tile fills the element; the column/row percentage is the
// standard sprite formula col/(cols-1) (0 when a single column/row).
function storyboardTile(index, geom) {
  const cols = Math.max(1, geom.cols | 0);
  const rows = Math.max(1, geom.rows | 0);
  const count = geom.count > 0 ? geom.count : cols * rows;
  let i = index | 0;
  if (i < 0) i = 0;
  if (i > count - 1) i = count - 1;
  const col = i % cols;
  const row = Math.floor(i / cols);
  return {
    index: i,
    col,
    row,
    posXPct: cols > 1 ? (col / (cols - 1)) * 100 : 0,
    posYPct: rows > 1 ? (row / (rows - 1)) * 100 : 0,
    sizeXPct: cols * 100,
    sizeYPct: rows * 100
  };
}

// v1.21 post-gate hardening (FIX 1): pure single-vs-double-tap decision
// table behind the touchend handling in `wireSkipHoldGestures` below (see
// that function -- attached to BOTH the video surface, `#media-player`, and
// the audio cover-art surface, `#audio-bg-art`, so +-15s double-tap-skip
// works for both media types, per AC12). Given the gap since the previous
// tap and whether both taps landed on the same half of the interaction
// surface, returns whether THIS tap completes a double-tap (`'skip-back'`/
// `'skip-fwd'`) or is -- so far -- only a single-tap candidate
// (`'single-tap'`). Deliberately does NOT decide press-and-hold-2x: a hold
// is a function of ELAPSED HOLD TIME (armed by a `setTimeout` at
// `touchstart`, see `engageHold`), not of touchend classification, so
// folding it into this table would be artificial -- `wireSkipHoldGestures`
// still runs its own, untouched `if (holdActive)` short-circuit first,
// exactly as the video surface always has.
// v1.358: the drag that LOCKS a held 2x. Pure: 'lock' iff the finger moved down at least lockPx from
// the touchstart point and further down than sideways (disjoint from swipeBackShouldClaim by construction).
function holdDragDecision(ctx) {
  var o = ctx || {};
  var dx = Number(o.dx), dy = Number(o.dy), lockPx = Number(o.lockPx);
  if (!isFinite(dx) || !isFinite(dy) || !isFinite(lockPx) || lockPx <= 0) return 'none';
  return dy >= lockPx && Math.abs(dx) < dy ? 'lock' : 'none';
}

// v1.362: minimize the phone player into the mini player by pulling the picture down (plan
// 2026-10-03-minimize-to-mini-player). A pull must beat sideways by MINIMIZE_DOMINANCE (common.js
// SWIPE_BACK_DOMINANCE mirrored, so a minimize and a swipe-back are disjoint by construction).
var MINIMIZE_CLAIM_PX = 12;
var MINIMIZE_DOMINANCE = 1.5;
var MINIMIZE_COMMIT_FRAC = 0.35;
var MINIMIZE_FLICK_V = 0.5; // px per ms

// R1 + M8: the one surface that offers minimize - the phone's inline player on the watch page. Pure; the
// player's minimizeAllowed() only gathers the flags.
function minimizeAllowedDecision(f) {
  var o = f || {};
  return !!(o.stateFull && o.inSlot && o.watchView && !o.cssFullscreen && !o.audioExpanded &&
    !o.nativeFullscreen && !o.nativeControls && o.mobile && o.narrow);
}

// R2: 'claim' = this drag is a minimize; 'guard' = a downward-dominant move at the top that is not yet a
// claim, prevented anyway because W0 measured that an unprevented first move hands the gesture to the
// browser (every later move non-cancelable); 'none' = not ours. scrollY is the page's scroll at TOUCHSTART:
// scrolled down, the pull is not a minimize (R2b). Since v1.362.3 (E1) every touch that starts on the picture is
// cancelled, so a pull there is never the browser's own scroll; since v1.390.0 a SIDEWAYS phone scrolls the page
// from that drag itself (pictureScrollDragDecision), and in portrait it still does not: scroll from below the picture.
function minimizeDragDecision(ctx) {
  var o = ctx || {};
  var dx = Number(o.dx), dy = Number(o.dy), sy = Number(o.scrollY);
  if (o.holdActive || !isFinite(dx) || !isFinite(dy) || !isFinite(sy) || sy > 1) return 'none';
  if (!(dy > 0 && dy > Math.abs(dx) * MINIMIZE_DOMINANCE)) return 'none';
  return dy >= MINIMIZE_CLAIM_PX ? 'claim' : 'guard';
}

// v1.390.0 (D2, Dean 2026-10-13: "one can barely scroll as it doesn't work on the video area"): on a phone held
// SIDEWAYS the picture is most of the screen, and the loupe cancel (pictureTouchCancelDecision) takes the
// browser's own scroll from every finger that starts on it, so the app scrolls the page itself. R1: the one
// surface that offers it - the phone's inline watch player, sideways (minimizeAllowedDecision's flags, with the
// width test swapped for the orientation one, and no scroll lock holding the page). Pure; the player's
// pictureScrollAllowed() only gathers the flags.
function pictureScrollAllowedDecision(f) {
  var o = f || {};
  return !!(o.stateFull && o.inSlot && o.watchView && !o.cssFullscreen && !o.audioExpanded &&
    !o.nativeFullscreen && !o.nativeControls && o.mobile && o.landscape && !o.bodyLocked);
}

// R2: 'claim' = this drag scrolls the page (past `moveTol` - the same tolerance the tap logic uses - and mostly
// vertical by SCROLL_DRAG_DOMINANCE, the minimize pull's own constant, so it is disjoint from a swipe back);
// 'drop' = never ours (a hold owns the drag, the minimize pull has claimed it, or it went sideways first);
// 'wait' = still inside the tap tolerance.
var SCROLL_DRAG_DOMINANCE = 1.5;
function pictureScrollDragDecision(ctx) {
  var o = ctx || {};
  var dx = Number(o.dx), dy = Number(o.dy), tol = Number(o.moveTol);
  if (o.holdActive || o.minimizeOwns || !isFinite(dx) || !isFinite(dy) || !isFinite(tol)) return 'drop';
  var ady = Math.abs(dy), adx = Math.abs(dx);
  if (ady > tol && ady > adx * SCROLL_DRAG_DOMINANCE) return 'claim';
  return adx > tol ? 'drop' : 'wait';
}

// R3: the glide after the lift. Starts only from a release velocity of at least SCROLL_GLIDE_MIN_V (px per ms:
// a finger that rested before lifting leaves none), loses SCROLL_GLIDE_FRICTION of its speed per 16.67 ms
// frame, and ends below SCROLL_GLIDE_STOP_V. Reduced motion has no glide. `v` is the PAGE's velocity (the
// finger's, negated). Pure: returns the speed to glide at, or 0 for none.
var SCROLL_GLIDE_MIN_V = 0.15;
var SCROLL_GLIDE_STOP_V = 0.02;
var SCROLL_GLIDE_FRICTION = 0.95;
function pictureScrollGlideDecision(ctx) {
  var o = ctx || {};
  var v = Number(o.velocityPxPerMs);
  if (o.reducedMotion || !isFinite(v) || Math.abs(v) < SCROLL_GLIDE_MIN_V) return 0;
  return v;
}

// v1.362.1 (D1, Dean 2026-10-04: the always-up chevron felt awkward): the chevron peeks. Shown where
// minimize is offered AND (the media is paused or has not started OR a peek window is open OR the chevron
// itself has keyboard focus). A window of MINIMIZE_PEEK_MS opens on play and on every touch on the picture
// or the chevron; when it ends while playing, the chevron hides at once (`hidden`, never a fade: LESSONS 7).
// Pure; the player's refreshMinimizeButton() only gathers the flags.
var MINIMIZE_PEEK_MS = 3000;
function minimizeChevronShownDecision(f) {
  var o = f || {};
  if (!o.allowed) return false;
  var now = Number(o.now), until = Number(o.peekUntil);
  return !!(o.paused || (isFinite(now) && isFinite(until) && now < until) || o.focused);
}

// R3: at the lift, 'dock' past MINIMIZE_COMMIT_FRAC of the travel (host top to dock top) or on a flick
// down; else 'snap' back. No travel known: only a flick docks.
function minimizeReleaseDecision(ctx) {
  var o = ctx || {};
  var dy = Number(o.dy), travel = Number(o.travel), v = Number(o.velocityPxPerMs);
  if (!isFinite(dy)) return 'snap';
  if (isFinite(travel) && travel > 0 && dy >= travel * MINIMIZE_COMMIT_FRAC) return 'dock';
  if (isFinite(v) && v >= MINIMIZE_FLICK_V && dy >= MINIMIZE_CLAIM_PX * 2) return 'dock';
  return 'snap';
}

// R5: the host's pose during the pull, from its slot rect toward the dock's resting rect (transform-origin
// 0 0). p = dy / travel, clamped; the top edge stays under the finger (ty = dy until the dock is reached).
function minimizeDragTransform(ctx) {
  var o = ctx || {};
  var from = o.from || {}, to = o.to || {};
  var travel = Number(to.y) - Number(from.y);
  var dy = Number(o.dy);
  var p = (isFinite(travel) && travel > 0 && isFinite(dy)) ? Math.min(1, Math.max(0, dy / travel)) : 0;
  var ratio = Number(to.w) / Number(from.w);
  if (!isFinite(ratio) || ratio <= 0) ratio = 1;
  var tx = Number(to.x) - Number(from.x);
  if (!isFinite(tx)) tx = 0;
  return { tx: tx * p, ty: (p > 0 ? travel * p : 0), s: 1 + (ratio - 1) * p, p: p };
}

// v1.358: an explicit speed pick while locked wins. A hold never writes defaultPlaybackRate, so a moved
// default (or a rate that is no longer the held 2x) means someone else wrote it: 'drop' the lock, no rate write.
function holdRatePickDecision(ctx) {
  var o = ctx || {};
  if (!o.locked) return 'keep';
  var atEngage = Number(o.defaultAtEngage), now = Number(o.defaultNow);
  if (isFinite(atEngage) && isFinite(now) && atEngage !== now) return 'drop';
  if (o.rateNow !== undefined && isFinite(Number(o.rateNow)) && Number(o.rateNow) !== 2) return 'drop';
  return 'keep';
}

function classifyTapGesture(ctx) {
  var opts = ctx || {};
  // v1.140 (Dean's confirmed friction): the SKIP CHAIN - after a double-tap
  // skip, every further tap while the chain is hot keeps skipping in the
  // tapped half's direction (no same-half or timing pairing required, the
  // common convention) and tap-to-pause stays suppressed until the chain
  // cools. Without this, tap #3 of a skip-skip-skip run started a fresh
  // cycle, classified single, and PAUSED - the exact inadvertent pause.
  if (opts.skipChainActive) {
    return opts.onLeft ? 'skip-back' : 'skip-fwd';
  }
  var gap = opts.now - opts.lastTapTime;
  if (opts.lastTapTime > 0 && gap > 0 && gap < opts.doubleTapMs && opts.onLeft === opts.lastTapLeft) {
    return opts.onLeft ? 'skip-back' : 'skip-fwd';
  }
  return 'single-tap';
}

// v1.362.2 (D1): the TAP RUN - a touch that lands while the picture can still pair it (inside the
// double-tap window after a lone tap's lift) or while a skip chain is hot. ONE predicate, read by the
// bar's reveal grace (`inTapRun` in the video down listener); the gesture:tap-pair log line names it.
function inTapRunDecision(o) {
  var opts = o || {};
  return opts.now < opts.skipChainUntil || (opts.lastTapTime > 0 && opts.now - opts.lastTapTime < opts.doubleTapMs);
}

// v1.362.3 (E1, Dean): the iOS text loupe. iOS 27 brings up WebKit's magnifier on a hold on the playing
// picture even under `user-select:none` and `-webkit-touch-callout:none`, on a PLAIN hold too (v1.362.2
// cancelled only a touch inside the tap window, and the loupe still showed on the device). So every
// one-finger touch that starts on the picture or the art is cancelled: one finger, not native full
// screen, not native-controls mode, the player FULL (the docked tap must still synthesize the click
// that expands it). Accepted cost (Dean's ruling): a finger that starts on the picture no longer
// scrolls the page by the browser's own scroll (v1.390.0: a sideways phone scrolls it from the app's own
// drag instead); taps, holds, the pull-down minimize and swipe back are the app's own.
function pictureTouchCancelDecision(o) {
  var opts = o || {};
  return opts.touches === 1 && !opts.nativeFs && !opts.nativeControls && opts.state === 'full';
}

// v1.21 FIX A (post-post-gate correction -- docked-audio tap-to-expand
// regression introduced by FIX 1): pure gate behind the touchend
// single-tap branch in `wireSkipHoldGestures` below. `onSingleTap` (the
// audio cover-art play/pause toggle) is only ever meaningful while FULL --
// mirrors the mouse `#audio-bg-art` 'click' listener's existing
// `state !== STATE_FULL` guard, which the touch path had been missing.
// When this returns false (no `onSingleTap` at all -- i.e. the video
// surface -- or audio but DOCKED/CLOSED), the caller must NOT
// preventDefault/arm the toggle, so the tap's synthetic 'click' is left
// free to bubble to `#player-dock`'s tap-to-expand handler exactly as it
// did before FIX 1.
function shouldArtSingleTapAct(state, onSingleTap) {
  return !!onSingleTap && state === 'full';
}

// ---- FR-1 (T1, v1.22.0 -- retired v1.22.1): mobile-form-factor pure helper -
// See the exec plan's "## Design (FR-1)" (docs/exec-plans/completed/
// 2026-07-07-v1.22.1-mobile-player-fixes.md). Hoisted here, same "pure
// helpers first" split as every other decision above, so it's directly
// `node:test`-able with no DOM/browser harness.
//
// v1.22.1 FR-1: the sibling helper that used to live here,
// `resolveControlsMode(mediaType, isMobile)`, is REMOVED. It decided
// `'native'` (the iOS `controls` attribute) vs. `'custom'` (this file's own
// control bar) -- but the `'native'` case (mobile video) is exactly the
// v1.22.0 regression this round fixes: iOS's inline `<video controls
// playsinline>` strip auto-hides during playback and never reliably
// re-reveals under FileTube's own gesture layer, leaving mobile-video users
// with NO visible controls at all. The fix retires the native-controls path
// entirely -- mobile video now routes through the SAME custom
// `#player-controls` bar already used by desktop video/audio and mobile
// audio, so every case is `'custom'` and the lookup is vestigial. See
// `applyControlsMode()` below, which now only toggles `.ff-mobile` (CSS
// touch-sizing/volume-hiding) and always removes the `controls` attribute.
function resolveMobileFormFactor(signals) {
  var opts = signals || {};
  if (opts.coarsePointer === undefined || opts.noHover === undefined) {
    return !!opts.narrowViewport; // unsupported media query -- fall back to width
  }
  var primaryTouch = !!(opts.coarsePointer && opts.noHover);
  // A touchscreen HYBRID laptop reports a touch PRIMARY pointer (coarse +
  // hover:none), so `primaryTouch` is true even though it's driven with a
  // trackpad. Two independent desktop signals override that:
  //   (a) v1.45.5 (Dean, Surface Laptop Studio): the device's OS is a
  //       desktop-class one (Windows / Chrome OS). Chromium on such a touch
  //       laptop reports NO fine pointer AND NO hover — media-query-identical to
  //       a phone (confirmed on Dean's Surface: any-pointer:fine=false), so the
  //       pointer signals alone CANNOT catch it; the OS is the only reliable
  //       tell. See `isDesktopClassPlatform` for why it's Win/CrOS only (never
  //       Mac — iPadOS masquerades as MacIntel — nor bare Linux — Android
  //       reports it). A real Mac/Linux desktop already reads desktop via its
  //       fine pointer, so it never needs this branch.
  //   (b) v1.45.4: a precise pointer exists ANYWHERE (`any-pointer: fine` — a
  //       trackpad/mouse) on a laptop-sized viewport. Gated on `!narrowViewport`
  //       so a stylus PHONE (any-pointer:fine via an S-Pen, but a narrow screen)
  //       stays MOBILE.
  // Signals undefined (query/API unsupported on an old engine) are falsy here,
  // so those engines keep the exact prior `coarse && noHover` behaviour.
  var hasDesktopSignal = !!opts.desktopPlatform || !!(opts.anyPointerFine && !opts.narrowViewport);
  return primaryTouch && !hasDesktopSignal;
}

// v1.45.5 (Dean, Surface): is `platform` a DESKTOP-CLASS OS whose touchscreen
// devices are laptops (→ desktop UI), not phones/tablets? Matches:
//   - Windows: `navigator.platform` "Win32"/"Win64" AND
//     `navigator.userAgentData.platform` "Windows" — so it fires on plain http
//     (via navigator.platform) too, which is the common self-hosted case and
//     the actual target (Dean's Surface).
//   - Chrome OS: only `navigator.userAgentData.platform` "Chrome OS". NOTE:
//     Chrome OS `navigator.platform` is "Linux x86_64" (the "CrOS" token lives
//     only in the UA STRING, never navigator.platform), so the `/cros/` arm is a
//     defensive belt for the UA-CH value only. A touch Chromebook on plain http
//     (no userAgentData) therefore falls back to mobile — fail-safe, and not the
//     target device.
// Deliberately does NOT match:
//   - "Mac"/"MacIntel": iPadOS Safari masquerades as MacIntel, so matching Mac
//     would wrongly declassify a BARE iPad to desktop. A real Mac has no
//     touchscreen (never primaryTouch) and is already desktop via its fine
//     pointer, so it never needs this.
//   - bare "Linux": Android's `navigator.platform` is "Linux armv8l", so
//     matching Linux would wrongly declassify Android PHONES. A Linux desktop is
//     already desktop via its fine pointer.
// Pure — exported for node:test so every platform string is covered.
function isDesktopClassPlatform(platform) {
  if (typeof platform !== 'string' || !platform) return false;
  return /win/i.test(platform) || /cros|chrome os/i.test(platform);
}

// ---- FR-7 (TF, v1.22.0): loop/repeat pure decision helper ------------------
// Given the loop toggle's state, the persisted `autoplayNext` setting, and
// whether a next item exists in the derived playlist order, decides what the
// 'ended' handler should do: `'repeat'` (replay this item), `'advance'`
// (autoplay to the next item), or `'stop'` (today's default -- leave it
// reset at 0). `loop: true` ALWAYS yields `'repeat'`, regardless of
// `autoplayNext`'s value or whether a next item even exists -- loop takes
// precedence over autoplay-advance, per Dean's reconciliation instruction
// (loop = repeat THIS; autoplay = next), AC49's regression lock. This is a
// pure lookup table over explicit booleans (no DOM/storage read) so it's
// directly `node:test`-able; the live 'ended'-cluster wiring below (the new
// loop listener + `handleAutoplayNext`'s early-return) is a hand-written
// mirror of this exact precedence against LIVE state read at 'ended' time.
function resolveEndedAction(ctx) {
  var opts = ctx || {};
  if (opts.loop) return 'repeat';
  // v1.63 (Dean ruling 2): the QUEUE owns up-next - with autoplay on and a
  // queue entry waiting, 'ended' advances INTO the queue, never the browse
  // context. Loop still outranks everything (loop = repeat THIS, the AC49
  // precedence, "Loop would stop it" in Dean's own words). Queue exhausted
  // or absent -> exactly the pre-v1.63 table.
  if (opts.autoplayNext && opts.queueHasNext) return 'queue-advance';
  // v1.139: `hasNext` means "has an advance TARGET" - since the playlist
  // wrap, the context flow derives that target through
  // resolveAutoplayAdvanceTarget (natural next OR the wrap to the list
  // head), so a multi-item context at its last item still 'advance's.
  // 'stop' remains the truth for single-item/foreign-id contexts and the
  // exhausted queue.
  if (opts.autoplayNext && opts.hasNext) return 'advance';
  return 'stop';
}

// v1.63: the client-side mirror of lib/queue/store.js's nextEntry over the
// SHAPED /api/queue payload (entries + pointerUid): the entry playback
// should advance into, or null (exhausted/empty -> normal autoplay
// behavior resumes). Pure, exported for node:test; the server reducers
// stay the semantics authority - this mirrors, never extends.
function computeQueueNext(queue) {
  var entries = (queue && Array.isArray(queue.entries) ? queue.entries : [])
    .filter(function (e) { return e && typeof e.uid === 'string' && e.uid && typeof e.mediaId === 'string' && e.mediaId; }); // gate S4: the server-normalize malformed filter, mirrored
  if (entries.length === 0) return null;
  var pointerUid = queue && typeof queue.pointerUid === 'string' ? queue.pointerUid : null;
  if (!pointerUid) return entries[0] || null;
  for (var i = 0; i < entries.length; i++) {
    if (entries[i] && entries[i].uid === pointerUid) return entries[i + 1] || null;
  }
  return entries[0] || null; // dangling pointer -> not-started semantics (the server normalizes the same way)
}

// v1.63: the prevEntry mirror - the entry BEFORE the pointer (queue-aware
// Prev), null when not engaged / at the front / dangling.
function computeQueuePrev(queue) {
  var entries = (queue && Array.isArray(queue.entries) ? queue.entries : [])
    .filter(function (e) { return e && typeof e.uid === 'string' && e.uid && typeof e.mediaId === 'string' && e.mediaId; }); // gate NEW-2: BOTH mirrors carry the defensive filter, or neither is a defense
  var pointerUid = queue && typeof queue.pointerUid === 'string' ? queue.pointerUid : null;
  if (!pointerUid) return null;
  for (var i = 0; i < entries.length; i++) {
    if (entries[i] && entries[i].uid === pointerUid) return i > 0 ? entries[i - 1] : null;
  }
  return null;
}

// (Dean, tech-debt #230): does the just-ended / just-stepped item ARE the
// queue's now-playing pointer entry? A chaptered video played as audio carries
// a synthetic `<vid>::c<idx>` current id, but its /api/queue entry records the
// BASE media id (`<vid>`) - so a raw `pointerEntry.mediaId === playingId` can
// NEVER match for a chaptered item, and the server-queue advance to the NEXT
// queued item is silently skipped (playback falls back to in-video chapter nav,
// which walks/loops WITHIN the same file). Match on the BASE id when the loaded
// item is a chapter track (baseMediaId is set - the SAME base id the progress
// save path already resolves to, see saveProgressToServer). Non-chapter items
// pass baseMediaId falsy and match on the raw id exactly as before. Pure;
// exported for node:test. BOTH queue-advance guards (the 'ended' cascade AND
// manualTrackStep) route through this - one match rule, no drift.
function queuePointerMatchesPlaying(pointerEntry, playingId, baseMediaId) {
  if (!pointerEntry || typeof pointerEntry.mediaId !== 'string') return false;
  var effectiveId = baseMediaId || playingId;
  return pointerEntry.mediaId === effectiveId;
}

// ---- v1.41.12 (Dean): chapter loop pure helper ------------------------------
// Resolve the [start, end) bounds of the chapter at `index`: end is the NEXT
// chapter's startTime, or `duration` for the last chapter. Returns null on
// any shape that can't make a sane loop (bad index, malformed startTime, an
// unresolvable or non-positive-width window) so the caller REFUSES to arm a
// broken loop rather than arming one that yanks playback somewhere wrong.
// Pure lookup (no DOM/element reads) -- the live arming site passes the
// element/metadata duration it already has.
function resolveChapterLoopBounds(chapters, index, duration) {
  if (!Array.isArray(chapters) || typeof index !== 'number' || index < 0 || index >= chapters.length) return null;
  var ch = chapters[index];
  if (!ch || typeof ch.startTime !== 'number' || !isFinite(ch.startTime) || ch.startTime < 0) return null;
  var next = chapters[index + 1];
  var end = null;
  if (next && typeof next.startTime === 'number' && isFinite(next.startTime)) end = next.startTime;
  else if (typeof duration === 'number' && isFinite(duration) && duration > 0) end = duration;
  // Gate suggestion (v1.41.12 round 1): a window at or under 0.5s is refused
  // outright -- the clamp's 0.05s epsilon would otherwise sit at/before the
  // start for sub-epsilon widths, degenerating playback into ~250ms seek
  // churn slivers. No real chapter is half a second long.
  if (end === null || end - ch.startTime <= 0.5) return null;
  return { start: ch.startTime, end: end };
}

// ---- v1.109 (Dean): chapter follow-along -- which chapter is the playhead in?
// Pure lookup returning the INDEX of the chapter whose [startTime, nextStart)
// window contains `t` (the last chapter runs to +inf). Returns -1 when there are
// no chapters, when `t` precedes the first chapter's start, or when `t`/chapters
// are malformed. This ONE answer drives every "current chapter" surface (the
// seek-bar segments, the Ch-menu row, the title chip, the hover tooltip), so
// they can never disagree; it's recomputed on the existing rAF fill loop.
// Tolerant of a non-monotonic / duplicate-start set: it returns the LAST index
// whose start is <= t (never throws, never points ahead of the playhead), and
// skips entries with a malformed startTime rather than aborting the whole lookup.
function currentChapterIndex(chapters, t) {
  if (!Array.isArray(chapters) || chapters.length === 0) return -1;
  if (typeof t !== 'number' || !isFinite(t)) return -1;
  var idx = -1;
  for (var i = 0; i < chapters.length; i++) {
    var ch = chapters[i];
    var s = ch && ch.startTime;
    if (typeof s !== 'number' || !isFinite(s) || s < 0) continue;
    // Last qualifying start wins -- deliberately NO early break, so a
    // non-monotonic set still resolves to the last chapter that has begun.
    if (s <= t) idx = i;
  }
  return idx;
}

// v1.109 (Dean): the Ch-menu follow-along highlight, factored out as a pure
// DOM helper so BOTH its axes are unit-testable off a real DOM (no player boot):
//   REVEAL - the item whose data-chapter-index === currentIdx gets the
//            `chapters-menu-item-current` class + aria-current="true";
//   CLEAR  - EVERY other item (and ALL items when currentIdx < 0) loses both.
// The clear axis is the one the repo keeps re-paying for (a highlight that only
// ever ADDS leaves a stale mark on the previous chapter as the playhead moves),
// so it's asserted directly: mark one, move, assert the old one cleared.
function markCurrentChapterItem(items, currentIdx) {
  if (!items) return;
  for (var i = 0; i < items.length; i++) {
    var el = items[i];
    if (!el) continue;
    var isCurrent = currentIdx >= 0 &&
      parseInt(el.getAttribute('data-chapter-index'), 10) === currentIdx;
    el.classList.toggle('chapters-menu-item-current', isCurrent);
    if (isCurrent) el.setAttribute('aria-current', 'true');
    else el.removeAttribute('aria-current');
  }
}

// v1.109 (Dean): the seek-bar segmentation math, pure so it's unit-testable off
// the player. Returns the INTERIOR chapter boundaries as {index, pct} where pct
// is the boundary's position along the bar (0-100). The first chapter's start
// (0, or anything <= 0) and any start at/after the total are excluded -- they
// aren't interior gaps. Empty for a bad/zero total or a non-array. The seek
// overlay draws one gap notch per returned pct; the bar's own red `--seek-fill`
// still shows how far into the current chapter the playhead is.
function chapterBoundaryPercents(chapters, total) {
  if (!Array.isArray(chapters) || typeof total !== 'number' || !isFinite(total) || total <= 0) return [];
  var out = [];
  for (var i = 0; i < chapters.length; i++) {
    var s = chapters[i] && chapters[i].startTime;
    if (typeof s !== 'number' || !isFinite(s) || s <= 0 || s >= total) continue;
    out.push({ index: i, pct: (s / total) * 100 });
  }
  return out;
}

// ---- FR-4 (T1, v1.22.1): persistent playback-speed pure helper ------------
// v1.50.3 (Dean, item A): slower-than-1x joins the list -- 0.25/0.5/0.75,
// the common set. The list stays a MODULE-LEVEL constant so the speed MENU
// (v1.50.3 -- #speed-btn now opens a picker instead of blind-cycling eight
// rates), the </> shortcuts, and loadStoredPlaybackRate's validation always
// agree on the exact same list. Old persisted values are a strict subset,
// so every stored preference survives the widening.
var PLAYBACK_RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

// v1.161 (Dean): a finite, positive playback rate or 1. Used to carry the video's
// live rate onto the background-audio sidecar at handoff - the hidden <audio>
// defaults to 1x, so a 1.5x video otherwise dropped to 1x in the background (and
// only for VIDEO: audio-only never hands off, so it was immune). Guards a 0/NaN/
// negative rate (which would freeze or reverse the sidecar) back to 1.
function sanitizePlaybackRate(rate) {
  var n = Number(rate);
  return (isFinite(n) && n > 0) ? n : 1;
}

// v1.50.3 (Dean, item A): the blind cycle (`nextPlaybackRate`, v1.22.1) is
// RETIRED -- with eight rates, click-to-cycle means up to seven clicks
// through speeds you don't want, so #speed-btn now opens a PICKER (the
// common pattern), built on the chapters-menu popup this bar already has.
// This pure model is the picker's single source of truth: one row per rate,
// 1x labeled 'Normal' (the reference site's own spelling), the active row derived from
// the CURRENT rate with the same unrecognized-degrades-to-normal posture
// the </> stepper uses (never a surprise quarter-speed default).
function buildSpeedMenuModel(currentRate) {
  var active = PLAYBACK_RATES.indexOf(currentRate) !== -1 ? currentRate : 1;
  return PLAYBACK_RATES.map(function (rate) {
    return { rate: rate, label: rate === 1 ? 'Normal' : rate + '×', active: rate === active };
  });
}

// v1.41.11 (Dean: familiar video-site shortcuts): the </> keys step the rate list
// WITHOUT wrapping -- the reference site clamps at both ends ('<' at minimum speed is a
// no-op), and a wrap is an intent inversion for a directional key: '<' at 1x
// meaning "jump to 2x" is the opposite of "slow down" (adversarial-gate W4,
// that release). v1.50.3: every rate is now reachable through the PICKER
// (buildSpeedMenuModel above), so nothing needs a wrap anymore; '<' at 1x
// genuinely slows down (0.75 -> 0.5 -> 0.25, clamped at the floor).
// Pure-lookup contract: an unrecognized current rate degrades to NORMAL-
// adjacent steps (one below/above 1x), never throws. `dir` is +1/-1.
function stepPlaybackRateClamped(current, dir) {
  var idx = PLAYBACK_RATES.indexOf(current);
  // v1.50.3: same normal-not-list-head degradation as nextPlaybackRate --
  // an unrecognized rate stepping "slower" lands at 0.75 (one below normal),
  // stepping "faster" at 1.25, never a surprise jump to 0.25.
  if (idx === -1) idx = PLAYBACK_RATES.indexOf(1);
  var stepped = Math.min(PLAYBACK_RATES.length - 1, Math.max(0, idx + dir));
  return PLAYBACK_RATES[stepped];
}

// ---- FR-5 (T1, v1.22.1): desktop click-video-to-toggle-play/pause guard ---
// Pure gate behind the new desktop-only `#media-player` 'click' listener
// (`wireHostListeners`, below), mirroring `shouldArtSingleTapAct`'s role for
// the audio cover-art surface. Acts ONLY while FULL (matches every other
// FULL-only gesture/shortcut guard in this file) AND only on a non-mobile
// form factor (AC29 -- desktop-only; reuses the SAME `isMobileFormFactor()`
// signal the caller passes in, never a second/divergent "is this mobile"
// check). Mobile video's existing gesture layer and FR-1's custom-bar fix
// are completely untouched by this -- on mobile, taps are owned by `#pp-btn`
// and `wireSkipHoldGestures`, not this listener.
function shouldDesktopVideoTapToggle(playerState, isMobile) {
  return playerState === 'full' && !isMobile;
}

// ---- FR-1 (T1, v1.22.2): #fs-btn audio-vs-video branch decision -----------
// iPhone Safari refuses `requestFullscreen()`/`webkitEnterFullscreen()` on a
// non-video element, so `#fs-btn`'s native-Fullscreen-API path (see
// `enterFullscreen()` below) is a dead no-op for audio -- exactly why
// v1.22.1 hid the button for mobile audio in the first place. This round
// re-shows it (style.css, T2) and gives the SAME button a second, CSS-only
// destination for audio: a full-viewport `.audio-expanded` class toggle on
// `host` (`#player-wrapper`). This pure lookup is the exact seam the live
// `#fs-btn` click handler branches on (below) -- kept here, `node:test`-able
// with no DOM, so the audio/video split is locked independently of the live
// handler's own wiring.
// v1.141 (Dean): the iPhone refusal is a MOBILE constraint that had been
// applied to every platform - desktop "fullscreen" on audio only filled the
// browser window. An EXPLICIT desktop signal (`mobile === false`) now routes
// audio to 'audio-expand-fullscreen': the real Fullscreen API (the v1.138
// stage) with the expanded now-playing view rendered inside it, one button
// press (see `toggleAudioExpandFullscreen()`). Absent/true `mobile` keeps
// the CSS-only expand - the fail-safe surface every platform can render.
function resolveFsButtonAction(ctx) {
  var opts = ctx || {};
  if (!opts.audioMode) return 'native-fullscreen';
  return opts.mobile === false ? 'audio-expand-fullscreen' : 'audio-expand';
}

// ---- Feature A (v1.26.1): reserved-aspect pure helpers ---------------------
// Kills the vertical-video (Shorts) player-box jump: given a known/probed
// width+height, returns a valid CSS `aspect-ratio` value string ("W / H")
// -- or `null` on anything not usable (missing/non-finite/non-positive), so
// callers can safely fall back to style.css's own `var(--media-aspect, 16 /
// 9)` default rather than ever writing an invalid custom-property value.
// Pure/DOM-free so it's directly `node:test`-able; the live caller
// (`applyMediaAspect`, below) is a thin DOM wrapper around this.
function computeMediaAspectRatio(width, height) {
  var w = Number(width);
  var h = Number(height);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return null;
  return w + ' / ' + h;
}

// True only for genuinely PORTRAIT (taller-than-wide) dimensions -- drives
// the `.portrait-media` marker class (style.css) that grants a taller
// mobile-portrait height ceiling than the default 16:9-tuned one, so a
// vertical (Shorts-style) item isn't needlessly cropped down to a
// landscape-shaped box. Landscape/square/missing-or-invalid input is
// `false` -- the existing, tighter clamp stays the default everywhere else
// (16:9, 4:3, and any item with no known dims yet).
function isPortraitMediaAspect(width, height) {
  var w = Number(width);
  var h = Number(height);
  return Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 && h > w;
}

// F2 (v1.26.1 two-reviewer follow-up): true only when BOTH the stored
// (server-known) and the browser-reported dims are individually valid AND
// their PORTRAIT-vs-LANDSCAPE orientation disagrees. This is the "chose the
// simpler option" self-heal from the two-reviewer gate: a rotation-flagged
// phone video probed BEFORE the server-side rotation fix
// (parseFfprobeStreams, server.js) can have stored dims that are the CODED
// (pre-rotation) dims -- landscape-shaped when the video actually displays
// portrait, or vice versa. The `POST /api/videos/:id/dimensions` endpoint's
// no-clobber stays strict (an item that already carries both `width` and
// `height` is never overwritten by a later POST, no exception here) -- this
// helper instead drives a client-side-ONLY visual correction
// (`applyMediaAspect` re-run from the browser's own, already
// rotation-corrected `videoWidth`/`videoHeight`) so at least the CURRENT
// session's box is right, while new scans get it right from the start via
// `parseFfprobeStreams`' own rotation handling. A merely-equal orientation
// (both landscape, both portrait, or either side missing/invalid) is never
// a "mismatch" -- `computeMediaAspectRatio`'s own validity gate is reused so
// invalid input on either side can never trigger a spurious heal.
function mediaAspectOrientationMismatch(storedWidth, storedHeight, browserWidth, browserHeight) {
  if (!computeMediaAspectRatio(storedWidth, storedHeight)) return false;
  if (!computeMediaAspectRatio(browserWidth, browserHeight)) return false;
  return isPortraitMediaAspect(storedWidth, storedHeight) !== isPortraitMediaAspect(browserWidth, browserHeight);
}

// ---- Feature B (v1.26.1): AUDIO-mode caption overlay pure helpers ---------
// iOS can't paint native <track> cues over the cover-art layer in audio
// mode (see #audio-bg-art, style.css), so that mode renders captions via a
// custom overlay built from `cuechange` instead. Strips simple VTT markup
// (`<v Name>`, `<i>`/`</i>`, `<b>`/`</b>`, `<c.class>`, timestamp tags, etc.
// -- any `<...>` span) out of a single cue's raw `.text`: WebVTT allows that
// markup to style NATIVE rendering, but this overlay renders via
// `textContent` only (never innerHTML, matching this codebase's XSS-
// hardening convention elsewhere), so the tags must be stripped rather than
// interpreted. A plain, conservative `<[^>]*>` strip; anything that doesn't
// look like a tag is left completely alone.
//
// KNOWN LIMITATION (QA, v1.26.1 two-reviewer gate): this regex has no way to
// distinguish real VTT markup from a literal `<...>`-shaped span that
// happens to appear in a caption's actual spoken/subtitled text (e.g. a cue
// reading `The result was <3 seconds` or `Use the <Enter> key`) -- both are
// stripped identically, over-stripping the latter. Accepted trade-off: VTT
// markup stripping is the common case this overlay exists for, and a false
// positive here only ever affects the AUDIO-mode custom overlay's display
// text (never the underlying TextTrack cue data, never native `<track>`
// rendering for video, which is unaffected by this function entirely). Not
// fixed -- a real fix needs a proper (or at least tag-name-allowlisted) VTT
// cue-text parser, which is out of scope for this overlay.
function stripVttCueTags(text) {
  if (typeof text !== 'string') return '';
  return text.replace(/<[^>]*>/g, '');
}

// Joins the SIMULTANEOUSLY active cues' (raw, un-stripped) text into the
// overlay's displayed string, one cue per line -- WebVTT allows more than
// one cue to be active at once (e.g. overlapping speaker lines). Each cue's
// own text is tag-stripped and trimmed first; empty/whitespace-only entries
// are dropped so a stray empty active cue never renders a blank pill.
// Returns `''` (never `null`/`undefined`) when nothing is left to show --
// callers treat `''` as "hide the overlay". Pure/DOM-free: takes an array of
// raw strings (already pulled off `TextTrack.activeCues[i].text` by the
// live caller) rather than real `VTTCue`/`TextTrackCueList` objects, so it's
// directly `node:test`-able with no browser cue objects required.
function buildCaptionOverlayText(rawCueTexts) {
  var list = Array.isArray(rawCueTexts) ? rawCueTexts : [];
  var lines = list
    .map(stripVttCueTags)
    .map(function (s) { return s.trim(); })
    .filter(function (s) { return s.length > 0; });
  return lines.join('\n');
}

// v1.399.0 native video surface (plan docs/exec-plans/completed/2026-10-28-native-video-surface.md, S7): under `nativeVideo` the
// element has no media, so its TextTrack never advances and `activeCues` stays empty. The overlay is fed instead by a cue list
// the web parses from the SAME `/api/subtitles/:id` WebVTT and looks up by the proxy's currentTime. The parser is a port of
// lib/transcript.js parseVttCues (+ cleanCueLine, lib/subtitles.js parseVttTimeMs / VTT_CUE_TIMING_LINE), kept identical and
// bound to it by test/unit/native-video-surface-captions.test.js: cue-BLOCK aware (only a timing line at a block boundary opens
// a cue; a payload line that merely looks like one is payload), NOTE / STYLE / REGION blocks and the header skipped, inline
// tags stripped and the common entities decoded; garbage in => [] out. Pure, DOM-free.
var VTT_CUE_TIMING_LINE = /^\s*((?:\d{1,2}:)?\d{1,2}:\d{2}\.\d{3})\s*-->\s*((?:\d{1,2}:)?\d{1,2}:\d{2}\.\d{3})(.*)$/;
var VTT_ENTITY_MAP = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&apos;': "'", '&nbsp;': ' ', '&lrm;': '', '&rlm;': '' };
function parseVttTimeMs(str) {
  var m = /^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\.(\d{3})$/.exec(String(str).trim());
  if (!m) return NaN;
  var hours = m[1] !== undefined ? Number(m[1]) : 0;
  return ((hours * 60 + Number(m[2])) * 60 + Number(m[3])) * 1000 + Number(m[4]);
}
function cleanVttCueLine(text) {
  var raw = typeof text === 'string' ? text : '';
  return raw
    .replace(/<[^>]*>/g, '')
    .replace(/&(amp|lt|gt|quot|#39|apos|nbsp|lrm|rlm);/g, function (m) { return VTT_ENTITY_MAP[m]; })
    .replace(/\s+/g, ' ')
    .trim();
}
function parseVttCues(text) {
  var raw = typeof text === 'string' ? text : '';
  var lines = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  var cues = [];
  var current = null;
  var inSkippedBlock = false;
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    if (line === '' || (!current && line.trim() === '')) { current = null; inSkippedBlock = false; continue; }
    if (current) { var cleaned = cleanVttCueLine(line); if (cleaned !== '') current.lines.push(cleaned); continue; }
    if (inSkippedBlock) continue;
    var m = VTT_CUE_TIMING_LINE.exec(line);
    if (m) {
      var startMs = parseVttTimeMs(m[1]);
      var endMs = parseVttTimeMs(m[2]);
      if (!isFinite(startMs) || !isFinite(endMs)) { inSkippedBlock = true; continue; }
      current = { startMs: startMs, endMs: endMs, lines: [] };
      cues.push(current);
      continue;
    }
    if (/^(NOTE|STYLE|REGION)\b/.test(line.trim()) || /^WEBVTT/.test(line.trim())) { inSkippedBlock = true; continue; }
  }
  return cues;
}
// The cues showing at `tSec` (start <= t < end, as TextTrack.activeCues), in document order, shaped like cues for the overlay.
function vttCuesActiveAt(cues, tSec) {
  var out = [];
  var ms = Number(tSec) * 1000;
  if (!Array.isArray(cues) || !isFinite(ms)) return out;
  for (var i = 0; i < cues.length; i++) {
    var c = cues[i];
    if (c && ms >= c.startMs && ms < c.endMs && c.lines.length) out.push({ text: c.lines.join('\n') });
  }
  return out;
}

// ---- v1.43.1 B2: chapters-menu height clamp (pure math) --------------------
// The chapters popup opens UPWARD from the control bar inside #player-wrapper,
// which is overflow:hidden and (mobile portrait) max-height-capped at 45vh —
// while the menu's own stylesheet cap is 50vh there. Anything taller than the
// space between the bar's top and the wrapper's visible top edge renders its
// FIRST rows into the clipped band above the wrapper: the menu's inner
// scroll can never reach them (they sit at the box's top, which is the part
// being clipped), so on-device the top chapters were only glimpsable while an
// iOS rubber-band overstretch dragged the list content down (Dean's exact
// symptom; css-fullscreen releases the cap, which is why fullscreen "fixed"
// it). Pure resolver for the live measurement (the v1.37.2 measure-don't-
// guess lesson): given the bar's viewport top, the wrapper's viewport top and
// the menu's rendered height, return the px max-height to inline — or null
// when the rendered menu already fits (the stylesheet's vh cap stays
// authoritative in that case; desktop keeps its 45vh exactly).
//   - clipTop clamps at 0: a page-scrolled wrapper whose top edge is above
//     the viewport clips at the VIEWPORT, not at its own off-screen edge.
//   - GAP is the menu's own `bottom: calc(100% + 6px)` anchor gap; INSET
//     keeps a small breathing margin below the clip edge.
//   - The floor keeps a pathological geometry (a tiny wrapper) usable-ish
//     instead of clamping the menu to a sliver; a floored menu may still
//     clip a little top — strictly better than the unclamped status quo.
var CHAPTERS_MENU_ANCHOR_GAP = 6;
var CHAPTERS_MENU_CLIP_INSET = 8;
var CHAPTERS_MENU_MIN_HEIGHT = 96;

// v1.81 write-RBAC: the EFFECTIVE library-modify capability (admin OR flag),
// resolved once from the memoized /api/auth/me. Gates the chapters EDITOR entry
// in the player's chapters menu - a content edit a capability-less member cannot
// perform (the server 403s regardless; hiding just removes a dead affordance).
var playerCanModifyLibrary = false;
try {
  if (typeof fetchCurrentUser === 'function') {
    fetchCurrentUser().then(function (me) {
      playerCanModifyLibrary = !!(me && me.user && (me.user.role === 'admin' || me.user.canModifyLibrary === true));
    });
  }
} catch (_) { /* signed-out shell -> stays false, editor hidden */ }
function resolveChaptersMenuMaxHeight(geom) {
  if (!geom) return null;
  var barTop = geom.barTop;
  var clipTop = geom.clipTop;
  var menuHeight = geom.menuHeight;
  if (typeof barTop !== 'number' || !isFinite(barTop)) return null;
  if (typeof clipTop !== 'number' || !isFinite(clipTop)) return null;
  if (typeof menuHeight !== 'number' || !isFinite(menuHeight) || menuHeight <= 0) return null;
  var avail = Math.floor(barTop - CHAPTERS_MENU_ANCHOR_GAP - Math.max(clipTop, 0) - CHAPTERS_MENU_CLIP_INSET);
  if (menuHeight <= avail) return null; // already fits — leave the CSS cap in charge
  return Math.max(avail, CHAPTERS_MENU_MIN_HEIGHT);
}

// Guarded so requiring this file in Node (for unit tests) never touches
// `window`/`document` -- mirrors common.js's own `if (typeof window ...)`
// runtime guard immediately below.
// v1.67.5 (Dean's on-device trigger): the faux-fullscreen SCROLL KEEPER's
// pure plan. iOS Safari does not lock body scrolling via
// `body.ft-css-fullscreen { overflow: hidden }`, so touch gestures on the
// fixed overlay (scrubbing, double-tap skip, rubber-banding) drift the page
// scroll underneath faux-fullscreen; exiting restored the layout but not
// the scroll, leaving the video top tucked under the fixed header.
// `setCssFullscreen` runs this plan on every call:
//   - OFF -> ON  captures the current scroll (the pre-entry position).
//   - ON  -> OFF restores the capture - but ONLY while the player is still
//     FULL. The dock/close off-path (`applyControlsMode`'s
//     `state !== STATE_FULL` guard) runs around a navigation, and restoring
//     the watch page's offset onto the DESTINATION view would clobber it.
//     (v1.311.2 correction, QA r1: the router's dock runs BEFORE its scroll
//     placement - swapToView -> applyPlayerTransition -> dock(), then
//     placePageScroll; the watch->watch TEARDOWN below runs AFTER it.)
//     The capture is ALWAYS cleared on exit.
//   - No-transition calls (the off-path re-asserts constantly; a second
//     `on` from the webkitbeginfullscreen intercept) are inert - an
//     already-on re-capture would save a DRIFTED position and defeat the
//     whole restore.
// `restoreTo` is null-or-number: 0 is a real position, and a non-number
// capture never restores (typeof guard - the coercion scar).
//
// v1.67.5 gate C1 (adversarial, measured repro): `restoreEligible` is
// CALLER eligibility, not player state. The first cut gated restore on
// `state === STATE_FULL` alone - but watch->watch navigation never docks
// (shouldDockOnTransition('watch','watch') is false), so the TEARDOWN
// off-call runs with state still FULL, AFTER the router has already set the
// new page's scroll, and the restore stamped the OLD page's capture onto
// the NEW page - the exact symptom this fix exists to kill, reintroduced on
// the queue/autoplay-advance and back-navigation paths. The teardown
// ON->OFF is only ever reachable cross-page, so it must NEVER restore. The
// discriminator is therefore the CALL SITE: only the explicit fullscreen
// exit button opts in (setCssFullscreen's `restoreScroll` option, belt-and-
// braces AND-ed with the FULL check there).
function resolveCssFsScrollPlan(wasOn, nextOn, restoreEligible, savedY, currentY) {
  if (!wasOn && nextOn) {
    // v1.68: capture-if-not-held. A capture can already be held when faux
    // fullscreen enters: the rotate handoff (native enter captured, the
    // intercept exits native and enters faux) - by faux-enter time iOS may
    // have moved the page, so the ORIGINAL capture must survive.
    if (typeof savedY === 'number' && !isNaN(savedY)) return { savedY: savedY, restoreTo: null };
    return { savedY: typeof currentY === 'number' && !isNaN(currentY) ? currentY : 0, restoreTo: null };
  }
  if (wasOn && !nextOn) {
    return {
      savedY: null,
      restoreTo: (restoreEligible && typeof savedY === 'number' && !isNaN(savedY)) ? savedY : null,
    };
  }
  return { savedY: typeof savedY === 'number' && !isNaN(savedY) ? savedY : null, restoreTo: null };
}

// v1.68.2 (Dean's on-device FAIL of the v1.68.1 rotation fix): the rotation
// DEAD-ZONE decision. Rotating the INLINE watch page (no fullscreen
// involved) and back leaves the page "shifted up" - iOS preserves the
// scroll offset in raw PIXELS across the rotation, but portrait stacks
// ~190px more chrome above the player than landscape (logo row + search
// row vs one bar), so rotate-and-back deposits exactly that layout delta
// as residual scrollY and the video top tucks under the fixed header.
// v1.68.1's cap nudge addressed a stale-vh BOX mechanism the screenshots
// also supported; measured on-device it did not resolve the symptom - the
// scroll delta is the real (or at least the dominant) mechanism.
//
// The decision is CAPTURE-FREE by design: after a rotation settles, a
// scroll position strictly between page top and the player's own document
// top is a "dead zone" - above the page's raison d'etre but below its
// natural top. The user practically never parks there (the zone is the
// header chrome), while the rotation bug deposits the page EXACTLY there.
// Snap to top. Positions at/past the player (comments reading) are left
// to iOS's own content anchoring, which is correct there. Capture-free
// means no dependence on WHEN the orientation event fires relative to
// iOS applying its erroneous shift - every settle pass just re-evaluates.
// Non-numbers/NaN never snap (the coercion scar, as everywhere).
function resolveRotationTopSnap(scrollY, playerDocTop) {
  if (typeof scrollY !== 'number' || isNaN(scrollY)) return false;
  if (typeof playerDocTop !== 'number' || isNaN(playerDocTop)) return false;
  return scrollY > 0 && scrollY < playerDocTop;
}

// (Dean, all-views player cap) Pure: the video's available-height cap in px =
// viewport height MINUS the player's measured top offset MINUS the control-bar +
// border reserve. Never negative. player.js measures this and writes it into the
// `--player-cap-h` custom property; the CSS width cap reads it as `capH * 16/9` so
// the 16:9 player never grows taller than the space below it (watch/music/podcasts/
// shows alike). Measured (not a fixed budget) so it is correct in EVERY view
// regardless of how much chrome sits above the player.
function computePlayerCapHeight(innerHeight, slotTop, reservePx) {
  var h = (Number(innerHeight) || 0) - (Number(slotTop) || 0) - (Number(reservePx) || 0);
  return h > 0 ? Math.round(h) : 0;
}
// Pure: does this in-flow player get the height cap? Only the FULL, real
// `#player-slot`, video-ish player - never docked/fullscreen/audio-expanded, and
// never the reader's compact audio bar (`.reader-player-slot` owns its own size;
// capping it was the v1.275.0 gate regression).
function shouldCapPlayerHeight(o) {
  o = o || {};
  return !!o.isFull && o.slotId === 'player-slot' && !o.slotIsReader
    && !o.audioExpanded && !o.cssFullscreen;
}

// v1.317 (Dean, T1): the ONE writer of the era-style Theatre button in the
// player control bar (`#theater-btn`, a `.pc-btn` just before the settings cog).
// The control bar lives in the shared player host, which is parity-locked
// byte-identical across every shell, so the button cannot be baked into the
// markup; it is injected at runtime by whichever VIEW wires it (watch.js's
// ensureCogControlsInjected, music.js's bindTheaterControl). Before this, the
// markup lived only in watch.js: the button existed after a watch visit (and
// rode into the persistent host on a soft-nav into Music, dead - its click
// listener died with the watch view's abort signal) and did not exist at all
// on a cold-load of /music. One writer here; each view binds its OWN click on
// its OWN signal and re-stamps aria-pressed from its own persisted state.
// Id-guarded: returns the existing button when present (so whichever view
// injects first wins and the other reuses), null when the host is not in the
// document yet (the template is cloned lazily on the first load()).
//
// The glyph (v1.188/v1.191, Dean): a popcorn bucket - an evenodd tub with
// cut-out stripes plus a rim lip with puffs, all currentColor so it inherits
// the era tokens exactly like the gear; the `<g>` scales it 1.2x and re-centres
// it so its footprint matches the neighbouring cog ("same size as the cog").
// Decorative only; aria-label carries the meaning.
var THEATER_BTN_HTML = ''
  + '<button type="button" id="theater-btn" class="pc-btn theater-btn" aria-label="Toggle theatre mode" aria-pressed="false">'
  + '<svg class="pc-svg-ico" viewBox="0 -960 960 960" aria-hidden="true">'
  + '<g transform="matrix(1.2 0 0 1.2 -98 54)">'
  + '<path fill-rule="evenodd" d="M256-556 704-556 652-116 308-116ZM394-544 452-544 452-128 394-128ZM508-544 566-544 566-128 508-128Z"/>'
  + '<path d="M242-596 718-596 704-556 256-556ZM254-648a58,58 0 1,0 116,0a58,58 0 1,0 -116,0ZM328-704a70,70 0 1,0 140,0a70,70 0 1,0 -140,0ZM428-684a64,64 0 1,0 128,0a64,64 0 1,0 -128,0ZM518-706a68,68 0 1,0 136,0a68,68 0 1,0 -136,0ZM606-646a58,58 0 1,0 116,0a58,58 0 1,0 -116,0ZM398-636a46,46 0 1,0 92,0a46,46 0 1,0 -92,0ZM494-634a46,46 0 1,0 92,0a46,46 0 1,0 -92,0Z"/>'
  + '</g></svg>'
  + '</button>';
function ensureTheaterButton(doc) {
  var d = doc || (typeof document !== 'undefined' ? document : null);
  if (!d) return null;
  var existing = d.getElementById('theater-btn');
  if (existing) return existing;
  var controls = d.getElementById('player-controls');
  var cog = d.getElementById('settings-btn');
  if (!controls || !cog) return null;
  cog.insertAdjacentHTML('beforebegin', THEATER_BTN_HTML);
  return d.getElementById('theater-btn');
}

// UI pass D7 (Dean's device instrument for rotation / Pocket): the ?debugLifecycle=1 log records
// every resize, orientationchange and visualViewport resize with the sizes the page saw - the
// layout viewport, the visual viewport, the screen orientation and whether the device class is a
// phone - so a "visual resize" on device can be read back line by line. Pure: `win` is the window.
function formatViewportDetail(win) {
  try {
    var w = win || {};
    var parts = [Math.round(w.innerWidth) + 'x' + Math.round(w.innerHeight)];
    var vv = w.visualViewport;
    if (vv) parts.push('vv ' + Math.round(vv.width) + 'x' + Math.round(vv.height) + (vv.offsetTop ? ' +' + Math.round(vv.offsetTop) : ''));
    var o = w.screen && w.screen.orientation && w.screen.orientation.type;
    if (o) parts.push(String(o));
    var html = w.document && w.document.documentElement;
    parts.push(html && html.classList && html.classList.contains('is-phone') ? 'phone' : 'not-phone');
    // v1.341.3: the document scroll too (the rotation bump was a stray scroll the size of the top
    // safe-area inset; the log must show it).
    if (typeof w.pageYOffset === 'number') parts.push('y ' + Math.round(w.pageYOffset));
    return parts.join(' · ');
  } catch (_) { return '?'; }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    mediaElementHoldsMedia, // v1.406.1: a teardown resets only an element that holds media
    resolveOfflineLocalSrc, // v1.387.0 offline playback: the phone's copy to play online, or null
    pipRouteDecision, // v1.404.0: which door the picture-in-picture row uses
    formatViewportDetail, // UI pass D7: the viewport line of the ?debugLifecycle=1 log
    ensureTheaterButton, // v1.317 (T1): the one writer of #theater-btn (watch + music inject through it)
    resolveCssFsScrollPlan,
    // v1.68.2: the rotation dead-zone snap decision (see its header).
    resolveRotationTopSnap,
    // (Dean) the all-views player height-cap pure core (the DOM measure is a
    // browser-only shell; the FEEL on a wide monitor is Dean's device pass).
    computePlayerCapHeight, shouldCapPlayerHeight,
    // v1.63 playback queue: the ended-table extension + the client mirror
    // of the server's nextEntry (the server reducers stay the authority).
    computeQueueNext,
    computeQueuePrev,
    // (Dean, tech-debt #230): the base-id-aware queue pointer match - a chaptered
    // video's `::c` current id must match its base-id queue entry, or it never advances.
    queuePointerMatchesPlaying,
    isAdoptLoad,
    isNativeHandBackLoad, // v1.398.0 (S1)
    parseVttCues, vttCuesActiveAt, cleanVttCueLine, // v1.399.0 (S7): captions from the proxy time
    nativeHandBackCarry,
    resolveBaseHandoff, // v1.344.2: Listen -> Watch carries the chapter row's place (and pause)
    resolveExplicitStart, // v1.352 L1: &t= on a watch link
    applyAdoptFlavor, placeFloorAllows, validPlaceFloor, nextPlaceFloor, placeFloorSaveId, // v1.382.0: the Feed's From the beginning floor
    presenceSurfaceForResumeMode, // v1.304 handoff modality: the ping's watch/listen flavor
    shouldDockOnTransition,
    nextPlayerState,
    shouldPauseForLifecycleEvent,
    shouldReleaseForLifecycleEvent,
    BG_AUDIO_STATES,
    nextBackgroundAudioState,
    shouldHandOffToBackgroundAudio,
    // v1.121: the position pre-sync gate (the lock-blip tuning).
    shouldPresyncBgAudio,
    // Lock-to-audio phase 1: the background-audio timing log's pure halves.
    BG_TIMING_ENABLED_STORAGE_KEY,
    BG_TIMING_LOG_STORAGE_KEY,
    BG_TIMING_LOG_CAP,
    bgTimingMetrics,
    appendBgTimingRecord,
    // v1.27.2 (pre-pause candidate bridge): pure freshness check for the
    // pause->visibilitychange bridge -- see its own comment.
    isFreshPrePauseCandidate,
    shouldShowResumeOverlay,
    shouldResumeMidTrack,
    resolveResumeThreshold,
    // v1.363: the resume decision (auto / ask), the mode and countdown readers, the dock rules.
    resolveResumeStart,
    resolveResumeMode,
    resolveResumeCountdownConfig,
    resolveResumeCountdownSeconds,
    resumeCountdownLabel,
    RESUME_COUNTDOWN_SECONDS_DEFAULT,
    RESUME_COUNTDOWN_SECONDS_MAX,
    resolveDockedResumeAction,
    resolveDockTransitionResumeAction,
    // v1.50: the resume keyboard decision table (R / S while the prompt shows, S for the toast).
    resolveResumeShortcutAction,
    // v1.50 item 6: rotate-to-landscape auto-fullscreen requires playing.
    shouldAutoFullscreenOnRotate,
    // v1.118: the custom-video faux-fullscreen rotate decisions.
    shouldEnterFauxOnRotate,
    sidewaysFullscreenDecision,
    shouldExitFauxOnRotate,
    // v1.277: the iOS music stuck-state reconcile gate + its audio-expand clear decision.
    shouldForceInlineAudioOnReconcile,
    shouldClearStuckAudioExpand,
    captureAutoplayAdvanceForLoad,
    // v1.130: immersive carry-on-advance (fullscreen survives autoplay/skip).
    captureImmersiveCarryForLoad,
    resolveImmersiveCarryTarget,
    // v1.131: CarPlay pause-provenance diagnostics detail line.
    formatPauseProvenance,
    // v1.336: the video's own state per media event (the D1 black-picture instrument).
    formatVideoStateDetail,
    formatPlayerStripDetail, // v1.376.0 (W5): the player:strip line of the lifecycle log
    videoStateDelta,
    formatFrameSeries,
    // v1.362.2 (D5): the frozen-picture decision behind video:frozen / video:thawed.
    frozenPictureDecision,
    // v1.161.1: the MediaSession-action arrival detail line (element + bg state).
    formatMsActionDetail,
    // v1.161.4: the runtime silent-WAV builder (the background keep-alive's loop).
    buildSilentWavDataUri,
    // v1.161 (Dean): the background-audio playback-rate carry sanitizer.
    sanitizePlaybackRate,
    // v1.134: video tap-to-pause reveal-consume + stamp-idempotence decisions.
    shouldConsumeTapAsReveal,
    nextVideoTapStamp,
    // v1.138: desktop fullscreen stage mount/exit decisions.
    resolveLoadMountTarget,
    resolveStageExitPlacement,
    // v1.139: autoplay playlist wrap-around.
    resolveAutoplayAdvanceTarget,
    clampVolume,
    seekCommitTarget,
    scrubRatioFromPointer,
    // v1.92 storyboard geometry (shared with the card preview).
    storyboardFrameForTime,
    storyboardTile,
    classifyTapGesture,
    inTapRunDecision, // v1.362.2 (D1): the tap run, shared by the reveal grace and the loupe cancel
    pictureTouchCancelDecision, // v1.362.3 (E1): every picture touch cancels while FULL (no text loupe)
    holdDragDecision,
    holdRatePickDecision,
    // v1.362: minimize into the mini player (the pull-down and the chevron).
    minimizeAllowedDecision,
    minimizeChevronShownDecision,
    MINIMIZE_PEEK_MS,
    minimizeDragDecision,
    minimizeReleaseDecision,
    minimizeDragTransform,
    // v1.390.0: a drag on the picture scrolls the page on a sideways phone, with a glide after the lift.
    pictureScrollAllowedDecision,
    pictureScrollDragDecision,
    pictureScrollGlideDecision,
    SCROLL_DRAG_DOMINANCE,
    SCROLL_GLIDE_MIN_V,
    SCROLL_GLIDE_STOP_V,
    SCROLL_GLIDE_FRICTION,
    MINIMIZE_COMMIT_FRAC,
    MINIMIZE_FLICK_V,
    shouldArtSingleTapAct,
    rotateIgnoredForHost,
    resolveMobileFormFactor,
    isDesktopClassPlatform,
    resolveEndedAction,
    // v1.41.12: chapter-loop bounds resolver -- see resolveChapterLoopBounds.
    resolveChapterLoopBounds,
    // v1.109: chapter follow-along -- the shared "current chapter" resolver.
    currentChapterIndex,
    // v1.109: the Ch-menu current-chapter highlight applier (reveal + clear).
    markCurrentChapterItem,
    // v1.109: the seek-bar segmentation math (interior chapter boundaries).
    chapterBoundaryPercents,
    // v1.50.3: the speed PICKER's pure row model (nextPlaybackRate -- the
    // retired blind cycle -- is gone with its only caller; see
    // buildSpeedMenuModel's header).
    buildSpeedMenuModel,
    // v1.41.11: the </> shortcuts' clamped step -- see stepPlaybackRateClamped.
    stepPlaybackRateClamped,
    shouldDesktopVideoTapToggle,
    resolveFsButtonAction,
    computeMediaAspectRatio,
    isPortraitMediaAspect,
    mediaAspectOrientationMismatch,
    stripVttCueTags,
    buildCaptionOverlayText,
    // v1.43.1 B2: chapters-menu clip clamp -- see resolveChaptersMenuMaxHeight.
    resolveChaptersMenuMaxHeight,
  };
}

(function () {
  if (typeof window === 'undefined' || typeof document === 'undefined') return; // node:test never touches this file

  var STATE_CLOSED = 'closed';
  var STATE_FULL = 'full';
  var STATE_DOCKED = 'docked';

  // v1.30.0 T7 (A5): `GET /api/videos` is now PAGINATED (server-authoritative,
  // default page size 60 -- see server.js's T6, `{ items, total, offset,
  // limit }`). `handleAutoplayNext`'s deriveOrderedIds computation (below)
  // needs the FULL folder set -- the just-ended item's next-in-order
  // neighbor could otherwise sit past a truncated page-1 boundary and
  // autoplay would silently stop advancing. Mirrors watch.js's own
  // FULL_LIST_QUERY_LIMIT constant/rationale exactly (kept as a separate
  // per-file constant -- both files load as classic, same-global-scope
  // `<script>` tags, so a shared top-level identifier name would collide).
  var AUTOPLAY_ADVANCE_FULL_LIST_LIMIT = 1000000;

  var state = STATE_CLOSED;
  var currentId = null;
  var currentData = null;
  var placeFloor = null; // v1.382.0: { id: <save id>, sec } - see nextPlaceFloor / placeFloorAllows above
  var loadGeneration = 0; // invalidated on every real (non-adopt) load/close so a stale poll/timer can never act on the wrong media

  // The single, ever-cloned host + the elements inside it (queried once).
  var host = null;
  var mediaPlayer = null;
  var audioBgArt, audioVisualizer, audioVisualTitle, audioVisualFolder;
  var skipControls, skipRippleLeft, skipRippleRight, speedBadge;
  var transcodeOverlay, transcodeSpinner, transcodeTitle, transcodeMessage;
  var resumeToast, resumeTimeStr, resumeRestartBtn; // UI pass S3 (D8.2): the resume toast
  var resumeOverlay, resumePromptTime, resumeYesBtn, resumeNoBtn; // v1.363: the "Resume playback?" prompt

  // FR-2 (T2, v1.21.0): the custom control bar + cover-art play/pause glyph.
  var playerControls, ppBtn, timeCur, seekBar, timeDur, muteBtn, volBar, fsBtn, artPlayGlyph;
  // v1.73 (Dean ruling 6): Prev/Next TRACK buttons - audio full view only.
  var trackPrevBtn, trackNextBtn;

  // FR-8(b) (TG, v1.22.0): native Picture-in-Picture button, queried/wired
  // once alongside the rest of the custom bar above.
  var pipBtn;
  var pipWatchdog = 0, pipWatchWant = true, pipLabel = null; // v1.404.0 (R3, R1): a request nobody answered, and the state it asked for; the player box's "Playing in picture-in-picture"

  // FR-4 (T1, v1.22.1): persistent playback-speed cycle button, queried/
  // wired once alongside the rest of the custom bar above.
  var speedBtn;
  // v1.50.3: the speed PICKER popup (#speed-menu) -- chapters-menu pattern.
  var speedMenu;

  // A6 (T16, v1.24 UX Round, Wave 5): the ONE approved player-controls
  // exception -- the CC (captions) toggle button + the <track> element it
  // controls. Both live INSIDE the persistent host (ccTrack is a child of
  // #media-player itself), queried/wired once alongside the rest of the
  // custom bar above, so they ride the reparented host across FULL/DOCKED/
  // CLOSED exactly like #pip-btn/#speed-btn.
  var ccBtn, ccTrack;
  // v1.34 T3 (chapters): the picker button + its popup menu (all five shell
  // templates carry both, parity-locked). currentChapters mirrors the
  // RESOLVED list GET /api/videos/:id served for the loaded item
  // (manual > embedded > description -- resolved server-side).
  var chaptersBtn, chaptersMenu;
  // v1.112 (Dean): the settings COG + its popup. The cog centralizes the
  // relocated Speed/CC/PiP rows (now children of #settings-menu -- their own
  // ids/handlers are unchanged). Queried once alongside the rest of the custom
  // bar so they ride the reparented host across FULL/DOCKED/CLOSED.
  var settingsBtn, settingsMenu;
  var currentChapters = [];
  // v1.109 (Dean): chapter follow-along -- the index of the chapter the playhead
  // is currently in (-1 = none/before-first/no-chapters), resolved from the live
  // position by currentChapterIndex and fanned out to every "current chapter"
  // surface by setCurrentChapter (below). Session state, reset to -1 on every load.
  var currentChapterIdx = -1;
  // v1.41.12 (Dean: "loop that specific section -- like a music album"):
  // the armed chapter loop, or null. { start, end, index } resolved via
  // resolveChapterLoopBounds at arm time. SESSION-ONLY by design: cleared on
  // every load (teardownMediaState) and whenever the chapter set is edited
  // (applyChaptersForMedia) -- indexes shift under an edit, so carrying the
  // loop across one would loop the wrong section.
  var chapterLoop = null;
  var chaptersOutsideCloseWired = false;
  // Assigned inside wireHostListeners' closure; no-op stubs until then so a
  // teardown racing first wiring can never throw.
  var applyChaptersForMedia = function () {};
  var resetChaptersUi = function () {};
  // v1.109 chapter follow-along: the Ch-menu row applier is assigned inside
  // wireHostListeners' closure (it reaches the menu-build internals); inert no-op
  // until then so the dispatcher never throws before wiring. (The title chip and
  // seek segments are plain main-level functions -- they touch only main-level
  // refs -- so they need no bridge.)
  var applyCurrentChapterToMenu = function () {};

  // Feature B (v1.26.1): the AUDIO-mode custom caption overlay -- created
  // once in ensureHost() (never touches the shared player-host-template
  // markup, so all 5 shells stay untouched) and appended inside `host`
  // alongside the elements above, so it rides the reparented host exactly
  // like everything else. `audioCaptionsOn` is this controller's own
  // "is the user's CC toggle currently ON, for the CURRENT audio item"
  // flag -- reset on every teardown (see teardownMediaState) and whenever
  // the button itself is clicked off.
  var ccOverlayEl, ccOverlayTextEl;
  // v1.92: the seek-bar storyboard scrub preview (built in JS, never touches
  // the shared player-host-template so all shells stay byte-identical).
  var seekPreviewEl, seekPreviewImgEl, seekPreviewTimeEl, seekPreviewChapterEl;
  // v1.109 (Dean): the seek-bar chapter-segment overlay (gap notches at chapter
  // boundaries) + the ResizeObserver that keeps it aligned to the seek bar as
  // the two-row mobile bar reflows. Absolute, out-of-flow, pointer-events:none --
  // it never joins the flex row, so the battle-won two-row `order` layout is
  // untouched.
  var seekChaptersEl, seekChaptersRO = null;
  // v1.109 / v1.112 (Dean): the current-chapter NAME label ("> Title") ON the
  // control bar. v1.109 was a floating chip; v1.109.1 made it flash-then-fade;
  // v1.112 makes it PERSISTENT (Dean: "know where I am" without overlaying the
  // video) and turns it into the chapters TRIGGER (click -> #chapters-menu, the
  // `Ch` button is gone). The element stays shown the whole time a >1-chapter
  // item plays; only a chapter CHANGE briefly toggles a `.changed` highlight
  // (chapterChipHideTimer clears it). Out of the flex flow like the
  // segments/preview.
  var chapterNowEl, chapterChipHideTimer = null;
  var CHAPTER_CHIP_MS = 3000; // how long the change-highlight lingers, per change
  // v1.93.2: the server sends the (derived) geometry for every eligible video,
  // but the sprite FILE 404s until the scan generates it. Track a per-id preload
  // so the scrub preview only shows once the sprite actually LOADS - otherwise
  // its framed box would appear empty over an ungenerated sprite.
  var seekSpriteId = null, seekSpriteReady = false;
  function ensureSeekSprite(id) {
    if (seekSpriteId === id) return;
    seekSpriteId = id;
    seekSpriteReady = false;
    var img = new Image();
    img.onload = function () { if (seekSpriteId === id) seekSpriteReady = true; };
    // onerror: leave ready=false -> no empty box for a not-yet-generated sprite.
    img.src = '/storyboard/' + encodeURIComponent(id);
  }
  var audioCaptionsOn = false;
  // v1.401.0 (R3): the ONE writer of the captions flag. It also marks the host (`is-cc-on`) so style.css can hold the dock's caption
  // strip open while captions are on (html.ft-native-dock: a fixed two-line strip between the picture and the bar; L3), never per cue.
  function setCaptionsOn(on) {
    audioCaptionsOn = !!on;
    if (host && host.classList) host.classList.toggle('is-cc-on', audioCaptionsOn && nativeDockLive()); // only where it has a consumer (html.ft-native-dock's strip): a browser or a v0.16 app never carries it
  }
  // v1.399.0 (S7): the parsed cue list for the video native plays ({ id, cues } once loaded, { id, cues: null } while the fetch is
  // in flight), and the 250 ms repaint loop that reads the proxy's extrapolated currentTime while captions are on (the proxy fires
  // timeupdate about once a second, a cue boundary deserves better)
  var nativeCueList = null;
  var nativeCcTimer = null;

  // v1.26.4 (frozen audio-CC overlay, on-device iOS bug): the last text this
  // controller actually PAINTED into `ccOverlayTextEl` (or `null` when
  // hidden) -- lets `renderActiveCueOverlay` become idempotent (a no-op
  // repaint when nothing changed) so it's safe to call from MULTIPLE data
  // paths (click handler, dual cuechange binding, AND a `timeupdate`
  // fallback -- see wireHostListeners below) without fighting itself or
  // doing needless DOM writes ~4x/sec. Reset to `null` in
  // `hideCaptionOverlay()` so a subsequent re-toggle-on always repaints even
  // if the very first cue happens to match whatever was on screen before.
  var lastCcOverlayText = null;

  // v1.27.0 (background-audio-for-video, EXPERIMENTAL): the hidden <audio>
  // element (created once in ensureHost(), see below) + the small state
  // machine driving the handoff. `bgAudioSettingCached`/`bgAudioStatusKnown`
  // are per-LOAD snapshots (reset in teardownMediaState/close, populated by
  // setupForMedia) -- the whole point of caching is that
  // `attemptBackgroundAudioHandoff` (below) never needs a network round-trip
  // at the worst possible moment (a real background event). `bgAudioGesturePrimed`
  // is also per-load: guards the one-shot muted play()+pause() prime so it
  // only ever runs once per item (see `primeBackgroundAudioElement`).
  var bgAudioEl = null;
  var bgAudioState = BG_AUDIO_STATES.INLINE_VIDEO;
  var bgAudioSettingCached = false;
  // v1.161.3 (Dean, EXPERIMENTAL): the inaudible background keep-alive element -
  // created lazily ONLY when the opt-in setting is on (see startBgKeepAlive).
  var keepAliveEl = null;
  // v1.161.4: the ~3s silent loop the keep-alive plays, built once on first use.
  var keepAliveSilenceSrc = null;
  function getKeepAliveSilenceSrc() {
    if (!keepAliveSilenceSrc) keepAliveSilenceSrc = buildSilentWavDataUri(3, 8000);
    return keepAliveSilenceSrc;
  }
  // v1.35 gate fix (adversarial): the EAGER BUFFER half of the pre-arm
  // (preload=auto + load(), a real network fetch of the whole sidecar per
  // watch) is gated on preExtractAudio -- the setting whose copy discloses
  // resource costs. Cached off the same per-load settings fetch.
  var preExtractAudioCached = false;
  // v1.121 (Dean, lock-blip tuning): the POSITION PRE-SYNC experimental setting
  // (bgAudioSyncPosition) -- cached off the same per-load settings fetch. See
  // shouldPresyncBgAudio + presyncBackgroundAudioPosition.
  var bgAudioSyncPositionCached = false;
  var lastBgAudioPresyncAt = 0; // throttle stamp; reset per load (teardown)
  // v1.34 T4 (Dean): the "Use custom player controls on mobile" setting --
  // when ON, mobile VIDEO in FULL keeps the CUSTOM control bar instead of
  // flipping to the native iOS strip (applyControlsMode below). Cached per
  // load off the SAME per-mobile-video-load GET /api/settings the
  // background-audio feature already fires (one fetch, two flags); fails
  // SAFE to false = native, today's default behavior.
  var mobileCustomPlayerCached = false;
  var bgAudioStatusKnown = null;
  var bgAudioGesturePrimed = false;
  // F-D (v1.27.1): set (synchronously) around every one of THIS file's own
  // internal `mediaPlayer.pause()` calls that are part of a lifecycle-driven
  // pause/release (never around a real user pause -- see the call sites:
  // `attemptBackgroundAudioHandoff`, `handleBackgroundLifecycle`'s plain-pause
  // fallback, `releaseAudioSession`). Consulted by the SECOND handoff trigger,
  // `handlePossibleIOSPrePauseHandoff` (wired on mediaPlayer's own 'pause'
  // event, below) so it can tell "our own programmatic pause, already being
  // handled by the lifecycle path" apart from a genuine iOS system-pause that
  // preceded `visibilitychangeHidden`. NOT per-load state (deliberately never
  // reset in teardownMediaState/close) -- it is only ever true for the
  // synchronous duration of one of the pause() calls above, so there is
  // nothing to leak across loads.
  var suppressPauseHandoff = false;
  // v1.27.2 (pre-pause candidate bridge): timestamp of the most recent
  // UNSUPPRESSED, otherwise-eligible `mediaPlayer` 'pause' event that could
  // not be classified at pause time. Dean's on-device overlay proved the
  // real iOS lock sequence is: system-pause FIRST (dispatched while
  // `document.visibilityState` is still 'visible'), THEN
  // `visibilitychangeHidden` with `playing=false` -- so NEITHER v1.27.1
  // trigger could ever fire (the 'visibility' trigger saw a paused video;
  // the 'pause-hidden' trigger saw a visible page). This candidate bridges
  // the two signals: the ambiguous pause ARMS it, and a
  // `visibilitychangeHidden` arriving within the window below CONSUMES it
  // as "iOS system-paused us on the way to background" and attempts the
  // handoff then. A deliberate user pause followed by a lock outside the
  // window stays a plain pause. Cleared on consume, on a 'play' event, and
  // in teardownMediaState/close.
  var prePauseCandidateAt = 0;
  // 1500ms: iOS's pause -> visibilitychange gap is typically well under
  // 300ms; this tolerates slow devices. NOTE (two-reviewer gate, v1.27.2):
  // the window alone is NOT the user-intent guard -- a deliberate
  // pause-then-immediate-lock lands inside it. The actual guard is the
  // USER-GESTURE stamp below: an iOS SYSTEM pause has no preceding in-page
  // gesture, while every user pause does (a tap/click/keypress reaches the
  // page even under native iOS controls) -- so a pause following a recent
  // gesture never arms a candidate at all. See
  // handlePossibleIOSPrePauseHandoff.
  var PRE_PAUSE_CANDIDATE_WINDOW_MS = 1500;
  // v1.27.2 (two-reviewer gate fix): timestamp of the most recent in-page
  // user gesture on the player surface (host-level capture-phase
  // touchstart/mousedown/click in wireHostListeners, plus explicit stamps in
  // togglePlayPause for the keyboard path). Consulted ONLY to veto candidate
  // arming: a 'pause' within GESTURE_PAUSE_GRACE_MS of a gesture is a USER
  // pause (custom bar, native-controls tap, art tap, dock, spacebar) and
  // must never arm -- the false positive it prevents (pause -> lock within
  // the window -> audio resumes against an explicit pause) is the exact
  // intent-violation class the v1.27.1 F1 fix closed for the lock screen.
  // Trade-off is deliberately conservative: a REAL system pause that
  // happens to follow a user touch within the grace (tap screen, then lock
  // instantly) is a missed handoff (falls back to today's plain pause) --
  // false negatives cost a feature moment, false positives violate intent.
  var lastUserGestureAt = 0;
  var GESTURE_PAUSE_GRACE_MS = 800;
  // v1.27.0 (F2, two-reviewer gate): a one-shot flag set by
  // `runEndedCompletionCascade` when a video finishes WHILE backgrounded and
  // autoplay-advance would otherwise fire -- deferred rather than attempted
  // mid-background (see that function's own comment for why) and consumed
  // by the very next `handleForegroundSwapBack()`. Per-load, reset alongside
  // every other background-audio flag in teardownMediaState/close.
  var pendingAutoplayNextOnForeground = false;

  var dockCloseBtn = null;
  var dockChromeReady = false;
  // v1.376.0 (W4): setDockShown's root signal (the class and the height property) and its observer.
  var DOCK_SHOWN_CLASS = 'has-player-dock';
  var DOCK_HEIGHT_PROP = '--player-dock-h';
  var dockSizeObserver = null;

  // Player-scoped timers (raw handles, not covered by any AbortSignal) --
  // cleared on close() and whenever a genuinely NEW media is loaded.
  var progressInterval = null;
  var transcodePollTimer = null;
  // F7 (two-reviewer NIT, v1.27.1 post-release): scheduleAudioStatusRepoll's
  // own setTimeout handle -- captured here for the same reason as the other
  // timers above (structural consistency), even though its callback is
  // already generation-guarded (see scheduleAudioStatusRepoll's own comment)
  // and therefore safe to let fire as a no-op. Cleared alongside the others
  // in teardownMediaState/close so a still-pending repoll is cancelled
  // outright on a genuinely new load/close, rather than merely left to
  // no-op once it eventually fires.
  var audioStatusRepollTimer = null;

  var awaitingTranscode = false;
  var liveMode = false;   // desktop AVI: live transcode (seek = restart stream)
  var liveOffset = 0;     // seconds into the source that the current live stream started at
  var savedProgress = 0;

  // FR-2 (T2, v1.21.0): seek-bar scrub/fill-loop + volume-persistence state.
  var isScrubbing = false;      // seek-bar drag in progress -- visual only, no currentTime commit until 'change'
  var seekFillRafId = null;     // requestAnimationFrame handle for the seek-bar fill loop; null when not running
  var artGlyphTimer = null;     // fade-out timer for the cover-art play/pause overlay glyph
  var volumeSettable = true;    // iOS Safari feature-detect result (see volumeIsSettable); assumed true until probed
  var VOLUME_STORAGE_KEY = 'ft-volume';
  var MUTED_STORAGE_KEY = 'ft-muted';
  var LOOP_STORAGE_KEY = 'ft-loop'; // FR-7 (TF, v1.22.0) -- watch-page-local preference, NOT a server db.settings setting (mirrors the v1.21 FR-9 ft-theater pattern)
  var RATE_STORAGE_KEY = 'ft-rate'; // FR-4 (T1, v1.22.1) -- watch-page-local preference, same pattern as VOLUME/LOOP above
  var RESUME_THRESHOLD_STORAGE_KEY = 'filetube_resume_threshold'; // D2 (v1.24.0, T13) -- set from the Setup page's "Playback" section (public/js/setup.js); read LIVE (never cached) at every resume decision, see getStoredResumeThreshold below. Named `filetube_*` (not `ft-*`) to match the existing cross-page-list-pref convention (`filetube_sort`/`filetube_format` in main.js/watch.js/common.js), since this is surfaced/settable from a page OTHER than the watch page, unlike VOLUME/MUTED/LOOP/RATE above.

  // One-shot flag (FR-4b, T3): set true in handleAutoplayNext immediately
  // before navigate(). Bug-fix (v1.17.0 two-reviewer gate): this global is
  // captured into `loadAutoplayAdvance` (a PER-LOAD snapshot, below) and
  // unconditionally reset to false at the very START of the next NEW
  // (non-adopt) load -- see `load()` and `captureAutoplayAdvanceForLoad`
  // above -- rather than being read/consumed lazily inside
  // `handleResumePlayback`. Consuming it lazily there leaked: when the
  // autoplay-advanced load needed a transcode, `handleResumePlayback` would
  // return early (still `awaitingTranscode`) WITHOUT consuming the flag, and
  // if that transcode then failed (or the user navigated away first),
  // `handleResumePlayback` never ran again for that load -- leaving the
  // global `true` for a LATER, unrelated manual load to wrongly consume,
  // silently skipping its resume announcement. Capturing+resetting at load START
  // instead means the global is cleared the instant the NEXT load begins,
  // regardless of how (or whether) that load's own resume decision resolves.
  var autoplayAdvancePending = false;

  // Per-load snapshot of `autoplayAdvancePending`, captured exactly once at
  // the start of every genuine (non-adopt) load -- see `load()`. This is what
  // `handleResumePlayback` actually reads (via `shouldShowResumeOverlay`),
  // so a load reached by autoplay-advancing still suppresses its resume
  // overlay correctly even if `handleResumePlayback` runs much later (e.g.
  // after a transcode finishes) -- the guard `gen !== loadGeneration` at the
  // top of `handleResumePlayback`/`pollTranscodeUntilReady` already ensures a
  // STALE gen's poll chain can never read a since-overwritten value here.
  var loadAutoplayAdvance = false;
  // v1.344.2: this load's Listen -> Watch handoff ({ t, paused } or null), captured in load() before
  // the teardown loses the chapter row's element state - see resolveBaseHandoff.
  var loadBaseHandoff = null;
  // v1.352 L1: this load's explicit start (data.startAt, from a `&t=` link) and the last one applied, so
  // the watch page's later same-id loads (adopts carrying the same value) never seek twice.
  var loadStartAt = null;
  var appliedStartAt = null;

  // v1.130 immersive carry-on-advance: one-shot arm + per-load snapshot,
  // exactly the `autoplayAdvancePending`/`loadAutoplayAdvance` pattern above
  // (armed immediately before every CONTINUATION navigation/handler call;
  // captured + unconditionally cleared at the start of every genuine new
  // load via `captureImmersiveCarryForLoad`, which also requires the
  // immersive class to still be LIVE at load start - see its header).
  // `loadImmersiveCarry` holds 'video' | 'audio' | null for THIS load.
  var immersiveCarryPending = false;
  var loadImmersiveCarry = null;
  // v1.389.0 (D3/D4): the ONE shot per video at which a phone already sideways enters the faux fullscreen
  // (see sidewaysFullscreenDecision). Armed by every real load, spent by the first decision that is not 'wait'.
  // Spending it IS the "respect an exit" rule: leaving fullscreen while sideways can never re-arm it, and only
  // the next load (a new video, an auto-advance included) or a real rotation (onOrientationChange's own
  // enter-while-playing path, untouched) brings the fullscreen back.
  var sidewaysFsPending = false;

  // v1.138 desktop fullscreen stage: the never-moving shell container the
  // host reparents INTO for native fullscreen (see the exec plan). The flag
  // is true from the reparent+request until the fullscreenchange exit (or a
  // refused request's immediate rollback); while true, dock() no-ops and
  // every load mounts into the stage (resolveLoadMountTarget).
  var fsStageEl = null;
  var stagedFullscreen = false;

  var currentChannelName = '';
  var lastPositionSync = 0;
  var POSITION_SYNC_MS = 5000;

  var AUDIO_PLAYER_MODE = 'background'; // 'background' (default) | 'visualizer' (fallback) -- see watch.js's original comment for the feasibility finding this preserves

  var SKIP_SECONDS = 15;

  // ---- small shared helpers -------------------------------------------------

  function isMobileViewport() {
    return window.matchMedia('(max-width: 768px)').matches;
  }

  // FR-1 (T1, v1.22.0): browser wrapper around `resolveMobileFormFactor`
  // (pure, above) -- reads the actual `window.matchMedia` results and
  // delegates the decision to the pure helper. Detects an unsupported media
  // query the same way every browser does: an unrecognized/invalid query
  // string normalizes to `mql.media === 'not all'`, which is reported as
  // `undefined` so the pure helper falls back to width. This is the SAME
  // named helper FR-8(a) reuses for its pause-on-hidden scoping (AC78) --
  // never a second, divergent "is this mobile" implementation.
  function matchMediaBool(query) {
    if (typeof window.matchMedia !== 'function') return undefined;
    var mql = window.matchMedia(query);
    if (mql.media === 'not all') return undefined; // query unsupported by this engine
    return mql.matches;
  }

  function isMobileFormFactor() {
    // v1.45.5: prefer the modern client-hint platform (secure-context only),
    // fall back to navigator.platform — which works on plain http/LAN, the
    // common self-hosted case, so the Windows/CrOS signal isn't lost there.
    var uaData = navigator.userAgentData;
    var platform = (uaData && typeof uaData.platform === 'string' && uaData.platform)
      || (typeof navigator.platform === 'string' && navigator.platform)
      || '';
    return resolveMobileFormFactor({
      coarsePointer: matchMediaBool('(pointer: coarse)'),
      noHover: matchMediaBool('(hover: none)'),
      anyPointerFine: matchMediaBool('(any-pointer: fine)'), // v1.45.4: a trackpad/mouse anywhere => desktop hybrid
      desktopPlatform: isDesktopClassPlatform(platform), // v1.45.5: Windows/CrOS touch device => desktop-class laptop
      narrowViewport: window.matchMedia('(max-width: 768px)').matches,
    });
  }

  // FR-1 (T1, v1.22.0 -- RETIRED, v1.22.1 -- PARTIALLY REINSTATED, mobile-
  // native-controls round): the impure applier. v1.22.0 gave mobile video the
  // iOS native `controls` strip; v1.22.1 retired that entirely (see the pure
  // helper section above) because iOS's inline `<video controls playsinline>`
  // strip auto-hides during playback and does not reliably re-reveal under
  // this file's own gesture layer, leaving mobile-video users with NO visible
  // controls at all -- so every case became the custom `#player-controls` bar.
  // That custom bar, however, has no reliable path to iOS's native
  // fullscreen -> orientation-lock -> background-audio chain (only the
  // BROWSER's own native `<video controls>` strip does), so this round
  // reinstates native controls for mobile VIDEO, but ONLY while FULL (never
  // DOCKED -- the ~160px docked miniplayer would be unusable with a native
  // strip and could hijack `#player-dock`'s tap-to-expand, so docked mobile
  // video keeps the trimmed custom bar) and gates the custom gesture layer
  // off whenever native controls are showing (see `inNativeControlsMode()`
  // and its `wireSkipHoldGestures()` call sites below) so the two surfaces
  // never fight each other -- the exact failure mode v1.22.1 fixed. Desktop
  // (any media type) and mobile AUDIO are completely unaffected: `isVideo`
  // and `mobile` both gate the native branch, so neither ever sets `controls`
  // or `.native-controls`. Still toggles `.ff-mobile` on `host`
  // (`#player-wrapper`) from `isMobileFormFactor()` -- still needed by CSS for
  // mobile touch-target sizing and volume-control hiding (T2's `style.css`
  // changes), independent of the native/custom split. Called synchronously
  // from `mountInSlot()`/`dock()` -- the existing reparent/state-transition
  // points, AFTER `state`/`currentData` are assigned for this transition --
  // never from a `matchMedia` change-listener (AC7: capability is stable
  // across orientation/resize, so re-deriving live is unnecessary).
  // v1.45.4 caveat: the added `any-pointer: fine` signal CAN change at runtime
  // when a mouse/trackpad is connected/disconnected (unlike pointer/hover). It
  // is intentionally left latched here like the others -- re-derived at the next
  // mount/dock/state-transition, not on peripheral connect -- so a mid-session
  // mouse attach won't flip an already-mounted player until the next transition.
  function applyControlsMode() {
    if (!host || !mediaPlayer) return;
    // v1.34.2: the CSS faux-fullscreen only makes sense in the FULL state --
    // docking/closing while in it must drop the fixed overlay.
    if (state !== STATE_FULL) setCssFullscreen(false);
    var mobile = isMobileFormFactor();
    host.classList.toggle('ff-mobile', mobile);
    var isVideo = !!(currentData && currentData.type !== 'audio');
    // v1.34 T4 (Dean): the system-wide "custom player on mobile" setting
    // vetoes the native strip -- default false keeps the v1.25.2 native
    // behavior byte-identical. The cached flag resolves asynchronously just
    // after load (see the settings fetch in setupForMedia), which re-invokes
    // this function, so the surface settles within the first moments of
    // playback and stays stable for the rest of the load.
    // ACCEPTED tradeoff (v1.34 gate): with the setting ON there is a brief
    // native-controls flash on each mobile video load before the fetch
    // resolves -- deliberately preferred over blocking mount on a settings
    // round-trip (the OFF/default path has no flash at all).
    // v1.399.0 (S1): a video native plays with its picture has no media in the element - the native strip would be dead, so
    // FileTube's own bar is the surface (and its fullscreen is the CSS one, S8)
    var native = mobile && isVideo && state === STATE_FULL && !mobileCustomPlayerCached && !nativeSurfaceOwned();
    if (native) {
      mediaPlayer.setAttribute('controls', '');
      host.classList.add('native-controls');
    } else {
      mediaPlayer.removeAttribute('controls');
      host.classList.remove('native-controls');
    }
    refreshMinimizeButton(); // v1.362: the chevron follows every surface change this function makes
  }

  // v1.36.2 (Dean's PWA report): after an app-switch, iOS can leave a
  // still-`controls`-attributed <video> with a DEAD native control layer --
  // taps on the frame do nothing until the app is force-closed. WebKit only
  // rebuilds the native control overlay's hit-testing when the `controls`
  // attribute actually CYCLES, so a plain applyControlsMode() re-run (a
  // no-op set on an already-set attribute) is not enough. This helper does
  // the off->on cycle, then delegates to applyControlsMode() as the single
  // controls authority (which also re-syncs the `native-controls` /
  // css-fullscreen classes the tap-overlay guards key on). Scoped hard: only
  // the native-mobile-video-FULL shape ever cycles -- the custom-player and
  // desktop paths are byte-unchanged (their applyControlsMode() call is a
  // pure re-sync).
  function rearmNativeControls() {
    if (!host || !mediaPlayer) return;
    var isVideo = !!(currentData && currentData.type !== 'audio');
    var native = isMobileFormFactor() && isVideo && state === STATE_FULL && !mobileCustomPlayerCached;
    if (native && mediaPlayer.hasAttribute('controls')) {
      mediaPlayer.removeAttribute('controls');
    }
    applyControlsMode();
  }

  // v1.34.4: faux-fullscreen state setter -- host class (the fixed overlay
  // treatment) and body class (scroll freeze + header/nav hide) must always
  // move together. v1.67.5: plus the scroll keeper -- the body "freeze"
  // (overflow: hidden) does NOT hold on iOS, so the pre-entry scroll is
  // captured here and re-asserted on exit. Restore is CALL-SITE opt-in
  // (`opts.restoreScroll`, passed ONLY by the fullscreen exit button):
  // the teardown and dock off-paths run around navigations whose own
  // scroll placement must win (gate C1 - see resolveCssFsScrollPlan's
  // header for the measured watch->watch clobber the state-only gate had).
  var cssFsSavedScrollY = null;
  // v1.118 (Dean): timestamp of when the webkitbeginfullscreen intercept last
  // ARMED faux from an iOS auto-native event -- so onFsChange (Fix A) can tell
  // that instantaneous handoff from a genuine, much-later user native exit. 0 =
  // "no intercept arming in effect". Hoisted here (beside cssFsSavedScrollY, its
  // sibling in the faux lifecycle) so setCssFullscreen can RESET it on every faux
  // exit -- a faux entered by the BUTTON (which never stamps it) then can't
  // inherit a stale timestamp and be spuriously dropped by Fix A (slim-gate
  // SUGGESTION 2). Set by the intercept, read+cleared by Fix A.
  var fauxHandoffAt = 0;
  // v1.119 (Dean): auto-hide the control bar in FAUX fullscreen. The bar overlays
  // the picture there (v1.34.4), so keeping it up permanently blocks the bottom of
  // the frame + the captions. It fades out after a few seconds of no interaction
  // WHILE PLAYING, reveals on any tap/activity, and stays up while PAUSED (the
  // native convention). Scoped to faux fullscreen only.
  var controlsAutoHideTimer = null;
  function setCssFullscreen(on, opts) {
    var wasOn = !!(host && host.classList.contains('css-fullscreen'));
    if (host) host.classList.toggle('css-fullscreen', !!on);
    // v1.118 SUGGESTION 2: ANY faux exit ends the intercept-handoff window, so a
    // subsequent (e.g. button) faux can never be read as a stale handoff.
    if (!on) fauxHandoffAt = 0;
    if (typeof document !== 'undefined' && document.body) {
      document.body.classList.toggle('ft-css-fullscreen', !!on);
    }
    // v1.119: entering faux starts the auto-hide cycle (bar visible, then fades);
    // leaving it cancels the timer and always restores a visible bar (inline,
    // docked and native-controls never auto-hide).
    if (on) revealControlsAndReArm();
    else { clearControlsAutoHide(); clearRevealGrace(); showControlsBar(); }
    // v1.311.2: the page's REAL scroll - another overlay (a full-screen skin) may
    // already hold the body lock, and a pinned body reads scrollY 0.
    var BL = playerBodyLock();
    var currentY = BL ? BL.scrollYOf(document, window)
      : (typeof window.pageYOffset === 'number' ? window.pageYOffset : window.scrollY);
    var restoreEligible = !!(opts && opts.restoreScroll) && state === STATE_FULL;
    var plan = resolveCssFsScrollPlan(wasOn, !!on, restoreEligible, cssFsSavedScrollY, currentY);
    cssFsSavedScrollY = plan.savedY;
    // v1.341.3: the faux fullscreen scroll keeper in the ?debugLifecycle=1 log (is a stray
    // scroll after rotating back ours, or iOS's?).
    if (isDebugLifecycleEnabled()) recordLifecycleEvent('fauxScroll', { detail: (on ? 'on' : 'off') + ' · y ' + Math.round(currentY) + ' · saved ' + plan.savedY + ' · restore ' + plan.restoreTo });
    // v1.311.2 (Dean): `body.ft-css-fullscreen { overflow:hidden }` never held on
    // iOS - a swipe on the overlay scrolled the page behind it. The shared body lock
    // pins it for real. Taken AFTER the plan captured the entry scroll; released
    // WITHOUT its own restore, because the keeper above owns restore (only the exit
    // button restores). A router dock releases BEFORE the router places scroll, so
    // the navigation then scrolls directly; a watch->watch teardown releases AFTER
    // it, and the lock (which deferred that placement) lands the page there.
    if (BL) {
      if (on) BL.lock(document, window, 'faux-fullscreen');
      else BL.release(document, window, 'faux-fullscreen', { restore: false });
    }
    if (plan.restoreTo !== null) {
      if (BL) BL.scrollTo(document, window, plan.restoreTo);
      else window.scrollTo(0, plan.restoreTo);
    }
    refreshMinimizeButton(); // v1.362: no chevron in faux full screen
    nativeSurfaceSync(); // v1.399.0 (S8): the picture box is the viewport now (or the in-page box again)
  }
  // v1.311.2: the ONE shared iOS body lock (body-scroll-lock.js, loaded before this
  // file on every shell that loads it; require()d under node tests).
  function playerBodyLock() {
    if (typeof window !== 'undefined' && window.FileTubeBodyLock) return window.FileTubeBodyLock;
    try { return (typeof module !== 'undefined' && module.require) ? module.require('./body-scroll-lock.js') : null; } catch (_) { return null; }
  }

  // ---- v1.119 control-bar auto-hide (v1.120: also the audio expanded view) ---
  // The ONE immersive-overlay predicate both paths share: video FAUX fullscreen
  // (.css-fullscreen) and the audio EXPANDED now-playing view (.audio-expanded).
  // Both are `position:fixed; inset:0` overlays whose bar overlays/reserves the
  // bottom, so both auto-hide identically.
  function inImmersiveMode() {
    if (!host) return false;
    if (host.classList.contains('css-fullscreen') || host.classList.contains('audio-expanded')) return true;
    // v1.124.1 (Dean's device pass): DESKTOP fullscreen is the NATIVE Fullscreen
    // API on the host (the fs-btn calls requestFullscreen(); no class is added),
    // so the v1.124 F2 gate - which only knew the faux/audio CLASSES - never
    // armed the fade there ("no fading on desktop, full screened"). Native
    // fullscreen is immersive too: the bar overlays the picture identically.
    // `contains` covers both fullscreen targets (host, or mediaPlayer on the
    // no-host-API fallback) since Node.contains(node) includes the node itself.
    // v1.138: the STAGED shape adds a third target - the fullscreen element
    // is the host's PARENT (#fs-stage), so the reverse containment is
    // checked too; without it the auto-hide fade goes blind in staged
    // fullscreen (the plan's named predicate surface).
    if (typeof document === 'undefined' || !document.fullscreenElement) return false;
    return !!(host.contains(document.fullscreenElement) || document.fullscreenElement.contains(host));
  }
  // v1.130 immersive carry-on-advance: which CLASS-based immersive surface is
  // live right now - 'video' (.css-fullscreen) | 'audio' (.audio-expanded) |
  // null. Deliberately NARROWER than `inImmersiveMode()` above: desktop
  // NATIVE fullscreen (classless, Fullscreen API) is excluded because
  // reparenting the host into the next view's slot exits it at the BROWSER
  // level and re-entry needs a user gesture - a carry could never honor it.
  function currentImmersiveKind() {
    if (!host) return null;
    if (host.classList.contains('css-fullscreen')) return 'video';
    if (host.classList.contains('audio-expanded')) return 'audio';
    return null;
  }
  function clearControlsAutoHide() {
    if (controlsAutoHideTimer) { clearTimeout(controlsAutoHideTimer); controlsAutoHideTimer = null; }
  }
  function showControlsBar() {
    if (host) host.classList.remove('controls-autohidden');
  }
  // Arm the fade timer -- only in faux fullscreen, and NEVER while paused/ended
  // (a paused frame keeps its scrubber, the native convention). Re-checks the
  // same guards when it fires so a pause/exit during the window cancels the hide.
  function armControlsAutoHide() {
    clearControlsAutoHide();
    if (!inImmersiveMode()) return;
    // v1.124 F2 (Dean): auto-hide now runs on DESKTOP immersive views too
    // (video fullscreen + the audio-expanded overlay), video-site-style - the bar
    // overlays the picture there, so fading it while playing is the right
    // convention. The v1.120 desktop exclusion existed only because desktop had
    // NO reveal path but a click; F2 adds a `mousemove` reveal (wired in
    // wireHostListeners), so the exclusion is lifted. INLINE stays untouched
    // (its bar is a reserved strip below the video, not an overlay - the early
    // `!inImmersiveMode()` return above already keeps it always-visible).
    if (!mediaPlayer || mediaPlayer.paused || mediaPlayer.ended) return;
    // Dean 2026-11-15: a second sooner on a phone, where the bar covers more of the picture; 3 s elsewhere.
    var hideAfterMs = (document.documentElement && document.documentElement.classList.contains('is-phone')) ? 2000 : 3000;
    controlsAutoHideTimer = setTimeout(function () {
      controlsAutoHideTimer = null;
      // v1.119 gate fix (adversarial WARNING): NEVER hide mid-scrub. A seek drag
      // is visual-only and never pauses, so `!paused` alone would fade the very
      // seek bar under the finger on a >3s drag (and pointer-events:none on the
      // captured element risks breaking the scrub on iOS). The 'change' handler
      // re-arms once the drag commits, so the fade resumes after the scrub.
      if (inImmersiveMode() && mediaPlayer && !mediaPlayer.paused && !mediaPlayer.ended && !isScrubbing) {
        if (host) host.classList.add('controls-autohidden');
      }
    }, hideAfterMs);
  }
  // v1.311.2 (Dean): the tap-reveal GRACE. A touch that wakes the HIDDEN bar in an
  // immersive view keeps it pointer-events:none (.controls-reveal-grace, style.css)
  // for DOUBLE_TAP_MS, so the second half of a double-tap seek passes through to
  // the video instead of hitting a control under the finger (#fs-btn exited).
  var revealGraceTimer = null;
  function clearRevealGrace() {
    if (revealGraceTimer) { clearTimeout(revealGraceTimer); revealGraceTimer = null; }
    if (host) host.classList.remove('controls-reveal-grace');
  }
  function armRevealGrace() {
    if (!host) return;
    if (revealGraceTimer) clearTimeout(revealGraceTimer);
    host.classList.add('controls-reveal-grace');
    revealGraceTimer = setTimeout(function () {
      revealGraceTimer = null;
      if (host) host.classList.remove('controls-reveal-grace');
    }, DOUBLE_TAP_MS);
  }
  // Any interaction (or a play) reveals the bar and restarts the fade countdown.
  function revealControlsAndReArm() {
    showControlsBar();
    armControlsAutoHide();
  }

  // v1.68: the NATIVE-fullscreen half of the scroll keeper (iOS clobbers
  // page scroll on native fullscreen exits - the Done/X path in
  // native-controls mode; v1.67.5 covered faux only). Shares
  // cssFsSavedScrollY with the faux plan so the rotate handoff carries ONE
  // capture across both flavors. Mobile-only: desktop fullscreen behavior
  // is deliberately untouched.
  function keeperNativeFsCapture() {
    if (!isMobileFormFactor()) return;
    if (cssFsSavedScrollY !== null) return;
    if (!inNativeFullscreen()) return; // element-scoped (FIX A: never a bare truthiness fullscreen check)
    var y = typeof window.pageYOffset === 'number' ? window.pageYOffset : window.scrollY;
    cssFsSavedScrollY = (typeof y === 'number' && !isNaN(y)) ? y : 0;
  }

  function keeperNativeFsExit() {
    // The rotate handoff: the intercept exits native and enters faux in one
    // motion - faux now owns the capture, this exit is not a user exit.
    if (host && host.classList.contains('css-fullscreen')) return;
    if (isMobileFormFactor() && state === STATE_FULL
      && typeof cssFsSavedScrollY === 'number' && !isNaN(cssFsSavedScrollY)) {
      window.scrollTo(0, cssFsSavedScrollY);
    }
    cssFsSavedScrollY = null;
  }

  // v1.68.1: the ROTATION CAP NUDGE (Dean's on-device trigger: rotate the
  // inline watch page to landscape and back and the player box renders at
  // ~45% of the LANDSCAPE height with the picture cropped, until a manual
  // scroll pops it back). Mechanism: the mobile-portrait height caps
  // (`.player-container { max-height: 45vh }` and its two style.css
  // siblings) live inside media queries that iOS DROPS in landscape and
  // RE-APPLIES on rotate-back - and WebKit resolves their `vh` against
  // stale (pre-rotation) viewport metrics and never revisits the value
  // until something invalidates style. A manual scroll is exactly such an
  // invalidation, which is why it "fixes" the box on-device. This helper
  // performs the same invalidation deterministically: release the cap
  // inline, force one layout with it off, then remove the inline value so
  // the cascade re-resolves the rule NOW, against settled metrics. The
  // inline value always ends CLEARED (never a frozen pixel copy), so the
  // cascade - including `.audio-expanded`'s and fullscreen's own
  // `max-height: none` overrides - stays the only authority. style.css
  // additionally carries dvh twins on all three rules (dvh re-resolves on
  // viewport changes by spec) - belt and suspenders, either alone should
  // hold; Dean's device pass arbitrates.
  function nudgeViewportHeightCaps() {
    var els = [host, mediaPlayer];
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (!el || !el.isConnected) continue;
      el.style.maxHeight = 'none';
      void el.offsetHeight;
      el.style.maxHeight = '';
    }
  }

  // v1.68.2: the runtime half of the rotation dead-zone snap (pure decision:
  // resolveRotationTopSnap, exported above with the other pure helpers).
  // Every guard is re-checked at APPLY time, never trusted from the
  // orientation event (the C1 lesson: a navigation can land between the
  // event and this pass, and its scroll placement must win):
  //   - mobile only (desktop window resizes cross the orientation MQ too);
  //   - FULL only (a docked mini-player's page owns its own scroll);
  //   - never under native or faux fullscreen (their keepers own scroll);
  //   - host mounted (a torn-down player has no dead zone).
  function snapRotationDeadZone() {
    if (!isMobileFormFactor()) return;
    if (state !== STATE_FULL) return;
    if (inNativeFullscreen()) return;
    if (host && host.classList.contains('css-fullscreen')) return;
    if (!host || !host.isConnected) return;
    var y = typeof window.pageYOffset === 'number' ? window.pageYOffset : window.scrollY;
    var playerDocTop = host.getBoundingClientRect().top + y;
    if (resolveRotationTopSnap(y, playerDocTop)) window.scrollTo(0, 0);
  }

  // Two passes: a double-rAF for the common case where the viewport has
  // settled by the frame after the orientation event, plus one late timer
  // pass as the belt for slower rotation animations (all idempotent - a
  // nudge against already-correct caps re-resolves to the same values, a
  // snap outside the dead zone is a no-op). ORDER inside each pass: caps
  // first (the nudge changes layout heights, which moves the player's
  // document top), THEN the dead-zone snap against the settled geometry.
  // v1.341.3 (Dean's recording: after rotating back to portrait the page sat one top-safe-area
  // inset HIGH for ~0.35 s, frames 82-102, until the 650ms pass below snapped it): the stray
  // scroll lands AFTER the double-rAF pass, so for a second after a rotation every scroll or
  // visual-viewport resize re-runs the snap on its next frame. The snap itself is unchanged and
  // capture-free (it only acts on a position strictly between the page top and the player).
  var rotationSettleUntil = 0;
  var rotationSnapQueued = false;
  function snapSoonAfterRotation() {
    if (Date.now() > rotationSettleUntil || rotationSnapQueued) return;
    rotationSnapQueued = true;
    requestAnimationFrame(function () { rotationSnapQueued = false; snapRotationDeadZone(); });
  }
  window.addEventListener('scroll', snapSoonAfterRotation, { passive: true });
  // Gate r1 (adversary W1): a scroll the USER starts in that second is theirs. A drag or a flick
  // from the top passes through the dead zone, and re-snapping it every frame pinned the page at
  // the top for ~700ms. iOS's stray scroll comes with no input, so any real input closes the window.
  function endRotationSettle() { rotationSettleUntil = 0; }
  ['touchstart', 'pointerdown', 'wheel', 'keydown'].forEach(function (type) {
    window.addEventListener(type, endRotationSettle, { passive: true, capture: true });
  });
  if (window.visualViewport && typeof window.visualViewport.addEventListener === 'function') {
    window.visualViewport.addEventListener('resize', snapSoonAfterRotation);
  }
  function scheduleViewportCapNudge() {
    rotationSettleUntil = Date.now() + 1000;
    requestAnimationFrame(function () { requestAnimationFrame(function () {
      nudgeViewportHeightCaps();
      snapRotationDeadZone();
    }); });
    setTimeout(function () {
      nudgeViewportHeightCaps();
      snapRotationDeadZone();
    }, 650);
  }

  // Native-controls round: true while the native iOS/browser `controls` strip
  // is the active surface (mobile video, FULL only -- see `applyControlsMode`
  // above). Consulted by `wireSkipHoldGestures()`'s handlers below so the
  // custom double-tap-skip/press-hold-2x gesture layer can't fight the native
  // strip's own tap targets -- exactly the coexistence problem v1.22.1's
  // retirement was working around, now solved by simply not running both
  // layers over the same surface at once. Shared by `#media-player` AND
  // `#audio-bg-art` (both call `wireSkipHoldGestures`), but audio never gets
  // `.native-controls` (see `applyControlsMode`), so this is inert for audio.
  function inNativeControlsMode() {
    return !!(host && host.classList.contains('native-controls'));
  }

  // Native-controls round: also treats iOS Picture-in-Picture as a "native
  // presentation" alongside standard/-webkit- fullscreen -- `mediaPlayer.
  // webkitPresentationMode === 'picture-in-picture'` (iOS Safari's own PiP
  // signal) and the standard `document.pictureInPictureElement ===
  // mediaPlayer` (desktop/Android PiP). Shared by every existing caller
  // (the hold-to-2x gesture guard above, the orientation-lock callers below)
  // -- PiP counting as "fullscreen" there too is benign/desirable (e.g. the
  // press-hold-2x gesture shouldn't engage while the video is in a detached
  // PiP window), so this is a single, widened detector rather than a second
  // divergent one.
  //
  // FIX A (player-hardening round): the first condition is an ELEMENT-
  // IDENTITY check (`document.fullscreenElement === host || === mediaPlayer`),
  // not a bare `!!document.fullscreenElement`. This function now also gates
  // `handleBackgroundLifecycle()`'s background pause+save suppression (via
  // `ctx.inNativePresentation`) -- a bare truthiness check would wrongly
  // report "native presentation" (and suppress pause+save) whenever ANY
  // other element on the page is fullscreen while a mobile video keeps
  // playing inline in the background, e.g. an unrelated image/gallery
  // lightbox using the Fullscreen API. Scoping to `host`/`mediaPlayer`
  // specifically means only THIS player's own fullscreen surface (the
  // `#player-wrapper` host or the `<video>` itself) counts.
  function inNativeFullscreen() {
    // v1.138 QA-C2: the STAGED shape's fullscreen element is #fs-stage, not
    // the host - without this clause the fs-btn's exit half went blind
    // (one-way button), keeper capture died, and every
    // inNativeFullscreen-gated guard mis-reported while staged. Kept
    // element-scoped (the FIX A discipline): the flag AND the identity
    // check, never a bare fullscreenElement truthiness.
    return !!(document.fullscreenElement === host || document.fullscreenElement === mediaPlayer) ||
      !!(stagedFullscreen && fsStageEl && document.fullscreenElement === fsStageEl) ||
      !!(mediaPlayer && mediaPlayer.webkitDisplayingFullscreen) ||
      pipPresenting();
  }
  // v1.404.0 (R1, R4): THE picture-in-picture signal. Under a native surface the proxied element answers webkitPresentationMode from
  // videoPip (native-audio.js), so native's PiP is read here too, with no second predicate.
  function pipPresenting() {
    return !!(mediaPlayer && mediaPlayer.webkitPresentationMode === 'picture-in-picture') ||
      !!(document.pictureInPictureElement && document.pictureInPictureElement === mediaPlayer);
  }

  // v1.27.0: the element actually driving playback RIGHT NOW -- `mediaPlayer`
  // for the default INLINE_VIDEO state (and while a handoff is still
  // resolving -- see `nextBackgroundAudioState`'s HANDING_OFF), the hidden
  // `bgAudioEl` once a handoff has actually succeeded (BACKGROUND_AUDIO).
  // Consulted by every position/Media-Session/progress-save call site below
  // so they all keep working through the swap without their own
  // state-machine-aware branching -- `liveMode` (desktop-only) and
  // background-audio (mobile-only) are mutually exclusive by construction,
  // so this is a safe, behavior-preserving generalization for the
  // (overwhelmingly common) INLINE_VIDEO case.
  function activeMediaElement() {
    return (bgAudioState === BG_AUDIO_STATES.HANDING_OFF || bgAudioState === BG_AUDIO_STATES.BACKGROUND_AUDIO)
      ? bgAudioEl : mediaPlayer;
  }

  // Absolute position in the source, accounting for live-stream restart offsets.
  function currentAbsTime() {
    var el = activeMediaElement();
    if (!el) return 0;
    return liveMode ? liveOffset + (el.currentTime || 0) : el.currentTime;
  }

  // ---- one-time host creation + listener wiring ------------------------------
  // Runs exactly ONCE (guarded by `host` already being set) no matter how many
  // times load() is subsequently called -- this is what makes every listener
  // below survive FULL<->DOCKED without ever being re-created.
  function ensureHost() {
    if (host) return host;
    var template = document.getElementById('player-host-template');
    if (!template || !template.content) return null;
    var clone = template.content.cloneNode(true);
    var candidate = clone.querySelector('#player-wrapper');
    if (!candidate) return null;
    host = candidate;
    mediaPlayer = host.querySelector('#media-player');
    audioBgArt = host.querySelector('#audio-bg-art');
    audioVisualizer = host.querySelector('#audio-visualizer');
    audioVisualTitle = host.querySelector('#audio-visual-title');
    audioVisualFolder = host.querySelector('#audio-visual-folder');
    skipControls = host.querySelector('#skip-controls');
    skipRippleLeft = host.querySelector('#skip-ripple-left');
    skipRippleRight = host.querySelector('#skip-ripple-right');
    speedBadge = host.querySelector('#speed-badge');
    transcodeOverlay = host.querySelector('#transcode-overlay');
    transcodeSpinner = host.querySelector('#transcode-spinner');
    transcodeTitle = host.querySelector('#transcode-title');
    transcodeMessage = host.querySelector('#transcode-message');
    resumeToast = host.querySelector('#resume-toast');
    fsStageEl = document.getElementById('fs-stage'); // v1.138: shell-level, NOT inside host
    resumeTimeStr = host.querySelector('#resume-time-str');
    resumeRestartBtn = host.querySelector('#resume-restart-btn');
    resumeOverlay = host.querySelector('#resume-overlay');
    resumePromptTime = host.querySelector('#resume-prompt-time');
    resumeYesBtn = host.querySelector('#resume-yes-btn');
    resumeNoBtn = host.querySelector('#resume-no-btn');
    playerControls = host.querySelector('#player-controls');
    ppBtn = host.querySelector('#pp-btn');
    trackPrevBtn = host.querySelector('#track-prev-btn');
    trackNextBtn = host.querySelector('#track-next-btn');
    timeCur = host.querySelector('#time-cur');
    seekBar = host.querySelector('#seek-bar');
    timeDur = host.querySelector('#time-dur');
    muteBtn = host.querySelector('#mute-btn');
    volBar = host.querySelector('#vol-bar');
    fsBtn = host.querySelector('#fs-btn');
    pipBtn = host.querySelector('#pip-btn');
    speedBtn = host.querySelector('#speed-btn');
    speedMenu = host.querySelector('#speed-menu');
    ccBtn = host.querySelector('#cc-btn');
    ccTrack = host.querySelector('#cc-track');
    chaptersBtn = host.querySelector('#chapters-btn');
    chaptersMenu = host.querySelector('#chapters-menu');
    settingsBtn = host.querySelector('#settings-btn'); // v1.112: the gear
    settingsMenu = host.querySelector('#settings-menu'); // v1.112: holds Speed/CC/PiP rows
    artPlayGlyph = host.querySelector('#art-play-glyph');
    // Feature B (v1.26.1): built in JS (never touches the shared
    // player-host-template markup, so all 5 shells stay byte-identical) --
    // appended once, directly inside `host`, so its CSS (`.cc-overlay`,
    // style.css) can position it purely off the SAME `#player-wrapper`
    // ancestor every other in-host overlay/layer already uses. Starts
    // `hidden` (native attribute -- matches `renderActiveCueOverlay`'s own
    // hide path) with an empty inner text node. v1.124 F1: BOTH audio and video
    // captions render here now (video used native `<track>` paint before, which
    // the controls bar occluded in fullscreen); the `#cc-btn` click handler and
    // the cuechange/timeupdate paths below are gated on `audioCaptionsOn` (the
    // overlay's on/off flag), not on the media type.
    ccOverlayEl = document.createElement('div');
    ccOverlayEl.className = 'cc-overlay';
    ccOverlayEl.hidden = true;
    ccOverlayTextEl = document.createElement('div');
    ccOverlayTextEl.className = 'cc-overlay-text';
    ccOverlayEl.appendChild(ccOverlayTextEl);
    host.appendChild(ccOverlayEl);
    // v1.92: the storyboard scrub preview -- a sprite-backed thumbnail + a
    // timestamp that floats above the seek bar on hover / touch-drag. Built in
    // JS (shell-template stays byte-identical, same posture as ccOverlayEl) and
    // appended INSIDE the positioned `.player-controls` so its absolute
    // placement is relative to the control strip. Hidden until wired below.
    if (playerControls) {
      seekPreviewEl = document.createElement('div');
      seekPreviewEl.className = 'seek-preview';
      seekPreviewImgEl = document.createElement('div');
      seekPreviewImgEl.className = 'seek-preview-img';
      seekPreviewTimeEl = document.createElement('div');
      seekPreviewTimeEl.className = 'seek-preview-time';
      // v1.109: the hovered chapter's name (a hover tooltip). Between the
      // thumbnail and the timestamp; hidden unless the hovered position is in a
      // chapter.
      seekPreviewChapterEl = document.createElement('div');
      seekPreviewChapterEl.className = 'seek-preview-chapter';
      seekPreviewChapterEl.hidden = true;
      seekPreviewEl.appendChild(seekPreviewImgEl);
      seekPreviewEl.appendChild(seekPreviewChapterEl);
      seekPreviewEl.appendChild(seekPreviewTimeEl);
      playerControls.appendChild(seekPreviewEl);
      // v1.109: the chapter-segment overlay -- same JS-built, appended-inside-
      // the-positioned-.player-controls posture as the preview (no shell edits,
      // out of the flex flow). Populated by buildSeekChapters when a >1-chapter
      // item loads; hidden otherwise.
      seekChaptersEl = document.createElement('div');
      seekChaptersEl.className = 'seek-chapters';
      seekChaptersEl.setAttribute('aria-hidden', 'true');
      seekChaptersEl.hidden = true;
      playerControls.appendChild(seekChaptersEl);
      // v1.109 / v1.112: the current-chapter NAME label. Same JS-built,
      // appended-inside-.player-controls posture (no shell edits, out of the
      // flex flow); CSS places it ON the bar. v1.112 (Dean): it is PERSISTENT
      // (shown the whole time a >1-chapter item plays, not a flash-then-fade
      // chip) and is now the chapters TRIGGER -- clicking it opens
      // #chapters-menu (the separate `Ch` button is gone). A <button> so it is
      // keyboard-reachable; its accessible name is the chapter title it shows.
      chapterNowEl = document.createElement('button');
      chapterNowEl.type = 'button';
      chapterNowEl.className = 'chapter-now';
      chapterNowEl.setAttribute('aria-haspopup', 'true');
      chapterNowEl.setAttribute('aria-expanded', 'false');
      chapterNowEl.hidden = true;
      // v1.112 (Dean): IN-FLOW, in line with the controls. Insert it right
      // before the settings cog so on desktop's single row it sits inline near
      // the gear/fullscreen cluster (DOM order = visual order there); on the
      // mobile two-row bar a flex `order` (style.css) drops it onto the button
      // row, filling the space the hidden mute/volume vacate.
      if (settingsBtn && settingsBtn.parentNode === playerControls) playerControls.insertBefore(chapterNowEl, settingsBtn);
      else playerControls.appendChild(chapterNowEl);
    }
    // v1.27.0 (background-audio-for-video, EXPERIMENTAL): the hidden <audio>
    // sidecar -- built in JS (never touches the shared player-host-template
    // markup, so all 5 shells stay byte-identical, same posture as
    // `ccOverlayEl` above) and appended once, directly inside `host`, so it
    // rides the reparented host across FULL/DOCKED/CLOSED automatically,
    // exactly like every other in-host element. `preload='none'` -- it never
    // starts fetching anything until a real handoff (or the gesture-prime)
    // calls `.play()` on it. Never shown (`hidden` + `display:none` --
    // belt-and-suspenders; nothing in this file ever unhides it).
    bgAudioEl = document.createElement('audio');
    bgAudioEl.id = 'bg-audio-sidecar';
    bgAudioEl.preload = 'none';
    bgAudioEl.hidden = true;
    bgAudioEl.style.display = 'none';
    host.appendChild(bgAudioEl);
    wireHostListeners();
    return host;
  }

  // ---- Feature A (v1.26.1): reserved-aspect DOM wrapper ----------------------
  // Sets (or clears) the `--media-aspect` custom property + the
  // `.portrait-media` marker class on `host` -- style.css's
  // `#player-wrapper:not(.audio-expanded) #media-player { aspect-ratio:
  // var(--media-aspect, 16 / 9); }` (and the mobile-portrait height clamp)
  // consume it. Called from TWO places: `setupForMedia()` BEFORE `src` is
  // assigned (server-known dims -- the box reserves the right space from the
  // very first paint, no jump at all) and the `loadedmetadata` no-data
  // fallback below (a legacy item with no stored dims yet -- one early
  // settle instead of a late jump). `width`/`height` of `null`/`undefined`
  // (or any invalid value -- `computeMediaAspectRatio` degrades safely)
  // clears back to the CSS default, which is exactly what teardown wants.
  function applyMediaAspect(width, height) {
    if (!host) return;
    var ratio = computeMediaAspectRatio(width, height);
    if (ratio) {
      host.style.setProperty('--media-aspect', ratio);
      host.classList.toggle('portrait-media', isPortraitMediaAspect(width, height));
    } else {
      host.style.removeProperty('--media-aspect');
      host.classList.remove('portrait-media');
    }
  }

  // ---- Feature B (v1.26.1): AUDIO-mode caption overlay DOM wrappers ----------
  // Renders (or hides) the overlay from a TextTrack's CURRENTLY active cues.
  // `track` is `ccTrack.track` (the live TextTrack) -- reads
  // `track.activeCues` fresh on every call (never cached), same discipline
  // as the existing `#cc-btn` click handler's own live `textTracks[0]` read.
  function renderActiveCueOverlay(track) {
    if (!ccOverlayEl || !ccOverlayTextEl) return;
    var rawTexts = [];
    // v1.399.0 (S7): a video native plays has no cues in its TextTrack; the parsed list, looked up at the proxy's time, is the source
    var cues = nativeSurfaceOwned() ? nativeActiveCues() : (track && track.activeCues);
    if (cues) {
      for (var i = 0; i < cues.length; i++) {
        if (cues[i] && typeof cues[i].text === 'string') rawTexts.push(cues[i].text);
      }
    }
    var text = buildCaptionOverlayText(rawTexts);
    // v1.26.4 (frozen audio-CC overlay): idempotent-render guard. This
    // function is now called from THREE data paths (the #cc-btn click
    // handler, the dual cuechange binding, and the timeupdate fallback --
    // see wireHostListeners below), so it must be safe/cheap to call
    // repeatedly with an unchanged result -- skip the DOM write entirely
    // when the text hasn't moved since the last successful paint.
    if (text === lastCcOverlayText) return;
    lastCcOverlayText = text;
    if (text) {
      ccOverlayTextEl.textContent = text;
      ccOverlayEl.hidden = false;
    } else {
      ccOverlayTextEl.textContent = '';
      ccOverlayEl.hidden = true;
    }
  }

  // Force-hides the overlay + clears its text -- called whenever captions
  // are toggled OFF and on every teardown, so a previous item's (or a
  // just-disabled) caption text never lingers visible. Also resets
  // `lastCcOverlayText` (v1.26.4) so a later re-toggle-ON always repaints,
  // even if the first cue shown after re-enabling happens to match
  // whatever text was on screen before the toggle-off.
  function hideCaptionOverlay() {
    if (ccOverlayTextEl) ccOverlayTextEl.textContent = '';
    if (ccOverlayEl) ccOverlayEl.hidden = true;
    lastCcOverlayText = null;
    stopNativeCcLoop();
  }
  // v1.399.0 (S7): the cue list for the current native video. Fetched once per item at the first CC-on (the same document the
  // <track> would load - its src is left empty under nativeVideo so the browser never fetches it twice); `liveOffset` is never
  // set for a native load. A TV episode has no subtitles route (as for the track).
  function nativeActiveCues() {
    if (!nativeCueList || nativeCueList.id !== currentId || !Array.isArray(nativeCueList.cues) || !mediaPlayer) return [];
    return vttCuesActiveAt(nativeCueList.cues, mediaPlayer.currentTime);
  }
  function ensureNativeCueList() {
    if (!nativeSurfaceOwned() || !currentId || !currentData || !currentData.hasSubtitles || currentData.statusUrl) return;
    if (nativeCueList && nativeCueList.id === currentId) return;
    var id = currentId;
    var gen = loadGeneration;
    nativeCueList = { id: id, cues: null };
    var p;
    try { p = fetch('/api/subtitles/' + encodeURIComponent(id)); } catch (_) { nativeCueList = null; return; }
    Promise.resolve(p)
      .then(function (res) { return res && res.ok ? res.text() : ''; })
      .then(function (text) {
        if (gen !== loadGeneration || currentId !== id) return; // a newer load: this list is nobody's
        nativeCueList = { id: id, cues: parseVttCues(text) };
        if (audioCaptionsOn && ccTrack) renderActiveCueOverlay(ccTrack.track);
      })
      .catch(function () { if (nativeCueList && nativeCueList.id === id && nativeCueList.cues === null) nativeCueList = null; }); // a failed fetch: the next CC-on retries
  }
  function startNativeCcLoop() {
    if (nativeCcTimer || !nativeSurfaceOwned()) return;
    nativeCcTimer = setInterval(function () {
      if (!audioCaptionsOn || !currentData || !nativeSurfaceOwned()) { stopNativeCcLoop(); return; }
      if (ccTrack) renderActiveCueOverlay(ccTrack.track);
    }, 250);
  }
  function stopNativeCcLoop() { if (nativeCcTimer) { clearInterval(nativeCcTimer); nativeCcTimer = null; } }

  // ---- Media Session ("Now Playing" control surface) -------------------------
  // Hardens the CONTROL SURFACE (accurate metadata, play/pause state, scrubber
  // position on the lock screen / Control Center). Does NOT enable true
  // background playback -- see the original watch.js comment this preserves.
  // Deliberately un-gated by FULL/DOCKED (a docked player playing in the
  // background should still keep the lock-screen surface accurate).
  // v1.418.0: an item that comes in parts may be waiting for its next one (js/chapter-parts.js). Then the element is an ended
  // file, and play or pause is about the wait. what: 'play' | 'pause' | 'toggle' | null (only asks). -> null = no wait: the
  // element's own business; true / false = answered, and whether sound is wanted.
  function sourceTransport(what) {
    return currentData && typeof currentData.onTransport === 'function' ? currentData.onTransport(what) : null;
  }

  function setPlaybackState(playbackState) {
    if (!('mediaSession' in navigator)) return;
    if (nativeActive()) return; // v1.397.0
    if (playbackState === 'paused' && sourceTransport(null) === true) playbackState = 'playing'; // sound is on its way
    try { navigator.mediaSession.playbackState = playbackState; } catch (_) {}
  }

  function updatePositionState(force) {
    if (liveMode) return; // relative-to-restart position would mislead the scrubber
    if (nativeActive()) return; // v1.397.0: native's now-playing card carries the position
    if (!('mediaSession' in navigator) || !('setPositionState' in navigator.mediaSession)) return;
    var now = Date.now();
    if (!force && now - lastPositionSync < POSITION_SYNC_MS) return;
    var el = activeMediaElement(); // v1.27.0: the audio element while BACKGROUND_AUDIO, mediaPlayer otherwise
    if (!el) return;
    var posState = clampPositionState(el.duration, el.currentTime, el.playbackRate);
    if (!posState) return;
    lastPositionSync = now;
    try { navigator.mediaSession.setPositionState(posState); } catch (_) {}
  }

  function setupMediaSession(id, channelName, title) {
    currentChannelName = channelName || '';
    if (nativeActive()) { clearMediaSessionForNative(); msTransportCleared = true; return; } // v1.397.0: the lock screen is native's
    if (msTransportCleared) { msTransportCleared = false; registerMediaSessionTransport(); } // v1.397.0 (W-B): the web element plays again - its lock-screen transport returns
    if (!('mediaSession' in navigator) || typeof MediaMetadata === 'undefined') return;
    try {
      // v1.38.0: prefer an explicit artUrl (a book cover) for the lock-screen
      // artwork -- the resolveAudioArtUrl precedent, retargeted for TTS.
      var art = (currentData && typeof currentData.artUrl === 'string' && currentData.artUrl) ? currentData.artUrl : ('/thumbnail/' + id);
      // v1.44 music: a track carries a real album tag for the lock screen;
      // everything else keeps the "FileTube" album label. artist is already
      // the channelName arg (the caller passes the track artist for music).
      var albumLabel = (currentData && typeof currentData.album === 'string' && currentData.album) ? currentData.album : 'FileTube';
      navigator.mediaSession.metadata = new MediaMetadata({
        title: title || 'FileTube',
        artist: channelName || '',
        album: albumLabel,
        artwork: [
          { src: art, sizes: '256x256', type: 'image/jpeg' },
          { src: art, sizes: '512x512', type: 'image/jpeg' },
        ],
      });
      var el = activeMediaElement(); // v1.27.0
      setPlaybackState(el && el.paused ? 'paused' : 'playing');
      updatePositionState(true);
    } catch (_) { /* MediaMetadata construction unsupported */ }
  }

  // v1.27.0: SWAP_BACK -- runs BEFORE the Media Session re-assert just below,
  // so that re-assert (and every other activeMediaElement() consumer) sees
  // the ALREADY-swapped-back state (mediaPlayer active again). A no-op
  // whenever the state machine isn't mid-handoff/backgrounded (the
  // overwhelmingly common case -- the setting defaults OFF and this is
  // mobile-only), so returning to the foreground with a normal inline video
  // is completely unaffected.
  // (v1.35 T2: releaseBackgroundAudioElement strips the src on swap-back --
  // the re-arm below restores readiness for the NEXT background transition.)
  function handleForegroundSwapBack() {
    if (bgAudioState !== BG_AUDIO_STATES.BACKGROUND_AUDIO && bgAudioState !== BG_AUDIO_STATES.HANDING_OFF) return;
    var resumeTime = bgAudioEl ? (bgAudioEl.currentTime || 0) : 0;
    // Lock-to-audio phase 1 (Dean's reopen rule, 2026-09-24): back to the VIDEO
    // at the audio's position, PLAYING only if the audio was playing. Before,
    // the video always played - so a lock-screen / AirPods pause, or a video
    // that finished in the background (its cascade rewound the sidecar to 0),
    // came back PLAYING (from 0:00 in the finished case). Read before the
    // release below pauses the sidecar. HANDING_OFF counts as playing: play()
    // is in flight and an element leaves `paused` the moment play() is called.
    var audioWasPlaying = !!(bgAudioEl && !bgAudioEl.paused);
    bgAudioState = nextBackgroundAudioState(bgAudioState, 'FOREGROUND', {});
    if (mediaPlayer) {
      mediaPlayer.currentTime = resumeTime;
      // Best-effort: if iOS refuses this (rare -- the app is IN THE
      // FOREGROUND at this point, which is normally enough gesture context),
      // leave it paused -- the position is already correct either way, so
      // the user just needs one more tap, never a lost/wrong position.
      if (audioWasPlaying) notePlayVia('swapback'); // v1.362.2 (D5)
      if (audioWasPlaying) bgTimingNoteReturnPlay(mediaPlayer.play()).catch(function () {});
    }
    recordLifecycleEvent('bgAudio:swapback', { detail: 'audio=' + resumeTime.toFixed(1) + 's->video=' + (mediaPlayer ? mediaPlayer.currentTime.toFixed(1) : '?') + 's' });
    releaseBackgroundAudioElement();
    // v1.35 T2: the release above stripped the src -- re-arm immediately so
    // the NEXT lock/app-switch is just as deterministic as the first. (The
    // MediaSession re-assert for the swapped-back video already happens in
    // the visibilitychange-visible handler that called us -- see its own
    // comment at the call site.)
    armBackgroundAudioSrc();
    // F2 (two-reviewer gate): consume a deferred autoplay-advance (see
    // `runEndedCompletionCascade`'s own comment) the moment the app is back
    // in the foreground -- from here on this is an entirely ordinary
    // `handleAutoplayNext()` call, no different from any other 'ended'
    // advance.
    if (pendingAutoplayNextOnForeground) {
      pendingAutoplayNextOnForeground = false;
      handleAutoplayNext();
    }
  }

  // Stops + detaches the hidden audio element -- shared by SWAP_BACK
  // (above) and the force-close teardown (releaseAudioSession, below).
  // Clears `src` (not just pause()) to release the decoder/network resource
  // the backgrounded element was holding, mirroring this file's other
  // "nothing left running" release contracts (e.g. close()'s own
  // removeAttribute('src'); load()) -- a later handoff simply re-points
  // `src` fresh (see attemptBackgroundAudioHandoff), so this is never a
  // one-way trip.
  function releaseBackgroundAudioElement() {
    stopBgKeepAlive(); // v1.161.3: the keep-alive dies with the sidecar on a foreground return
    if (!bgAudioEl) return;
    if (!mediaElementHoldsMedia(bgAudioEl)) return; // v1.406.1: an empty sidecar has nothing to release
    try { bgAudioEl.pause(); } catch (_) {}
    try { bgAudioEl.removeAttribute('src'); bgAudioEl.load(); } catch (_) {}
  }

  // Re-assert Media Session when the PWA returns to the foreground -- wired
  // ONCE, guarded on `currentData` so it's a no-op whenever nothing is loaded.
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState !== 'visible' || !currentData || !mediaPlayer) return;
    bgTimingOnVisible(); // lock-audio phase 1: the return's starting state, read BEFORE the swap-back changes it
    handleForegroundSwapBack(); // v1.27.0: SWAP_BACK before the re-assert below reads activeMediaElement()
    // v1.36.2 (Dean's PWA report): re-arm the native control layer on EVERY
    // foreground return -- iOS can strand it unresponsive after an
    // app-switch (see rearmNativeControls' doc comment). Runs after the
    // swap-back so the mode is computed against the settled surface.
    rearmNativeControls();
    setupMediaSession(currentId, currentChannelName, currentData.title);
    var el = activeMediaElement();
    setPlaybackState(el && el.paused ? 'paused' : 'playing');
    updatePositionState(true);
  });

  // ---- Media Session ACTION HANDLERS (lock screen / Control Center) ---------
  // Fixes flaky iOS lock-screen/Control-Center Play: with NO action handlers
  // registered, iOS falls back to unreliable default targeting of "the
  // element that last had audio focus", which is flaky for a <video> that
  // gets programmatically paused + reparented across FULL<->DOCKED (exactly
  // this app's model). Registering handlers gives iOS an explicit, reliable
  // target regardless of reparenting.
  //
  // Wired ONCE, at parse time -- NOT inside setupMediaSession() (which reruns
  // on every load()) and NOT inside wireHostListeners() (which only runs
  // once `ensureHost()` has cloned the template). Both are unnecessary here:
  // there is exactly ONE persistent `<video>` for the whole app lifetime
  // (`ensureHost`, above), and `mediaPlayer` is only ever assigned once, by
  // the time any handler below can actually fire (Media Session metadata --
  // the only thing that makes the OS surface Play/Pause/seek controls at all
  // -- is itself only ever set from `setupMediaSession()`, which requires
  // `mediaPlayer` to already exist). So binding these closures over
  // `mediaPlayer` up front is safe and avoids any re-binding churn.
  //
  // `setMediaSessionAction` wraps each registration in its own try/catch:
  // per spec, `setActionHandler` throws for an action name the browser
  // doesn't support, and browsers vary in which actions they implement -- a
  // missing one (e.g. no `seekto` support) must never prevent the rest from
  // registering.
  function setMediaSessionAction(action, handler) {
    if (!('mediaSession' in navigator) || typeof navigator.mediaSession.setActionHandler !== 'function') return;
    if (nativeActive()) handler = null; // v1.397.0: no web lock-screen handler while native owns playback
    // v1.131 (CarPlay pause diagnostics): record every MediaSession action
    // ARRIVAL (a no-op unless the ?debugLifecycle=1 flag is on) BEFORE the
    // real handler runs - whether the car/lock screen actually sent 'pause'
    // is THE distinguishing evidence for the CarPlay volume-knob pause
    // report. Wrapping HERE (the one registration seam) keeps every call
    // site byte-identical. A null handler stays null - clearing an action
    // must keep clearing it, so per-direction availability (prev/next) and
    // teardown-time clears are untouched.
    var wrapped = handler ? function (details) {
      // v1.161.1 (Dean): record WHICH element this action will act on + the bg
      // state + backgrounded-ness, so an AirPods/lock-screen play-pause that
      // "does nothing" is diagnosable from the lifecycle log alone. A no-op unless
      // the debug flag is on; reads activeMediaElement() at ARRIVAL time.
      recordLifecycleEvent('msAction:' + action, {
        detail: formatMsActionDetail({
          el: activeMediaElement() === bgAudioEl ? 'bgAudio' : 'video',
          state: bgAudioState,
          hidden: typeof document !== 'undefined' && document.visibilityState === 'hidden',
        }),
      });
      notePlayVia('media-session', activeMediaElement() === bgAudioEl && bgAudioEl ? 'bgAudio' : 'video'); // v1.362.2 (D5): a lock-screen play/pause names its source
      return handler(details);
    } : null;
    try { navigator.mediaSession.setActionHandler(action, wrapped); } catch (_) { /* action unsupported by this browser */ }
  }

  // v1.27.0: every handler below is retargeted from a hardcoded `mediaPlayer`
  // to `activeMediaElement()` -- INLINE_VIDEO's `mediaPlayer` in the
  // overwhelmingly common (feature-OFF or desktop/audio) case, the hidden
  // `bgAudioEl` once a handoff has succeeded, so a lock-screen/Control-Center
  // Play/Pause/seek while backgrounded acts on whichever element is actually
  // playing right now.
  // v1.348: the lock-screen handlers and the remote-control wrappers (api.play/pause/seek) share ONE
  // behavior - these three functions are the bodies the handlers used to hold inline.
  function playActiveMedia() {
    var el = activeMediaElement();
    if (!el) return;
    if (sourceTransport('play') !== null) return Promise.resolve();
    // The lock-screen tap IS the user gesture iOS needs to resume audio
    // output for a previously-paused/backgrounded element.
    // v1.161.3 (Dean): claim 'playing' ONLY if the resume actually succeeded.
    // A play() rejected at the iOS gesture wall (or against a suspended audio
    // session, e.g. resuming a video's background audio after a locked pause)
    // would otherwise flip the lock screen to show Pause while nothing resumed
    // - the "lying glyph". On success the element's own guarded 'play' listener
    // also asserts 'playing' (covered twice); on failure we stay honest 'paused'.
    var attempt = el.play();
    if (attempt && typeof attempt.then === 'function') {
      attempt.then(function () { setPlaybackState('playing'); }, function () { setPlaybackState('paused'); });
    } else {
      setPlaybackState('playing'); // no-promise browsers: best-effort, unchanged
    }
    return attempt;
  }
  function pauseActiveMedia() {
    var el = activeMediaElement();
    if (!el) return;
    if (sourceTransport('pause') !== null) return;
    // F1 (two-reviewer gate, v1.27.1 post-release): a lock-screen/Control-
    // Center Pause tap is an EXPLICIT, real user pause -- but it necessarily
    // arrives while `document.visibilityState === 'hidden'` (that's the
    // only time the OS surfaces this control at all), which is exactly the
    // signal `handlePossibleIOSPrePauseHandoff` (the SECOND handoff
    // trigger, wired on `mediaPlayer`'s own 'pause' event, below) uses to
    // decide "this might be iOS's pre-pause-before-backgrounding ordering,
    // try a handoff". A bare `el.pause()` here would let that trigger
    // misread a real lock-screen Pause as the iOS-ordering case and start
    // background audio against the user's own explicit intent (full repro:
    // failed first handoff -> lock-screen Play -> lock-screen Pause ->
    // unwanted un-pause). Routing `mediaPlayer`'s pause through
    // `pauseSuppressingHandoff` sets `suppressPauseHandoff` for the
    // synchronous extent of this call, so that trigger correctly no-ops for
    // this genuine user pause. `bgAudioEl` is never observed by that
    // trigger (wired only on `mediaPlayer`'s own 'pause' event), so its
    // pause stays bare -- no suppression needed or wanted there.
    if (el === mediaPlayer) pauseSuppressingHandoff(mediaPlayer);
    else el.pause();
    setPlaybackState('paused');
  }
  function seekActiveMedia(seekTime, fast) {
    var el = activeMediaElement();
    if (!el || seekTime == null) return;
    // v1.41.12 gate delta (adversarial R2): the lock-screen scrubber is the
    // SIXTH explicit-seek surface -- and the one with no menu, no seek bar,
    // no dock-expand. Dragging past the loop end there must disarm exactly
    // like the in-app seeks (element time is absolute here; background audio
    // is never liveMode).
    disarmChapterLoopIfSeekOutside(seekTime);
    if (fast && 'fastSeek' in el) {
      el.fastSeek(seekTime);
    } else {
      el.currentTime = seekTime;
    }
  }
  // v1.397.0 (gate r1 adversary W-B): registered once at creation AND again after a native session cleared them (the first
  // web load after native plays - setupMediaSession calls this back when the clear flag is up).
  var msTransportCleared = false;
  function registerMediaSessionTransport() {
    setMediaSessionAction('play', function () { playActiveMedia(); });
    setMediaSessionAction('pause', function () { pauseActiveMedia(); });
    setMediaSessionAction('seekto', function (details) {
      if (details == null) return;
      seekActiveMedia(details.seekTime, details.fastSeek);
    });
    // Reuse the EXISTING skip() (below) rather than duplicating its
    // liveMode/clamping/progress-save behavior here. skip() itself is
    // activeMediaElement()-aware (v1.27.0), so this needs no extra guard.
    setMediaSessionAction('seekbackward', function (details) {
      if (!mediaPlayer) return;
      skip(-((details && details.seekOffset) || SKIP_SECONDS));
    });
    setMediaSessionAction('seekforward', function (details) {
      if (!mediaPlayer) return;
      skip((details && details.seekOffset) || SKIP_SECONDS);
    });
  }
  registerMediaSessionTransport();
  // v1.39.0: previous/next TRACK is now wireable via `setTrackNav()` (below).
  // The persistent player has no ordered-neighbor model of its own, so a caller
  // that HAS one -- read.js registers prev/next CHAPTER for book narration --
  // hands in {onPrev,onNext}; we set/clear the actual MediaSession handlers
  // dynamically so the lock-screen prev/next controls appear ONLY while a
  // handler is registered (a plain video load never sets it -> unchanged).
  // v1.41.11: the registered handlers are also kept HERE so the desktop
  // Shift+N/Shift+P shortcuts (the FULL-only keydown switch below) drive the
  // exact same navigation the hardware media keys / lock screen get -- one
  // registration, three surfaces, no second neighbor model.
  var trackNavHandlers = null;
  // v1.73 (Dean ruling 6) introduced the on-screen Prev/Next TRACK buttons
  // mirroring the lock-screen pair; v1.133 (Dean) shows them for EVERY kind
  // whenever a trackNav context is registered - the ruling history lives
  // inside updateTrackNavButtons below. Shown buttons stay ENABLED in both
  // directions (the v1.73 W4 fix - an edge tap must reach manualTrackStep's
  // queue consult); the QUEUE can upgrade a click exactly like the ended
  // flow.
  function updateTrackNavButtons() {
    if (!trackPrevBtn || !trackNextBtn) return;
    // v1.133 (Dean, 2026-08-16, SUPERSEDES the v1.73 QA-W1 audio-only gate):
    // the pair shows for EVERY kind - video included, "always" - whenever a
    // trackNav context is registered. v1.73 hid it on the watch page because
    // the page-level Prev/Next existed and a second writer was the risk;
    // both halves have since dissolved: faux fullscreen (v1.118) + the
    // immersive carry (v1.130) put Dean INSIDE fullscreen where the page
    // buttons are unreachable, and every surface reads the SAME setTrackNav
    // registration. (NOT identical consult TIMING, per the gate: this
    // pair's manualTrackStep fetches the queue FRESH at tap time, while the
    // page buttons/media keys run closures upgraded from the page-load
    // queue snapshot - a cross-device queue edit between renders can send
    // the two surfaces to different neighbors. Pre-existing behavior, and
    // the fresh consult is the better answer.) The page buttons STAY
    // (Dean: "keep both for now"). Docked and reader contexts remain hidden
    // via CSS (#player-dock/.reader-nowplaying rules) regardless of this
    // flag; a single-item context still registers no handlers -> hidden
    // (tech-debt #101's residual, unchanged).
    // v1.73 Adversarial W4 (kept): shown buttons stay ENABLED - a
    // context-edge tap must still reach manualTrackStep's queue consult
    // (the queue owns up-next); an edge tap with no queue neighbor AND no
    // handler is a silent no-op.
    var show = !!trackNavHandlers;
    trackPrevBtn.hidden = !show;
    trackNextBtn.hidden = !show;
    if (show) {
      trackPrevBtn.disabled = false;
      trackNextBtn.disabled = false;
    }
  }

  // One manual step, queue-aware FIRST (the queue owns up-next - ruling 2,
  // v1.63): when the ended... rather, CURRENT item IS the queue's
  // now-playing entry and a neighbor exists in the tapped direction, the
  // step advances through the queue (pointer moves server-side, kind-aware
  // destination); otherwise the registered context handler runs (show
  // order / album order). Staleness re-checked after the fetch (the C6
  // law - a user can start different media mid-flight).
  function manualTrackStep(dir) {
    var steppedId = currentId;
    if (!steppedId) return;
    fetch('/api/queue')
      .then(function (res) { return res.ok ? res.json() : null; })
      .catch(function () { return null; })
      .then(function (queue) {
        if (currentId !== steppedId) return;
        var entries = (queue && Array.isArray(queue.entries)) ? queue.entries : [];
        var pointerUid = (queue && typeof queue.pointerUid === 'string') ? queue.pointerUid : null;
        var pointerEntry = null;
        for (var i = 0; i < entries.length; i++) {
          if (entries[i] && entries[i].uid === pointerUid) { pointerEntry = entries[i]; break; }
        }
        var neighbor = dir === 'prev' ? computeQueuePrev(queue) : computeQueueNext(queue);
        if (queuePointerMatchesPlaying(pointerEntry, steppedId, currentData && currentData.baseMediaId) && neighbor) {
          advanceIntoQueueEntry(neighbor);
          return;
        }
        var h = trackNavHandlers && (dir === 'prev' ? trackNavHandlers.onPrev : trackNavHandlers.onNext);
        // v1.130: a manual track step is a continuation - arm the immersive
        // carry before the page handler navigates. (An edge tap whose handler
        // no-ops leaves the arm set, but the capture's live-class guard makes
        // a stale arm inert - see captureImmersiveCarryForLoad.)
        immersiveCarryPending = true;
        if (typeof h === 'function') h();
      });
  }

  function setTrackNav(handlers) {
    var hasPrev = !!(handlers && typeof handlers.onPrev === 'function');
    var hasNext = !!(handlers && typeof handlers.onNext === 'function');
    trackNavHandlers = (hasPrev || hasNext) ? handlers : null;
    updateTrackNavButtons();
    // v1.130: lock-screen / media-key prev/next are continuations too - arm
    // the immersive carry before the page handler navigates (this is the
    // in-fullscreen "skip to next" path: the page's own buttons sit UNDER the
    // fixed overlay, so hardware/lock-screen keys are what actually fire).
    setMediaSessionAction('previoustrack', hasPrev ? function () { immersiveCarryPending = true; handlers.onPrev(); } : null);
    setMediaSessionAction('nexttrack', hasNext ? function () { immersiveCarryPending = true; handlers.onNext(); } : null);
  }

  // ---- FR-5 (T4): background/force-close lifecycle pause+persist ------------
  //
  // Wired ONCE, alongside (not instead of) the foreground re-assert above,
  // which stays completely intact -- these are additional listeners, not a
  // replacement, and never fight each other (one only acts on `hidden`/
  // pagehide/freeze, the other only on returning to `visible`).
  //
  // Hooked events -- deliberately events that fire ONLY when the whole
  // app/tab is actually backgrounding or closing, never on an in-app SPA
  // view swap or the FULL<->DOCKED reparent (`common.js`'s router does a
  // same-document `innerHTML`/reparent swap, which fires none of these):
  //   - `pagehide` on `window` -- fires on the page being unloaded/closed or
  //     entering the back/forward cache; the most reliable "this page is
  //     going away" signal across browsers.
  //   - `freeze` on `document` -- Page Lifecycle API; fires when a
  //     backgrounded tab/PWA is frozen (supported on Chrome/Android; a
  //     harmless no-op listener on browsers that never fire it, e.g. current
  //     iOS Safari -- which is exactly why `visibilitychange` below is also
  //     hooked, since it IS reliable on iOS).
  //   - `visibilitychange` with `document.hidden === true` -- fires reliably
  //     on iOS Safari/PWA the moment the app is backgrounded (Home button,
  //     app-switcher, screen lock). This is the one that actually covers iOS.
  //
  // `shouldPauseForLifecycleEvent` (pure, unit-tested above) makes the actual
  // pause-vs-keep-playing call: VIDEO playing -> pause + persist; AUDIO
  // playing -> no-op (left running so lock-screen/background music keeps
  // going, per Dean's locked decision); nothing playing -> no-op. On a real
  // pause, `saveProgressToServer` (the SAME function every other
  // progress-save path already uses -- no duplicate persistence logic) is
  // called directly rather than relying solely on the async 'pause' event's
  // own `stopProgressSaver()`, since `pagehide`/`freeze` may not leave enough
  // time for a queued task to run before the page is torn down.
  //
  // Bug-fix (v1.17.0 two-reviewer gate, FR-5 persistence): this is the ONE
  // persist call site passed `{ keepalive: true }` (see `saveProgressToServer`
  // below). A real `pagehide` (tab/app force-closed, not just backgrounded) can
  // have the browser tear down the page's document/task queue before an
  // ordinary, non-keepalive `fetch` finishes -- some browsers cancel any
  // in-flight non-keepalive request on unload, silently dropping this exact
  // save and defeating FR-5's "clean resume on reopen after force-close"
  // promise. `keepalive: true` (small-body, still a normal `fetch`, no new
  // request/response shape) tells the browser to let the request complete
  // even after the document is gone. Every OTHER progress-save call site
  // (the 4s interval, pause, skip, ended, the resume toast's Start over) stays exactly as
  // before -- those all run mid-session with the page fully alive, so there
  // is nothing for keepalive to protect against there, and always setting it
  // would be an unnecessary behavior change to a working path.
  // PART A (this round, force-quit background-audio fix): the LIGHTEST
  // release that ends the OS media/audio session -- `pause()` + clear Media
  // Session metadata + `setPlaybackState('none')` (see `setPlaybackState`
  // above). Deliberately NOT the CLOSED path's fuller teardown
  // (`removeAttribute('src'); load();`, see `close()` below) -- the page is
  // unloading anyway (this is only ever invoked from a terminal `pagehide`,
  // see `shouldReleaseForLifecycleEvent`), so there is no stale `<video>`
  // left visible to any user-facing surface for the fuller teardown to
  // protect against, and the lighter release is cheaper to run inside the
  // tight time budget a terminal `pagehide` allows before the page is
  // actually torn down. Flagged here (per the exec plan) as the deliberately
  // minimal choice -- add `removeAttribute('src'); load();` too only if
  // Dean's on-device pass shows the lighter release isn't enough.
  // v1.27.0: force-close teardown now stops+releases BOTH elements -- the
  // backgrounded `bgAudioEl` is exactly the kind of leak the v1.25.10
  // force-close-stops-audio fix this function originally shipped for exists
  // to kill, so a terminal pagehide mid-BACKGROUND_AUDIO must never leave it
  // playing. Also resets the state machine to INLINE_VIDEO -- moot for THIS
  // (unloading) page, but keeps the in-memory state consistent defensively.
  // F-D (v1.27.1): wraps a LIFECYCLE-DRIVEN `mediaPlayer.pause()` call so the
  // SECOND handoff trigger (`handlePossibleIOSPrePauseHandoff`, wired on
  // `mediaPlayer`'s own 'pause' event, below) can tell it apart from a
  // genuine user/iOS-initiated pause. HTMLMediaElement's own 'pause' event is
  // dispatched via a QUEUED media-element task, never synchronously inside
  // this call -- so the reset below is deliberately DEFERRED (`setTimeout`,
  // not an immediate try/finally): resetting synchronously would clear the
  // flag before that queued event ever actually fires, making the guard a
  // no-op. F3 (two-reviewer gate hardening, v1.27.1 post-release): this
  // `setTimeout(fn, 0)` reset and the media element's queued 'pause' task run
  // on DIFFERENT task sources (timer vs. DOM manipulation) -- the HTML spec
  // does NOT guarantee which a user agent services first when both are
  // runnable, so nothing here may assume this reset always loses the race
  // against that queued event. `handlePossibleIOSPrePauseHandoff` (below)
  // does not rely on that assumption: it CONSUMES (reads then immediately
  // clears) `suppressPauseHandoff` itself the moment it runs, so this timer
  // is only ever a BACKSTOP -- it exists purely for a `pause()` call that
  // never dispatches a 'pause' event at all (e.g. calling `pause()` on an
  // already-paused element, a spec'd no-op), which would otherwise leave
  // `suppressPauseHandoff` stuck `true` forever. Used by every one of this
  // file's own lifecycle-driven pauses (`releaseAudioSession`,
  // `attemptBackgroundAudioHandoff`, `handleBackgroundLifecycle`'s
  // plain-pause fallback, `teardownMediaState`, `close()`, and the
  // MediaSession 'pause' action handler's mediaPlayer branch -- F1/F5,
  // two-reviewer gate, v1.27.1 post-release) -- NEVER by a real
  // user-initiated pause (`togglePlayPause`, the spacebar shortcut, etc.),
  // which must keep firing `handlePossibleIOSPrePauseHandoff` normally.
  function pauseSuppressingHandoff(el) {
    if (!el) return;
    suppressPauseHandoff = true;
    try { el.pause(); } catch (_) { /* best-effort only */ }
    setTimeout(function () { suppressPauseHandoff = false; }, 0);
  }

  function releaseAudioSession() {
    stopBgKeepAlive(); // v1.161.3: a force-close/terminal teardown must stop the (silent) keep-alive too - the v1.25.x "a killed app must not keep audio alive" law
    if (nativeActive()) return; // v1.397.0 (gate r1 adversary W-A): native keeps playing across a navigation (native-bridge.md section 6); the next page adopts it
    pauseSuppressingHandoff(mediaPlayer);
    if (bgAudioEl) {
      try { bgAudioEl.pause(); } catch (_) { /* best-effort only -- page is unloading */ }
    }
    if ('mediaSession' in navigator) {
      try { navigator.mediaSession.metadata = null; } catch (_) { /* best-effort only */ }
    }
    setPlaybackState('none');
    bgAudioState = nextBackgroundAudioState(bgAudioState, 'TEARDOWN', {});
  }

  // Thin wrapper so the ONE additional PART A save call site (see below)
  // never adds a second literal `saveProgressToServer(...)` occurrence
  // inside `handleBackgroundLifecycle` itself -- keeps that function's two
  // existing, already-audited save call sites (FIX B, player-hardening
  // round) textually untouched.
  function checkpointProgress() {
    saveProgressToServer(currentAbsTime(), { keepalive: true });
  }

  // v1.27.0 (EXPERIMENTAL): attempts the inline-video -> background-audio
  // handoff. Originally called ONLY from `handleBackgroundLifecycle`'s
  // `shouldPauseForLifecycleEvent(...)` truthy branch (below) -- by
  // construction, every OTHER precondition (mobile, video, playing, not
  // already in native fullscreen/PiP) already held by the time it ran there.
  // F-D (v1.27.1) added a SECOND call site, `handlePossibleIOSPrePauseHandoff`
  // (below), which re-derives those same preconditions independently (see its
  // own comment) before ever calling this -- `trigger` (optional, defaults to
  // `'visibility'`) is ONLY used for the `bgAudio:handoff` diagnostic's
  // detail string, so the overlay can tell which of the two paths actually
  // fired. This only decides/acts on the background-audio-specific pieces via
  // `shouldHandOffToBackgroundAudio` (pure, above). Returns `true` if a
  // handoff was ATTEMPTED (whether or not it ultimately succeeds -- the
  // caller's own pause+save fallback is skipped either way, since this
  // function performs an equivalent pause+save itself as part of the
  // attempt) or `false` if it wasn't eligible at all (caller falls through
  // to today's plain pause+save, completely unchanged).
  // v1.35 T2 (deterministic background audio): THE single site that assigns
  // the real /audio/:id source (evolves F3b: it used to live inline in
  // attemptBackgroundAudioHandoff; both the handoff AND the new pre-arm path
  // route through here, so the invariant "the real URL is assigned in
  // exactly one function" survives). Pre-arming at PLAY TIME -- src +
  // preload=auto on an element the gesture-prime has already blessed --
  // turns the background handoff into a bare .play() on a buffered element,
  // instead of assign-src -> load -> play inside iOS's grudging
  // background-transition window (the flakiness source). Guards: setting ON
  // (the F3b lesson: a disabled install must never touch the real URL),
  // sidecar confirmed ready, video item, and not LIVE-PLAYING background
  // audio (HANDING_OFF is allowed -- the handoff routes through here).
  function armBackgroundAudioSrc() {
    if (!bgAudioEl || !currentId) return false;
    if (nativeActive()) return false; // v1.399.0 (S9, gate r1): never a second player's src for a video native plays
    if (!bgAudioSettingCached) return false;
    if (bgAudioStatusKnown !== 'ready') return false;
    if (!currentData || currentData.type === 'audio') return false;
    // QA gate fix: an ENFORCED guard (not just URL idempotency) -- never
    // touch the element while it is LIVE-PLAYING background audio.
    // HANDING_OFF is deliberately allowed: the handoff itself routes
    // through here as the single assignment site.
    if (bgAudioState === BG_AUDIO_STATES.BACKGROUND_AUDIO) return false;
    // v1.197 (W3): a tv episode's sidecar lives at /tvaudio/:id - the descriptor
    // carries it (like streamSrc/artUrl); ordinary videos carry no audioSrc and
    // keep /audio/:id byte-identically.
    var audioUrl = (currentData && typeof currentData.audioSrc === 'string' && currentData.audioSrc) || ('/audio/' + currentId);
    if (bgAudioEl.getAttribute('src') !== audioUrl) {
      bgAudioEl.src = audioUrl;
      // Gate fix (adversarial): the src ASSIGNMENT is free (preload stays
      // 'none' -- no bytes move) and removes the risky assignment step from
      // the lock-time window for every background-audio user. The EAGER
      // BUFFER -- a full sidecar fetch on every watch -- only for installs
      // that opted into preExtractAudio's disclosed resource cost.
      if (preExtractAudioCached) {
        bgAudioEl.preload = 'auto';
        try { bgAudioEl.load(); } catch (_) { /* buffering is best-effort */ }
      }
      recordLifecycleEvent('bgAudio:prearm', { detail: preExtractAudioCached ? 'src set + preloading' : 'src set (lazy buffer)' });
    }
    return true;
  }

  // v1.121 (Dean, the lock-blip tuning -- EXPERIMENTAL, bgAudioSyncPosition):
  // nudge the paused, pre-armed sidecar's currentTime to the live video
  // position, so its buffer window FOLLOWS the watcher and the handoff's seek
  // lands in an already-buffered range (the ~1/4s blip Dean hears at lock is
  // that seek fetching cold at minute-N; the eager buffer only fills from 0).
  // Guards: the pure shouldPresyncBgAudio gate (setting + eligibility +
  // INLINE_VIDEO only -- NEVER scrub a handing-off/live sidecar), the armed
  // sidecar (armBackgroundAudioSrc, the F3b single-assignment site, idempotent),
  // and a drift threshold so an in-window position never causes churn. Callers
  // throttle (timeupdate) or fire on a real jump (seeked).
  var PRESYNC_DRIFT_SECONDS = 8;
  var PRESYNC_THROTTLE_MS = 10000;
  function presyncBackgroundAudioPosition() {
    if (!bgAudioEl || !mediaPlayer) return;
    if (!shouldPresyncBgAudio({
      presyncOn: bgAudioSyncPositionCached,
      bgAudioOn: bgAudioSettingCached,
      statusReady: bgAudioStatusKnown === 'ready',
      mobile: isMobileFormFactor(),
      isVideo: !!(currentData && currentData.type !== 'audio'),
      bgAudioState: bgAudioState,
    })) return;
    if (!armBackgroundAudioSrc()) return; // src armed (or refused -> bail)
    var target = currentAbsTime();
    if (!isFinite(target) || target < 0) return;
    var drift = Math.abs((bgAudioEl.currentTime || 0) - target);
    if (drift < PRESYNC_DRIFT_SECONDS) return; // already tracking -- no churn
    // Gate S3 (diagnostics honesty): the record lives INSIDE the try so the
    // ?debugLifecycle overlay never logs a nudge whose currentTime set threw.
    try {
      bgAudioEl.currentTime = target;
      recordLifecycleEvent('bgAudio:presync', { detail: 't=' + target.toFixed(1) + 's drift=' + drift.toFixed(1) + 's' });
    } catch (_) { /* not seekable yet -- next tick */ }
  }

  function attemptBackgroundAudioHandoff(trigger) {
    if (!bgAudioEl) return false;
    // v1.399.0 (S9, gate r1 CRITICAL): a video native plays never hands off to the web's sidecar - the proxy's own 'pause' (a
    // lock-screen pause arrives as a native snapshot while the page is hidden) reaches the pause-hidden trigger below the
    // lifecycle skip, and the settings hold alone did not cover a video claimed late by the transcode poll
    if (nativeActive()) { recordLifecycleEvent('bgAudio:skip', { detail: 'native' }); return false; }
    var eligible = shouldHandOffToBackgroundAudio({
      settingOn: bgAudioSettingCached,
      audioStatus: bgAudioStatusKnown,
      bgAudioState: bgAudioState,
    });
    if (!eligible) {
      // v1.27.1 (diagnostics): mirrors shouldHandOffToBackgroundAudio's own
      // precedence (settingOn, then audioStatus, then bgAudioState) so the
      // recorded reason always names the FIRST gate that actually failed --
      // together with handleBackgroundLifecycle's 'not-video'/
      // 'native-presentation' skips (recorded before this function is even
      // called), every early-out on the background-audio path is now
      // attributable from the ?debugLifecycle=1 overlay.
      recordLifecycleEvent('bgAudio:skip', { detail: bgAudioSkipReason() });
      return false;
    }

    // v1.358: a live hold (or lock) must not be copied onto the sidecar as 2x; the safety net that releases it
    // runs only AFTER this read (its listeners register later), so release here, before carriedRate.
    releaseHold();
    var resumeTime = currentAbsTime();
    var timing = bgTimingBeforeHandoff(trigger, resumeTime); // lock-audio phase 1: null unless a timing record is open
    bgAudioState = nextBackgroundAudioState(bgAudioState, 'BACKGROUND', { eligible: true });
    // v1.35 T2: with the pre-arm in place this is a no-op (already armed +
    // buffered); armBackgroundAudioSrc remains the SINGLE site that ever
    // assigns the real URL (the F3b invariant, evolved) -- every guard it
    // applies necessarily holds here (the eligibility gate above already
    // required settingOn + status ready).
    armBackgroundAudioSrc();
    bgAudioEl.currentTime = resumeTime;
    // v1.161 (Dean device bug): carry the video's LIVE playback rate onto the
    // sidecar. The hidden <audio> defaults to 1x, so a 1.5x video dropped to 1x
    // the moment it backgrounded (audio-only never hands off, hence it was immune;
    // the video element keeps its own rate, so foregrounding was already correct).
    // Set AFTER armBackgroundAudioSrc() - a src assignment resets an <audio>
    // element's rate to its default - and set defaultPlaybackRate too so any
    // internal reload preserves it (the initPlaybackRate posture).
    var carriedRate = sanitizePlaybackRate(mediaPlayer && mediaPlayer.playbackRate);
    bgAudioEl.playbackRate = carriedRate;
    bgAudioEl.defaultPlaybackRate = carriedRate;
    // F-D (v1.27.1): `trigger` documents WHICH path fired -- 'visibility'
    // (the original, from handleBackgroundLifecycle) or 'pause-hidden' (the
    // new iOS-pre-pause-ordering trigger, from handlePossibleIOSPrePauseHandoff).
    recordLifecycleEvent('bgAudio:handoff', { detail: 'pos=' + resumeTime.toFixed(1) + 's primed=' + bgAudioGesturePrimed + ' trigger:' + (trigger || 'visibility') });

    var handoffId = currentId; // guards the async .then/.catch below against a load() racing in before play() settles
    var playAttempt;
    if (timing) timing.playCall = bgTimingRel(timing);
    try {
      playAttempt = bgAudioEl.play();
    } catch (e) {
      playAttempt = Promise.reject(e);
    }
    // Pause the video + checkpoint the position NOW, regardless of the
    // eventual play() outcome -- worst case (play() rejects, e.g. the iOS
    // gesture wall) this IS today's pause+save behavior, just reached via
    // this branch instead of the caller's own; best case the hidden audio
    // element picks up seamlessly while the video sits paused underneath,
    // ready for SWAP_BACK.
    // F-D: pauseSuppressingHandoff() (not a bare mediaPlayer.pause()) -- this
    // is OUR OWN programmatic pause, part of THIS very handoff; the SECOND
    // trigger (handlePossibleIOSPrePauseHandoff, below) must never react to
    // it (also structurally moot here, since `bgAudioState` was already
    // moved off INLINE_VIDEO just above -- but explicit/consistent with the
    // other two lifecycle-driven pause sites).
    if (timing) timing.pauseCall = bgTimingRel(timing);
    pauseSuppressingHandoff(mediaPlayer);
    saveProgressToServer(resumeTime, { keepalive: true });
    if (timing) bgTimingPersistSoon(timing); // the FIRST timing write: a microtask, strictly after play() above
    var timingAttempt = timing ? timing.attempts : 0;
    Promise.resolve(playAttempt).then(function () {
      if (timing) bgTimingOnPlaySettled(timing, timingAttempt, null, currentId === handoffId && bgAudioState === BG_AUDIO_STATES.HANDING_OFF);
      if (currentId !== handoffId || bgAudioState !== BG_AUDIO_STATES.HANDING_OFF) return; // superseded by a newer load/foreground/teardown
      bgAudioState = nextBackgroundAudioState(bgAudioState, 'HANDOFF_SUCCEEDED', {});
      recordLifecycleEvent('bgAudio:ok', { detail: 't=' + (bgAudioEl.currentTime || 0).toFixed(1) + 's' });
      setupMediaSession(currentId, currentChannelName, currentData && currentData.title);
      setPlaybackState('playing');
      updatePositionState(true);
      startBgKeepAlive(); // v1.161.3 (opt-in): keep the process awake THROUGH a background pause

    }, function (err) {
      if (timing) bgTimingOnPlaySettled(timing, timingAttempt, err || new Error('play() rejected'), currentId === handoffId && bgAudioState === BG_AUDIO_STATES.HANDING_OFF);
      if (currentId !== handoffId || bgAudioState !== BG_AUDIO_STATES.HANDING_OFF) return;
      bgAudioState = nextBackgroundAudioState(bgAudioState, 'HANDOFF_FAILED', {});
      // Video is already paused+saved above -- today's degrade-gracefully
      // behavior. Nothing further to do; the NEXT background event (if the
      // user foregrounds and re-backgrounds) gets a fresh attempt.
      // NotAllowedError here is the expected shape of the iOS gesture wall
      // rejecting an unprompted play() from the hidden/backgrounded page --
      // the #1 suspect for "it just paused" reports; any OTHER err.name
      // points elsewhere (e.g. a network/decode failure on the sidecar).
      recordLifecycleEvent('bgAudio:fail', { detail: (err && err.name || 'Error') + ':' + String((err && err.message) || '').slice(0, 40) });
    });
    return true;
  }

  // v1.27.1 (diagnostics): pure-ish helper naming WHY attemptBackgroundAudioHandoff's
  // own eligibility gate just failed -- reads the same three signals
  // shouldHandOffToBackgroundAudio does, in the SAME order, so the reason
  // always names the first (and only, by that function's own short-circuit
  // order) gate that actually blocked the handoff.
  function bgAudioSkipReason() {
    if (!bgAudioSettingCached) return 'setting-off';
    if (bgAudioStatusKnown !== 'ready') return 'status-' + (bgAudioStatusKnown || 'none');
    return 'state-' + bgAudioState;
  }

  // F-D (v1.27.1): the SECOND background-audio handoff trigger, wired on
  // `mediaPlayer`'s own 'pause' event (see `wireHostListeners`, below).
  // On-device investigation found iOS can system-pause an inline video
  // BEFORE `visibilitychangeHidden` ever fires -- so by the time
  // `handleBackgroundLifecycle` runs, `ctx.isPlaying` is already `false` and
  // `shouldPauseForLifecycleEvent` never even reaches the branch that
  // attempts a handoff. This is a precise, narrowly-scoped second attempt for
  // exactly that interleaving.
  //
  // Safe by construction, layered defense:
  //   1. `suppressPauseHandoff` -- true for the synchronous extent of every
  //      one of THIS file's own lifecycle-driven pauses (see
  //      `pauseSuppressingHandoff`), so our OWN pause() calls never
  //      re-enter here. F3 (two-reviewer gate hardening, v1.27.1
  //      post-release): CONSUMED (read then immediately cleared) here
  //      rather than merely read -- see this function's own body below for
  //      why.
  //   2. `document.visibilityState === 'hidden'` -- almost every genuine
  //      USER pause (the play/pause button, spacebar, tapping the video)
  //      happens while the app is VISIBLE, so an ordinary pause tap can't
  //      match this. EXCEPTION (F1, two-reviewer gate, v1.27.1
  //      post-release): the lock-screen/Control-Center MediaSession 'pause'
  //      action handler (above) is also a genuine user pause, yet by
  //      definition only ever fires while `hidden` -- it is excluded from
  //      matching here NOT by this visibility check but because it is
  //      itself routed through `pauseSuppressingHandoff`, so guard #1 above
  //      already catches it. This check alone is therefore NOT sufficient
  //      to distinguish every real user pause from a lifecycle-driven one;
  //      it is defense in depth on top of #1, not a standalone guarantee.
  //   3. Every other precondition `shouldPauseForLifecycleEvent` would have
  //      checked (video-only, not native-presenting, not already
  //      mid-handoff) is re-derived independently here, then
  //      `shouldHandOffToBackgroundAudio` (the SAME shared gate the primary
  //      'visibility' trigger uses) makes the final call. F4 (two-reviewer
  //      gate, v1.27.1 post-release): this now ALSO re-derives the mobile
  //      check the shared-gate contract comment (see
  //      `shouldHandOffToBackgroundAudio`'s own comment, above) assigns to
  //      each trigger -- previously omitted here and safe only via the
  //      implicit coupling that `bgAudioSettingCached` is only ever set
  //      truthy on mobile (see `setupForMedia`); now explicit, matching the
  //      primary 'visibility' trigger's own (`handleBackgroundLifecycle`'s
  //      `ctx.isMobile`) check.
  // A failed/ineligible attempt here is a pure no-op -- the video simply
  // stays paused, exactly as it does today.
  function handlePossibleIOSPrePauseHandoff() {
    // F3 (two-reviewer gate hardening, v1.27.1 post-release): consume-once
    // semantics -- read the flag, then clear it immediately, rather than
    // relying solely on `pauseSuppressingHandoff`'s own DEFERRED
    // `setTimeout(fn, 0)` reset. That deferred reset and the media
    // element's queued 'pause' task (which is what invokes this handler)
    // come from different task sources (timer vs. DOM manipulation); the
    // HTML spec does not guarantee which one a user agent runs first when
    // both are runnable, so this function must never assume the flag is
    // still `true` by the time it observes it. Consuming here makes THIS
    // read authoritative regardless of that ordering. The `setTimeout`
    // reset in `pauseSuppressingHandoff` remains as a backstop ONLY for a
    // pause that never actually dispatches a 'pause' event at all (e.g.
    // calling `pause()` on an already-paused element is a spec'd no-op that
    // fires no event) -- without it, `suppressPauseHandoff` would stay
    // stuck `true` forever after such a call.
    var suppressed = suppressPauseHandoff;
    suppressPauseHandoff = false;
    if (suppressed) return; // our own lifecycle-driven pause -- not a real signal
    if (!currentData || currentData.type === 'audio') return; // video-only feature
    if (inNativeFullscreen()) return; // native presentation sustains its own background audio -- never double-trigger
    if (!isMobileFormFactor()) return; // F4 (two-reviewer gate): re-derive the shared-gate contract's mobile precondition explicitly, matching the primary 'visibility' trigger
    if (bgAudioState !== BG_AUDIO_STATES.INLINE_VIDEO) return; // already mid-handoff/backgrounded
    // v1.27.2 (pre-pause candidate bridge): Dean's on-device overlay proved
    // the REAL iOS lock ordering defeats the original hidden-at-pause-time
    // check below -- iOS dispatches the system pause while
    // `document.visibilityState` is STILL 'visible', and only then flips
    // visibility. So a pause arriving while 'visible' is no longer a dead
    // end: it ARMS a short-lived candidate that `handleBackgroundLifecycle`
    // (the 'visibility' side of the bridge) consumes if
    // `visibilitychangeHidden` follows within PRE_PAUSE_CANDIDATE_WINDOW_MS.
    // A genuine user pause with the app staying visible arms a candidate
    // that simply expires unconsumed (or is cleared by the next 'play') --
    // a deliberate pause-then-lock outside the window stays a plain pause.
    if (document.visibilityState !== 'hidden') {
      // v1.27.2 gate fixes (both reviewers): two vetoes before arming --
      // (1) an ENDED video's natural end fires 'pause' first (HTML spec);
      //     an ended item has nothing to hand off, and arming here would
      //     let a lock-right-as-it-finishes restart the audio from 0:00.
      //     (runEndedCompletionCascade also clears the candidate -- this
      //     veto closes the dispatch-order gap between the two events.)
      if (mediaPlayer && mediaPlayer.ended) return;
      // (2) a pause following a recent in-page USER GESTURE is a user pause
      //     (custom bar / native-controls tap / art tap / spacebar / dock)
      //     -- never arm for it, or pause-then-quick-lock resumes audio
      //     against an explicit pause (see lastUserGestureAt's comment).
      //     isFreshPrePauseCandidate doubles as the generic timestamp-
      //     freshness predicate here (same contract, injectable for tests).
      if (isFreshPrePauseCandidate(lastUserGestureAt, Date.now(), GESTURE_PAUSE_GRACE_MS)) {
        recordLifecycleEvent('bgAudio:candidate', { detail: 'vetoed-user-gesture' });
        return;
      }
      prePauseCandidateAt = Date.now();
      recordLifecycleEvent('bgAudio:candidate', {
        detail: 'gates=' + (shouldHandOffToBackgroundAudio({
          settingOn: bgAudioSettingCached,
          audioStatus: bgAudioStatusKnown,
          bgAudioState: bgAudioState,
        }) ? 'pass' : bgAudioSkipReason()),
      });
      return;
    }
    // Already hidden at pause time (the ordering the original F-D trigger
    // was built for -- kept: it may be right on other iOS versions).
    var eligible = shouldHandOffToBackgroundAudio({
      settingOn: bgAudioSettingCached,
      audioStatus: bgAudioStatusKnown,
      bgAudioState: bgAudioState,
    });
    if (!eligible) return; // the 'visibility' trigger's own bgAudio:skip diagnostics already cover WHY, if/when it fires next
    attemptBackgroundAudioHandoff('pause-hidden');
  }

  // v1.27.0 (EXPERIMENTAL): gesture pre-warm. iOS may refuse `bgAudioEl.
  // play()` during a real background handoff unless that ELEMENT has
  // previously been played from inside a genuine, synchronous user gesture
  // (autoplay-unlock is scoped per-element, not per-page) -- and a real
  // background event obviously isn't one. So on the first real gesture that
  // starts THIS video playing (see the `touchstart`/`ppBtn` wiring in
  // wireHostListeners, below), this does a MUTED play()+pause() on
  // `bgAudioEl` synchronously inside that same gesture's call stack --
  // "blessing" the element for a later, gesture-less `.play()` call during
  // an actual handoff. One-shot per load (`bgAudioGesturePrimed`, reset in
  // teardownMediaState/close). Best-effort only: if priming never runs (or
  // fails), `attemptBackgroundAudioHandoff`'s own `.catch` already degrades
  // to today's plain-pause behavior -- this is an optimization, not a
  // correctness dependency.
  //
  // F3 (two-reviewer gate, v1.27.0; REVERSED by F-B below, v1.27.1):
  // originally deliberately did NOT gate on `bgAudioSettingCached`.
  // `setupForMedia`'s `/api/settings` fetch may not have resolved yet by the
  // time the user's FIRST -- and possibly ONLY -- gesture fires (e.g. tap
  // Play, then immediately background the app): `bgAudioGesturePrimed` is a
  // one-shot flag with no second chance, so gating on the cached setting
  // risked skipping priming for the ENTIRE session whenever that race lost.
  // A muted play()+pause() on a hidden, `preload="none"` element is cheap
  // and completely harmless on a load where the setting later resolves OFF
  // (or the video never backgrounds at all) -- see F3b immediately below for
  // why "harmless" is actually true (it wasn't, originally).
  //
  // F-B (v1.27.1 REGRESSION FIX): "harmless" turned out to still be false --
  // see F-A above (`wireHostListeners`'s bgAudioEl play/pause guards). Even
  // with `bgAudioEl.src` never pointed at a real network URL, priming's own
  // MUTED play()+pause() cycle on `bgAudioEl` fired the SAME 'play'/'pause'
  // listeners a real handoff relies on, and raced `setPlaybackState(...)`
  // against the real video's own listeners on EVERY DEFAULT (setting-OFF)
  // install -- the v1.25.2 regression Dean actually hit on-device. F-A closes
  // that hole structurally (every bgAudioEl listener now checks
  // `activeMediaElement() === bgAudioEl`), but priming a hidden element that
  // will NEVER be used this session is still pure waste with zero upside --
  // so this now gates on `bgAudioSettingCached === true`, reinstating the F3
  // race in exchange: a feature-ON user whose FIRST gesture beats the
  // settings fetch back loses ONE priming opportunity (their real handoff
  // attempt still runs `attemptBackgroundAudioHandoff`'s own `.catch`
  // fallback -- degrades to today's plain pause, nothing crashes). That race
  // is strictly cheaper than paying a second media element's play/pause
  // cycle in EVERY session on the overwhelmingly common default-OFF install.
  // Deliberately checked BEFORE `bgAudioGesturePrimed` is ever set (mirrors
  // the `bgAudioState !== INLINE_VIDEO` early-return just below), so a LATER
  // gesture in the same session -- once the settings fetch has resolved --
  // still gets a real, un-consumed chance to prime.
  //
  // F3b (two-reviewer follow-up): primes with the LOCAL `SILENT_PRIME_SRC`
  // data URI (see its own comment above), NEVER the real `/audio/:id` URL --
  // the ORIGINAL version of this fix primed by playing the real network
  // URL, which meant every mobile video's first gesture fired a real
  // request (and could enqueue a real server-side FFmpeg extraction, riding
  // the shared transcode-cache LRU) EVEN ON A DISABLED (default OFF)
  // install. iOS's gesture-unlock is scoped to the ELEMENT, not the src it
  // happened to be playing when unlocked, so priming with an inert clip is
  // exactly as effective for a LATER real handoff. The real `/audio/:id`
  // src is now assigned in exactly ONE place: `armBackgroundAudioSrc` (v1.35)
  // (already gated on the setting being on) -- grep `bgAudioEl.src` to
  // confirm there is no other assignment site.
  function primeBackgroundAudioElement() {
    if (bgAudioGesturePrimed || !bgAudioEl) return;
    if (!currentData || currentData.type === 'audio') return; // video-only feature
    if (!isMobileFormFactor()) return; // desktop is never affected
    // F-B (v1.27.1 REGRESSION FIX, see the long comment above): never prime
    // unless the setting has been FRESHLY confirmed ON. Checked before
    // `bgAudioGesturePrimed` is set, so a later gesture this same session
    // (once `setupForMedia`'s /api/settings fetch resolves) still gets a
    // real, un-consumed chance.
    if (bgAudioSettingCached !== true) return;
    // F3b: never prime while a real handoff is already in flight/active
    // (bgAudioState !== INLINE_VIDEO) -- there's nothing useful to bless
    // (the element is already playing/attempting the REAL audio) and
    // swapping in the silent clip here would clobber it. Deliberately does
    // NOT set `bgAudioGesturePrimed` on this early return, so a LATER
    // gesture (after SWAP_BACK returns to INLINE_VIDEO) still gets a real
    // chance to prime.
    if (bgAudioState !== BG_AUDIO_STATES.INLINE_VIDEO) return;
    bgAudioGesturePrimed = true;
    try {
      // Only ever assigns the SILENT clip -- the real handoff src lives
      // exclusively in attemptBackgroundAudioHandoff, which reassigns `src`
      // itself when it actually runs, so overwriting it here first is safe
      // (and, per the guard just above, this line is unreachable once a
      // real handoff is already active).
      // v1.35 T2: a pre-armed element already carries the real sidecar --
      // bless THAT (the muted play->pause cycle below works on any src, and
      // priming the real sidecar warms its buffer too). Only an un-armed
      // element gets the silent local clip.
      if (!bgAudioEl.getAttribute('src')) {
        bgAudioEl.src = SILENT_PRIME_SRC;
      }
      var wasMuted = bgAudioEl.muted;
      bgAudioEl.muted = true;
      var p = bgAudioEl.play();
      if (p && typeof p.then === 'function') {
        p.then(function () {
          // F3 (two-reviewer gate): a real background handoff can win the
          // race between THIS prime's play() and its own .then() resolving
          // -- `attemptBackgroundAudioHandoff` may already have moved
          // `bgAudioState` past INLINE_VIDEO (HANDING_OFF/BACKGROUND_AUDIO)
          // by the time this continuation runs. The mute-state MUST still be
          // restored unconditionally (a real handoff never touches `.muted`
          // itself, so leaving it muted would silently play the real
          // background audio inaudibly) -- but `pause()` must NEVER run
          // once a real handoff has taken over; this continuation may only
          // ever clean up ITS OWN priming play(), never a later real one.
          bgAudioEl.muted = wasMuted;
          // v1.27.1 (diagnostics): recorded regardless of the race above --
          // whether priming itself succeeded is useful to know even when a
          // real handoff has already taken over (the `return` just below
          // only skips the redundant pause(), never this record).
          recordLifecycleEvent('bgAudio:prime', { detail: 'ok' });
          if (bgAudioState !== BG_AUDIO_STATES.INLINE_VIDEO) return;
          bgAudioEl.pause();
        }, function (err) {
          bgAudioEl.muted = wasMuted;
          // Priming failed -- no-op. The real handoff's own .catch (see
          // attemptBackgroundAudioHandoff) is the actual safety net.
          recordLifecycleEvent('bgAudio:prime', { detail: 'fail:' + (err && err.name || 'Error') });
        });
      } else {
        bgAudioEl.pause();
        bgAudioEl.muted = wasMuted;
      }
    } catch (_) { /* best-effort only */ }
  }

  function handleBackgroundLifecycle(eventType, extraCtx) {
    if (!mediaPlayer || !currentId) return; // nothing loaded -- no-op
    bgTimingOnHidden(eventType); // lock-audio phase 1: opens a timing record (toggle on, playing mobile video); reads only
    var ctx = {
      isAudio: !!(currentData && currentData.type === 'audio'),
      isPlaying: !mediaPlayer.paused,
      isMobile: isMobileFormFactor(), // FR-8(a) (TG, v1.22.0): reuse FR-1's shared signal (AC78), not a second one
      inNativePresentation: inNativeFullscreen(), // native-controls round: PiP/native-fullscreen video sustains background audio -- never auto-pause it (see shouldPauseForLifecycleEvent)
      persisted: !!(extraCtx && extraCtx.persisted), // PART A: only ever meaningful for a real 'pagehide' -- see shouldReleaseForLifecycleEvent
    };
    // v1.27.1 (diagnostics): record WHY a background-audio handoff never
    // even got a chance to run, for the two guards `shouldPauseForLifecycleEvent`
    // itself short-circuits on BEFORE its truthy branch is ever reached (and
    // therefore before `attemptBackgroundAudioHandoff` is ever called) --
    // mirrors that function's own precedence (native presentation checked
    // before isAudio). Scoped to actual pause-worthy events on currently-
    // playing media only, so a paused item or an untracked event type never
    // adds noise. `attemptBackgroundAudioHandoff`'s own gate failures
    // ('setting-off' / 'status-*' / 'state-*') are recorded separately,
    // inside that function -- together the two cover EVERY early-out.
    if (LIFECYCLE_PAUSE_EVENTS[eventType] && ctx.isPlaying) {
      if (ctx.inNativePresentation) {
        recordLifecycleEvent('bgAudio:skip', { detail: 'native-presentation' });
      } else if (ctx.isAudio) {
        recordLifecycleEvent('bgAudio:skip', { detail: 'not-video' });
      }
    }
    var shouldRelease = shouldReleaseForLifecycleEvent(eventType, ctx);
    if (shouldPauseForLifecycleEvent(eventType, ctx) && nativeActive()) {
      // v1.399.0 (S9): a video native plays keeps playing at hidden / lock (native detaches its layer and the sound continues,
      // the lock screen is native's): no pause, no sidecar, nothing posted; a terminal pagehide still releases the web's side
      recordLifecycleEvent('bgAudio:skip', { detail: 'native' });
      if (shouldRelease) releaseAudioSession();
      return;
    }
    if (shouldPauseForLifecycleEvent(eventType, ctx)) {
      // v1.27.0 (EXPERIMENTAL): this is the ONE place a background-audio
      // handoff can ever be triggered -- every precondition
      // `shouldPauseForLifecycleEvent` already checked (mobile, video,
      // playing, not native-fullscreen/PiP) holds here by construction, so
      // the two keep-playing mechanisms (native presentation vs.
      // background-audio) are mutually exclusive without any extra guard.
      if (attemptBackgroundAudioHandoff('visibility')) {
        if (shouldRelease) releaseAudioSession(); // a terminal pagehide still releases even mid-handoff (stops BOTH elements -- see releaseAudioSession)
        return;
      }
      pauseSuppressingHandoff(mediaPlayer); // F-D: lifecycle-driven -- never re-trigger the SECOND (pause-hidden) handoff trigger below
      saveProgressToServer(currentAbsTime(), { keepalive: true });
      if (shouldRelease) releaseAudioSession(); // PART A: a terminal pagehide additionally releases the session (additive -- the pause+save above is unchanged)
      return;
    }
    // v1.27.2 (pre-pause candidate bridge, the consuming side): the branch
    // above never runs when iOS already system-paused the video BEFORE this
    // event (ctx.isPlaying === false -- the ordering Dean's overlay proved).
    // If `handlePossibleIOSPrePauseHandoff` armed a candidate for that pause
    // moments ago, THIS is the completing signal: consume it and attempt the
    // handoff from the already-paused video (attemptBackgroundAudioHandoff
    // works from a paused element -- its own pause() is then a spec'd
    // no-op). Everything else about this block is diagnostics: exactly ONE
    // 'bgAudio:' line per pause-worthy background event on a video load, so
    // the ?debugLifecycle=1 overlay always names what happened -- or the
    // precise reason nothing did. Gated on !shouldRelease: a terminal
    // pagehide is a dying page -- releasing (below) is the only correct
    // move, never a fresh handoff.
    if (LIFECYCLE_PAUSE_EVENTS[eventType] && !ctx.isPlaying && !shouldRelease && currentData && !ctx.isAudio) {
      if (!ctx.isMobile) {
        recordLifecycleEvent('bgAudio:skip', { detail: 'not-mobile' });
      } else if (ctx.inNativePresentation) {
        recordLifecycleEvent('bgAudio:skip', { detail: 'native-presentation' });
      } else if (bgAudioState !== BG_AUDIO_STATES.INLINE_VIDEO) {
        recordLifecycleEvent('bgAudio:skip', { detail: 'state-' + bgAudioState });
      } else {
        // v1.27.2 gate fix (adversarial finding): only visibilitychangeHidden
        // may CONSUME a candidate into a real attempt -- it is the one
        // ordering proven on-device, and a bfcache-bound pagehide
        // (persisted=true, so !shouldRelease) or a 'freeze' must never start
        // audio on a page that is being put away by NAVIGATION rather than
        // by lock/app-switch. The candidate is still zeroed on any of these
        // events (consume-once, fresh or not) so a stale one can't linger.
        var candidateFresh = eventType === 'visibilitychangeHidden'
          && isFreshPrePauseCandidate(prePauseCandidateAt, Date.now(), PRE_PAUSE_CANDIDATE_WINDOW_MS);
        prePauseCandidateAt = 0; // consume-once, fresh or not
        if (candidateFresh) {
          // attemptBackgroundAudioHandoff records its own 'bgAudio:handoff'
          // or 'bgAudio:skip' (setting/status/state reason) line -- the
          // one-line-per-event invariant holds on both outcomes.
          attemptBackgroundAudioHandoff('candidate');
        } else {
          recordLifecycleEvent('bgAudio:skip', { detail: 'not-playing-no-candidate' });
        }
      }
    }
    // FIX B (player-hardening round): decouple SAVE from PAUSE. A video kept
    // playing here specifically because it's in native fullscreen/PiP
    // (`ctx.inNativePresentation` -- see the guard `shouldPauseForLifecycleEvent`
    // consults) still needs its position CHECKPOINTED on backgrounding, not
    // left to the 4s progress-save interval alone -- that interval can be
    // throttled/suspended once the app is actually backgrounded, so a
    // hard-kill mid-background-play would otherwise lose the whole
    // background span. This does NOT call `mediaPlayer.pause()` -- playback
    // keeps going, exactly as intended -- only a checkpoint save. Every other
    // path that reaches this `else if` unpaused is unaffected: audio never
    // sets `inNativePresentation` (no native fullscreen/PiP surface for
    // audio), so it adds no new save here; inline (non-fullscreen) video
    // already took the pause+save branch above.
    if (ctx.inNativePresentation && ctx.isPlaying) {
      saveProgressToServer(currentAbsTime(), { keepalive: true });
      if (shouldRelease) releaseAudioSession(); // PART A: a terminal pagehide releases even a sustained native-presentation session
      return;
    }
    // PART A (this round): everything that reaches here was exempt from BOTH
    // branches above -- a playing AUDIO track (kept exempt by design, see
    // `shouldPauseForLifecycleEvent`'s `ctx.isAudio` guard), or simply
    // nothing currently playing. A genuine terminal pagehide still needs its
    // session released even here (that's exactly the force-quit-leaves-
    // audio-playing bug this fixes) -- checkpoint the position first (so
    // nothing is lost), then release.
    if (shouldRelease) {
      checkpointProgress();
      releaseAudioSession();
    }
  }

  // ---- PART B (this round): gated on-screen lifecycle-event debug log -------
  //
  // The owner has no way to see the JS console on an iOS PWA, and a
  // force-quit may fire NO event at all on some iOS versions -- so lifecycle
  // events are recorded to `localStorage` (survives a hard kill, unlike an
  // in-memory log) as they happen, and rendered on the NEXT open. Purely
  // observational: this never alters any pause/release decision above, and
  // is a complete no-op (zero recording, zero DOM) unless explicitly enabled
  // -- `localStorage['ft-debug-lifecycle'] === '1'`, toggled by visiting
  // `?debugLifecycle=1` (or `=0` to turn back off) once. See
  // `isDebugLifecycleEnabled`/`recordLifecycleEvent`/`renderLifecycleOverlay`.
  var DEBUG_LIFECYCLE_STORAGE_KEY = 'ft-debug-lifecycle';
  var LIFECYCLE_LOG_STORAGE_KEY = 'ft-lifecycle-log';
  // v1.27.1 (background-audio diagnostics): bumped 20 -> 30. The new
  // 'bgAudio:*' events (skip/handoff/ok/fail/prime/arm/swapback) can add
  // several entries per single background/foreground cycle on top of the
  // pre-existing lifecycle events -- 30 keeps a full handoff attempt (arm ..
  // skip-or-handoff .. ok-or-fail .. swapback) visible alongside a little
  // surrounding context without the overlay scrolling out of what fits in
  // its own 35vh max-height (see ensureLifecycleOverlayEl).
  // v1.362.2 (D5, D6): 30 -> 1000. The log is now recorded in the background and EXPORTED from Settings >
  // Troubleshooting (setup.js, docs/references/log-collection-pattern.md), not read off a 35vh panel, so
  // it keeps a whole session; at the cap the stored JSON stays well under 1 MB (measured in the plan, section 6).
  var LIFECYCLE_LOG_CAP = 1000;
  // v1.362.2 (D6): the on-screen panel is OPT-IN, its own switch (Settings > Troubleshooting > "Show the
  // log on screen"); the log records with it off. Read the same way as the log's own flag.
  var DEBUG_LIFECYCLE_OVERLAY_STORAGE_KEY = 'ft-debug-lifecycle-overlay';

  function isDebugLifecycleEnabled() {
    try { return localStorage.getItem(DEBUG_LIFECYCLE_STORAGE_KEY) === '1'; } catch (_) { return false; }
  }
  function isLifecycleOverlayEnabled() {
    try { return localStorage.getItem(DEBUG_LIFECYCLE_OVERLAY_STORAGE_KEY) === '1'; } catch (_) { return false; }
  }

  // Wired ONCE, at parse time: lets the owner enable/disable the debug log
  // by visiting `<app>/?debugLifecycle=1` (or `=0`) a single time -- the flag
  // then persists in `localStorage` across every later visit/relaunch.
  function initDebugLifecycleFlag() {
    try {
      var params = new URLSearchParams(window.location.search);
      if (!params.has('debugLifecycle')) return;
      if (params.get('debugLifecycle') === '1') localStorage.setItem(DEBUG_LIFECYCLE_STORAGE_KEY, '1');
      else if (params.get('debugLifecycle') === '0') localStorage.removeItem(DEBUG_LIFECYCLE_STORAGE_KEY);
    } catch (_) { /* localStorage/URLSearchParams unavailable -- no-op */ }
  }

  // Appends one entry to the capped ring buffer. `extraCtx.persisted` is only
  // ever meaningfully set by the `pagehide` listener (mirrors
  // `handleBackgroundLifecycle`'s own ctx -- see above); every other listener
  // passes `{}`, recorded as `persisted: null` (not applicable to that event).
  // `extraCtx.detail` (v1.27.1, background-audio diagnostics) is an OPTIONAL
  // short human-readable string -- e.g. a skip reason or a position/error
  // summary -- attached by the 'bgAudio:*' call sites below; every
  // pre-existing caller omits it, recorded as `detail: null`.
  function recordLifecycleEvent(type, extraCtx) {
    if (bgTimingCur) bgTimingTap(type, extraCtx); // lock-audio phase 1: an in-memory mark, only while a timing record is open
    if (!isDebugLifecycleEnabled()) return; // PART B is a complete no-op unless the flag is on
    try {
      var raw = localStorage.getItem(LIFECYCLE_LOG_STORAGE_KEY);
      var log;
      // Corrupt-log self-heal (two-reviewer gate finding F2, v1.27.1
      // post-release): the PARSE alone is wrapped in its OWN try/catch,
      // mirroring `renderLifecycleOverlay`'s own identical guard below --
      // previously a corrupt/non-JSON `raw` value (hand-edited devtools,
      // a partial write from a prior crash, etc.) threw INSIDE the single
      // outer try, which skipped `localStorage.setItem` below entirely and
      // left recording PERMANENTLY dead for the rest of the session (every
      // future call hit the exact same throw on the exact same corrupt
      // value), even though the overlay kept rendering "(no lifecycle
      // events recorded yet)" as if nothing were wrong. Catching JUST the
      // parse and resetting to an empty array lets THIS call's own
      // `localStorage.setItem` (below) overwrite the corruption immediately
      // -- a single self-heal, not a recurring failure.
      try {
        log = raw ? JSON.parse(raw) : [];
      } catch (_) {
        log = [];
      }
      if (!Array.isArray(log)) log = [];
      // F6 (two-reviewer gate, v1.27.0): reads `activeMediaElement()` (the
      // hidden `bgAudioEl` while BACKGROUND_AUDIO, `mediaPlayer` otherwise)
      // rather than a hardcoded `mediaPlayer` -- `mediaPlayer` itself is
      // DELIBERATELY paused during a background-audio handoff (see
      // `attemptBackgroundAudioHandoff`), so a hardcoded read here would
      // always report `playing: false` during BACKGROUND_AUDIO even while
      // audio is genuinely still playing, making the `?debugLifecycle=1`
      // overlay lie during exactly the scenario it exists to verify.
      var activeEl = activeMediaElement();
      log.push({
        type: type,
        detail: extraCtx && 'detail' in extraCtx ? extraCtx.detail : null,
        persisted: extraCtx && 'persisted' in extraCtx ? extraCtx.persisted : null,
        vis: document.visibilityState,
        playing: !!(activeEl && !activeEl.paused),
        t: Date.now(),
      });
      if (log.length > LIFECYCLE_LOG_CAP) log = log.slice(log.length - LIFECYCLE_LOG_CAP);
      localStorage.setItem(LIFECYCLE_LOG_STORAGE_KEY, JSON.stringify(log));
      renderLifecycleOverlay(); // keep an already-visible overlay live-updated
    } catch (_) { /* localStorage unavailable/full -- best-effort only, never throws */ }
  }

  // v1.131 (CarPlay pause diagnostics): the per-pause provenance record -
  // WHICH element paused, how long since the last in-page gesture (a system
  // pause has none adjacent; a user tap does), whether this file's own
  // lifecycle machinery suppressed the handoff trigger for it, whether it
  // was an 'ended' pause, and the background-audio state at that moment.
  // Gated on the debug flag BEFORE any context read (the flag check itself is
  // the same try/catch'd localStorage read every pre-existing lifecycle
  // listener already pays per event). PASSIVE observer only - this must never
  // mutate playback state.
  function recordDiagnosticPauseEvent(elName) {
    if (!isDebugLifecycleEnabled()) return;
    var el = elName === 'bgAudio' ? bgAudioEl : mediaPlayer;
    recordLifecycleEvent('media:pause', {
      detail: formatPauseProvenance({
        el: elName,
        gestureAgeMs: lastUserGestureAt ? (Date.now() - lastUserGestureAt) : null,
        suppressed: suppressPauseHandoff,
        ended: !!(el && el.ended),
        state: bgAudioState,
      }) + ' ' + playViaDetail(elName),
    });
  }

  // v1.362.2 (D5): WHERE a play or pause came from. A source that starts or stops playback stamps
  // { via, at } just before it acts (notePlayVia); the next media:play / media:pause line reads the stamp
  // if it is under PLAY_VIA_FRESH_MS old (else via=other) and consumes it. `g` = ms since the last lift
  // (touchend) or click on the player: a picture tap plays ~350 ms after its lift (the double-tap
  // window, outside the gesture), the bar's button inside its click (H1). Flag off: nothing is stamped.
  var PLAY_VIA_FRESH_MS = 1500;
  var lastPlayVia = null;
  var lastPlayerLiftAt = 0;
  // `el` = the element the source acts on ('video' unless named): the line of ANOTHER element (the
  // background-audio prime's own play, fired first inside the bar's click) never takes the stamp (gate r1, qa).
  function notePlayVia(via, el) {
    if (!isDebugLifecycleEnabled()) return;
    lastPlayVia = { via: via || 'other', at: Date.now(), el: el || 'video' };
  }
  function notePlayerLift() {
    if (isDebugLifecycleEnabled()) lastPlayerLiftAt = Date.now();
  }
  function playViaDetail(elName) {
    var now = Date.now();
    var mine = !!(lastPlayVia && lastPlayVia.el === (elName || 'video'));
    var via = (mine && now - lastPlayVia.at < PLAY_VIA_FRESH_MS) ? lastPlayVia.via : 'other';
    if (mine) lastPlayVia = null;
    return 'via=' + via + ' g=' + (lastPlayerLiftAt ? now - lastPlayerLiftAt : '-');
  }
  // The media:play line's detail; the via read happens only while the flag is on.
  function mediaPlayDetail(elName) {
    return 'el=' + elName + (isDebugLifecycleEnabled() ? ' ' + playViaDetail(elName) : '');
  }

  // v1.336 (D1 instrument): the runtime half of formatVideoStateDetail. Gated on the
  // debug flag BEFORE any read, and it changes nothing on the page: property reads
  // plus getVideoPlaybackQuality(). On iOS that call starts the GPU process polling
  // the video LAYER's metrics on a background queue (every page that calls the API
  // does); it adds no video output. Never requestVideoFrameCallback or a canvas read
  // of the video - in WebKit both attach a video output to the player, the shape of
  // the v1.312 ambient blackout, so the instrument could cause the black it measures.
  function readVideoState() {
    var v = mediaPlayer;
    var q = null;
    try { q = (v && typeof v.getVideoPlaybackQuality === 'function') ? v.getVideoPlaybackQuality() : null; } catch (_) { q = null; }
    var root = (typeof document !== 'undefined') ? document.documentElement : null;
    return {
      rs: v ? v.readyState : null,
      ns: v ? v.networkState : null,
      paused: !!(v && v.paused),
      vw: v ? v.videoWidth : null,
      vh: v ? v.videoHeight : null,
      t: v ? v.currentTime : null,
      frames: q ? q.totalVideoFrames : null,
      dropped: q ? q.droppedVideoFrames : null,
      composited: q ? q.displayCompositedVideoFrames : null,
      decoded: v ? v.webkitDecodedFrameCount : null,
      pm: v && typeof v.webkitPresentationMode === 'string' ? v.webkitPresentationMode : null,
      act: activeMediaElement() === bgAudioEl && bgAudioEl ? 'bgAudio' : 'video',
      bg: bgAudioState,
      bgp: bgAudioEl ? !!bgAudioEl.paused : null,
      muted: !!(v && v.muted),
      vol: v ? v.volume : null,
      fs: !!(host && host.classList.contains('css-fullscreen')),
      ah: !!(host && host.classList.contains('controls-autohidden')),
      amb: !!(root && root.hasAttribute('data-ambient-on')),
      lock: !!(document.body && document.body.style.position === 'fixed'),
      ld: loadGeneration,
      err: v && v.error ? v.error.code : null,
    };
  }
  // One pending check at a time: after a 'playing', one reading a second for six
  // seconds, then ONE log line - the last reading, what moved since the 'playing'
  // (delta) and the layer frame count at each second (the series). Six seconds spans
  // at least two refreshes of iOS's ~2s cached counters, so a healthy resume climbs
  // and a starved one stays flat - the "is the picture advancing" answer for the
  // resume that went black. A newer 'playing' restarts it; a newer load or the flag
  // going off drops it.
  var VIDEO_CHECK_SAMPLES = 6;
  var VIDEO_CHECK_EVERY_MS = 1000;
  var videoStateCheckTimer = null;
  // v1.376.0 (W5): the strip under the FULL player's bar, as the device lays it out (formatPlayerStripDetail
  // says why). Recorded on the mount, each 'playing' and 'pause', and with the six-second video:check (the
  // glow has faded in by then). Flag off, or not FULL: nothing is read.
  function recordPlayerStrip(reason) {
    if (!isDebugLifecycleEnabled() || !host || state !== STATE_FULL) return;
    try {
      var rect = function (el) { if (!el) return null; var r = el.getBoundingClientRect(); return { t: r.top, b: r.bottom }; };
      var stage = host.closest ? host.closest('.watch-player-stage') : null;
      var after = stage ? stage.nextElementSibling : null;
      var glow = document.getElementById('ambient-glow');
      var amb = !!(glow && !glow.hidden && glow.classList.contains('is-on'));
      var root = document.documentElement;
      recordLifecycleEvent('player:strip', { detail: reason + ' ' + formatPlayerStripDetail({
        dpr: window.devicePixelRatio, vw: window.innerWidth,
        mode: root.getAttribute('data-mode'), era: root.getAttribute('data-theme'),
        ctl: host.classList.contains('native-controls') ? 'native' : 'custom', amb: amb,
        vid: rect(mediaPlayer), bar: rect(host.querySelector('.player-controls')), wrap: rect(host), stage: rect(stage),
        next: after ? after.getBoundingClientRect().top : null, glow: amb ? glow.getBoundingClientRect().bottom : null,
      }) });
    } catch (_) { /* a measurement must never break playback */ }
  }

  function recordVideoState(evName) {
    if (!isDebugLifecycleEnabled() || !mediaPlayer) return;
    var s = readVideoState();
    // v1.362.3 (I1.2): a pause line says how far the frame count and the clock moved since its run began.
    if (evName === 'pause' && frozenRunStartState && frozenRunStartState.ld === s.ld) s.delta = videoStateDelta(frozenRunStartState, s);
    recordLifecycleEvent('video:' + evName, { detail: formatVideoStateDetail(s) });
    if (evName === 'playing' || evName === 'pause') recordPlayerStrip(evName);
    // A new source starts its own count: its emptied / loadstart reading (0) is the new baseline, never a drop.
    if (evName === 'emptied' || evName === 'loadstart') lastFrameCount = null;
    else noteFrameCount(s);
    // v1.362.2 (D5) / v1.362.3 (I1.1): 'playing' starts a run of the frozen-picture series; a pause ends the
    // run but keeps the series (short pause/play rounds add up); what ends the item clears it.
    if (evName === 'playing') startFrozenSampler(s);
    else if (evName === 'pause') pauseFrozenSampler(s);
    else if (evName === 'emptied' || evName === 'loadstart') stopFrozenSampler();
    if (evName !== 'playing') return;
    if (videoStateCheckTimer) clearTimeout(videoStateCheckTimer);
    var samples = [];
    var tick = function () {
      videoStateCheckTimer = null;
      if (!isDebugLifecycleEnabled() || !mediaPlayer || loadGeneration !== s.ld) return;
      var n = readVideoState();
      samples.push(n.frames);
      if (samples.length < VIDEO_CHECK_SAMPLES) {
        videoStateCheckTimer = setTimeout(tick, VIDEO_CHECK_EVERY_MS);
        return;
      }
      n.delta = videoStateDelta(s, n);
      n.series = formatFrameSeries(s.frames, samples);
      recordLifecycleEvent('video:check', { detail: formatVideoStateDetail(n) });
      recordPlayerStrip('check');
    };
    videoStateCheckTimer = setTimeout(tick, VIDEO_CHECK_EVERY_MS);
  }

  // v1.362.2 (D5): video:frozen / video:thawed. While the flag is on, the page visible, the video (not an
  // audio item, not the background sidecar) the active element and playing, one reading a second of
  // { wall, t, f, run }; frozenPictureDecision says when the layer's frame count stood still while the clock
  // ran. ONE line at the onset (with the last 6 counts), ONE when the count moves again. v1.362.3 (I1.1):
  // each play is a RUN (a reading at its 'playing', one a second, one at its pause); a pause stops the timer
  // but KEEPS the series, so short pause/play rounds add up (Dean's ~1.3 s rounds never reached 3 s); the
  // decision counts only steps inside one run, so a pause cannot fake a freeze. Reads only: the same
  // property reads and getVideoPlaybackQuality() as readVideoState, never a write to the media. At most
  // one timer. Cleared on ended, emptied, a new load, a hide, a dock or close (resetTransientPlaybackUi) and
  // when the flag goes off. Flag off: never started, so no timer exists.
  var FROZEN_SAMPLE_EVERY_MS = 1000;
  var FROZEN_SAMPLES_KEPT = 12;
  var frozenSampleTimer = null;
  var frozenSamples = [];
  var frozenLogged = false;
  var frozenRun = 0;
  var frozenRunStartState = null;
  // `activeMediaElement() === mediaPlayer` and `visible` are belts: the background sidecar only plays with the
  // video paused, and a hide stops the sampler through resetTransientPlaybackUi; a `playing` that arrives
  // while hidden is refused by the visible check (bound in player-black-picture-log.test.js).
  function frozenSamplerEligible() {
    return isDebugLifecycleEnabled() && !!mediaPlayer && document.visibilityState === 'visible' &&
      activeMediaElement() === mediaPlayer && !(host && host.classList.contains('audio-mode')) &&
      !mediaPlayer.paused && !mediaPlayer.ended;
  }
  function pushFrozenSample(s) {
    frozenSamples.push({ wall: Date.now(), t: s.t, f: s.frames, run: frozenRun });
    if (frozenSamples.length > FROZEN_SAMPLES_KEPT) frozenSamples.shift();
    var n = frozenSamples.length;
    if (!frozenLogged && frozenPictureDecision(frozenSamples)) {
      frozenLogged = true;
      s.series = frozenSamples.slice(-6).map(function (x) { return (typeof x.f === 'number' && isFinite(x.f)) ? String(x.f) : '-'; }).join(',');
      recordLifecycleEvent('video:frozen', { detail: formatVideoStateDetail(s) });
    } else if (frozenLogged && n >= 2 && frozenSamples[n - 1].f !== frozenSamples[n - 2].f) {
      frozenLogged = false;
      recordLifecycleEvent('video:thawed', { detail: formatVideoStateDetail(s) });
    }
  }
  // `s` = the 'playing' reading when the caller has one; a resume on a visible return or an expand reads afresh.
  function startFrozenSampler(s) {
    if (frozenSampleTimer || !frozenSamplerEligible()) return;
    frozenRun += 1;
    var r = s || readVideoState();
    if (!s) noteFrameCount(r);
    // The pause line's +f / +t count from the RUN's first reading (gate r1: a mid-run waiting -> playing, which
    // Chromium fires at every seek, no longer moves it; a run started by an expand or a return has one too).
    frozenRunStartState = r;
    pushFrozenSample(r);
    frozenSampleTimer = setTimeout(frozenSampleTick, FROZEN_SAMPLE_EVERY_MS);
  }
  // A pause ends the run with its own reading and keeps the series (only a live run takes one).
  function pauseFrozenSampler(s) {
    if (!frozenSampleTimer) return;
    clearTimeout(frozenSampleTimer);
    frozenSampleTimer = null;
    pushFrozenSample(s);
  }
  function stopFrozenSampler() {
    if (frozenSampleTimer) clearTimeout(frozenSampleTimer);
    frozenSampleTimer = null;
    frozenSamples = [];
    frozenLogged = false;
    frozenRunStartState = null;
  }
  function frozenSampleTick() {
    frozenSampleTimer = null;
    if (!frozenSamplerEligible()) { stopFrozenSampler(); return; }
    var s = readVideoState();
    noteFrameCount(s);
    pushFrozenSample(s);
    frozenSampleTimer = setTimeout(frozenSampleTick, FROZEN_SAMPLE_EVERY_MS);
  }

  // v1.362.3 (I1.3): the layer's frame count only climbs while its layer lives; a LOWER reading in the same
  // load means the layer restarted (Dean's log: 208 -> 102 right after a 2x hold, then the picture went
  // black). One line per drop, with both counts, the clock and the rate. Reads only; called with readings
  // already taken (flag on).
  var lastFrameCount = null;
  var lastFrameLd = null;
  function noteFrameCount(s) {
    if (!s) return;
    if (s.ld !== lastFrameLd) { lastFrameLd = s.ld; lastFrameCount = null; }
    if (typeof s.frames !== 'number' || !isFinite(s.frames)) return;
    if (lastFrameCount !== null && s.frames < lastFrameCount) {
      recordLifecycleEvent('video:fcount-reset', { detail: 'f=' + lastFrameCount + '->' + s.frames + ' t=' + (typeof s.t === 'number' && isFinite(s.t) ? s.t.toFixed(1) : '-') + ' rate=' + (mediaPlayer ? mediaPlayer.playbackRate : '-') });
    }
    lastFrameCount = s.frames;
  }

  // ---- Lock-to-audio phase 1 (MEASURE): the timing log's runtime half ---------
  // A PASSIVE observer of the v1.27 / v1.35 / v1.121 / v1.161 handoff (see the
  // pure half, bgTimingMetrics, for the record's meaning). Every hook only READS
  // element state into the in-memory open record (bgTimingCur) - none touches
  // playback, none awaits - and each is a single null check while no record is
  // open. Opening one costs, on a MOBILE form factor only, one localStorage READ
  // (the toggle) at a hide event or a video pause of a loaded video, the same
  // kind of read recordLifecycleEvent already pays there. Nothing on the
  // handoff's own synchronous path WRITES storage (gate r1 W1): the hide hook,
  // the decision hook and the tap only queue a per-record microtask
  // (bgTimingPersistSoon) - including the close of a previous record on a
  // re-hide - and a microtask runs only after the whole hide handler, so after
  // the sidecar's play(). Later writes land in later events (play() settling,
  // the first advance, the return), so an app iOS kills in the background keeps
  // what was last written.
  var bgTimingCur = null;          // the open record, or null
  var bgTimingLastPause = null;    // the latest video pause while no record was open
  var bgTimingReturnTimer = null;
  var BG_TIMING_PAUSE_LOOKBACK_MS = 3000; // a video pause this recent belongs to the hide that follows (iOS pauses FIRST)
  var BG_TIMING_RETURN_SETTLE_MS = 5000;  // stop waiting for the video to move after a return
  var BG_TIMING_EVENT_CAP = 24;

  function isBgTimingEnabled() {
    try { return localStorage.getItem(BG_TIMING_ENABLED_STORAGE_KEY) === '1'; } catch (_) { return false; }
  }
  function bgTimingClock() {
    try {
      if (typeof performance !== 'undefined' && performance && typeof performance.now === 'function') return performance.now();
    } catch (_) { /* fall through to the wall clock */ }
    return Date.now();
  }
  function bgTimingRel(rec) { return Math.round((bgTimingClock() - rec.p0) * 10) / 10; }
  function bgTimingPos(el) {
    var t = el ? el.currentTime : NaN;
    return (typeof t === 'number' && isFinite(t)) ? Math.round(t * 100) / 100 : null;
  }
  function bgTimingEvent(rec, label) {
    if (rec.ev.length < BG_TIMING_EVENT_CAP) rec.ev.push([label, bgTimingRel(rec)]);
  }
  function bgTimingDisplayMode() {
    try {
      if (navigator.standalone === true) return 'pwa';
      if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) return 'pwa';
    } catch (_) { /* unknown -> browser */ }
    return 'browser';
  }
  function bgTimingOs() {
    var m = /OS (\d+(?:_\d+)*)/.exec((navigator && navigator.userAgent) || '');
    return m ? 'iOS ' + m[1].replace(/_/g, '.') : String((navigator && navigator.platform) || '');
  }
  function bgTimingBuffered(el, t) {
    try {
      var b = el.buffered;
      if (!b || typeof b.length !== 'number') return null;
      for (var i = 0; i < b.length; i++) { if (t >= b.start(i) && t <= b.end(i)) return true; }
      return false;
    } catch (_) { return null; }
  }
  function bgTimingJson(key, value) { return (key === 'p0' || key === 'wq') ? undefined : value; } // runtime-only fields never reach storage

  function bgTimingPersist(rec) {
    if (!isBgTimingEnabled()) return; // switched off mid-cycle: collection stops with it
    try {
      if (rec.settings && rec.settings.keepAlive === undefined) rec.settings.keepAlive = isBgKeepAliveEnabled();
      rec.m = bgTimingMetrics(rec);
      var log;
      try { log = JSON.parse(localStorage.getItem(BG_TIMING_LOG_STORAGE_KEY) || '[]'); } catch (_) { log = []; }
      localStorage.setItem(BG_TIMING_LOG_STORAGE_KEY, JSON.stringify(appendBgTimingRecord(log, rec, BG_TIMING_LOG_CAP), bgTimingJson));
    } catch (_) { /* storage full/disabled - measurement is best-effort */ }
  }
  // One queued write PER RECORD (the `wq` flag lives on the record, never in
  // storage): a re-hide queues the OLD record's close and the NEW record's first
  // write in the same tick, and a shared flag would drop the second (gate r1 W1).
  function bgTimingPersistSoon(rec) {
    if (rec.wq) return;
    rec.wq = true;
    Promise.resolve().then(function () { rec.wq = false; bgTimingPersist(rec); });
  }
  // `soon`: on the handoff's own path (a re-hide) the close is a microtask, never
  // a synchronous write ahead of the sidecar's play().
  function bgTimingFinalize(rec, soon) {
    if (!rec || rec.done) return;
    rec.done = true;
    if (bgTimingReturnTimer) { clearTimeout(bgTimingReturnTimer); bgTimingReturnTimer = null; }
    if (bgTimingCur === rec) bgTimingCur = null;
    if (soon) bgTimingPersistSoon(rec); else bgTimingPersist(rec);
  }

  // A hide event arrived (called first thing in handleBackgroundLifecycle).
  // Opens a record for a playing - or just system-paused - mobile VIDEO; a
  // later hide event of the same cycle (pagehide/freeze after the
  // visibilitychange) is only noted.
  function bgTimingOnHidden(eventType) {
    var rec = bgTimingCur;
    // A returned (or other-media) record closes here, its write QUEUED: this
    // runs ahead of the handoff below, which must reach play() write-free.
    if (rec && (rec.ret || rec.media !== currentId)) { bgTimingFinalize(rec, true); rec = null; }
    if (rec) { bgTimingEvent(rec, eventType); return; }
    if (!mediaPlayer || !currentData || currentData.type === 'audio') return;
    if (!isMobileFormFactor() || !isBgTimingEnabled()) return; // mobile first: desktop never even reads the toggle
    var now = bgTimingClock();
    var lastPause = bgTimingLastPause;
    bgTimingLastPause = null;
    var recentPause = (lastPause && lastPause.media === currentId && now - lastPause.at <= BG_TIMING_PAUSE_LOOKBACK_MS) ? lastPause : null;
    var playing = !mediaPlayer.paused;
    if (!playing && !recentPause) return; // nothing was playing: nothing to measure
    var wall = Date.now();
    bgTimingCur = {
      v: 1,
      id: String(wall),
      t: wall,
      p0: now,
      media: currentId,
      type: currentData.type || null,
      mode: currentData.resumeMode || null,
      display: bgTimingDisplayMode(),
      os: bgTimingOs(),
      settings: {
        bgAudio: bgAudioSettingCached,
        instant: bgAudioSyncPositionCached,
        preExtract: preExtractAudioCached,
        status: bgAudioStatusKnown,
      },
      first: eventType,
      ev: [[eventType, 0]],
      playingAtHide: playing,
      videoPos: bgTimingPos(mediaPlayer),
      pause: recentPause ? Math.round((recentPause.at - now) * 10) / 10 : null,
      pausePos: recentPause ? recentPause.pos : null,
      decision: null,
    };
  }

  // The video's own 'pause' event: a mark on the open record, or (none open)
  // a stamp the NEXT hide can claim - iOS system-pauses before the page hides.
  function bgTimingOnVideoPause() {
    var rec = bgTimingCur;
    if (rec && !rec.ret && rec.media === currentId) {
      if (rec.pause === null) { rec.pause = bgTimingRel(rec); rec.pausePos = bgTimingPos(mediaPlayer); }
      bgTimingEvent(rec, 'video:pause');
      return;
    }
    if (!mediaPlayer || !currentData || currentData.type === 'audio') return;
    if (!isMobileFormFactor() || !isBgTimingEnabled()) return;
    bgTimingLastPause = { at: bgTimingClock(), pos: bgTimingPos(mediaPlayer), media: currentId };
  }

  // recordLifecycleEvent's tap: every 'bgAudio:*' / 'msAction:*' line during
  // an open cycle becomes a timed event, and the FIRST 'bgAudio:skip' is the
  // decision (every skip path already emits exactly one - the v1.27.2
  // one-line-per-event invariant - so no skip site needs its own hook).
  function bgTimingTap(type, extraCtx) {
    var rec = bgTimingCur;
    if (!rec || rec.done || typeof type !== 'string') return;
    if (type.indexOf('bgAudio:') !== 0 && type.indexOf('msAction:') !== 0) return;
    var detail = (extraCtx && typeof extraCtx.detail === 'string') ? extraCtx.detail : '';
    bgTimingEvent(rec, detail ? type + ' ' + detail.slice(0, 60) : type);
    // `!rec.ret` is defense in depth (gate r1 S7): a skip only comes from a hide,
    // and a hide closes a returned record first.
    if (type === 'bgAudio:skip' && !rec.decision && !rec.ret) {
      rec.decision = { eligible: false, reason: detail || 'unknown', at: bgTimingRel(rec) };
      bgTimingPersistSoon(rec);
    }
  }

  // attemptBackgroundAudioHandoff, eligible branch, BEFORE it arms/seeks/plays:
  // what the sidecar looked like at the decision. Returns the record (the
  // handoff keeps it for its later marks) or null when none is open.
  function bgTimingBeforeHandoff(trigger, resumeTime) {
    var rec = bgTimingCur;
    if (!rec || rec.ret || rec.done || rec.media !== currentId || !bgAudioEl) return null;
    var src = bgAudioEl.getAttribute('src') || '';
    // Per-ATTEMPT marks (gate r1 W2 / qa W3): a second handoff inside one record
    // (the 'pause-hidden' recovery after a NotAllowedError, say) starts its marks
    // afresh, so the outcome and the spans describe the attempt that decided the
    // cycle; `attempts` and `firstErr` keep the history visible. The spans still
    // run from the first hide - the readout shows the attempt count beside them.
    rec.attempts = (rec.attempts || 0) + 1;
    if (rec.attempts > 1) {
      if (rec.err && !rec.firstErr) rec.firstErr = rec.err;
      ['err', 'playRejected', 'playResolved', 'playing', 'startPos', 'advance', 'advancePos', 'pauseCall', 'playCall', 'superseded']
        .forEach(function (k) { delete rec[k]; });
    }
    rec.decision = { eligible: true, trigger: trigger || 'visibility', at: bgTimingRel(rec) };
    rec.resumeTime = bgTimingNum(resumeTime) !== null ? Math.round(resumeTime * 100) / 100 : null;
    rec.sidecar = {
      armed: !!src && src !== SILENT_PRIME_SRC, // pre-armed with the real track before this handoff
      buffered: bgTimingBuffered(bgAudioEl, resumeTime), // the handoff's seek target already buffered
      readyState: bgAudioEl.readyState,
      networkState: bgAudioEl.networkState,
      preload: bgAudioEl.preload || null,
      pos: bgTimingPos(bgAudioEl), // where the (pre-synced?) sidecar sat before the seek
      primed: bgAudioGesturePrimed,
    };
    return rec;
  }

  // The handoff's play() settled. Marks only for the CURRENT attempt of a still
  // open record, and only while that attempt is still the live handoff (gate r1
  // W2): our own return / teardown releasing a still-pending sidecar rejects its
  // play() with AbortError - that is "the audio never started before you came
  // back", kept as `superseded` so the outcome stays 'pending', never a failure.
  // The attempt-number check is defense in depth (r1 mutant R7 survives by
  // design): a second attempt needs INLINE_VIDEO, which the first reaches only
  // by settling, by a return (which ends attempts in this record), or by a
  // teardown whose pause rejects the first before a later hide can start another.
  function bgTimingOnPlaySettled(rec, attempt, err, live) {
    if (!rec || rec.done || rec.attempts !== attempt) return;
    if (!live) {
      rec.superseded = { at: bgTimingRel(rec), by: err ? ((err && err.name) || 'Error') : 'resolved' };
      return;
    }
    if (err) {
      rec.playRejected = bgTimingRel(rec);
      rec.err = (err && err.name) || 'Error';
      bgTimingPersistSoon(rec);
      return;
    }
    rec.playResolved = bgTimingRel(rec);
  }
  // `activeMediaElement() === bgAudioEl` below is defense in depth (mutant M18
  // survives by design): playCall exists only once a handoff ran, and a return
  // sets `ret` before the state leaves HANDING_OFF / BACKGROUND_AUDIO.
  function bgTimingSidecarRec() {
    var rec = bgTimingCur;
    return (rec && !rec.ret && !rec.done && rec.playCall != null && rec.media === currentId && activeMediaElement() === bgAudioEl) ? rec : null;
  }
  function bgTimingOnSidecarPlaying() {
    var rec = bgTimingSidecarRec();
    if (!rec || rec.playing != null) return;
    rec.playing = bgTimingRel(rec);
    rec.startPos = bgTimingPos(bgAudioEl);
  }
  function bgTimingOnSidecarTime() {
    var rec = bgTimingSidecarRec();
    if (!rec || rec.advance != null) return;
    if (rec.playing == null && rec.playResolved == null) return; // the handoff's own seek fires timeupdate too
    var now = bgTimingPos(bgAudioEl);
    var base = rec.startPos != null ? rec.startPos : rec.resumeTime;
    if (now === null || base == null || now <= base + 0.01) return;
    rec.advance = bgTimingRel(rec);
    rec.advancePos = now;
    bgTimingPersist(rec);
  }

  // Visible again (the visibilitychange-visible listener, BEFORE the swap-back
  // runs): the state the return starts from. 'resume' waits for the video to
  // move (or BG_TIMING_RETURN_SETTLE_MS); 'stay-paused' / 'no-swap' close now.
  function bgTimingOnVisible() {
    var rec = bgTimingCur;
    if (!rec || rec.ret || rec.done) return;
    if (rec.media !== currentId) { bgTimingFinalize(rec); return; }
    var swapping = bgAudioState === BG_AUDIO_STATES.BACKGROUND_AUDIO || bgAudioState === BG_AUDIO_STATES.HANDING_OFF;
    var audioPaused = (swapping && bgAudioEl) ? !!bgAudioEl.paused : null;
    rec.ret = {
      visible: bgTimingRel(rec),
      state: bgAudioState,
      videoPaused: mediaPlayer ? !!mediaPlayer.paused : null, // no-swap: was the video left paused, or did it keep playing (native fullscreen / PiP)?
      audioPos: swapping ? bgTimingPos(bgAudioEl) : null,
      audioPaused: audioPaused,
      mode: !swapping ? 'no-swap' : (audioPaused ? 'stay-paused' : 'resume'),
    };
    if (rec.ret.mode === 'resume') {
      bgTimingReturnTimer = setTimeout(function () { bgTimingReturnTimer = null; bgTimingFinalize(rec); }, BG_TIMING_RETURN_SETTLE_MS);
      return;
    }
    Promise.resolve().then(function () { rec.ret.videoPos = bgTimingPos(mediaPlayer); bgTimingFinalize(rec); });
  }
  // handleForegroundSwapBack's video play(): marked, and handed straight back.
  function bgTimingNoteReturnPlay(playPromise) {
    var p = (playPromise && typeof playPromise.then === 'function') ? playPromise : Promise.resolve();
    var rec = bgTimingCur;
    if (rec && rec.ret && !rec.done) {
      rec.ret.videoPlayCall = bgTimingRel(rec);
      p.then(function () {
        if (!rec.done) rec.ret.videoPlayResolved = bgTimingRel(rec);
      }, function (err) {
        if (rec.done) return;
        rec.ret.videoPlayRejected = bgTimingRel(rec);
        rec.ret.err = (err && err.name) || 'Error';
        bgTimingFinalize(rec);
      });
    }
    return p;
  }
  function bgTimingReturnRec() {
    var rec = bgTimingCur;
    return (rec && rec.ret && !rec.done && rec.ret.mode === 'resume') ? rec : null;
  }
  function bgTimingOnVideoPlaying() {
    var rec = bgTimingReturnRec();
    if (!rec || rec.ret.videoPlaying != null) return;
    rec.ret.videoPlaying = bgTimingRel(rec);
    rec.ret.videoStartPos = bgTimingPos(mediaPlayer);
  }
  function bgTimingOnVideoTime() {
    var rec = bgTimingReturnRec();
    if (!rec) return;
    if (rec.media !== currentId) { bgTimingFinalize(rec); return; }
    if (rec.ret.videoPlaying == null && rec.ret.videoPlayResolved == null) return; // the swap-back's own seek fires timeupdate too
    var now = bgTimingPos(mediaPlayer);
    var base = rec.ret.videoStartPos != null ? rec.ret.videoStartPos : rec.ret.audioPos;
    if (now === null || base == null || now <= base + 0.01) return;
    rec.ret.videoAdvance = bgTimingRel(rec);
    rec.ret.videoPos = now;
    bgTimingFinalize(rec);
  }

  // v1.35 T1, extracted v1.136 (the PWA audio-coupling deep dive): declare a
  // PLAYBACK audio session (Safari 16.4+) - tells iOS this app's media
  // should continue in the background and play through the silent switch
  // (Dean-approved since v1.35) - the closest a web app gets to a native
  // audio app's background entitlement. ONE writer, two callers: the video
  // background-audio arm path (v1.35, setting-gated) and - NEW in v1.136 -
  // the plain-AUDIO item path in setupForMedia, which previously NEVER
  // declared it: a music/podcast-only session ran with the default 'auto'
  // session type, a credible suspect for background audio dying when iOS
  // rebalances audio (e.g. a sibling PWA closing). Deliberately ONE-WAY for
  // the page lifetime: reverting live would risk yanking an active session
  // out from under playback.
  // Diagnostics (gate S1, evidence fidelity for the coupling E-tests): the
  // ?debugLifecycle=1 overlay gets ONE `audioSession:declare` line per PAGE
  // LOAD, always - 'type=playback' on the transition, 'already-playback' on
  // the first skipped call - because the capped ring buffer both evicts
  // old lines and persists across loads, so a transition-only record could
  // neither prove nor disprove "the declaration was live during THIS repro".
  // v1.136.1: the audio-path declare experiment's device-local switch. The
  // key MUST match AUDIO_SESSION_DECLARE_KEY in setup.js exactly (the
  // RESUME_THRESHOLD cross-file convention); read LIVE per load. Only the
  // literal '1' the Setup checkbox writes enables - absent/garbage = OFF
  // (an experiment that FAILED its first device test defaults off).
  var AUDIO_SESSION_DECLARE_STORAGE_KEY = 'filetube_audio_session_declare';
  function isAudioSessionDeclareEnabled() {
    try { return localStorage.getItem(AUDIO_SESSION_DECLARE_STORAGE_KEY) === '1'; } catch (_) { return false; }
  }

  // v1.161.3 (Dean) EXPERIMENTAL, default OFF: the background keep-alive. A
  // backgrounded web page is kept alive by iOS essentially only while it is
  // actively producing audio; pausing a video's background audio on a locked
  // phone removes that keep-alive reason, so iOS suspends the process and the
  // next lock-screen/AirPods PLAY has no live handler to resume it (pause works,
  // resume doesn't). This plays an INAUDIBLE looping clip (SILENT_PRIME_SRC)
  // alongside the sidecar and keeps it running THROUGH a pause, so the process
  // stays awake and the resume handler survives. It is a device-tested PROTOTYPE
  // with a real battery cost (the process never sleeps while backgrounded), hence
  // opt-in. Key MUST match BG_KEEPALIVE_KEY in setup.js (the cross-file convention);
  // read LIVE; only the literal '1' enables.
  var BG_KEEPALIVE_STORAGE_KEY = 'filetube_bg_keepalive';
  function isBgKeepAliveEnabled() {
    try { return localStorage.getItem(BG_KEEPALIVE_STORAGE_KEY) === '1'; } catch (_) { return false; }
  }
  // Started on a successful background handoff, kept playing THROUGH a sidecar
  // pause, stopped on foreground return AND on teardown/force-close (a killed app
  // must never leave audio - even silent audio - alive; the v1.25.x force-close
  // law). A strict no-op when the setting is off: the element is never even
  // created, so the default path is byte-unchanged.
  // v1.161.5 (Dean): bound the battery footgun. The keep-alive is worth it for a
  // quick pause->resume, not for a video PAUSED-and-forgotten in the background
  // (which would otherwise loop silently forever, never letting the process sleep).
  // So while the sidecar is PAUSED in the background, arm a timer; if it stays
  // paused this long, stop the keep-alive and let iOS suspend (a resume after that
  // legitimately won't work - if you paused 5+ min, the app sleeping is correct).
  // Cancelled the moment the sidecar resumes (see the bgAudioEl 'play'/'pause'
  // listeners) or the keep-alive is torn down.
  var KEEPALIVE_IDLE_STOP_MS = 5 * 60 * 1000;
  var keepAliveIdleTimer = null;
  function cancelKeepAliveIdleStop() {
    if (keepAliveIdleTimer) { clearTimeout(keepAliveIdleTimer); keepAliveIdleTimer = null; }
  }
  function armKeepAliveIdleStop() {
    cancelKeepAliveIdleStop();
    if (!keepAliveEl) return; // nothing running -> nothing to time out
    keepAliveIdleTimer = setTimeout(function () {
      keepAliveIdleTimer = null;
      recordLifecycleEvent('bgKeepAlive:idle-stop', {});
      stopBgKeepAlive();
    }, KEEPALIVE_IDLE_STOP_MS);
  }
  function startBgKeepAlive() {
    if (!isBgKeepAliveEnabled()) return;
    if (typeof document === 'undefined' || !host) return;
    if (!keepAliveEl) {
      keepAliveEl = document.createElement('audio');
      keepAliveEl.id = 'bg-keepalive';
      keepAliveEl.loop = true;
      keepAliveEl.hidden = true;
      keepAliveEl.style.display = 'none';
      // v1.161.5 (Dean, #2): the silent loop competes with the sidecar for iOS's
      // "now playing" timeline, so the lock-screen scrubber briefly showed the
      // loop's 0->3s counter until a real position re-assert fixed it. Force-push
      // the REAL position (activeMediaElement() = the sidecar, frozen at the pause
      // point or moving with playback) on every keep-alive tick so iOS always
      // shows the video's time, never the loop's.
      keepAliveEl.addEventListener('timeupdate', function () {
        if (activeMediaElement() === bgAudioEl) updatePositionState(true);
      });
      host.appendChild(keepAliveEl);
    }
    keepAliveEl.src = getKeepAliveSilenceSrc(); // v1.161.4: a ~3s silent loop (re-armed; stop strips it)
    keepAliveEl.loop = true;
    try { var p = keepAliveEl.play(); if (p && p.catch) p.catch(function () {}); } catch (_) { /* gesture wall - best effort */ }
    updatePositionState(true); // #2: assert the real position immediately, before iOS reads the loop's
    recordLifecycleEvent('bgKeepAlive:start', {});
  }
  function stopBgKeepAlive() {
    cancelKeepAliveIdleStop(); // v1.161.5: the idle timer never outlives the keep-alive
    if (!keepAliveEl) return;
    try { keepAliveEl.pause(); keepAliveEl.removeAttribute('src'); keepAliveEl.load(); } catch (_) { /* best-effort, page may be unloading */ }
    recordLifecycleEvent('bgKeepAlive:stop', {});
  }

  var audioSessionDeclareLogged = false;
  function declarePlaybackAudioSession() {
    try {
      if (navigator.audioSession && navigator.audioSession.type !== 'playback') {
        navigator.audioSession.type = 'playback';
        audioSessionDeclareLogged = true;
        recordLifecycleEvent('audioSession:declare', { detail: 'type=playback' });
      } else if (navigator.audioSession && !audioSessionDeclareLogged) {
        audioSessionDeclareLogged = true;
        recordLifecycleEvent('audioSession:declare', { detail: 'already-playback' });
      }
    } catch (_) { /* API absent/locked -- fine */ }
  }

  // Small, unobtrusive, fixed-position monospace overlay -- built entirely in
  // JS (never touches any shell's HTML) so every page that loads player.js
  // gets it for free. Only ever created when the debug flag is on.
  function ensureLifecycleOverlayEl() {
    var el = document.getElementById('ft-lifecycle-overlay');
    if (el) return el;
    if (!document.body) return null;
    el = document.createElement('div');
    el.id = 'ft-lifecycle-overlay';
    // A diagnostics surface: its log stays selectable (plan D6's listed opt-in).
    el.className = 'ui-selectable';
    el.style.cssText = [
      'position:fixed', 'left:0', 'right:0', 'bottom:0', 'z-index:999999',
      'max-height:35vh', 'overflow-y:auto', 'background:rgba(0,0,0,0.75)',
      'color:#0f0', 'font:11px/1.4 monospace', 'padding:4px 6px',
      'pointer-events:auto', 'white-space:pre-wrap',
    ].join(';');
    // v1.362.2 (D6): a tap no longer clears it (a stray tap lost the evidence); Settings > Troubleshooting
    // exports and clears the log, and Clear asks first.
    document.body.appendChild(el);
    return el;
  }

  // Renders the ring buffer newest-first. No-op (and never creates the
  // element) unless the debug flag AND (v1.362.2, D6) the on-screen switch are
  // on; with the switch off an existing panel is removed. Called both on
  // initial page load (to surface whatever was recorded right before a
  // force-quit) and after every new recorded event, so it stays live while open.
  function renderLifecycleOverlay() {
    if (!isDebugLifecycleEnabled() || !isLifecycleOverlayEnabled()) {
      var stale = document.getElementById('ft-lifecycle-overlay');
      if (stale && stale.parentNode) stale.parentNode.removeChild(stale);
      return;
    }
    var el = ensureLifecycleOverlayEl();
    if (!el) return;
    var log = [];
    try {
      var raw = localStorage.getItem(LIFECYCLE_LOG_STORAGE_KEY);
      log = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(log)) log = [];
    } catch (_) { log = []; }
    var now = Date.now();
    var lines = log.slice().reverse().map(function (entry) {
      var agoS = Math.max(0, Math.round((now - (entry && entry.t || now)) / 1000));
      // v1.27.1: an optional `detail` string (background-audio diagnostics --
      // e.g. a skip reason, or a position/error summary) rendered right after
      // the type, truncated so one noisy entry (e.g. a long err.message)
      // never blows out the overlay's fixed-height layout.
      // v1.336: a `video:` line is the D1 instrument's reading and every field of it
      // is evidence, so it renders in full (the panel wraps it); v1.362.2 adds the
      // `media:`, `hold:` and `gesture:` lines; every other type keeps the 60-character
      // cut. The panel only; the exported log (Settings) carries every detail uncut.
      var detailCap = (entry && typeof entry.type === 'string' && /^(video|media|hold|gesture):/.test(entry.type)) ? 400 : 60;
      var detailStr = entry && entry.detail ? ' (' + String(entry.detail).slice(0, detailCap) + ')' : '';
      return (entry.type || '?') + detailStr + ' · persisted=' + entry.persisted + ' · vis=' + entry.vis +
        ' · playing=' + entry.playing + ' · ' + agoS + 's ago';
    });
    el.textContent = '[export from Settings]\n' + (lines.length ? lines.join('\n') : '(no lifecycle events recorded yet)');
  }

  initDebugLifecycleFlag();
  if (document.body) renderLifecycleOverlay();
  else document.addEventListener('DOMContentLoaded', renderLifecycleOverlay);

  window.addEventListener('pagehide', function (e) {
    var extraCtx = { persisted: !!(e && e.persisted) };
    recordLifecycleEvent('pagehide', extraCtx);
    handleBackgroundLifecycle('pagehide', extraCtx);
  });
  document.addEventListener('freeze', function () {
    recordLifecycleEvent('freeze', {});
    handleBackgroundLifecycle('freeze');
  });
  document.addEventListener('visibilitychange', function () {
    recordLifecycleEvent('visibilitychange', {});
    if (document.visibilityState === 'hidden') handleBackgroundLifecycle('visibilitychangeHidden');
    // v1.362.2 (D5): a return resumes the sampler (a no-op when the flag is off). A hide stops it through
    // resetGestureLatchesOnBackground -> resetTransientPlaybackUi (r0 mutant W2-M7: a second stop here was masked).
    if (document.visibilityState !== 'hidden') startFrozenSampler();
  });
  // `resume`/`pageshow` never drive a pause/release decision (nothing to do
  // on returning to the foreground beyond the existing Media Session
  // re-assert wired separately above) -- recorded for PART B visibility only.
  document.addEventListener('resume', function () { recordLifecycleEvent('resume', {}); });
  window.addEventListener('pageshow', function () { recordLifecycleEvent('pageshow', {}); });
  // UI pass D7: the viewport events, with sizes (formatViewportDetail) - observational only, and a
  // no-op unless the flag is on. Coalesced to one line per event type per animation frame, so a
  // desktop drag-resize cannot flush the capped log (30 lines until v1.362.2, 1000 since).
  var viewportLogPending = {};
  function logViewport(type) {
    if (!isDebugLifecycleEnabled() || viewportLogPending[type]) return;
    viewportLogPending[type] = true;
    var flush = function () { viewportLogPending[type] = false; recordLifecycleEvent(type, { detail: formatViewportDetail(window) }); };
    if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(flush); else setTimeout(flush, 16);
  }
  window.addEventListener('resize', function () { logViewport('resize'); });
  window.addEventListener('orientationchange', function () { logViewport('orientationchange'); });
  // v1.341.3: scroll lines, only in the second after a rotation (rotationSettleUntil), coalesced
  // like the rest, so ordinary scrolling never floods the capped log.
  window.addEventListener('scroll', function () { if (Date.now() <= rotationSettleUntil) logViewport('scroll'); }, { passive: true });
  if (window.visualViewport && typeof window.visualViewport.addEventListener === 'function') {
    window.visualViewport.addEventListener('resize', function () { logViewport('visualViewport:resize'); });
  }

  // ---- v1.47.4 item 5: gesture-latch safety net on backgrounding ------------
  //
  // Dean: "Sometimes, video input disappears on mobile and requires a force
  // close of the PWA for it to return/behave normally." (Clarified at intake:
  // touch input on the player stops responding.)
  //
  // The hold-to-2x gesture arms `holdTimer` on touchstart and latches
  // `holdActive` in engageHold; both are cleared by touchend/touchcancel (v1.358: a LOCKED
  // hold outlives its finger and is cleared by the pill, a speed pick, dock/close/load or backgrounding).
  // iOS does NOT reliably deliver either when a PWA is backgrounded mid-gesture
  // (and the touchend handler returns early while inNativeControlsMode(), never
  // reaching its release path at all). A latch that outlives the gesture that
  // created it is consistent with "only a force-quit fixes it".
  //
  // `resetTransientPlaybackUi` is the SAME reset dock()/close() already use --
  // reused rather than reimplemented so there is one definition of "put the
  // gesture layer back to rest". It is idempotent and safe to call when nothing
  // is armed (clearTimeout of null, and releaseHold no-ops unless latched), so
  // firing it on every backgrounding costs nothing.
  //
  // HONEST SCOPE: this is defensive hardening for a mechanism that COULD
  // produce Dean's symptom, not a reproduction of it. His report is
  // intermittent and uncapturable; `?debugTouch=1` (common.js) is the half
  // aimed at identifying the actual culprit if this is not it.
  function resetGestureLatchesOnBackground(reason) {
    try {
      resetTransientPlaybackUi();
      recordLifecycleEvent('gestureReset', { detail: reason });
    } catch (_) {
      // A safety net that can itself throw would be worse than none -- it runs
      // on the unload path, where an exception can strand other teardown.
    }
  }
  window.addEventListener('pagehide', function () { resetGestureLatchesOnBackground('pagehide'); });
  document.addEventListener('freeze', function () { resetGestureLatchesOnBackground('freeze'); });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') resetGestureLatchesOnBackground('hidden');
  });

  // ---- skip (+-15s), ripple, hold-to-2x, dbl-tap ------------------------------

  function skip(delta) {
    // v1.41.11 gate fix (adversarial W1): the shells hard-code "« 15s"/"15s »"
    // in the ripple markup, which was always true while every skip was
    // SKIP_SECONDS -- the keyboard shortcuts now skip 5s (arrows) and 10s
    // (J/L), so the label is derived from the ACTUAL delta on every flash
    // (double-tap still legitimately shows 15; the on-bar buttons were removed in
    // v1.311.2).
    var ripple = delta < 0 ? skipRippleLeft : skipRippleRight;
    if (ripple) {
      ripple.textContent = delta < 0
        ? '« ' + Math.abs(delta) + 's'
        : Math.abs(delta) + 's »';
    }
    flashRipple(ripple);
    if (liveMode) {
      var total = (currentData && currentData.duration) || Infinity;
      var target = Math.max(0, Math.min(total, currentAbsTime() + delta));
      disarmChapterLoopIfSeekOutside(target); // v1.41.12 gate W3: explicit seek out = disarm
      startLiveStream(target, true);
      saveProgressToServer(target);
      return;
    }
    // v1.27.0: retargeted to activeMediaElement() -- identical to `mediaPlayer`
    // in the INLINE_VIDEO case (every desktop/audio/default-OFF path, i.e.
    // byte-identical behavior), but seeks the hidden audio element instead
    // while BACKGROUND_AUDIO (e.g. a lock-screen seekbackward/seekforward
    // action -- see setMediaSessionAction above).
    var el = activeMediaElement();
    var dur = el.duration;
    if (!isFinite(dur) || dur <= 0) return;
    var skipTarget = Math.max(0, Math.min(dur, el.currentTime + delta));
    disarmChapterLoopIfSeekOutside(skipTarget); // v1.41.12 gate W3: explicit seek out = disarm
    el.currentTime = skipTarget;
    saveProgressToServer(currentAbsTime());
  }

  function flashRipple(el) {
    if (!el) return;
    el.classList.remove('active');
    void el.offsetWidth; // force reflow so rapid repeats re-trigger the animation
    el.classList.add('active');
  }

  // Mutable hold-to-2x state, module-scope so dock()/close() can force-release
  // it (previously per-view closures; now must survive/reset across the
  // persistent host's whole lifetime). v1.358: a drag down while held LOCKS it (holdLocked), so holdActive can
  // outlive the finger that engaged it.
  var holdTimer = null;
  var holdActive = false;
  var prevRate = 1;
  var lastTapTime = 0;
  var lastTapLeft = false;
  var startX = 0, startY = 0;
  // Gate W2 (v1.134 fix round): true once the current touch drags past
  // MOVE_TOL - a scroll, not a tap. Reset at every touchstart; read only by
  // the touchend single-tap scheduling gate (skip/hold/double-tap unaffected).
  var tapGestureMoved = false;
  var HOLD_MS = 500;
  // v1.22.1 FR-2 (bug-fix): raised from `10` -- the hold-cancel tolerance
  // used ONLY by the `touchmove` listener below to abort an armed
  // `holdTimer` (press-and-hold-2x). At `10`px, ordinary thumb jitter during
  // a genuine stationary-ish press-and-hold on mobile (most reproducible on
  // `#audio-bg-art`, the cover-art surface, but shared by `#media-player`
  // too) easily exceeded the tolerance before `HOLD_MS` elapsed, so
  // `engageHold` never fired and 2x never engaged. This does NOT affect
  // tap/double-tap classification (`classifyTapGesture`, above) -- that
  // table is driven purely by tap POSITION and timing, never by movement.
  var MOVE_TOL = 16;
  // v1.140 (Dean): the skip-CHAIN window - after any tap-skip, taps landing
  // before this deadline keep skipping (refreshing the deadline) and
  // tap-to-pause stays suppressed. 800ms = comfortably slower than rapid
  // chain-tapping, comfortably faster than "I stopped skipping and now want
  // to pause". Variableized like every gesture constant here. SCOPE (gate
  // S1): TOUCH-only by design - desktop mouse rides the FR-5 click debounce
  // and dblclick path unchanged (click-pauses is the desktop convention).
  var SKIP_CHAIN_MS = 800;
  var skipChainUntil = 0;
  // v1.21 FIX 1 (post-gate hardening): the double-tap/double-click window,
  // named+shared so `wireSkipHoldGestures`'s touchend classification and the
  // audio cover-art's `scheduleArtSingleTap` debounce (below) always agree
  // on how long a "was this the first half of a double-tap?" pause lasts --
  // was a bare `350` literal inline in the (now-factored) touchend handler.
  var DOUBLE_TAP_MS = 350;
  // Pending single-tap/single-click play-pause action on the audio cover-art
  // surface (`#audio-bg-art`), armed by `scheduleArtSingleTap` and cancelled
  // by `cancelPendingArtTap` -- see both, below.
  var pendingArtTapTimer = null;

  // v1.358: drag down while holding locks the 2x. holdGestureLive = the finger that ENGAGED the hold is
  // still down (the hold branches key on it, not on holdActive, which now outlives that finger).
  var holdLocked = false;
  var holdGestureLive = false;
  var holdDefaultAtEngage = 1;
  var LOCK_DRAG_PX = 48;

  function readDefaultRate() {
    return (mediaPlayer && mediaPlayer.defaultPlaybackRate) || 1;
  }

  function setHoldLockUi(on) {
    if (!speedBadge) return;
    speedBadge.classList.toggle('is-locked', !!on);
    if (on) {
      speedBadge.setAttribute('role', 'button');
      speedBadge.setAttribute('aria-label', 'Unlock 2x');
      speedBadge.setAttribute('tabindex', '0');
    } else {
      speedBadge.removeAttribute('role');
      speedBadge.removeAttribute('aria-label');
      speedBadge.removeAttribute('tabindex');
    }
  }

  // v1.362.2 (D5): the hold's four transitions in the lifecycle log (a no-op when the flag is off).
  function logHold(type) {
    if (!isDebugLifecycleEnabled()) return;
    // v1.362.3 (I1.3): the layer's frame count too, to place a layer restart against the hold.
    var q = null;
    try { q = (mediaPlayer && typeof mediaPlayer.getVideoPlaybackQuality === 'function') ? mediaPlayer.getVideoPlaybackQuality() : null; } catch (_) { q = null; }
    recordLifecycleEvent(type, { detail: 'rate=' + (mediaPlayer ? mediaPlayer.playbackRate : '-') + ' locked=' + (holdLocked ? 1 : 0) + ' f=' + (q && typeof q.totalVideoFrames === 'number' ? q.totalVideoFrames : '-') });
  }

  function lockHold() {
    if (holdLocked) return;
    holdLocked = true;
    logHold('hold:lock');
    setHoldLockUi(true);
  }

  // The lock ends WITHOUT writing the rate: an explicit speed pick already wrote the one it wants.
  function dropHold() {
    if (!holdActive) return;
    logHold('hold:drop');
    holdActive = false;
    holdLocked = false;
    holdGestureLive = false;
    setHoldLockUi(false);
    if (speedBadge) speedBadge.hidden = true;
  }

  function engageHold() {
    if (holdActive || !mediaPlayer || mediaPlayer.paused || inNativeFullscreen() || state !== STATE_FULL) return;
    holdActive = true;
    holdGestureLive = true;
    holdDefaultAtEngage = readDefaultRate();
    prevRate = mediaPlayer.playbackRate || 1;
    mediaPlayer.playbackRate = 2;
    if (speedBadge) speedBadge.hidden = false; // UI pass: the chip-styled 2x pill (global [hidden] rule)
    logHold('hold:engage');
  }

  function releaseHold() {
    if (!holdActive) return;
    logHold('hold:release');
    holdActive = false;
    holdLocked = false;
    holdGestureLive = false;
    setHoldLockUi(false);
    if (mediaPlayer) mediaPlayer.playbackRate = prevRate || 1;
    if (speedBadge) speedBadge.hidden = true;
  }

  // Called on dock()/close() so no gesture-in-progress can strand the player
  // at 2x speed or a stale reveal timer once it's no longer the FULL view.
  function resetTransientPlaybackUi() {
    clearTimeout(holdTimer);
    releaseHold();
    clearRevealGrace(); // v1.311.2: a tap-reveal grace never outlives the surface
    // v1.140 gate W2: the skip chain dies with the gesture surface it
    // belonged to - without this, a chain hot at teardown/dock/close leaked
    // onto the NEXT item (first tap skipped instead of paused) and, docked,
    // ate the tap-to-expand click while hiding a 15s seek. Ruling encoded:
    // a chain never survives a load/dock - the new surface's first tap is
    // always a single.
    skipChainUntil = 0;
    clearMinimizeDrag(); // v1.362: the one remover of the minimize pull's transform (R5)
    abortScrollDrag(); // v1.390.0: a drag or glide never outlives the surface it scrolled from
    endMinimizePeek(); // v1.362.1 (D3): a dock, close, new load or backgrounding ends the chevron's peek
    // v1.362.1 gate r1 (adversary): a single tap still waiting out the double-tap window never lands on the
    // surface that replaced it (a tap, then a minimize inside 350 ms, paused the docked player).
    cancelPendingArtTap();
    stopFrozenSampler(); // v1.362.2 (D5): the frozen-picture sampler never outlives the surface
  }

  // ---- v1.362: minimize into the mini player (plan 2026-10-03-minimize-to-mini-player) ----
  // The pull: a finger that BEGAN on the picture (the gesture surfaces' touchstart) while minimizeAllowed();
  // the host's non-passive touchmove claims it (W0: the host is where moves are cancelable), the surface's
  // touchend releases it. The chevron (W2) and the pull commit through the one minimizeToDock().
  var minimizeGestureLive = false;
  var minimizeClaimed = false;
  var minimizeStartScrollY = 0;
  var minimizeFrom = null;
  var minimizeTo = null;
  var minimizeSamples = [];
  var minimizeSettleTimer = null;
  var MINIMIZE_SAMPLE_MS = 80; // R3: the flick velocity reads the last ~80 ms of moves
  var MINIMIZE_ANIM_STORAGE_KEY = 'ft-minimize-anim';

  function minimizeAllowed() {
    var parent = host && host.parentNode;
    return minimizeAllowedDecision({
      stateFull: state === STATE_FULL,
      inSlot: !!(parent && parent.id === 'player-slot'),
      watchView: !!(document.body && document.body.getAttribute('data-view') === 'watch'),
      cssFullscreen: !!(host && host.classList.contains('css-fullscreen')),
      audioExpanded: !!(host && host.classList.contains('audio-expanded')),
      nativeFullscreen: inNativeFullscreen(),
      nativeControls: inNativeControlsMode(),
      mobile: isMobileFormFactor(),
      narrow: matchMediaBool('(max-width: 768px)') === true,
    });
  }

  // R7: `?minimizeAnim=0` (read once at boot, remembered for the tab) turns the moving picture off: the pull
  // claims and commits the same, the picture just does not move until it docks. `?minimizeAnim=1` clears it.
  function initMinimizeAnimFlag() {
    try {
      var params = new URLSearchParams(window.location.search);
      if (params.get('minimizeAnim') === '0') sessionStorage.setItem(MINIMIZE_ANIM_STORAGE_KEY, '0');
      else if (params.get('minimizeAnim') === '1') sessionStorage.removeItem(MINIMIZE_ANIM_STORAGE_KEY);
    } catch (_) { /* storage unavailable: the default (on) stands */ }
  }
  initMinimizeAnimFlag(); // once at boot (after the key above is assigned)
  function minimizeAnimEnabled() {
    try { return sessionStorage.getItem(MINIMIZE_ANIM_STORAGE_KEY) !== '0'; } catch (_) { return true; }
  }
  function minimizeReducedMotion() {
    return matchMediaBool('(prefers-reduced-motion: reduce)') === true;
  }

  // ---- v1.362.4: the page under the video fades like the reference site's (plan 2026-10-04-minimize-crossfade) ----
  // style.css owns the paint (opacity on the watch page's content around the player stage, or on another page's
  // whole #view-root while it does not hold the player; never an ancestor of the video, LESSONS 7). This only
  // flips classes, one custom property and one <html> mark: `--minimize-fade` (0..1, the pull's progress) on the
  // watch #view-root; `is-view-leaving` on a page the mini player's tap leaves; `data-ft-view-fade="arrive"` on
  // <html> so the page that arrives next fades in. One timer ends the mark (and restores a page that never left).
  var VIEW_FADE_HOLD_MS = 4000;
  var viewFadeTimer = null;
  var viewFadeMarked = null; // the #view-root this fade changed (it may be cached and re-inserted later: home)
  function minimizeFadeEnabled() {
    return minimizeAnimEnabled() && !minimizeReducedMotion();
  }
  function watchViewRoot() {
    var r = document.getElementById('view-root');
    return (r && r.getAttribute('data-view') === 'watch') ? r : null;
  }
  // The pull: progress 0..1 follows the finger (no transition); `ease` animates to it (the arrow, a spring-back).
  function setMinimizeFade(p, ease) {
    var r = watchViewRoot();
    if (!r) return;
    var v = (typeof p === 'number' && isFinite(p)) ? Math.max(0, Math.min(1, p)) : 0;
    r.classList.add('is-minimize-fading');
    r.classList.toggle('is-minimize-fade-ease', !!ease);
    r.style.setProperty('--minimize-fade', String(v));
  }
  function clearMinimizeFade() {
    var r = watchViewRoot();
    if (!r) return;
    r.classList.remove('is-minimize-fading', 'is-minimize-fade-ease');
    r.style.removeProperty('--minimize-fade');
  }
  function endViewFade() {
    if (viewFadeTimer) { clearTimeout(viewFadeTimer); viewFadeTimer = null; }
    try { delete document.documentElement.dataset.ftViewFade; } catch (_) { document.documentElement.removeAttribute('data-ft-view-fade'); }
    var m = viewFadeMarked;
    viewFadeMarked = null;
    if (!m) return;
    m.classList.remove('is-view-leaving', 'is-minimize-fading', 'is-minimize-fade-ease');
    m.style.removeProperty('--minimize-fade');
  }
  // A page is leaving (the caller dims it right after): the next #view-root to arrive fades in. The page that left
  // is cleaned the moment it is swapped out (gate r1, both seats: the cached home node came back at 0.4 on a back
  // within the hold) and on a back before the swap; the timer ends the mark and restores a page that never left.
  var viewFadeWatch = null;
  function watchViewSwap() {
    if (viewFadeWatch || typeof MutationObserver !== 'function') return;
    var root = document.getElementById('view-root');
    if (!root || !root.parentNode) return;
    viewFadeWatch = new MutationObserver(function () {
      var m = viewFadeMarked;
      if (m && !m.isConnected) { m.classList.remove('is-view-leaving', 'is-minimize-fading', 'is-minimize-fade-ease'); m.style.removeProperty('--minimize-fade'); }
    });
    viewFadeWatch.observe(root.parentNode, { childList: true });
  }
  window.addEventListener('popstate', function () {
    var m = viewFadeMarked;
    if (m && m.isConnected && m.classList.contains('is-view-leaving')) endViewFade();
  });
  function markViewArrival(root) {
    endViewFade();
    viewFadeMarked = root || null;
    document.documentElement.setAttribute('data-ft-view-fade', 'arrive');
    viewFadeTimer = setTimeout(endViewFade, VIEW_FADE_HOLD_MS);
    watchViewSwap();
  }

  // The page's real scroll (LESSONS 4: through the body lock, which pins scrollY at 0 while it holds).
  function pageScrollY() {
    var BL = playerBodyLock();
    if (BL && typeof BL.scrollYOf === 'function') return BL.scrollYOf(document, window);
    return window.pageYOffset || window.scrollY || 0;
  }

  // Where the docked host will rest, read from the (hidden) dock's own CSS: right, bottom and width; the
  // docked host is a compact 16:9 picture over the phone dock bar (--size-touch, style.css M5). null when the
  // dock's geometry cannot be read (then the picture does not follow and only a flick docks).
  function dockRestingRect() {
    var dockEl = document.getElementById('player-dock');
    if (!dockEl || typeof window.getComputedStyle !== 'function') return null;
    var cs = window.getComputedStyle(dockEl);
    var w = parseFloat(cs.width), right = parseFloat(cs.right), bottom = parseFloat(cs.bottom);
    var bar = parseFloat(cs.getPropertyValue('--size-touch'));
    if (!isFinite(w) || !isFinite(right) || !isFinite(bottom) || w <= 0) return null;
    // v1.401.0 (R3): with the live docked picture (nativeVideoDock) and captions on, the dock also carries the caption strip between
    // the picture and the bar (style.css --ft-dock-cc-h on #player-dock), so the pull aims at the taller dock
    var strip = (audioCaptionsOn && nativeSurfaceOwned() && nativeDockLive()) ? parseFloat(cs.getPropertyValue('--ft-dock-cc-h')) : 0;
    var h = w * 9 / 16 + (isFinite(bar) ? bar : 0) + (isFinite(strip) ? strip : 0);
    return { x: window.innerWidth - right - w, y: window.innerHeight - bottom - h, w: w };
  }

  function transitionMs(el) {
    var d = parseFloat(window.getComputedStyle(el).transitionDuration);
    return isFinite(d) ? d * 1000 : 0;
  }

  // The ONE remover (R5): every end path (snap end, commit end, close, a new load, backgrounding, a rotate)
  // lands here, via resetTransientPlaybackUi or directly.
  var minimizeSlotHold = null; // v1.400.1 (R4c): the slot whose height is held while the page leaves under a native picture
  var minimizeCommitting = false; // v1.401.0 (R2): dock()'s own surface sync waits until the fly-in pose is set, so native never sees the rest rect for a frame before the FLIP start
  function clearMinimizeDrag() {
    if (minimizeSettleTimer) { clearTimeout(minimizeSettleTimer); minimizeSettleTimer = null; }
    minimizeGestureLive = false;
    minimizeClaimed = false;
    minimizeSamples = [];
    if (!host) return;
    host.style.transform = '';
    host.style.transformOrigin = '';
    host.classList.remove('is-minimize-drag', 'is-minimize-snap', 'is-minimize-settle');
    if (minimizeSlotHold) { minimizeSlotHold.style.minHeight = ''; minimizeSlotHold = null; } // R4c
    var dockEl = document.getElementById('player-dock');
    if (dockEl) dockEl.classList.remove('is-minimize-settle');
    // v1.400.1 (R3): the clips that keep the page text off a native picture go with the pull (the one remover)
    try { var na = window.FileTube && window.FileTube.nativeAudio; if (na && typeof na.clearOcclusion === 'function') na.clearOcclusion(); } catch (_) { /* no native surface */ }
    // v1.362.4: the fade goes with the drag, unless THIS page is the one leaving (gate r1, both seats: a mark left
    // by an expand points at another page and must not keep this one dimmed).
    if (viewFadeMarked !== watchViewRoot()) clearMinimizeFade();
  }

  function beginMinimizeGesture() {
    if (minimizeSettleTimer) clearMinimizeDrag(); // a new finger ends a running spring at once
    minimizeClaimed = false;
    minimizeSamples = [];
    minimizeGestureLive = minimizeAllowed();
    minimizeStartScrollY = minimizeGestureLive ? pageScrollY() : 0;
  }

  // A second finger, a touchcancel or a rotate: never a commit (R3: a cancel always snaps).
  function abortMinimizeGesture() {
    if (minimizeClaimed) snapMinimizeDrag();
    minimizeGestureLive = false;
  }

  function claimMinimizeDrag() {
    minimizeClaimed = true;
    // A claim ends the tap (R2): no hold, no single-tap toggle, no double-tap pairing.
    tapGestureMoved = true;
    clearTimeout(holdTimer);
    lastTapTime = 0;
    cancelPendingArtTap();
    var r = host.getBoundingClientRect();
    minimizeFrom = { x: r.left, y: r.top, w: r.width };
    minimizeTo = dockRestingRect();
    host.classList.remove('is-minimize-snap', 'is-minimize-settle');
    host.classList.add('is-minimize-drag'); // style.css: the stage rises over the page below while the picture moves
  }

  function followMinimizeDrag(dy, stamp) {
    minimizeSamples.push([stamp, dy]);
    while (minimizeSamples.length > 2 && stamp - minimizeSamples[0][0] > MINIMIZE_SAMPLE_MS) minimizeSamples.shift();
    if (!minimizeTo || !minimizeAnimEnabled()) return;
    var f = minimizeDragTransform({ from: minimizeFrom, to: minimizeTo, dy: dy });
    host.style.transformOrigin = '0 0';
    host.style.transform = 'translate(' + f.tx + 'px, ' + f.ty + 'px) scale(' + f.s + ')';
    if (minimizeFadeEnabled()) setMinimizeFade(f.p, false); // v1.362.4: the page under it dims as the finger pulls
  }

  // The host's touchmove (the v1.358 claim listener) hands every move it does not own to this.
  function minimizeTouchMove(e) {
    if (!minimizeGestureLive) return;
    var t = e.touches && e.touches[0];
    if (!t || e.touches.length > 1) { abortMinimizeGesture(); return; }
    var dx = t.clientX - startX, dy = t.clientY - startY;
    if (!minimizeClaimed) {
      // holdGestureLive: a hold engaged by THIS finger owns the drag (a lock left by an earlier gesture does not).
      var d = minimizeDragDecision({ dx: dx, dy: dy, scrollY: minimizeStartScrollY, holdActive: holdActive && holdGestureLive });
      if (d === 'none') {
        // Gone past the claim distance any other way (up, sideways): this gesture never becomes a minimize.
        if (Math.abs(dx) >= MINIMIZE_CLAIM_PX || dy <= -MINIMIZE_CLAIM_PX) minimizeGestureLive = false;
        return;
      }
      if (d === 'claim') claimMinimizeDrag();
    }
    if (e.cancelable) e.preventDefault();
    if (minimizeClaimed) followMinimizeDrag(dy, e.timeStamp);
  }

  function minimizeVelocity(endDy, endStamp) {
    var first = null;
    for (var i = 0; i < minimizeSamples.length; i++) {
      if (endStamp - minimizeSamples[i][0] <= MINIMIZE_SAMPLE_MS) { first = minimizeSamples[i]; break; }
    }
    if (!first || !(endStamp > first[0])) return NaN;
    return (endDy - first[1]) / (endStamp - first[0]);
  }

  // ---- v1.390.0 (D2): a drag on the picture scrolls the page, sideways (plan 2026-10-13-landscape-scroll) ----
  // The finger that BEGAN on the picture (the gesture surfaces' touchstart) while pictureScrollAllowed(); the
  // host's ONE non-passive touchmove hands every move the minimize pull did not claim to scrollDragTouchMove
  // (no second non-passive listener, LESSONS 4); the surface's touchend ends it and starts the glide. The page
  // that scrolls is the document (window): measured as document.scrollingElement = <html> on the watch page.
  var scrollDragLive = false;
  var scrollDragClaimed = false;
  var scrollDragAnchorY = 0;      // the finger's Y at the claim: the page follows from here, so it never jumps
  var scrollDragAnchorScroll = 0; // the page's scroll at the claim
  var scrollSamples = [];
  var scrollGlideRaf = 0;
  var scrollGlideStop = null;
  var glideCaughtAt = 0;        // when a touch ended a running glide (the document-level touchstart)
  var scrollTouchCaught = false; // this gesture's touch is the one that caught a glide: its lift is never a tap

  function pictureScrollAllowed() {
    var parent = host && host.parentNode;
    var BL = playerBodyLock();
    return pictureScrollAllowedDecision({
      stateFull: state === STATE_FULL,
      inSlot: !!(parent && parent.id === 'player-slot'),
      watchView: !!(document.body && document.body.getAttribute('data-view') === 'watch'),
      cssFullscreen: !!(host && host.classList.contains('css-fullscreen')),
      audioExpanded: !!(host && host.classList.contains('audio-expanded')),
      nativeFullscreen: inNativeFullscreen(),
      nativeControls: inNativeControlsMode(),
      // the device class the CSS keys on (music-skins.js: coarse pointer, screen short side <= 500): a landscape iPad is not a phone
      mobile: isMobileFormFactor() && document.documentElement.classList.contains('is-phone'),
      landscape: matchMediaBool('(orientation: landscape)') === true,
      bodyLocked: !!(BL && typeof BL.isLocked === 'function' && BL.isLocked(document)),
    });
  }

  // Place the page at y, clamped to its scroll range (a locked page is never moved: pictureScrollAllowed refuses it).
  function placePage(y) {
    var max = Math.max(0, (document.documentElement.scrollHeight || 0) - (window.innerHeight || 0));
    var target = Math.min(max, Math.max(0, y));
    var BL = playerBodyLock();
    if (BL && typeof BL.scrollTo === 'function') BL.scrollTo(document, window, target);
    else window.scrollTo(0, target);
  }

  function stopScrollGlide() {
    if (scrollGlideRaf && typeof window.cancelAnimationFrame === 'function') window.cancelAnimationFrame(scrollGlideRaf);
    scrollGlideRaf = 0;
    if (scrollGlideStop) { document.removeEventListener('touchstart', scrollGlideStop, true); scrollGlideStop = null; }
  }

  function beginScrollDrag() {
    // (a running glide is already ended: its document-level touchstart runs first, in the capture phase, and stamps
    // glideCaughtAt; the touch that caught a glide is not a tap, as with the browser's own momentum scroll)
    scrollTouchCaught = glideCaughtAt > 0 && Date.now() - glideCaughtAt < 100;
    glideCaughtAt = 0;
    scrollDragClaimed = false;
    scrollSamples = [];
    scrollDragLive = pictureScrollAllowed();
  }

  // A second finger, a touchcancel, a teardown or a rotate: the drag and the glide both end, no glide starts.
  function abortScrollDrag() {
    scrollDragLive = false;
    scrollDragClaimed = false;
    scrollSamples = [];
    stopScrollGlide();
  }

  function claimScrollDrag(y) {
    scrollDragClaimed = true;
    // A claim ends the tap (like the minimize claim): no hold, no single-tap toggle, no double-tap pairing.
    tapGestureMoved = true;
    clearTimeout(holdTimer);
    lastTapTime = 0;
    cancelPendingArtTap();
    scrollDragAnchorY = y;
    scrollDragAnchorScroll = pageScrollY();
    scrollSamples = [];
  }

  function scrollDragTouchMove(e) {
    if (!scrollDragLive) return;
    var t = e.touches && e.touches[0];
    if (!t || e.touches.length > 1) { abortScrollDrag(); return; }
    if (!scrollDragClaimed) {
      var d = pictureScrollDragDecision({
        dx: t.clientX - startX, dy: t.clientY - startY, moveTol: MOVE_TOL,
        holdActive: holdActive && holdGestureLive, minimizeOwns: minimizeClaimed,
      });
      if (d === 'drop') { scrollDragLive = false; return; }
      if (d === 'wait') return;
      claimScrollDrag(t.clientY);
    }
    if (e.cancelable) e.preventDefault();
    placePage(scrollDragAnchorScroll - (t.clientY - scrollDragAnchorY));
    scrollSamples.push([e.timeStamp, t.clientY]);
    while (scrollSamples.length > 2 && e.timeStamp - scrollSamples[0][0] > MINIMIZE_SAMPLE_MS) scrollSamples.shift();
  }

  // The page's velocity at the lift (px per ms, the finger's negated) from the last ~80 ms of moves; NaN when
  // the finger had rested.
  function scrollReleaseVelocity(endY, endStamp) {
    var first = null;
    for (var i = 0; i < scrollSamples.length; i++) {
      if (endStamp - scrollSamples[i][0] <= MINIMIZE_SAMPLE_MS) { first = scrollSamples[i]; break; }
    }
    if (!first || !(endStamp > first[0])) return NaN;
    return -(endY - first[1]) / (endStamp - first[0]);
  }

  // The surface's touchend, for a claimed scroll drag: never a tap; a glide when the finger left moving.
  function finishScrollDrag(e) {
    var t = e.changedTouches && e.changedTouches[0];
    var v = t ? scrollReleaseVelocity(t.clientY, e.timeStamp) : NaN;
    scrollDragLive = false;
    scrollDragClaimed = false;
    scrollSamples = [];
    var speed = pictureScrollGlideDecision({ velocityPxPerMs: v, reducedMotion: minimizeReducedMotion() });
    if (speed) startScrollGlide(speed);
  }

  function startScrollGlide(v0) {
    if (typeof window.requestAnimationFrame !== 'function') return;
    stopScrollGlide();
    var slot = host && host.parentNode; // the page's own player slot: a view swap or a new load leaves a different one
    var v = v0;
    var last = null;
    scrollGlideStop = function () { glideCaughtAt = Date.now(); stopScrollGlide(); }; // any new touch ends it, like the browser's own scroll
    document.addEventListener('touchstart', scrollGlideStop, { capture: true, passive: true });
    function step(now) {
      scrollGlideRaf = 0;
      // the glide never outlives its page: a view swap, a dock, fullscreen, a rotate or a scroll lock ends it
      if (!slot || !slot.isConnected || !host || host.parentNode !== slot || !pictureScrollAllowed()) { stopScrollGlide(); return; }
      var dt = last === null ? 16 : Math.min(48, Math.max(1, now - last));
      last = now;
      var y0 = pageScrollY();
      placePage(y0 + v * dt);
      v *= Math.pow(SCROLL_GLIDE_FRICTION, dt / 16.67);
      if (Math.abs(v) < SCROLL_GLIDE_STOP_V || pageScrollY() === y0) { stopScrollGlide(); return; }
      scrollGlideRaf = window.requestAnimationFrame(step);
    }
    scrollGlideRaf = window.requestAnimationFrame(step);
  }

  // The surface's touchend, for a claimed pull.
  function finishMinimizeDrag(e) {
    var t = e.changedTouches && e.changedTouches[0];
    var dy = t ? t.clientY - startY : NaN;
    var travel = (minimizeTo && minimizeFrom) ? minimizeTo.y - minimizeFrom.y : NaN;
    var decision = minimizeReleaseDecision({ dy: dy, travel: travel, velocityPxPerMs: minimizeVelocity(dy, e.timeStamp) });
    minimizeClaimed = false;
    minimizeGestureLive = false;
    if (decision === 'dock') minimizeToDock('drag');
    else snapMinimizeDrag();
  }

  function snapMinimizeDrag() {
    minimizeClaimed = false;
    // v1.362.4: a spring-back eases the page back up; clearMinimizeDrag, at the snap's end, removes the fade.
    if (watchViewRoot() && watchViewRoot().classList.contains('is-minimize-fading')) setMinimizeFade(0, true);
    if (!host || !host.style.transform || minimizeReducedMotion()) { clearMinimizeDrag(); return; }
    host.classList.add('is-minimize-snap');
    host.style.transform = '';
    if (minimizeSettleTimer) clearTimeout(minimizeSettleTimer);
    minimizeSettleTimer = setTimeout(clearMinimizeDrag, transitionMs(host) + 50);
  }

  // R4: the one commit path, for the pull and the chevron alike. Dock first (it resets the transient UI,
  // which clears the pull's transform, and reparents into #player-dock still playing), then the picture
  // settles from where it was (FLIP), then the page leaves for the last browse level (M7). The router's own
  // dock() on that swap is a no-op (already DOCKED).
  function minimizeToDock(source) {
    if (!minimizeAllowed()) return false;
    var from = host.getBoundingClientRect(); // where the picture is NOW (the pull's transform included)
    // v1.400.1 (R4c): under a native picture the slot is taller than the dock's floor (the control bar sits BELOW the picture), so
    // the page under it jumped up when the host left (measured: 80 px in the headless probe). Held until the pull's end paths run.
    var holdH = 0;
    try { var na0 = window.FileTube && window.FileTube.nativeAudio; var sl0 = document.getElementById('player-slot'); if (na0 && na0.surfaceOwned && na0.surfaceOwned() && sl0 && host.parentNode === sl0) holdH = sl0.getBoundingClientRect().height; } catch (_) { holdH = 0; }
    recordLifecycleEvent('minimize', { detail: source });
    // v1.362.4: marked BEFORE dock(), whose clearMinimizeDrag would otherwise flash the page back up mid-leave.
    var leaving = (minimizeFadeEnabled() && watchViewRoot()) || null;
    if (leaving) markViewArrival(leaving);
    var hold = nativeDockLive() && nativeSurfaceOwned(); // v1.401.0 (R2): only a LIVE docked picture needs the first post at the fly-in pose; without the capability every sync runs where v1.400.1 ran it (gate r1 adversary W3)
    minimizeCommitting = hold;
    try { dock(); } finally { minimizeCommitting = false; }
    if (state !== STATE_DOCKED) { if (leaving) endViewFade(); if (hold) nativeSurfaceSync(); return false; }
    if (holdH > 0) { var sl1 = document.getElementById('player-slot'); if (sl1) { sl1.style.minHeight = holdH + 'px'; minimizeSlotHold = sl1; } }
    // The watch page holds at its floor while it leaves; the page that arrives fades in.
    if (leaving) setMinimizeFade(1, true);
    playMinimizeSettle(from);
    if (hold) nativeSurfaceSync(); // v1.401.0 (R2): the one sync dock() skipped, now with the fly-in's first pose (live -> the rect follows per frame; the live picture flies into the dock)
    if (minimizeSlotHold && !minimizeSettleTimer) minimizeSettleTimer = setTimeout(clearMinimizeDrag, 600); // reduced motion: no settle timer, the hold still ends
    if (window.FileTube && typeof window.FileTube.leaveWatchForBrowse === 'function') window.FileTube.leaveWatchForBrowse();
    return true;
  }

  // R6: the chevron, built here (no shell edit) and appended to the host, so the no-filter census sees it
  // (player-overlay-no-filter.test.js reads every class player.js builds). v1.362.1 (D1-D4): shown only where
  // minimizeAllowed() AND (paused OR a peek window OR focused), see minimizeChevronShownDecision; refreshed
  // wherever the surface changes (applyControlsMode, faux full screen, the audio expanded view, a resize or
  // rotate, picture-in-picture), on play and pause, and when a peek window ends. A sibling of the video: a
  // touch on it never reaches the picture's gesture layer.
  var minimizeBtn = null;
  var minimizePeekUntil = 0;
  var minimizePeekTimer = null;
  // D3: ONE timer, cleared and re-armed by each peek. A peek opens only where minimize is offered, so a play
  // while docked or in full screen leaves no window behind for a later expand.
  function peekMinimizeButton() {
    if (minimizePeekTimer) { clearTimeout(minimizePeekTimer); minimizePeekTimer = null; }
    if (!minimizeAllowed()) { minimizePeekUntil = 0; refreshMinimizeButton(); return; }
    minimizePeekUntil = Date.now() + MINIMIZE_PEEK_MS;
    // The timer ENDS the window (it never re-asks the clock): a timer may fire a hair before Date.now() reaches
    // peekUntil, and a re-check would then leave the chevron up with no timer left (the Node 24 suite caught it).
    minimizePeekTimer = setTimeout(function () { minimizePeekTimer = null; minimizePeekUntil = 0; refreshMinimizeButton(); }, MINIMIZE_PEEK_MS);
    refreshMinimizeButton();
  }
  function endMinimizePeek() {
    if (minimizePeekTimer) { clearTimeout(minimizePeekTimer); minimizePeekTimer = null; }
    minimizePeekUntil = 0;
    if (minimizeTapGuardTimer) { clearTimeout(minimizeTapGuardTimer); minimizeTapGuardTimer = null; }
    minimizeTapGuardUntil = 0;
    refreshMinimizeButton();
  }
  // v1.362.1 gate r1 (adversary): a touch on the picture reveals the chevron UNDER the finger, so the next tap
  // of a double-tap (or a skip chain) at its spot would land on the chevron and minimize. While the picture can
  // still pair a tap, the chevron is `inert` (not hit-testable: the tap reaches the picture as before). An
  // attribute, never paint (LESSONS 7). Like the peek, the timer ENDS the guard; it never re-reads the clock.
  var minimizeTapGuardUntil = 0;
  var minimizeTapGuardTimer = null;
  function guardMinimizeTap(until) {
    if (!(until > minimizeTapGuardUntil)) return;
    minimizeTapGuardUntil = until;
    if (minimizeTapGuardTimer) clearTimeout(minimizeTapGuardTimer);
    minimizeTapGuardTimer = setTimeout(function () { minimizeTapGuardTimer = null; minimizeTapGuardUntil = 0; refreshMinimizeButton(); }, Math.max(0, until - Date.now()));
    refreshMinimizeButton();
  }
  // v1.404.0 (R1-R4): the picture-in-picture row and the player box's label.
  function currentPipRoute() {
    var na = nativeAudioApi();
    var hasWebkitPip = !!(mediaPlayer && typeof mediaPlayer.webkitSupportsPresentationMode === 'function' && typeof mediaPlayer.webkitSetPresentationMode === 'function');
    var webkitYes = hasWebkitPip && !!mediaPlayer.webkitSupportsPresentationMode('picture-in-picture');
    return pipRouteDecision({
      nativeOwned: nativeSurfaceOwned(),
      nativePip: !!(na && na.videoPip),
      nativeVideo: nativeVideoOn(),
      elementEmpty: !!(mediaPlayer && !mediaPlayer.currentSrc && !mediaPlayer.getAttribute('src')),
      mobile: isMobileFormFactor(),
      supportsPresentation: webkitYes,
      webkitSaysNo: hasWebkitPip && !webkitYes && mediaPlayer.readyState >= 1,
      standardEnabled: !!document.pictureInPictureEnabled,
    });
  }
  function clearPipWatchdog() { if (pipWatchdog) { clearTimeout(pipWatchdog); pipWatchdog = 0; } }
  // `want` = the presenting state the tap asked for. Only about the video it was asked of: a close or a new item says nothing (a src-less
  // element fires no event at a close, so the id is the check).
  function armPipWatchdog(want) {
    clearPipWatchdog();
    pipWatchWant = want;
    var askedOf = currentId;
    pipWatchdog = setTimeout(function () {
      pipWatchdog = 0;
      if (currentId === askedOf && pipPresenting() !== want) pipRefused({ name: 'no response' });
    }, PIP_START_WATCHDOG_MS);
  }
  // A refusal is never silent (LESSONS-rules "a swallowed rejection"): the error's name is the diagnosis a device check can read back.
  function pipRefused(err) {
    clearPipWatchdog();
    var name = (err && err.name) || 'Error';
    if (typeof showToast === 'function') showToast('Picture-in-picture is not available here (' + name + ')');
  }
  function syncPipButton() {
    if (!pipBtn) return;
    var presenting = pipPresenting();
    if (presenting === pipWatchWant) clearPipWatchdog();
    var hide = !presenting && currentPipRoute() === 'none';
    if (pipBtn.hidden !== hide) pipBtn.hidden = hide;
    var pressed = presenting ? 'true' : 'false';
    if (pipBtn.getAttribute('aria-pressed') !== pressed) {
      pipBtn.setAttribute('aria-pressed', pressed);
      pipBtn.setAttribute('aria-label', presenting ? 'Exit picture in picture' : 'Picture in picture');
    }
    var showLabel = presenting && nativeSurfaceOwned();
    if (showLabel && !pipLabel && host) {
      pipLabel = document.createElement('div');
      pipLabel.className = 'player-pip-label';
      pipLabel.textContent = 'Playing in picture-in-picture';
      host.appendChild(pipLabel);
    }
    if (pipLabel && pipLabel.hidden === showLabel) pipLabel.hidden = !showLabel;
  }

  function refreshMinimizeButton() {
    if (!host) return;
    if (!minimizeBtn) {
      minimizeBtn = document.createElement('button');
      minimizeBtn.type = 'button';
      minimizeBtn.className = 'ui-btn ui-btn--plain player-minimize';
      minimizeBtn.setAttribute('aria-label', 'Minimize player');
      var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'ui-icon');
      svg.setAttribute('aria-hidden', 'true');
      var use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
      use.setAttribute('href', '#i-expand_more');
      svg.appendChild(use);
      minimizeBtn.appendChild(svg);
      minimizeBtn.addEventListener('click', function (e) {
        e.stopPropagation(); // the dock-close precedent: nothing under it hears this click
        minimizeToDock('button');
      });
      // v1.362.1 (D1): a touch on the chevron keeps it up; leaving keyboard focus lets the rule hide it.
      minimizeBtn.addEventListener('touchstart', peekMinimizeButton, { passive: true });
      minimizeBtn.addEventListener('blur', refreshMinimizeButton);
      host.appendChild(minimizeBtn);
    }
    var el = activeMediaElement(); // D4: the element that is playing (the background-audio sidecar after a handoff)
    minimizeBtn.hidden = !minimizeChevronShownDecision({
      allowed: minimizeAllowed(),
      paused: !el || !!el.paused,
      now: Date.now(),
      peekUntil: minimizePeekUntil,
      focused: document.activeElement === minimizeBtn,
    });
    minimizeBtn.toggleAttribute('inert', minimizeTapGuardUntil > 0); // gate r1: the tap guard above
  }

  function playMinimizeSettle(from) {
    if (!minimizeAnimEnabled() || minimizeReducedMotion()) return;
    var to = host.getBoundingClientRect();
    if (!to.width || !from.width) return;
    var dockEl = document.getElementById('player-dock');
    host.style.transformOrigin = '0 0';
    host.style.transform = 'translate(' + (from.left - to.left) + 'px, ' + (from.top - to.top) + 'px) scale(' + (from.width / to.width) + ')';
    void host.offsetWidth; // flush: the inverse pose is the transition's start
    // The dock clips its content (overflow hidden): while the picture flies in it must not be cut to the
    // dock's box (style.css #player-dock.is-minimize-settle).
    if (dockEl) dockEl.classList.add('is-minimize-settle');
    host.classList.add('is-minimize-settle');
    host.style.transform = '';
    minimizeSettleTimer = setTimeout(clearMinimizeDrag, transitionMs(host) + 50);
  }

  // v1.21 FIX 1 (post-gate hardening, both reviewers -- FR-2 regression,
  // AC12): schedules `action` (the audio cover-art's single-tap/single-click
  // play-pause toggle) to run after `DOUBLE_TAP_MS`, UNLESS
  // `cancelPendingArtTap` is called first -- by `wireSkipHoldGestures`'s own
  // touchend double-tap branch (touch path) or by the `#audio-bg-art` click
  // listener itself on a second click within the window (mouse path, see
  // `wireHostListeners`). Without this, a double-tap/double-click-to-skip
  // would ALSO fire the single-tap play-pause toggle from its first
  // tap/click before the skip landed -- the "double-toggle flicker" both the
  // QA and adversarial gate flagged.
  function scheduleArtSingleTap(action) {
    cancelPendingArtTap();
    pendingArtTapTimer = setTimeout(function () {
      pendingArtTapTimer = null;
      action();
    }, DOUBLE_TAP_MS);
  }

  function cancelPendingArtTap() {
    if (pendingArtTapTimer) {
      clearTimeout(pendingArtTapTimer);
      pendingArtTapTimer = null;
    }
  }

  // v1.21 FIX 1 (post-gate hardening, both reviewers -- FR-2 regression,
  // AC12): the dblclick + touchstart/touchmove/touchcancel/touchend
  // ±15s-skip/press-hold-2x gesture wiring, factored out of
  // `wireHostListeners` so it can be attached to WHICHEVER surface is the
  // active interaction target for the current media -- `#media-player`
  // (video; every item that isn't `.audio-mode`) or `#audio-bg-art` (audio;
  // FR-2 made `#media-player` `pointer-events: none` in `.audio-mode`, see
  // style.css, so the cover-art layer is what actually receives taps there).
  // Root cause this fixes: before this factor-out, these gestures were
  // wired ONLY on `#media-player`, so once FR-2 shipped they went dead for
  // every audio item (AC12 requires ±15s skip -- double-tap/hold-2x/keyboard
  // (the on-bar buttons until v1.311.2) -- for BOTH audio and video).
  //
  // `onSingleTap`, when provided, is invoked once a touchend has been
  // classified as a (so far) lone tap AND `DOUBLE_TAP_MS` has since elapsed
  // with no follow-up double-tap -- i.e. only ever passed for
  // `#audio-bg-art` (the FR-2 cover-art click-to-play/pause toggle,
  // debounced via `scheduleArtSingleTap`/`cancelPendingArtTap` above).
  // Called with no second argument for `#media-player`, every statement
  // below is IDENTICAL to the pre-fix inline wiring that used to live in
  // `wireHostListeners` -- video's dblclick/touch skip and press-hold-2x
  // behavior is byte-for-byte unchanged by this refactor.
  function wireSkipHoldGestures(el, onSingleTap) {
    if (!el) return;

    // Native-controls round: the gesture layer bails out entirely whenever
    // native controls are the active surface (`inNativeControlsMode()`) --
    // mobile video, FULL only -- so it can't fight the native strip's own
    // tap targets (this surface is shared with `#audio-bg-art`, but audio
    // never gets `.native-controls`, so this guard is inert for audio).
    el.addEventListener('dblclick', function (e) {
      if (inNativeControlsMode()) return;
      e.preventDefault();
      var rect = el.getBoundingClientRect();
      var onLeft = (e.clientX - rect.left) < rect.width / 2;
      skip(onLeft ? -SKIP_SECONDS : SKIP_SECONDS);
    });

    el.addEventListener('touchstart', function (e) {
      if (inNativeFullscreen() || inNativeControlsMode() || e.touches.length > 1) {
        clearTimeout(holdTimer);
        if (holdGestureLive || !holdLocked) releaseHold();
        abortMinimizeGesture(); // v1.362: a second finger is never a minimize
        abortScrollDrag(); // v1.390.0: nor a page scroll
        // v1.404.0 (gate r1): Apple's full screen takes the touches away, but under PiP the page stays live and the touchmove and touchend
        // below still run: without a fresh start they judge this finger against the one before PiP, and every tap reads as a pan
        if (pipPresenting() && e.touches.length === 1) { startX = e.touches[0].clientX; startY = e.touches[0].clientY; tapGestureMoved = false; }
        return;
      }
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      tapGestureMoved = false; // gate W2 (v1.134 fix round): fresh gesture, no movement yet
      beginMinimizeGesture(); // v1.362: this finger may become a pull into the mini player
      beginScrollDrag(); // v1.390.0: or, on a sideways phone, a drag that scrolls the page
      peekMinimizeButton(); // v1.362.1 (D1): any touch on the picture shows the chevron for a while
      guardMinimizeTap(Date.now() + DOUBLE_TAP_MS); // gate r1: the next tap here still belongs to the picture
      clearTimeout(holdTimer);
      holdTimer = setTimeout(engageHold, HOLD_MS);
    }, { passive: true });

    // v1.362.2 (D1) / v1.362.3 (E1): the loupe cancel. A SEPARATE non-passive touchstart, registered AFTER
    // the passive tracker above (LESSONS 4), that cancels the touch pictureTouchCancelDecision names: since
    // v1.362.3 every one-finger touch on the FULL player's picture or art (a plain hold raised the loupe
    // too). The lifecycle log notes only the touches inside a tap run (`gesture:tap-pair`), not every touch.
    el.addEventListener('touchstart', function (e) {
      if (!pictureTouchCancelDecision({
        touches: e.touches.length,
        nativeFs: inNativeFullscreen(),
        nativeControls: inNativeControlsMode(),
        state: state,
      })) return;
      e.preventDefault();
      if (isDebugLifecycleEnabled()) {
        var now = Date.now();
        if (inTapRunDecision({ now: now, lastTapTime: lastTapTime, skipChainUntil: skipChainUntil, doubleTapMs: DOUBLE_TAP_MS })) {
          recordLifecycleEvent('gesture:tap-pair', { detail: (el === mediaPlayer ? 'video' : 'art') + ' gap=' + (lastTapTime > 0 ? now - lastTapTime : '-') + ' chain=' + (now < skipChainUntil ? 1 : 0) });
        }
      }
    }, { passive: false });

    el.addEventListener('touchmove', function (e) {
      var t = e.touches[0];
      if (!t) return;
      if (holdActive && holdGestureLive) {
        if (!holdLocked && holdDragDecision({ dx: t.clientX - startX, dy: t.clientY - startY, lockPx: LOCK_DRAG_PX }) === 'lock') lockHold();
        return;
      }
      if (Math.abs(t.clientX - startX) > MOVE_TOL || Math.abs(t.clientY - startY) > MOVE_TOL) {
        clearTimeout(holdTimer);
        // Gate W2 (v1.134 fix round): a drag past tolerance is a SCROLL, not
        // a tap - veto the single-tap scheduling at touchend (iOS delivers
        // touchend, not touchcancel, after a pan that started on a passive
        // surface, so without this a page scroll beginning on the playing
        // video would pause it 350ms after finger-lift). Latent for the
        // audio art since v1.21 - this fixes both surfaces. Deliberately
        // narrow: only the onSingleTap scheduling is gated, never the
        // skip/hold/double-tap paths (the reviewer's prescription).
        tapGestureMoved = true;
      }
    }, { passive: false });

    el.addEventListener('touchcancel', function () {
      clearTimeout(holdTimer);
      if (holdGestureLive || !holdLocked) releaseHold();
      abortMinimizeGesture(); // v1.362 R3: a cancel always springs back
      abortScrollDrag(); // v1.390.0: a cancel ends the scroll drag with no glide
    }, { passive: true });

    el.addEventListener('touchend', function (e) {
      if (inNativeControlsMode()) return;
      notePlayerLift(); // v1.362.2 (D5): the media:play line's g= counts from this lift
      clearTimeout(holdTimer);
      // v1.362: a claimed pull ends here (dock or spring back), never as a tap.
      if (minimizeClaimed) {
        e.preventDefault();
        lastTapTime = 0;
        finishMinimizeDrag(e);
        return;
      }
      // v1.390.0: a claimed scroll drag ends here (a glide, or nothing), never as a tap.
      if (scrollDragClaimed) {
        if (e.cancelable) e.preventDefault();
        lastTapTime = 0;
        finishScrollDrag(e);
        return;
      }
      scrollDragLive = false;
      minimizeGestureLive = false;
      if (holdActive && holdGestureLive) {
        e.preventDefault();
        holdGestureLive = false;
        if (!holdLocked) releaseHold();
        lastTapTime = 0;
        scrollTouchCaught = false;
        return;
      }
      // v1.390.0: the lift of the touch that stopped a glide is no tap and no pause (after the hold release above,
      // which a long press on a glide still needs)
      if (scrollTouchCaught) {
        scrollTouchCaught = false;
        if (e.cancelable) e.preventDefault();
        lastTapTime = 0;
        return;
      }
      var touch = e.changedTouches[0];
      var rect = el.getBoundingClientRect();
      var onLeft = (touch.clientX - rect.left) < rect.width / 2;
      var now = Date.now();
      var gesture = classifyTapGesture({
        now: now,
        lastTapTime: lastTapTime,
        lastTapLeft: lastTapLeft,
        onLeft: onLeft,
        doubleTapMs: DOUBLE_TAP_MS,
        // v1.140: a hot chain makes EVERY tap a skip (see the classifier);
        // the moved-veto is applied INLINE right here (`!tapGestureMoved &&`)
        // - a drag never chains.
        skipChainActive: !tapGestureMoved && now < skipChainUntil,
      });
      if (gesture === 'skip-back' || gesture === 'skip-fwd') {
        e.preventDefault();
        if (onSingleTap) cancelPendingArtTap(); // the pending single-tap toggle from this double-tap's FIRST half must never fire
        skip(gesture === 'skip-back' ? -SKIP_SECONDS : SKIP_SECONDS);
        lastTapTime = 0;
        // v1.140: EVERY skip (the pairing double AND each chain tap) arms/
        // refreshes the chain window - the run keeps going as long as taps
        // keep landing.
        skipChainUntil = now + SKIP_CHAIN_MS;
        guardMinimizeTap(skipChainUntil); // v1.362.1 gate r1: a chain tap at the chevron's spot still skips
      } else {
        lastTapTime = now;
        lastTapLeft = onLeft;
        guardMinimizeTap(now + DOUBLE_TAP_MS); // v1.362.1 gate r1: the pairing window runs from this lift
        if (shouldArtSingleTapAct(state, onSingleTap) && !tapGestureMoved) {
          // Suppress the synthetic 'click' the browser would otherwise
          // dispatch after this touchend -- the tap is handled entirely by
          // the debounced timer below, so a stray synthetic click could
          // otherwise double-fire the toggle. Since v1.134 `#media-player`
          // passes an `onSingleTap` (videoSingleTapOrReveal) and takes this
          // branch too, so a video tap never synthesizes a click either
          // (v1.362.1: why a chevron revealed by this touch never receives
          // it).
          //
          // v1.21 FIX A (post-post-gate correction): gated to
          // `state === STATE_FULL` via `shouldArtSingleTapAct` -- while
          // DOCKED, this branch must NOT preventDefault/arm the toggle, so
          // the tap's synthetic 'click' is left to bubble to
          // `#player-dock`'s tap-to-expand handler, restoring docked-audio
          // tap-to-expand on touch (a regression FIX 1 introduced by running
          // this branch unconditionally). Video (`#media-player`, no
          // `onSingleTap`) is unaffected either way.
          e.preventDefault();
          scheduleArtSingleTap(onSingleTap);
        }
      }
    }, { passive: false });
  }

  // ---- transcode ("Preparing video") overlay ---------------------------------

  function showTranscodeOverlay() {
    if (transcodeOverlay) transcodeOverlay.style.display = 'flex';
  }
  function hideTranscodeOverlay() {
    if (transcodeOverlay) transcodeOverlay.style.display = 'none';
  }
  function showTranscodeFailed() {
    if (transcodeSpinner) transcodeSpinner.classList.add('failed');
    if (transcodeTitle) transcodeTitle.textContent = 'Could not prepare this video';
    if (transcodeMessage) transcodeMessage.textContent = 'FileTube was unable to convert this file to a playable format. The original may be corrupt or use an unsupported codec.';
  }

  // Poll the server until the MP4 transcode is ready, then load and play it.
  // `gen` pins this poll chain to the load() call that started it -- if a
  // newer load()/close() has since run, `gen !== loadGeneration` and the poll
  // silently stops, so a stale poll for a PREVIOUS media can never touch the
  // (by-then-different) live host.
  function pollTranscodeUntilReady(gen, id) {
    if (gen !== loadGeneration || state === STATE_CLOSED) return;
    // v1.196: the status + rendition URLs come from the load's descriptor for a
    // non-video source (a TV episode polls /api/tv/episode/:id and plays
    // /tvepisode/:id); ordinary videos carry neither, so they keep /api/videos +
    // /video byte-identically. A source-typed load never touches the video routes.
    var statusUrl = (currentData && currentData.statusUrl) || ('/api/videos/' + id);
    var readySrc = (currentData && currentData.streamSrc) || ('/video/' + id);
    fetch(statusUrl)
      .then(function (res) { return res.json(); })
      .then(function (data) {
        if (gen !== loadGeneration || state === STATE_CLOSED) return;
        if (data.transcodeStatus === 'ready') {
          awaitingTranscode = false;
          hideTranscodeOverlay();
          mediaPlayer.style.display = 'block';
          // v1.399.0: under nativeVideo the ready rendition is native's (the claim refused it while it was transcoding, so the
          // overlay above could show); in a browser the claim is inert and the element plays it, as before
          if (nativeAudioClaim(id, Object.assign({}, currentData || {}, { transcodeStatus: 'ready' }))) applyNativeVideoClaim();
          else mediaPlayer.src = readySrc;
          handleResumePlayback(gen, id);
          return;
        }
        if (data.transcodeStatus === 'failed') {
          showTranscodeFailed();
          return;
        }
        var pct = Math.round(data.transcodeProgress || 0);
        if (transcodeTitle) {
          transcodeTitle.textContent = pct > 0 ? 'Preparing this video… ' + pct + '%' : 'Preparing this video…';
        }
        transcodePollTimer = setTimeout(function () { pollTranscodeUntilReady(gen, id); }, 2000);
      })
      .catch(function (e) {
        console.error('Error polling transcode status:', e);
        if (gen === loadGeneration && state !== STATE_CLOSED) {
          transcodePollTimer = setTimeout(function () { pollTranscodeUntilReady(gen, id); }, 5000);
        }
      });
  }

  // ---- resume (auto-resume + toast, UI pass D8.2) + progress saving ---------------------------------------

  // Resume playback at `progress` seconds -- THE seek every resume path takes (UI pass
  // D8.2: the plain-video auto-resume, announced or quiet, the podcast / tv / long music
  // resumes and the chapter-track seek; the toast is shown separately). Handles the
  // desktop live-transcode case exactly like the old overlay's Resume button
  // handler does (a live-transcode source must be RESTARTED at the target
  // offset, not merely seeked).
  function resumeDirectly(progress) {
    if (liveMode) {
      startLiveStream(progress, true);
    } else {
      mediaPlayer.currentTime = progress;
      autoStart();
    }
  }

  // v1.334 (Dean: "tapping an iOS PWA notification and having it launch the app, go to the music page,
  // but not actually launch the song"; plan 2026-09-25-pocket-open-ask-sticker-light, item 3): the LOAD's
  // auto-start. iOS refuses an audible play() with no user gesture behind it (WebKit
  // MediaElementSession::playbackStateChangePermitted -> NotAllowedError), and a page a notification
  // opened never had one - the refusal used to be swallowed here, leaving a paused player that looked
  // broken. Both outcomes now land in the ?debugLifecycle=1 log (Dean's D9: why it sometimes works), and a
  // refusal raises the flag the skin's "Tap to play" cue reads (skin-surface.js); the element's own
  // 'play', the next load (teardownMediaState) and close() lower it.
  var autoStartRefused = false;
  function setAutoStartRefused(on) {
    on = !!on;
    if (autoStartRefused === on) return;
    autoStartRefused = on;
    if (on) coverDrop('autostart-refused'); // v1.406.0 gate r1 (adversary W1 = qa W2): the element's own poster + play button show, never a still cover
    try { document.dispatchEvent(new CustomEvent('filetube:autostart', { detail: { refused: on } })); } catch (_) { /* no CustomEvent: the next paint reads the flag */ }
  }
  function autoStartCtx() {
    var ua = null;
    try { ua = (typeof navigator !== 'undefined' && navigator.userActivation) || null; } catch (_) { ua = null; }
    var since = 0;
    try { since = Math.round(performance.now()); } catch (_) { since = 0; }
    // a notification's page never had a tap ("never"); the page's age tells a cold launch from a warm one
    return 'tap ' + (ua ? (ua.hasBeenActive ? 'had' : 'never') : 'n/a') + ' · page ' + since + 'ms';
  }
  function autoStart() {
    var naf = nativeAudioApi();
    if (naf && typeof naf.lastClaimFollowed === 'function' && naf.lastClaimFollowed()) return; // v1.397.0: a follow - native already plays (an audio.play here was the redundant intent)
    var gen = loadGeneration;
    var p;
    notePlayVia('autostart'); // v1.362.2 (D5)
    try { p = mediaPlayer.play(); } catch (e) { p = Promise.reject(e); }
    Promise.resolve(p).then(function () {
      recordLifecycleEvent('autostart:ok', { detail: autoStartCtx() });
    }, function (err) {
      var name = (err && err.name) || 'Error';
      recordLifecycleEvent('autostart:refused', { detail: name + ' · ' + autoStartCtx() });
      // only iOS's no-gesture refusal, only for THIS load, only while still paused (an AbortError is a
      // newer load replacing this one, not a refusal)
      if (name === 'NotAllowedError' && gen === loadGeneration && mediaPlayer.paused) setAutoStartRefused(true);
    });
  }

  function handleResumePlayback(gen, id) {
    if (gen !== loadGeneration || awaitingTranscode) return;
    // v1.397.0: an ADOPTION follow (a fresh page took what native already plays, where it is): no progress read, no seek, no
    // autostart. Native's own ADVANCE follow keeps the browser's resume rule below (the read, then the seek through the proxy
    // when the rule says resume - a podcast picks up where it was, a long track too) and skips only the autostart (autoStart):
    // native is already playing (gate r1 adversary S-A, gate r2 qa W-r2-1).
    var naf = nativeAudioApi();
    if (naf && typeof naf.lastClaimFollowed === 'function' && naf.lastClaimFollowed() === 'adopt') { savedProgress = 0; return; }
    // Bug-fix (v1.17.0 two-reviewer gate, FR-4b leak): read the PER-LOAD
    // snapshot captured at load START (`loadAutoplayAdvance`), NOT the
    // module-level `autoplayAdvancePending` global -- the global is already
    // consumed/reset by `load()` itself the instant this load began (see the
    // comment above `autoplayAdvancePending`'s declaration), so it would be
    // long gone (or worse, belong to a DIFFERENT, since-started load) by the
    // time this runs, if this is the post-transcode re-entry into
    // `handleResumePlayback` from `pollTranscodeUntilReady`. The
    // `gen !== loadGeneration` guard just above ensures this only ever reads
    // `loadAutoplayAdvance` while it still reflects THIS load.
    var autoplayAdvance = loadAutoplayAdvance;
    // v1.39.0: a book-TTS item has no /api/progress row (synthetic id; its
    // progress is the reader's own /api/books/:id/progress). Skip the read +
    // the resume overlay entirely and go straight to a fresh auto-play, so a
    // stray/aliased row can never surface a "Resume at…" prompt over narration.
    if (currentData && currentData.suppressProgress) {
      savedProgress = 0;
      if (liveMode) startLiveStream(0, true);
      else autoStart();
      return;
    }
    // v1.221 chapter-albums: a VIRTUAL chapter-track streams the shared file and
    // seeks on load. v1.222: it RESUMES where you left off - if the recent entry
    // carried chapterResumeSec (the saved absolute file position, set only on the
    // chapter you were in), seek there; otherwise start at the chapter head (a
    // direct tap on any other chapter, or a never-played file). Seek via
    // resumeDirectly (currentTime + play), the same path resume uses.
    if (currentData && typeof currentData.chapterStartSec === 'number') {
      savedProgress = 0;
      var chapterSeek = (typeof currentData.chapterResumeSec === 'number')
        ? currentData.chapterResumeSec
        : currentData.chapterStartSec;
      // v1.344.2 (Dean's ruling): a Watch -> Listen handoff from a PAUSED video stays paused -
      // seek only, no auto-start (music.js handoffPaused sets startPaused; liveMode never hands off).
      if (currentData.startPaused === true && !liveMode) { mediaPlayer.currentTime = chapterSeek; return; }
      resumeDirectly(chapterSeek);
      return;
    }
    // v1.344.2: Listen -> Watch on a chaptered file carries the chapter row's live place, and a pause,
    // instead of the saved-progress ladder (a handoff is not a resume: no toast).
    if (loadBaseHandoff && !liveMode) {
      savedProgress = loadBaseHandoff.t;
      if (loadBaseHandoff.paused) mediaPlayer.currentTime = loadBaseHandoff.t;
      else resumeDirectly(loadBaseHandoff.t);
      return;
    }
    // v1.352 L1: an explicit start (`&t=`) OVERRIDES the saved position: no progress read, no
    // "Resumed at" toast. At or past the end starts at 0; an end only known once the metadata loads is
    // checked then.
    if (loadStartAt !== null) {
      savedProgress = 0;
      var explicitStart = resolveExplicitStart(loadStartAt, currentData && currentData.duration);
      resumeDirectly(explicitStart);
      if (explicitStart > 0 && !liveMode) {
        var clampStart = function () {
          mediaPlayer.removeEventListener('loadedmetadata', clampStart);
          if (gen !== loadGeneration) return;
          if (resolveExplicitStart(explicitStart, mediaPlayer.duration) === 0) mediaPlayer.currentTime = 0;
        };
        mediaPlayer.addEventListener('loadedmetadata', clampStart);
      }
      return;
    }
    // v1.44 music: read from the music coalescer and apply the SMART-RESUME
    // rule instead of the video resume toast -- a song restarts from the top,
    // a >10-min track resumes mid-track. No "Resume at…" prompt for music.
    var progressReadBase = (currentData && typeof currentData.progressEndpoint === 'string' && currentData.progressEndpoint) || '/api/progress';
    if (currentData && currentData.resumeMode === 'music') {
      readSavedProgress(progressReadBase, id)
        .then(function (data) {
          if (gen !== loadGeneration) return;
          savedProgress = data.timestamp || data.position || 0;
          var resume = savedProgress > 0 && shouldResumeMidTrack({ durationSeconds: currentData.duration });
          if (resume) resumeDirectly(savedProgress);
          else { savedProgress = 0; autoStart(); }
        })
        .catch(function () { autoStart(); });
      return;
    }
    // v1.69 podcasts: ALWAYS resume, silently - an episode is long-form by
    // nature, so the music >10-min smart-resume rule deliberately does NOT
    // apply (a 35-minute episode resumes at 34:50, never restarts), and the
    // video "Resume at…" overlay never appears (the music no-prompt posture).
    if (currentData && currentData.resumeMode === 'podcast') {
      readSavedProgress(progressReadBase, id)
        .then(function (data) {
          if (gen !== loadGeneration) return;
          savedProgress = data.position || data.timestamp || 0;
          if (savedProgress > 5) resumeDirectly(savedProgress);
          else { savedProgress = 0; autoStart(); }
        })
        .catch(function () { autoStart(); });
      return;
    }
    // v1.196 TV: an episode's resume position rode the descriptor already (from
    // GET /api/tv/episode/:id) - so resume WITHOUT a second fetch, and never hit
    // /api/progress. Long-form like a podcast: resume silently past 5s, else start
    // fresh; never the video "Resume at…" overlay.
    if (currentData && currentData.resumeMode === 'tv') {
      savedProgress = Number(currentData.progress) || 0;
      if (savedProgress > 5) resumeDirectly(savedProgress);
      else { savedProgress = 0; autoStart(); }
      return;
    }
    fetch('/api/progress/' + id)
      .then(function (res) { return res.json(); })
      .then(function (data) {
        if (gen !== loadGeneration) return;
        savedProgress = data.timestamp || 0;
        // D2 (v1.24.0, T13): read the configurable threshold LIVE, right at
        // this decision point -- see getStoredResumeThreshold's comment.
        var threshold = getStoredResumeThreshold();
        // resolveResumeStart is the one decision (v1.363: the mode and the countdown config are
        // read LIVE here, like the threshold). Auto mode: real saved progress RESUMES through
        // the existing seek (resumeDirectly) and an announced one shows the "Resumed at" toast
        // (never while DOCKED: the D3 rule). Ask mode: an announced one opens PAUSED at 0 with
        // the "Resume playback?" prompt (R3: never in the dock, it resumes there).
        var cdConfig = getStoredResumeCountdownConfig();
        var start = resolveResumeStart({
          savedProgress: savedProgress, autoplayAdvance: autoplayAdvance, threshold: threshold, dockState: state,
          mode: getStoredResumeMode(), countdown: { enabled: cdConfig.enabled, action: cdConfig.action, seconds: getStoredResumeCountdownSeconds() },
        });
        if (start.action === 'prompt') {
          showResumePrompt(gen, savedProgress);
        } else if (start.action === 'resume') {
          resumeDirectly(savedProgress);
          if (start.toast) showResumeToast(gen, savedProgress);
        } else if (start.restart) {
          // the instant countdown's "Start from beginning" (length 0): the button's own path, no prompt
          startOverFromZero();
        } else if (liveMode) {
          startLiveStream(0, true);
        } else {
          // v1.23.6 (Dean): auto-start on load for MOBILE too, not just
          // desktop -- picking a song/video just plays, no manual tap needed.
          // On iOS a play may be refused: a page no tap ever touched (a
          // notification's) has no gesture at all, and a tap's gesture is
          // forwarded across its fetches only for a while (WebKit
          // maximumIntervalForUserGestureForwardingForFetch) -> autoStart logs it and raises
          // the refused flag (v1.334: the skin's "Tap to play" cue); once the
          // user has tapped play once, the persistent <video> is unlocked and
          // every later pick auto-plays. The saved-progress branch above resumes
          // through resumeDirectly, which auto-starts the same way (UI pass S3, D8.2).
          autoStart();
        }
      })
      .catch(function (e) {
        console.error('Error fetching progress:', e);
      });
  }

  // v1.413.0 offline view (plan D5): the saved-position read of a music or podcast load. Online it is the same fetch it always was
  // (window.FileTube.data is absent); on the offline page FileTube.data (public/js/offline-data.js) answers it from the app's library
  // snapshot, because that page never calls /api.
  function readSavedProgress(base, id) {
    var data = window.FileTube && window.FileTube.data;
    if (data && typeof data.progressFor === 'function') return data.progressFor(base, id);
    return fetch(base + '/' + id).then(function (res) { return res.json(); });
  }

  function startProgressSaver() {
    if (progressInterval) clearInterval(progressInterval);
    progressInterval = setInterval(function () {
      // v1.27.0: checks activeMediaElement() (not a hardcoded mediaPlayer)
      // so progress saves continue against the audio clock while
      // BACKGROUND_AUDIO -- mediaPlayer itself is deliberately paused
      // during a handoff (see attemptBackgroundAudioHandoff), so the old
      // `!mediaPlayer.paused` check would otherwise have stopped saving the
      // instant a handoff succeeded.
      var el = activeMediaElement();
      if (el && !el.paused && currentAbsTime() > 0) {
        saveProgressToServer(currentAbsTime());
      }
    }, 4000);
  }

  // Clears the interval only -- no save. Split out from `stopProgressSaver`
  // (below) so the 'ended' handler can stop the ticking saver WITHOUT
  // re-saving the just-ended position (see C2 remediation comment on the
  // 'ended' listener in wireHostListeners).
  function clearProgressInterval() {
    if (progressInterval) {
      clearInterval(progressInterval);
      progressInterval = null;
    }
  }

  // Used by the 'pause' listener: stop the ticking saver AND persist the
  // current position one last time, so a mid-playback pause never loses up
  // to 4s of progress to the interval's own cadence.
  function stopProgressSaver() {
    clearProgressInterval();
    if (mediaPlayer && currentAbsTime() > 0) {
      // v1.78: this final save doubles as the explicit pause BEACON. It is
      // the one place the user genuinely paused, so it is the only place that
      // flips presence to 'paused' - which is why the card can show its paused
      // headline ("Paused watching/listening on iPhone") instantly instead of
      // waiting out the 15s active TTL.
      //
      // Deliberately NOT marked on the background-lifecycle checkpoints: when
      // a video hands off to background AUDIO the media keeps playing, and
      // those paths save progress while playback continues. Marking them
      // paused would lie about a phone that is still playing in someone's
      // pocket. If the app is killed outright no beacon arrives at all, and
      // the server's active-TTL decay covers it (AC3).
      saveProgressToServer(currentAbsTime(), { presenceState: 'paused' });
    }
  }

  // v1.339 R1 (T-C3): the OUTGOING item's final position, saved by teardownMediaState and
  // close() BEFORE they pause and empty the element. The 'pause' listener above cannot do it
  // for them: the pause event is queued as a task, and by the time it runs the element's
  // `load()` has reset currentTime to 0 (and load()/close() have moved currentId on), so
  // stopProgressSaver's `> 0` gate skipped it and the resume point stayed up to one 4s
  // interval behind on every switch. Same gate as the interval saver: only a PLAYING
  // element (a paused one was already saved by its own pause; an ended one is paused at 0,
  // the C2 "ended saves 0" semantics). Must run while currentId/liveOffset/bgAudioState
  // still describe the outgoing item.
  function saveOutgoingPosition(opts) {
    var el = activeMediaElement();
    if (!el || el.paused) return; // (no currentId -> saveProgressToServer's own guard refuses)
    var t = currentAbsTime();
    if (!(t > 0)) return;
    saveProgressToServer(t, opts);
  }

  // `opts.keepalive` (bug-fix, v1.17.0 two-reviewer gate, FR-5): when true,
  // adds `keepalive: true` to the fetch so the request survives the page
  // being torn down mid-flight (see `handleBackgroundLifecycle` above, the
  // ONLY call site that passes it). Every other call site is unaffected --
  // omitting `opts` (or `opts.keepalive`) reproduces the exact prior
  // request shape/behavior.
  function saveProgressToServer(time, opts) {
    if (!currentId) return;
    if (nativeActive()) return; // v1.397.0 (D8): native posts positions and plays itself to the same routes
    // v1.38.3: a book-TTS item is not a db.metadata media item -- its id is
    // synthetic and its progress is the reader's own (/api/books/:id/progress).
    // Never write /api/progress rows for it.
    if (currentData && currentData.suppressProgress) return;
    // v1.222: a virtual chapter-track's id (`<file>::c<idx>`) is not a media id, so
    // it saves under the BASE FILE id (currentData.baseMediaId) instead - a real
    // media id, and `time` is ALREADY the file-absolute position (we seek to the
    // chapter and play the whole file), so the file records its true position:
    // the chapter-album lands in Recently played and resumes. A chapter track
    // always carries baseMediaId; only if it were somehow missing do we skip
    // (never POST the synthetic id, which would 404).
    var isChapterSave = currentData && typeof currentData.chapterStartSec === 'number';
    if (isChapterSave && !(currentData && currentData.baseMediaId)) return;
    var saveId = isChapterSave ? currentData.baseMediaId : currentId;
    var body = {
      id: saveId,
      timestamp: time,
      duration: (mediaPlayer && isFinite(mediaPlayer.duration) ? mediaPlayer.duration : 0) || (currentData && currentData.duration) || 0,
    };
    // The same surface reports the seconds actually played (the server's feed route checks them again for a fresh card).
    if (currentData && typeof currentData.playedSec === 'function') {
      try { var played = Number(currentData.playedSec()); if (isFinite(played) && played >= 0) body.playedSec = Math.round(played * 10) / 10; } catch (_) { /* no report */ }
    }
    // v1.78 device handoff: the presence piggyback. THIS is the one write site
    // for all three player-carried kinds (video, podcast episode, music track
    // -- they differ only by `progressEndpoint` below), so attaching here
    // covers every kind exactly once. Any future writer that bypasses this
    // function would silently have no presence, which is the v1.41.4 scar
    // read in reverse -- keep this the only progress POSTer.
    //
    // All three fields are OPTIONAL server-side: a client that cannot mint an
    // id (no crypto, no storage) simply keeps sending the pre-v1.78 body and
    // keeps working, minus the handoff card.
    var deviceId = (window.FileTube && typeof window.FileTube.getDeviceId === 'function')
      ? window.FileTube.getDeviceId()
      : '';
    if (deviceId) {
      body.deviceId = deviceId;
      body.deviceLabel = window.FileTube.getDeviceLabel();
      // The ordering token (server-side: `at`). It is THIS device's clock, and
      // it only ever orders THIS device's own events, so clock skew between
      // devices is irrelevant -- see lib/presence/store.js's record().
      body.presenceAt = Date.now();
      // Set only by the pause path (`stopProgressSaver`). Absent = a live
      // play ping.
      if (opts && opts.presenceState) body.presenceState = opts.presenceState;
      // v1.304 handoff modality: stamp which surface this playback is on (watch
      // vs listen) so the handoff card resumes in the matching player and reads
      // "Listening"/"Watching". Derived from the loaded item's resumeMode; this
      // is the ONE ping writer, so every kind is covered exactly once.
      body.presenceSurface = presenceSurfaceForResumeMode(currentData && currentData.resumeMode);
    }
    // v1.380.0 (Feed polish, R5 / D7): a surface may hold ALL of this item's progress writes behind a gate (the Feed does for a card
    // the viewer had not started: nothing is saved until a minute of actual playback). THIS is the one progress POSTer, so
    // the gate sits where every write passes - the periodic ping, the pause / background checkpoint, a seek, the end.
    if (currentData && typeof currentData.progressGate === 'function') {
      var gateOpen = false;
      try { gateOpen = currentData.progressGate() === true; } catch (_) { gateOpen = false; }
      if (!gateOpen) return;
    }
    // v1.382.0: a Feed card played From the beginning never saves its item below its saved place (placeFloorAllows)
    var floorCheck = placeFloorAllows(placeFloor, saveId, time);
    placeFloor = floorCheck.floor;
    if (!floorCheck.allow) return;
    var fetchOpts = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    };
    if (opts && opts.keepalive) fetchOpts.keepalive = true;
    // v1.44 music: a music track's progress belongs to the music coalescer
    // (/api/music/progress -> db.music.tracks), not the video coalescer. The
    // override is set only for music items; video/audio-library items keep the
    // default. The music route accepts the same {id,timestamp,duration} body.
    var progressEndpoint = (currentData && typeof currentData.progressEndpoint === 'string' && currentData.progressEndpoint) || '/api/progress';
    fetch(progressEndpoint, fetchOpts).catch(function (e) {
      console.error('Error auto-saving progress:', e);
    });
  }

  // v1.34 T2 (Dean, desktop CC sync): keep the caption <track> aligned with
  // the LIVE-transcode timeline. The ffmpeg pipe restarts its clock at 0 on
  // every `?t=` reload while the sidecar's cue times are absolute -- so
  // after any live seek, cue matching would drift by exactly
  // `liveOffset` seconds. The server shifts cues on demand (`?offset=`,
  // lib/subtitles.js shiftVttCues); this re-points the track at the matching
  // document and re-asserts the user's CC on/off choice across the src swap.
  function syncCcTrackToLiveOffset() {
    if (!ccTrack || !currentId) return;
    if (!(currentData && currentData.hasSubtitles)) return;
    var base = '/api/subtitles/' + currentId;
    var url = liveOffset > 0 ? base + '?offset=' + liveOffset : base;
    if (ccTrack.getAttribute('src') === url) return;
    var prevMode = ccTrack.track ? ccTrack.track.mode : null;
    ccTrack.src = url;
    if (ccTrack.track && prevMode) ccTrack.track.mode = prevMode;
  }

  // (Re)start a desktop live transcode at t seconds into the source.
  function startLiveStream(t, autoplay) {
    liveOffset = Math.max(0, Math.floor(t || 0));
    syncCcTrackToLiveOffset(); // v1.34 T2: see above
    mediaPlayer.style.display = 'block';
    mediaPlayer.src = '/video/' + currentId + '?live=1&t=' + liveOffset;
    mediaPlayer.load();
    if (autoplay) mediaPlayer.play().catch(function () {});
  }

  // ---- autoplay-next (FR-3, T3) -----------------------------------------------
  //
  // Fires from the SAME 'ended' event T2 already wired (see wireHostListeners
  // below -- this is registered as its OWN listener alongside the existing
  // two, so the existing progress-save-0 / setPlaybackState('none') behavior
  // is completely unchanged whether this is on or off). Reads the persisted
  // server setting fresh on every 'ended' (cheap; 'ended' is a rare event) so
  // a change made on the Settings page while a video is playing elsewhere
  // takes effect on the very next 'ended', with no page reload required.
  //
  // Re-derives the SAME ordered "playlist" + neighbor the watch view's own
  // Prev/Next controls use (deriveOrderedIds/computeNeighbors, common.js,
  // FR-2) from the full library + the persisted `filetube_sort` -- using the
  // identical two pure functions (not a re-implementation) is what guarantees
  // this can never disagree with what Prev/Next show, and it works whether
  // the player is FULL (on the watch page) or DOCKED (browsing elsewhere)
  // when the video ends, since it only reads `currentId` (this controller's
  // own state), never anything from the watch view's DOM.
  //
  // At the end of the order (no nextId) this is a deliberate no-op -- no
  // wrap-around, matching FR-2's Next-disabled behavior exactly.
  //
  // iOS caveat: navigating on 'ended' rides the user-gesture chain that
  // started this playback, so the resulting load is generally allowed to
  // autoplay same as any other in-app watch-page load -- but the existing
  // desktop-only autoplay gate in handleResumePlayback() above still applies
  // to the NEXT video's fresh-start (savedProgress <= 5) case exactly as it
  // would for any other navigation (a related-card click, Prev/Next, a fresh
  // watch load): this deliberately does NOT special-case mobile to re-enable
  // autoplay THERE (that would regress the "no general mobile initial-load
  // autoplay" hard constraint). FR-4b (T3) is a narrower exception: when the
  // NEXT video has real saved progress (>5s), `autoplayAdvancePending` (set
  // just below) suppresses the resume announcement (the toast) and resumes directly on
  // EVERY platform -- this is a deliberate, already-in-motion autoplay
  // action continuing itself, not a general initial-load autoplay, so it
  // isn't the case the mobile gate exists to prevent. Whichever play() call
  // the next media's own load ends up attempting is already wrapped in
  // `.catch(() => {})` (mountInSlot/handleResumePlayback/startLiveStream
  // above) -- if iOS treats the gesture chain as lapsed by the time
  // navigate()'s fetch+swap completes and rejects the play(), that rejection
  // is swallowed exactly like every other best-effort play() in this file:
  // the next video ends up loaded and paused, never an error.
  //
  // C6 remediation (v1.16.0): the id whose neighbor we want is CAPTURED here,
  // at 'ended' time (the video that just finished) -- not re-read off the
  // live `currentId` once the two awaited fetches (settings, videos) finally
  // resolve. A fast user nav in between (e.g. tapping a related card or
  // Prev/Next before this resolves) would otherwise change `currentId` out
  // from under this computation, jumping autoplay to the WRONG neighbor. If
  // `currentId` no longer matches the captured id by resolution time, the
  // controller has since moved on to different media -- this is a no-op
  // rather than acting on stale data.
  // v1.71 (gate W1): advance playback INTO a queue entry - ONE shared seam
  // for both ended flows (the video autoplay path and the trackNav podcast
  // path). Moves the server pointer, stashes the watch seed for MEDIA
  // entries only (a podcast projection must never prime a watch page it
  // will not visit), and navigates via the kind-derived queueEntryHref
  // (podcast -> /podcasts?play=, which resumes in the dock).
  function advanceIntoQueueEntry(queueNext) {
    fetch('/api/queue/pointer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uid: queueNext.uid }),
      keepalive: true,
    }).catch(function () { /* pointer re-syncs on the next queue read */ });
    var advanceHref = (window.FileTube && typeof window.FileTube.queueEntryHref === 'function')
      ? window.FileTube.queueEntryHref(queueNext)
      : '/watch.html?v=' + encodeURIComponent(queueNext.mediaId);
    if (window.FileTube && typeof window.FileTube.navigate === 'function') {
      // Seed stash is MEDIA-only: a podcast/track projection must never
      // prime a watch page it will not visit (v1.72: 'track' joins the
      // non-media kinds, so the guard names media positively).
      if (typeof window.FileTube.stashWatchSeed === 'function' && queueNext.item && (queueNext.kind || 'media') === 'media') {
        window.FileTube.stashWatchSeed(queueNext.item);
      }
      recordLifecycleEvent('autoplay:queue-advance', { detail: 'to=' + queueNext.mediaId });
      autoplayAdvancePending = true;
      immersiveCarryPending = true; // v1.130: a queue advance is a continuation - carry the immersive state
      window.FileTube.navigate(advanceHref);
    } else {
      window.location.href = advanceHref;
    }
  }

  function handleAutoplayNext() {
    // FR-7 (TF, v1.22.0, AC49): loop takes precedence over autoplay-advance
    // -- when loop is ON, the new loop listener below (registered alongside
    // this one in wireHostListeners) replays THIS item instead, so this
    // entire autoplay-advance path must short-circuit BEFORE doing any of
    // its own settings/videos fetches. Mirrors `resolveEndedAction`'s
    // `loop: true` -> `'repeat'` precedence exactly.
    if (loopApplies()) return;
    var endedId = currentId;
    if (!endedId) return;
    // v1.44 music: a music track advances through the CLIENT queue via the
    // registered trackNav handler (staying on /music), never the video
    // autoplay path (which navigates to /watch.html and consults the global
    // autoplayNext setting). Music autoplays through its queue by default.
    // v1.71 (gate W1): "one queue for all" makes podcast episodes queueable,
    // so this short-circuit can no longer bypass the queue outright. When
    // the ENDED item is the queue's now-playing entry (it was played FROM
    // the queue), the queue owns up-next (ruling 2) and the advance goes to
    // the queue's next entry - never silently back into the show list. An
    // episode playing OUTSIDE the queue (or any fetch failure) keeps the
    // trackNav flow exactly as before. Music's OUTCOME is unchanged (track
    // ids are never queueable, so the pointer can never match one), but
    // music's previously-synchronous advance now rides this queue round
    // trip too - the timing blast radius is tech-debt #90 (locked-phone
    // advance is on the device-probe list).
    if (currentData && currentData.autoAdvanceViaTrackNav) {
      var fallbackToTrackNav = function () {
        // v1.339 R1 (T-C2): every caller reaches here AFTER the /api/queue (and maybe the
        // /api/settings) await. A manual Next pressed during that window already loaded the
        // next track and re-registered nav around IT - advancing now would skip a second
        // track. Re-check here, in the one seam, so no caller can forget it.
        if (currentId !== endedId) return;
        if (trackNavHandlers && typeof trackNavHandlers.onNext === 'function') {
          immersiveCarryPending = true; // v1.130: an 'ended' trackNav advance is a continuation - carry the immersive state
          trackNavHandlers.onNext();
        }
      };
      fetch('/api/queue')
        .then(function (res) { return res.ok ? res.json() : null; })
        .catch(function () { return null; })
        .then(function (queue) {
          var entries = (queue && Array.isArray(queue.entries)) ? queue.entries : [];
          var pointerUid = (queue && typeof queue.pointerUid === 'string') ? queue.pointerUid : null;
          var pointerEntry = null;
          for (var i = 0; i < entries.length; i++) {
            if (entries[i] && entries[i].uid === pointerUid) { pointerEntry = entries[i]; break; }
          }
          var queueNext = computeQueueNext(queue);
          if (queuePointerMatchesPlaying(pointerEntry, endedId, currentData && currentData.baseMediaId) && queueNext && currentId === endedId) {
            // v1.72 (#91): SAME-kind advances stay unconditional (music/
            // podcasts autoplay through their own queue by default), but a
            // CROSS-KIND advance (podcast/track -> a VIDEO on the watch
            // page) consults the same autoplayNext setting the video path
            // has always honored - with it OFF, playback falls back to the
            // in-context trackNav flow instead of surprise-navigating into
            // another kind. An unreachable settings fetch counts as OFF
            // (the video path's exact posture).
            var sameKind = (queueNext.kind || 'media') === (pointerEntry.kind || 'media');
            if (sameKind) {
              advanceIntoQueueEntry(queueNext);
              return;
            }
            fetch('/api/settings')
              .then(function (res) { return res.ok ? res.json() : null; })
              .catch(function () { return null; })
              .then(function (settings) {
                // QA gate W3 (the C6 lesson, again): this extra hop opened
                // a window where the user starts DIFFERENT media before the
                // settings resolve - acting then would advance (moving the
                // server pointer) or trackNav-skip against the NEW context.
                // Re-check staleness after EVERY async hop, like the video
                // path below does.
                if (currentId !== endedId) return;
                if (settings && settings.autoplayNext) { advanceIntoQueueEntry(queueNext); return; }
                fallbackToTrackNav();
              });
            return;
          }
          fallbackToTrackNav();
        });
      return;
    }
    fetch('/api/settings')
      .then(function (res) { return res.ok ? res.json() : null; })
      .then(function (settings) {
        if (!settings || !settings.autoplayNext) return; // OFF (default) -- 'ended' behavior stays exactly as today
        // v1.63 (Dean ruling 2): the queue owns up-next. Consult it FIRST -
        // a waiting entry advances there (pointer moved server-side, seed
        // stashed, same navigate seam); exhausted/empty/unreachable falls
        // through to the browse-context flow below unchanged. Same stale
        // guard as that flow: the controller may have moved on while these
        // fetches ran (docked nav, manual click) - endedId is the truth.
        return fetch('/api/queue')
          .then(function (res) { return res.ok ? res.json() : null; })
          .catch(function () { return null; })
          .then(function (queue) {
            var queueNext = computeQueueNext(queue);
            if (queueNext && currentId === endedId) {
              advanceIntoQueueEntry(queueNext);
              return null; // queue consumed the advance
            }
            return runContextAdvance();
          });

        function runContextAdvance() {
        // Scope autoplay-advance to the CURRENT ITEM'S FOLDER, identical to the
        // Prev/Next buttons (watch.js) via the SAME parentFolder helper -- so
        // "next" means the same thing whether you tap Next or a video ends
        // (Dean: walk the item's folder, not the whole library).
        // v1.40.0 (Dean): when a browse context rode along with this item (set
        // by watch.js at load from the `?ctx=` the grid card carried), autoplay
        // advances through the SAME list/order the on-page Prev/Next use -- the
        // browsed folder/search/liked scope + sort + shuffle seed -- using the
        // server RESPONSE order verbatim (never deriveOrderedIds, which would
        // re-shuffle a `random` list). This runs off the controller's own state,
        // so it works even while docked on another page. Absent ctx falls
        // through to the pre-v1.40.0 parent-folder behavior below.
        var advanceRawCtx = (currentData && currentData.browseCtx) || '';
        var advanceBrowseCtx = decodeListContext(advanceRawCtx);
        var advanceUrl;
        if (advanceBrowseCtx) {
          advanceUrl = buildContextListUrl(advanceBrowseCtx, AUTOPLAY_ADVANCE_FULL_LIST_LIMIT);
        } else {
          var advanceFolder = parentFolder(currentData && currentData.filePath);
          // v1.30.0 T7: same paginated `{ items, ... }` shape + FULL-set
          // requirement as watch.js's Prev/Next (see
          // AUTOPLAY_ADVANCE_FULL_LIST_LIMIT, above) -- deriveOrderedIds needs
          // the ended item's folder-mates in full, or its next-in-order
          // neighbor could sit past a truncated page-1 boundary and autoplay
          // would silently stop advancing. (v1.139: the server still clamps
          // at MAX_LIMIT, so a >10k context IS a truncated prefix - the wrap
          // is completeness-gated there and truncation keeps the old visible
          // STOP, never a prefix-loop that would mask it.)
          var advanceBaseUrl = advanceFolder ? '/api/videos?root=' + encodeURIComponent(advanceFolder) : '/api/videos';
          var advanceSeparator = advanceBaseUrl.indexOf('?') !== -1 ? '&' : '?';
          advanceUrl = advanceBaseUrl + advanceSeparator + 'limit=' + AUTOPLAY_ADVANCE_FULL_LIST_LIMIT;
        }
        return fetch(advanceUrl)
          .then(function (res) { return res.json(); })
          .then(function (data) {
            if (currentId !== endedId) return; // controller has moved on -- stale, no-op
            // v1.72 (QA gate W1): the ctx list can be the MIXED /api/liked
            // now - autoplay must never advance /watch.html into a
            // track/episode/book id. Media-only, same filter as watch.js's
            // Prev/Next walk (kind undefined = a pre-kind media payload).
            var videos = (Array.isArray(data && data.items) ? data.items : [])
              .filter(function (it) { return it && (it.kind === undefined || it.kind === 'media'); });
            var orderedIds;
            if (advanceBrowseCtx) {
              orderedIds = videos.map(function (it) { return it && it.id; }); // server order verbatim
            } else {
              var sortKey = 'newest';
              try { sortKey = localStorage.getItem('filetube_sort') || 'newest'; } catch (_) { /* storage disabled -- fall back to newest */ }
              orderedIds = deriveOrderedIds(videos, sortKey);
            }
            var neighbors = computeNeighbors(orderedIds, endedId);
            // v1.139 (Dean, overturning the v1.30 no-wrap decision): the end
            // of a playlist/folder order WRAPS to its first item - guarded by
            // the pure helper (multi-item, ended-item-in-order, and gate W1's
            // completeness: the RAW pre-kind-filter item count vs the
            // server's total, so a >MAX_LIMIT truncated prefix never wraps).
            var rawItemCount = Array.isArray(data && data.items) ? data.items.length : 0;
            var listComplete = !(data && typeof data.total === 'number') || rawItemCount >= data.total;
            var advanceTargetId = resolveAutoplayAdvanceTarget(neighbors.nextId, orderedIds, endedId, listComplete);
            if (!advanceTargetId) return; // single-item/foreign-id/truncated -- no wrap, no-op
            if (window.FileTube && typeof window.FileTube.navigate === 'function') {
              // v1.52 gate C1 (both seats): the next item's FULL record is in
              // hand -- seed the next watch view so the most passive hop in
              // the app (autoplay advance) paints instantly instead of taking
              // the cold-skeleton path. No folderSettings here (the player has
              // none); a folder-display-name mapping difference is corrected
              // at hydration, disclosed in the exec plan.
              if (typeof window.FileTube.stashWatchSeed === 'function') {
                var nextItem = null;
                for (var vi = 0; vi < videos.length; vi++) {
                  if (videos[vi] && videos[vi].id === advanceTargetId) { nextItem = videos[vi]; break; }
                }
                if (nextItem) window.FileTube.stashWatchSeed(nextItem);
              }
              // FR-4b (T3): arm the one-shot flag IMMEDIATELY before
              // navigating -- consumed by the next video's own
              // handleResumePlayback (via shouldShowResumeOverlay) to skip
              // the resume toast for THIS specific advance only (UI pass D8.2).
              autoplayAdvancePending = true;
              immersiveCarryPending = true; // v1.130: autoplay-ended context advance is a continuation - carry the immersive state
              // v1.40.0: preserve the context so the NEXT autoplay hop keeps
              // walking the same list (pre-v1.40.0 this dropped it entirely).
              // advanceRawCtx is the DECODED value -> re-encode it for the URL.
              window.FileTube.navigate('/watch.html?v=' + encodeURIComponent(advanceTargetId) + (advanceRawCtx ? '&ctx=' + encodeURIComponent(advanceRawCtx) : ''));
            }
          });
        } // end runContextAdvance (v1.63: the pre-queue context flow, verbatim)
      })
      .catch(function (e) {
        console.error('Autoplay-next check failed:', e);
      });
  }

  // v1.27.0 (F2, two-reviewer gate): the shared 'ended' completion cascade.
  // Before this, mediaPlayer's completion behavior on 'ended' -- reset-to-0 +
  // one-shot progress-0 save (C2 remediation), `setPlaybackState('none')`,
  // loop-replay (FR-7), and autoplay-next (FR-3) -- was FOUR separate
  // `mediaPlayer`-only listeners with no counterpart on `bgAudioEl`. A video
  // that finished playing WHILE backgrounded (the hidden `<audio>` element is
  // the one actually running to completion, `mediaPlayer` itself sits paused
  // underneath -- see `attemptBackgroundAudioHandoff`) never fired 'ended' on
  // `mediaPlayer` at all, so none of the four behaviors ever ran: progress
  // stayed at ~100% forever (never reset to 0), the Media Session
  // `playbackState` stayed stuck on 'playing', loop silently never replayed,
  // and autoplay-next never advanced.
  //
  // Extracted into ONE function so `mediaPlayer`'s own 'ended' listener
  // (registered in `wireHostListeners`, replacing the four separate ones)
  // and the NEW `bgAudioEl` 'ended' listener (also in `wireHostListeners`,
  // gated on `bgAudioState === BACKGROUND_AUDIO`) share identical semantics
  // instead of two copies drifting apart. `el` is whichever element actually
  // fired 'ended' -- `mediaPlayer` in the ordinary (foreground) case,
  // `bgAudioEl` while backgrounded -- so loop-replay always replays via the
  // element that was ACTUALLY playing (never attempts to foreground the
  // video just to loop it while backgrounded).
  //
  // Registered at the exact same relative position mediaPlayer's four
  // listeners used to occupy (immediately before the still-separate
  // `loadedmetadata`/`updatePlayPauseUI`/`stopFillLoop` 'ended' listeners
  // below), so mediaPlayer's own observable 'ended' behavior -- including
  // its ordering relative to those other listeners -- is byte-for-byte
  // unchanged from before this extraction.
  //
  // Autoplay-next-while-backgrounded (F2 decision): `handleAutoplayNext`
  // itself performs a settings fetch -> a videos fetch -> a full
  // `window.FileTube.navigate()` SPA content swap for the next item -- a
  // multi-step, timer/fetch-dependent sequence that's exactly the kind of
  // work a backgrounded iOS tab is most likely to suspend PARTWAY through
  // (see WebKit's background-tab throttling of timers/fetches), which could
  // leave the SPA half-navigated with no foreground UI visible to notice or
  // recover it. The persistent-host machinery `navigate()` relies on is real
  // and shared with every other prev/next/autoplay path, but "safe when
  // foregrounded" is not the same guarantee as "safe mid-background" -- so
  // rather than risk a broken navigation nobody is looking at, this DEFERS
  // autoplay-advance to the next foreground swap-back via
  // `pendingAutoplayNextOnForeground` (consumed by
  // `handleForegroundSwapBack`, below) whenever `el` is `bgAudioEl`. By the
  // time that flag is consumed the app is back in the foreground and this is
  // an entirely ordinary `handleAutoplayNext()` call, no different from any
  // other 'ended' advance.
  // v1.41.12: the timeupdate-side half of the chapter loop. Interior chapter
  // boundaries never reach 'ended' -- this clamp wraps playback back to the
  // chapter start as the end boundary is crossed. Attached to BOTH media
  // elements (mediaPlayer + bgAudioEl) so a lock-screen/background-audio
  // session loops exactly like the foreground one; the activeMediaElement()
  // read keeps the two from double-firing meaningfully (the inactive element
  // isn't advancing). In liveMode the boundary is checked against
  // currentAbsTime() and the wrap routes through startLiveStream, the same
  // live-seek contract skip()/seekToChapter honor. The 0.05s epsilon absorbs
  // timeupdate's firing granularity without ever wrapping early enough to
  // clip audible content.
  // v1.41.12 gate W3: an EXPLICIT user seek that lands outside the loop
  // bounds DISARMS the loop -- "drag the seek bar to leave" is the natural
  // escape gesture and must win (pre-fix, the next timeupdate yanked
  // playback back within ~250ms, and a DOCKED item had no escape at all
  // because the chapters menu is hidden in the mini-player). Called from the
  // three explicit-seek commit points (scrub commit, skip(), digit jump)
  // with the ABSOLUTE target; the clamp's own wrap never routes through
  // here, so looping itself is unaffected. Controller-level (can't reach the
  // closure's updateChapterLoopIndicator), so it clears the button tint
  // directly, like teardownMediaState; the menu itself rebuilds on every
  // open, so a stale armed (∞) loop label can't survive to the next look.
  function disarmChapterLoopIfSeekOutside(targetAbs) {
    if (!chapterLoop) return;
    if (typeof targetAbs !== 'number' || !isFinite(targetAbs)) return;
    if (targetAbs < chapterLoop.start || targetAbs >= chapterLoop.end) {
      chapterLoop = null;
      if (chapterNowEl) chapterNowEl.classList.remove('chapter-looping');
    }
  }

  function enforceChapterLoop() {
    if (nativeActive()) return; // v1.397.0: a clip Item loops in native (loop 'one')
    if (!chapterLoop) return;
    if (liveMode) {
      if (currentAbsTime() >= chapterLoop.end) startLiveStream(chapterLoop.start, true);
      return;
    }
    var el = activeMediaElement();
    if (!el || el.seeking) return;
    if (el.currentTime >= chapterLoop.end - 0.05 && el.currentTime > chapterLoop.start) {
      el.currentTime = chapterLoop.start;
    }
  }

  function runEndedCompletionCascade(el, opts) {
    if (nativeActive()) return; // v1.397.0: native ends items and advances the queue itself (the proxy never fires 'ended')
    var backgrounded = !!(opts && opts.backgrounded);
    // v1.417.0: "End of chapter" stops here - nothing replays, resets or advances.
    // So does a timer that ran out, even when the chapter ended inside its fade.
    // v1.418.0: a chapter still being recorded comes in parts. The end of one is not the chapter's end: the reader's chain
    // (js/chapter-parts.js) puts the next one on, now or when it is made. A timer that ran out stops there all the same.
    var timedOut = sleepFade || (sleepTimer && sleepTimer.scope === sleepScope() && sleepTimer.at !== null && Date.now() >= sleepTimer.at);
    var moreToCome = !timedOut && currentData && typeof currentData.onSourceEnd === 'function' && currentData.onSourceEnd() === true;
    if (timedOut || (!moreToCome && sleepTimer && sleepTimer.scope === sleepScope() && sleepTimer.choice === 'end')) {
      clearSleepTimer();
      endSleepFade();
      clearProgressInterval();
      setPlaybackState('paused');
      return;
    }
    sleepBetween = Boolean(sleepTimer);
    if (moreToCome) return;
    // v1.41.12: an armed CHAPTER loop outranks everything below -- including
    // the whole-item loop toggle and autoplay-next (looping one album track
    // must never reset progress to 0, replay the whole item, or advance).
    // Only reachable when the looped chapter is the LAST one (end ===
    // duration -- interior boundaries are wrapped by enforceChapterLoop
    // before 'ended' can fire).
    if (chapterLoop) {
      prePauseCandidateAt = 0;
      if (liveMode) {
        startLiveStream(chapterLoop.start, true);
      } else if (el) {
        el.currentTime = chapterLoop.start;
        el.play().catch(function () {});
      }
      saveProgressToServer(chapterLoop.start);
      return;
    }
    // v1.27.2 gate fix: a natural end fires 'pause' BEFORE 'ended' (HTML
    // spec), and that pause is unsuppressed + visible + INLINE_VIDEO -- so
    // it just ARMED a pre-pause candidate. Left standing, a lock within the
    // candidate window of a video finishing (extremely natural timing)
    // would consume it and hand off from position 0 -- restarting the whole
    // item's audio on the lock screen against clear intent. An ended item
    // has nothing to hand off; kill the candidate here.
    prePauseCandidateAt = 0;
    // C2 remediation (v1.16.0): reset to 0 on 'ended', and do NOT re-save the
    // end position afterward -- clearProgressInterval() (unlike
    // stopProgressSaver()) only stops the ticking saver, so the just-written
    // 0 is the FINAL persisted value.
    saveProgressToServer(0);
    clearProgressInterval();
    if (!liveMode && el) el.currentTime = 0;
    setPlaybackState('none');
    // FR-7 (TF, v1.22.0, AC49): loop takes precedence over autoplay-advance.
    if (loopApplies()) {
      if (liveMode) {
        startLiveStream(0, true);
      } else if (el) {
        el.currentTime = 0;
        el.play().catch(function () {});
      }
      return; // loop wins -- never autoplay-advance (immediately or deferred) while looping
    }
    if (backgrounded) {
      pendingAutoplayNextOnForeground = true;
      return;
    }
    handleAutoplayNext();
  }

  // ---- FR-2 (T2, v1.21.0): custom blocky control bar -------------------------
  //
  // Replaces the native <audio>/<video controls> bar (unstyleable -- the
  // pure-white-in-dark-mode + rounded/derpy look) with app-owned markup
  // themed entirely off the era CSS variables (see style.css's "v1.21 FR-2"
  // section). Every listener that drives it is wired exactly once, from
  // wireHostListeners() below, so the bar rides the persistent host across
  // FULL/DOCKED/CLOSED "by construction" -- same guarantee every other
  // listener in this file already has.

  // ---- play/pause ----------------------------------------------------------

  function updatePlayPauseUI() {
    if (!ppBtn || !mediaPlayer) return;
    var wait = sourceTransport(null);
    var playing = wait === null ? !mediaPlayer.paused && !mediaPlayer.ended : wait;
    ppBtn.classList.toggle('is-playing', playing);
    ppBtn.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    ppBtn.setAttribute('aria-pressed', playing ? 'true' : 'false');
  }

  function togglePlayPause(via) {
    if (!mediaPlayer) return;
    notePlayVia(via); // v1.362.2 (D5): the media:play / media:pause line names this source
    // v1.27.2 gate fix (belt-and-braces with the host-level gesture capture
    // in wireHostListeners): an explicit in-app toggle is a user gesture --
    // stamp it so handlePossibleIOSPrePauseHandoff never arms a pre-pause
    // candidate for the pause it causes.
    lastUserGestureAt = Date.now();
    if (sourceTransport('toggle') !== null) return;
    if (mediaPlayer.paused) {
      var gen = loadGeneration;
      mediaPlayer.play().catch(function (err) {
        // v1.352 W0: a play the browser refuses for want of a click raises the same flag a load's
        // refused autoStart does (the v1.334 rule: NotAllowedError only, this load only, still paused),
        // so a play/pause sent from a phone reports blocked instead of silently doing nothing.
        if (err && err.name === 'NotAllowedError' && gen === loadGeneration && mediaPlayer.paused) setAutoStartRefused(true);
      });
    } else mediaPlayer.pause();
  }

  // v1.21 FIX 1 (post-gate hardening): the audio cover-art surface's actual
  // single-tap/single-click play-pause action -- factored so both the
  // `#audio-bg-art` 'click' listener (mouse path) and
  // `wireSkipHoldGestures`'s `onSingleTap` callback (touch path) invoke the
  // IDENTICAL toggle-then-flash-glyph behavior via `scheduleArtSingleTap`,
  // rather than two independently-written copies drifting apart.
  function toggleArtPlayPause(via) {
    if (!mediaPlayer) return;
    var willPlay = mediaPlayer.paused;
    togglePlayPause(via || 'art-tap');
    flashArtGlyph(willPlay);
  }

  // v1.120 gate round: the cover-art single-tap action. In the expanded audio
  // view, a tap while the auto-hidden bar is DOWN wakes the controls WITHOUT
  // toggling playback (the native "first tap reveals" convention -- so you can
  // bring the scrubber back without pausing); otherwise it toggles play/pause.
  // Shared by BOTH the touch single-tap (wireSkipHoldGestures onSingleTap) and
  // the mouse 'click' path, so it fires on iOS where the synthetic click is
  // suppressed -- the round-1 fix put the guard in the click handler ONLY, which
  // a touchend preventDefault made dead on a phone.
  function artSingleTapOrReveal() {
    if (inImmersiveMode() && host && host.classList.contains('controls-autohidden')) {
      revealControlsAndReArm();
      return;
    }
    toggleArtPlayPause('art-tap');
  }

  // v1.134 (Dean): tap ANYWHERE on the VIDEO surface toggles play/pause with
  // the same fading glyph the cover-art tap has had since v1.21 - the iOS
  // "tap the picture" convention. Rides the EXISTING gesture layer: the
  // wireSkipHoldGestures(mediaPlayer, ...) call site finally passes an
  // onSingleTap (touch-path only, so desktop is byte-identical; double-tap
  // ±15s skip and hold-to-2x are untouched, the classifier already
  // disambiguates). Differs from artSingleTapOrReveal in ONE respect: the
  // video surface carries the v1.119 blind-reveal touchstart/pointerdown
  // listeners (the art deliberately does not - see their comment), so by
  // single-tap classification time a bar this SAME gesture woke is already
  // up and the reveal-first guard below would see it visible and toggle -
  // "a reveal that pauses", the exact v1.120 bug class. The blind-reveal
  // listener therefore STAMPS videoTapConsumedByRevealAt whenever its own
  // touch woke a HIDDEN bar (re-stamped or zeroed on EVERY gesture, so a
  // stale stamp never outlives the next touch), and this callback treats a
  // freshly-stamped tap as consumed by the reveal.
  var videoTapConsumedByRevealAt = 0;
  // Gate W1 (v1.134 fix round): the window must absorb touch-DOWN -> fired
  // single tap, which is finger dwell + the DOUBLE_TAP_MS (350) debounce -
  // the old 600 left only 250ms of dwell budget and a hesitant tap escaped
  // it (paused instead of consuming). While PLAYING, hold-to-2x caps tap
  // dwell at HOLD_MS (500), so 500 + 350 + slack = 1000 covers every tap
  // that can still be classified single; while PAUSED the bar never
  // auto-hides, so no stamp exists and the window is moot. Every down event
  // rewrites the stamp, so a wider window cannot leak across gestures.
  var VIDEO_TAP_REVEAL_CONSUME_MS = 1000;
  // Same-gesture epsilon for the pointerdown/touchstart double-fire (they
  // arrive within a few ms of each other; real human re-taps are >150ms).
  var VIDEO_TAP_SAME_GESTURE_MS = 150;
  function videoSingleTapOrReveal() {
    if (shouldConsumeTapAsReveal(videoTapConsumedByRevealAt, Date.now(), VIDEO_TAP_REVEAL_CONSUME_MS)) return;
    // Belt (mirrors artSingleTapOrReveal): if the bar is somehow STILL
    // hidden here (a future wiring change drops the blind reveal), first
    // tap reveals without toggling - the v1.120 convention either way.
    if (inImmersiveMode() && host && host.classList.contains('controls-autohidden')) {
      revealControlsAndReArm();
      return;
    }
    toggleArtPlayPause('picture-tap');
  }

  // Cover-art click-to-play overlay glyph (AC9): flashes via the same
  // remove/reflow/add idiom `flashRipple` (above) already uses for the
  // skip-ripple feedback, so a rapid repeat click always re-triggers the fade.
  // v1.362.3 (E3, Dean): Settings > Troubleshooting > "No glyph on picture taps" - a device-local A/B for the
  // black picture. A picture tap is the only pause/play that animates a full-size layer over the playing
  // video (this flash); with the switch on, the tap still pauses and plays and nothing is drawn. Read at
  // every tap, so it applies at once. MUST match NO_TAP_GLYPH_STORAGE_KEY in setup.js.
  var NO_TAP_GLYPH_STORAGE_KEY = 'ft-debug-no-tap-glyph';
  function tapGlyphSuppressed() {
    try { return localStorage.getItem(NO_TAP_GLYPH_STORAGE_KEY) === '1'; } catch (_) { return false; }
  }
  function flashArtGlyph(playing) {
    if (!artPlayGlyph || tapGlyphSuppressed()) return;
    artPlayGlyph.classList.toggle('art-play-glyph-playing', playing);
    artPlayGlyph.classList.remove('art-play-glyph-flash');
    void artPlayGlyph.offsetWidth; // force reflow so rapid repeats re-trigger the animation
    artPlayGlyph.classList.add('art-play-glyph-flash');
    if (artGlyphTimer) clearTimeout(artGlyphTimer);
    artGlyphTimer = setTimeout(function () {
      if (artPlayGlyph) artPlayGlyph.classList.remove('art-play-glyph-flash');
      artGlyphTimer = null;
    }, 650);
  }

  // ---- seek: visual scrub (rAF fill loop) vs. committed change -------------

  // The duration to measure the seek ratio against -- for a live-transcode
  // source this is the FULL original source length (currentData.duration),
  // not `mediaPlayer.duration` (which only reflects the short, currently
  // live-restarted stream). Mirrors `seekCommitTarget`'s own liveMode branch.
  //
  // v1.21 FIX C (post-post-gate correction, cosmetic): an absent/unresolved
  // `currentData.duration` in live mode no longer falls back to
  // `mediaPlayer.duration` (the short live-restarted stream's own length) --
  // degrades to `0` instead, exactly like `seekCommitTarget`'s FIX 5 does for
  // the committed seek target, so the visual fill bar/time and the actual
  // commit always agree on the absent-liveTotal case rather than the fill
  // bar showing a plausible-looking but wrong total.
  function seekTotalDuration() {
    if (liveMode) return (currentData && currentData.duration) || 0;
    return (mediaPlayer && mediaPlayer.duration) || 0;
  }

  // v1.92: storyboard scrub preview -- show the sprite frame + timestamp for the
  // seek position under `clientX`. No-op (and hides) when the current item has
  // no storyboard descriptor (audio/short) OR when the sprite has not loaded
  // (v1.93.2: not yet generated), so those cases degrade cleanly to no preview.
  function updateSeekPreview(clientX) {
    if (!seekPreviewEl || !seekBar || !playerControls) return;
    var rect = seekBar.getBoundingClientRect();
    if (!(rect.width > 0)) { hideSeekPreview(); return; }
    var ratio = scrubRatioFromPointer(clientX, rect.left, rect.width);
    if (ratio === null) { hideSeekPreview(); return; }
    var total = seekTotalDuration();
    var t = ratio * total;
    // Thumbnail: only when this item HAS a storyboard sprite and it's loaded
    // (v1.93.2: an ungenerated sprite 404s -> not ready). Audio/short/legacy
    // items simply get no thumbnail -- but the chapter name below can still show.
    var geom = currentData && currentData.storyboard;
    var showThumb = false;
    if (geom && currentData.id) {
      ensureSeekSprite(currentData.id);
      showThumb = seekSpriteReady;
    }
    // v1.109 (Dean): the chapter at the HOVERED position (not the playhead) --
    // The reference site's hover tooltip. Independent of the thumbnail, so an
    // audio-with-chapters item (no storyboard) still names the section you're
    // pointing at.
    var chIdx = currentChapters.length ? currentChapterIndex(currentChapters, t) : -1;
    var chapterName = chIdx >= 0 && currentChapters[chIdx] ? (currentChapters[chIdx].title || 'Chapter') : '';
    // Nothing to show -> hide (preserves the old audio/short/legacy no-op path).
    if (!showThumb && !chapterName) { hideSeekPreview(); return; }
    if (seekPreviewImgEl) {
      seekPreviewImgEl.hidden = !showThumb;
      if (showThumb) {
        var tile = storyboardTile(storyboardFrameForTime(t, geom, total), geom);
        // Sprite frame via CSS background percentages (the shared pure geometry).
        if (seekPreviewImgEl.style.backgroundImage.indexOf(currentData.id) === -1) {
          seekPreviewImgEl.style.backgroundImage = 'url("/storyboard/' + encodeURIComponent(currentData.id) + '")';
        }
        seekPreviewImgEl.style.backgroundSize = tile.sizeXPct + '% ' + tile.sizeYPct + '%';
        seekPreviewImgEl.style.backgroundPosition = tile.posXPct + '% ' + tile.posYPct + '%';
        var aspect = (geom.tileH > 0 && geom.tileW > 0) ? (geom.tileH / geom.tileW) : (9 / 16);
        seekPreviewImgEl.style.height = Math.round(160 * aspect) + 'px';
      }
    }
    if (seekPreviewChapterEl) {
      seekPreviewChapterEl.hidden = !chapterName;
      if (chapterName) seekPreviewChapterEl.textContent = chapterName;
    }
    seekPreviewTimeEl.textContent = formatDuration(t);
    // Center horizontally on the pointer, clamped inside the control strip.
    var cRect = playerControls.getBoundingClientRect();
    var half = (seekPreviewEl.offsetWidth || 160) / 2;
    var left = Math.max(half, Math.min(cRect.width - half, clientX - cRect.left));
    seekPreviewEl.style.left = left + 'px';
    seekPreviewEl.classList.add('visible');
  }
  function hideSeekPreview() {
    if (seekPreviewEl) seekPreviewEl.classList.remove('visible');
  }

  // v1.109 (Dean): chapter follow-along dispatcher. Fans a CHANGED current
  // chapter out to the "current chapter" renderers exactly once -- the per-frame
  // fill loop calls it every frame, but it no-ops unless the index actually
  // crossed a boundary, so following along costs a comparison per frame, never a
  // DOM write. (The seek-bar SEGMENTS are static per chapter-set and built
  // separately; the continuous red fill stays the native `--seek-fill` below.)
  function setCurrentChapter(idx) {
    if (idx === currentChapterIdx) return;
    currentChapterIdx = idx;
    applyCurrentChapterToMenu();
    updateChapterNowLabel(true); // a genuine change -> flash the highlight
  }

  // v1.109 / v1.112 (Dean): the current-chapter NAME label on the bar. v1.112
  // reversed v1.109.1's flash-then-fade chip -- Dean wants the name PERSISTENTLY
  // visible ("know where I am") without it overlaying the video, so it now lives
  // ON the bar and STAYS shown the whole time a >1-chapter item plays. A genuine
  // chapter CHANGE still gets a brief `.changed` highlight (the subtle transition
  // cue) that clears after CHAPTER_CHIP_MS; the element itself never hides on
  // that timer (only chapter-less/reset hides it). `changed` is passed true only
  // by setCurrentChapter (a real index change); the per-load reset passes false.
  // `>` is U+203A (punctuation, not a pictograph) so iOS renders it as plain text.
  function updateChapterNowLabel(changed) {
    if (!chapterNowEl) return;
    // v1.112 gate fix (both seats, WARNING-1): the label is the SOLE chapters
    // trigger now, so it must stay reachable for the WHOLE chaptered item -- not
    // only while the playhead is inside a resolved chapter. currentChapterIndex
    // returns -1 for any position BEFORE the first chapter's start (manual /
    // embedded chapters are NOT forced to begin at 0:00), which would otherwise
    // hide the only affordance during [0, firstStart) and strand the list. So:
    // show whenever the item is chaptered (>1); read "Chapters" when we're
    // pre-first-chapter (idx < 0), the chapter title otherwise.
    var chaptered = currentChapters.length > 1;
    if (!chaptered) {
      chapterNowEl.hidden = true;
      chapterNowEl.classList.remove('changed');
      if (chapterChipHideTimer) { clearTimeout(chapterChipHideTimer); chapterChipHideTimer = null; }
      return;
    }
    var ch = currentChapterIdx >= 0 ? currentChapters[currentChapterIdx] : null;
    chapterNowEl.hidden = false;
    // v1.114 (Dean): no leading "›" -- just the chapter title (it felt silly on
    // the bar; the menu already shows the plain title). "Chapters" pre-first.
    chapterNowEl.textContent = ch ? (ch.title || 'Chapter') : 'Chapters';
    if (changed) {
      // Re-arm the highlight from scratch on every change (clear a prior timer
      // so a rapid change never early-clears the new highlight).
      if (chapterChipHideTimer) { clearTimeout(chapterChipHideTimer); chapterChipHideTimer = null; }
      chapterNowEl.classList.add('changed');
      chapterChipHideTimer = setTimeout(function () {
        if (chapterNowEl) chapterNowEl.classList.remove('changed');
        chapterChipHideTimer = null;
      }, CHAPTER_CHIP_MS);
    }
  }
  // Recompute the current chapter from the LIVE position and dispatch it -- used
  // on a chapter-set change (load / edit) where the playhead may sit in a
  // different chapter, or the SAME index may now hold a different title. Callers
  // reset currentChapterIdx to -1 first so this always re-renders (the dispatch
  // no-ops on an unchanged index, which an edit-in-place would otherwise hit).
  function refreshCurrentChapter() {
    setCurrentChapter(currentChapters.length ? currentChapterIndex(currentChapters, currentAbsTime()) : -1);
  }

  // v1.109 (Dean): (re)build the seek-bar segment notches. One gap notch per
  // INTERIOR chapter boundary (chapterBoundaryPercents), positioned by % so it
  // scales with the bar. Only segments a >1-chapter item once the total duration
  // is known (called from loadedmetadata/durationchange + chapter-set change);
  // the continuous red fill stays the native `--seek-fill`. Hidden when there's
  // nothing to segment.
  function buildSeekChapters() {
    if (!seekChaptersEl) return;
    seekChaptersEl.replaceChildren();
    var gaps = currentChapters.length > 1 ? chapterBoundaryPercents(currentChapters, seekTotalDuration()) : [];
    var hasSegs = gaps.length > 0;
    seekChaptersEl.hidden = !hasSegs;
    if (!hasSegs) return;
    for (var i = 0; i < gaps.length; i++) {
      var notch = document.createElement('span');
      notch.className = 'seek-chapters-gap';
      notch.style.left = gaps[i].pct + '%';
      seekChaptersEl.appendChild(notch);
    }
    positionSeekChapters();
  }

  // Align the out-of-flow overlay box to the seek bar's current box (offsets are
  // relative to the positioned .player-controls, the overlay's offsetParent).
  // Full-height notches over the ~6px track read as gaps; over the transparent
  // input margins they blend into the bar, so exact track-band math isn't needed.
  function positionSeekChapters() {
    if (!seekChaptersEl || !seekBar || seekChaptersEl.hidden) return;
    seekChaptersEl.style.left = seekBar.offsetLeft + 'px';
    seekChaptersEl.style.top = seekBar.offsetTop + 'px';
    seekChaptersEl.style.width = seekBar.offsetWidth + 'px';
    seekChaptersEl.style.height = seekBar.offsetHeight + 'px';
  }

  function updateSeekVisual() {
    if (!mediaPlayer) return;
    var total = seekTotalDuration();
    var cur = currentAbsTime();
    var ratio = total > 0 ? Math.max(0, Math.min(1, cur / total)) : 0;
    if (seekBar) {
      seekBar.value = String(ratio);
      seekBar.style.setProperty('--seek-fill', (ratio * 100) + '%');
    }
    if (timeCur) timeCur.textContent = formatDuration(cur);
    if (timeDur) timeDur.textContent = formatDuration(total);
    // Follow-along: keep every current-chapter surface in step with the playhead
    // (no-ops unless the chapter changed). Shares this loop's already-computed
    // position, so no extra clock read.
    setCurrentChapter(currentChapters.length ? currentChapterIndex(currentChapters, cur) : -1);
  }

  // Runs only while playing (self-terminating below) -- NOT driven by the
  // ~4Hz 'timeupdate' event (the existing Media Session `updatePositionState`
  // 'timeupdate' wiring is completely untouched by this). Skips the actual
  // DOM update while the user is mid-scrub (`isScrubbing`) so a live seek
  // 'input' visual is never fought by a stale playback position, but keeps
  // the rAF chain itself alive so the loop resumes updating immediately once
  // the scrub ends, with no extra start/stop bookkeeping needed there.
  // v1.408.0 (gate r1 adversary W2): under the Click player's Hold dim (skin-surface.js sends `filetube:hold-dim`) nothing may
  // run every frame, so the loop ticks once a second instead (the chapter follow-along still moves); it is back to every frame
  // the moment the dim ends.
  var holdDimmed = false;
  var seekFillTimer = null;
  var HOLD_FILL_MS = 1000;
  function fillTick() {
    seekFillRafId = null;
    seekFillTimer = null;
    if (!isScrubbing) updateSeekVisual();
    if (mediaPlayer && !mediaPlayer.paused) {
      if (holdDimmed) seekFillTimer = setTimeout(fillTick, HOLD_FILL_MS);
      else seekFillRafId = requestAnimationFrame(fillTick);
    }
  }

  function startFillLoop() {
    if (seekFillRafId != null || seekFillTimer != null) return;
    seekFillRafId = requestAnimationFrame(fillTick);
  }
  document.addEventListener('filetube:hold-dim', function (e) {
    holdDimmed = !!(e && e.detail && e.detail.on);
    // back from the dim: the 1 s timer gives way to the frame loop at once
    if (!holdDimmed && seekFillTimer != null) { clearTimeout(seekFillTimer); seekFillTimer = null; startFillLoop(); }
  });

  // docs/RELIABILITY.md: the rAF loop must be cancelled on pause/close --
  // `fillTick` already self-terminates once `mediaPlayer.paused`, and this is
  // additionally called explicitly from the 'pause'/'ended' listeners and
  // from teardownMediaState()/close() below, for defense-in-depth (e.g. a
  // direct `mediaPlayer.load()` with no intervening 'pause' event).
  function stopFillLoop() {
    if (seekFillTimer != null) { clearTimeout(seekFillTimer); seekFillTimer = null; }
    if (seekFillRafId != null) {
      cancelAnimationFrame(seekFillRafId);
      seekFillRafId = null;
    }
  }

  // Called from teardownMediaState() at the start of every genuine (non-adopt)
  // load, so the PREVIOUS media's fill/time never lingers on the bar while
  // the next media's own 'loadedmetadata'/'seeked' listeners haven't fired yet.
  function resetSeekVisual() {
    isScrubbing = false;
    if (seekBar) { seekBar.value = '0'; seekBar.style.setProperty('--seek-fill', '0%'); }
    if (timeCur) timeCur.textContent = '0:00';
    if (timeDur) timeDur.textContent = '0:00';
    // v1.109: drop the previous item's current-chapter so the next item's first
    // dispatch (from 0) is always treated as a change and re-renders fresh, and
    // hide the name label immediately (no stale "> Old chapter" on load).
    currentChapterIdx = -1;
    updateChapterNowLabel(false); // reset/hide -- no highlight
  }

  // ---- volume: clamp/persist + iOS feature-detect --------------------------

  function loadStoredVolume() {
    try { return clampVolume(localStorage.getItem(VOLUME_STORAGE_KEY)); } catch (_) { return null; }
  }

  function loadStoredMuted() {
    try { return localStorage.getItem(MUTED_STORAGE_KEY) === '1'; } catch (_) { return false; }
  }

  function persistVolume(vol, muted) {
    try {
      localStorage.setItem(VOLUME_STORAGE_KEY, String(vol));
      localStorage.setItem(MUTED_STORAGE_KEY, muted ? '1' : '0');
    } catch (_) { /* storage disabled/full -- persistence is best-effort only */ }
  }

  // v1.41.11 (Dean: familiar video-site shortcuts): the shared 5% volume step for
  // ArrowUp/ArrowDown and the wheel-over-slider gesture. Only sets
  // mediaPlayer.volume/.muted -- slider fill, mute icon, and persistence all
  // ride the existing 'volumechange' listener (one sync path, no drift).
  // Raising volume off zero un-mutes, matching the slider's own input rule.
  var VOLUME_STEP = 0.05;
  function adjustVolume(delta) {
    if (!mediaPlayer) return;
    var v = Math.min(1, Math.max(0, (Number(mediaPlayer.volume) || 0) + delta));
    v = Math.round(v * 100) / 100; // keep 0.05 steps from drifting into float dust
    mediaPlayer.volume = v;
    if (v > 0 && mediaPlayer.muted) mediaPlayer.muted = false;
  }

  // v1.41.11: the one place a playback rate is APPLIED -- extracted from the
  // #speed-btn click handler so the </> shortcuts and the button can never
  // diverge on the defaultPlaybackRate/label/persist trio (FIX 1, v1.22.1:
  // defaultPlaybackRate is what makes the rate survive the next load()).
  function applyPlaybackRate(rate) {
    if (!mediaPlayer) return;
    mediaPlayer.playbackRate = rate;
    mediaPlayer.defaultPlaybackRate = rate;
    updateSpeedBtnUI(rate);
    persistPlaybackRate(rate);
  }

  // ---- loop/repeat (FR-7, TF, v1.22.0) --------------------------------------
  // Guarded try/catch exactly like `loadStoredVolume`/`loadStoredMuted` above
  // (storage disabled/unavailable degrades to "loop off," never throws).
  // Exposed on the public API (below) so watch.js's `setupLoopToggle` reads/
  // writes the SAME `localStorage['ft-loop']` key through these two
  // functions rather than duplicating the key/guard logic in a second file --
  // this controller is the one place that actually ACTS on the setting (the
  // 'ended' listener below), so it owns the read/write too.
  function isLoopEnabled() {
    try { return localStorage.getItem(LOOP_STORAGE_KEY) === '1'; } catch (_) { return false; }
  }

  // v1.417.0: Loop belongs to the item's own controls. The reader's listening bar has none, so a Loop left on by a song
  // must not hold a book on one chapter (its descriptor says `ignoreLoop`).
  function loopApplies() { return isLoopEnabled() && !(currentData && currentData.ignoreLoop === true); }

  // ---- sleep timer (v1.417.0, the listening bar) ------------------------------
  // It lives here, not in the reader: narration goes on in the mini player after the reader is left, and the timer must
  // still stop it. choice: 'off' | 'end' (stop when this item ends) | minutes. It belongs to the book that set it (the
  // descriptor's readerHref): the next chapter keeps it, any other media or a close drops it.
  var SLEEP_FADE_MS = 3000;
  var sleepTimer = null; // { choice, at (ms, or null for 'end'), scope, timeout }
  var sleepFade = null;  // { from, last, startedAt, interval }
  // The item ended by itself and the next chapter is on its way (it may still have to be made): a timer that runs out in
  // that gap has stopped nothing yet, so it stays and stops the next chapter as it starts. A pause by hand uses it up.
  var sleepBetween = false;
  var sleepStoppedAt = -Infinity; // a chapter's start is several play() calls (the load's own, then the reader's): one stop holds them all
  var SLEEP_START_MS = 1000;
  var SLEEP_BETWEEN_MAX_MS = 5 * 60000; // a play long after the gap is somebody asking for sound: the timer is spent
  function sleepScope() { return (currentData && currentData.readerHref) || null; }
  function clearSleepTimer() {
    if (sleepTimer && sleepTimer.timeout) clearTimeout(sleepTimer.timeout);
    sleepTimer = null;
    sleepBetween = false;
  }
  // The volume goes back to where the fade found it, unless it was moved by hand meanwhile.
  function endSleepFade() {
    if (!sleepFade) return;
    var f = sleepFade;
    clearInterval(f.interval);
    if (mediaPlayer && Math.abs(mediaPlayer.volume - f.last) < 0.02) mediaPlayer.volume = f.from;
    sleepFade = null;
  }
  function setSleepTimer(choice) {
    clearSleepTimer();
    endSleepFade();
    if (!currentId || !sleepScope()) return false;
    if (choice === 'end') { sleepTimer = { choice: 'end', at: null, scope: sleepScope(), timeout: null }; return true; }
    var minutes = Number(choice);
    if (!(minutes > 0)) return false;
    sleepTimer = { choice: minutes, at: Date.now() + minutes * 60000, scope: sleepScope(), timeout: setTimeout(checkSleepTimer, minutes * 60000) };
    return true;
  }
  // Heard from the timeout AND from every timeupdate: a locked phone may hold a page's timers back while its sound plays.
  function checkSleepTimer() {
    if (!sleepTimer || sleepTimer.at === null || Date.now() < sleepTimer.at) return;
    var el = activeMediaElement();
    if ((sleepBetween || sourceTransport(null) === true) && (!el || el.paused)) return;
    clearSleepTimer();
    if (!el || el.paused) return;
    if (!volumeSettable || el !== mediaPlayer) { pauseActiveMedia(); return; } // iOS: a page cannot set the volume
    sleepFade = { from: mediaPlayer.volume, last: mediaPlayer.volume, startedAt: Date.now(), interval: setInterval(stepSleepFade, 100) };
  }
  function sleepOnPlay() {
    if (Date.now() - sleepStoppedAt < SLEEP_START_MS) { pauseActiveMedia(); return; }
    if (!sleepBetween) return;
    sleepBetween = false;
    var late = sleepTimer && sleepTimer.at !== null ? Date.now() - sleepTimer.at : -1;
    if (late < 0) return;
    clearSleepTimer();
    if (late < SLEEP_BETWEEN_MAX_MS) { sleepStoppedAt = Date.now(); pauseActiveMedia(); }
  }
  function stepSleepFade() {
    if (!sleepFade) return;
    var k = (Date.now() - sleepFade.startedAt) / SLEEP_FADE_MS;
    var byHand = Math.abs(mediaPlayer.volume - sleepFade.last) >= 0.02;
    if (mediaPlayer.paused) { if (!mediaPlayer.ended) endSleepFade(); return; } // ended: its own cascade stops the book
    if (k >= 1 || byHand) {
      pauseActiveMedia();
      endSleepFade();
      if (byHand) { updateVolumeUI(); persistVolume(mediaPlayer.volume, mediaPlayer.muted); } // the reader's own choice, kept
      return;
    }
    mediaPlayer.volume = Math.max(0, sleepFade.from * (1 - k));
    sleepFade.last = mediaPlayer.volume;
  }

  function setLoop(on) {
    try { localStorage.setItem(LOOP_STORAGE_KEY, on ? '1' : '0'); } catch (_) { /* storage disabled/full -- best-effort only */ }
    nativeAudioModesChanged(); // v1.397.0: Loop is one of native's modes
  }

  // Browser-only feature-detect (not `node:test`-covered -- see the inbox/
  // exec-plan note: DOM-heavy iOS behavior is Dean's on-device arbiter).
  // iOS Safari silently ignores script writes to HTMLMediaElement.volume
  // (hardware-buttons-only, fixed at 1.0). Probes by writing a value distinct
  // from the element's CURRENT volume and reading it back; restores the
  // original value either way, so the probe itself never has a visible side
  // effect regardless of the outcome.
  function volumeIsSettable(el) {
    if (!el) return false;
    try {
      var original = el.volume;
      var probe = original > 0.5 ? 0.1 : 0.9;
      el.volume = probe;
      var settable = Math.abs(el.volume - probe) < 0.01;
      el.volume = original;
      return settable;
    } catch (_) {
      return false;
    }
  }

  function updateVolumeUI() {
    if (!mediaPlayer) return;
    var vol = mediaPlayer.volume;
    var muted = mediaPlayer.muted;
    if (muteBtn) {
      muteBtn.classList.toggle('is-muted', muted || vol === 0);
      muteBtn.setAttribute('aria-label', muted ? 'Unmute' : 'Mute');
      muteBtn.setAttribute('aria-pressed', muted ? 'true' : 'false');
    }
    if (volBar) {
      volBar.value = String(vol);
      volBar.style.setProperty('--vol-fill', (vol * 100) + '%');
    }
  }

  // Runs exactly once, from wireHostListeners(): probes iOS settability and
  // HIDES the volume controls when unsettable (AC11 -- degrade silently,
  // never an error) instead of applying a stored preference that could never
  // actually take effect there; otherwise applies the stored preference
  // BEFORE any playback starts (AC10).
  function initVolume() {
    if (!mediaPlayer) return;
    volumeSettable = volumeIsSettable(mediaPlayer);
    if (!volumeSettable) {
      if (volBar) volBar.style.display = 'none';
      if (muteBtn) muteBtn.style.display = 'none';
      return; // skip applying the stored preference -- script can't set it anyway
    }
    var storedVolume = loadStoredVolume();
    if (storedVolume !== null) mediaPlayer.volume = storedVolume;
    mediaPlayer.muted = loadStoredMuted();
    updateVolumeUI();
  }

  // ---- playback speed (FR-4, T1, v1.22.1; FIX 1, v1.22.1 gate round) ---------
  // The ONE persistent, clickable speed control -- `#speed-btn`, a `.pc-btn`
  // cycle button on `#player-controls` -- covers every case now that FR-1
  // routes mobile video through this same custom bar: desktop audio/video,
  // mobile audio, mobile video. Deliberately separate from `speedBadge`
  // (`#speed-badge`), the transient `pointer-events: none` "2x ▶▶" overlay
  // shown only for the duration of a press-and-hold gesture -- the two never
  // conflict: `engageHold`/`releaseHold` (above) save/restore the LIVE
  // `mediaPlayer.playbackRate` around a hold, so whatever base rate
  // `#speed-btn` most recently set is exactly what a hold restores to
  // afterward.
  //
  // Both persistent-rate paths (this init path and the `#speed-btn` click
  // handler below) set `mediaPlayer.defaultPlaybackRate` ALONGSIDE
  // `playbackRate` -- never JUST `playbackRate`. Per the HTML media load
  // algorithm, `mediaPlayer.load()` (called by `teardownMediaState()` on
  // every genuine new load and by `startLiveStream()` on every desktop
  // live-transcode skip/seek) resets `playbackRate` back to
  // `defaultPlaybackRate`. Without also setting `defaultPlaybackRate`, the
  // user's chosen rate silently reverted to 1x on every subsequent item while
  // `#speed-btn`'s label kept showing the stale rate. Setting
  // `defaultPlaybackRate` makes the browser preserve the chosen rate across
  // every future load/skip automatically -- no reapply listener needed. The
  // transient hold-2x path (`engageHold`/`releaseHold`, above) deliberately
  // touches ONLY `playbackRate`, never `defaultPlaybackRate` -- otherwise the
  // transient 2x would leak into becoming the new persistent base rate.
  //
  // Persisted to `localStorage['ft-rate']`, mirroring `VOLUME_STORAGE_KEY`/
  // `LOOP_STORAGE_KEY` above -- same guarded try/catch idiom (storage
  // disabled/full degrades to "no stored preference," never throws).
  function loadStoredPlaybackRate() {
    try {
      var raw = parseFloat(localStorage.getItem(RATE_STORAGE_KEY));
      return PLAYBACK_RATES.indexOf(raw) !== -1 ? raw : null; // only a value from the known cycle is trusted -- garbage/foreign values are ignored, not coerced
    } catch (_) {
      return null;
    }
  }

  function persistPlaybackRate(rate) {
    try { localStorage.setItem(RATE_STORAGE_KEY, String(rate)); } catch (_) { /* storage disabled/full -- best-effort only */ }
  }

  // ---- resume-prompt threshold (D2, v1.24.0, T13) ---------------------------
  // Read LIVE from `localStorage['filetube_resume_threshold']` on every call
  // (never cached at module load) -- called fresh from `handleResumePlayback`
  // below on every single resume decision, so a change made on the Setup
  // page's "Playback" section takes effect on the very next video open, no
  // page reload required. Same guarded try/catch idiom as
  // `loadStoredPlaybackRate`/`loadStoredVolume` above (storage disabled/full/
  // garbage all degrade to `DEFAULT_RESUME_THRESHOLD_SECONDS`, never throw);
  // `resolveResumeThreshold` (the pure top-of-file validator) is the single
  // source of truth for what counts as "garbage," reused here rather than
  // duplicated.
  function getStoredResumeThreshold() {
    try { return resolveResumeThreshold(localStorage.getItem(RESUME_THRESHOLD_STORAGE_KEY)); } catch (_) { return DEFAULT_RESUME_THRESHOLD_SECONDS; }
  }

  // ---- UI pass sweep S3 (D8.2): the "Resumed at 12:34 - Start over" toast ----------
  // The AUTO mode's announcement (the default; v1.363 brought the v1.24 "Resume playback?"
  // prompt back beside it as the Ask mode, below). The load has
  // already resumed (handleResumePlayback -> resumeDirectly); this only SAYS so, over the
  // bottom-left of the video, for RESUME_TOAST_MS, then fades (--dur-fade) and hides. Start
  // over is the old "Start from beginning" handler, unchanged. Hidden at EVERY seam that
  // used to hide the modal (a new load's teardown, dock, close), so a stale toast can
  // never outlive its load, sit in the mini-player, or answer an S key for a torn-down
  // player. The timers carry the load generation (the TOCTOU belt).
  var RESUME_TOAST_MS = 4000;
  var RESUME_TOAST_FADE_MS = 200; // the --dur-fade token (180ms) plus a frame
  var resumeToastTimer = null;
  var resumeToastFadeTimer = null;

  function hideResumeToast() {
    if (resumeToastTimer) { clearTimeout(resumeToastTimer); resumeToastTimer = null; }
    if (resumeToastFadeTimer) { clearTimeout(resumeToastFadeTimer); resumeToastFadeTimer = null; }
    if (!resumeToast) return;
    resumeToast.classList.remove('is-visible');
    resumeToast.hidden = true;
  }

  function showResumeToast(gen, seconds) {
    hideResumeToast();
    if (!resumeToast) return;
    if (resumeTimeStr) resumeTimeStr.textContent = formatDuration(seconds);
    resumeToast.hidden = false;
    // the fade-in needs one painted frame with the hidden-less, invisible state first
    requestAnimationFrame(function () {
      if (gen === loadGeneration && !resumeToast.hidden) resumeToast.classList.add('is-visible');
    });
    resumeToastTimer = setTimeout(function () {
      resumeToastTimer = null;
      if (gen !== loadGeneration) { hideResumeToast(); return; }
      resumeToast.classList.remove('is-visible');
      resumeToastFadeTimer = setTimeout(function () {
        resumeToastFadeTimer = null;
        if (resumeToast) resumeToast.hidden = true;
      }, RESUME_TOAST_FADE_MS);
    }, RESUME_TOAST_MS);
  }

  // ---- v1.363: the "Resume playback?" prompt (Settings > "When a video has saved progress": Ask me) ----
  // The keys MUST match RESUME_MODE_KEY / RESUME_COUNTDOWN_KEY / RESUME_COUNTDOWN_ACTION_KEY /
  // RESUME_COUNTDOWN_SECONDS_KEY in setup.js exactly (a source lock binds the pair); every one is
  // read LIVE at the decision, never cached at boot, so a Settings change applies to the very
  // next video open.
  var RESUME_MODE_STORAGE_KEY = 'filetube_resume_mode';
  var RESUME_COUNTDOWN_STORAGE_KEY = 'filetube_resume_countdown';
  var RESUME_COUNTDOWN_ACTION_STORAGE_KEY = 'filetube_resume_countdown_action';
  var RESUME_COUNTDOWN_SECONDS_STORAGE_KEY = 'filetube_resume_countdown_seconds';

  function getStoredResumeMode() {
    try { return resolveResumeMode(localStorage.getItem(RESUME_MODE_STORAGE_KEY)); } catch (_) { return 'auto'; }
  }

  function getStoredResumeCountdownConfig() {
    try {
      return resolveResumeCountdownConfig(
        localStorage.getItem(RESUME_COUNTDOWN_STORAGE_KEY),
        localStorage.getItem(RESUME_COUNTDOWN_ACTION_STORAGE_KEY)
      );
    } catch (_) {
      return resolveResumeCountdownConfig(null, null); // storage disabled -> the defaults (on, resume)
    }
  }

  function getStoredResumeCountdownSeconds() {
    try {
      return resolveResumeCountdownSeconds(localStorage.getItem(RESUME_COUNTDOWN_SECONDS_STORAGE_KEY));
    } catch (_) {
      return resolveResumeCountdownSeconds(null); // storage disabled -> the default (5)
    }
  }

  // Start from beginning: THE path both the toast's Start over, the prompt's button and the
  // instant countdown take (a live-transcode source restarts at 0; otherwise seek 0 + play),
  // and the saved position is cleared on the server.
  function startOverFromZero() {
    if (liveMode) {
      startLiveStream(0, true);
    } else {
      mediaPlayer.currentTime = 0;
      mediaPlayer.play().catch(function () {});
    }
    saveProgressToServer(0);
  }

  function resumePromptVisible() {
    return !!(resumeOverlay && !resumeOverlay.hidden);
  }

  // Per-prompt countdown state. The interval is per-load state, cancelled at EVERY seam that
  // hides the prompt (both buttons, dock, close, a new load's teardown) and on every touch or
  // key on the player - an auto-fire must never race a person who is deciding, and a stale
  // timer must never fire into a LATER load (the gen guard in the tick is the TOCTOU belt).
  var resumeCountdownTimer = null;
  var resumeCountdownBtn = null;
  var resumeCountdownBaseLabel = '';
  var resumeCountdownCancelPointer = null;
  var resumeCountdownCancelKey = null;

  function setResumeBtnLabel(btn, text) {
    var label = btn.querySelector('.ui-btn__label');
    (label || btn).textContent = text;
  }

  function cancelResumeCountdown() {
    if (resumeCountdownTimer) { clearInterval(resumeCountdownTimer); resumeCountdownTimer = null; }
    if (resumeCountdownBtn) {
      setResumeBtnLabel(resumeCountdownBtn, resumeCountdownBaseLabel);
      resumeCountdownBtn.classList.remove('countdown-armed');
      resumeCountdownBtn.style.removeProperty('--resume-countdown-duration');
      resumeCountdownBtn = null;
    }
    resumeCountdownBaseLabel = '';
    if (resumeCountdownCancelPointer && host) {
      host.removeEventListener('pointerdown', resumeCountdownCancelPointer, true);
      resumeCountdownCancelPointer = null;
    }
    if (resumeCountdownCancelKey) {
      document.removeEventListener('keydown', resumeCountdownCancelKey, true);
      resumeCountdownCancelKey = null;
    }
  }

  function hideResumePrompt() {
    cancelResumeCountdown();
    if (resumeOverlay) resumeOverlay.hidden = true;
  }

  function startResumeCountdown(gen) {
    cancelResumeCountdown(); // belt: never two timers
    var config = getStoredResumeCountdownConfig();
    if (!config.enabled) return;
    var btn = config.action === 'beginning' ? resumeNoBtn : resumeYesBtn;
    if (!btn) return;
    var countdownSeconds = getStoredResumeCountdownSeconds();
    if (countdownSeconds < 1) return; // 0 never reaches the prompt (resolveResumeStart acts at once)
    resumeCountdownBtn = btn;
    var labelEl = btn.querySelector('.ui-btn__label');
    resumeCountdownBaseLabel = (labelEl || btn).textContent;
    btn.classList.add('countdown-armed');
    // the drain reads the SAME resolved value the timer runs on
    btn.style.setProperty('--resume-countdown-duration', countdownSeconds + 's');
    var secondsLeft = countdownSeconds;
    setResumeBtnLabel(btn, resumeCountdownLabel(resumeCountdownBaseLabel, secondsLeft));
    // Any touch or key on the player cancels the auto-fire and leaves the prompt up: capture
    // phase so it is seen before any handler it triggers (a tap ON a button still runs its
    // click; R / S cancel first, then act).
    resumeCountdownCancelPointer = function () { cancelResumeCountdown(); };
    resumeCountdownCancelKey = function () { cancelResumeCountdown(); };
    if (host) host.addEventListener('pointerdown', resumeCountdownCancelPointer, true);
    document.addEventListener('keydown', resumeCountdownCancelKey, true);
    resumeCountdownTimer = setInterval(function () {
      if (gen !== loadGeneration || !resumePromptVisible()) { cancelResumeCountdown(); return; }
      secondsLeft--;
      if (secondsLeft > 0) {
        if (resumeCountdownBtn) setResumeBtnLabel(resumeCountdownBtn, resumeCountdownLabel(resumeCountdownBaseLabel, secondsLeft));
        return;
      }
      var fireBtn = resumeCountdownBtn;
      cancelResumeCountdown(); // restores the label BEFORE the click - the handler hides the prompt
      // The SAME handler a tap runs. On iOS the play() inside can be refused without a fresh
      // gesture: the prompt still goes and the position is set, one tap plays.
      if (fireBtn) fireBtn.click();
    }, 1000);
  }

  function showResumePrompt(gen, seconds) {
    if (!resumeOverlay) { resumeDirectly(seconds); return; } // belt: a shell without the prompt still resumes
    if (resumePromptTime) resumePromptTime.textContent = formatDuration(seconds);
    resumeOverlay.hidden = false;
    startResumeCountdown(gen);
  }

  function updateSpeedBtnUI(rate) {
    if (!speedBtn) return;
    speedBtn.textContent = rate + '×'; // e.g. "1.5×" -- textContent only, never innerHTML
  }

  // Runs exactly once, from wireHostListeners(): applies the stored
  // preference (if any) BEFORE any playback starts, mirroring `initVolume`'s
  // own "apply before playback" ordering -- so speed survives navigation
  // (AC-FR4, the persistent single `<video>` element's own `playbackRate`
  // would otherwise just default back to `1` on a fresh page load). Also sets
  // `defaultPlaybackRate` (see the block comment above) so every SUBSEQUENT
  // `load()` -- one per navigated-to item, this function itself only ever
  // runs once -- preserves the rate too, without a per-load reapply listener.
  function initPlaybackRate() {
    if (!mediaPlayer) return;
    var stored = loadStoredPlaybackRate();
    var rate = stored !== null ? stored : (mediaPlayer.playbackRate || 1);
    mediaPlayer.playbackRate = rate;
    mediaPlayer.defaultPlaybackRate = rate;
    updateSpeedBtnUI(rate);
  }

  // ---- fullscreen retarget (AC14, load-bearing) -----------------------------
  //
  // Desktop: retargets from the <video> element to `host` (`.player-container`)
  // so the custom control bar -- a SIBLING of the video, not a descendant --
  // stays visible while fullscreen (removing native `controls` would
  // otherwise strip fullscreen controls entirely once the video itself goes
  // fullscreen). iOS keeps `webkitEnterFullscreen()`, which shows iOS's own
  // native fullscreen chrome (not this bar) exactly as before this change --
  // completely unaffected. Returns the `requestFullscreen()` promise (or
  // `null`) so every call site can `.catch()` it exactly as the pre-existing
  // call sites already did.
  function enterFullscreen() {
    if (!mediaPlayer) return null;
    if (nativeSurfaceOwned()) { setCssFullscreen(true); return null; } // v1.399.0 (S8): never webkitEnterFullscreen / the stage for a proxied video
    // v1.141: an AUDIO item never takes the webkit VIDEO branch below - on a
    // track-less element `webkitSupportsFullscreen` stays false forever, so
    // on any browser exposing the prefixed API the branch is a silent no-op
    // that would eat desktop audio fullscreen. Audio goes straight to the
    // stage/host requestFullscreen() paths. iPhone is unaffected either way:
    // its expanded-audio route never reaches this helper (see
    // resolveFsButtonAction), and the artless-audio edge that does was a
    // no-op on both branches (requestFullscreen is refused there too).
    var audioItem = !!(currentData && currentData.type === 'audio');
    // iOS iPhone: requestFullscreen() is refused on every element, so the ONLY
    // way to fullscreen an inline <video> is its own webkitEnterFullscreen().
    // It requires the video to actually support fullscreen (a loaded video
    // track) -- `webkitSupportsFullscreen` is the readiness gate. Calling
    // webkitEnterFullscreen() while that is false silently no-ops, which on
    // Dean's device reads as "the mobile-video fullscreen button does nothing"
    // (the v1.22.1 regression: the custom #fs-btn replaced the native controls'
    // own fullscreen button, and this readiness case was never handled).
    if (!audioItem && typeof mediaPlayer.webkitEnterFullscreen === 'function') {
      if (mediaPlayer.webkitSupportsFullscreen) {
        try { mediaPlayer.webkitEnterFullscreen(); } catch (_) { /* refused -- ignore */ }
      } else {
        // Tapped before the video track is known (e.g. during load/transcode):
        // enter as soon as it becomes available. `{ once: true }` so it never
        // leaks across items.
        var enterWhenReady = function () {
          try { mediaPlayer.webkitEnterFullscreen(); } catch (_) { /* refused -- ignore */ }
        };
        mediaPlayer.addEventListener('loadedmetadata', enterWhenReady, { once: true });
      }
      return null;
    }
    // v1.138: fullscreen the never-moving STAGE with the host inside it -
    // navigation reparents the HOST, and moving a fullscreen element
    // force-exits fullscreen (the v1.130 disclosed desktop gap). Children
    // of a fullscreen element may move freely, so loads keep working while
    // the stage itself never moves. ORDER MATTERS: reparent BEFORE the
    // request (reparenting after would exit what we just entered). A
    // refused request rolls the reparent back immediately.
    if (host && fsStageEl && fsStageEl.requestFullscreen) {
      if (host.parentNode !== fsStageEl) fsStageEl.appendChild(host);
      stagedFullscreen = true;
      try {
        var req = fsStageEl.requestFullscreen();
        if (req && req.catch) {
          req.catch(function () { stagedFullscreen = false; placeHostAfterStageExit(); });
        }
        return req;
      } catch (_) {
        stagedFullscreen = false;
        placeHostAfterStageExit();
        return null;
      }
    }
    // Fallback (no #fs-stage in the DOM - e.g. a cached pre-v1.138 shell):
    // the old direct-host fullscreen, which still works minus the carry.
    var target = (host && host.requestFullscreen) ? host : mediaPlayer;
    if (target && target.requestFullscreen) {
      try { return target.requestFullscreen(); } catch (_) { return null; }
    }
    return null;
  }

  // v1.138: where the host lands after staged fullscreen ends (exit,
  // refusal, or rollback). Placement mirrors what a normal navigation
  // would have produced for the CURRENT view (resolveStageExitPlacement);
  // a CLOSED/DOCKED-while-staged edge leaves nothing to re-place - the
  // state guard keeps this a no-op there.
  function placeHostAfterStageExit() {
    if (state !== STATE_FULL) return;
    var slot = document.getElementById('player-slot');
    if (resolveStageExitPlacement(!!slot) === 'slot') mountInSlot(slot);
    else dock();
  }

  // ---- FR-1 (T1, v1.22.2): audio "fullscreen" -- CSS full-viewport expand ---
  // NOT the Fullscreen API (see `resolveFsButtonAction` above) -- a plain
  // class toggle on `host` (`#player-wrapper`), styled by T2 as
  // `position: fixed; inset: 0` only when BOTH `.audio-mode` and
  // `.audio-expanded` are present. FULL-only, matching every other
  // fullscreen/gesture guard in this file (`state !== STATE_FULL` checks
  // throughout) -- a docked mini-player audio item has no expand affordance.
  // v1.120 (Dean, audio parity): the ONE audio-expand setter. Owns the class,
  // the `#fs-btn` aria toggle state, the body freeze/black belt (mirrors video
  // faux fullscreen's `ft-css-fullscreen`), and the control-bar auto-hide cycle
  // (reveal+arm on expand; cancel+show on collapse). toggleAudioExpand (the
  // button) and exitAudioExpand (force-off) both route through it.
  function setAudioExpanded(on) {
    if (!host) return;
    host.classList.toggle('audio-expanded', !!on);
    // Cheap a11y (v1.22.2): reflect the toggle state on the reused `#fs-btn`.
    if (fsBtn) fsBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
    if (typeof document !== 'undefined' && document.body) {
      document.body.classList.toggle('ft-audio-expanded', !!on);
      // v1.311.2 (Dean): the real iOS lock, like faux fullscreen - overflow:hidden
      // alone let a swipe scroll the page behind the expanded view. Collapsing
      // restores the entry scroll (or where a navigation placed the page).
      var BL = playerBodyLock();
      if (BL) {
        if (on) BL.lock(document, window, 'audio-expanded');
        else BL.release(document, window, 'audio-expanded');
      }
    }
    if (on) revealControlsAndReArm();
    else { clearControlsAutoHide(); clearRevealGrace(); showControlsBar(); }
    refreshMinimizeButton(); // v1.362: no chevron on the expanded view
  }

  function toggleAudioExpand() {
    if (!host || state !== STATE_FULL) return;
    setAudioExpanded(!host.classList.contains('audio-expanded'));
  }

  // v1.141 (Dean): desktop audio fullscreen - the REAL Fullscreen API (the
  // v1.138 stage, via enterFullscreen()) and the expanded now-playing view
  // together, one button press. Exit is symmetric and total: EITHER surface
  // live (the class, or any native fullscreen - including a bare staged
  // fullscreen carried in from a video advance) -> BOTH drop in one press;
  // the fullscreenchange listener in wireHostListeners mirrors the same
  // ruling for Esc/API exits. A refused requestFullscreen degrades to the
  // in-window expanded view (the pre-v1.141 desktop behavior) - the next
  // press exits cleanly through the class half of the toggle.
  function toggleAudioExpandFullscreen() {
    if (!host || state !== STATE_FULL) return;
    if (host.classList.contains('audio-expanded') || inNativeFullscreen()) {
      exitAudioExpand();
      if (inNativeFullscreen() && document.exitFullscreen) {
        var px = document.exitFullscreen();
        if (px && px.catch) px.catch(function () {});
      }
    } else {
      setAudioExpanded(true);
      var pe = enterFullscreen();
      if (pe && pe.catch) pe.catch(function () {});
    }
  }

  // Force-clears the expanded class. Called from every FULL-exit path
  // (`teardownMediaState()`, `dock()`, `close()` below) so the expanded view
  // can NEVER survive a dock/close/navigate-away and start the next FULL
  // session already expanded (AC5). Also the target of the secondary desktop
  // Escape exit affordance (see the dedicated keydown listener in
  // `wireHostListeners` below). Safe to call unconditionally (no-ops if the
  // class isn't present or `host` doesn't exist yet).
  function exitAudioExpand() {
    setAudioExpanded(false);
  }

  // ---- one-time element-scoped listener wiring (never re-run) ----------------
  // Every listener here is attached to the HOST or an element inside it, so it
  // travels with the host wherever it's reparented -- no add/remove churn
  // across FULL<->DOCKED is needed for these. Only the FULL-only DOCUMENT
  // shortcuts (keydown, orientation) are additionally guarded by `state`.
  function wireHostListeners() {
    initVolume(); // FR-2 (T2, v1.21.0): apply/hide the persisted volume BEFORE any playback below
    initPlaybackRate(); // FR-4 (T1, v1.22.1): apply the persisted speed BEFORE any playback below

    mediaPlayer.addEventListener('play', startProgressSaver);
    mediaPlayer.addEventListener('play', function () { setAutoStartRefused(false); }); // v1.334: it plays - the Tap to play cue goes
    mediaPlayer.addEventListener('pause', stopProgressSaver);
    // F-D (v1.27.1): the SECOND background-audio handoff trigger -- see
    // `handlePossibleIOSPrePauseHandoff`'s own comment for the full
    // rationale (iOS can system-pause an inline video BEFORE
    // `visibilitychangeHidden` fires) and its layered safety guards.
    mediaPlayer.addEventListener('pause', handlePossibleIOSPrePauseHandoff);
    // v1.131 (CarPlay pause diagnostics): raw pause/play provenance for the
    // video element - no-ops unless the ?debugLifecycle=1 flag is on. Passive
    // observers; registered AFTER the handoff trigger so the suppression flag
    // they record reflects the same synchronous dispatch it guards.
    mediaPlayer.addEventListener('pause', function () { recordDiagnosticPauseEvent('video'); });
    // Lock-to-audio phase 1: the timing log's video marks (passive; one null
    // check each while no timing record is open - see bgTimingCur).
    mediaPlayer.addEventListener('pause', bgTimingOnVideoPause);
    mediaPlayer.addEventListener('playing', bgTimingOnVideoPlaying);
    mediaPlayer.addEventListener('timeupdate', bgTimingOnVideoTime);
    mediaPlayer.addEventListener('play', function () { recordLifecycleEvent('media:play', { detail: mediaPlayDetail('video') }); });
    // v1.336 (D1 instrument): the video's own state at each event that can start,
    // stop or starve its picture - no-ops unless the ?debugLifecycle=1 flag is on.
    ['pause', 'playing', 'waiting', 'stalled', 'emptied', 'error', 'resize', 'loadstart', 'webkitpresentationmodechanged'].forEach(function (evName) {
      mediaPlayer.addEventListener(evName, function () { recordVideoState(evName); });
    });
    // v1.27.2 (pre-pause candidate bridge): any resumed playback invalidates
    // a pending candidate -- the pause it described is no longer "the last
    // thing that happened" (e.g. user paused, changed their mind, hit play,
    // THEN locked: the lock must consult live state, not the stale pause).
    mediaPlayer.addEventListener('play', function () { prePauseCandidateAt = 0; });
    // v1.27.2 (two-reviewer gate fix): host-level, capture-phase,
    // passive gesture stamps -- the veto signal that distinguishes a USER
    // pause (always preceded by an in-page gesture: a tap on the native
    // iOS controls, the custom bar, the art, the dock) from an iOS SYSTEM
    // pause (never preceded by one). Capture-phase so native-controls taps
    // that never bubble a dedicated JS event of their own are still seen as
    // raw touch/mouse activity on the host; passive so scrolling/gesture
    // layers are unaffected. See lastUserGestureAt's own comment for the
    // full rationale + trade-off.
    ['touchstart', 'mousedown', 'click'].forEach(function (evt) {
      host.addEventListener(evt, function () { lastUserGestureAt = Date.now(); }, { passive: true, capture: true });
    });
    // v1.406.0 A2: the cover's drop signals (coverOnWebEvent decides per owner), native's picture, and picture-in-picture
    ['playing', 'seeked', 'error'].forEach(function (evt) { mediaPlayer.addEventListener(evt, coverOnWebEvent); });
    mediaPlayer.addEventListener('ftpictureready', function () { if (coverNative) coverDrop('picture-ready'); });
    mediaPlayer.addEventListener('enterpictureinpicture', function () { coverDrop('pip'); });
    mediaPlayer.addEventListener('webkitpresentationmodechanged', function () { if (mediaPlayer.webkitPresentationMode === 'picture-in-picture') coverDrop('pip'); });
    // v1.27.0 (background-audio-for-video, EXPERIMENTAL): the SAME
    // progress-saver + Media-Session play/pause-state wiring, on the hidden
    // audio element. `attemptBackgroundAudioHandoff` pauses `mediaPlayer`
    // (firing its own 'pause' above, which stops the saver) as part of every
    // handoff attempt; once `bgAudioEl.play()` actually resolves, ITS 'play'
    // event is what restarts the saver (now reading `activeMediaElement()`,
    // so it correctly follows whichever element is active) -- without this,
    // progress would silently stop saving for the entire background-audio
    // span. `releaseBackgroundAudioElement`'s own `pause()` (SWAP_BACK) then
    // stops it again, and `mediaPlayer.play()` (also part of SWAP_BACK)
    // restarts it via the listener above -- the saver always follows
    // whichever element is actually playing, with no state-machine-aware
    // branching needed here.
    // F-A (v1.27.1 REGRESSION FIX): every one of these four is gated on
    // `activeMediaElement() === bgAudioEl` -- i.e. a REAL handoff is actually
    // active (bgAudioState is HANDING_OFF/BACKGROUND_AUDIO). Without this
    // guard, `primeBackgroundAudioElement`'s own MUTED play()->pause()
    // "bless" cycle on `bgAudioEl` ALSO fired these listeners: (a) it
    // stopped+restarted the progress saver mid-real-playback for no reason,
    // and worse, (b) it raced `setPlaybackState('playing'/'paused')` against
    // `mediaPlayer`'s OWN listeners just above -- the prime's play() resolves
    // (setting 'playing') then its pause() resolves (setting 'paused')
    // AFTER the real video's own 'play' already asserted 'playing', so the
    // prime's cleanup silently overwrote MediaSession's playbackState back to
    // 'paused' right under a still-playing video. iOS consults exactly that
    // state to decide whether to keep a native-fullscreen video's audio alive
    // in the background -- this was the v1.25.2 regression Dean hit, present
    // even with `backgroundAudioForVideo` OFF (priming always ran
    // unconditionally, per F3). Scoping all four to "only when bgAudioEl is
    // ACTUALLY the active surface" makes the prime's play/pause cycle a
    // complete no-op for every one of them; a real handoff (which flips
    // `bgAudioState`, and therefore `activeMediaElement()`) is unaffected.
    bgAudioEl.addEventListener('play', function () { if (activeMediaElement() !== bgAudioEl) return; startProgressSaver(); });
    bgAudioEl.addEventListener('pause', function () { if (activeMediaElement() !== bgAudioEl) return; stopProgressSaver(); });
    bgAudioEl.addEventListener('play', function () { if (activeMediaElement() !== bgAudioEl) return; setPlaybackState('playing'); updatePositionState(true); cancelKeepAliveIdleStop(); });
    bgAudioEl.addEventListener('pause', function () { if (activeMediaElement() !== bgAudioEl) return; setPlaybackState('paused'); updatePositionState(true); armKeepAliveIdleStop(); });
    // v1.131 (CarPlay pause diagnostics): same raw provenance pair for the
    // background-audio sidecar - deliberately UNfiltered by
    // activeMediaElement() (unlike the state-sync listeners above): a pause
    // arriving on the non-active element is itself diagnostic signal.
    bgAudioEl.addEventListener('pause', function () { recordDiagnosticPauseEvent('bgAudio'); });
    bgAudioEl.addEventListener('play', function () { recordLifecycleEvent('media:play', { detail: mediaPlayDetail('bgAudio') }); });
    // Lock-to-audio phase 1: the sidecar's 'playing' and first real advance
    // (passive marks; gated on a real handoff being the active surface).
    bgAudioEl.addEventListener('playing', bgTimingOnSidecarPlaying);
    bgAudioEl.addEventListener('timeupdate', bgTimingOnSidecarTime);
    // v1.27.0 (F2, two-reviewer gate): bgAudioEl's own 'ended' counterpart to
    // mediaPlayer's completion cascade below -- ONLY acts when this element
    // is the one actually BACKGROUND_AUDIO-playing for the current item
    // (mediaPlayer's own 'ended' never fires while it's the hidden element
    // running to completion, so without this the whole completion cascade
    // -- progress reset, Media Session state, loop, autoplay-next -- was
    // simply unreachable for a video that finished while backgrounded). See
    // `runEndedCompletionCascade`'s own comment (above `handleAutoplayNext`)
    // for the shared semantics and the autoplay-next-while-backgrounded
    // decision.
    bgAudioEl.addEventListener('ended', function () {
      if (bgAudioState !== BG_AUDIO_STATES.BACKGROUND_AUDIO) return;
      runEndedCompletionCascade(bgAudioEl, { backgrounded: true });
    });
    // v1.41.12: chapter-loop boundary clamp for the background-audio clock --
    // see enforceChapterLoop (a lock-screen album-track loop must wrap exactly
    // like the foreground one).
    bgAudioEl.addEventListener('timeupdate', enforceChapterLoop);
    // v1.27.0: gesture-prime coverage for mobile video's NATIVE `controls`
    // strip (FULL, native-controls round) -- that strip's own internal tap
    // handling isn't interceptable from this file, but `touchstart` on the
    // `<video>` itself fires BEFORE it, in the capture phase, so priming from
    // there runs inside the SAME synchronous gesture as whatever the native
    // strip goes on to do (including a native Play tap). Passive + never
    // calls preventDefault/stopPropagation, so it can never interfere with
    // the native strip's own handling -- purely additive.
    mediaPlayer.addEventListener('touchstart', primeBackgroundAudioElement, { passive: true, capture: true });
    // C2 remediation (v1.16.0) / FR-3 (T3) / FR-7 (TF, v1.22.0, AC48/AC51/
    // AC53): reset-to-0 + progress-0 save, `setPlaybackState('none')`,
    // autoplay-next, and loop-replay used to be FOUR separate listeners
    // here. v1.27.0 (F2, two-reviewer gate) consolidated them into the
    // shared `runEndedCompletionCascade` (above `handleAutoplayNext`) so
    // `bgAudioEl`'s own 'ended' counterpart (wired above) can run the exact
    // same semantics instead of a second, drifting copy -- see that
    // function's own comment for the full rationale (including the
    // autoplay-next-while-backgrounded decision). This single listener,
    // registered in the SAME relative position the first of the four used to
    // occupy, reproduces their combined observable behavior byte-for-byte.
    mediaPlayer.addEventListener('ended', function () {
      runEndedCompletionCascade(mediaPlayer);
    });
    // v1.161.2 (Dean device bug: AirPods/lock-screen play-pause dropped the first
    // press during background play). These MUST be guarded on "is the video the
    // ACTIVE element", exactly like bgAudioEl's own pair above - during a
    // background handoff the video is DELIBERATELY paused while the hidden sidecar
    // keeps playing, and an UNGUARDED `pause` here stamped MediaSession
    // playbackState='paused' over the truth, so iOS thought we were paused and the
    // first AirPods squeeze sent PLAY (a no-op on the already-playing sidecar)
    // instead of PAUSE. When the sidecar is active, the sidecar's own guarded
    // listeners own playbackState; when the video is active (the common case,
    // feature-off/desktop/audio-only, where activeMediaElement() is always
    // mediaPlayer) this is a no-op guard and behaviour is byte-unchanged.
    mediaPlayer.addEventListener('play', function () { if (activeMediaElement() !== mediaPlayer) return; setPlaybackState('playing'); updatePositionState(true); });
    mediaPlayer.addEventListener('pause', function () { if (activeMediaElement() !== mediaPlayer) return; setPlaybackState('paused'); updatePositionState(true); });
    // Feature A (v1.26.1, Shorts player-size jump)'s no-data fallback + lazy
    // per-item dimensions backfill, and F2's same-session orientation
    // self-heal, used to be wired ONCE here, reading `currentData`/
    // `currentId` LIVE on every fire. Moved into `setupForMedia` (F4,
    // two-reviewer follow-up) -- see that function's own comment for why:
    // a fast prev/next could let a PREVIOUS item's late 'loadedmetadata'
    // resolve after `currentData`/`currentId` had already moved on to the
    // NEXT item, POSTing the previous item's dimensions under the next
    // item's id.
    mediaPlayer.addEventListener('loadedmetadata', function () { updatePositionState(true); });
    mediaPlayer.addEventListener('durationchange', function () { updatePositionState(true); });
    mediaPlayer.addEventListener('seeked', function () { updatePositionState(true); });
    mediaPlayer.addEventListener('ratechange', function () {
      if (isDebugLifecycleEnabled()) recordLifecycleEvent('media:rate', { detail: 'rate=' + mediaPlayer.playbackRate + ' def=' + mediaPlayer.defaultPlaybackRate }); // v1.362.2 (D5)
      updatePositionState(true);
      if (holdLocked && holdRatePickDecision({ locked: true, defaultAtEngage: holdDefaultAtEngage, defaultNow: mediaPlayer.defaultPlaybackRate, rateNow: mediaPlayer.playbackRate }) === 'drop') dropHold();
    });
    mediaPlayer.addEventListener('timeupdate', function () { updatePositionState(false); });
    mediaPlayer.addEventListener('timeupdate', checkSleepTimer); // v1.417.0
    mediaPlayer.addEventListener('play', sleepOnPlay);
    // v1.121 (Dean, lock-blip tuning): position pre-sync -- throttled off
    // timeupdate (>=10s between syncs; timeupdate only fires while playing, so
    // a paused player never syncs), plus an immediate re-sync on a REAL user
    // jump (seeked -- the buffer window must follow a scrub NOW, not in 10s).
    // presyncBackgroundAudioPosition's own pure gate makes both no-ops unless
    // the experimental setting + the whole bg-audio eligibility chain hold.
    mediaPlayer.addEventListener('timeupdate', function () {
      var now = Date.now();
      if (now - lastBgAudioPresyncAt < PRESYNC_THROTTLE_MS) return;
      lastBgAudioPresyncAt = now;
      presyncBackgroundAudioPosition();
    });
    mediaPlayer.addEventListener('seeked', function () {
      lastBgAudioPresyncAt = Date.now(); // a jump-sync counts as the cadence tick
      presyncBackgroundAudioPosition();
    });
    // v1.41.12: chapter-loop boundary clamp (foreground element) -- see
    // enforceChapterLoop's own comment for the live/background contracts.
    mediaPlayer.addEventListener('timeupdate', enforceChapterLoop);

    // FR-2 (T2, v1.21.0): the custom control bar's own reactions to native
    // media events -- additional listeners alongside every one above, none of
    // which they replace or interfere with.
    mediaPlayer.addEventListener('play', updatePlayPauseUI);
    mediaPlayer.addEventListener('pause', updatePlayPauseUI);
    mediaPlayer.addEventListener('ended', updatePlayPauseUI);
    mediaPlayer.addEventListener('play', startFillLoop);
    mediaPlayer.addEventListener('pause', stopFillLoop);
    // v1.119: faux-fullscreen control-bar auto-hide follows playback -- start the
    // fade countdown on play, and reveal+hold the bar on pause/ended (a paused
    // frame keeps its scrubber). No-ops entirely outside faux fullscreen.
    mediaPlayer.addEventListener('play', armControlsAutoHide);
    // v1.362.1 (D1, D4): the chevron peeks when playback starts and shows again on a pause.
    mediaPlayer.addEventListener('play', peekMinimizeButton);
    mediaPlayer.addEventListener('pause', refreshMinimizeButton);
    mediaPlayer.addEventListener('pause', function () { clearControlsAutoHide(); showControlsBar(); });
    mediaPlayer.addEventListener('ended', function () { clearControlsAutoHide(); showControlsBar(); });
    // v1.119: ANY tap on the video OR the bar reveals the bar and restarts the
    // fade -- so it's always one tap away. (A continuous seek DRAG emits
    // pointermove/input, not pointerdown, so the fade timer's own `!isScrubbing`
    // guard -- plus the 'change' re-arm -- is what keeps the bar up through a
    // long scrub; see armControlsAutoHide.) Additive + passive: the skip/hold
    // gesture layer is untouched (a single tap just reveals; it triggers no
    // skip). No-op outside an immersive overlay.
    // (v1.120: the audio cover-art tap surface #audio-bg-art is deliberately NOT
    // wired here -- its own click handler reveals a HIDDEN bar WITHOUT toggling
    // play/pause, then toggles only when the bar is already up. A blind reveal
    // here would let that same tap ALSO toggle playback -- a reveal that pauses.
    // v1.134: the VIDEO surface now has a single-tap toggle too, and it keeps
    // this instant blind reveal by STAMPING when a gesture's own touch-down
    // woke a hidden bar -- videoSingleTapOrReveal treats that tap as consumed
    // by the reveal. The stamp is re-written on EVERY gesture (hidden -> now,
    // visible -> 0) so it can never go stale across gestures; see
    // videoSingleTapOrReveal's header for the full mechanism.)
    // Gate C1 (v1.134 fix round): the VIDEO listener registers on exactly ONE
    // down event - one physical touch fires BOTH pointerdown and touchstart,
    // and two invocations were not idempotent (the first's reveal removed the
    // class the second's read keyed on, zeroing the stamp -> the tap that
    // woke the bar also paused). pointerdown covers mouse+touch+pen wherever
    // PointerEvent exists; the touchstart fallback serves legacy WebKit. The
    // stamp write additionally routes through nextVideoTapStamp (the
    // idempotence belt - a fresh same-gesture stamp survives a visible-bar
    // read even if a second invocation ever returns).
    var videoDownEvt = (typeof window !== 'undefined' && window.PointerEvent) ? 'pointerdown' : 'touchstart';
    mediaPlayer.addEventListener(videoDownEvt, function (e) {
      if (!inImmersiveMode()) { videoTapConsumedByRevealAt = 0; return; } // inline gestures also rewrite the stamp - no cross-mode staleness
      var wasHidden = !!(host && host.classList.contains('controls-autohidden'));
      videoTapConsumedByRevealAt = nextVideoTapStamp(
        wasHidden, videoTapConsumedByRevealAt, Date.now(), VIDEO_TAP_SAME_GESTURE_MS);
      revealControlsAndReArm();
      // v1.311.2 (Dean): this reveal is INSTANT (touch-down), so the second tap of
      // a sideways double-tap seek could land on the bar it just woke - #fs-btn
      // sits bottom-right and exited fullscreen. A bar woken from HIDDEN stays
      // untappable for one double-tap window.
      // Touch only: a mouse click (desktop native fullscreen) never double-taps.
      // v1.311.2 gate W3 (adversary, measured): a tap that CONTINUES a tap run - a
      // hot skip chain (tap 3+ of a chain lands with the bar already up), or the
      // second half of a double-tap whose first touch was held past the window
      // (double-taps pair touchEND to touchEND) - re-arms the grace too.
      var now = Date.now();
      var inTapRun = inTapRunDecision({ now: now, lastTapTime: lastTapTime, skipChainUntil: skipChainUntil, doubleTapMs: DOUBLE_TAP_MS });
      if ((wasHidden || inTapRun) && !(e && e.pointerType && e.pointerType !== 'touch')) armRevealGrace();
    }, { passive: true });
    // The BAR keeps the both-event blind reveal - it never stamps, so the
    // double-fire is harmless there (revealControlsAndReArm is idempotent).
    ['touchstart', 'pointerdown'].forEach(function (evt) {
      if (playerControls) playerControls.addEventListener(evt, function () { if (inImmersiveMode()) revealControlsAndReArm(); }, { passive: true });
    });
    mediaPlayer.addEventListener('ended', function () { stopFrozenSampler(); stopFillLoop(); updateSeekVisual(); });
    // v1.109: the seek-bar segment notches depend on total duration, so (re)build
    // them the moment it's known/changes (loadedmetadata/durationchange), on top
    // of the chapter-set-change build in applyChaptersForMedia.
    mediaPlayer.addEventListener('loadedmetadata', function () { if (!isScrubbing) updateSeekVisual(); buildSeekChapters(); });
    mediaPlayer.addEventListener('durationchange', function () { if (!isScrubbing) updateSeekVisual(); buildSeekChapters(); });
    mediaPlayer.addEventListener('seeked', function () { if (!isScrubbing) updateSeekVisual(); });
    mediaPlayer.addEventListener('volumechange', function () {
      if (sleepFade) return; // v1.417.0: a fade to sleep is not the reader's volume - never shown, never stored
      updateVolumeUI();
      if (volumeSettable) persistVolume(mediaPlayer.volume, mediaPlayer.muted);
    });

    // UI pass sweep S3 (D8.2): the toast's Start over = the old modal's "Start from
    // beginning", unchanged (a live-transcode source restarts at 0; otherwise seek 0 + play),
    // and the saved position is cleared on the server.
    if (resumeRestartBtn) {
      resumeRestartBtn.addEventListener('click', function () {
        hideResumeToast();
        startOverFromZero();
      });
    }
    // v1.363: the prompt's two buttons. Resume = the existing seek (resumeDirectly: a live
    // source restarts at the offset); Start from beginning = the toast's Start over path.
    if (resumeYesBtn) {
      resumeYesBtn.addEventListener('click', function () {
        hideResumePrompt(); // a programmatic dismiss must kill the countdown too
        resumeDirectly(savedProgress);
      });
    }
    if (resumeNoBtn) {
      resumeNoBtn.addEventListener('click', function () {
        hideResumePrompt();
        startOverFromZero();
      });
    }

    // v1.311.2 (Dean): the tappable ±15s buttons are gone on every surface (their
    // hover/tap reveal went with them); double-tap seek + its ripple remain.
    // v1.124 F2: desktop mouse-move reveals the auto-hidden control bar and
    // restarts the fade countdown (the desktop convention - touch devices
    // use the touchstart/pointerdown reveal above). No-op outside an immersive
    // overlay (inline never auto-hides), and armControlsAutoHide's own guards
    // keep it from ever hiding while paused/ended/scrubbing.
    host.addEventListener('mousemove', function () { if (inImmersiveMode()) revealControlsAndReArm(); });

    // ---- FR-2 (T2, v1.21.0): the custom control bar's own listeners --------

    if (playerControls) {
      // A single delegated stopPropagation (mirrors dockCloseBtn's own
      // e.stopPropagation() in ensureDockChrome() below): every control-bar
      // click -- a button OR a plain click-not-drag on a range track -- must
      // never bubble to `#player-dock`'s tap-to-expand listener, or tapping
      // play/pause (or the seek/volume track) while DOCKED would BOTH act on
      // the control AND navigate to the watch page.
      playerControls.addEventListener('click', function (e) { e.stopPropagation(); });
    }

    // v1.43.1 B3 (Dean: "space pauses the video"): a POINTER click on any
    // player button (play/pause, skip, mute, CC, fullscreen, chapters rows)
    // leaves that button FOCUSED. The keyboard-shortcut switch below
    // correctly early-returns while a BUTTON has focus (so Space/Enter keep
    // activating focused controls for keyboard users) -- but it can't
    // preventDefault there, so after a mouse/tap on e.g. the pause button,
    // the NEXT Space keystroke re-fires that button via the browser's
    // click-the-focused-button default and toggles playback the user never
    // asked for. Fix at the focus source: blur pointer-driven button clicks.
    // `e.detail === 0` is a KEYBOARD activation (Enter/Space synthesize a
    // detail-0 click) -- those keep focus, so Tab-navigation is untouched.
    // Capture phase, because the control bar's delegated stopPropagation
    // above would keep a bubble-phase listener from ever seeing bar clicks.
    host.addEventListener('click', function (e) {
      notePlayerLift(); // v1.362.2 (D5): a click on the player (the bar's button) is the lift for g=
      if (e.detail === 0) return; // keyboard activation -- a11y focus stays
      var btn = e.target && e.target.closest ? e.target.closest('button') : null;
      if (btn) btn.blur();
    }, true);

    if (ppBtn) {
      ppBtn.addEventListener('click', function () {
        primeBackgroundAudioElement(); // v1.27.0: synchronous gesture-prime BEFORE the play() below (DOCKED + non-native-controls FULL path)
        togglePlayPause('bar-button');
      });
    }

    // v1.73 (Dean ruling 6): the audio Prev/Next pair - queue-aware manual
    // steps (manualTrackStep). Wired once with the rest of the bar.
    if (trackPrevBtn) trackPrevBtn.addEventListener('click', function () { manualTrackStep('prev'); });
    if (trackNextBtn) trackNextBtn.addEventListener('click', function () { manualTrackStep('next'); });

    if (seekBar) {
      // v1.109: keep the chapter-segment overlay aligned to the seek bar as it
      // resizes -- window resize, the mobile two-row reflow, dock/expand -- all
      // change the bar's box and fire this. ResizeObserver observes SIZE, and our
      // layout changes always change the bar's width, so this covers the moves
      // too. Guarded for environments without it (older engines / jsdom).
      if (typeof ResizeObserver !== 'undefined') {
        seekChaptersRO = new ResizeObserver(function () { positionSeekChapters(); });
        seekChaptersRO.observe(seekBar);
      }
      // v1.92: storyboard scrub preview. pointermove drives BOTH desktop hover
      // (mouse moves over the bar) and touch-drag (moves arrive while the
      // finger is down / the pointer is captured), so one handler covers both.
      // Guarded internally by currentData.storyboard, so it is inert for
      // audio/short/legacy items. Hide on leave/up/cancel.
      seekBar.addEventListener('pointermove', function (e) { updateSeekPreview(e.clientX); });
      seekBar.addEventListener('pointerdown', function (e) { updateSeekPreview(e.clientX); });
      seekBar.addEventListener('pointerleave', hideSeekPreview);
      seekBar.addEventListener('pointerup', hideSeekPreview);
      seekBar.addEventListener('pointercancel', hideSeekPreview);
      // Visual scrub only (AC15): updates the fill/current-time display but
      // NEVER touches `currentTime` -- only 'change' below commits.
      seekBar.addEventListener('input', function () {
        isScrubbing = true;
        var ratio = Math.max(0, Math.min(1, Number(seekBar.value) || 0));
        var total = seekTotalDuration();
        seekBar.style.setProperty('--seek-fill', (ratio * 100) + '%');
        if (timeCur) timeCur.textContent = formatDuration(ratio * total);
        // v1.109 (Dean, follow-along): deliberately DON'T dispatch the current
        // chapter here. The title chip + menu row reflect the COMMITTED playhead
        // ("what you're watching"); the scrub TARGET ("where you'd land") is
        // already surfaced by the hover tooltip (updateSeekPreview, pointermove).
        // On release, 'seeked' -> updateSeekVisual re-syncs them to the new spot.
      });
      // The ONLY place a scrub is committed -- pure `seekCommitTarget`
      // resolves the absolute target for both a normal source and a
      // live-transcode one (AC16), and a committed live-mode seek restarts
      // the stream exactly as the existing skip() does above.
      seekBar.addEventListener('change', function () {
        isScrubbing = false;
        // v1.119: a committed scrub is interaction -- reveal the bar (in case a
        // fire landed just before) and restart the fade countdown from release.
        revealControlsAndReArm();
        if (!mediaPlayer) return;
        var ratio = Number(seekBar.value);
        var target = seekCommitTarget({
          duration: mediaPlayer.duration,
          ratio: ratio,
          liveMode: liveMode,
          liveTotal: currentData && currentData.duration,
        });
        disarmChapterLoopIfSeekOutside(target); // v1.41.12 gate W3: scrubbing out of the loop disarms it
        if (liveMode) {
          startLiveStream(target, true);
        } else {
          mediaPlayer.currentTime = target;
        }
        saveProgressToServer(target);
        if (!mediaPlayer.paused) startFillLoop();
      });

      // v1.34 T6 (Dean, "proper video scrubbing -- right now it's tap only"):
      // pointer-capture DRAG scrubbing over the same range input. A native
      // <input type=range> drags fine with a mouse, but on iOS a touch-drag
      // is routinely stolen by scroll handling and the native thumb tracking
      // is unreliable -- so this takes over the pointer entirely
      // (setPointerCapture + preventDefault) and drives the SAME
      // input/change pipeline above: 'input' per move (visual fill + time
      // preview, never a currentTime touch -- AC15 semantics preserved) and
      // ONE 'change' on release (the sole commit point, so the
      // live-transcode reload-seek path is byte-identical). Keyboard
      // arrow-key seeking is untouched (native events still fire). The
      // matching CSS half is `.pc-range { touch-action: none; }` (the seek bar
      // carries both classes) -- without it, iOS cancels the pointer stream
      // mid-drag for page scrolling.
      if (typeof seekBar.setPointerCapture === 'function' && typeof PointerEvent !== 'undefined') {
        var seekDragging = false;
        var seekRatioFromPointer = function (e) {
          var rect = seekBar.getBoundingClientRect();
          return scrubRatioFromPointer(e.clientX, rect.left, rect.width);
        };
        var applySeekDragRatio = function (ratio, evtName) {
          if (ratio === null) return;
          seekBar.value = String(ratio);
          seekBar.dispatchEvent(new Event(evtName));
        };
        var endSeekDrag = function (e) {
          if (!seekDragging) return;
          seekDragging = false;
          var ratio = e ? seekRatioFromPointer(e) : null;
          if (ratio !== null) seekBar.value = String(ratio);
          seekBar.dispatchEvent(new Event('change'));
        };
        seekBar.addEventListener('pointerdown', function (e) {
          if (e.pointerType === 'mouse' && e.button !== 0) return;
          seekDragging = true;
          try { seekBar.setPointerCapture(e.pointerId); } catch (_) { /* capture unsupported -- moves still arrive while over the bar */ }
          // Gate fix (adversarial): document-level one-shot backstops -- when
          // capture is unsupported and the release lands OFF the bar,
          // seekBar's own pointerup never fires, which would latch
          // isScrubbing true forever (freezing the fill/time display for the
          // session). With successful capture these fire redundantly after
          // the element's own handler -- endSeekDrag's seekDragging guard
          // makes the second call a no-op.
          document.addEventListener('pointerup', endSeekDrag, { once: true });
          document.addEventListener('pointercancel', endSeekDrag, { once: true });
          applySeekDragRatio(seekRatioFromPointer(e), 'input');
          e.preventDefault(); // we own this gesture: no native-range fallback, no scroll steal
        });
        seekBar.addEventListener('pointermove', function (e) {
          if (!seekDragging) return;
          applySeekDragRatio(seekRatioFromPointer(e), 'input');
        });
        seekBar.addEventListener('pointerup', endSeekDrag);
        seekBar.addEventListener('pointercancel', function () {
          // The system stole the pointer (rare with touch-action:none, but
          // possible) -- commit wherever the thumb currently sits rather
          // than leaving isScrubbing latched true forever.
          endSeekDrag(null);
        });
      }
    }

    if (muteBtn) {
      muteBtn.addEventListener('click', function () {
        if (mediaPlayer) mediaPlayer.muted = !mediaPlayer.muted;
      });
    }

    if (volBar) {
      volBar.addEventListener('input', function () {
        if (!mediaPlayer) return;
        var v = clampVolume(volBar.value);
        if (v === null) return;
        mediaPlayer.volume = v;
        if (v > 0 && mediaPlayer.muted) mediaPlayer.muted = false; // raising volume off 0 implies un-muting, matching native <audio controls> behavior
      });
      // v1.41.11 (Dean, paraphrased: the mouse scroll wheel should change the volume
      // slider as it does on the big video sites): wheel OVER THE SLIDER ONLY -- deliberately not over the
      // whole video (Dean's pick), so the page keeps scrolling normally
      // everywhere else. 5% steps, same as the ArrowUp/ArrowDown shortcuts;
      // passive:false because preventDefault must stop the page scroll while
      // the cursor is on the slider. All UI sync + persistence rides the
      // existing 'volumechange' listener.
      volBar.addEventListener('wheel', function (e) {
        if (!mediaPlayer) return;
        e.preventDefault();
        adjustVolume(e.deltaY < 0 ? VOLUME_STEP : -VOLUME_STEP);
      }, { passive: false });
    }

    // FR-4 (T1, v1.22.1) / v1.50.3 (Dean, item A): the persistent speed
    // button -- placed immediately before `#fs-btn` in the markup (see the
    // shells' `#player-host-template`). Since v1.50.3 it opens a PICKER
    // (#speed-menu, the chapters-menu popup pattern) instead of blind-
    // cycling: pure buildSpeedMenuModel supplies the rows; selection routes
    // through the SAME applyPlaybackRate the </> shortcuts use, so the
    // defaultPlaybackRate/label/persist trio can never diverge (FIX 1,
    // v1.22.1 gate round -- see loadStoredPlaybackRate's block comment).
    function buildSpeedMenu() {
      if (!speedMenu) return;
      speedMenu.setAttribute('role', 'menu');
      speedMenu.setAttribute('aria-label', 'Playback speed');
      while (speedMenu.firstChild) speedMenu.removeChild(speedMenu.firstChild);
      var model = buildSpeedMenuModel(mediaPlayer ? mediaPlayer.playbackRate : 1);
      model.forEach(function (row) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'chapters-menu-item speed-menu-item' + (row.active ? ' active' : '');
        btn.setAttribute('role', 'menuitemradio'); // container gets role="menu" below (gate S2 -- no orphaned menuitemradio)
        btn.setAttribute('aria-checked', row.active ? 'true' : 'false');
        btn.textContent = row.label; // textContent only, never innerHTML
        btn.addEventListener('click', function () {
          applyPlaybackRate(row.rate);
          closeSpeedMenu();
        });
        speedMenu.appendChild(btn);
      });
    }
    // v1.90 (Dean: "show all 8, no scroll" on mobile): the inline #speed-menu is
    // bounded to the (often short, letterboxed) video box -- the v1.50.3 C1 clamp
    // keeps it there so its own scroll works -- so on mobile it can only show ~4-5
    // of the 8 rates and you must scroll for the faster ones. On mobile we instead
    // present the picker as a BODY-LEVEL bottom sheet, which escapes the box and
    // shows ALL EIGHT rates at full tap size with no scroll. Desktop keeps the
    // inline popup unchanged. The sheet is transient (built on open, removed on
    // close) and lives on document.body, so it never touches the host reparent.
    // Only shown where the CUSTOM bar is (mobile audio + inline video); native
    // iOS fullscreen video uses the native player's own speed control, and
    // css-fullscreen is class-based (not the Fullscreen API), so a high z-index
    // body child renders on top of both.
    var speedSheet = null;
    function closeSpeedSheet() {
      if (speedSheet && speedSheet.parentNode) speedSheet.parentNode.removeChild(speedSheet);
      speedSheet = null;
      if (speedBtn) speedBtn.setAttribute('aria-expanded', 'false');
    }
    function openSpeedSheet() {
      closeSpeedSheet();
      var backdrop = document.createElement('div');
      backdrop.className = 'speed-sheet-backdrop';
      var sheet = document.createElement('div');
      sheet.className = 'speed-sheet';
      sheet.setAttribute('role', 'menu');
      sheet.setAttribute('aria-label', 'Playback speed');
      buildSpeedMenuModel(mediaPlayer ? mediaPlayer.playbackRate : 1).forEach(function (row) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'chapters-menu-item speed-menu-item' + (row.active ? ' active' : '');
        btn.setAttribute('role', 'menuitemradio');
        btn.setAttribute('aria-checked', row.active ? 'true' : 'false');
        btn.textContent = row.label; // textContent only, never innerHTML
        btn.addEventListener('click', function () { applyPlaybackRate(row.rate); closeSpeedSheet(); });
        sheet.appendChild(btn);
      });
      backdrop.appendChild(sheet);
      // Tap the backdrop (outside the sheet) to dismiss; pointerdown for iOS
      // parity with the rest of the player's tap-outside handling.
      backdrop.addEventListener('click', function (e) { if (e.target === backdrop) closeSpeedSheet(); });
      // LOAD-BEARING (slim-gate CRITICAL-1): stash the handle BEFORE appending.
      // Without it `speedSheet` stays null, so closeSpeedSheet() (rate-pick,
      // backdrop tap, closeSpeedMenu teardown) is a no-op -- the scrim never
      // dismisses and every tap stacks another. closeSpeedSheet() nulls it again.
      speedSheet = backdrop;
      document.body.appendChild(backdrop);
      if (speedBtn) speedBtn.setAttribute('aria-expanded', 'true');
    }
    if (speedBtn) {
      speedBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        // v1.112: the speed row lives INSIDE the cog; opening the picker
        // replaces the settings menu (no stacked popups). CC/PiP rows toggle
        // in place and deliberately leave the cog open (state stays visible).
        closeSettingsMenu();
        if (!speedMenu) {
          // Defensive only (the parity test locks #speed-menu into all
          // seven shells): a shell somehow missing it degrades to a
          // step-faster button, CLAMPED at 2x -- a one-way ratchet, not the
          // old wrap; degraded but alive beats a dead button (gate W3
          // corrected this comment: the earlier version claimed a wrap the
          // code never had).
          if (mediaPlayer) applyPlaybackRate(stepPlaybackRateClamped(mediaPlayer.playbackRate, 1));
          return;
        }
        // v1.90: mobile -> the all-8 bottom sheet; desktop -> the inline popup.
        if (typeof isMobileFormFactor === 'function' && isMobileFormFactor()) {
          // Guard on DOM-attachment, not just a non-null ref (slim-gate delta
          // WARNING): dock() removes the sheet node by a module-scope query but
          // can't null this closure's `speedSheet`, so after a Back-button dock
          // the handle is STALE (points at a detached node). A bare `if
          // (speedSheet)` would take the close branch and eat the first tap; the
          // parentNode check falls a stale handle through to openSpeedSheet
          // (whose leading closeSpeedSheet nulls it) so the first tap opens.
          if (speedSheet && speedSheet.parentNode) closeSpeedSheet(); else openSpeedSheet();
          return;
        }
        var opening = speedMenu.hidden;
        if (opening) buildSpeedMenu(); // rebuild on every open -- the </> keys move the rate while closed
        speedMenu.hidden = !opening;
        // v1.50.3 gate C1: clamp AFTER unhiding (measurement needs rendered
        // geometry) -- same ordering contract as the chapters open path.
        if (opening) clampBarMenuHeight(speedMenu);
        speedBtn.setAttribute('aria-expanded', opening ? 'true' : 'false');
      });
    }

    if (fsBtn) {
      fsBtn.addEventListener('click', function () {
        var action = resolveFsButtonAction({ audioMode: host.classList.contains('audio-mode'), mobile: isMobileFormFactor() });
        if (action === 'audio-expand') {
          toggleAudioExpand();
          return;
        }
        if (action === 'audio-expand-fullscreen') {
          toggleAudioExpandFullscreen();
          return;
        }
        // v1.34.2 (Dean round 2): CUSTOM-mode mobile video fullscreen. On
        // iPhone, element fullscreen for <video> is ALWAYS the native
        // player (webkitEnterFullscreen -- a platform rule, no custom UI
        // possible inside it), which defeated the whole point of the
        // mobileCustomPlayer trial. In custom mode we use a CSS
        // faux-fullscreen instead: the host goes position:fixed inset:0
        // (see .css-fullscreen, style.css), keeping OUR bar -- chapters,
        // scrubbing, CC -- on top of a full-viewport picture. The same
        // button toggles back out. Native mode and desktop keep the real
        // Fullscreen API path below, byte-identical.
        // v1.34.3: keyed off the ACTIVE surface (not the async cached
        // settings flag, which introduced a click-time race): if the custom
        // bar is what's on screen for a mobile VIDEO, faux fullscreen is the
        // right behavior -- period.
        // v1.399.0 (S8): a video native plays with its picture takes the CSS fullscreen on every form factor (there is no media
        // in the element to present; rotation is the web's layout plus a new surface rect)
        if ((isMobileFormFactor() || nativeSurfaceOwned()) && !inNativeControlsMode() &&
            currentData && currentData.type !== 'audio' && state === STATE_FULL) {
          // restoreScroll: the ONLY restore-eligible off-caller (gate C1) --
          // an explicit user exit puts the page back where they left it;
          // inert on the ON direction (the plan captures, never restores).
          setCssFullscreen(!host.classList.contains('css-fullscreen'), { restoreScroll: true });
          return;
        }
        // 'native-fullscreen' -- EXISTING video path, byte-identical to
        // before this FR (AC4): never touched for `.audio-mode`.
        if (inNativeFullscreen()) {
          if (document.exitFullscreen) {
            var pe = document.exitFullscreen();
            if (pe && pe.catch) pe.catch(function () {});
          } else if (mediaPlayer.webkitExitFullscreen) {
            mediaPlayer.webkitExitFullscreen();
          }
        } else {
          var pf = enterFullscreen();
          if (pf && pf.catch) pf.catch(function () {});
        }
      });
    }

    // FR-8(b) (TG, v1.22.0, AC58-AC60): native Picture-in-Picture -- wired
    // ONCE here, alongside the rest of the custom bar, so it rides the
    // persistent host across FULL/DOCKED/CLOSED exactly like every other
    // control-bar listener above. Feature-detected per load (v1.404.0:
    // pipRouteDecision, WebKit answers its support only once media is loading):
    // browsers/contexts without support (or where it's been disabled) never
    // show a dead/inert button (AC58).
    // Hidden in `.audio-mode` via CSS (no PiP concept for an audio-only
    // element) -- independent of `.ff-mobile`, since PiP only ever matters
    // where the custom bar itself is the active control surface. Toggling
    // PiP is completely independent of the in-app dock (AC60): the two are
    // separate, additive affordances that never fight over `mediaPlayer`.
    if (pipBtn) {
      // No await and no timer before any call below: the click's user gesture must still be live (R3).
      pipBtn.addEventListener('click', function () {
        if (!mediaPlayer) return;
        var route = currentPipRoute();
        if (route === 'none' && !document.pictureInPictureElement) return; // a hidden row is not a door (and an empty element cannot float)
        if (route === 'native') {
          var na = nativeAudioApi();
          var want = !pipPresenting();
          if (na.pipPost(want ? 'start' : 'stop')) armPipWatchdog(want);
        } else if (route === 'presentation' && mediaPlayer.webkitPresentationMode === 'picture-in-picture') {
          armPipWatchdog(false);
          try { mediaPlayer.webkitSetPresentationMode('inline'); } catch (e1) { pipRefused(e1); }
        } else if (route === 'presentation' && !document.pictureInPictureElement) {
          armPipWatchdog(true);
          try { mediaPlayer.webkitSetPresentationMode('picture-in-picture'); } catch (e2) { pipRefused(e2); }
        } else if (document.pictureInPictureElement) {
          var px = document.exitPictureInPicture();
          if (px && px.catch) px.catch(pipRefused);
        } else {
          // WebKit can leave this promise unsettled (its presentation call no-ops behind the gates), so the watchdog runs until it settles
          armPipWatchdog(true);
          var pr;
          try { pr = mediaPlayer.requestPictureInPicture(); } catch (e3) { pipRefused(e3); return; }
          if (pr && pr.then) pr.then(clearPipWatchdog, pipRefused);
        }
      });
      // R4: the pressed state and the row follow the element, whoever started or ended PiP
      if (mediaPlayer) {
        ['enterpictureinpicture', 'leavepictureinpicture', 'webkitpresentationmodechanged', 'loadedmetadata'].forEach(function (t) {
          mediaPlayer.addEventListener(t, syncPipButton);
        });
        ['loadstart', 'emptied'].forEach(function (t) {
          mediaPlayer.addEventListener(t, function () { clearPipWatchdog(); syncPipButton(); });
        });
      }
      window.addEventListener('pagehide', clearPipWatchdog);
      syncPipButton();
    }

    // A6 (T16, v1.24 UX Round, Wave 5): CC (captions) toggle -- the ONE
    // approved exception to this round's "no player-control changes"
    // exclusion. Wired ONCE here, alongside the rest of the custom bar, so
    // it rides the persistent host across FULL/DOCKED/CLOSED exactly like
    // every other control-bar listener above. Visibility is driven entirely
    // by `setupForMedia()` per-load (gated on `data.hasSubtitles` -- track
    // AVAILABILITY is the only gate, never a second mobile-detection signal,
    // see that function below); this listener only toggles the <track>'s
    // `mode` (and the button's own pressed state) once the button is
    // actually visible/clickable. `textTracks[0]` is `ccTrack`'s live
    // TextTrack object -- read fresh on every click (rather than cached
    // once) since `mediaPlayer.load()` (called by `teardownMediaState()` on
    // every genuine new load) can invalidate a previously-held reference.
    //
    // Feature B (v1.26.1) + v1.124 F1: BOTH audio and video captions render
    // through the CUSTOM overlay now -- this handler is a SINGLE unified branch
    // (no media-type split, no `'showing'` toggle anywhere). Video used to use
    // the browser's native `<track>` paint (`mode='showing'`), which the custom
    // control bar occluded in fullscreen; F1 retired that. For BOTH types the
    // track is NEVER set to 'showing' -- it toggles between 'disabled' (CC off;
    // matches teardownMediaState()'s reset default, no cuechange events)
    // and 'hidden' (CC on; cuechange fires, but only the CUSTOM overlay --
    // wired once via the 'cuechange' listener just below -- ever renders
    // it). `audioCaptionsOn` is this controller's own on/off flag for the
    // overlay, independent of `track.mode` string.
    if (ccBtn) {
      ccBtn.addEventListener('click', function () {
        if (!mediaPlayer || !mediaPlayer.textTracks || !mediaPlayer.textTracks[0]) return;
        var track = mediaPlayer.textTracks[0];
        // v1.124 F1: BOTH audio AND video captions now render through the custom
        // z-index-9 overlay (`.cc-overlay`, above the controls bar). Video used
        // to use the browser's NATIVE `<track>` paint (`mode='showing'`), which
        // the custom control bar occluded in fullscreen (the bar overlays the
        // video's bottom band there by design, so native cues at the video's
        // bottom edge hid behind it). Routing video through the same overlay the
        // audio path already uses puts captions ABOVE the bar in every view, and
        // `mode='showing'` is no longer set anywhere. `audioCaptionsOn` is the
        // overlay's on/off flag for both media types now.
        setCaptionsOn(!audioCaptionsOn);
        track.mode = audioCaptionsOn ? 'hidden' : 'disabled';
        ccBtn.classList.toggle('active', audioCaptionsOn);
        ccBtn.setAttribute('aria-pressed', audioCaptionsOn ? 'true' : 'false');
        if (audioCaptionsOn) { ensureNativeCueList(); startNativeCcLoop(); renderActiveCueOverlay(track); } // v1.399.0 (S7): both are no-ops unless native plays the video
        else hideCaptionOverlay();
      });
    }

    // Feature B (v1.26.1) / v1.26.4 fix (frozen audio-CC overlay, on-device
    // iOS bug): the overlay's `cuechange` data source. `cuechange` fires for
    // 'hidden' track mode (per the WebVTT spec), which is the mode BOTH audio
    // and video captions use when CC is on (v1.124 F1). The handler is gated on
    // `audioCaptionsOn` (the overlay's on/off flag) -- when CC is OFF the mode is
    // 'disabled' and no cuechange fires anyway. There is no longer a native
    // video `'showing'` path (F1 retired it); both media types render here.
    //
    // ROOT CAUSE (v1.26.4, high confidence, Dean's iPhone): iOS WebKit does
    // not reliably fire `cuechange` on a TextTrack whose `mode` is 'hidden'
    // during ACTIVE playback (documented: Apple Developer Forums thread
    // 704536; video.js issue #7417) -- exactly the mode this overlay uses
    // for audio (see the click handler's own comment above). The original
    // fix bound `cuechange` ONLY on `ccTrack.track` (the TextTrack object),
    // which is what silently froze the overlay after its first paint: no
    // event, no repaint, forever. Two changes here:
    //
    //  1. DUAL binding: the WebVTT spec fires `cuechange` at BOTH the
    //     `<track>` ELEMENT and its `.track` TextTrack object -- bind the
    //     shared handler on both. The element-level listener also survives
    //     a `.track` object being replaced/recreated by the browser (the
    //     click handler's own comment above already distrusts cached
    //     `.track` references after `mediaPlayer.load()`); binding on
    //     `ccTrack` itself is immune to that. Reading `ccTrack.track`
    //     FRESH inside the handler (never captured) keeps this correct even
    //     if the TextTrack instance underneath has changed. Double delivery
    //     when both fire is harmless: `renderActiveCueOverlay`'s own
    //     idempotent guard (see its own comment) makes the second call a
    //     no-op.
    //  2. This dual binding is still NOT the fix that actually solves the
    //     freeze on iOS -- see the `timeupdate` fallback wired below, which
    //     is the load-bearing path.
    function handleCcCueChange() {
      // v1.124 F1: overlay captions now cover audio AND video, so this is gated
      // on the overlay's on/off flag rather than the media type. When captions
      // are OFF the track mode is 'disabled' and no cuechange fires anyway.
      if (!currentData || !audioCaptionsOn) return;
      if (ccTrack && ccTrack.track) renderActiveCueOverlay(ccTrack.track);
    }
    if (ccTrack) ccTrack.addEventListener('cuechange', handleCcCueChange);
    if (ccTrack && ccTrack.track) ccTrack.track.addEventListener('cuechange', handleCcCueChange);

    // ---- v1.34 T3 (Dean): chapter picker ------------------------------------
    // The button toggles a popup listing the loaded item's RESOLVED chapters
    // (server-side precedence: manual > embedded > description); picking one
    // seeks -- through startLiveStream for a live transcode (the reload-seek
    // path, which also keeps captions aligned via syncCcTrackToLiveOffset),
    // plain currentTime otherwise. The menu always ends with an
    // "Edit chapters" entry that opens common.js's textarea editor
    // (showChaptersEditor), so chapters can be ADDED to an item that has
    // none. All textContent, no innerHTML.
    function closeChaptersMenu() {
      if (chaptersMenu) chaptersMenu.hidden = true;
      if (chaptersBtn) chaptersBtn.setAttribute('aria-expanded', 'false');
      if (chapterNowEl) chapterNowEl.setAttribute('aria-expanded', 'false'); // v1.112: the label is the trigger now
      // v1.50.3 (comment corrected in the gate round): every CALLER of this
      // function (teardown via resetChaptersUi, outside taps, play/pause/
      // seek, menu row actions) must dismiss the speed picker for the
      // identical reasons -- one call covers both bar popups here. The ONE
      // site that does NOT route through this function is dock(), which
      // INLINES the equivalent statements against the module-level refs for
      // both menus (see its own comment) -- change one, change both.
      closeSpeedMenu();
      closeSettingsMenu(); // v1.112: the cog is a bar popup too -- same lifecycle
    }
    function closeSpeedMenu() {
      if (speedMenu) speedMenu.hidden = true;
      closeSpeedSheet(); // v1.90: also tear down the mobile body-level sheet
      if (speedBtn) speedBtn.setAttribute('aria-expanded', 'false');
    }
    // v1.112 (Dean): dismiss the settings cog popup. Part of the SAME shared
    // close chain as the chapters/speed popups (called from closeChaptersMenu
    // above, whose callers are teardown/outside-tap/play-pause-seek); dock()
    // INLINES the equivalent against the module ref (change one, change both).
    function closeSettingsMenu() {
      if (settingsMenu) settingsMenu.hidden = true;
      if (settingsBtn) settingsBtn.setAttribute('aria-expanded', 'false');
    }
    // v1.41.12: arm (or move) the chapter loop. Bounds come from the pure
    // resolveChapterLoopBounds -- duration prefers the live element's
    // metadata, falling back to the item's probed duration (which is also
    // what the liveMode absolute-time contract needs). Refuses silently on
    // an unresolvable window (the pure helper's null). `seekIn` jumps into
    // the chapter when arming from outside it -- tapping Loop on track 5
    // while track 2 plays means "loop track 5", not "yank me back at some
    // future boundary crossing".
    function armChapterLoop(index, opts) {
      var el = activeMediaElement();
      // v1.41.12 gate CRITICAL (both seats, first round): in liveMode the
      // element's duration is the transcoded-so-far SEGMENT, never the real
      // source length -- the same thrice-documented contract seekTotalDuration
      // / seekCommitTarget FIX 5 / the v1.41.11 digit-seek fix all honor.
      // Using it here silently refused (or truncated + ffmpeg-churned) a
      // last-chapter loop on any live transcode. liveMode therefore trusts
      // ONLY the item's probed duration; the element wins otherwise.
      var dur = liveMode
        ? (currentData && currentData.duration)
        : ((el && typeof el.duration === 'number' && isFinite(el.duration) && el.duration > 0)
          ? el.duration
          : (currentData && currentData.duration));
      var bounds = resolveChapterLoopBounds(currentChapters, index, dur);
      if (!bounds) {
        // Visible refusal (gate suggestion): a silent no-op on tap reads as a
        // broken button and masked the CRITICAL above on-device.
        if (typeof showToast === 'function') showToast('This chapter has no resolvable end to loop to.');
        return;
      }
      chapterLoop = { start: bounds.start, end: bounds.end, index: index };
      updateChapterLoopIndicator();
      if (opts && opts.seekIn) {
        var now = liveMode ? currentAbsTime() : (el ? el.currentTime : 0);
        // seekToChapterTime, NOT seekToChapter: arming must never close the
        // menu (gate consistency fix -- Loop-tap now behaves identically
        // whether the playhead was inside or outside the chapter).
        if (now < bounds.start || now >= bounds.end) seekToChapterTime(bounds.start);
      }
      if (opts && opts.rebuild) buildChaptersMenu();
    }

    // The bar-level "a loop is armed" signal: the persistent chapter-name label
    // carries .chapter-looping (style.css tints it red) so the armed state is
    // visible with the menu closed. v1.112: moved off the removed #chapters-btn
    // onto .chapter-now (the label is the sole chapters surface on the bar now).
    function updateChapterLoopIndicator() {
      if (chapterNowEl) chapterNowEl.classList.toggle('chapter-looping', !!chapterLoop);
    }

    // v1.41.12: the seek half without the menu-close, so armChapterLoop's
    // seek-in can jump WITHOUT dismissing the menu (the row-tap path below
    // keeps the original close-on-seek behavior).
    function seekToChapterTime(t) {
      if (!mediaPlayer) return;
      if (liveMode) {
        startLiveStream(t, true);
      } else {
        mediaPlayer.currentTime = t;
        if (mediaPlayer.paused) mediaPlayer.play().catch(function () {});
      }
      saveProgressToServer(t);
    }
    function seekToChapter(t) {
      seekToChapterTime(t);
      closeChaptersMenu();
    }
    function openChaptersEditorFromMenu() {
      closeChaptersMenu();
      if (typeof window.showChaptersEditor !== 'function' || !currentId) return;
      // chapter snap (2026-09-24, gate r1, adversary W1): the seed is LOSSLESS - formatChapterStamp keeps a
      // sub-second start ("1:01.75"); formatDuration floored it, so a title-only fix
      // rewrote every snapped time and could merge two starts into one chapter.
      var stamp = typeof window.formatChapterStamp === 'function' ? window.formatChapterStamp : formatDuration;
      var lines = currentChapters.map(function (ch) {
        return stamp(ch.startTime) + ' ' + (ch.title || '');
      }).join('\n');
      var editingId = currentId;
      window.showChaptersEditor(currentId, lines, function (resolved) {
        if (currentId !== editingId) return; // the player moved on while the editor was open
        applySavedChapters(resolved);
      }, undefined, { version: currentData && currentData.chaptersVersion });
    }
    // chapter snap (2026-09-24, gate r1: adversary W4, qa W2): EVERY chapter save on this page (the text
    // editor, the time editor, a revert) goes through applyChaptersForMedia - the one
    // seam that re-segments the seek bar, resets and re-derives the current chapter
    // (label + menu highlight, even while PAUSED) and drops an armed loop. Rebuilding
    // only the menu left the notches and the label on the OLD boundaries.
    function applySavedChapters(resolved) {
      var data = currentData || {};
      data.chapters = Array.isArray(resolved && resolved.chapters) ? resolved.chapters : [];
      data.chaptersSource = resolved ? resolved.chaptersSource : null;
      data.chaptersEdited = !!(resolved && resolved.chaptersEdited);
      if (resolved && typeof resolved.version === 'string') data.chaptersVersion = resolved.version;
      applyChaptersForMedia(data);
    }
    // Chapter Snap (2026-09-24): the chapters menu's two additions, as helpers so the
    // builder stays one readable unit. (a) The header's "Edited" badge when these
    // times were corrected in the time editor (GET /api/videos/:id chaptersEdited,
    // refreshed on save/revert). (b) "Fix chapter times" beside the text editor's
    // entry - the ONE time editor (common.js showChapterSnapEditor), opened on the
    // chapter the playhead is in; called only inside the playerCanModifyLibrary arm.
    function appendChaptersEditedBadge(header) {
      if (!(currentData && currentData.chaptersEdited === true && currentChapters.length > 0)) return;
      var editedBadge = document.createElement('span');
      editedBadge.className = 'chapters-menu-edited';
      editedBadge.textContent = 'Edited';
      header.appendChild(editedBadge);
    }
    function appendChapterSnapEntry() {
      if (currentChapters.length < 2 || typeof window.showChapterSnapEditor !== 'function') return;
      var snapEntry = document.createElement('button');
      snapEntry.type = 'button';
      snapEntry.className = 'chapters-menu-item chapters-menu-edit chapters-menu-snap';
      snapEntry.textContent = 'Fix chapter times';
      snapEntry.addEventListener('click', openChapterSnapFromMenu);
      chaptersMenu.appendChild(snapEntry);
    }
    // Chapter Snap (2026-09-24): open the time editor for the loaded item at the current
    // chapter. A save (or revert) goes through applySavedChapters above.
    function openChapterSnapFromMenu() {
      closeChaptersMenu();
      if (typeof window.showChapterSnapEditor !== 'function' || !currentId) return;
      var editingId = currentId;
      window.showChapterSnapEditor(currentId, {
        focusIndex: typeof currentChapterIdx === 'number' && currentChapterIdx >= 0 ? currentChapterIdx : -1,
        onSaved: function (resolved) {
          if (currentId !== editingId) return; // the player moved on while the editor was open
          applySavedChapters(resolved);
        },
      });
    }
    function buildChaptersMenu() {
      if (!chaptersMenu) return;
      while (chaptersMenu.firstChild) chaptersMenu.removeChild(chaptersMenu.firstChild);
      // v1.34.2 (Dean round 2): an EXPLICIT close affordance -- tap-outside
      // dismissal exists too, but a visible header row with a close button
      // is unambiguous on a phone.
      var header = document.createElement('div');
      header.className = 'chapters-menu-header';
      var headerTitle = document.createElement('span');
      headerTitle.textContent = 'Chapters';
      header.appendChild(headerTitle);
      appendChaptersEditedBadge(header); // Chapter Snap (2026-09-24)
      var closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'chapters-menu-close';
      closeBtn.setAttribute('aria-label', 'Close chapters');
      closeBtn.textContent = '\u00d7';
      closeBtn.addEventListener('click', closeChaptersMenu);
      header.appendChild(closeBtn);
      chaptersMenu.appendChild(header);
      // v1.110 (Dean): the ORIGINAL source link for this item, if the server
      // resolved one (watch.js spreads mediaData into player.load, so it rides
      // currentData). Present -> each chapter row gets a share icon that shares
      // the link at that chapter's start; absent (a plain local file) -> no icons.
      var chapterShareUrl = (currentData && typeof currentData.watchUrl === 'string') ? currentData.watchUrl : '';
      currentChapters.forEach(function (ch, index) {
        // v1.41.12 (Dean): each chapter is now a ROW -- the existing seek
        // button plus a per-chapter Loop toggle (his pick: "like a music
        // album" -- loop one track). The RESTING label is the word "Loop",
        // deliberately not a transport glyph: the v1.39 lesson is that
        // transport-glyph codepoints (play/pause/repeat arrows) render as
        // forced blue emoji on iOS; a word can't.
        // v1.108 (Dean): the ARMED label is the infinity sign instead of the
        // word "Looping". U+221E is a Mathematical Operator, NOT a transport
        // pictograph -- it has no emoji-presentation variant, so iOS renders it
        // as plain text (the v1.39 hazard was specific to the pictographic
        // transport glyphs, not every codepoint). Paired with a fixed-width
        // `.chapters-menu-loop` (style.css) so the Loop<->∞ swap never reflows
        // the row and shifts its left border out of line with the rows
        // above/below (Dean's "little line gets pushed").
        var row = document.createElement('div');
        row.className = 'chapters-menu-row';
        var item = document.createElement('button');
        item.type = 'button';
        item.className = 'chapters-menu-item';
        // v1.109: tag the row with its chapter index so applyCurrentChapterToMenu
        // can mark the one the playhead is in (follow-along highlight).
        item.setAttribute('data-chapter-index', String(index));
        var time = document.createElement('span');
        time.className = 'chapters-menu-time';
        time.textContent = formatDuration(ch.startTime);
        item.appendChild(time);
        item.appendChild(document.createTextNode(' ' + (ch.title || 'Chapter')));
        item.addEventListener('click', function () {
          // Tapping a chapter while a loop is armed MOVES the loop to that
          // chapter (album flow: "play this track" while looping means "loop
          // this track now") -- tapping with no loop armed just seeks.
          if (chapterLoop && chapterLoop.index !== index) armChapterLoop(index, { rebuild: true });
          seekToChapter(ch.startTime);
        });
        var isLooping = !!(chapterLoop && chapterLoop.index === index);
        var loopBtn = document.createElement('button');
        loopBtn.type = 'button';
        loopBtn.className = 'chapters-menu-loop' + (isLooping ? ' active' : '');
        // The visible glyph rides a fixed-width `.chapters-menu-loop-label`
        // span (min-width in `ch`, style.css) so the resting "Loop" and the
        // armed "∞" occupy the SAME width -- the button never resizes, so
        // its left border stays in line with the rows above/below regardless of
        // loop state (Dean: "the little line gets pushed"). The accessible name
        // is the aria-label below, not this decorative glyph.
        var loopLabel = document.createElement('span');
        loopLabel.className = 'chapters-menu-loop-label';
        loopLabel.textContent = isLooping ? '∞' : 'Loop'; // U+221E INFINITY (armed) / "Loop" (resting)
        loopBtn.appendChild(loopLabel);
        loopBtn.setAttribute('aria-pressed', isLooping ? 'true' : 'false');
        loopBtn.setAttribute('aria-label', (isLooping ? 'Stop looping chapter: ' : 'Loop chapter: ') + (ch.title || 'Chapter'));
        loopBtn.addEventListener('click', function (e) {
          e.stopPropagation(); // never trigger the row's seek
          if (isLooping) {
            chapterLoop = null;
            updateChapterLoopIndicator();
            buildChaptersMenu();
            return;
          }
          armChapterLoop(index, { rebuild: true, seekIn: true });
        });
        row.appendChild(item);
        row.appendChild(loopBtn);
        // v1.110 (Dean): the per-chapter share icon (only for a source-link-derived
        // item). Shares the ORIGINAL link at THIS chapter's start via
        // withShareStartTime (common.js) + the shared shareExternalUrl decision.
        // stopPropagation so tapping share never seeks the row.
        if (chapterShareUrl) {
          var shareBtn = document.createElement('button');
          shareBtn.type = 'button';
          shareBtn.className = 'chapters-menu-share';
          shareBtn.title = 'Share this chapter';
          shareBtn.setAttribute('aria-label', 'Share chapter: ' + (ch.title || 'Chapter'));
          var shareIcon = document.createElement('i');
          shareIcon.className = 'icon-share';
          shareBtn.appendChild(shareIcon);
          shareBtn.addEventListener('click', function (e) {
            e.stopPropagation();
            shareExternalUrl(withShareStartTime(chapterShareUrl, ch.startTime), (currentData && currentData.title) || '');
          });
          row.appendChild(shareBtn);
        }
        chaptersMenu.appendChild(row);
      });
      if (playerCanModifyLibrary) {
        // v1.81 write-RBAC: only a member who may modify the library gets the
        // chapters editor entry (admin's effective cap is true).
        var edit = document.createElement('button');
        edit.type = 'button';
        edit.className = 'chapters-menu-item chapters-menu-edit';
        edit.textContent = currentChapters.length > 0 ? 'Edit chapters' : 'Add chapters';
        edit.addEventListener('click', openChaptersEditorFromMenu);
        chaptersMenu.appendChild(edit);
        appendChapterSnapEntry(); // Chapter Snap (2026-09-24): "Fix chapter times" (same gate)
      }
      // v1.109: a fresh build starts with no row marked -- re-apply the live
      // current-chapter highlight so an OPEN menu (Loop arm/disarm rebuilds it,
      // and the open path builds it) shows the playing row immediately.
      applyCurrentChapterToMenu();
      // v1.43.1 B2: a rebuild while OPEN (Loop arm/disarm re-renders rows)
      // re-measures; hidden rebuilds no-op inside the clamp's own guard.
      clampChaptersMenuHeight();
    }
    // v1.109 (Dean): the follow-along highlight -- mark the .chapters-menu-item
    // whose chapter the playhead is in (currentChapterIdx) so you can see which
    // section you're in as it plays. Distinct element from the row's Loop button
    // (which carries its OWN red when armed), so "playing" and "loop-armed" read
    // independently on the same row. Toggles BOTH the class and aria-current, and
    // CLEARS every other row (the clear axis: a row that stops being current must
    // lose the mark). Driven by setCurrentChapter's dispatch + every menu build.
    applyCurrentChapterToMenu = function () {
      if (!chaptersMenu) return;
      markCurrentChapterItem(chaptersMenu.querySelectorAll('.chapters-menu-item[data-chapter-index]'), currentChapterIdx);
    };
    // Exposed to setupForMedia (which runs outside this wiring closure).
    applyChaptersForMedia = function (data) {
      currentChapters = data && Array.isArray(data.chapters) ? data.chapters : [];
      // chapter snap (2026-09-24): the chapter set's companions ride with it into the LOADED item's data -
      // the late-detail path (applyLateDetail) hands a fresh payload while currentData
      // is the list seed, and the "Edited" badge + the text editor's version token read
      // currentData.
      if (currentData && data && data !== currentData) {
        currentData.chaptersEdited = data.chaptersEdited === true;
        if (typeof data.chaptersVersion === 'string') currentData.chaptersVersion = data.chaptersVersion;
      }
      // v1.41.12: a new chapter set invalidates any armed loop (indexes and
      // boundaries both shift) -- belt-and-suspenders with teardownMediaState,
      // which already clears it on every load.
      chapterLoop = null;
      // v1.109: a new/edited chapter set may shift which chapter the playhead is
      // in AND change the title at the same index -- force a fresh dispatch
      // (reset to -1 so refreshCurrentChapter always re-renders, past the
      // dispatch's unchanged-index no-op).
      currentChapterIdx = -1;
      updateChapterLoopIndicator();
      buildChaptersMenu();
      // v1.109: (re)segment the seek bar for the new chapter set. Duration may
      // not be known yet at load; the loadedmetadata/durationchange handlers
      // rebuild once it is, so this covers the already-buffered case and they
      // cover the not-yet case.
      buildSeekChapters();
      refreshCurrentChapter();
      // v1.112 gate fix (WARNING-1): refreshCurrentChapter's setCurrentChapter
      // no-ops when the resolved index is unchanged (notably still -1, i.e. the
      // playhead is BEFORE the first chapter), so sync the name label explicitly
      // here. The label is the sole chapters trigger, so it must appear the
      // moment a chaptered item loads -- reading "Chapters" while pre-first.
      updateChapterNowLabel(false);
      closeChaptersMenu();
      // v1.112: `.has-chapters` is retained as a semantic host marker; its former
      // consumer -- the mobile `#chapters-btn` hide -- was removed with the button.
      if (host) host.classList.toggle('has-chapters', currentChapters.length > 0);
    };
    resetChaptersUi = function () {
      currentChapters = [];
      closeChaptersMenu();
      if (chaptersMenu) while (chaptersMenu.firstChild) chaptersMenu.removeChild(chaptersMenu.firstChild);
      if (chaptersBtn) chaptersBtn.style.display = 'none';
      if (host) host.classList.remove('has-chapters');
      // v1.109: hide + empty the seek-bar segment overlay so a chapter-less item
      // shows the plain bar (buildSeekChapters would also hide it, but this hard
      // clear covers the reset-without-reload path).
      if (seekChaptersEl) { seekChaptersEl.replaceChildren(); seekChaptersEl.hidden = true; }
    };
    // v1.43.1 B2 (Dean: top chapters unreachable on mobile): live half of
    // resolveChaptersMenuMaxHeight (see its comment block for the geometry).
    // Measures ONLY while the menu is visible ([hidden] is display:none, so
    // rects are all 0 and the resolver correctly no-ops); clears any previous
    // clamp first so the CSS vh cap governs whenever the content fits. The
    // inline max-height is the one style JS owns here — everything else about
    // the menu stays stylesheet-driven.
    // v1.50.3 gate C1: parametrized -- the SPEED picker shares the popup
    // class (50vh mobile cap) inside the SAME overflow:hidden 45vh-capped
    // wrapper, so without this clamp its TOP rows (0.25x/0.5x/0.75x -- the
    // very rates v1.50.3 adds) rendered into the clipped band on mobile
    // portrait, unreachable by the menu's own scroll. The v1.43.1 class,
    // exactly; one measurement function now serves both bar popups.
    function clampBarMenuHeight(menu) {
      if (!menu || menu.hidden || !playerControls || !host) return;
      menu.style.maxHeight = '';
      var clamp = resolveChaptersMenuMaxHeight({
        barTop: playerControls.getBoundingClientRect().top,
        clipTop: host.getBoundingClientRect().top,
        menuHeight: menu.getBoundingClientRect().height,
      });
      if (clamp !== null) menu.style.maxHeight = clamp + 'px';
    }
    function clampChaptersMenuHeight() { clampBarMenuHeight(chaptersMenu); }
    // Rotation/keyboard/viewport changes re-run the measurement while open
    // (hidden → the guard above makes this free). Both popups covered.
    window.addEventListener('resize', clampChaptersMenuHeight);
    window.addEventListener('resize', function () { clampBarMenuHeight(speedMenu); });
    window.addEventListener('resize', function () { clampBarMenuHeight(settingsMenu); }); // v1.112: the cog re-clamps too
    // (Dean, all-views cap) re-measure the player's available height on viewport
    // changes so the width cap stays correct (a wide monitor that resizes/rotates).
    window.addEventListener('resize', scheduleCapRefresh);
    window.addEventListener('orientationchange', scheduleCapRefresh);
    // v1.34 T3 / v1.112 (Dean): the chapters-menu toggle, SHARED by the
    // persistent chapter-name label (#chapter-now, the new primary trigger) and
    // -- defensively -- the removed #chapters-btn (null now, so its branch never
    // binds). `anchor` is whichever control opened it; its aria-expanded tracks
    // the menu. Opening dismisses the other bar popups (speed + cog) so only one
    // is ever open.
    function toggleChaptersMenu(anchor) {
      if (!chaptersMenu) return;
      var opening = chaptersMenu.hidden;
      if (opening) {
        closeSpeedMenu();
        closeSettingsMenu();
        // v1.41.12: rebuild on every OPEN so the per-row Loop labels always
        // reflect the live chapterLoop state -- a seek-outside disarm
        // (disarmChapterLoopIfSeekOutside, controller-level) can't reach the
        // menu builder, so the menu re-derives truth each time it appears.
        buildChaptersMenu();
      }
      chaptersMenu.hidden = !opening;
      // v1.43.1 B2: clamp AFTER unhiding — the measurement needs rendered
      // geometry, and a rebuild-while-open (Loop toggles) re-clamps via
      // the buildChaptersMenu tail call.
      if (opening) clampChaptersMenuHeight();
      if (anchor) anchor.setAttribute('aria-expanded', opening ? 'true' : 'false');
    }
    if (chaptersBtn) {
      chaptersBtn.addEventListener('click', function (e) { e.stopPropagation(); toggleChaptersMenu(chaptersBtn); });
    }
    if (chapterNowEl) {
      chapterNowEl.addEventListener('click', function (e) { e.stopPropagation(); toggleChaptersMenu(chapterNowEl); });
    }
    // v1.112 (Dean): the settings COG. Toggles #settings-menu (static rows --
    // no rebuild), clamped after unhiding like the other bar popups. Opening it
    // first dismisses any other open bar popup: closeChaptersMenu() is the
    // shared teardown (chapters + speed + the mobile speed sheet + settings), so
    // we re-open settings AFTER it. stopPropagation keeps this click from
    // reaching the document outside-close below.
    // v1.363.1 (Dean): the chapter-name label is the chapters menu's ONLY trigger and it is hidden for
    // an item with fewer than two chapters, so the menu's "Add chapters" entry was unreachable
    // exactly when it was needed (an item with no chapters yet). The cog carries the editor's own
    // row for the watch page, same gate as the menu entry (library-modify capability). The watch
    // page only: elsewhere the host's current id can be a `::c` chapter id the editor would POST to.
    var chaptersEditRow = null;
    function syncChaptersEditRow() {
      if (!settingsMenu) return;
      var show = playerCanModifyLibrary && !!currentId && document.body.getAttribute('data-view') === 'watch';
      if (show && !chaptersEditRow) {
        chaptersEditRow = document.createElement('button');
        chaptersEditRow.type = 'button';
        chaptersEditRow.id = 'chapters-edit-btn';
        chaptersEditRow.className = 'ui-btn ui-btn--plain pc-btn settings-menu-item chapters-edit-btn';
        chaptersEditRow.addEventListener('click', function () { closeSettingsMenu(); openChaptersEditorFromMenu(); });
        settingsMenu.appendChild(chaptersEditRow);
      }
      if (!chaptersEditRow) return;
      chaptersEditRow.hidden = !show;
      chaptersEditRow.textContent = currentChapters.length > 0 ? 'Edit chapters' : 'Add chapters';
    }
    if (settingsBtn) {
      settingsBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        if (!settingsMenu) return;
        var opening = settingsMenu.hidden;
        closeChaptersMenu();
        if (opening) {
          syncChaptersEditRow();
          syncPipButton(); // v1.404.0: who owns the video may have changed with no event on the element (a stand-down, a close)
          settingsMenu.hidden = false;
          clampBarMenuHeight(settingsMenu);
          settingsBtn.setAttribute('aria-expanded', 'true');
        }
      });
    }
    if (!chaptersOutsideCloseWired) {
      chaptersOutsideCloseWired = true;
      // v1.34.1 (Dean's on-device pass): BOTH click and pointerdown. iOS
      // does not synthesize 'click' for taps on the gesture-layer video
      // surface (touch handlers preventDefault) or non-interactive nodes --
      // the click-only close left the menu un-dismissable on mobile.
      // pointerdown fires universally; double delivery on desktop is a
      // harmless second close on an already-hidden menu.
      var closeChaptersMenuOnOutside = function (e) {
        if (!chaptersMenu || chaptersMenu.hidden) return;
        if (chaptersMenu.contains(e.target) || (chaptersBtn && chaptersBtn.contains(e.target)) || (chapterNowEl && chapterNowEl.contains(e.target))) return;
        closeChaptersMenu();
      };
      document.addEventListener('click', closeChaptersMenuOnOutside);
      document.addEventListener('pointerdown', closeChaptersMenuOnOutside);
      // v1.50.3: identical outside-close for the speed picker -- same
      // click+pointerdown pair for the same iOS reasons above. Note the
      // guard is the SPEED menu's own open state; the shared
      // closeChaptersMenu() lifecycle path already dismisses both.
      var closeSpeedMenuOnOutside = function (e) {
        if (!speedMenu || speedMenu.hidden) return;
        if (speedMenu.contains(e.target) || (speedBtn && speedBtn.contains(e.target))) return;
        closeSpeedMenu();
      };
      document.addEventListener('click', closeSpeedMenuOnOutside);
      document.addEventListener('pointerdown', closeSpeedMenuOnOutside);
      // v1.112: identical outside-close for the settings cog. A tap inside the
      // menu (a Speed/CC/PiP row) or on the gear itself is NOT outside -- the
      // speed row runs closeSettingsMenu() itself, CC/PiP toggle in place.
      var closeSettingsMenuOnOutside = function (e) {
        if (!settingsMenu || settingsMenu.hidden) return;
        if (settingsMenu.contains(e.target) || (settingsBtn && settingsBtn.contains(e.target))) return;
        closeSettingsMenu();
      };
      document.addEventListener('click', closeSettingsMenuOnOutside);
      document.addEventListener('pointerdown', closeSettingsMenuOnOutside);
      // v1.34.5 (Dean round 5): iOS AUTO-ENTERS the native fullscreen player
      // when a playing inline video rotates to landscape (a Safari behavior,
      // playsinline notwithstanding) -- in CUSTOM mode that hijacks the
      // surface away from our bar. The rotation is still a fullscreen
      // INTENT, so bounce out of the native player and grant FAUX
      // fullscreen instead: rotate-sideways becomes the fullscreen gesture,
      // with FileTube's own controls. Native-controls mode is untouched
      // (rotating into the native player there is the desired behavior).
      if (mediaPlayer) {
        mediaPlayer.addEventListener('webkitbeginfullscreen', function () {
          if (!isMobileFormFactor() || inNativeControlsMode()) return;
          if (!currentData || currentData.type === 'audio') return;
          if (mediaPlayer.webkitPresentationMode === 'picture-in-picture') return; // v1.404.0 (R4): never bounce a video out of PiP
          // v1.381.0: in a Feed card the rotation is ignored - bounce iOS's native player straight back to the card (the same
          // enter-window bounce as below, so it is not the established-fullscreen exit iOS pauses on), with no faux armed
          var feedHost = rotateIgnoredForHost(host && host.parentElement && host.parentElement.classList);
          // v1.118 (Dean): arm faux FIRST (it sits ready underneath), and stamp
          // WHEN -- so a genuine LATER native-fullscreen exit (Fix A in onFsChange)
          // isn't misread as this instantaneous handoff.
          if (!feedHost) {
            fauxHandoffAt = Date.now();
            setCssFullscreen(true);
          }
          // Bounce OUT of iOS's native player onto our faux. webkitExitFullscreen
          // can NO-OP when called at the very START of the enter transition
          // (observed on Dean's device -- he stayed in native with faux armed
          // underneath), so retry BRIEFLY until native actually releases. Kept
          // short + enter-window-only so it never becomes the established-
          // fullscreen exit iOS pauses on.
          var tries = 0;
          (function bounce() {
            if (!mediaPlayer.webkitDisplayingFullscreen) return; // native released -> faux is what shows
            // v1.404.0 (R4): webkitDisplayingFullscreen is ALSO true in PiP (WebKit HTMLMediaElement::isFullscreen), and this exit would end it
            if (mediaPlayer.webkitPresentationMode === 'picture-in-picture') return;
            try { mediaPlayer.webkitExitFullscreen(); } catch (_) { /* fine */ }
            if (++tries < 5) setTimeout(bounce, 45);
          })();
        });
      }
      // v1.34.2: iOS belt-and-braces -- touchstart fires even where a
      // WebKit quirk eats pointer/click synthesis, and any play/pause/seek
      // interaction closes the menu regardless of where the tap landed.
      document.addEventListener('touchstart', closeChaptersMenuOnOutside, { passive: true });
      // v1.50.3 gate S1: the same iOS belt for the speed picker -- the
      // chapters touchstart handler guards on ITS menu's open state, so it
      // can never close a speed-only-open picker.
      document.addEventListener('touchstart', closeSpeedMenuOnOutside, { passive: true });
      if (mediaPlayer) {
        // closeChaptersMenu dismisses BOTH bar popups (see its comment).
        // v1.109 (Dean, follow-along): PLAY no longer closes the CHAPTERS menu --
        // that's what lets you open it and watch the current-chapter highlight
        // walk down the list as it plays. The speed picker still dismisses on
        // play (closeSpeedMenu directly), so only the intended popup persists.
        // pause/seeking still close both (a scrub is a distinct nav intent; a
        // deliberate pause dismisses the transient popup).
        mediaPlayer.addEventListener('play', closeSpeedMenu);
        mediaPlayer.addEventListener('pause', closeChaptersMenu);
        mediaPlayer.addEventListener('seeking', closeChaptersMenu);
      }
    }

    // v1.26.4 fix (frozen audio-CC overlay, THE load-bearing fix): a
    // `timeupdate`-driven fallback that repaints the overlay from
    // `track.activeCues` on every native `timeupdate` tick (~4x/sec),
    // completely independent of whether `cuechange` fires at all. This is
    // what actually keeps captions advancing on iOS, where 'hidden'-mode
    // `cuechange` is unreliable during playback (see the root-cause comment
    // above) -- `timeupdate` has no such history of flakiness and is
    // already relied on elsewhere in this file (see updatePositionState's
    // own 'timeupdate' listener above). Tightly gated so it's a total no-op
    // whenever captions aren't actually in play: CC must be toggled ON and a
    // track must exist -- CC-off and items with no captions never pay for this.
    // v1.124 F1: the audio-only restriction is gone - VIDEO captions now use
    // this same overlay, so video gets the identical iOS-safe timeupdate fallback
    // (harmless on desktop; the idempotent guard means the ~4x/sec calls only
    // touch the DOM on an actual cue change).
    mediaPlayer.addEventListener('timeupdate', function () {
      if (!audioCaptionsOn || !currentData) return;
      // v1.399.0 (S7): a browser's <track> always has its TextTrack; the proxy's timeupdate (a native tick or a seek) repaints
      // the overlay from the parsed list, with or without one
      if (ccTrack) renderActiveCueOverlay(ccTrack.track);
    });

    // Click/tap-the-cover-art-to-play/pause (AC9): acts ONLY while FULL --
    // stopPropagation there so the toggle never also reaches anything behind
    // the art layer. While DOCKED the click is deliberately left un-stopped
    // so it bubbles to `#player-dock`'s existing tap-to-expand handler
    // completely unchanged -- the art surface never fights the dock, exactly
    // like the existing hold-to-2x/keyboard-shortcut `state !== STATE_FULL`
    // guards above.
    //
    // v1.21 FIX 1 (post-gate hardening): debounced via
    // scheduleArtSingleTap/cancelPendingArtTap (see above) rather than
    // toggling immediately -- a MOUSE double-click fires TWO native 'click'
    // events before 'dblclick', and without this debounce each would
    // immediately toggle play/pause (play, then pause) before the
    // 'dblclick' handler (wired below via wireSkipHoldGestures) got a
    // chance to skip -- the "double-toggle flicker" both reviewers flagged.
    // On the SECOND click within the window, cancel the pending toggle
    // (rather than rescheduling it) and let 'dblclick' handle the skip
    // instead; the equivalent touch case is handled inside
    // wireSkipHoldGestures's own touchend classification.
    if (audioBgArt) {
      audioBgArt.addEventListener('click', function (e) {
        if (state !== STATE_FULL) return;
        e.stopPropagation();
        if (!mediaPlayer) return;
        if (pendingArtTapTimer) {
          cancelPendingArtTap();
          return;
        }
        // v1.120 gate round: reveal-if-hidden-else-toggle -- the SAME action the
        // touch single-tap uses, so the "wake controls without pausing" behavior
        // fires on iOS (where the synthetic click is suppressed) too.
        scheduleArtSingleTap(artSingleTapOrReveal);
      });
    }

    // FR-5 (T1, v1.22.1): desktop-only click-video-to-toggle-play/pause on
    // `#media-player` -- mirrors the `#audio-bg-art` click handler directly
    // above, reusing the SAME `scheduleArtSingleTap`/`cancelPendingArtTap`
    // debounce (not a second mechanism) so a mouse double-click's first
    // 'click' never also toggles play/pause before 'dblclick' skips (the
    // existing ±15s skip, wired below via `wireSkipHoldGestures`). Uses the
    // plain `togglePlayPause()` (NOT `toggleArtPlayPause`, whose cover-art
    // glyph flash is audio-only). Desktop-only (AC29): gated by the pure
    // `shouldDesktopVideoTapToggle` guard (FULL-only + `!isMobileFormFactor()`
    // -- the SAME shared mobile signal every other form-factor check in this
    // file uses, never a second/divergent one) -- mobile video's existing
    // gesture layer (`#pp-btn` + `wireSkipHoldGestures`, below) is completely
    // untouched, since on mobile this guard is always false. No
    // `stopPropagation` needed: `#player-controls` is a SIBLING of
    // `#media-player` (not a descendant) in every shell's
    // `#player-host-template`, so a control-bar button click never bubbles
    // here in the first place.
    if (mediaPlayer) {
      mediaPlayer.addEventListener('click', function () {
        if (!shouldDesktopVideoTapToggle(state, isMobileFormFactor())) return;
        if (pendingArtTapTimer) {
          cancelPendingArtTap();
          return;
        }
        scheduleArtSingleTap(function () { togglePlayPause('picture-tap'); }); // v1.362.2 gate r1: a desktop click on the picture names its source
      });
    }

    // v1.21 FIX 1 (post-gate hardening, both reviewers -- FR-2 regression,
    // AC12): wire the SAME ±15s double-tap-skip/press-hold-2x gesture model
    // onto BOTH interaction surfaces -- `#media-player` for video (called
    // with no `onSingleTap`, so its wiring/behavior is byte-identical to
    // before this fix), and `#audio-bg-art` for audio (with `onSingleTap`
    // wired to the same click-to-play/pause toggle the 'click' listener
    // above uses, debounced identically). Only one of the two surfaces is
    // ever actually interactive at a time -- style.css makes `#media-player`
    // `pointer-events: none` in `.audio-mode` (so taps reach the art layer
    // instead) and `#audio-bg-art` is `display: none` outside `.audio-mode`
    // -- so attaching both here is safe: whichever surface a tap/click/hold
    // actually lands on is the only one that ever fires.
    // v1.134: the video surface's single-tap slot is finally filled - tap
    // anywhere on the picture toggles play/pause (reveal-first when the
    // immersive bar is hidden; see videoSingleTapOrReveal).
    wireSkipHoldGestures(mediaPlayer, videoSingleTapOrReveal);
    wireSkipHoldGestures(audioBgArt, artSingleTapOrReveal);
    // v1.358: the page scrolls under a held drag unless a NON-PASSIVE touchmove claims it. Measured in Chromium
    // (tools/hold-lock-proof/probe-lock.js): a listener on the <video> itself leaves every move non-cancelable;
    // one on an ancestor (this wrapper) makes them cancelable. It claims the engaging finger's drag; v1.362: any
    // other move goes to the minimize pull (the same listener: no second non-passive one anywhere).
    host.addEventListener('touchmove', function (e) {
      if (holdActive && holdGestureLive) { if (e.cancelable) e.preventDefault(); return; }
      minimizeTouchMove(e);
      scrollDragTouchMove(e); // v1.390.0: the same listener again (the one non-passive touchmove): a sideways page scroll
    }, { passive: false });
    // v1.362: a rotate or resize mid-pull springs back at once (the geometry it followed is gone).
    window.addEventListener('resize', function () { if (minimizeClaimed) clearMinimizeDrag(); refreshMinimizeButton(); });
    window.addEventListener('orientationchange', function () { if (minimizeClaimed) clearMinimizeDrag(); abortScrollDrag(); refreshMinimizeButton(); });
    // gate r1 (QA suggestion): picture-in-picture is a native presentation (inNativeFullscreen), so the
    // chevron follows it in and out.
    ['enterpictureinpicture', 'leavepictureinpicture', 'webkitpresentationmodechanged'].forEach(function (t) {
      mediaPlayer.addEventListener(t, refreshMinimizeButton);
    });
    if (speedBadge) {
      speedBadge.addEventListener('click', function () { if (holdLocked) releaseHold(); });
      speedBadge.addEventListener('keydown', function (e) {
        if (holdLocked && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); e.stopPropagation(); releaseHold(); }
      });
    }

    function onEnterFullscreen() { clearTimeout(holdTimer); releaseHold(); keeperNativeFsCapture(); }
    document.addEventListener('fullscreenchange', function () { if (document.fullscreenElement) onEnterFullscreen(); });
    mediaPlayer.addEventListener('webkitbeginfullscreen', onEnterFullscreen);

    // Rotate-to-fullscreen (best-effort, FULL-only -- see the top-of-file
    // comment: guarded by `state !== STATE_FULL` so rotating a phone while
    // browsing home/setup with a DOCKED mini-player never yanks it fullscreen).
    var autoFullscreen = false;
    function onFsChange() {
      if (inNativeFullscreen()) return;
      autoFullscreen = false;
      // v1.68: a real native exit restores the pre-entry scroll (or clears
      // the capture when ineligible - see the helper's guards).
      keeperNativeFsExit();
      // v1.118 Fix A (Dean): a GENUINE user exit of iOS's native player must land
      // in the normal inline player, not our faux (armed underneath by the
      // intercept when its bounce didn't take on-device). The intercept's OWN
      // bounce-exit fires this within a moment of arming faux (fauxHandoffAt), and
      // THAT handoff must KEEP faux -- it IS the intended rotate-to-our-fullscreen.
      // So only drop faux when this exit came well after the arming: a real
      // Done/X/swipe seconds later, never the instantaneous handoff. Pure CSS, so
      // no iOS pause. Custom-video only (native-controls keeps Apple's player).
      if (fauxHandoffAt &&
          host && host.classList.contains('css-fullscreen') &&
          isMobileFormFactor() && !inNativeControlsMode() &&
          currentData && currentData.type !== 'audio' &&
          (Date.now() - fauxHandoffAt) > 1500) {
        setCssFullscreen(false, { restoreScroll: true });
      }
    }
    document.addEventListener('fullscreenchange', onFsChange);
    mediaPlayer.addEventListener('webkitendfullscreen', onFsChange);

    // v1.124.1 (Dean's device pass): NATIVE (desktop) fullscreen transitions
    // must drive the controls auto-hide cycle exactly like the faux path does in
    // setCssFullscreen - entering arms the fade (bar visible, then fades while
    // playing), leaving cancels the timer and restores a visible bar. Without
    // this, entering native fullscreen while already playing armed NOTHING (no
    // play event fires mid-playback) and the bar never faded. A dedicated
    // listener rather than a branch inside onFsChange: that handler owns the
    // battle-won faux-handoff logic and stays untouched.
    document.addEventListener('fullscreenchange', function () {
      if (inImmersiveMode()) revealControlsAndReArm();
      else { clearControlsAutoHide(); showControlsBar(); }
    });

    // v1.138: the staged-fullscreen EXIT. Dedicated listener (the v1.124.1
    // precedent - onFsChange owns the battle-won faux-handoff logic and
    // stays untouched). Clear the flag BEFORE placing: placement may call
    // dock(), whose staged guard would otherwise no-op it.
    document.addEventListener('fullscreenchange', function () {
      if (!document.fullscreenElement && stagedFullscreen) {
        stagedFullscreen = false;
        placeHostAfterStageExit();
      }
    });

    // v1.141: leaving native fullscreen takes the expanded audio view with
    // it - one Esc (or any API exit: the fs-btn, F, a browser affordance)
    // lands back on the normal page, never on a stranded in-window overlay
    // (Dean's exit ruling). Dedicated listener per the v1.124.1/v1.138
    // precedent. Safe everywhere else by construction: exitAudioExpand
    // no-ops when the class is absent, and this only fires on a REAL
    // API-fullscreen exit transition - which mobile's rotate/tap expanded
    // view (never API-coupled) cannot produce while expanded.
    document.addEventListener('fullscreenchange', function () {
      if (!document.fullscreenElement && host && host.classList.contains('audio-expanded')) {
        exitAudioExpand();
      }
    });

    var mql = window.matchMedia('(orientation: landscape)');
    function onOrientationChange() {
      if (state !== STATE_FULL) return; // FULL-only shortcut/gesture surface
      if (rotateIgnoredForHost(host && host.parentElement && host.parentElement.classList)) return; // v1.381.0: a Feed card stays a card
      // v1.68.1: every FULL-state rotation re-resolves the mobile height
      // caps (see nudgeViewportHeightCaps' header). Scheduled BEFORE the
      // auto-fullscreen decision: the nudge is fullscreen-safe (the capped
      // rules exclude fullscreen; the inline value ends cleared) and a
      // rotate-into-fullscreen still wants correct caps on its later exit.
      scheduleViewportCapNudge();
      var landscape = mql.matches;
      var playing = !!(mediaPlayer && !mediaPlayer.paused && !mediaPlayer.ended);
      try {
        // v1.118 (Dean): CUSTOM-mode mobile video makes OUR faux fullscreen
        // SUPERSEDE Apple's native player on rotate. Rotate to landscape while
        // playing -> faux ON (the webkitbeginfullscreen intercept bounces iOS's
        // own auto-native onto it); rotate BACK to portrait -> faux OFF. The
        // exit is a pure-CSS setCssFullscreen(false) -- NEVER webkitExitFullscreen
        // -- so it cannot hit the iOS "programmatic native exit pauses the video"
        // wall (2026-07-10). Zero taps, still playing. Native-controls mode and
        // desktop fall through to the unchanged native path below.
        if (isMobileFormFactor() && !inNativeControlsMode() && currentData && currentData.type !== 'audio') {
          var fauxOn = !!(host && host.classList.contains('css-fullscreen'));
          if (shouldEnterFauxOnRotate({ landscape: landscape, playing: playing, fauxOn: fauxOn })) {
            setCssFullscreen(true);
          } else if (shouldExitFauxOnRotate({ landscape: landscape, fauxOn: fauxOn })) {
            // restoreScroll: an exit puts the page back where the user left it,
            // same as the fullscreen-button exit (the only other restore caller).
            setCssFullscreen(false, { restoreScroll: true });
          }
          return;
        }
        // v1.120 (Dean, audio parity): AUDIO has no iOS native fullscreen -- its
        // immersive view is the EXPANDED now-playing overlay. Rotate to landscape
        // while playing -> EXPAND; rotate back to portrait -> COLLAPSE. The SAME
        // pure decisions as video, keyed on `.audio-expanded`. Pure class toggle
        // (no iOS player, no bounce, no pause). Mobile + FULL only.
        if (isMobileFormFactor() && currentData && currentData.type === 'audio') {
          var expanded = !!(host && host.classList.contains('audio-expanded'));
          if (shouldEnterFauxOnRotate({ landscape: landscape, playing: playing, fauxOn: expanded })) {
            setAudioExpanded(true);
          } else if (shouldExitFauxOnRotate({ landscape: landscape, fauxOn: expanded })) {
            setAudioExpanded(false);
          }
          return;
        }
        // --- native-controls mode / desktop: unchanged native-fullscreen path ---
        // v1.50 (Dean, item 6): `playing` joins the decision -- see
        // shouldAutoFullscreenOnRotate's header. A paused/idle rotation now
        // falls through to the bounded landscape layout (style.css) instead
        // of being yanked fullscreen.
        if (shouldAutoFullscreenOnRotate({
          landscape: landscape,
          inFullscreen: inNativeFullscreen(),
          playing: playing,
        })) {
          autoFullscreen = true;
          // FR-2 (T2, v1.21.0): retargeted through enterFullscreen() --
          // still iOS-native on iOS (webkitEnterFullscreen, no promise),
          // still desktop .player-container-fullscreen elsewhere, so the
          // custom bar shows if this ever runs on a desktop browser that
          // reports a landscape orientationchange.
          var p = enterFullscreen();
          if (p && p.catch) p.catch(function () { autoFullscreen = false; });
        } else if (!landscape && autoFullscreen && inNativeFullscreen()) {
          // Deliberately NOT auto-exiting fullscreen here (re-fix, removed
          // the 2026-07-10 exit-then-resume approach): iOS pauses the video
          // as a side effect of a PROGRAMMATIC `webkitExitFullscreen()`/
          // `exitFullscreen()` call, and then rejects a programmatic
          // `play()` re-assert because it isn't tied to a fresh user
          // gesture -- so any auto-exit-then-resume approach stays paused
          // on-device no matter how the resume is scheduled. Instead we
          // simply leave the video in native fullscreen when rotating back
          // to portrait (it keeps playing); the user exits via the native
          // Done/X control, which IS a real gesture, so iOS keeps it
          // playing inline on that exit. Only clear the `autoFullscreen`
          // bookkeeping flag here (this is a no-op otherwise) -- `onFsChange`
          // does the same once the user's own Done/X tap produces a real
          // fullscreen-exit event.
          autoFullscreen = false;
        }
      } catch (_) { /* fullscreen refused/unsupported -- ignore */ }
    }
    if (mql.addEventListener) mql.addEventListener('change', onOrientationChange);
    else window.addEventListener('orientationchange', onOrientationChange);

    // v1.277 (Dean, iOS music stuck-state): the RELIABLE-signal self-heal. The
    // matchMedia listener above is the intended rotation surface, but iOS drops
    // its 'change' often enough that a rotate-round-trip strands a FULL audio
    // player (see shouldForceInlineAudioOnReconcile's header). This re-asserts
    // the canonical FULL-in-slot inline audio surface in PORTRAIT, undoing a
    // stale stage, an out-of-slot host, and a leftover `.audio-expanded` - every
    // step idempotent, so it no-ops once the surface is already canonical.
    function reconcileAudioSurface() {
      if (!shouldForceInlineAudioOnReconcile({
        isFull: state === STATE_FULL,
        mobile: isMobileFormFactor(),
        audio: !!(currentData && currentData.type === 'audio'),
        landscape: !!(mql && mql.matches),
      })) return;
      if (!host) return;
      var slot = document.getElementById('player-slot');
      if (!slot) return;
      var healed = false;
      // 1) A stale staged fullscreen (host parked in #fs-stage while NOT actually
      //    in native fullscreen) - exit the stage back to the view slot.
      if (stagedFullscreen && document.fullscreenElement !== fsStageEl) {
        stagedFullscreen = false;
        placeHostAfterStageExit();
        healed = true;
      }
      // 2) Host reparented out of #player-slot by any other strand - re-seat it.
      if (host.parentNode !== slot) { mountInSlot(slot); healed = true; }
      // 3) Drop a leftover `.audio-expanded` ONLY when steps 1-2 just un-stranded
      //    the host. A cleanly-seated host expanded in portrait is the DELIBERATE
      //    #fs-btn overlay (v1.22.2; the both-axes clear lives on the load path in
      //    applyCarriedImmersive) and is left untouched - see the helper's header.
      if (shouldClearStuckAudioExpand({
        audioExpanded: host.classList.contains('audio-expanded'),
        healed: healed,
      })) setAudioExpanded(false);
    }
    // rAF-coalesced so iOS address-bar resize churn can't thrash the heal;
    // pageshow + visibilitychange catch an app-foreground where no resize fires.
    var audioReconcilePending = false;
    function scheduleAudioReconcile() {
      if (audioReconcilePending) return;
      audioReconcilePending = true;
      var run = function () {
        audioReconcilePending = false;
        try { reconcileAudioSurface(); } catch (_) { /* the heal is best-effort */ }
      };
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
      else run();
    }
    window.addEventListener('resize', scheduleAudioReconcile);
    window.addEventListener('pageshow', scheduleAudioReconcile);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) scheduleAudioReconcile(); });

    // Desktop keyboard shortcuts -- FULL-only (see top-of-file comment): a
    // docked mini-player playing while the user types in the home search box
    // must never hijack arrow/space/f/m.
    document.addEventListener('keydown', function (e) {
      if (state !== STATE_FULL) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      // v1.363: the Resume prompt waits for a choice; a digit would seek AND save over the saved position, Space would play under it
      // (R and S have their own listener below)
      if (resumePromptVisible()) return;
      var el = document.activeElement;
      var tag = (el && el.tagName) || '';
      if (['INPUT', 'TEXTAREA', 'BUTTON', 'SELECT', 'A'].indexOf(tag) !== -1 || (el && el.isContentEditable)) return;
      // v1.47.8 gate: stand down while the keyboard-shortcuts reference is open.
      // The BUTTON check above only covers the case where the dialog's close
      // control still holds focus -- clicking the dialog's TEXT (to scroll a
      // list that now overflows on a laptop) moves focus to <body>, and every
      // key then drove the media behind the dialog. Verified: Space paused the
      // video, ArrowDown dropped the volume while scrolling, and `0` -- pressed
      // while reading the "0 … 9 Jump to 0% - 90%" row, which is exactly what a
      // reference invites -- seeked to 0% AND wrote that position to the server
      // via saveProgressToServer. A help screen must not mutate persisted state.
      // Mirrors the identical guard in read.js's page-flip handler.
      // Reached via `window` (not as a bare identifier): `typeof x` on an
      // undeclared name is runtime-safe but trips eslint's no-undef, and this
      // file is loaded both in a browser and by node:test.
      if (typeof window !== 'undefined' && typeof window.isShortcutsModalOpen === 'function'
        && window.isShortcutsModalOpen()) return;
      if (awaitingTranscode) return;
      // v1.417.0 (tech-debt #58): in the open reader the arrows turn the page (read.js) - they never seek the book too.
      if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && sleepScope() && String(currentId).indexOf('booktts:') === 0) return;
      // v1.41.11 (Dean): the switch below mirrors the reference site's core shortcut
      // set. Arrow seeks moved from SKIP_SECONDS (15s) to the reference site's 5s --
      // J/L take over the "big" step at 10s; double-tap seek and the lock-screen
      // skip keep SKIP_SECONDS (the on-bar ±15s buttons were removed in v1.311.2). Digits jump to N*10%. Shift+N/Shift+P drive
      // the SAME registered trackNav handlers the hardware media keys and
      // lock screen use (watch.js registers its context-aware prev/next
      // there; read.js its chapters). C routes through #cc-btn's click so
      // the audio-overlay-vs-video-track logic lives in exactly one place.
      switch (e.key) {
        case 'ArrowLeft': e.preventDefault(); skip(-5); break;
        case 'ArrowRight': e.preventDefault(); skip(5); break;
        case 'j': case 'J': e.preventDefault(); skip(-10); break;
        case 'l': case 'L': e.preventDefault(); skip(10); break;
        case 'ArrowUp': e.preventDefault(); adjustVolume(VOLUME_STEP); break;
        case 'ArrowDown': e.preventDefault(); adjustVolume(-VOLUME_STEP); break;
        case 'c': case 'C':
          e.preventDefault();
          if (ccBtn && ccBtn.style.display !== 'none') ccBtn.click();
          break;
        case '>': e.preventDefault(); applyPlaybackRate(stepPlaybackRateClamped(mediaPlayer.playbackRate, 1)); break;
        case '<': e.preventDefault(); applyPlaybackRate(stepPlaybackRateClamped(mediaPlayer.playbackRate, -1)); break;
        case 'N':
          if (e.shiftKey && trackNavHandlers && typeof trackNavHandlers.onNext === 'function') {
            e.preventDefault();
            immersiveCarryPending = true; // v1.130: keyboard track-next is a continuation - carry the immersive state
            trackNavHandlers.onNext();
          }
          break;
        case 'P':
          if (e.shiftKey && trackNavHandlers && typeof trackNavHandlers.onPrev === 'function') {
            e.preventDefault();
            immersiveCarryPending = true; // v1.130: keyboard track-prev is a continuation - carry the immersive state
            trackNavHandlers.onPrev();
          }
          break;
        case '0': case '1': case '2': case '3': case '4':
        case '5': case '6': case '7': case '8': case '9': {
          // v1.41.11 gate fix (adversarial W2): honor the file's liveMode
          // seek invariant -- every seek during a live transcode must route
          // through startLiveStream (the element's own duration/currentTime
          // are the transcoded-so-far segment, not the video; a raw
          // currentTime write here jumped to 50% of the SEGMENT and then
          // corrupted the saved resume position via liveOffset+elementTime).
          // Mirrors skip()/seekToChapter's live branch exactly, including
          // the immediate progress save both of them do.
          e.preventDefault();
          var fraction = Number(e.key) / 10;
          if (liveMode) {
            var liveTotal = (currentData && currentData.duration) || 0;
            if (isFinite(liveTotal) && liveTotal > 0) {
              var liveTarget = liveTotal * fraction;
              disarmChapterLoopIfSeekOutside(liveTarget); // v1.41.12 gate W3
              startLiveStream(liveTarget, true);
              saveProgressToServer(liveTarget);
            }
            break;
          }
          var digitEl = activeMediaElement();
          var dur = digitEl.duration;
          if (typeof dur === 'number' && isFinite(dur) && dur > 0) {
            var digitTarget = dur * fraction;
            disarmChapterLoopIfSeekOutside(digitTarget); // v1.41.12 gate W3
            digitEl.currentTime = digitTarget;
            saveProgressToServer(currentAbsTime());
          }
          break;
        }
        case 'k':
        case 'K':
        case ' ':
        case 'Spacebar':
          e.preventDefault();
          // v1.27.2 gate fix: route through togglePlayPause() (was a
          // duplicated inline toggle) so the user-gesture stamp inside it
          // covers the keyboard pause path too -- see lastUserGestureAt.
          togglePlayPause('keyboard');
          break;
        case 'f':
        case 'F': {
          e.preventDefault();
          // FR-4 (gate round, v1.22.2): route through the SAME
          // `resolveFsButtonAction` branch `#fs-btn`'s click handler uses
          // above, so the desktop `f`/`F` shortcut and clicking `#fs-btn`
          // are never two diverging "fullscreen audio" affordances. Audio
          // takes the CSS expand toggle; the video path below is otherwise
          // completely untouched (AC4).
          var fsAction = resolveFsButtonAction({ audioMode: host.classList.contains('audio-mode'), mobile: isMobileFormFactor() });
          if (fsAction === 'audio-expand') {
            toggleAudioExpand();
            break;
          }
          if (fsAction === 'audio-expand-fullscreen') {
            toggleAudioExpandFullscreen();
            break;
          }
          // 'native-fullscreen' -- EXISTING video path, byte-identical to
          // before this fix: never touched for `.audio-mode`.
          if (document.fullscreenElement) {
            document.exitFullscreen();
          } else {
            // FR-2 (T2, v1.21.0): retargeted through enterFullscreen() --
            // desktop now goes fullscreen on .player-container (host), not
            // the bare <video>, so the custom bar is visible while fullscreen.
            var p3 = enterFullscreen();
            if (p3 && p3.catch) p3.catch(function () {});
          }
          break;
        }
        case 'm':
        case 'M':
          e.preventDefault();
          mediaPlayer.muted = !mediaPlayer.muted;
          break;
      }
    });

    // ---- FR-1 (T1, v1.22.2): desktop Escape exit for the audio expand -----
    // Deliberately a SEPARATE listener from the FULL-only shortcut switch
    // above, not a new `case 'Escape':` folded into it -- that switch
    // early-returns on a focused `BUTTON` (exactly `#fs-btn`, the control the
    // user just tapped to enter the expanded view), and this keeps the
    // video-only tail of the `f`/`F` case (the `document.fullscreenElement`
    // branch) byte-identical to before this FR (AC4). Fires ONLY while FULL
    // + expanded, so it can never interfere with video fullscreen's own
    // Escape handling (the browser's native Fullscreen API already owns
    // Escape for that case) or with DOCKED/CLOSED audio.
    document.addEventListener('keydown', function (e) {
      if (state !== STATE_FULL) return;
      if (!host || !host.classList.contains('audio-expanded')) return;
      if (e.key === 'Escape' || e.key === 'Esc') exitAudioExpand();
    });

    // ---- v1.50 (Dean): R / S while the Resume prompt is showing ------------
    // Separate listener for the same focused-BUTTON reason as the Escape one
    // above -- see resolveResumeShortcutAction's header for the full design.
    // The shortcuts-help dialog guard mirrors the main switch's own: keys
    // pressed while the `?` reference is open must never act behind it.
    document.addEventListener('keydown', function (e) {
      if (typeof window.isShortcutsModalOpen === 'function' && window.isShortcutsModalOpen()) return;
      var active = document.activeElement;
      var tag = active && active.tagName ? String(active.tagName).toUpperCase() : '';
      var action = resolveResumeShortcutAction({
        key: e.key,
        // the toast (UI pass S3, D8.2) and the v1.363 prompt, each visible while not [hidden]
        overlayVisible: !!(resumeToast && !resumeToast.hidden),
        promptVisible: resumePromptVisible(),
        hasModifier: !!(e.ctrlKey || e.metaKey || e.altKey),
        isTypingContext: !!(active && (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || active.isContentEditable)),
      });
      if (action === 'none') return;
      e.preventDefault();
      // the prompt wins when both could answer (a prompt never shows with the toast, belt)
      if (action === 'resume' && resumeYesBtn) resumeYesBtn.click();
      else if (action === 'restart' && resumePromptVisible() && resumeNoBtn) resumeNoBtn.click();
      else if (action === 'restart' && resumeRestartBtn) resumeRestartBtn.click();
    });
  }

  // ---- per-media setup (runs on every genuine, non-adopt load()) -------------

  // v1.130: `opts.preserveImmersive` ('video' | 'audio', from THIS load's
  // `loadImmersiveCarry` capture) keeps the live immersive overlay class up
  // through the teardown so a playback CONTINUATION never flashes out of
  // fullscreen mid-transition; `load()` reconciles it onto the NEW item's own
  // surface right after `setupForMedia`. Absent/falsy (every other path, and
  // every non-continuation load) -> both drops run exactly as before.
  // ---- v1.406.0 A2 (plan 2026-11-08-smoothness): the tapped thumbnail covers the player box until the first real frame ----
  // A video's box used to show black between the tap and the first decoded frame: under the app's native video surface the
  // element has no poster on purpose (it would sit over the hole) and native's layer has nothing to draw until AVPlayer's first
  // frame, and on the web a poster still has to arrive and decode. The cover is an <img> over #media-player (never a poster set
  // again: LESSONS 8, v1.401.1), made here once per host, not shell markup. One writer pair: coverShow / coverDrop.
  //  - web element: dropped on 'playing', 'seeked' (a paused seek shows its frame) and 'error'. The element's own poster is the
  //    same thumbnail underneath until its first frame, so 'playing' never uncovers black. Never requestVideoFrameCallback: in
  //    WebKit it attaches a video output to the player (the v1.312 ambient blackout's shape; fullscreen-edge-and-video-state lock);
  //  - native surface: kept until native-audio says the picture is ready ('ftpictureready' on the proxied element: native's
  //    audioState.pictureReady, or 'playing' plus the first tick without the field). style.css also hides it whenever the
  //    hole is open (body.ft-native-video), so the box is covered by the hole or the cover, never neither, in one frame;
  //  - every stand-down drops it: a new load or teardown, dock, close, picture-in-picture, an error.
  var coverEl = null;
  var coverForId = null;
  var coverNative = false;
  function coverUrlFor(id, data) {
    if (!data || data.type === 'audio') return ''; // an audio item's box is its own art layer (#audio-bg-art)
    if (data.hasThumbnail === true) return '/thumbnail/' + encodeURIComponent(id);
    if (typeof data.artUrl === 'string' && data.artUrl) return data.artUrl; // a TV episode's show poster (setupForMedia's poster rule)
    return '';
  }
  function coverShow(id, data, native) {
    if (!mediaPlayer || !host) return false;
    var url = coverUrlFor(id, data);
    if (!url) { coverDrop('no-art'); return false; }
    if (!coverEl) {
      coverEl = document.createElement('img');
      coverEl.className = 'player-cover';
      coverEl.alt = '';
      coverEl.setAttribute('aria-hidden', 'true');
      coverEl.decoding = 'sync'; // the card already decoded this URL: paint it in the swap's frame
      coverEl.addEventListener('error', function () { coverDrop('art-error'); });
    }
    if (coverEl.getAttribute('src') !== url) coverEl.setAttribute('src', url);
    if (coverEl.parentNode !== mediaPlayer.parentNode || coverEl.previousSibling !== mediaPlayer) mediaPlayer.insertAdjacentElement('afterend', coverEl);
    coverForId = id;
    coverNative = !!native;
    perfMark('cover-shown', (native ? 'native ' : 'web ') + id);
    return true;
  }
  function coverDrop(reason) {
    if (!coverForId) return false;
    var id = coverForId;
    coverForId = null;
    coverNative = false;
    if (coverEl && coverEl.parentNode) coverEl.parentNode.removeChild(coverEl);
    perfMark(reason === 'picture-ready' || reason === 'playing' ? 'first-frame' : 'cover-drop', reason + ' ' + id);
    return true;
  }
  function coverOnWebEvent(ev) {
    if (!coverForId) return;
    if (ev.type === 'error') { coverDrop('error'); return; }
    if (coverNative) return; // under native the proxy's 'playing' is not a frame: wait for ftpictureready
    coverDrop(ev.type);
  }
  // under native: shown only while native's picture is not ready yet (a follow of a picture already on screen needs none)
  function coverShowNative() {
    var n = nativeAudioApi();
    if (!n || typeof n.surfaceOwned !== 'function' || !n.surfaceOwned()) return false;
    if (typeof n.pictureReady === 'function' && n.pictureReady()) { coverDrop('picture-ready'); return false; }
    if (state === STATE_DOCKED) return false; // the dock shows its own thumbnail (native-audio dockArt)
    return coverShow(currentId, currentData, true);
  }

  function teardownMediaState(opts) {
    var preserveImmersive = !!(opts && opts.preserveImmersive);
    endSleepFade(); // v1.417.0: the next item starts at the volume the fade found
    coverDrop('teardown'); // v1.406.0 A2: a cover never outlives its item
    saveOutgoingPosition(); // v1.339 R1 (T-C3): FIRST - before liveOffset/bgAudioState reset and the pause+empty below
    loadGeneration++; // invalidate any in-flight poll/resume-check tied to the previous media
    setAutoStartRefused(false); // v1.334: a new load starts un-refused (its own autoStart decides)
    // v1.39.0: clear any lock-screen prev/next CHAPTER handlers from a prior
    // load (they close over a specific view). A book-audio load re-registers
    // them right after via read.js; a plain video/audio load leaves them cleared
    // -- matching the design contract "a non-audio load clears them".
    setTrackNav(null);
    // v1.41.12: chapter loops are session-only and PER-ITEM -- a loop armed
    // on the previous item must never clamp the next one's playback.
    chapterLoop = null;
    if (chapterNowEl) chapterNowEl.classList.remove('chapter-looping');
    if (progressInterval) { clearInterval(progressInterval); progressInterval = null; }
    if (transcodePollTimer) { clearTimeout(transcodePollTimer); transcodePollTimer = null; }
    // F7 (two-reviewer NIT): cancel a still-pending audio-status repoll too, mirroring the two timers just above
    if (audioStatusRepollTimer) { clearTimeout(audioStatusRepollTimer); audioStatusRepollTimer = null; }
    resetTransientPlaybackUi();
    awaitingTranscode = false;
    liveMode = false;
    liveOffset = 0;
    savedProgress = 0;
    // v1.27.0 (background-audio-for-video, EXPERIMENTAL): reset the state
    // machine to INLINE_VIDEO and stop+detach the hidden audio element for
    // the OUTGOING media -- covers BOTH a genuinely new load (prev/next/a
    // related-card click) arriving mid-BACKGROUND_AUDIO (this is what makes
    // that case "bail safely, no double-audio": teardownMediaState() always
    // runs at the START of every real load(), before setupForMedia ever
    // assigns a new src to either element) and simple hygiene (per-load
    // flags reset so the next item gets a fresh gesture-prime/settings-cache
    // opportunity).
    bgAudioState = nextBackgroundAudioState(bgAudioState, 'TEARDOWN', {});
    bgAudioGesturePrimed = false;
    bgAudioSettingCached = false;
    bgAudioSyncPositionCached = false; // v1.121: per-load, like its setting siblings
    lastBgAudioPresyncAt = 0; // v1.121: fresh throttle window for the next load
    bgAudioStatusKnown = null;
    prePauseCandidateAt = 0; // v1.27.2: a candidate never survives into a new load
    pendingAutoplayNextOnForeground = false; // F2: never let a deferred advance survive into a genuinely new load
    stopBgKeepAlive(); // v1.161.3: the keep-alive dies with the sidecar at EVERY teardown site (gate: enumerate all 4 bgAudioEl-teardowns, not just release*)
    if (bgAudioEl) {
      if (mediaElementHoldsMedia(bgAudioEl)) { // v1.406.1: an empty sidecar (under native it holds no src) is not reset
        try { bgAudioEl.pause(); bgAudioEl.removeAttribute('src'); bgAudioEl.load(); } catch (_) { /* best-effort only */ }
      }
    }
    // FR-2 (T2, v1.21.0): stop the rAF fill loop (docs/RELIABILITY.md: must
    // be cancelled on pause/close -- `mediaPlayer.pause()` below already
    // triggers this via the 'pause' listener, this is defense-in-depth) and
    // reset the seek bar / art-glyph timer so the PREVIOUS media's fill/time
    // never lingers on the bar while the next media's own listeners haven't
    // fired yet.
    stopFillLoop();
    resetSeekVisual();
    if (artGlyphTimer) { clearTimeout(artGlyphTimer); artGlyphTimer = null; }
    // v1.21 FIX B (post-post-gate correction): cancel any pending debounced
    // art single-tap toggle (see scheduleArtSingleTap/cancelPendingArtTap
    // above) -- without this, a single art tap followed by a teardown/new
    // load within the DOUBLE_TAP_MS window would fire a stray
    // toggleArtPlayPause() on the persistent element afterward.
    cancelPendingArtTap();
    if (artPlayGlyph) artPlayGlyph.classList.remove('art-play-glyph-flash', 'art-play-glyph-playing');
    hideResumeToast(); // UI pass S3: a toast never outlives its load
    hideResumePrompt(); // v1.363: nor does the prompt, and a stale countdown never fires into the NEXT load
    if (transcodeOverlay) transcodeOverlay.style.display = 'none';
    if (transcodeSpinner) transcodeSpinner.classList.remove('failed');
    // A6 (T16, v1.24 UX Round, Wave 5): reset the CC button/track for the
    // OUTGOING media -- hidden by default until setupForMedia() below
    // re-derives visibility from the NEW media's own `hasSubtitles`, and the
    // track's `mode` is reset to 'disabled' so a previous item's captions
    // never keep rendering over the next item before its own track (if any)
    // loads. `ccTrack.src` is intentionally left for setupForMedia() to set
    // fresh, mirroring how `mediaPlayer.src` itself is handled just below.
    if (ccBtn) { ccBtn.style.display = 'none'; ccBtn.classList.remove('active'); ccBtn.setAttribute('aria-pressed', 'false'); }
    if (ccTrack && ccTrack.track) ccTrack.track.mode = 'disabled';
    resetChaptersUi(); // v1.34 T3: menu closed/emptied, button hidden until next load
    // v1.34.2: never leak the fixed overlay across loads -- EXCEPT (v1.130) a
    // playback continuation carrying its immersive state, which `load()`
    // reconciles onto the new item immediately after `setupForMedia`.
    if (!preserveImmersive) setCssFullscreen(false);
    // v1.68: the LOAD BOUNDARY kills any held keeper capture outright - a
    // capture from the previous video must never restore onto the next
    // video's page at a later native Done-exit (the cross-page leak the C1
    // round taught us to hunt).
    cssFsSavedScrollY = null;
    // Feature B (v1.26.1): the outgoing media's caption overlay must never
    // bleed into the next item -- reset the on/off flag and force-hide/clear
    // the overlay itself (mirrors the CC button reset just above).
    setCaptionsOn(false);
    hideCaptionOverlay();
    nativeCueList = null; // v1.399.0 (S7): the next item parses its own
    // Feature A (v1.26.1, Shorts player-size jump): clear the reserved
    // aspect + portrait marker for the OUTGOING media -- a previous
    // portrait item's `--media-aspect`/`.portrait-media` must never leak
    // into the next load before setupForMedia() (below) re-derives it (or,
    // for a legacy no-data item, before the loadedmetadata fallback settles
    // it). `applyMediaAspect(null, null)` clears back to the CSS default
    // (16:9) via `computeMediaAspectRatio`'s degrade-safe `null` return.
    applyMediaAspect(null, null);
    if (host) host.classList.remove('audio-mode');
    updateTrackNavButtons(); // v1.133: visibility keys on the trackNav registration alone now (setTrackNav(null) above already hid the pair; this re-derive is belt)
    // FR-1 (T1, v1.22.2, AC5): every genuine new load force-clears any expanded
    // state left over from the previous media -- same v1.130 continuation
    // carve-out as the css-fullscreen drop above.
    if (!preserveImmersive) exitAudioExpand();
    // FR-1 (T1, v1.22.0): belt-and-suspenders -- `mountInSlot()` (called a
    // few lines below, in `load()`) re-derives the real controls-mode for
    // the NEW media via `applyControlsMode()` microseconds later, but
    // clearing it here too means no native strip can flash on a mobile-
    // video -> mobile-audio load in between (native-controls round: also
    // clears the `.native-controls` marker class itself, not just the
    // attribute, for the same reason).
    if (mediaPlayer) mediaPlayer.removeAttribute('controls');
    if (host) host.classList.remove('native-controls');
    if (audioBgArt) { audioBgArt.style.display = 'none'; audioBgArt.style.backgroundImage = ''; }
    if (audioVisualizer) audioVisualizer.style.display = 'none';
    if (skipControls) skipControls.style.display = 'none';
    if (mediaPlayer) {
      // F5 (two-reviewer gate, structural consistency, v1.27.1
      // post-release): routed through `pauseSuppressingHandoff` (not a bare
      // `mediaPlayer.pause()`) like this file's other lifecycle-driven
      // pauses -- a genuinely new load's teardown is exactly the kind of
      // app-driven pause `handlePossibleIOSPrePauseHandoff` (the SECOND
      // handoff trigger) must never mistake for a real user pause, even
      // though today's execution-order reasoning (this only ever runs while
      // `document.visibilityState === 'visible'`, since a new load is
      // itself always user/foreground-initiated) happens to make it safe
      // either way.
      // v1.406.1 (gate r1 adversary S1): an element that holds nothing and is paused has nothing to pause - a released one after the
      // dock's [x], whose pause would reach the REAL empty element. Still paused: an element holding media, and one that is NOT paused
      // although empty (gate r2 adversary S2: play pressed while "Preparing this video" leaves paused false with no src, and the
      // next src would start on its own); a native-owned element's proxy pause is a no-op here (nativeAudioBeginLoad set the transition)
      if (mediaElementHoldsMedia(mediaPlayer) || !mediaPlayer.paused) pauseSuppressingHandoff(mediaPlayer);
      // FR-2 (v1.18.0): reset the visible poster/last-decoded frame to
      // neutral BEFORE setupForMedia assigns the new source, so the
      // OUTGOING item's image never lingers/flashes during the transition
      // (stale poster + FOUC on Next). `removeAttribute('poster')` clears
      // BOTH poster writers -- the audio branch's artUrl/thumbnail poster
      // and (v1.52) the video branch's thumbnail poster; `removeAttribute('src')` + `load()`
      // drops the previous video's last-decoded frame, resetting the
      // element to the media-empty state, which paints nothing -- revealing
      // the existing `#000` `.player-container` background beneath (the
      // CSS-only neutral placeholder; no new asset/CSS). `removeAttribute`
      // (not `src = ''`) avoids the "empty string resolves to the page URL"
      // reload quirk. This is a media-ELEMENT `load()`, not a page reload,
      // and only ever runs here -- on a genuine (non-`adopt`) load; the
      // `adopt` dock<->full path returns before `teardownMediaState()` is
      // ever called (see `load()`), so playback continuity there is
      // untouched.
      mediaPlayer.removeAttribute('poster');
      if (mediaElementHoldsMedia(mediaPlayer)) { // v1.406.1: under native the element is a src-less proxy - nothing to drop
        mediaPlayer.removeAttribute('src');
        mediaPlayer.load();
      }
    }
  }

  // F-C (v1.27.1, first-watch handoff fix): bounded re-poll of the prepare-audio
  // POST (the descriptor's prepareAudioUrl - a tv episode's own route - else the
  // /api/videos/:id default, v1.197), called ONLY from `setupForMedia` (below)
  // when the setting is ON but the FIRST prepare-audio response came back
  // non-terminal (pending/processing) -- i.e. the sidecar wasn't already
  // extracted before this watch session started. Without this, `setupForMedia`
  // fired prepare-audio exactly ONCE per load, so `bgAudioStatusKnown` simply
  // stayed non-'ready' for the rest of the session even once the extraction
  // that same request enqueued (see `queueAudioExtract`, server.js) actually
  // finished a few seconds later -- making a background-audio handoff on a
  // video's FIRST watch structurally impossible, regardless of how long the
  // user kept watching before backgrounding.
  //
  // 5s between attempts, capped at `BG_AUDIO_STATUS_REPOLL_MAX_ATTEMPTS` (12,
  // i.e. up to ~60s total -- generous for a single audio-only extraction,
  // which is normally much faster) so a stuck/never-extracting item (no
  // ffmpeg, huge file, etc.) doesn't poll forever. Stops as soon as the
  // status resolves to a TERMINAL 'ready'/'failed', or a NEWER load has
  // superseded this one (`loadGeneration` guard -- same pattern used
  // throughout this file). Idempotent + cheap on the server (prepare-audio's
  // own de-dupe guard never re-enqueues a job already queued/in-flight), so
  // repeated polling costs nothing beyond the network round-trip itself.
  var BG_AUDIO_STATUS_REPOLL_MAX_ATTEMPTS = 12;
  var BG_AUDIO_STATUS_REPOLL_INTERVAL_MS = 5000;
  function scheduleAudioStatusRepoll(id, gen, attemptsLeft) {
    if (attemptsLeft <= 0) return;
    // F7 (two-reviewer NIT, structural consistency, v1.27.1 post-release):
    // capture the handle in the shared `audioStatusRepollTimer` (like this
    // file's other player-scoped timers -- see their shared declaration
    // above) so teardownMediaState/close can cancel a still-pending repoll
    // outright, rather than leaving it to fire and self-no-op via the `gen`
    // check below.
    audioStatusRepollTimer = setTimeout(function () {
      audioStatusRepollTimer = null;
      if (gen !== loadGeneration) return; // a newer load has since started -- stop silently
      // v1.197 (W3): the gen guard just confirmed currentData belongs to THIS
      // load, so the descriptor's prepareAudioUrl (a tv episode's own route) is
      // identity-safe to read here; videos carry none and keep /api/videos.
      var repollUrl = (currentData && typeof currentData.prepareAudioUrl === 'string' && currentData.prepareAudioUrl)
        || ('/api/videos/' + encodeURIComponent(id) + '/prepare-audio');
      fetch(repollUrl, { method: 'POST' })
        .then(function (res) { return res.ok ? res.json() : null; })
        .then(function (body) {
          if (gen !== loadGeneration || !body) return;
          var newStatus = body.audioStatus || null;
          var justBecameReady = newStatus === 'ready' && bgAudioStatusKnown !== 'ready';
          bgAudioStatusKnown = newStatus;
          // Recorded only on the transition INTO 'ready' -- avoids spamming
          // the overlay with an identical 'still pending' entry every 5s.
          if (justBecameReady) {
            recordLifecycleEvent('bgAudio:arm', { detail: 'status=ready (repoll)' });
            armBackgroundAudioSrc(); // v1.35 T2: buffer it now, not at lock time
          }
          if (newStatus !== 'ready' && newStatus !== 'failed') {
            scheduleAudioStatusRepoll(id, gen, attemptsLeft - 1);
          }
        })
        .catch(function () { /* best-effort only -- this attempt's failure simply ends the repoll chain, matching the initial prepare-audio fetch's own degrade-gracefully contract */ });
    }, BG_AUDIO_STATUS_REPOLL_INTERVAL_MS);
  }

  var playingLocal = false; // this load plays the phone's copy: no transcode fetch / poll, no background-audio sidecar handoff
  var nativeVideoDeferredId = null; // v1.399.0: the id of a bare (typeless) watch-page load left undecided under nativeVideo until its full load
  // v1.397.0: the setupForMedia choke point hands an audio load with a queue to native (true) or keeps the web element.
  function nativeAudioClaim(id, data) {
    var n = nativeAudioApi();
    if (!n) return false;
    try { return !!n.claim(mediaPlayer, id, data); } catch (_) { return false; }
  }
  function nativeAudioBeginLoad() { var n = nativeAudioApi(); if (n) { try { n.beginLoad(); } catch (_) { /* inert */ } } }
  function nativeAudioRelease() { var n = nativeAudioApi(); if (n) { try { n.release(); } catch (_) { /* inert */ } } }
  function nativeAudioModesChanged() { var n = nativeAudioApi(); if (n) { try { n.modesChanged(); } catch (_) { /* inert */ } } }
  // v1.399.0: a placement change measures the surface now. v1.401.0 (R2): held while minimizeToDock commits (dock() and the
  // setCssFullscreen(false) inside its applyControlsMode both land here), so native never sees the dock's rest rect for a frame before
  // the fly-in's FLIP start; minimizeToDock runs the one sync itself once the pose is set.
  function nativeSurfaceSync() { if (minimizeCommitting) return; var n = nativeAudioApi(); if (n && typeof n.syncSurface === 'function') { try { n.syncSurface(); } catch (_) { /* inert */ } } }
  // v1.399.0: what a native video claim means for the web element, applied at BOTH claim sites (setupForMedia's branch, and the
  // transcode poll's late claim - gate r1 CRITICAL: that path had already set the poster, the track src and the sidecar at load, when
  // the rendition was not ready and the load was a stand-down). The element loads and paints nothing (no poster: it would sit over
  // the hole), the <track> stays inert (the web's own cue list is the source), the background-audio sidecar is disarmed for this
  // load (setting read as off, its src stripped, the status repoll ended) so no second player can ever sound, the bar is the
  // custom one, and captions already on re-feed from the proxy's time.
  function applyNativeVideoClaim() {
    if (!mediaPlayer) return;
    mediaPlayer.removeAttribute('poster');
    coverShowNative(); // v1.406.0 A2: the thumbnail covers the box until native's picture is ready (a poster cannot: it would sit over the hole)
    if (ccTrack) ccTrack.src = '';
    bgAudioSettingCached = false;
    if (audioStatusRepollTimer) { clearTimeout(audioStatusRepollTimer); audioStatusRepollTimer = null; }
    releaseBackgroundAudioElement();
    applyControlsMode();
    if (audioCaptionsOn) { ensureNativeCueList(); startNativeCcLoop(); if (ccTrack) renderActiveCueOverlay(ccTrack.track); }
  }
  // Under native the lock screen is native's: the web view's own MediaSession must carry nothing (two now-playing cards
  // would fight), so the metadata, the playback state and every action handler the web ever set are cleared.
  function clearMediaSessionForNative() {
    if (!('mediaSession' in navigator)) return;
    try { navigator.mediaSession.metadata = null; } catch (_) { /* unsupported */ }
    try { navigator.mediaSession.playbackState = 'none'; } catch (_) { /* unsupported */ }
    if (typeof navigator.mediaSession.setActionHandler !== 'function') return;
    var actions = ['play', 'pause', 'seekbackward', 'seekforward', 'seekto', 'previoustrack', 'nexttrack', 'stop'];
    for (var i = 0; i < actions.length; i++) { try { navigator.mediaSession.setActionHandler(actions[i], null); } catch (_) { /* action unsupported */ } }
  }

  function setupForMedia(id, data) {
    var gen = loadGeneration;
    var streamUrl = '/video/' + id;
    var nativeClaimed = false;
    playingLocal = false;
    nativeVideoDeferredId = null;
    // v1.399.0 (S9): a video load native is about to own (or a bare early load held for its full one) never arms the web's
    // background-audio sidecar below: no settings read, no prepare-audio, as for a load that plays the phone's copy. The hold
    // covers a load claimed HERE; a video claimed late by the transcode poll (a stand-down at load, so the hold was false and the
    // sidecar got armed) is disarmed by applyNativeVideoClaim, and attemptBackgroundAudioHandoff / armBackgroundAudioSrc refuse
    // under nativeActive() for every trigger (gate r1 CRITICAL: the proxy's own pause at a lock-screen pause reaches the
    // pause-hidden trigger, which the lifecycle skip does not cover).
    var nativeVideoHold = (function () { var n = nativeAudioApi(); return !!(n && typeof n.wouldClaimVideo === 'function' && n.wouldClaimVideo(id, data)); })();
    var localSrc = resolveOfflineLocalSrc(id, data, typeof window !== 'undefined' && window.FileTube ? window.FileTube.offline : null);
    if (localSrc) {
      playingLocal = true;
      recordLifecycleEvent('offline:localSrc', { detail: id });
      // the local copy needs no transcode: this load reads a copy of the descriptor with the flag cleared
      data = Object.assign({}, data, { needsTranscode: false, transcodeStatus: 'ready' });
    }
    // v1.38.0 TTS "Listen from Here": an audio item may carry an explicit
    // stream URL (a book chapter's synthesized /book/:id/tts/:spineIndex)
    // instead of the default /video/:id.
    // v1.196 (TV player integration): a VIDEO source may carry one too - a TV
    // episode streams `/tvepisode/:id`. Ordinary videos never set `streamSrc`, so
    // this stays byte-identical for them; only an explicit descriptor opts in.
    if (typeof data.streamSrc === 'string' && data.streamSrc) {
      streamUrl = data.streamSrc;
    }
    if (localSrc) streamUrl = localSrc; // v1.387.0 offline playback: the phone's copy wins over every server URL

    // v1.27.0 (background-audio-for-video, EXPERIMENTAL): reset THIS load's
    // cached setting/status, then (video + mobile only) fetch+cache the
    // setting ONCE and pre-warm the audio-extract sidecar -- so
    // `attemptBackgroundAudioHandoff` never needs a network round-trip at
    // the worst possible moment (a real background event). `data.audioStatus`
    // (already on the GET /api/videos/:id payload -- see server.js) seeds the
    // load-time snapshot for the common case where a PRIOR watch of this
    // item already extracted it, but is NEVER trusted on its own past this
    // point (see F1 below) -- it's just what `attemptBackgroundAudioHandoff`
    // falls back on if the prepare-audio round trip below never resolves in
    // time. Desktop and audio-type items never even reach this fetch --
    // completely unaffected, matching the feature's video+mobile-only scope.
    bgAudioSettingCached = false;
    bgAudioStatusKnown = (data && data.audioStatus) || null;
    // v1.196.1 (Dean device report): a TV source that skips the mobile bg-audio
    // block below must STILL resolve the `mobileCustomPlayer` setting (that block
    // bundles the read + the applyControlsMode re-run). v1.197: a tv source WITH
    // a prepareAudioUrl now enters the full block below (which resolves the
    // setting itself), so this standalone read remains ONLY for a hypothetical
    // statusUrl-without-prepareAudioUrl source - the two gates are MUTUALLY
    // EXCLUSIVE (both write mobileCustomPlayerCached and both fetch
    // /api/settings; two concurrent reads would race). Fail-safe either way.
    if (data.type !== 'audio' && data.statusUrl && !data.prepareAudioUrl && isMobileFormFactor()) {
      fetch('/api/settings')
        .then(function (res) { return res.ok ? res.json() : null; })
        .then(function (settings) {
          if (gen !== loadGeneration) return; // a newer load has since started
          mobileCustomPlayerCached = !!(settings && settings.mobileCustomPlayer);
          applyControlsMode();
          trySidewaysFullscreen(); // v1.389.0 (D3): the custom-vs-native verdict just landed
        })
        .catch(function () { /* leave the native default (fail-safe) */ });
    }
    // v1.196: background-audio used to be video-only (a TV source had no /audio
    // route). v1.197 (W3): a tv episode now carries its OWN pair on the
    // descriptor (prepareAudioUrl -> /api/tv/episode/:id/prepare-audio, audioSrc
    // -> /tvaudio/:id), so a source with prepareAudioUrl ENTERS this block - the
    // whole handoff machinery (prime, presync, keep-alive, swap-back) is
    // source-agnostic beyond these URLs. A statusUrl source WITHOUT
    // prepareAudioUrl still skips it (and the standalone mobileCustomPlayer read
    // above covers it) - the two gates stay mutually exclusive.
    if (data.type !== 'audio' && (!data.statusUrl || data.prepareAudioUrl) && isMobileFormFactor() && bgAudioEl) {
      // F3b (two-reviewer follow-up): does NOT pre-set the real `/audio/:id`
      // src here anymore -- that used to mean EVERY mobile video load
      // pointed `bgAudioEl` at the real network URL regardless of the
      // setting, and `primeBackgroundAudioElement`'s gesture-prime played
      // THAT (a real request, possibly enqueuing a real FFmpeg extraction)
      // even on a disabled install. The real src is now assigned in exactly
      // ONE place -- `armBackgroundAudioSrc` (v1.35) -- which is itself
      // gated on the setting being on; priming instead uses a LOCAL silent
      // clip (`SILENT_PRIME_SRC`, see `primeBackgroundAudioElement`'s own
      // comment) with zero network cost.
      // F7 (comment-only, two-reviewer gate): a deliberate tradeoff -- this
      // fires a fresh GET /api/settings on EVERY mobile video load rather
      // than riding the existing GET /api/videos payload (which already
      // carries per-item fields like `audioStatus`). Simplest-correct for an
      // EXPERIMENTAL, off-by-default feature: it fails SAFE (a slow/failed
      // fetch just leaves `bgAudioSettingCached` false, so the feature stays
      // off for that load -- see the `.catch` below), and keeps this whole
      // feature's settings-read isolated from `/api/videos`'s response
      // shape rather than growing it. Revisit (fold `backgroundAudioForVideo`
      // into the `/api/videos` payload instead, saving a round trip per
      // load) if this extra fetch ever shows up as a real cost once the
      // feature graduates out of EXPERIMENTAL.
      // v1.387.0 offline playback: a load that plays the phone's copy never arms the background-audio sidecar handoff
      // (the local element keeps playing instead): the settings read is answered as "off" for this load, no request.
      // v1.399.0 (S9): a video native plays is answered the same way - the web's sidecar is never armed for it, no prepare-audio
      ((playingLocal || nativeVideoHold) ? Promise.resolve(null) : fetch('/api/settings'))
        .then(function (res) { return res === null ? null : (res.ok ? res.json() : null); })
        .then(function (settings) {
          if (gen !== loadGeneration) return; // a newer load has since started
          bgAudioSettingCached = !!(settings && settings.backgroundAudioForVideo);
          // v1.34 T4: second flag off the same fetch -- then re-derive the
          // controls surface now that the setting is known (applyControlsMode
          // is idempotent and cheap; a no-change re-run is a no-op).
          mobileCustomPlayerCached = !!(settings && settings.mobileCustomPlayer);
          preExtractAudioCached = !!(settings && settings.preExtractAudio); // v1.35 gate fix: the eager-buffer lever
          bgAudioSyncPositionCached = !!(settings && settings.bgAudioSyncPosition); // v1.121: the position pre-sync lever
          applyControlsMode();
          trySidewaysFullscreen(); // v1.389.0 (D3): the custom-vs-native verdict just landed
          // v1.399.0 (gate r2, adversary): the settings read can land AFTER the transcode poll claimed this video for native (a slow
          // read, a fast transcode); the sidecar is then native's problem, never the web's - no prepare-audio, nothing armed
          if (nativeActive()) { bgAudioSettingCached = false; recordLifecycleEvent('bgAudio:arm', { detail: 'native' }); return; }
          if (!bgAudioSettingCached) {
            // v1.27.2 (diagnostics): the arm line now records on EVERY
            // mobile video load, both ways -- Dean's first overlay reading
            // had NO arm line at all, and we couldn't tell "setting resolved
            // off" from "the debug flag was enabled after this load" from
            // "the fetch never resolved". One unambiguous line settles it.
            recordLifecycleEvent('bgAudio:arm', { detail: 'setting-off' });
            return;
          }
          // F1 (two-reviewer gate): NO LONGER short-circuits when
          // bgAudioStatusKnown's cached value already looks "ready". That
          // cached value can be STALE
          // -- the sidecar it describes may since have been evicted/aged out
          // of the transcode cache (server.js's evictTranscodeCache/
          // sweepAgedTranscodes delete the `.m4a` file independently of
          // whatever this in-memory snapshot still believes) -- and trusting
          // it here meant the FIRST real background handoff after eviction
          // would 503 with nothing to hand off to, silently pausing instead.
          // prepare-audio is an idempotent, cheap disk-existence check (a
          // no-op 200 `{ audioStatus: 'ready' }` when truly still ready --
          // see that route's own comment) that ALSO self-heals the server's
          // persisted status when it finds the sidecar missing -- so it is
          // always fired now, and its FRESH response is the only thing this
          // controller ever trusts as `bgAudioStatusKnown` from this point
          // on (never left at the load-time snapshot on a successful
          // response, even if the response omits the field).
          // v1.197 (W3): a tv episode pre-warms its OWN route (the descriptor's
          // prepareAudioUrl -> /api/tv/episode/:id/prepare-audio); ordinary
          // videos carry none and keep the /api/videos route byte-identically.
          return fetch((typeof data.prepareAudioUrl === 'string' && data.prepareAudioUrl) || ('/api/videos/' + encodeURIComponent(id) + '/prepare-audio'), { method: 'POST' })
            .then(function (res) { return res.ok ? res.json() : null; })
            .then(function (body) {
              if (gen !== loadGeneration) return;
              // F6 (two-reviewer gate, v1.27.1 post-release): a non-ok
              // response (`body === null`) must NOT leave `bgAudioStatusKnown`
              // standing at the load-time snapshot (`data.audioStatus`,
              // possibly stale -- see F1 above) -- that snapshot can describe
              // a sidecar that's since been evicted, so silently trusting it
              // here would let `shouldHandOffToBackgroundAudio` treat a
              // now-nonexistent 'ready' as still eligible. Explicitly reset
              // to UNKNOWN (`null`) instead, so the shared gate's
              // `audioStatus !== 'ready'` check fails safe. The repoll just
              // below still gets a fresh chance to resolve it on the NEXT
              // poll -- and if THAT fetch also comes back non-ok,
              // `scheduleAudioStatusRepoll`'s own `!body` guard already ends
              // the chain there, so nothing further is needed here.
              bgAudioStatusKnown = body ? (body.audioStatus || null) : null;
              // v1.35 T1 (v1.136: extracted to the ONE writer,
              // declarePlaybackAudioSession - see its header): declare the
              // playback session the moment the setting resolves ON.
              declarePlaybackAudioSession();
              // v1.35 T2: sidecar already ready -> pre-arm NOW, so the
              // eventual background handoff is a bare play().
              armBackgroundAudioSrc();
              // v1.27.1 (diagnostics): recorded once per load, only when the
              // setting actually resolved ON -- shows on the overlay whether
              // the feature was even ARMED for this item, and what the
              // sidecar's fresh status was at load time (the value
              // `attemptBackgroundAudioHandoff` will actually gate on later).
              recordLifecycleEvent('bgAudio:arm', { detail: 'status=' + (bgAudioStatusKnown || 'none') });
              // F-C (v1.27.1, first-watch handoff fix): a single prepare-audio
              // POST at load time made a NOT-YET-extracted sidecar
              // structurally unable to ever become usable THIS session --
              // nothing ever looked again, even though the extraction this
              // very request just enqueued (see queueAudioExtract, server.js)
              // typically finishes within a few seconds. Kick off a bounded
              // re-poll of the SAME idempotent endpoint so a first-watch
              // handoff isn't permanently impossible.
              if (bgAudioStatusKnown !== 'ready' && bgAudioStatusKnown !== 'failed') {
                scheduleAudioStatusRepoll(id, gen, BG_AUDIO_STATUS_REPOLL_MAX_ATTEMPTS);
              }
            });
        })
        .catch(function () {
          // F6 (two-reviewer gate, v1.27.1 post-release): a fetch-level
          // failure (network error, not merely a non-ok status -- that path
          // is handled above) of the settings or prepare-audio request must
          // not leave a stale bgAudioStatusKnown behind either, for the same
          // "unknown -> fail safe" reasoning as the non-ok branch above.
          // Guarded on `gen` so a failure surfacing after this load has
          // already been superseded can never stomp the CURRENT item's own
          // (possibly already-fresh) status.
          if (gen === loadGeneration) {
            bgAudioStatusKnown = null;
            // v1.27.2 (diagnostics): even an outright fetch failure leaves
            // an arm line, completing the "one line per load, always" rule.
            recordLifecycleEvent('bgAudio:arm', { detail: 'setting-unknown-fetch-failed' });
          }
        });
    }

    // A6 (T16, v1.24 UX Round, Wave 5): CC button + <track> setup. AVAILABILITY
    // (`data.hasSubtitles`, from db.metadata[id] via GET /api/videos/:id) is
    // the ONLY gate -- never a second/divergent mobile-detection signal, per
    // the exec plan's A6 design. `ccTrack.src` is set fresh for every load
    // (never left stale from the previous item, even when hasSubtitles is
    // false -- an inert/never-fetched <track> costs nothing) so a load that
    // starts without a track element listed can still resolve one if the
    // markup itself is present; the actual captions request only ever fires
    // if/when the browser decides to load the track (Cue text is not
    // fetched merely because `src` is set unless the track is in a mode
    // other than 'disabled' or the user later shows it via #cc-btn).
    // v1.196: a TV episode has no subtitles route; leave the track inert (empty
    // src) rather than pointing it at /api/subtitles/:id for a non-video id.
    // v1.399.0 (S7): under nativeVideo the element has no media and the overlay reads the web's own parsed list (ensureNativeCueList
    // fetches the same document once), so the track stays inert too - the browser must not fetch it a second time.
    if (ccTrack) ccTrack.src = (data.statusUrl || nativeVideoHold) ? '' : '/api/subtitles/' + id;
    // v1.34 T3: the resolved chapter list rides GET /api/videos/:id; the
    // picker rebuilds per load (and hides on teardown).
    applyChaptersForMedia(data);
    if (ccBtn) ccBtn.style.display = data && data.hasSubtitles ? '' : 'none';

    // Feature A (v1.26.1, Shorts player-size jump): reserve the box's REAL
    // aspect-ratio, from server-known `data.width`/`data.height` (GET
    // /api/videos/:id), BEFORE `src` is assigned below -- so the box is
    // sized correctly on the very first paint, rather than jumping ~1s
    // later once the browser decodes the video's own intrinsic dimensions.
    // Audio is deliberately untouched (teardownMediaState() already cleared
    // `--media-aspect` back to the CSS 16:9 default for it, and stays
    // cleared here). A legacy item with no stored dims yet simply clears
    // right back to that same 16:9 default (`applyMediaAspect` degrades
    // safely on missing/invalid input) -- the `loadedmetadata` fallback
    // listener (below) settles it as soon as the real dims are known, and
    // lazily backfills them server-side for next time.
    if (data.type !== 'audio') applyMediaAspect(data.width, data.height);

    // Feature A (v1.26.1)'s no-data fallback + lazy per-item dimensions
    // backfill, PLUS F2's same-session orientation self-heal (both
    // two-reviewer follow-ups). Wired FRESH on every real load (`{ once:
    // true }`), closing over THIS load's own `id`/`data`/`gen` -- was
    // previously wired ONCE in wireHostListeners, reading `currentData`/
    // `currentId` LIVE on every fire. F4: that live read was a race -- a
    // fast prev/next could let THIS item's late 'loadedmetadata' resolve
    // AFTER a newer load() had already reassigned `currentId`/`currentData`
    // to a different item, POSTing (and visually applying) THIS item's
    // dimensions under the NEWER item's id. `gen` is captured here, at
    // listener-arm time, and re-checked live inside the callback -- same
    // loadGeneration pattern `pollTranscodeUntilReady` (above) already uses
    // for its own poll chain: if a newer load has since bumped
    // loadGeneration, this callback belongs to a now-superseded load and
    // bails before touching anything (the POST, and -- just as importantly
    // -- the `applyMediaAspect` call that would otherwise stomp the NEWER
    // item's already-correct aspect box with this stale one's dims).
    if (data.type !== 'audio') {
      mediaPlayer.addEventListener('loadedmetadata', function () {
        if (gen !== loadGeneration) return; // a newer load has since started -- this metadata belongs to a superseded item
        var vw = mediaPlayer.videoWidth;
        var vh = mediaPlayer.videoHeight;
        if (!vw || !vh) return;
        if (data.width && data.height) {
          // F2 (two-reviewer follow-up, "simpler option" -- see
          // mediaAspectOrientationMismatch's own comment for why): stored
          // dims are already present, so the endpoint's strict no-clobber
          // means POSTing here would always no-op -- skip the network call
          // entirely. But a rotation-flagged legacy item (probed before the
          // server-side rotation fix, server.js's parseFfprobeStreams) can
          // have ORIENTATION-WRONG stored dims; when the browser's real,
          // already rotation-corrected videoWidth/videoHeight disagree in
          // portrait-vs-landscape with what's stored, re-apply from the
          // browser's dims so at least THIS session's box is correct.
          if (mediaAspectOrientationMismatch(data.width, data.height, vw, vh)) {
            applyMediaAspect(vw, vh);
          }
          return;
        }
        applyMediaAspect(vw, vh); // one early settle instead of a late jump, for THIS play
        // Fire-and-forget: the SECOND play of this legacy item is jump-free
        // once this lands (setupForMedia will find data.width/height next
        // time via GET /api/videos/:id). Never blocks/affects playback
        // either way -- a failed/rejected POST is silently swallowed.
        // v1.196: a TV source has no /api/videos/:id/dimensions route (its dims
        // aren't persisted); the local applyMediaAspect above already settled the
        // box, so skip the network call (upholds "a tv load never hits /api/videos").
        if (!data.statusUrl) {
          fetch('/api/videos/' + encodeURIComponent(id) + '/dimensions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ width: vw, height: vh }),
          }).catch(function () {});
        }
      }, { once: true });
    }

    if (data.type === 'audio') {
      // v1.136 (PWA audio-coupling deep dive, E2): plain-audio items can
      // declare the playback session too. v1.136.1 (Dean's DEVICE FAIL,
      // same day): the unconditional declare made backgrounding WORSE on
      // iOS 26.6 - audio stopped the moment he exited the app, and a
      // foregrounded sibling PWA RESUMED it (the multi-PWA coupling in both
      // directions - grouping criterion UNKNOWN, the registrable-domain
      // hypothesis was falsified the same day, see
      // docs/references/pwa-ios-notes.md; matches the webkit.org/b/261554 -
      // suspension despite type='playback'). Demoted to the device-local
      // experiment toggle Dean originally approved, DEFAULT OFF = the
      // pre-v1.136 behavior byte-for-byte on this path. The v1.35 VIDEO
      // arm is untouched (months of device-passed history).
      if (isAudioSessionDeclareEnabled()) declarePlaybackAudioSession();
      mediaPlayer.style.display = 'block';
      // v1.38.0: a book-TTS item's id has no db.metadata thumbnail; use its
      // explicit artUrl (book cover) as the poster instead of a 404 /thumbnail.
      mediaPlayer.poster = (typeof data.artUrl === 'string' && data.artUrl) ? data.artUrl : ('/thumbnail/' + id);
      // v1.397.0 native audio: a music / podcast load that carries its queue is native's; the element stays EMPTY (no src, so
      // it can never play) and proxies native's state. Any other audio load keeps the web element (and stops native).
      nativeClaimed = nativeAudioClaim(id, data);
      if (!nativeClaimed) mediaPlayer.src = streamUrl;

      if (AUDIO_PLAYER_MODE === 'background') {
        // v1.38.0: an explicit artUrl (a book cover, /bookcover/:id) wins over
        // the media thumbnail-derived art -- else the existing behavior.
        var artUrl = (typeof data.artUrl === 'string' && data.artUrl) ? data.artUrl : resolveAudioArtUrl(data);
        if (artUrl) {
          audioBgArt.style.backgroundImage = 'url("' + artUrl + '")';
          audioBgArt.style.display = 'block';
          host.classList.add('audio-mode');
          updateTrackNavButtons(); // v1.133: re-derive (visibility keys on the trackNav registration alone now, not audio-mode)
        }
      } else {
        audioVisualizer.style.display = 'flex';
        if (audioVisualTitle) audioVisualTitle.textContent = data.title || '';
        if (audioVisualFolder) audioVisualFolder.textContent = data.folderName || '';
      }
    } else {
      // v1.399.0: the watch page's bare early load (watch.js initWatch: no type, title, projection or transcode state yet).
      // Under nativeVideo nothing is decided for it: no src (the web element must never start a video native may own), no
      // claim (native keeps what it plays); the full-data load that follows is turned into a real load by load() and decides.
      var nativeVideoDeferred = nativeVideoOn() && typeof data.type !== 'string';
      // v1.397.0: a video load is never native's; native goes silent (audio.stop) before the web plays. v1.399.0 (S1, S2, S6):
      // under nativeVideo a library video or a TV episode IS native's - sound and picture - and the element loads nothing (no
      // src, no poster: it is the proxy, and the page paints a transparent hole where the picture shows through); the S6
      // stand-downs (360 / VR, the Feed, previews, a rendition still transcoding) keep the web element, as before.
      if (nativeVideoDeferred) nativeVideoDeferredId = id;
      else nativeClaimed = nativeAudioClaim(id, data);
      mediaPlayer.style.display = 'block';
      if (skipControls) skipControls.style.display = 'block';
      if (nativeVideoDeferred) return;
      if (nativeClaimed) applyNativeVideoClaim(); // the mount ran before the claim: the custom bar, never the native strip; nothing else on the element

      // v1.52 instant watch: the item's thumbnail as the video poster --
      // the frame shows a real image the instant the (aspect-reserved)
      // player mounts instead of a black box until first-frame decode.
      // Audio keeps its own artUrl poster branch above; teardown already
      // strips `poster` on every unload (see teardownMediaState), so a
      // thumbnail can never bleed onto the next item.
      if (nativeClaimed) {
        // nothing on the element: native's layer carries the picture, and a poster here would paint over the hole for good
      } else if (data.hasThumbnail === true) {
        mediaPlayer.poster = '/thumbnail/' + encodeURIComponent(id);
      } else if (typeof data.artUrl === 'string' && data.artUrl) {
        // v1.196: a source with explicit art (a TV episode's /tvposter/:showId)
        // but no /thumbnail/:id shows the show poster instead of a black box until
        // the first frame decodes. Ordinary videos set hasThumbnail, not artUrl.
        mediaPlayer.poster = data.artUrl;
      }

      if (nativeClaimed) {
        // native plays the file route; the web's transcode paths are not for this load
      } else if (data.needsTranscode) {
        // Desktop live-transcode (/video/:id?live=1) exists only for the main
        // video library. A TV source (identified by its own `statusUrl`) has no
        // live endpoint, so it always takes the await-poll path - fetch streamSrc
        // (a 503 triggers the TV-owned transcode), poll statusUrl, then play the
        // rendition. On desktop a ready rendition still plays immediately below.
        // v1.399.0: under nativeVideo (a wide app window too) a rendition that is not ready takes the await-poll path - the
        // poll claims it for native when it is ready; the live transcode is a web-element stream native cannot play.
        if (!isMobileViewport() && !data.statusUrl && !nativeVideoOn()) {
          liveMode = true;
        } else if (data.transcodeStatus === 'ready') {
          mediaPlayer.src = streamUrl;
        } else {
          awaitingTranscode = true;
          mediaPlayer.style.display = 'none';
          showTranscodeOverlay();
          fetch(streamUrl).catch(function () {}); // trigger the on-demand transcode
          pollTranscodeUntilReady(gen, id);
        }
      } else {
        mediaPlayer.src = streamUrl;
      }
      // v1.406.0 A2: the web element's box shows the tapped thumbnail until its first frame (not while "Preparing this video")
      if (!nativeClaimed && !awaitingTranscode) coverShow(id, data, false);
    }

    setupMediaSession(id, data.channelName, data.title);

    // `handleResumePlayback` itself branches on `liveMode` (only starting the
    // live stream at 0 when there's no meaningful saved position) -- it must
    // run for EVERY load, live or not, so a live-transcode item with real
    // saved progress still resumes (resumeDirectly restarts the live stream at the
    // offset) instead of always restarting at 0; Start over restarts it at 0.
    handleResumePlayback(gen, id);
  }

  // ---- mount / dock / close ----------------------------------------------------

  function mountInSlot(slotEl) {
    if (!host || !slotEl) return;
    // v1.138 QA-C1: while staged fullscreen is live, EVERY mount lands in
    // the stage - including the views' eager expand(playerSlot) reparents
    // (watch/music/podcasts), which the load-seam decisions alone missed:
    // a staged autoplay advance reparented the host OUT of the stage into
    // the incoming slot, black-screening fullscreen until load() re-mounted
    // (two extra reparents of a playing element per advance). Redirecting
    // HERE covers every caller by construction - the "seat that forgot the
    // shared helper" class, closed at the helper.
    if (stagedFullscreen && fsStageEl && slotEl !== fsStageEl) slotEl = fsStageEl;
    var wasPlaying = mediaPlayer && !mediaPlayer.paused;
    if (host.parentNode !== slotEl) {
      slotEl.appendChild(host);
    }
    state = STATE_FULL;
    applyControlsMode(); // re-toggles .ff-mobile AND re-derives native-vs-custom controls for this FULL transition (mobile video -> native; everything else -> custom -- native-controls round)
    hideDock();
    nativeDockMark(false); // v1.401.0: the dock's layout class leaves with the host
    nativeSurfaceSync(); // v1.399.0 (S3a): the picture returns in the slot
    if (wasPlaying && mediaPlayer.paused) mediaPlayer.play().catch(function () {});
    startFrozenSampler(); // v1.362.2 (D5): the dock stopped it; a still-playing expand resumes it (a no-op when the flag is off)
    scheduleCapRefresh(); // (Dean) measure the space below THIS view's player -> --player-cap-h
    if (isDebugLifecycleEnabled()) requestAnimationFrame(function () { recordPlayerStrip('mount'); }); // v1.376.0 (W5)
  }

  // (Dean, all-views cap) Measure the space actually below the in-flow player and
  // write it into `--player-cap-h` on the host, so the CSS width cap is correct in
  // watch/music/podcasts/shows regardless of the chrome above. Guarded by the pure
  // shouldCapPlayerHeight() to the FULL, real-#player-slot, video-ish player only
  // (never docked/fullscreen/audio-expanded/reader). Best-effort layout hint.
  function refreshPlayerHeightCap() {
    try {
      if (!host) return;
      var slot = host.parentNode;
      if (!slot || !shouldCapPlayerHeight({
        isFull: state === STATE_FULL,
        slotId: slot.id,
        slotIsReader: !!(slot.classList && slot.classList.contains('reader-player-slot')),
        audioExpanded: host.classList.contains('audio-expanded'),
        cssFullscreen: host.classList.contains('css-fullscreen'),
      })) return;
      var top = slot.getBoundingClientRect().top;
      var capH = computePlayerCapHeight(window.innerHeight, top, 42); // 40px bar + 2px border reserve
      host.style.setProperty('--player-cap-h', capH + 'px');
    } catch (_) { /* layout hint only; the CSS fallback budget still applies */ }
  }
  var capRefreshPending = false;
  function scheduleCapRefresh() {
    if (capRefreshPending) return;
    capRefreshPending = true;
    requestAnimationFrame(function () { capRefreshPending = false; refreshPlayerHeightCap(); });
  }

  function expand(slotEl) {
    recordLifecycleEvent('player:expand', {}); // v1.362.3 gate r1: a layer restart near an expand is not blamed on a hold
    mountInSlot(slotEl);
    if (currentId && state !== STATE_DOCKED) coverShowNative(); // v1.406.0 A2: expanded before native's first frame: the thumbnail again, never black
  }

  // v1.44.2 (Music "Spotify feel"): mount a FRESH load straight into the
  // shell's #player-dock (the corner mini-player) instead of FULL into a
  // #player-slot -- the dock-targeted twin of mountInSlot(). Used by /music's
  // play->dock flow so tapping a song plays in the mini-player while the album
  // header + tracklist stay on screen (browse-while-playing), rather than the
  // FULL player expanding at the top of the view and pushing the header down.
  // Mounting DIRECTLY here (vs. mountInSlot then dock()) avoids reparenting the
  // media element twice -- an iOS-sensitive op. Mirrors dock()'s reparent tail;
  // it deliberately omits dock()'s resume-toast hide, which never applies
  // to a fresh music load (music decides resume silently -- no "Resumed at"
  // toast; see handleResumePlayback's resumeMode==='music' branch).
  function mountInDock() {
    var dockEl = document.getElementById('player-dock');
    if (!host || !dockEl) return;
    ensureDockChrome(dockEl);
    var wasPlaying = mediaPlayer && !mediaPlayer.paused;
    coverDrop('dock'); // v1.406.0 A2
    if (host.parentNode !== dockEl) dockEl.appendChild(host);
    setDockShown(dockEl, true);
    state = STATE_DOCKED;
    applyControlsMode(); // reverts to the compact custom bar for this DOCKED mount (mirrors dock())
    if (wasPlaying && mediaPlayer.paused) mediaPlayer.play().catch(function () {});
  }

  function ensureDockChrome(dockEl) {
    if (dockChromeReady) return;
    if (!dockEl) return;
    dockCloseBtn = document.createElement('button');
    dockCloseBtn.type = 'button';
    dockCloseBtn.className = 'player-dock-close';
    dockCloseBtn.setAttribute('aria-label', 'Close mini player');
    dockCloseBtn.textContent = '×';
    dockCloseBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      close();
    });
    dockEl.appendChild(dockCloseBtn);
    dockEl.addEventListener('click', function () {
      if (state !== STATE_DOCKED || !currentId) return;
      // v1.38.3: a book-TTS item carries an explicit reader href -- tapping the
      // mini bar returns to THAT reader, not /watch.html?v=<bookId> (which is
      // a video route and would 404 for a book id). v1.44.2: a music track
      // likewise carries readerHref='/music?nowplaying=1' -- `readerHref` is the
      // generic "where does tapping the dock return" href; without it a music
      // track id would hit the video route and 404. v1.103: on /music this is a
      // REAL transition (not a same-URL no-op) because the music view strips
      // ?nowplaying after each expand, so the bar never already shows the target.
      var url = (currentData && typeof currentData.readerHref === 'string' && currentData.readerHref)
        ? currentData.readerHref
        : '/watch.html?v=' + encodeURIComponent(currentId);
      // v1.52 gate C1 (both seats): seed the watch metadata from the
      // player's own in-memory data -- the video adopts instantly on this
      // path, and pre-fix the TEXT below it sat in skeletons for two round
      // trips while the media audibly played. VIDEO watch route only: a
      // readerHref carrier skips the seed - reader/music return to their own
      // surfaces, and (v1.197) a TV episode's readerHref returns to
      // /watch.html?tv=, whose initTvWatch fetches its own detail and never
      // consumes the watch seed.
      if (!(currentData && currentData.readerHref) && currentData
        && window.FileTube && typeof window.FileTube.stashWatchSeed === 'function') {
        window.FileTube.stashWatchSeed(Object.assign({}, currentData, { id: currentId }));
      }
      // v1.362.4: a video's return from the mini player on a phone: this page dims, the watch page fades in.
      if (!(currentData && currentData.readerHref) && minimizeFadeEnabled() && isMobileFormFactor() && matchMediaBool('(max-width: 768px)') === true) {
        var root = document.getElementById('view-root');
        if (root && root.getAttribute('data-view') !== 'watch' && !root.contains(host)) {
          markViewArrival(root); // first: it ends any earlier fade (gate r1: a second tap un-dimmed the page)
          root.classList.add('is-view-leaving');
        }
      }
      if (window.FileTube && typeof window.FileTube.navigate === 'function') window.FileTube.navigate(url);
      else window.location.href = url;
    });
    dockChromeReady = true;
  }

  function hideDock() {
    setDockShown(document.getElementById('player-dock'), false);
  }

  // v1.376.0 (W4, ruling R4): the ONE writer of whether the mini player shows. Every show (dock(),
  // mountInDock()) and every exit (hideDock(): close(), an expand back into a slot, which is also how a
  // navigation to the watch page and the fullscreen stage take the host) goes through here, so the root
  // signal can never disagree with the dock's own [hidden]. The signal is DATA for other fixed surfaces
  // that must not cover the dock (style.css: the phone's handoff card sits beside it at its height, v1.377.0;
  // the narrow remote pill stacks above it): html.has-player-dock while it shows, and --player-dock-h, the dock's rendered
  // height, kept current by a ResizeObserver (the dock's height follows the item's aspect ratio and
  // audio mode). Hidden: the class and the value are removed and the observer is let go.
  function setDockShown(dockEl, shown) {
    if (!dockEl) return;
    dockEl.hidden = !shown;
    var root = document.documentElement;
    if (!root) return;
    root.classList.toggle(DOCK_SHOWN_CLASS, !!shown);
    if (shown) {
      measureDockHeight(dockEl);
      if (!dockSizeObserver && typeof ResizeObserver !== 'undefined') {
        dockSizeObserver = new ResizeObserver(function () { measureDockHeight(dockEl); });
        dockSizeObserver.observe(dockEl);
      }
    } else {
      if (dockSizeObserver) { dockSizeObserver.disconnect(); dockSizeObserver = null; }
      root.style.removeProperty(DOCK_HEIGHT_PROP);
    }
  }
  function measureDockHeight(dockEl) {
    var root = document.documentElement;
    if (!root || dockEl.hidden) return;
    var h = 0;
    try { h = dockEl.getBoundingClientRect().height || 0; } catch (_) { h = 0; }
    root.style.setProperty(DOCK_HEIGHT_PROP, Math.ceil(h) + 'px');
  }

  function dock() {
    // v1.138: while staged fullscreen is live, the router's view-change dock
    // must not yank the host out of the fullscreen stage (reparenting =
    // force-exit, the exact bug this wave fixes). The fullscreenchange exit
    // handler places the host when fullscreen genuinely ends.
    if (stagedFullscreen) return;
    if (!host || !mediaPlayer || !currentId || state === STATE_CLOSED || state === STATE_DOCKED) return;
    recordLifecycleEvent('player:dock', {}); // v1.362.3 gate r1 (see expand)
    coverDrop('dock'); // v1.406.0 A2: the docked mini player shows its own thumbnail (the poster / native-audio dockArt)
    var dockEl = document.getElementById('player-dock');
    if (!dockEl) return;
    ensureDockChrome(dockEl);
    var wasPlaying = !mediaPlayer.paused;
    resetTransientPlaybackUi();
    // UI pass sweep S3 (D8.2): the resume toast is a FULL-player affordance - docking hides
    // it (the load already resumed, so nothing else to do for it).
    hideResumeToast();
    // v1.363 (R3, the v1.24.5 rule): a prompt still up when the host docks is dismissed and the
    // video resumes, as if it had been decided after docking (the mini-player never prompts).
    if (resolveDockTransitionResumeAction({ resumeOverlayVisible: resumePromptVisible() }) === 'dismiss-and-auto-resume') {
      hideResumePrompt();
      resumeDirectly(savedProgress);
    }
    exitAudioExpand(); // FR-1 (T1, v1.22.2, AC5): never dock a fixed-overlay expanded wrapper
    // v1.41.11: chapters are hidden entirely while docked (style.css
    // `#player-dock #chapters-btn/.chapters-menu`) -- close the menu here so
    // the button's aria-expanded never claims an open menu that CSS has
    // hidden, and so expanding back to FULL doesn't resurrect a stale popup.
    // (closeChaptersMenu lives in wireChrome's closure; these are its exact
    // two statements against the module-level element refs.)
    if (chaptersMenu) chaptersMenu.hidden = true;
    if (chaptersBtn) chaptersBtn.setAttribute('aria-expanded', 'false');
    // v1.50.3 gate W1: the speed picker gets the same treatment -- a Back-
    // button dock (popstate, no click, so no outside-close) left it
    // invisibly open under `#player-dock .chapters-menu { display:none }`
    // and resurrected it stale on re-expand.
    if (speedMenu) speedMenu.hidden = true;
    if (speedBtn) speedBtn.setAttribute('aria-expanded', 'false');
    // v1.112: same for the settings cog -- a Back-button dock must not leave it
    // invisibly open to resurrect stale on re-expand (closeSettingsMenu's exact
    // two statements against the module-level refs).
    if (settingsMenu) settingsMenu.hidden = true;
    if (settingsBtn) settingsBtn.setAttribute('aria-expanded', 'false');
    // v1.90: closeSpeedSheet lives in wireHostListeners' closure (out of reach
    // here at module scope), so remove any open mobile speed sheet by its
    // body-level class -- same "no stale popup survives a Back-button dock" aim.
    var openSpeedSheetEl = document.querySelector('.speed-sheet-backdrop');
    if (openSpeedSheetEl && openSpeedSheetEl.parentNode) openSpeedSheetEl.parentNode.removeChild(openSpeedSheetEl);
    if (host.parentNode !== dockEl) dockEl.appendChild(host);
    setDockShown(dockEl, true);
    state = STATE_DOCKED;
    nativeDockMark(true); // v1.401.0: the bar-and-strip layout before any box is read (the sync below, the fly-in's pose)
    applyControlsMode(); // re-toggles .ff-mobile for this DOCKED transition and reverts to the custom bar (native controls are FULL-only -- native-controls round)
    nativeSurfaceSync(); // v1.399.0 (S3a): the dock shows no picture (visible: false; the sound plays on, the thumbnail shows); v1.401.0: a live picture above under nativeVideoDock (minimizeToDock holds every sync until the fly-in pose is set, R2)
    if (wasPlaying && mediaPlayer.paused) mediaPlayer.play().catch(function () {});
  }

  function close() {
    // v1.339 R1 (T-C3): the closing item's final position, FIRST (see saveOutgoingPosition).
    // Marked 'paused' like the pause save it replaces: a closed player is not playing.
    saveOutgoingPosition({ presenceState: 'paused' });
    nativeAudioRelease(); // v1.397.0: closing the player ends native playback (audio.stop) and hands the element back
    clearSleepTimer(); endSleepFade(); // v1.417.0
    coverDrop('close'); // v1.406.0 A2
    placeFloor = null; // v1.382.0: the floor ends with the player (after its last save, which it still guarded)
    // v1.138 gate S1 (both seats, defensive - no reachable trigger was
    // constructed): a close while staged must not leave the browser
    // fullscreen on an emptied black stage with the flag stuck true.
    if (stagedFullscreen) {
      stagedFullscreen = false;
      try {
        if (document.fullscreenElement === fsStageEl && document.exitFullscreen) {
          var xp = document.exitFullscreen();
          if (xp && xp.catch) xp.catch(function () {});
        }
      } catch (_) { /* best-effort only */ }
    }
    loadGeneration++; // invalidate any in-flight poll/resume-check
    setAutoStartRefused(false); // v1.334: nothing left to tap-to-play
    setTrackNav(null); // v1.39.0: drop the lock-screen prev/next chapter handlers
    if (progressInterval) { clearInterval(progressInterval); progressInterval = null; }
    if (transcodePollTimer) { clearTimeout(transcodePollTimer); transcodePollTimer = null; }
    // F7 (two-reviewer NIT): cancel a still-pending audio-status repoll too, mirroring the two timers just above
    if (audioStatusRepollTimer) { clearTimeout(audioStatusRepollTimer); audioStatusRepollTimer = null; }
    resetTransientPlaybackUi();
    // FR-2 (T2, v1.21.0): explicitly cancel the rAF fill loop + art-glyph
    // timer here too (docs/RELIABILITY.md) -- defense-in-depth alongside the
    // 'pause' listener's own stopFillLoop() call, which mediaPlayer.pause()
    // below already triggers.
    stopFillLoop();
    if (artGlyphTimer) { clearTimeout(artGlyphTimer); artGlyphTimer = null; }
    // v1.21 FIX B (post-post-gate correction): see the identical call/
    // comment in teardownMediaState() above -- cancel any pending debounced
    // art single-tap toggle so it can never fire on the (about to be
    // detached) persistent element after close().
    cancelPendingArtTap();
    // v1.50 gate (QA WARNING), UI pass S3: hide the resume toast here, exactly as dock()
    // does on its own transition. Without this, a close() while it shows (Delete / Move /
    // relocate all call close() from outside the player chrome) leaves it up on the
    // DETACHED host - and the S shortcut listener keys its visibility off exactly that, so
    // a bare s anywhere on the page would keep firing at a torn-down player.
    hideResumeToast();
    hideResumePrompt(); // v1.363: a close() while the prompt is up must not leave it (and its R / S keys) on the detached host
    exitAudioExpand(); // FR-1 (T1, v1.22.2, AC5): never leave a closed player's host expanded for a future re-open
    // v1.311.2 gate W1 (adversary, measured): the video twin of the line above. A
    // close() from faux fullscreen (watch.js closes a carried-immersive preload
    // whose detail fetch failed) used to strand only the class; with the real
    // body lock it would strand a PINNED body (no scroll, no header/nav) until
    // the next load. No restoreScroll: close is never the user's fullscreen exit.
    setCssFullscreen(false);
    // FIX D (player-hardening round, hygiene): clear the native-controls
    // marker + attribute here too, mirroring teardownMediaState()'s identical
    // clear above -- benign today (the next load()'s teardownMediaState()
    // already clears both before re-mount, and dock() early-returns from
    // CLOSED) but leaves nothing stale on the detached host.
    if (mediaPlayer) mediaPlayer.removeAttribute('controls');
    if (host) host.classList.remove('native-controls');
    // Feature A/B (v1.26.1) hygiene, mirroring FIX D just above: benign today
    // (the next load()'s teardownMediaState() already clears both before
    // re-mount, since close() always resets `currentId` to null, forcing a
    // genuine non-adopt load next time) but leaves nothing stale on the
    // detached host.
    applyMediaAspect(null, null);
    setCaptionsOn(false);
    hideCaptionOverlay();
    nativeCueList = null; // v1.399.0 (S7): the next item parses its own
    // v1.406.1: nativeAudioRelease() above already handed the element back (native stopped with audio.stop), so an element that
    // holds nothing is left alone - a pause() on a NETWORK_EMPTY element is not a no-op (it runs the resource selection algorithm,
    // HTML spec); the same media-element work the switch no longer does
    if (mediaPlayer && mediaElementHoldsMedia(mediaPlayer)) {
      try {
        // F5 (two-reviewer gate, structural consistency, v1.27.1
        // post-release): routed through `pauseSuppressingHandoff` (not a
        // bare `mediaPlayer.pause()`) -- see `teardownMediaState`'s
        // identical comment above for why.
        pauseSuppressingHandoff(mediaPlayer);
        mediaPlayer.removeAttribute('src');
        mediaPlayer.load();
      } catch (_) { /* best-effort only */ }
    }
    // v1.27.0 (background-audio-for-video, EXPERIMENTAL): mirrors
    // teardownMediaState()'s identical reset -- reset the state machine and
    // stop+detach the hidden audio element here too, so a CLOSE (the dock's
    // [x]) can never leave it playing.
    bgAudioState = nextBackgroundAudioState(bgAudioState, 'TEARDOWN', {});
    bgAudioGesturePrimed = false;
    bgAudioSettingCached = false;
    bgAudioStatusKnown = null;
    prePauseCandidateAt = 0; // v1.27.2: mirrors teardownMediaState -- no candidate survives a CLOSE
    // v1.41.12 (QA gate): same defense-in-depth convention as its siblings
    // above -- a chapter loop never survives a CLOSE either (teardown on the
    // next load would clear it anyway, but that safety is indirect).
    chapterLoop = null;
    if (chapterNowEl) chapterNowEl.classList.remove('chapter-looping');
    pendingAutoplayNextOnForeground = false; // F2: never let a deferred advance survive a CLOSE either
    stopBgKeepAlive(); // v1.161.3: a CLOSE can never leave the keep-alive playing either (all 4 teardown sites)
    if (bgAudioEl) {
      if (mediaElementHoldsMedia(bgAudioEl)) { // v1.406.1: an empty sidecar (under native it holds no src) is not reset
        try { bgAudioEl.pause(); bgAudioEl.removeAttribute('src'); bgAudioEl.load(); } catch (_) { /* best-effort only */ }
      }
    }
    setPlaybackState('none');
    hideDock();
    if (host && host.parentNode) host.parentNode.removeChild(host); // fully detach -- not merely hidden
    state = STATE_CLOSED;
    currentId = null;
    currentData = null;
    awaitingTranscode = false;
    liveMode = false;
  }

  // v1.389.0 (D3): enter the faux fullscreen for a video loaded while the phone is already sideways - the same
  // CSS-only surface the rotate path enters (setCssFullscreen, no user gesture needed). Called at the end of
  // every real load and again when the mobileCustomPlayer setting resolves (the custom-vs-native verdict is not
  // known on a cold page until then).
  function trySidewaysFullscreen() {
    if (!sidewaysFsPending) return;
    var isVideo = !!(currentData && currentData.type !== 'audio');
    var verdict = sidewaysFullscreenDecision({
      pending: sidewaysFsPending,
      full: state === STATE_FULL && !!host,
      video: isVideo,
      mobile: isMobileFormFactor(),
      custom: !inNativeControlsMode(),
      landscape: matchMediaBool('(orientation: landscape)') === true,
      fauxOn: !!(host && host.classList.contains('css-fullscreen')),
      feedHost: rotateIgnoredForHost(host && host.parentElement && host.parentElement.classList),
    });
    if (verdict === 'wait') return;
    sidewaysFsPending = false;
    if (verdict === 'enter') setCssFullscreen(true);
  }

  // The main entry point watch.js calls on every view init(). See the
  // top-of-file API doc for the adopt/no-restart contract.
  // v1.130 immersive carry-on-advance: after `setupForMedia` (the new item's
  // type is known), reconcile a carried immersive state onto the NEW item's
  // own surface -- faux CSS fullscreen for video, the expanded now-playing
  // view for audio (Dean ruling 2: cross-kind advances stay immersive on the
  // destination's surface). Re-calling a setter whose class is already on is
  // a harmless toggle no-op whose `revealControlsAndReArm()` re-arms the
  // v1.119 auto-hide cycle for the new item. No carry (the overwhelmingly
  // common case) -> pure no-op, every non-continuation load byte-identical.
  function applyCarriedImmersive() {
    var target = resolveImmersiveCarryTarget(loadImmersiveCarry, currentData && currentData.type);
    if (!target) return;
    if (target === 'video-fs') {
      exitAudioExpand(); // an audio->video carry swaps surfaces; no-op otherwise
      // v1.141: STAGED (desktop native) fullscreen IS the video immersion -
      // the stage keeps real fullscreen across the advance by itself, and
      // the faux class is the MOBILE surface. Stamping faux here (reachable
      // once desktop audio-expanded rides fullscreen: expanded+staged ->
      // video advance carries 'audio') would strand the page in faux after
      // the native exit - the staged-exit listener knows nothing of the
      // class. Degraded desktop expand (refused fullscreen) still takes the
      // faux carry, exactly the pre-v1.141 in-window behavior.
      if (!inNativeFullscreen()) {
        setCssFullscreen(true);
        // Gate S1 (v1.130 fix round): a carried on->on "entry" never re-captures
        // the scroll keeper (teardown nulls it unconditionally; the on->on call
        // above is a no-transition for resolveCssFsScrollPlan) - seed the NEW
        // page's natural top so the eventual manual exit restores 0 instead of
        // restoring nothing (iOS drift under the overlay otherwise survives the
        // exit - the v1.67.5 mechanism).
        if (cssFsSavedScrollY === null) cssFsSavedScrollY = 0;
      }
    } else {
      setCssFullscreen(false); // a video->audio carry swaps surfaces; no-op otherwise (no restoreScroll: we stay immersive)
      // Gate W1 + W1-bis (v1.130 fix rounds 1+2): the expanded overlay's CSS
      // is the COMPOUND `#player-wrapper.audio-mode.audio-expanded`
      // (style.css), and setupForMedia adds `.audio-mode` ONLY when art
      // resolves - an ARTLESS audio item (hasThumbnail false) has no expanded
      // surface at all. `.audio-expanded` alone freezes/blacks the page body
      // (`body.ft-audio-expanded`) with NO overlay and no touch escape on iOS
      // (the #fs-btn routes to native-fullscreen without audio-mode). This
      // ONE call binds BOTH axes (the reveal-once two-axes class): surface
      // exists -> expand; artless -> DROP, which also clears an
      // `.audio-expanded` the teardown PRESERVED from the outgoing item
      // (audio->artless-audio would otherwise keep it forever - W1-bis).
      // Either way the artless case degrades to the plain pre-wave page.
      setAudioExpanded(!!(host && host.classList.contains('audio-mode')));
    }
  }

  function load(id, data, opts) {
    var options = opts || {};
    if (!ensureHost()) return false;
    var adopt = isAdoptLoad(currentId, id, state);
    // v1.398.0 (S1): the watch page re-opening a Listen row native plays is a fresh WEB load, not an adopt (the element is the
    // src-less proxy); the proxy's position and paused state ride into the resume below (handBack).
    var nativeApiNow = nativeAudioApi();
    // the kind of the Item native plays for OUR load, remembered at the claim (gate r2 adversary A-r2-W1: the live snapshot's
    // queue is empty after native lost its queue, so a snapshot read would refuse the hand-back exactly then)
    var ownedKind = (nativeApiNow && typeof nativeApiNow.ownedKind === 'function') ? nativeApiNow.ownedKind() : null;
    var ownedSurface = !!(nativeApiNow && typeof nativeApiNow.surfaceOwned === 'function' && nativeApiNow.surfaceOwned());
    var handBack = isNativeHandBackLoad(adopt, !!(nativeApiNow && typeof nativeApiNow.owns === 'function' && nativeApiNow.owns(id)), data, ownedKind, ownedSurface);
    if (handBack) adopt = false;
    // v1.399.0: the watch page's bare early load of THIS id was deferred under nativeVideo (setupForMedia: no src, no claim, the
    // descriptor had no type, title or projection yet); its full-data load is the real load, not an adopt of an empty element
    if (adopt && nativeVideoDeferredId !== null && nativeVideoDeferredId === id && data && typeof data.type === 'string') adopt = false;
    if (adopt) {
      placeFloor = nextPlaceFloor(placeFloor, placeFloorSaveId(id, data), data); // v1.382.0 (gate r1, C1): every load
      // v1.40.0: an adopt reuses the loaded media untouched, but the BROWSE
      // CONTEXT can differ when the same video is re-opened from a different
      // list view (e.g. docked, then clicked again from a shuffled home grid).
      // Refresh just the context so autoplay-at-end walks the list the user is
      // NOW viewing -- matching the on-page prev/next -- never any playback
      // state (that's why adopt exists). Any string (incl. '') reflects the
      // current navigation: a context-less re-open clears it to the folder
      // fallback. Skipped only when data carries no browseCtx field at all.
      if (data && typeof data.browseCtx === 'string' && currentData) currentData.browseCtx = data.browseCtx;
      // v1.352 L1: a `&t=` link to the video already playing seeks it (once per value: the watch page's
      // own follow-up loads carry the same startAt and must not jump back).
      if (data && typeof data.startAt === 'number' && data.startAt !== appliedStartAt) {
        appliedStartAt = data.startAt;
        var adoptStart = resolveExplicitStart(data.startAt, mediaPlayer ? mediaPlayer.duration : NaN);
        if (adoptStart !== null && mediaPlayer) {
          if (liveMode) startLiveStream(adoptStart, !mediaPlayer.paused);
          else mediaPlayer.currentTime = adoptStart;
        }
      }
      // v1.253: the same carried-field refresh for the surface-flavor fields
      // (readerHref/resumeMode) - see applyAdoptFlavor's header. Without it the
      // mini-bar's return target stayed with the PREVIOUS surface across a
      // same-id Listen<->Watch switch.
      applyAdoptFlavor(currentData, data);
      // Gate r1 (adversary W4): the lock screen reads the adopted presentation too (its
      // foreground re-assert reuses the artist this call records).
      if (currentData) setupMediaSession(currentId, currentData.channelName, currentData.title);
      // Gate S2 (v1.130 fix round): an adopt returns before the capture below,
      // so an armed immersive carry would otherwise survive it and wrongly
      // apply to a LATER unrelated load. Consume it here too - an adopt never
      // tears down, so whatever immersive state is live simply stays live.
      immersiveCarryPending = false;
      // v1.44.2: a re-tap of the SAME track from /music's play->dock flow docks
      // (adopt = reparent only, no restart) rather than expanding FULL.
      // v1.138: an adopt while staged stays in the stage (expand into it is a
      // reparent no-op - the host is already there; reparenting to a view
      // slot would force-exit fullscreen).
      var adoptTarget = resolveLoadMountTarget(stagedFullscreen, !!options.dock);
      if (adoptTarget === 'stage') expand(fsStageEl);
      else if (adoptTarget === 'dock') dock();
      else expand(options.slot);
      return true;
    }
    // Bug-fix (v1.17.0 two-reviewer gate, FR-4b leak): capture+reset the
    // autoplay-advance flag HERE, at the earliest point of every genuine
    // NEW load -- before teardownMediaState()/setupForMedia() do anything
    // else -- so the global can never survive past the start of the very
    // next load, no matter what happens (transcode pending/failed, the user
    // navigating away) during THIS load's own resume decision.
    var capturedAutoplayAdvance = captureAutoplayAdvanceForLoad(autoplayAdvancePending);
    loadAutoplayAdvance = capturedAutoplayAdvance.value;
    autoplayAdvancePending = capturedAutoplayAdvance.nextPending;
    // v1.130 immersive carry-on-advance: same capture-at-load-start shape as
    // the autoplay flag above (arm cleared unconditionally, value snapshotted
    // per-load). A DOCK destination never carries -- a docked mini-player has
    // no immersive surface, so a preserved overlay there would be a stuck
    // fixed layer -- the arm is still consumed, the value dropped.
    var capturedImmersiveCarry = captureImmersiveCarryForLoad(immersiveCarryPending, currentImmersiveKind());
    loadImmersiveCarry = options.dock ? null : capturedImmersiveCarry.value;
    immersiveCarryPending = capturedImmersiveCarry.nextPending;
    loadBaseHandoff = resolveBaseHandoff(currentId, id, mediaPlayer ? mediaPlayer.currentTime : null, mediaPlayer ? mediaPlayer.paused : true, liveMode);
    if (handBack && mediaPlayer) loadBaseHandoff = nativeHandBackCarry(mediaPlayer.currentTime, mediaPlayer.paused); // v1.398.0 (S1): read from the proxy, before the teardown hands the element back
    loadStartAt = (data && typeof data.startAt === 'number') ? data.startAt : null;
    appliedStartAt = loadStartAt;
    nativeAudioBeginLoad(); // v1.397.0: the teardown's pause / saves below never post to native (claim or a web load ends the window)
    teardownMediaState({ preserveImmersive: loadImmersiveCarry });
    // v1.382.0 (gate r1, C1): AFTER the teardown - its outgoing save of the previous item is still guarded by that item's floor
    placeFloor = nextPlaceFloor(placeFloor, placeFloorSaveId(id, data), data);
    currentId = id;
    currentData = data || {};
    if (sleepTimer && sleepTimer.scope !== sleepScope()) clearSleepTimer(); // v1.417.0: another book, or no book
    // v1.44.2: `dock:true` mounts straight into the corner mini-player (the
    // /music play->dock flow); otherwise FULL into the given #player-slot.
    // v1.138: while staged fullscreen is live the mount target is the STAGE
    // (staged wins over dock - the pure table documents it), which is what
    // lets an advance play its next item without ever exiting fullscreen.
    var mountTarget = resolveLoadMountTarget(stagedFullscreen, !!options.dock);
    if (mountTarget === 'stage') mountInSlot(fsStageEl);
    else if (mountTarget === 'dock') mountInDock();
    else mountInSlot(options.slot);
    sidewaysFsPending = true; // v1.389.0 (D3/D4): this video's one shot at the sideways fullscreen (a docked mount is 'skip': not FULL)
    setupForMedia(id, currentData);
    applyCarriedImmersive();
    trySidewaysFullscreen();
    return true;
  }

  var api = {
    load: load,
    expand: expand,
    dock: dock,
    close: close,
    setTrackNav: setTrackNav, // v1.39.0: register/clear lock-screen prev/next (book chapters)
    getState: function () { return state; },
    // v1.348 Listen Control: the transport a remote controller drives. Each is a thin wrapper over
    // the SAME internal the lock screen / control bar uses (one behavior, two callers).
    play: function () { return playActiveMedia(); },
    pause: function () { pauseActiveMedia(); },
    togglePlay: function () { togglePlayPause('other'); },
    // v1.381.0 (D8): the Feed card's own gesture layer (it sits over the picture, so the card can still be swiped) drives the
    // SAME picture machinery the watch page's touches do: a tap is the picture tap (play / pause + the centred glyph, the
    // "No glyph on picture taps" switch respected), a press and hold is engageHold / releaseHold (2x while held, the speed
    // badge, FULL + playing only), with the same thresholds. No lock-by-drag here: a drag in the Feed is a swipe.
    pictureTap: function () { toggleArtPlayPause('feed-tap'); },
    holdStart: function () { engageHold(); return holdActive; },
    holdEnd: function () { if (!holdActive) return; holdGestureLive = false; releaseHold(); },
    gestureTimings: function () { return { holdMs: HOLD_MS, moveTol: MOVE_TOL, doubleTapMs: DOUBLE_TAP_MS }; }, // v1.382.0: + the watch page's double-tap window (the Feed's double-tap like)
    next: function () { manualTrackStep('next'); },
    prev: function () { manualTrackStep('prev'); },
    // v1.417.0 the listening bar: the speed through the ONE place a rate is applied (label, default, stored), and the sleep timer
    setRate: function (rate) { if (typeof rate === 'number' && rate >= 0.25 && rate <= 4) applyPlaybackRate(rate); },
    getRate: function () { return (mediaPlayer && mediaPlayer.defaultPlaybackRate) || 1; },
    setSleepTimer: setSleepTimer,
    // v1.418.0: the same item goes on in another file, from `startSec` of it (a chapter's next part, or the finished chapter).
    // play: false = put it on without starting it. False when the item is no longer the one loaded.
    continueWith: function (id, src, startSec, play) {
      if (!mediaPlayer || !currentData || currentId !== id) return false;
      currentData.streamSrc = src;
      if (startSec > 0) {
        mediaPlayer.addEventListener('loadedmetadata', function () {
          if (currentId === id && currentData.streamSrc === src) mediaPlayer.currentTime = startSec;
        }, { once: true });
      }
      mediaPlayer.src = src;
      mediaPlayer.load();
      if (play !== false) mediaPlayer.play().catch(function () {});
      return true;
    },
    // The chain of parts began or ended a wait, or play / pause was pressed during one.
    transportChanged: function () { var wait = sourceTransport(null); if (wait !== null) setPlaybackState(wait ? 'playing' : 'paused'); updatePlayPauseUI(); },
    getSource: function () { return (currentId && currentData && currentData.streamSrc) || null; },
    getSleepTimer: function () { return sleepTimer ? sleepTimer.choice : 'off'; },
    seek: function (sec) { if (typeof sec === 'number' && isFinite(sec) && sec >= 0) seekActiveMedia(sec, false); },
    // v1.353: a phone sets this PC's player volume. The SAME rule as the volume slider's input and the
    // ArrowUp/Down step (raising off 0 un-mutes); the slider fill, the mute icon and the stored
    // ft-volume / ft-muted all ride the existing 'volumechange' listener. Before the first load there is
    // no element yet: the level is stored, and the first load applies it (initVolume).
    setVolume: function (level) {
      if (typeof level !== 'number') return false;
      var v = clampVolume(level);
      if (v === null) return false;
      v = Math.round(v * 100) / 100;
      if (!mediaPlayer) { persistVolume(v, v > 0 ? false : loadStoredMuted()); return true; }
      if (!volumeSettable) return false;
      mediaPlayer.volume = v;
      if (v > 0 && mediaPlayer.muted) mediaPlayer.muted = false;
      return true;
    },
    // v1.348: what a remote controller mirrors - the loaded id, the live position and the prev/next reach.
    getRemoteSnapshot: function () {
      var el = activeMediaElement();
      var dur = el && isFinite(el.duration) ? el.duration : 0;
      return {
        id: currentId || null,
        position: el ? Math.max(0, currentAbsTime() || 0) : 0,
        duration: dur,
        playing: sourceTransport(null) === true || !!(el && !el.paused && !el.ended),
        hasPrev: !!(trackNavHandlers && typeof trackNavHandlers.onPrev === 'function'),
        hasNext: !!(trackNavHandlers && typeof trackNavHandlers.onNext === 'function'),
        // v1.353: the player volume (the element's, or the stored preference before the first load); null
        // where a page cannot set it (iOS, the volumeIsSettable probe): a phone then offers no volume bar
        volume: mediaPlayer ? (volumeSettable ? mediaPlayer.volume : null) : (function () { var sv = loadStoredVolume(); return sv === null ? 1 : sv; })(),
        muted: mediaPlayer ? !!mediaPlayer.muted : loadStoredMuted()
      };
    },
    // v1.334: iOS refused this load's auto-start (no user gesture: a notification's page) and it has not
    // played since - the skin shows its "Tap to play" cue while this is true (skin-surface.js)
    autoStartRefused: function () { return autoStartRefused; },
    // v1.110 (Dean, share-at-current-time): the live playback position in seconds
    // for the loaded item, or null when there's nothing to share a timestamp for.
    // NON-live only -- a live-transcode offset is not a shareable VOD `?t=` (watch.js
    // hides the "share at current time" option when this is null).
    getCurrentTime: function () {
      if (!currentId || !mediaPlayer || liveMode) return null;
      var t = mediaPlayer.currentTime;
      return (typeof t === 'number' && isFinite(t)) ? t : null;
    },
    isLoopEnabled: isLoopEnabled, // FR-7 (TF, v1.22.0) -- watch.js's setupLoopToggle reads/writes through these
    setLoop: setLoop,
    // v1.52 instant watch: the late-detail seam. A seeded pre-load starts
    // the real media two round trips early from LIST data, which carries
    // everything EXCEPT the server-resolved chapters (manual > embedded >
    // description precedence lives in server.js resolveItemChapters).
    // Hydration hands them in here; a genuine (non-preloaded) load never
    // needs this (its load data already carried them). Id-guarded so a
    // stale hydration for a since-navigated-away video can never write
    // chapters onto the wrong media -- and it must NEVER touch src/
    // currentTime (that is the whole point of not re-calling load()).
    applyLateDetail: function (id, data) {
      if (!id || id !== currentId || !data) return false;
      if (Array.isArray(data.chapters)) applyChaptersForMedia(data);
      // v1.406.0 gate r1 (qa W1): a card's seed (a home row, the Modern grid, the last-known home) carries only what the player
      // needs to START - the detail record fills every field the seed lacked (filePath for autoplay's folder walk, storyboard for
      // the seek previews, size, tags...), never one the seed already decided (the stream decision, the browse context).
      if (currentData && typeof data === 'object') {
        for (var k in data) {
          if (!Object.prototype.hasOwnProperty.call(data, k) || k === 'chapters' || k === 'chaptersManual') continue;
          if (currentData[k] === undefined) currentData[k] = data[k];
        }
      }
      return true;
    },
    // v1.104: the /music expanded now-playing panel is re-init'd fresh on a
    // dock-tap expand and has lost its own record of the playing track. Expose
    // the LIVE player's display metadata (read-only) so it can re-seed the panel
    // (title/artist/album) and rebuild its up-next from the stored browseCtx.
    // `isMusic` gates the panel (a video/book on the shared host must not show
    // it). Returns null when nothing is loaded.
    getCurrentMeta: function () {
      if (!currentId || !currentData) return null;
      return {
        id: currentId,
        title: currentData.title || '',
        artist: currentData.channelName || '',
        album: currentData.album || '',
        albumKey: currentData.albumKey || '',
        // v1.317 (M1): the music view's channel folder for "Go to channel" - carried like
        // albumKey so a dock-return re-init re-seeds it (loadTrack sets it; '' = no channel).
        channelFolder: (typeof currentData.channelFolder === 'string') ? currentData.channelFolder : '',
        browseCtx: (typeof currentData.browseCtx === 'string') ? currentData.browseCtx : '',
        // v1.105: `resumeMode` + `subId` let the PODCASTS view re-seed its own
        // now-playing panel after a dock-tap re-init (mirrors music's isMusic path;
        // podcasts key off resumeMode==='podcast' + the show id in subId).
        resumeMode: currentData.resumeMode || '',
        subId: currentData.subId || '',
        isMusic: currentData.resumeMode === 'music',
      };
    },
  };
  Object.defineProperty(api, 'currentId', {
    enumerable: true,
    get: function () { return currentId; },
  });
  // v1.317 (Dean, T1): the views reach the one Theatre-button writer through
  // the player api (player.js ships on every shell that carries the control
  // bar, so a soft-nav'd view never depends on a script its shell lacks).
  api.ensureTheaterButton = function () { return ensureTheaterButton(document); };

  window.FileTube = window.FileTube || {};
  window.FileTube.player = api;
  // v1.406.0 M (plan 2026-11-08-smoothness): the smoothness marks - one line per moment ('perf:<name>') in the SAME lifecycle log
  // (recorded only while Settings > Troubleshooting > "Player and timing log" is on; exported with its one button). Each line
  // carries the time since the page's navigation start and since the last tap (`tap` starts a hop), so a device export reads
  // as tap -> swap -> seed paint -> cover -> picture ready, or launch -> first card -> host.ready.
  var perfTapAt = null;
  function perfMark(name, detail) {
    var now = 0;
    try { now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now(); } catch (_) { now = Date.now(); }
    if (name === 'tap') perfTapAt = now;
    var since = perfTapAt === null ? '' : ' tap+' + Math.round(now - perfTapAt) + 'ms';
    recordLifecycleEvent('perf:' + String(name).slice(0, 40), { detail: (detail ? String(detail).slice(0, 160) + ' ' : '') + 't=' + Math.round(now) + 'ms' + since });
  }
  window.FileTube.perfMark = perfMark;
  // v1.92: share the pure storyboard geometry with the grid card preview
  // (main.js) - one source of truth, no duplicated sprite math.
  window.FileTube.storyboard = { frameForTime: storyboardFrameForTime, tile: storyboardTile };
})();
