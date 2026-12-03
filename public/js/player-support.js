'use strict';
// v1.413.0 (plan docs/exec-plans/completed/2026-12-02-offline-view.md D5): the small shared module of pure helpers public/js/player.js
// reads as GLOBALS while it plays music and podcasts: formatDuration (the time labels), clampPositionState (the lock screen's
// position) and resolveAudioArtUrl (the fallback art). They were defined in common.js (1 MB, boot fetches, prefs sync); the offline
// page loads THIS file instead, with no common.js and no shim. Every shell that loads common.js loads this first (plain script,
// classic globals), so the online pages see the same three globals as before. Pure: no DOM, no fetch, no storage. The other names
// player.js takes from common.js (fetchCurrentUser, showToast: behind a typeof guard; deriveOrderedIds, computeNeighbors,
// parentFolder, decodeListContext, buildContextListUrl: the video autoplay-advance; withShareStartTime, shareExternalUrl: the chapter
// share row) are never reached on a music or podcast load, and test/unit/offline-page.test.js boots the real player.js with only
// this file (no common.js) and fails on any script error, and test/unit/player-support-census.test.js holds the load order on every shell.

// Format duration from seconds to MM:SS or HH:MM:SS
function formatDuration(seconds) {
  if (!seconds || isNaN(seconds) || seconds <= 0) return '0:00';
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);
  
  let result = '';
  if (hrs > 0) {
    result += hrs + ':' + (mins < 10 ? '0' : '');
  }
  result += mins + ':' + (secs < 10 ? '0' : '') + secs;
  return result;
}

// Validate/clamp inputs for MediaSession.setPositionState, which THROWS on bad
// values (non-finite or <= 0 duration, position > duration, etc.). Returns a safe
// { duration, position, playbackRate } - or null when it can't be represented
// (e.g. a live/streaming source with unknown duration) so callers skip the call
// entirely rather than throw. Pure.
function clampPositionState(duration, position, playbackRate) {
  if (!Number.isFinite(duration) || duration <= 0) return null;
  let pos = Number(position);
  if (!Number.isFinite(pos) || pos < 0) pos = 0;
  if (pos > duration) pos = duration;
  let rate = Number(playbackRate);
  if (!Number.isFinite(rate) || rate <= 0) rate = 1;
  return { duration, position: pos, playbackRate: rate };
}

// ---- Audio thumbnail-as-background art (resolveAudioArtUrl) ---------------
// See docs/exec-plans/completed/2026-07-05-audio-art-and-related.md ("Feature 1")
// for the full feasibility finding/design. Resolve the background-art image
// URL for an audio item, or null when the item would only resolve to the SVG
// placeholder (no real extracted thumbnail). GET /thumbnail/:id (server.js)
// never 404s, but a stretched 160x90 placeholder makes a poor full-bleed
// background, so callers use null to SKIP the art layer (leave it hidden and
// fall back to today's plain poster/black) rather than stretch the
// placeholder. Pure and deterministic; never throws on a missing/null item.
function resolveAudioArtUrl(item) {
  if (!item || !item.id || !item.hasThumbnail) return null;
  return `/thumbnail/${item.id}`;
}

if (typeof module !== 'undefined' && module.exports) module.exports = { formatDuration, clampPositionState, resolveAudioArtUrl };
