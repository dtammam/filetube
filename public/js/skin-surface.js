'use strict';

// Shared mobile-skin ENGINE (v1.246, Dean's podcasts-on-skin wave). The music view (music.js)
// grew a battle-won Click/Cider/Nordic skin surface over v1.227-246 - render + reflect + the
// click-wheel gesture (list cursor + timeline scrub) + transport proxying to the player's
// hidden controls. Podcasts want the SAME surface, but music.js and podcasts.js are separate
// page-scoped scripts, so the reusable engine lives HERE (loaded globally like music-skins.js)
// and each view drives it with its own CONTEXT (art URL, episode/track list, metadata) + HOOKS
// (play index i, dock). This module NEVER touches player.js - it only draws the skin registry's
// chrome and PROXIES clicks/gestures to the EXISTING hidden controls (#pp-btn / #track-prev-btn
// / #track-next-btn / #seek-bar), reflecting the live #media-player. player.js stays BYTE-
// UNCHANGED. v1.250 (F-UNIFY): music.js runs on this engine too now - its in-view copy is
// gone; this file is the ONE skin implementation for music (both surfaces) and podcasts.
//
// The gesture code is a FAITHFUL PORT of music.js's (the v1.233/v1.239 gesture-scar playbook:
// Pointer events not touch, capture taken LAZILY once a spin is confirmed, per-move sign, a
// pointerId filter, a click-suppression flag, dual-arm teardown on up AND cancel).
//
// config (all supplied by the driving view):
//   panel          the DOM element to render the skin into
//   getSkinId()    -> the active skin id (music-skins.js activeSkinId())
//   getCtx()       -> the skin ctx for renderFull (track/art/upNext/playing/pos...)
//   hostCtl(id)    -> a hidden control element by id (document.getElementById; GLOBAL controls)
//   onSelectIndex(i) play list position i (the view's playAt)
//   onDock()       dock the player (the view's dock + re-render)
//   win            the window the panel lives in (a Document-PiP pop-out has its own)
// F-UNIFY capabilities (v1.250, each INERT unless configured - podcasts' existing usage
// is byte-unchanged by default; all are FAITHFUL PORTS of music.js's battle-won blocks):
//   marquee        default ON: overflowing title/artist/album lines scroll (v1.232) -
//                  CSS-driven, inert without overflow; pass marquee:false to disable
//   fastScan       HOLD the rewind/ffwd wheel zone to fast-scan the timeline ~2x
//                  (v1.242; release commits through the seek pipeline)
//   onShuffle()    the [data-skin-shuffle] zone's action (the view's shuffle control)
//   onArtist()     OPTIONAL (v1.317 M1): the artist line's action (music: the artist drill, or
//                  the channel grid for a listen video). Its PRESENCE is what makes the line a
//                  [data-skin-artist] control (ctx.artistTap): without it (podcasts) the line
//                  renders as the plain div - never an inert button. The view may also
//                  VETO it per track with getCtx().artistTap === false (music: a listen
//                  video with no channel folder has nowhere to go, and a listen video in
//                  the pop-out window, which must not navigate the window behind it), and
//                  name the target with getCtx().artistTitle (default "Go to artist").
//   sticker        the v1.238-249 sticker quick-menu (speed/loop/skin) + optional Extras:
//     onSkinChange()  re-render after a skin pick (the view repaints its surfaces)
//     getPlayer()     -> the FileTube player facade for loop get/set
//                        (default: window.FileTube && window.FileTube.player)
//     watchBack       OPTIONAL (v1.252 Listen-mode) - { visible(), onTap() }: page 1 gains a
//                     "Watch" row when visible() (music: the playing item is a listen track);
//                     onTap navigates back to the item's watch page.
//     channel         OPTIONAL (v1.317 M1) - { visible(), onTap() }: page 1 gains a "Go to
//                     channel" row beside Watch when visible() (music: the playing item is a
//                     library-backed track with a channel folder); onTap navigates to the
//                     home grid filtered by that folder. Main-document only, as Watch.
//     chapters        OPTIONAL (v1.363.1) - { visible(), label(), onTap(doc) }: the POP-OUT's way to the
//                     chapter editor (the pop-out has no Extras page, where the main document's entry
//                     lives). Page 1 gains an "Add chapters" / "Edit chapters" row when visible(); the
//                     editor opens in the surface's own document (`doc`), never behind the pop-out.
//     tray            OPTIONAL (v1.257, INJECTED BY THE POP-OUT SHELL only) - { enabled(),
//                     onToggle() }: page 1 gains a "Tray" row on the pop-out surface;
//                     toggling reopens the pip window as the taskbar strip. Views never
//                     declare this hook themselves.
//     autoplay        OPTIONAL (v1.254 endless autoplay) - { enabled(), onToggle() }: page 1
//                     gains an "Autoplay" On/Off row (Loop chassis). Both surfaces - the
//                     setting is device-global, so a pop-out flip is coherent. Omitted
//                     (podcasts) = no row.
//     shuffle         OPTIONAL (v1.368.0 Shuffle mode) - { enabled(), onToggle() }: page 1, beside Loop
//     radio           OPTIONAL (v1.368.0 Start radio) - { visible(), onStart() }: page 1, after Go to channel
//     extras          OPTIONAL - the v1.249 Extras second page. Omitting it = quick menu only.
//                     v1.287: the factory is ENDPOINT-DRIVEN, so a media type supplies an ADAPTER
//                     here (podcasts do - the video/music surfaces pass only the base 4 hooks and
//                     get the factory DEFAULTS, byte-identical to pre-v1.287). Base hooks:
//       getBaseId()   -> the playing item's base media id (::c chapter suffix stripped), or null
//       isEligible()  -> the view says the playing item is menu-eligible (the engine adds its
//                        own in-MAIN-document check - the pop-out never offers Extras)
//       onMutated(info) a successful Delete/Move removed/re-keyed the menu's item - the view
//                     refreshes, and clears its playing state only when info.playingRemoved
//                     (v1.339 R1 T-C4: false = an auto-advance moved on during the confirm, the
//                     player was NOT closed and the new track keeps playing)
//       signal        the view's AbortSignal (share-choice dismiss, transcript, reheat poll)
//                     Adapter fields (v1.287, all OPTIONAL - defaults = the video/library model):
//       fetchItem(id) -> Promise<item|null> (default: GET /api/videos/:id). Item shape:
//                        {id,title,liked,watchState:'watched'|'unwatched',hasSubtitles,watchUrl}.
//       downloadUrl(item) -> the file's ?download=1 URL (default: /video/:id?download=1)
//       shareLinkUrl(item) -> the external SOURCE link, '' if none (default: item.watchUrl, else - v1.338 -
//                                a download from another site's item.sourceShareUrl).
//                        Its presence decides the "both when a source exists" Share fork.
//       capabilities  -> array of action rows to render (default: the full video set). Podcasts
//                        pass the applicable subset; move/reheat/transcript are omitted for them.
//       watchedLabels -> { on, off } for the watched row (default Watched/Mark watched; podcasts
//                        pass Played/Mark played).
//       deleteNeedsModify -> false lets Delete render without canModifyLibrary (podcasts; the
//                        SERVER still enforces requireModifyLibrary). Default (undefined) = gated.
//       likeRequest(item,nextOn)/watchedRequest(item,nextOn) -> return the toggle fetch (default
//                        /api/liked//api/watched); onQueue(item,pos) (default addToQueue);
//       onDelete(item,onSuccess,player) -> OWN the delete flow entirely (podcasts: the recoverable
//                        trash). When present, the video/music two-flow delete is bypassed. It
//                        closes `player` only if it still plays `item`, and passes that to
//                        onSuccess(playingRemoved) (T-C4).
// NOTE (Dean, 2026-09-02): music.js's v1.235 wheel-VOLUME mode is deliberately NOT ported -
// Dean ruled the Now-Playing wheel SCRUBS everywhere ("like it does on mobile - consistent
// UI and useful"). v1.353 (Dean, 2026-10-01): the one exception is a CONTROLLED SPEAKER's
// volume bar (a tap on the time labels brings it up; see VOLUME below); local play never
// shows it and the engine never sets a local element's volume.
//
// api: paint() render+bind the skin; reflect() sync from the live element; setListMode(on);
//   destroy() unbind + clear body.mms-on. Returns null if music-skins.js isn't present.

(function () {
  // v1.278: pure helpers hoisted to module scope so BOTH the skin engine
  // `create()` and the shared `createExtrasMenu()` factory (desktop actions menu)
  // share one copy. Byte-identical to the former in-closure definitions.
  function fmtTime(s) {
    s = Math.max(0, Math.floor(Number(s) || 0));
    var m = Math.floor(s / 60), sec = s % 60;
    return m + ':' + (sec < 10 ? '0' : '') + sec;
  }
  function escapeHtml(text) {
    return String(text == null ? '' : text)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#039;');
  }

  // v1.278: the shared Extras ACTION CORE, extracted from the skin engine so the desktop
  // /music actions menu (music.js) reuses the SAME build + dispatch + gates (TOCTOU token,
  // reheat poll with stale-entry guard, delete two-flow, like/watched flip-only-on-2xx)
  // instead of a divergent copy. Each surface constructs one via cfg: getMenuEl/getBaseId/
  // getPlayer/getSignal/close/backHtml/stillOnPage/onMutated. Returns { open, handleAction,
  // cancelPending, destroy }. The skin path's markup + dispatch are byte-identical.
  function createExtrasMenu(cfg) {
    cfg = cfg || {};
    function extrasPlayer() { try { return (typeof cfg.getPlayer === 'function' ? cfg.getPlayer() : null) || null; } catch (_) { return null; } }
    function extrasMenuEl() { try { return (typeof cfg.getMenuEl === 'function' ? cfg.getMenuEl() : null) || null; } catch (_) { return null; } }
    function extrasClose() { if (typeof cfg.close === 'function') { try { cfg.close(); } catch (_) { /* best-effort */ } } }
    function extrasStillOnPage() { try { return typeof cfg.stillOnPage !== 'function' || !!cfg.stillOnPage(); } catch (_) { return false; } }
    // ---- the v1.249 Extras page (present only when the view supplies extras hooks) --------
    var extrasItem = null;     // the /api/videos/:id payload the OPEN page renders
    var extrasCanModify = false; // v1.388.0: the viewer's library-modify right, read with the item (load())
    var extrasLoadToken = 0;   // v1.388.0: TOCTOU guard for load(): only the newest load may set the item
    var extrasReqToken = 0;    // TOCTOU guard: only the newest open's fetch may render (v1.104 scar)
    var extrasReheatTimer = null;
    var extrasReheatAbortHooked = false;
    function extrasSignal() { try { return (typeof cfg.getSignal === 'function' ? cfg.getSignal() : null) || null; } catch (_) { return null; } }
    function extrasBaseId() {
      try { return (typeof cfg.getBaseId === 'function' ? cfg.getBaseId() : null) || null; } catch (_) { return null; }
    }
    function extrasBackHtml() {
      try { return (typeof cfg.backHtml === 'function' ? cfg.backHtml() : '') || ''; } catch (_) { return ''; }
    }
    function buildExtrasNoteHtml(msg) {
      return extrasBackHtml() + '<div class="mms-sm-sec"><div class="mms-sm-note">' + escapeHtml(msg) + '</div></div>';
    }
    function extrasCanModifyLibrary() {
      // The same capability derivation watch.js uses, via the cached shared fetchCurrentUser
      // (one /api/auth/me per page). Fail CLOSED: no probe / signed-out -> no Move/Delete
      // (the server enforces regardless).
      if (typeof window.fetchCurrentUser !== 'function') return Promise.resolve(false);
      return window.fetchCurrentUser()
        .then(function (me) { return !!(me && me.user && (me.user.role === 'admin' || me.user.canModifyLibrary === true)); })
        .catch(function () { return false; });
    }
    // v1.287: the download URL is media-type-configurable (default = the video arm, unchanged
    // for the video/music surfaces that pass no cfg.downloadUrl). Podcasts pass /episode/:id.
    function extrasDownloadUrl(item) {
      try { if (typeof cfg.downloadUrl === 'function') return cfg.downloadUrl(item); } catch (_) { /* fall through */ }
      return '/video/' + encodeURIComponent(item.id) + '?download=1';
    }
    // v1.391.0 (R2): Reheat and the source-site link are downloader controls - they follow the host's mediaFetch capability (common.js's one predicate;
    // true when common.js is not loaded, so a bare surface keeps its historic set).
    function extrasMediaFetchOk() {
      try { return typeof globalThis.mediaFetchAllowed !== 'function' || globalThis.mediaFetchAllowed(); } catch (_) { return true; }
    }
    // v1.287: the shareable SOURCE link (default = item.watchUrl). Its presence decides the
    // "both when a source exists" Share fork below; a file-only type (podcasts) returns ''.
    // v1.338 (Dean: "anything that can and is grabbed should be kind of treated and formed the same
    // way"): a download from another site shares its saved page link (`sourceShareUrl`, server-checked).
    function extrasShareLink(item) {
      if (!extrasMediaFetchOk()) return ''; // the source-site link is part of the downloader UI; the file share remains
      try { if (typeof cfg.shareLinkUrl === 'function') return cfg.shareLinkUrl(item) || ''; } catch (_) { /* fall through */ }
      if (typeof item.watchUrl === 'string' && item.watchUrl !== '') return item.watchUrl;
      return (typeof item.sourceShareUrl === 'string' && item.sourceShareUrl !== '') ? item.sourceShareUrl : '';
    }
    // v1.287: the item-detail source. Default = the /api/videos/:id payload (video/music);
    // podcasts inject a fetch of the episode payload (normalized to {id,title,liked,watchState,...}).
    function extrasFetchItem(id) {
      try {
        if (typeof cfg.fetchItem === 'function') return Promise.resolve(cfg.fetchItem(id)).catch(function () { return null; });
      } catch (_) { /* fall through to the default */ }
      return fetch('/api/videos/' + encodeURIComponent(id))
        .then(function (r) { return r.ok ? r.json() : null; })
        .catch(function () { return null; });
    }
    // v1.287: which action rows this surface renders. Default = the full video/music set
    // (byte-identical to before); podcasts pass a subset. Share is ALWAYS present now
    // (everything shareable) - it file-shares, and offers the link too when a source exists.
    function extrasCap(name) {
      var caps = cfg.capabilities;
      if (!caps) return true; // default: the historic full set
      return caps.indexOf(name) !== -1;
    }
    function buildExtrasHtml(item, canModify) {
      var hasWatchUrl = extrasShareLink(item) !== '';
      var liked = item.liked === true;
      var watched = item.watchState === 'watched';
      var acts = [];
      // v1.287: Share is universal now - always rendered (file-share, +link when a source exists).
      if (extrasCap('share')) acts.push('<button type="button" class="mms-sm-act" data-skin-x="share"><i class="icon-share"></i>Share</button>');
      // v1.278: the "Watch" way back (open the item on the video page) - cfg-gated so it
      // appears ONLY where the surface offers it (the desktop /music actions menu). The
      // mobile skin keeps Watch on the sticker's page 1 (its cfg omits hasWatchBack), so
      // the skin path stays byte-identical.
      if (typeof cfg.hasWatchBack === 'function' && cfg.hasWatchBack()) acts.push('<button type="button" class="mms-sm-act" data-skin-x="watch"><i class="icon-tv"></i>Watch</button>');
      // v1.317 (M1): "Go to channel" beside Watch - cfg-gated the same way (the desktop /music
      // actions menu passes hasChannel/onChannel; the mobile skin keeps it on the sticker's
      // page 1, so the skin Extras page stays byte-identical).
      if (typeof cfg.hasChannel === 'function' && cfg.hasChannel()) acts.push('<button type="button" class="mms-sm-act" data-skin-x="channel"><i class="icon-folder"></i>Go to channel</button>');
      if (extrasCap('download')) acts.push('<a class="mms-sm-act" data-skin-x="download" href="' + extrasDownloadUrl(item) + '" download><i class="icon-download"></i>Download</a>');
      if (extrasCap('like')) acts.push('<button type="button" class="mms-sm-act' + (liked ? ' is-on' : '') + '" data-skin-x="like" aria-pressed="' + (liked ? 'true' : 'false') + '"><i class="icon-heart"></i><span class="mms-sm-actlbl">' + (liked ? 'Liked' : 'Like') + '</span>' + '</button>');
      // v1.287: the "watched" row's LABEL is configurable (podcasts say "Played"); the action
      // id + toggle machinery stay `watched` (the handler routes by cfg).
      var wOn = (cfg.watchedLabels && cfg.watchedLabels.on) || 'Watched';
      var wOff = (cfg.watchedLabels && cfg.watchedLabels.off) || 'Mark watched';
      if (extrasCap('watched')) acts.push('<button type="button" class="mms-sm-act' + (watched ? ' is-on' : '') + '" data-skin-x="watched" aria-pressed="' + (watched ? 'true' : 'false') + '"><i class="icon-history"></i><span class="mms-sm-actlbl">' + (watched ? wOn : wOff) + '</span>' + '</button>');
      if (extrasCap('queue')) acts.push('<button type="button" class="mms-sm-act" data-skin-x="queue"><i class="icon-queue"></i>Add to queue</button>');
      if (extrasCap('queue-next')) acts.push('<button type="button" class="mms-sm-act" data-skin-x="queue-next"><i class="icon-play"></i>Play next</button>');
      if (extrasCap('transcript') && item.hasSubtitles === true) acts.push('<button type="button" class="mms-sm-act" data-skin-x="transcript"><i class="icon-transcript"></i>Transcript</button>');
      if (extrasCap('reheat') && hasWatchUrl && extrasMediaFetchOk()) acts.push('<button type="button" class="mms-sm-act" data-skin-x="reheat"><i class="icon-flame"></i>Reheat</button>');
      // move stays library-modify-gated (video only). delete is capability-gated; whether it
      // ALSO needs canModify to RENDER is cfg-driven (video/music: yes; podcasts:
      // deleteNeedsModify:false shows it to all like the list-row delete - the SERVER still
      // enforces requireModifyLibrary on the actual DELETE).
      // Chapter Snap (2026-09-24) (Dean): "This chapter starts wrong" - opens the chapter TIME
      // editor on the chapter that is playing. Rendered only when the view supplies the
      // hook, the open-time fetch stamped the playing chapter's index (chapterSnapIndex,
      // captured at OPEN so a chapter roll cannot retarget the tap), and the viewer may
      // modify the library (the server enforces regardless).
      if (canModify && typeof cfg.onChapterSnap === 'function' && typeof item.chapterSnapIndex === 'number') {
        acts.push('<button type="button" class="mms-sm-act" data-skin-x="chapter-snap"><i class="icon-list"></i>Fix chapter times</button>');
      }
      // v1.363.1 (Dean): the text chapters editor from an audio item. The watch page's only trigger
      // is the chapter-name label on the bar, which exists only for an item that ALREADY has chapters,
      // so a chapterless file (a long mix with its song times in a comment) could never get its first
      // list. Same gate as the editor itself: the viewer may modify the library.
      if (canModify && typeof cfg.onChapters === 'function' && extrasCap('chapters')) {
        var hasChapters = Array.isArray(item.chapters) && item.chapters.length > 0;
        acts.push('<button type="button" class="ui-btn ui-btn--plain mms-sm-act" data-skin-x="chapters"><i class="icon-list"></i>' + (hasChapters ? 'Edit chapters' : 'Add chapters') + '</button>');
      }
      if (extrasCap('move') && canModify) {
        acts.push('<button type="button" class="mms-sm-act" data-skin-x="move"><i class="icon-folder"></i>Move to folder</button>');
      }
      if (extrasCap('delete') && (canModify || cfg.deleteNeedsModify === false)) {
        acts.push('<button type="button" class="mms-sm-act mms-sm-danger" data-skin-x="delete"><i class="icon-delete"></i>Delete</button>');
      }
      return extrasBackHtml() +
        '<div class="mms-sm-sec"><div class="mms-sm-title">' + escapeHtml(item.title || '') + '</div>' +
        '<div class="mms-sm-acts">' + acts.join('') + '</div></div>';
    }
    function open() {
      var menu = extrasMenuEl();
      var baseId = extrasBaseId();
      if (!menu || !baseId) return;
      var token = ++extrasReqToken;
      menu.innerHTML = buildExtrasNoteHtml('Loading…');
      Promise.all([
        extrasFetchItem(baseId),
        extrasCanModifyLibrary(),
      ]).then(function (rs) {
        // Post-await re-checks (the TOCTOU scar): the newest open only, the menu still
        // mounted+open+on this page, and the SAME track still live (an auto-advance
        // repaints the panel, detaching this menu node).
        if (token !== extrasReqToken) return;
        if (!menu.isConnected || menu.hidden || !extrasStillOnPage()) return;
        if (extrasBaseId() !== baseId) return;
        var item = rs[0];
        var hadBack = false; // #281 (c): the page that replaces the loading page gets a NEW Back - keep focus there
        try { var ae = menu.ownerDocument.activeElement; hadBack = !!(ae && menu.contains(ae) && ae.hasAttribute('data-skin-extras-back')); } catch (_) { hadBack = false; }
        if (!item || item.id !== baseId) {
          menu.innerHTML = buildExtrasNoteHtml('Extras aren’t available for this track.');
          if (typeof cfg.onRendered === 'function') { try { cfg.onRendered(hadBack); } catch (_) { /* best-effort */ } } // gate r1 (qa W3)
          return;
        }
        extrasItem = item;
        extrasCanModify = !!rs[1];
        menu.innerHTML = buildExtrasHtml(item, rs[1]);
        if (typeof cfg.onRendered === 'function') { try { cfg.onRendered(hadBack); } catch (_) { /* best-effort */ } }
      });
    }
    function extrasToast(msg) {
      if (typeof window.showToast === 'function') window.showToast(msg);
    }
    // v1.287: queue via a cfg override (podcasts pass kind 'podcast'), default = the shared verb.
    function extrasQueue(item, pos) {
      if (typeof cfg.onQueue === 'function') { try { cfg.onQueue(item, pos); return; } catch (_) { /* fall through */ } }
      if (typeof window.addToQueue === 'function') window.addToQueue(item.id, pos);
    }
    // v1.287 (Dean, "everything shareable"): Share the actual FILE, and - when the item has a
    // source LINK - offer the link too (the "both when a source exists" ruling). File-only for
    // podcasts / local items with no source. A sanitized title is the filename fallback;
    // shareMediaFile prefers the server's Content-Disposition name (right extension).
    function extrasShareFilename(item) {
      return String((item && item.title) || 'media').replace(/[/\\:*?"<>|-]+/g, '_').replace(/\s+/g, ' ').trim().slice(0, 120) || 'media';
    }
    function extrasShare(item) {
      var link = extrasShareLink(item); // '' when there is no external source
      var fileUrl = extrasDownloadUrl(item);
      var title = item.title || '';
      var shareFile = function () {
        if (typeof window.shareMediaFile !== 'function') return;
        window.shareMediaFile({ url: fileUrl, title: title, filename: extrasShareFilename(item) })
          .then(function (outcome) { if (outcome === 'downloaded') extrasToast('Downloading - share it from your files.'); });
      };
      var shareLink = function (u) {
        if (typeof window.shareExternalUrl !== 'function') return;
        window.shareExternalUrl(u, title).then(function (outcome) { if (outcome === 'copied') extrasToast('Link copied'); });
      };
      var sig = extrasSignal();
      if (link && typeof window.showChoiceModal === 'function') {
        var pl = extrasPlayer();
        var t = (pl && typeof pl.getCurrentTime === 'function') ? pl.getCurrentTime() : null;
        var opts = [{ label: 'Share file', onPick: shareFile }, { label: 'Share link', onPick: function () { shareLink(link); } }];
        // v1.338 (plan first-class-any-site D6): a start time is the reference site's `?t=` - a download from another
        // site shares its own page link as it is.
        var isYouTubeLink = link === item.watchUrl;
        if (isYouTubeLink && typeof t === 'number' && isFinite(t) && t >= 1 && typeof window.withShareStartTime === 'function') {
          opts.push({ label: 'Share link at ' + fmtTime(t), onPick: function () { shareLink(window.withShareStartTime(link, t)); } });
        }
        var dismiss = window.showChoiceModal('Share', opts);
        if (typeof dismiss === 'function' && sig) sig.addEventListener('abort', dismiss, { once: true });
        return;
      }
      shareFile();
    }
    // v1.287: the default (video/music) like/watched requests - POST adds, DELETE removes.
    function defaultLikeRequest(item, nextOn) { return fetch('/api/liked/' + encodeURIComponent(item.id), { method: nextOn ? 'POST' : 'DELETE' }); }
    function defaultWatchedRequest(item, nextOn) { return fetch('/api/watched/' + encodeURIComponent(item.id), { method: nextOn ? 'POST' : 'DELETE' }); }
    // Like/Watched: the rendered button flips ONLY on a 2xx (the server is the truth; a failure
    // leaves the shown state alone). The request is cfg-injectable (podcasts hit their own
    // /api/podcasts/episodes/:id/liked + /played endpoints); the state/label machinery is shared.
    function extrasToggleFlag(el, item, kind) {
      var on = kind === 'like' ? item.liked === true : item.watchState === 'watched';
      var nextOn = !on;
      var reqFn = kind === 'like'
        ? (typeof cfg.likeRequest === 'function' ? cfg.likeRequest : defaultLikeRequest)
        : (typeof cfg.watchedRequest === 'function' ? cfg.watchedRequest : defaultWatchedRequest);
      var wOn = (cfg.watchedLabels && cfg.watchedLabels.on) || 'Watched';
      var wOff = (cfg.watchedLabels && cfg.watchedLabels.off) || 'Mark watched';
      Promise.resolve().then(function () { return reqFn(item, nextOn); })
        .then(function (res) {
          if (!res || !res.ok) { extrasToast(kind === 'like' ? 'Could not update Like.' : 'Could not update ' + wOn + '.'); return; }
          if (kind === 'like') {
            item.liked = nextOn;
            // QA gate (the v1.33.1 class): the count-gated Liked sidebar entry caches its
            // total per session - re-prime it so home reflects this like without a reload.
            if (typeof window.fetchLikedTotal === 'function') window.fetchLikedTotal(true);
          } else {
            item.watchState = nextOn ? 'watched' : 'unwatched';
          }
          // v1.388.0: the sticker sheet re-draws its Like tile / More row from the item (the desktop menu passes no hook)
          if (typeof cfg.onFlagChange === 'function') { try { cfg.onFlagChange(kind, item); } catch (_) { /* view redraw best-effort */ } }
          if (!el || !el.isConnected) return;
          el.classList.toggle('is-on', nextOn);
          el.setAttribute('aria-pressed', nextOn ? 'true' : 'false');
          // v1.255 slim-gate CRITICAL: write ONLY the label span - a bare el.textContent
          // assignment destroys the row's glyph <i> (this wave's own feature) on the
          // menu's most-tapped rows. The || el fallback keeps a span-less row honest.
          var lbl = el.querySelector('.mms-sm-actlbl');
          (lbl || el).textContent = kind === 'like' ? (nextOn ? 'Liked' : 'Like') : (nextOn ? wOn : wOff);
        })
        .catch(function () { extrasToast(kind === 'like' ? 'Could not update Like.' : 'Could not update ' + wOn + '.'); });
    }
    function extrasTranscript(item, el) {
      if (typeof window.openTranscriptFor !== 'function') return;
      window.openTranscriptFor({
        id: item.id,
        title: item.title || 'Transcript',
        signal: extrasSignal(),
        onBusy: function (busy) { if (el && el.isConnected) el.disabled = busy; },
      });
    }
    function stopExtrasReheatPoll() {
      if (extrasReheatTimer) { clearInterval(extrasReheatTimer); extrasReheatTimer = null; }
    }
    // Compact, honest outcome line (watch.js describeReheat says WHAT changed; this surface
    // has no page to re-render, so it reports only the verdict - never claiming a refresh
    // that may not have happened).
    function extrasReheatToastFor(entry) {
      if (entry.outcome === 'failed') return 'Reheat did not complete. Some metadata may have been saved; try again.';
      if (entry.networkRan === false) return 'No source link found for this track, so there was nothing to refresh.';
      return 'Reheat finished.';
    }
    function extrasReheat(item) {
      var id = item.id;
      fetch('/api/ytdlp/repull-metadata/item/' + encodeURIComponent(id), { method: 'POST' })
        .then(function (res) { return res.json().catch(function () { return {}; }).then(function (body) { return { status: res.status, body: body }; }); })
        .then(function (r) {
          if (r.status === 202) { extrasToast('Reheating…'); pollExtrasReheat(id); return; }
          if (r.status === 409) { extrasToast('A reheat is already running.'); return; }
          // QA gate: the REAL route's 404 carries an error body; on an install with the
          // yt-dlp module OFF the route doesn't exist at all, so Express's HTML 404 parses
          // to {} - saying "no source" there would be a lie (the module is off).
          if (r.status === 404) { extrasToast((r.body && r.body.error) ? 'This track has no source to reheat from.' : 'Reheat isn’t available on this server.'); return; }
          if (r.status === 403) { extrasToast('Read-only mode: reheat is disabled on this instance.'); return; }
          extrasToast((r.body && r.body.error) || 'Reheat could not be started.');
        })
        .catch(function () { extrasToast('Reheat could not be started.'); });
    }
    function pollExtrasReheat(id) {
      stopExtrasReheatPoll();
      var elapsed = 0;
      var everyMs = 1000;
      // Same ceiling rationale as watch.js: under activity.js's one-shot TTL, and giving up
      // stops only the POLL - the job still lands server-side.
      var ceilingMs = 4 * 60 * 1000;
      var sig = extrasSignal();
      extrasReheatTimer = setInterval(function () {
        elapsed += everyMs;
        if (elapsed >= ceilingMs) {
          stopExtrasReheatPoll();
          extrasToast('Reheat is taking a while; check the activity chip.');
          return;
        }
        fetch('/api/subscriptions/status')
          .then(function (res) { return res.ok ? res.json() : null; })
          .then(function (snapshot) {
            if (sig && sig.aborted) { stopExtrasReheatPoll(); return; }
            var entry = snapshot && snapshot.oneShots && snapshot.oneShots['repull-metadata-item'];
            if (!entry || entry.state === 'running' || entry.state === 'queued') return;
            // A stale terminal entry from a PREVIOUS item's reheat is reachable (fixed
            // one-shot key, minutes-long TTL) - never report someone else's result as ours.
            if (entry.mediaId && entry.mediaId !== id) return;
            stopExtrasReheatPoll();
            if (entry.state === 'error') { extrasToast('Reheat failed.'); return; }
            extrasToast(extrasReheatToastFor(entry));
          })
          .catch(function () { /* transient poll failure - try again next tick */ });
      }, everyMs);
      if (!extrasReheatAbortHooked && sig) {
        extrasReheatAbortHooked = true;
        sig.addEventListener('abort', stopExtrasReheatPoll, { once: true });
      }
    }
    // v1.339 R1 (T-C4): is `item` STILL the playing item? The Move/Delete confirm runs long
    // after the menu captured the item (a modal outlives an auto-advance), so the player may
    // hold a different track by then - closing it would stop the WRONG playback. Both sides
    // are normalized to the base file id (a `::c<idx>` chapter track acts on its whole file).
    function extrasBaseOf(id) { return id == null ? '' : String(id).replace(/::c\d+$/, ''); }
    function extrasStillPlaying(item) {
      var cur = extrasBaseId();
      return !!(item && item.id && cur && extrasBaseOf(cur) === extrasBaseOf(item.id));
    }
    // A successful Move/Delete removes (or re-keys) the item: when it was still the playing
    // item, playback was already close()d and the VIEW clears its playing state; either way the
    // view refreshes via onMutated({ playingRemoved }) - false = something else plays now, keep it.
    function afterExtrasMutation(playingRemoved) {
      extrasItem = null;
      // QA gate (v1.33.1 class, watch.js delete parity): deleting a LIKED item changes the
      // count the sidebar's session cache gates on - re-prime it.
      if (typeof window.fetchLikedTotal === 'function') window.fetchLikedTotal(true);
      if (typeof cfg.onMutated === 'function') { try { cfg.onMutated({ playingRemoved: playingRemoved !== false }); } catch (_) { /* view refresh best-effort */ } }
    }
    function extrasMove(item) {
      if (typeof window.showMoveModal !== 'function' || typeof window.requestMoveItem !== 'function') return;
      var sig = extrasSignal();
      fetch('/api/config')
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (cfgResp) {
          if (sig && sig.aborted) return;
          var folders = (cfgResp && cfgResp.folders) || [];
          window.showMoveModal(item, folders, function (targetFolder, ctl) {
            ctl.statusEl.textContent = 'Moving...';
            window.requestMoveItem(item.id, targetFolder)
              .then(function () {
                ctl.teardown();
                extrasToast('File moved.');
                // The move RE-KEYS the item (server C1): the player still holds the OLD id
                // and would 404 mid-playback - stop it now that the move SUCCEEDED (a failed
                // move keeps the modal open and the track playing; closing before the
                // request would kill playback on every retry - watch.js ordering).
                var stillPlaying = extrasStillPlaying(item); // T-C4: only the moved item's own playback
                var pl = extrasPlayer();
                if (stillPlaying && pl && typeof pl.close === 'function') pl.close();
                afterExtrasMutation(stillPlaying);
              })
              .catch(function (err) {
                ctl.statusEl.textContent = (err && err.message) || 'Move failed.';
                if (typeof ctl.reenable === 'function') ctl.reenable();
              });
          });
        })
        .catch(function () { extrasToast('Could not load the folder list.'); });
    }
    function extrasDelete(item) {
      // v1.287: a media type with its OWN delete flow (podcasts: the recoverable two-tap trash
      // to /api/podcasts/episodes/:id) supplies cfg.onDelete and owns the confirm + request +
      // refresh entirely. The video/music path below is left BYTE-IDENTICAL (zero regression
      // risk on the destructive library delete). onDelete gets (item, onSuccess, player).
      if (typeof cfg.onDelete === 'function') {
        try { cfg.onDelete(item, afterExtrasMutation, extrasPlayer()); } catch (_) { extrasToast('Could not delete.'); }
        return;
      }
      var doDelete = function () {
        // Release the about-to-be-deleted resource before the DELETE (watch.js parity) - only
        // when it is STILL what plays (T-C4: an auto-advance during the confirm moved on).
        var stillPlaying = extrasStillPlaying(item);
        var pl = extrasPlayer();
        if (stillPlaying && pl && typeof pl.close === 'function') pl.close();
        return fetch('/api/videos/' + encodeURIComponent(item.id), { method: 'DELETE' })
          .then(function (res) {
            if (res.status === 403) { extrasToast("You don't have permission to delete library files."); return null; }
            return res.json();
          })
          .then(function (data) {
            if (!data) return;
            if (data.success) {
              extrasToast(typeof window.deleteResultToast === 'function' ? window.deleteResultToast(data) : 'Deleted.');
              afterExtrasMutation(stillPlaying);
            } else {
              extrasToast('Error deleting file: ' + (data.error || 'unknown error'));
            }
          })
          .catch(function () { extrasToast('Network error occurred while trying to delete file.'); });
      };
      // UI pass S7 (D4.8 F33, the card menu's twin): ONE danger ui.confirm, then the SAME
      // DELETE - and only when it resolves exactly `true` (Cancel, Esc, the scrim, Close and a
      // view teardown all answer false). The copy is the card menu's (main.js
      // cardDeleteConfirmCopy): DELETE /api/videos/:id moves the file to Trash for every item,
      // and a LOCAL file's body adds that it cannot be re-downloaded - the words say what the one
      // route does (F44). One confirm per menu at a time: a second tap while one is open (or its
      // request is in flight) is ignored, so a double tap never sends two DELETEs. No ui.confirm
      // on the page = no delete (never a confirm-less fallback).
      if (extrasDeleteBusy) return;
      var U = (typeof window !== 'undefined' && window.ui) || null;
      if (!U || typeof U.confirm !== 'function') { extrasToast('Could not delete.'); return; }
      var copy = (typeof window.cardDeleteConfirmCopy === 'function') ? window.cardDeleteConfirmCopy(item) : {
        title: 'Move to Trash?', body: '"' + (item.title || 'This file') + '" leaves your library now. It stays in Trash, where you can restore it from Settings, until the Trash retention window empties it.',
        confirmLabel: 'Move to Trash', cancelLabel: 'Cancel', danger: true,
      };
      var sig = extrasSignal();
      extrasDeleteBusy = true;
      var release = function () { extrasDeleteBusy = false; };
      U.confirm(Object.assign({}, copy, { danger: true, signal: sig || undefined })).then(function (ok) {
        if (ok !== true || (sig && sig.aborted)) { release(); return; }
        return Promise.resolve(doDelete()).then(release, release);
      }, release);
    }
    var extrasDeleteBusy = false;
    function handleAction(act, el) {
      var item = extrasItem;
      if (!item || !item.id) return;
      if (act === 'download') { extrasClose(); return; } // the anchor's own navigation does the work
      if (act === 'share') { extrasClose(); extrasShare(item); return; }
      if (act === 'watch') { extrasClose(); if (typeof cfg.onWatch === 'function') { try { cfg.onWatch(); } catch (_) { /* nav best-effort */ } } return; }
      if (act === 'channel') { extrasClose(); if (typeof cfg.onChannel === 'function') { try { cfg.onChannel(); } catch (_) { /* nav best-effort */ } } return; }
      if (act === 'like') { extrasToggleFlag(el, item, 'like'); return; }
      if (act === 'watched') { extrasToggleFlag(el, item, 'watched'); return; }
      if (act === 'queue') { extrasClose(); extrasQueue(item, 'end'); return; }
      if (act === 'queue-next') { extrasClose(); extrasQueue(item, 'next'); return; }
      if (act === 'transcript') { extrasClose(); extrasTranscript(item, el); return; }
      if (act === 'reheat') { extrasClose(); extrasReheat(item); return; }
      if (act === 'chapter-snap') { extrasClose(); if (typeof cfg.onChapterSnap === 'function') { try { cfg.onChapterSnap(item); } catch (_) { /* editor open best-effort */ } } return; }
      if (act === 'chapters') { extrasClose(); if (typeof cfg.onChapters === 'function') { try { cfg.onChapters(item); } catch (_) { /* editor open best-effort */ } } return; }
      if (act === 'move') { extrasClose(); extrasMove(item); return; }
      if (act === 'delete') { extrasClose(); extrasDelete(item); }
    }
    // v1.388.0 (sticker sheet): the sheet needs the item BEFORE any page opens (its Like tile says liked or not, Share and
    // Download need an id, the More page gates every row on it), so it loads once when it opens and the actions below
    // read the same stamped item (likeTargetId / chapterSnapIndex captured HERE, at open time). The newest load wins; the
    // item is dropped first so a stale one never drives a tap for a different track. Resolves the item, or null.
    function load() {
      extrasItem = null; extrasCanModify = false;
      var baseId = extrasBaseId();
      if (!baseId) return Promise.resolve(null);
      var token = ++extrasLoadToken;
      return Promise.all([extrasFetchItem(baseId), extrasCanModifyLibrary()]).then(function (rs) {
        if (token !== extrasLoadToken || extrasBaseId() !== baseId) return null; // a newer load, or the track moved on
        var item = rs[0];
        if (!item || item.id !== baseId) { extrasItem = null; extrasCanModify = false; }
        else { extrasItem = item; extrasCanModify = !!rs[1]; }
        if (typeof cfg.onLoaded === 'function') { try { cfg.onLoaded(extrasItem, extrasCanModify); } catch (_) { /* view redraw best-effort */ } }
        return extrasItem;
      });
    }
    function cancelPending() { extrasReqToken++; extrasLoadToken++; }
    function destroy() { stopExtrasReheatPoll(); extrasReqToken++; extrasLoadToken++; extrasItem = null; extrasCanModify = false; }
    return { open: open, handleAction: handleAction, cancelPending: cancelPending, destroy: destroy,
      load: load, getItem: function () { return extrasItem; }, canModify: function () { return extrasCanModify; }, has: extrasCap,
      hasSource: function (item) { return !!item && extrasShareLink(item) !== ''; } };
  }

  // v1.311.2: the shared iOS body lock. Always the MAIN window's module - a
  // Document-PiP pop-out is a scriptless window, so it passes its own doc/win to
  // the main window's lock (which is keyed per document).
  var skinLockSeq = 0;
  function sharedBodyLock() {
    if (typeof window !== 'undefined' && window.FileTubeBodyLock) return window.FileTubeBodyLock;
    try { return (typeof module !== 'undefined' && module.require) ? module.require('./body-scroll-lock.js') : null; } catch (_) { return null; }
  }

  // ==== v1.384.0 / v1.385.0 (native bridge): POCKET IMMERSIVE = the host's rotation lock, status bar and network ======
  // When a native host announces `orientation`, the FULL player (a main-document panel wearing mms-full, shown) locks the
  // app to portrait and every exit unlocks it - unless the per-device Sideways setting is on (never lock then). When it
  // announces `statusBar` (v1.385.0), a full player that draws its OWN status bar (the Click skins' .ip-status-rt: the bar
  // owners below) hides iOS's and every exit shows it again - a skin with no bar of its own (Cider, Nordic) keeps iOS's, so
  // the time and battery never vanish; Sideways does NOT block it (a sideways Pocket is still immersive). The web's own upright drawing
  // (html.pk-upright, music-skins.js markUprightClass / turnOf) is untouched: it is the browser path.
  // The state is MODULE-level because two engines can exist at once (music + podcasts views, a skin preview) and the phone
  // has one rotation and one status bar: held while ANY owner shows, released when none does. The exits are caught three
  // ways, so no teardown nobody wrote can strand either hold (the v1.256 ghost-lock lesson): the engine's own seams (paint,
  // destroy, a MutationObserver on hidden/class), reflect() on every playback tick, and a 1 s self-heal poll that runs ONLY
  // while something is held and drops any owner whose panel left the page (view swap, innerHTML reset, a thrown render).
  // pagehide RELEASES everything held (the phone leaves the page; the host drops it all on the navigation commit anyway) and
  // pageshow RE-ASSERTS whatever is currently wanted through the same registries: a page restored from the back-forward
  // cache re-runs no script, so this is the only way the lock, the hidden bar and the subscriptions come back (D5).
  // Idempotent both ways: a double unlock / show / unsubscribe is harmless to the host, and the flags below make a double
  // re-assert post nothing.
  var orientOwners = [];
  var orientLocked = false;
  var sbHidden = false;
  var orientTimer = null;
  var orientPageBound = false;
  function orientHost() {
    var h = (typeof window !== 'undefined' && window.FileTube && window.FileTube.host) || null;
    return (h && h.has('orientation')) ? h : null;
  }
  function statusHost() {
    var h = (typeof window !== 'undefined' && window.FileTube && window.FileTube.host) || null;
    return (h && h.has('statusBar')) ? h : null;
  }
  function orientSidewaysOn() {
    var SK = (typeof window !== 'undefined' && window.FileTubeMusicSkins) || null;
    try { return !!(SK && typeof SK.pocketSideways === 'function' && SK.pocketSideways(window.localStorage)); } catch (_) { return false; }
  }
  function orientUnlock(h) {
    if (!orientLocked) return;
    orientLocked = false;
    h.post('orientation.unlock');
  }
  function sbShow(h) {
    if (!sbHidden) return;
    sbHidden = false;
    h.post('statusBar.show');
  }
  function orientApply() {
    var oh = orientHost();
    if (!oh) return;
    orientOwners = orientOwners.filter(function (o) { var on = false; try { on = o.showing(); } catch (_) { on = false; } return on; });
    var want = orientOwners.length > 0 && !orientSidewaysOn();
    if (want && !orientLocked) { orientLocked = true; oh.post('orientation.lock', { orientation: 'portrait' }); }
    else if (!want) orientUnlock(oh);
    hostPollSync();
  }
  // The battery (D8) is the same shape: ONE subscription while ANY engine's status bar shows (two engines can exist at once:
  // one engine's destroy must not unsubscribe the other's bar), dropped by the same self-heal poll when a bar leaves the page
  // with no engine call. Each owner is { showing(), draw(level) }; the host's level is kept here and drawn on every owner.
  var battOwners = [];
  var battSubbed = false;
  var battOff = null;
  var battLevel = null; // the last level the host reported (0..1) or null (unknown: today's drawing)
  function batteryHost() {
    var h = (typeof window !== 'undefined' && window.FileTube && window.FileTube.host) || null;
    return (h && h.has('battery')) ? h : null;
  }
  function battDrop(h) {
    if (!battSubbed) return;
    battSubbed = false;
    if (battOff) { battOff(); battOff = null; }
    h.post('battery.unsubscribe');
  }
  function battApply() {
    var h = batteryHost();
    if (!h) return;
    battOwners = battOwners.filter(function (o) { var on = false; try { on = o.showing(); } catch (_) { on = false; } return on; });
    if (battOwners.length && !battSubbed) {
      battSubbed = true;
      battOff = h.on('battery', function (d) {
        battLevel = (d && typeof d.level === 'number' && isFinite(d.level)) ? d.level : null;
        battOwners.forEach(function (o) { o.draw(battLevel); });
      });
      h.post('battery.subscribe');
    } else if (!battOwners.length) battDrop(h);
    battOwners.forEach(function (o) { o.draw(battLevel); }); // re-applied after every repaint / remount
    hostPollSync();
  }
  function battClaim(owner) { hostBindPage(); if (battOwners.indexOf(owner) < 0) battOwners.push(owner); battApply(); }
  function battRelease(owner) { var i = battOwners.indexOf(owner); if (i >= 0) battOwners.splice(i, 1); battApply(); }
  // Pocket's own bar (v1.385.0, D3 + D4): with `statusBar` announced the status bar also shows the time, and with `network`
  // too, the connection glyph. The clock is re-drawn on the MINUTE boundary only (one setTimeout re-armed per minute, never a
  // per-second timer); the network subscription is ONE across engines, the battery's shape. Each owner is
  // { showing(), draw(clock, net, withNet) } where net is the latest `network` detail or null (nothing reported yet).
  var barOwners = [];
  var barSubbed = false;
  var barOff = null;
  var barNet = null;
  var barClock = '';
  var barClockTimer = null;
  function networkHost() {
    var h = (typeof window !== 'undefined' && window.FileTube && window.FileTube.host) || null;
    return (h && h.has('network')) ? h : null;
  }
  function barClockText() {
    try { return new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); } catch (_) { return ''; }
  }
  function barDrawAll() {
    var withNet = !!networkHost();
    barOwners.forEach(function (o) { o.draw(barClock, barNet, withNet); });
  }
  function barDrop(h) {
    if (!barSubbed) return;
    barSubbed = false;
    if (barOff) { barOff(); barOff = null; }
    barNet = null; // a reopened bar must never show the kind from before it closed
    if (h) h.post('network.unsubscribe');
  }
  function barClockStop() { if (barClockTimer && typeof window !== 'undefined') { window.clearTimeout(barClockTimer); barClockTimer = null; } }
  function barClockTick() {
    barClockTimer = null;
    if (!barOwners.length || typeof window === 'undefined') return;
    barClock = barClockText();
    barDrawAll();
    barClockTimer = window.setTimeout(barClockTick, 60000 - (Date.now() % 60000) + 50);
  }
  function barApply() {
    var sh = statusHost();
    if (!sh) return;
    barOwners = barOwners.filter(function (o) { var on = false; try { on = o.showing(); } catch (_) { on = false; } return on; });
    var nh = networkHost();
    var sbWant = barOwners.length > 0;
    if (sbWant && !sbHidden) { sbHidden = true; sh.post('statusBar.hide'); }
    else if (!sbWant) sbShow(sh);
    if (barOwners.length && nh && !barSubbed) {
      barSubbed = true;
      barOff = nh.on('network', function (d) { barNet = d || null; barDrawAll(); });
      nh.post('network.subscribe');
    } else if (!barOwners.length || !nh) barDrop(nh);
    if (barOwners.length) {
      if (!barClockTimer && typeof window !== 'undefined') {
        barClock = barClockText(); // the minute timeout re-reads it; the 1 s poll never does
        barClockTimer = window.setTimeout(barClockTick, 60000 - (Date.now() % 60000) + 50);
      }
      barDrawAll(); // re-applied after every repaint / remount
    } else barClockStop();
    hostPollSync();
  }
  function barClaim(owner) { hostBindPage(); if (barOwners.indexOf(owner) < 0) barOwners.push(owner); barApply(); }
  function barRelease(owner) { var i = barOwners.indexOf(owner); if (i >= 0) barOwners.splice(i, 1); barApply(); }
  // v1.408.0 idleDisplay (plan 2026-11-15-ipod-hold-switch, W4): Hold's stages, for a host that can really keep the phone awake
  // and really dim it (WKWebView may not honour the web's Screen Wake Lock). The web owns the clock (the engine's Hold block);
  // the host is told two booleans, each only on a change: display.hold (keep awake: stages 1-2) and display.dim (stages 2-3).
  // The orientation registry's shape: module-level (one phone, two engines can exist), owners { showing(), want() } dropped
  // by the same 1 s self-heal poll when their panel leaves with no engine call, released on pagehide and re-asserted on a
  // persisted pageshow.
  var dispOwners = [];
  var dispHold = false; // what the host was last told; null = unknown (after a hide): the next apply tells it again
  var dispDim = false;
  function displayHost() {
    var h = (typeof window !== 'undefined' && window.FileTube && window.FileTube.host) || null;
    return (h && h.has('idleDisplay')) ? h : null;
  }
  function dispDrop(h) {
    if (!h) return;
    if (dispHold) { dispHold = false; h.post('display.hold', { on: false }); }
    if (dispDim) { dispDim = false; h.post('display.dim', { on: false }); }
  }
  function dispApply() {
    var h = displayHost();
    if (!h) return;
    // a hidden page tells the host nothing (gate r2, both seats: the 1 s poll kept running under Hold's music and re-posted the
    // stage within a second of leaving the app - a dim the app would apply system-wide); the return tells it both (null above)
    if (typeof document !== 'undefined' && document.hidden) { hostPollSync(); return; }
    dispOwners = dispOwners.filter(function (o) { var on = false; try { on = o.showing(); } catch (_) { on = false; } return on; });
    var wantHold = false, wantDim = false;
    dispOwners.forEach(function (o) { var w = {}; try { w = o.want() || {}; } catch (_) { w = {}; } if (w.hold) wantHold = true; if (w.dim) wantDim = true; });
    if (wantHold !== dispHold) { dispHold = wantHold; h.post('display.hold', { on: wantHold }); }
    if (wantDim !== dispDim) { dispDim = wantDim; h.post('display.dim', { on: wantDim }); }
    hostPollSync();
  }
  function dispClaim(owner) { hostBindPage(); if (dispOwners.indexOf(owner) < 0) dispOwners.push(owner); dispApply(); }
  function dispRelease(owner) { var i = dispOwners.indexOf(owner); if (i >= 0) dispOwners.splice(i, 1); dispApply(); }
  // ONE 1 s self-heal poll for every registry, running only while any holds something or has an owner
  function hostPollSync() {
    var need = orientOwners.length > 0 || battOwners.length > 0 || barOwners.length > 0 || dispOwners.length > 0 || orientLocked || sbHidden || battSubbed || barSubbed || dispHold || dispDim;
    if (need && !orientTimer && typeof window !== 'undefined') orientTimer = window.setInterval(function () { orientApply(); battApply(); barApply(); dispApply(); }, 1000);
    else if (!need && orientTimer) { window.clearInterval(orientTimer); orientTimer = null; }
  }
  // pagehide: release EVERYTHING held. pageshow (a bfcache restore runs no script, the host released all on the commit):
  // re-assert whatever the registries still want. Both are idempotent.
  function hostReleaseAll() {
    var oh = orientHost(); if (oh) orientUnlock(oh);
    var sh = statusHost(); if (sh) sbShow(sh);
    var bh = batteryHost(); if (bh) battDrop(bh);
    barDrop(networkHost());
    dispDrop(displayHost());
    barClockStop();
    if (orientTimer) { window.clearInterval(orientTimer); orientTimer = null; }
  }
  function hostReassert() { orientApply(); battApply(); barApply(); dispApply(); }
  // v1.408.0 (gate r1 adversary W1): the app turns the idle timer back on and restores the brightness whenever it resigns active
  // (a lock, an app switch, Control Center), so after a HIDE the web no longer knows what the host holds (null: unknown) and, on
  // the return, tells it BOTH again, whatever they are; the host also re-applies the last state it was sent when it becomes
  // active (Control Center hides nothing).
  function hostVisibility() {
    if (typeof document === 'undefined') return;
    if (document.hidden) { if (dispOwners.length || dispHold || dispDim) { dispHold = null; dispDim = null; } } else dispApply(); // nothing held: nothing to re-tell (gate r2 S5)
  }
  function hostBindPage() {
    if (orientPageBound || typeof window === 'undefined') return;
    orientPageBound = true;
    try {
      window.addEventListener('pagehide', hostReleaseAll);
      window.addEventListener('pageshow', hostReassert);
      document.addEventListener('visibilitychange', hostVisibility);
    } catch (_) { /* a bare harness */ }
  }
  function orientClaim(owner) {
    if (orientOwners.indexOf(owner) < 0) orientOwners.push(owner);
    hostBindPage();
    orientApply();
  }
  function orientRelease(owner) {
    var i = orientOwners.indexOf(owner);
    if (i >= 0) orientOwners.splice(i, 1);
    orientApply();
  }

  // ==== POCKET MENUS: the controller (Dean 2026-09-24) =======================================
  // The Click family drives a real menu tree with the wheel: rotation moves the
  // highlight (the SAME onMove cursor branch and haptic path the song list uses - no second
  // rotary engine), the center selects/drills in, MENU/Back climbs one level, and a row TAP
  // selects too (phone users). The tree + rows + screens are music-skins.js's pure half; the
  // data (cfg.load) and the play seam (cfg.onPlay / cfg.onShuffleAll) are the VIEW's.
  //
  // State lives HERE, not in the DOM: paint() rebuilds the panel on every track change, chapter
  // roll and autoplay append, so afterPaint() re-draws the menu from this state each time -
  // a repaint never throws you out of a list. The screen is 'np' (Now Playing) or 'menu' (the
  // top of the stack); the v1.231 queue list (Select from Now Playing) stays the engine's own.
  //
  // cfg (music.js): load(node) -> Promise<{items, tracks?, play?}>; onPlay({tracks, index, play});
  // onShuffleAll(); hasCurrent(); currentId(); dataVersion() (bumped when the library changed under
  // the menus - every library level re-loads) and likedVersion() (bumped by a like/unlike - only an
  // open Liked Songs level re-loads). Everything is inert on a skin with no `menus`.
  function createPocketMenu(o) {
    var cfg = o.cfg;
    var panel = o.panel;
    var doc = o.doc;
    var win = o.win;
    var SK = o.SKINS;
    var getSkinId = o.getSkinId;
    var games = o.games || null; // the view's Brick hook {visible, onTap} - main document only (the engine decides)
    var lighting = o.lighting || null; // the engine's pocket-lighting driver (Settings > Lighting; null = no row)
    // Settings > Stay Upright (the Pocket portrait lock, R7): a phone only; the flag is music-skins.js's ft-pocket-sideways
    function uprightAvailable() {
      try { return typeof SK.setPocketSideways === 'function' && doc.documentElement.classList.contains('is-phone'); } catch (_) { return false; }
    }
    function uprightOn() { var ls = null; try { ls = win.localStorage; } catch (_) { ls = null; } return !SK.pocketSideways(ls); }
    var onPreview = typeof o.onPreview === 'function' ? o.onPreview : null; // Extras > Skins: the engine re-skins the panel live (null id = back to the saved skin)
    var onSkinChosen = typeof o.onSkinChosen === 'function' ? o.onSkinChosen : null;
    var previewShown = null;   // the skin id the LCD is previewing right now (null = the saved one)
    var destroyed = false;
    var stack = [];
    var builtFor = null;       // the menu style the stack was built for (a skin pick can change it)
    var lastCurrent = null;    // the current id the last paint saw (the per-advance follow seam)
    var npArt = '';            // the playing track's art (the split screen's fallback image)
    var artTimer = null;
    var artShown = '';         // the image the split screen currently shows (no re-fade on a repaint)
    var rowH = 0;              // the measured row height (0 until layout exists)
    var viewH = 0;             // the measured list viewport height
    var listRaf = null;
    var dataVer = null;        // the view's library version the loaded levels reflect (cfg.dataVersion)
    var likedVer = null;       // ...and its liked-set version (cfg.likedVersion)

    function style() { try { return (SK && typeof SK.menuStyle === 'function' && SK.menuStyle(getSkinId())) || ''; } catch (_) { return ''; } }
    function hasCurrent() { try { return !!(typeof cfg.hasCurrent === 'function' && cfg.hasCurrent()); } catch (_) { return false; } }
    function currentId() { try { return (typeof cfg.currentId === 'function' && cfg.currentId()) || null; } catch (_) { return null; } }
    // Addendum C: the Extras / Games entry exists only where the game can run - the Brick hook's
    // OWN availability rule (ipod-brick.js visible(): the Click wheel skins with a wheel on this
    // surface), and only when the engine handed the hook over (main document only, the sticker
    // row's v1.270 posture). Never an entry that leads to nothing.
    // v1.344 (W5): Extras > Skins exists wherever the engine can re-skin (main document and pop-out
    // alike: the setting is the main window's) and this skin carries the Click menus.
    function skinsVisible() { try { return !!onSkinChosen && (typeof o.skinsAvailable !== 'function' || !!o.skinsAvailable()) && style() === 'click'; } catch (_) { return false; } }
    // The preview is DERIVED from what is on screen, never held as separate state a path can forget to
    // clear: the highlighted Skins row (when it may preview) or nothing. Every way out of the level - MENU,
    // Now Playing, a dock, destroy - reaches render() or destroy(), and both end here with null.
    function syncPreview() {
      if (!onPreview) return;
      var want = null;
      var pane = (!destroyed && screen === 'menu') ? curPane() : null;
      if (pane && (pane.node.type === 'skins' || pane.node.type === 'skinLine' || pane.node.type === 'skinGen' || (pane.node.type === 'skinSearch' && pane.s && pane.s.focus === 'list')) && !trayUp()) {
        var it = pane.items[pane.cursor];
        if (it && it.action === 'skin' && it.preview) want = it.skinId;
      }
      if (want === previewShown) return;
      previewShown = want;
      try { onPreview(want); } catch (_) { /* view best-effort */ }
    }
    function gamesVisible() {
      if (!games || typeof games.visible !== 'function' || typeof games.onTap !== 'function') return false;
      try { return !!games.visible(); } catch (_) { return false; }
    }
    // Opens on Now Playing when something is loaded; nothing loaded opens on the Main Menu.
    var screen = hasCurrent() ? 'np' : 'menu';

    function makePane(node) {
      return { node: node, title: SK.menuTitle(node, style()), state: 'idle', items: [], tracks: null, play: null,
        cursor: 0, scrollTop: 0, token: 0, playing: false, center: false, letters: false, runs: null };
    }
    function makeLevel(node) {
      return { node: node, pane: 0, panes: [makePane(node)] };
    }
    function isSearch(p) { return !!p && (p.node.type === 'search' || p.node.type === 'skinSearch'); }
    function resetStack() { builtFor = style(); stack = [makeLevel({ type: 'main' })]; }
    resetStack();
    function top() { return stack[stack.length - 1]; }
    function curPane() { var l = top(); return l ? l.panes[l.pane] : null; }
    function isVisible(p) { return screen === 'menu' && curPane() === p; }
    function lcd() { return panel.querySelector('.ip-lcd-in'); }
    function menuEl() { return panel.querySelector('.ip-menuview'); }
    function listEl() { return panel.querySelector('.ip-menuview .ipm-list'); }
    function trayUp() { return !!(doc.body && doc.body.classList && doc.body.classList.contains('mms-tray')); }
    function later(fn, ms) { return win.setTimeout(fn, ms); }
    function cancel(t) { if (t != null) { try { win.clearTimeout(t); } catch (_) { /* ignore */ } } return null; }

    // Gate r1 K2 (qa W1 + adversary W2): the library changed under the menus (a delete/move, a
    // rescan, a chapter edit) - every library-backed level on the stack re-loads when next shown
    // (cursor kept, clamped), and a like/unlike re-loads an open Liked Songs level. Read at EVERY
    // render and before every user action, not only at a skin repaint: a chapter save repaints
    // nothing, and the desktop pop-out's menu can sit open while the main window edits. Returns
    // true when the level ON SCREEN just went stale (the caller re-draws instead of acting on it).
    function readVer(fn) { try { return (typeof fn === 'function') ? fn() : null; } catch (_) { return null; } }
    // gate r2 (qa NEW-1 = adversary W): a re-loaded level puts its highlight back on the SAME item
    // (a track id / a drill node's key), never on the same INDEX - a recency list re-orders itself.
    function identityOf(it) {
      if (!it) return null;
      if (it.id != null) return 'id:' + it.id;
      if (it.node) return 'node:' + it.node.type + ':' + (it.node.key == null ? '' : it.node.key) + ':' + (it.node.artist == null ? '' : it.node.artist);
      return 'label:' + it.label;
    }
    function markStale(pred) {
      stack.forEach(function (l) {
        l.panes.forEach(function (p) {
          if (p.node.type === 'main' || SK.menuStaticItems(p.node, {})) return;
          if (isSearch(p)) { if (pred(p) && p.node.type === 'search' && p.s && p.s.q) scheduleSearch(p); return; } // v1.354: its rows follow the library: ask again
          if (!pred(p)) return;
          if (p.items.length) p.anchor = identityOf(p.items[p.cursor]);
          p.state = 'idle'; p.token += 1; p.items = []; p.tracks = null; p.runs = null;
        });
      });
    }
    function checkData() {
      var ver = readVer(cfg.dataVersion);
      var lver = readVer(cfg.likedVersion);
      var shown = curPane();
      var before = shown ? shown.state : null;
      if (dataVer !== null && ver !== dataVer) markStale(function () { return true; }); // (the drift's pool re-fetches itself: poolFresh)
      else if (likedVer !== null && lver !== likedVer) markStale(function (p) { return p.node.type === 'playlist' && p.node.key === 'liked'; });
      dataVer = ver;
      likedVer = lver;
      var stale = !!(shown && screen === 'menu' && before !== 'idle' && shown.state === 'idle');
      if (stale) clearJump(); // the rows the letters pointed into are gone
      return stale;
    }
    function ensureLoaded(pane) {
      // The Main Menu re-derives every draw: its Now Playing row exists only while a track does,
      // and its Extras/Games row only while the game can run here.
      if (pane.node.type === 'main') {
        pane.items = SK.menuStaticItems(pane.node, { hasCurrent: hasCurrent(), hasPlayOn: !!readVer(cfg.hasPlayOn), hasGames: gamesVisible(), hasSkins: skinsVisible(), style: style() }) || [];
        pane.state = 'ready';
        pane.cursor = Math.max(0, Math.min(pane.items.length - 1, pane.cursor));
        return;
      }
      // Settings > Lighting re-derives every draw too: the check follows the pick, the note the
      // permission answer (the driver's live state, never a copy).
      if (pane.node.type === 'lighting') {
        pane.items = SK.menuLightingItems(lighting ? lighting.state() : null) || [];
        pane.state = 'ready';
        pane.cursor = Math.max(0, Math.min(pane.items.length - 1, pane.cursor));
        return;
      }
      // Extras > Skins re-derives every draw: the check follows the SAVED skin (a pick, or a change from
      // the sticker or Settings), never a copy.
      if (pane.node.type === 'skins' || pane.node.type === 'skinLine' || pane.node.type === 'skinGen') {
        pane.items = SK.menuSkinItems(pane.node, SK.activeSkinId()) || [];
        if (pane.state !== 'ready') { // first draw: open on the saved skin, so entering never previews a stranger
          for (var ci = 0; ci < pane.items.length; ci++) if (pane.items[ci].check) { pane.cursor = ci; break; }
        }
        pane.state = 'ready';
        pane.cursor = Math.max(0, Math.min(pane.items.length - 1, pane.cursor));
        return;
      }
      // v1.354 W4: the search levels hold their own query and strip (pane.s). The skins search re-derives
      // every draw (the registry is local); the library search is filled by runSearch, never by cfg.load.
      if (isSearch(pane)) {
        if (!pane.s) pane.s = { q: '', sc: 0, focus: 'strip', timer: null, err: false };
        if (pane.node.type === 'skinSearch') pane.items = SK.skinSearchItems(pane.s.q, SK.activeSkinId()) || [];
        pane.state = 'ready';
        pane.cursor = Math.max(0, Math.min(pane.items.length - 1, pane.cursor));
        return;
      }
      if (pane.state !== 'idle') return;
      // gate r1 (adversary W2): the row only where the driver can light THIS skin - Click.
      var st = SK.menuStaticItems(pane.node, { hasLighting: !!lighting && style() === 'click', hasGames: gamesVisible(), hasSkins: skinsVisible(), style: style(),
        hasUpright: uprightAvailable(), upright: uprightOn() });
      if (st) { pane.items = st; pane.state = 'ready'; return; }
      pane.state = 'loading';
      var tok = ++pane.token;
      var p;
      try { p = Promise.resolve(cfg.load(pane.node)); } catch (e) { p = Promise.reject(e); }
      p.then(function (res) {
        // post-await: this controller is alive and this is still the pane's newest load.
        if (destroyed || tok !== pane.token) return;
        pane.items = (res && Array.isArray(res.items)) ? res.items : [];
        pane.tracks = (res && Array.isArray(res.tracks)) ? res.tracks : null;
        pane.play = (res && res.play) || null;
        pane.letters = !!(res && res.letters); // the VIEW says these rows are in label order
        pane.runs = null;
        pane.state = pane.items.length ? 'ready' : 'empty';
        // the highlight goes back on the item it was on (the list being played from: on what plays)
        var want = pane.playing && currentId() ? 'id:' + currentId() : pane.anchor;
        pane.anchor = null;
        var at = -1;
        if (want) for (var ai = 0; ai < pane.items.length; ai++) { if (identityOf(pane.items[ai]) === want) { at = ai; break; } }
        if (at >= 0) { pane.cursor = at; pane.center = true; }
        pane.cursor = Math.max(0, Math.min(pane.items.length - 1, pane.cursor));
        if (isVisible(pane)) render();
      }, function () {
        if (destroyed || tok !== pane.token) return;
        pane.state = 'error';
        if (isVisible(pane)) render();
      });
    }
    function emptyTextFor(node) {
      var t = node && node.type;
      if (t === 'artists') return 'No artists yet.';
      if (t === 'recentArtists') return 'No recent artists';
      if (t === 'recentAlbums') return 'No recent albums';
      if (t === 'albums') return 'No albums yet.';
      if (t === 'genres') return 'No genres yet.';
      if (node && node.key === 'liked') return 'Songs you like show up here.';
      return 'No songs yet.';
    }

    // ---- QUICK SCROLL (Dean 2026-09-24): letters on a long alphabetical list ----------------
    // The WHEEL: the engine's own speed signal (its v1.233 step multiplier) is reported once per
    // POINTERMOVE (noteMove); letter mode arms after LETTER_ENGAGE_MOVES fast moves in a row inside
    // ONE gesture (gate r1 Q1: counting detents let one big move arm it, and the count latched
    // across gestures - both seats measured it). From then on a detent jumps to the first row of
    // the next/previous letter present - at most ONE letter per pointermove - until the wheel has
    // been still for LETTER_HOLD_MS (the overlay fades; the highlight stays where it landed). TOUCH: scrolling
    // the list by finger shows a small letter badge at its edge; tapping it (or the big overlay)
    // opens the A-Z picker. Every arm that leaves the list (MENU, Select, a tap, a level change,
    // the screen flipping to Now Playing, a stale reload, destroy) clears all three.
    var LETTER_HOLD_MS = 1000;
    var LETTER_ENGAGE_MOVES = 3;
    var lm = { on: false, fastRun: 0, timer: null, moveJumped: false };
    var badge = { on: false, timer: null };
    var shownLetter = '';
    var gridOpen = false;
    var expectTop = null; // the scrollTop this controller last wrote (its own scroll is not a finger's)
    function runsOf(p) { if (!p.runs) p.runs = SK.menuLetterRuns(p.items); return p.runs; }
    function letterable(p) { return !!(p && screen === 'menu' && style() && SK.menuLetterable(p)); }
    function jumpModel(p) {
      if (!letterable(p)) return null;
      return { letter: shownLetter, overlay: lm.on, badge: badge.on && !lm.on && !gridOpen,
        grid: gridOpen ? SK.menuLetterTargets(runsOf(p)) : null };
    }
    function endLetterMode() {
      lm.timer = cancel(lm.timer);
      lm.on = false; lm.fastRun = 0;
    }
    function clearJump() {
      endLetterMode();
      badge.timer = cancel(badge.timer);
      badge.on = false;
      gridOpen = false;
    }
    // Update ONLY the three layers (a letter step must not rebuild the list or the art pane).
    // gate r1 Q2 (qa W3): the overlay and the badge are PERSISTENT nodes - their `is-on` class and
    // text are toggled in place, so the CSS fade actually runs (a class flip on a freshly parsed
    // node has no before-style: it vanished in one frame). A new pair is born OFF and its style is
    // read once before it can turn on. Only the picker is created / dropped.
    function dropNode(el) { if (el && el.parentNode) el.parentNode.removeChild(el); }
    function setLayer(el, on, letter) {
      if (el.textContent !== letter && (on || !el.classList.contains('is-on'))) el.textContent = letter;
      el.classList.toggle('is-on', !!on);
      if (on) el.removeAttribute('tabindex'); else el.setAttribute('tabindex', '-1');
    }
    function applyJump() {
      var mv = menuEl();
      var p = curPane();
      if (!mv || !p) return;
      var model = jumpModel(p);
      var ov = mv.querySelector(':scope > .ipm-letter');
      var bd = mv.querySelector(':scope > .ipm-badge');
      var gr = mv.querySelector(':scope > .ipm-grid');
      if (!model) { dropNode(ov); dropNode(bd); dropNode(gr); return; }
      if (!ov || !bd) {
        dropNode(ov); dropNode(bd);
        var w0 = doc.createElement('div');
        w0.innerHTML = SK.renderMenuJump({ letter: model.letter, overlay: false, badge: false, grid: null });
        ov = w0.querySelector('.ipm-letter'); bd = w0.querySelector('.ipm-badge');
        mv.appendChild(ov); mv.appendChild(bd);
        void ov.offsetWidth; // commit the OFF style, so the first turn-on fades in
      }
      setLayer(ov, model.overlay, model.letter);
      setLayer(bd, model.badge, model.letter);
      if (model.grid && !gr) {
        var w1 = doc.createElement('div');
        w1.innerHTML = SK.renderMenuJump({ letter: '', overlay: false, badge: false, grid: model.grid });
        mv.appendChild(w1.querySelector('.ipm-grid'));
      } else if (!model.grid && gr) {
        dropNode(gr);
      }
    }
    function armLetterHold() {
      lm.timer = cancel(lm.timer);
      lm.timer = later(function () { lm.timer = null; if (destroyed) return; endLetterMode(); applyJump(); }, LETTER_HOLD_MS);
    }
    function letterStep(p, dir) {
      var runs = runsOf(p);
      var to = SK.menuLetterJump(runs, p.cursor, dir);
      var moved = to !== p.cursor;
      p.cursor = to;
      scrollCursorIntoView(p, true);
      renderList();
      scheduleArt();
      shownLetter = SK.menuLetterAt(runs, p.cursor);
      armLetterHold();
      applyJump();
      return moved ? 1 : 0;
    }
    function openGrid() {
      var p = curPane();
      if (!letterable(p)) return;
      endLetterMode();
      badge.timer = cancel(badge.timer); badge.on = false;
      gridOpen = true;
      applyJump();
    }
    function closeGrid() { if (!gridOpen) return; gridOpen = false; applyJump(); }
    function pickLetter(i) {
      var p = curPane();
      gridOpen = false;
      if (!p || !(i >= 0 && i < p.items.length)) { applyJump(); return; }
      p.cursor = i;
      scrollCursorIntoView(p, true);
      renderList();
      scheduleArt();
      shownLetter = SK.menuLetterAt(runsOf(p), i);
      applyJump();
    }
    function showBadge(p, list) {
      if (!letterable(p) || lm.on || gridOpen) return;
      var topRow = (rowH > 0) ? Math.floor(list.scrollTop / rowH) : p.cursor;
      shownLetter = SK.menuLetterAt(runsOf(p), Math.max(0, Math.min(p.items.length - 1, topRow)));
      badge.on = true;
      badge.timer = cancel(badge.timer);
      badge.timer = later(function () { badge.timer = null; if (destroyed) return; badge.on = false; applyJump(); }, LETTER_HOLD_MS);
      applyJump();
    }

    function listModel(pane, list) {
      var st = style();
      var sTop = list ? list.scrollTop : pane.scrollTop;
      var w = SK.menuWindow(pane.items.length, pane.cursor, rowH, sTop, viewH);
      var inStrip = isSearch(pane) && !!pane.s && pane.s.focus !== 'list';
      return { style: st, items: pane.items, cursor: inStrip ? -1 : pane.cursor, currentId: currentId(), start: w.start, end: w.end,
        rowH: rowH, state: pane.state, emptyText: isSearch(pane) ? searchEmptyText(pane) : emptyTextFor(pane.node) };
    }
    // ---- SEARCH (v1.354 W4): the typed query, the letter strip, the debounced read ----------------
    var SEARCH_DEBOUNCE_MS = 250;
    function searchEmptyText(pane) {
      var q = pane.s ? pane.s.q : '';
      if (pane.s && pane.s.err) return 'Couldn’t search. Type again to retry.';
      return q ? 'No matches.' : (pane.node.type === 'skinSearch' ? 'Type a skin name.' : 'Type to search your music.');
    }
    function searchModel(pane) {
      if (!(isSearch(pane) && pane.s)) return null;
      var m = { q: pane.s.q, sc: pane.s.sc, focus: pane.s.focus };
      if (pane.s.kb) m.kb = true; // v1.355: only a keyboard-mode level carries it (the strip's model is v1.354's)
      return m;
    }
    function applyStrip() {
      var pane = curPane();
      var bar = panel.querySelector('.ip-menuview .ipm-searchbar');
      var m = searchModel(pane);
      if (!bar || !m || !bar.parentNode) return;
      var w = doc.createElement('div');
      w.innerHTML = SK.renderSearchBar(m);
      bar.parentNode.replaceChild(w.firstChild, bar);
    }
    // Every keystroke bumps the token (a response still in flight is dead on arrival) and restarts the wait;
    // the read itself re-checks, after its await, that it is still the newest query on a live controller.
    function scheduleSearch(pane) {
      var ss = pane.s;
      if (!ss) return;
      ss.timer = cancel(ss.timer);
      var q = ss.q;
      pane.token += 1;
      if (!q) { pane.items = []; pane.tracks = null; pane.play = null; pane.cursor = 0; ss.err = false; return; }
      ss.timer = later(function () {
        ss.timer = null;
        if (destroyed) return;
        var tok = ++pane.token;
        var pr;
        try { pr = Promise.resolve(typeof cfg.search === 'function' ? cfg.search(q) : { items: [] }); } catch (e) { pr = Promise.reject(e); }
        pr.then(function (res) {
          if (destroyed || tok !== pane.token || ss.q !== q) return;
          pane.items = (res && Array.isArray(res.items)) ? res.items : [];
          pane.tracks = (res && Array.isArray(res.tracks)) ? res.tracks : null;
          pane.play = (res && res.play) || null;
          ss.err = false;
          pane.cursor = SK.searchNextStop(pane.items, -1, 1);
          if (pane.cursor < 0) pane.cursor = 0;
          if (!pane.items.length || pane.items[pane.cursor] && pane.items[pane.cursor].info) ss.focus = 'strip';
          if (ss.kb && !kbUp() && ss.focus !== 'list') kbToList(pane); // v1.355: the keyboard is down - the wheel walks these
          if (isVisible(pane)) render();
        }, function () {
          if (destroyed || tok !== pane.token || ss.q !== q) return;
          pane.items = []; pane.tracks = null; ss.err = true; ss.focus = 'strip';
          if (isVisible(pane)) render();
        });
      }, SEARCH_DEBOUNCE_MS);
    }
    function setQuery(pane, q) {
      if (!pane.s || q === pane.s.q) return;
      pane.s.q = q;
      pane.s.focus = 'strip';
      pane.cursor = 0;
      if (pane.node.type === 'search') scheduleSearch(pane);
      render();
    }
    function searchPress(pane) {
      var ss = pane.s;
      if (!ss) return;
      var cell = SK.SEARCH_STRIP[ss.sc] || {};
      if (cell.id === 'go') {
        var first = SK.searchNextStop(pane.items, -1, 1);
        if (first < 0 || !pane.items[first] || pane.items[first].info) return;
        ss.focus = 'list';
        pane.cursor = first;
        render();
        return;
      }
      setQuery(pane, SK.searchEdit(ss.q, cell.id));
    }
    // One wheel detent on a search level: along the strip, or (focus in the results) down/up the rows.
    // Heading rows are never stops; up past the first row hands the wheel back to the strip.
    function searchWheel(pane, delta) {
      var ss = pane.s;
      if (!ss) return 0;
      if (ss.kb && ss.focus !== 'list') { // v1.355: no strip in keyboard mode - the wheel goes straight to the results
        if (!kbToList(pane)) return 0; // nothing to walk: the wheel does nothing (the keyboard stays as it is)
        if (kbUp()) { try { kb.input.blur(); } catch (_) { /* gone */ } }
        render();
        return 1;
      }
      if (ss.focus !== 'list') {
        ss.sc = SK.searchStripStep(ss.sc, delta);
        applyStrip();
        return 1;
      }
      var n = Math.abs(Math.round(delta)) || 1;
      var dir = delta < 0 ? -1 : 1;
      var at = pane.cursor;
      var moved = 0;
      for (var k = 0; k < n; k++) {
        var nx = SK.searchNextStop(pane.items, at, dir);
        if (nx === at) {
          if (dir < 0 && !ss.kb) { ss.focus = 'strip'; applyStrip(); renderList(); syncPreview(); return 1; } // (keyboard mode: the first row is the top)
          break;
        }
        at = nx; moved += 1;
      }
      if (!moved) return 0;
      pane.cursor = at;
      scrollCursorIntoView(pane, false);
      renderList();
      syncPreview();
      scheduleArt();
      return 1;
    }
    // ---- KEYBOARD SEARCH (v1.355, experimental: Settings > Mobile player, off by default) ---------------------
    // With the flag on, Music > Search types with the phone's own keyboard. ONE invisible <input> per controller,
    // in the BODY of the panel's document (W0 measured it: paint() rebuilds the panel, so nothing inside it keeps
    // focus across a track change), laid over the query bar after every render, and focused (preventScroll)
    // inside the very press that opens Search (iOS raises the keyboard only inside a gesture). Typing feeds the
    // existing setQuery seam: one debounce, one fetch path. The Search key, Done or a tap outside put the
    // keyboard down and the wheel walks the results; the center with nothing to act on, or a tap on the bar,
    // brings it back up; MENU leaves Search. Every way out (MENU, Now Playing, a skin change, a dock, destroy)
    // removes the input. The skins search stays on the strip.
    var kb = null; // { input, pane, blurTimer, mo } while a keyboard-mode Search level is on screen
    function kbWanted() { try { return !!(typeof cfg.keyboardSearch === 'function' && cfg.keyboardSearch()); } catch (_) { return false; } }
    function kbUp() { return !!(kb && doc.activeElement === kb.input); }
    // the keyboard is down: the wheel walks the results from their first row (the strip's GO), when there are any
    function kbToList(pane) {
      var f = SK.searchNextStop(pane.items, -1, 1);
      if (f < 0 || !pane.items[f] || pane.items[f].info) return false;
      pane.s.focus = 'list';
      pane.cursor = f;
      return true;
    }
    function kbKey(e) {
      e.stopPropagation(); // the keys typed here are the query's alone: no page shortcut (Space, arrows, Escape) sees them
      // an IME's own confirm is not the Search key: skip a composing keydown, and WebKit's keyCode 229 (its confirm keydown
      // can arrive after compositionend, with isComposing already false)
      if (e.type === 'keydown' && (e.key === 'Enter' || e.keyCode === 13) && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        try { e.target.blur(); } catch (_) { /* gone */ } // the keyboard's Search key: keyboard down
      }
    }
    function kbInput(e) {
      if (!kb || e.target !== kb.input) return;
      if (e.type === 'input' && e.isComposing) return; // an IME word lands on compositionend
      var pane = kb.pane; // (always the pane on screen: kbSync removes the input whenever the level changes)
      if (!pane || !pane.s) return;
      var q = SK.searchFromTyped(kb.input.value);
      if (kb.input.value !== q) kb.input.value = q; // capped or cleaned: the field holds exactly the query
      setQuery(pane, q);
    }
    function kbBlur(e) {
      if (!kb || e.target !== kb.input) return;
      // One turn later: a tap on a result row blurs first and clicks second, and the click must land on the rows
      // it was aimed at (re-drawing them here would swap them out from under it).
      kb.blurTimer = cancel(kb.blurTimer);
      kb.blurTimer = later(function () {
        if (!kb) return;
        kb.blurTimer = null;
        var pane = kb.pane;
        if (destroyed || kbUp() || !pane || curPane() !== pane || screen !== 'menu' || pane.s.focus === 'list') return;
        if (kbToList(pane)) render();
      }, 0);
    }
    function kbCreate() {
      var i = doc.createElement('input');
      i.type = 'text';
      i.id = 'ipm-kb';
      i.className = 'ui-field__input ipm-kb'; // the field primitive: its 16px font is the iOS no-zoom floor
      i.setAttribute('autocomplete', 'off');
      i.setAttribute('autocorrect', 'off');
      i.setAttribute('autocapitalize', 'off');
      i.setAttribute('spellcheck', 'false');
      i.setAttribute('enterkeyhint', 'search');
      i.setAttribute('aria-label', 'Search your music');
      ['keydown', 'keypress', 'keyup'].forEach(function (t) { i.addEventListener(t, kbKey); });
      i.addEventListener('input', kbInput);
      i.addEventListener('compositionend', kbInput);
      i.addEventListener('blur', kbBlur);
      return i;
    }
    function kbPlace() {
      if (!kb) return;
      var bar = panel.querySelector('.ip-menuview .ipm-q');
      if (!bar) return;
      var r = bar.getBoundingClientRect();
      var st = kb.input.style;
      st.left = Math.round(r.left) + 'px';
      st.top = Math.round(r.top) + 'px';
      st.width = Math.round(r.width) + 'px';
      st.height = Math.round(r.height) + 'px';
    }
    function kbRemove() {
      if (!kb) return;
      var k = kb;
      kb = null; // first: the blur this causes is ours, not the user's
      k.blurTimer = cancel(k.blurTimer);
      if (k.mo) { try { k.mo.disconnect(); } catch (_) { /* gone */ } }
      try { win.removeEventListener('resize', kbPlace); } catch (_) { /* a detached fixture window */ }
      try { k.input.blur(); } catch (_) { /* gone */ }
      if (k.input.parentNode) k.input.parentNode.removeChild(k.input);
    }
    // After every render: the input exists exactly while a keyboard-mode Search level is on screen. (The pop-out's tray
    // needs no test here: render() removes the menu view under it, and with it the bar this keys on.)
    function kbSync() {
      var pane = (!destroyed && screen === 'menu' && style()) ? curPane() : null;
      var want = !!(pane && pane.node.type === 'search' && pane.s && pane.s.kb && panel.querySelector('.ip-menuview .ipm-q'));
      if (!want) { kbRemove(); return; }
      if (!kb) {
        kb = { input: kbCreate(), pane: pane, blurTimer: null, mo: null };
        kb.input.value = pane.s.q;
        (doc.body || doc.documentElement).appendChild(kb.input);
        try { win.addEventListener('resize', kbPlace); } catch (_) { /* a detached fixture window */ }
        // the view can empty the panel without a render (a dock): the input goes with it
        var MO = win.MutationObserver;
        if (MO) {
          kb.mo = new MO(function () { if (kb && !panel.querySelector('.ip-menuview .ipm-q')) kbRemove(); });
          try { kb.mo.observe(panel, { childList: true }); } catch (_) { kb.mo = null; }
        }
      }
      kbPlace(); // (a different Search level never reaches here with the old input: leaving a level re-renders and removes it)
    }
    function kbFocus() {
      if (!kb) return;
      kbPlace();
      try { kb.input.focus({ preventScroll: true }); } catch (_) { /* gone */ }
    }
    // Re-draw ONLY the rows (a scroll or a cursor step), keeping the list's own scroll offset.
    function renderList() {
      var pane = curPane();
      var list = listEl();
      if (!pane || !list) return;
      list.innerHTML = SK.renderMenuList(listModel(pane, list));
      if (typeof o.marquee === 'function') o.marquee();
    }
    function measure() {
      var list = listEl();
      if (!list) return;
      var r = list.querySelector('.ipm-row:not(.ipm-skel)');
      var h = r ? r.offsetHeight : 0;
      var vh = list.clientHeight;
      var changed = (h > 0 && h !== rowH) || (vh > 0 && vh !== viewH);
      if (h > 0) rowH = h;
      if (vh > 0) viewH = vh;
      return changed;
    }
    function scrollCursorIntoView(pane, center) {
      var list = listEl();
      if (!list || !(rowH > 0) || !(viewH > 0)) return;
      var t = pane.cursor * rowH;
      if (center) list.scrollTop = Math.max(0, t - (viewH / 2) + (rowH / 2));
      else if (t < list.scrollTop) list.scrollTop = t;
      else if (t + rowH > list.scrollTop + viewH) list.scrollTop = t + rowH - viewH;
      pane.scrollTop = list.scrollTop;
      expectTop = list.scrollTop;
    }
    function render() {
      if (destroyed) return;
      checkData();
      var host = lcd();
      var st = style();
      var old = menuEl();
      var np = panel.querySelector('.ip-np');
      // gate r1 (qa S6): the pop-out's Nano tray has no wheel and shows Now Playing only - never
      // draw a menu (or its title) there, whatever screen the controller holds.
      if (!st || !host || screen !== 'menu' || trayUp()) {
        clearJump();
        stopSlides();
        artTimer = cancel(artTimer); // no art to settle on a screen that shows none
        if (old && old.parentNode) old.parentNode.removeChild(old);
        panel.classList.remove('mms-menumode');
        if (np && !panel.classList.contains('mms-listmode')) np.textContent = 'Now Playing';
        syncPreview();
        kbSync(); // v1.355: no menu on screen - no keyboard-search input
        return;
      }
      var pane = curPane();
      ensureLoaded(pane);
      var art = st === 'click' ? artFor(pane) : '';
      var v = Object.assign(listModel(pane, null), {
        title: pane.title, root: stack.length === 1,
        art: art && art === artShown ? art : '', artIn: !!art && art === artShown,
        jump: null, // the layers are applyJump()'s (persistent nodes, below)
        aboutName: pane.node.type === 'about' ? SK.menuTitle({ type: 'main' }, st) : '',
        search: searchModel(pane),
      });
      var wrap = doc.createElement('div');
      wrap.innerHTML = SK.renderMenuView(st, v);
      var el = wrap.firstChild;
      if (old && old.parentNode && st === 'click' && old.classList.contains('ipm-click')) {
        // Addendum E: patch the Click screen IN PLACE around its art pane - the cover drift's
        // layers live there, and re-creating the pane would restart (or kill) a running drift.
        old.className = el.className;
        var ol = old.querySelector('.ipm-lpane');
        var nl = el.querySelector('.ipm-lpane');
        if (ol && nl) ol.parentNode.replaceChild(nl, ol);
        var kids = Array.prototype.slice.call(old.children);
        // the split (its art pane) and the two fade layers stay; everything else is redrawn
        kids.forEach(function (c) { if (!c.classList.contains('ipm-split') && !c.classList.contains('ipm-letter') && !c.classList.contains('ipm-badge')) old.removeChild(c); });
        Array.prototype.slice.call(el.children).forEach(function (c) { if (!c.classList.contains('ipm-split')) old.appendChild(c); });
      } else if (old && old.parentNode) {
        old.parentNode.replaceChild(el, old);
      } else {
        host.appendChild(el);
      }
      panel.classList.add('mms-menumode');
      if (np) np.textContent = pane.title;
      var list = listEl();
      if (list) { list.scrollTop = pane.scrollTop; expectTop = list.scrollTop; }
      // The first frame knows no geometry: measure, then re-window against the real rows.
      if (measure() || pane.center) {
        scrollCursorIntoView(pane, pane.center);
        pane.center = false;
        renderList();
      }
      applyJump();
      syncSlides();
      syncPreview();
      kbSync(); // v1.355: keyboard search - the input follows the level on screen and the bar's place
      if (typeof o.marquee === 'function') o.marquee();
    }

    // ---- the split screen's art (Click): the highlighted item's own image, eased in ----
    function artFor(pane) {
      var it = pane && pane.items[pane.cursor];
      return (it && it.art) || npArt || '';
    }
    function scheduleArt(delay) {
      artTimer = cancel(artTimer);
      if (style() !== 'click' || screen !== 'menu' || slide.on) return;
      // a spin moves the cursor several rows a second - only the row it SETTLES on loads art.
      artTimer = later(function () { artTimer = null; applyArt(); }, delay == null ? 140 : delay);
    }
    function applyArt() {
      if (destroyed || slide.on) return;
      var box = panel.querySelector('.ip-menuview .ipm-art');
      if (!box) return;
      var u = artFor(curPane());
      if (u === artShown && box.querySelector('.ipm-art-img')) return;
      artShown = u;
      if (!u) { box.innerHTML = ''; return; }
      var img = doc.createElement('img');
      img.className = 'ipm-art-img';
      img.alt = '';
      // reveal-once, both axes: a decoded image eases in; a failed one is dropped (the pane's
      // own backdrop shows) - never a broken-image glyph, never a stuck invisible frame.
      img.addEventListener('load', function () { img.classList.add('is-in'); }, { once: true });
      img.addEventListener('error', function () { if (img.parentNode) img.parentNode.removeChild(img); if (artShown === u) artShown = ''; }, { once: true });
      img.src = u;
      box.innerHTML = '';
      box.appendChild(img);
    }

    // ---- Addendum E: the cover DRIFT on the menu levels (Click) -----------------------------
    // Dean, paraphrased: on the real players the art gently moves from right to left ... in some of the views, like
    // the main views that are not the album that you picked". The 6G/7G main menus ran a slow
    // slideshow of random covers in the right pane: each cover pans gently (a CSS transform
    // transition on the image layer), then crossfades (opacity) to the next. Cheap by rule (the
    // ambient-mode lesson - a big animated layer blacked out video on iPhone): ONLY the pane's
    // own img layers animate, only transform + opacity, at most two stacked (the one showing +
    // the next, preloaded INVISIBLE in the pane before its fade so a slow network never shows a
    // blank pane). Runs only while it can be seen: a non-item level, the menu screen, not the tray,
    // the panel up, the document visible; every other state STOPS it (timers cleared, layers
    // dropped) and the next render/visibility change restarts it. Reduced motion: one still cover.
    // No covers in the library = today's pane (the playing track's art).
    var SLIDE_MS = 9000;   // one cover's time on screen (its drift runs a little longer in CSS)
    var FADE_MS = 1300;    // the crossfade, a little over the CSS opacity transition
    var slide = { on: false, box: null, cur: null, next: null, nextReady: false, due: false, timer: null, fadeTimer: null,
      pool: null, poolVer: null, poolReq: 0, gen: 0 };
    // gate r1 (qa S6): the covers were fetched for the library version the view reports; a newer
    // version re-fetches them (the drift keeps its current cover meanwhile - never freezes).
    function poolFresh() { return slide.pool !== null && slide.poolVer === readVer(cfg.dataVersion); }
    function fetchPool(then) {
      if (typeof cfg.coverPool !== 'function') return;
      var req = ++slide.poolReq;
      var ver = readVer(cfg.dataVersion);
      var pr;
      try { pr = Promise.resolve(cfg.coverPool()); } catch (e) { pr = Promise.reject(e); }
      pr.then(function (urls) {
        if (destroyed || req !== slide.poolReq) return;
        slide.pool = Array.isArray(urls) ? urls.slice() : [];
        slide.poolVer = ver;
        if (then) then();
      }, function () { if (req === slide.poolReq && !slide.pool) slide.poolVer = null; });
    }
    function reducedMotion() {
      try { return !!(win.matchMedia && win.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (_) { return false; }
    }
    function slidesWanted() {
      var p = curPane();
      // gate r1 Q4 (adversary W3): a game holding the wheel (Brick from Extras) covers the LCD -
      // the drift pauses under it and restarts when the takeover is released.
      var held = false;
      try { held = !!(typeof o.takeoverLive === 'function' && o.takeoverLive()); } catch (_) { held = false; }
      var frozen = false; // v1.408.0: Hold's dimmed stage (nothing moves under it)
      try { frozen = !!(typeof o.frozen === 'function' && o.frozen()); } catch (_) { frozen = false; }
      return !!(!destroyed && style() === 'click' && screen === 'menu' && !trayUp() && p && !SK.menuIsItemLevel(p.node) &&
        panel.classList.contains('mms-full') && !panel.hidden && !doc.hidden && !held && !frozen);
    }
    function stopSlides() {
      slide.timer = cancel(slide.timer);
      slide.fadeTimer = cancel(slide.fadeTimer);
      slide.gen += 1;
      [slide.cur, slide.next].forEach(function (img) { if (img && img.parentNode) img.parentNode.removeChild(img); });
      if (slide.box) {
        var left = slide.box.querySelectorAll('.ipm-slide');
        for (var i = 0; i < left.length; i++) left[i].parentNode.removeChild(left[i]);
      }
      var wasOn = slide.on;
      slide.on = false; slide.box = null; slide.cur = null; slide.next = null; slide.nextReady = false; slide.due = false;
      if (wasOn) { artShown = ''; }
    }
    function pickCover() {
      var pool = slide.pool || [];
      var curU = slide.cur ? slide.cur.getAttribute('src') : '';
      var choices = pool.filter(function (u) { return u !== curU; });
      if (!choices.length) return pool.length && !slide.cur ? pool[0] : '';
      return choices[Math.floor(Math.random() * choices.length)];
    }
    function preloadNext() {
      if (!slide.on || slide.next) return;
      var u = pickCover();
      if (!u) return;
      var gen = slide.gen;
      var img = doc.createElement('img');
      img.className = 'ipm-slide';
      img.alt = '';
      img.addEventListener('load', function () {
        if (gen !== slide.gen || slide.next !== img) return;
        slide.nextReady = true;
        if (slide.due) swapSlide();
      }, { once: true });
      img.addEventListener('error', function () {
        if (gen !== slide.gen || slide.next !== img) return;
        if (img.parentNode) img.parentNode.removeChild(img);
        slide.next = null; slide.nextReady = false;
        slide.pool = (slide.pool || []).filter(function (x) { return x !== u; }); // never retry a dead cover
        // gate r1 (adversary S4): EVERY cover failed and none is showing -> today's pane, not a blank
        if (!slide.cur && !slide.pool.length) { stopSlides(); scheduleArt(0); return; }
        preloadNext();
      }, { once: true });
      slide.next = img;
      slide.nextReady = false;
      img.src = u;
      slide.box.appendChild(img); // invisible (no .is-on) until its fade
    }
    function swapSlide() {
      if (!slidesWanted() || !slide.box || !slide.box.isConnected) { stopSlides(); if (!destroyed) scheduleArt(0); return; }
      if (!poolFresh()) fetchPool(null); // a library change: new covers for the NEXT swaps
      if (!slide.next || !slide.nextReady) { slide.due = true; if (!slide.next) preloadNext(); return; }
      slide.due = false;
      var gen = slide.gen;
      var incoming = slide.next;
      var outgoing = slide.cur || slide.box.querySelector('.ipm-art-img');
      slide.next = null; slide.nextReady = false;
      slide.cur = incoming;
      var still = reducedMotion();
      var raf = win.requestAnimationFrame ? win.requestAnimationFrame.bind(win) : function (cb) { return later(cb, 16); };
      // the incoming layer paints once at its start state, THEN turns on (so it fades + drifts).
      // gate r1 Q2 (adversary W4): a cached cover can land before the node's first style
      // resolution - read its style FIRST, or the class flip snaps to the end state.
      raf(function () {
        if (gen !== slide.gen) return;
        void incoming.offsetWidth;
        incoming.classList.add('is-on');
        if (!still) incoming.classList.add('is-drift');
        if (outgoing) { outgoing.classList.remove('is-on'); outgoing.classList.remove('is-in'); }
      });
      slide.fadeTimer = cancel(slide.fadeTimer);
      slide.fadeTimer = later(function () {
        slide.fadeTimer = null;
        if (gen !== slide.gen) return;
        if (outgoing && outgoing.parentNode && outgoing !== slide.cur) outgoing.parentNode.removeChild(outgoing);
        if (!still) preloadNext(); // the next cover loads while this one drifts
      }, FADE_MS);
      slide.timer = cancel(slide.timer);
      if (!still) slide.timer = later(function () { slide.timer = null; if (gen === slide.gen) swapSlide(); }, SLIDE_MS);
    }
    function startSlides(box) {
      slide.on = true;
      slide.box = box;
      artTimer = cancel(artTimer);
      slide.due = true;
      preloadNext();
    }
    function syncSlides() {
      if (!slidesWanted()) {
        var was = slide.on;
        stopSlides();
        if (was || style() === 'click') scheduleArt(0);
        return;
      }
      var box = panel.querySelector('.ip-menuview .ipm-art');
      if (!box) { stopSlides(); return; }
      if (slide.on && slide.box === box) return; // already drifting in this pane
      if (slide.on) stopSlides();
      if (poolFresh() && slide.pool.length) { startSlides(box); return; }
      scheduleArt(0); // today's pane while the covers load (or when there are none)
      if (poolFresh()) return;
      fetchPool(function () { if (slide.pool.length) syncSlides(); });
    }

    // ---- navigation ----
    function setCursor(i) {
      var pane = curPane();
      if (!pane || !pane.items.length) return;
      // gate r1 (qa S2): a trailing read-only row (Lighting's note) is never a wheel stop - the
      // highlight would vanish there and Select would do nothing. Clamp to the last option.
      var last = pane.items.length - 1;
      while (last > 0 && pane.items[last] && pane.items[last].info) last -= 1;
      pane.cursor = Math.max(0, Math.min(last, i));
      scrollCursorIntoView(pane, false);
      renderList();
      syncPreview();
      scheduleArt();
    }
    // v1.351: a speaker with nothing loaded has nothing to show on Now Playing - land on the Main menu, cursor on Music.
    function landOnMusic() {
      resetStack();
      screen = 'menu';
      clearJump();
      var pane = curPane();
      ensureLoaded(pane);
      for (var k = 0; k < pane.items.length; k++) {
        if (pane.items[k] && pane.items[k].node && pane.items[k].node.type === 'music') { pane.cursor = k; break; }
      }
      render();
    }
    // Where a speaker choice lands (a pick in Speakers, or v1.356's resume on launch): false = the speaker has
    // nothing loaded, so the Main menu with the cursor on Music; anything else = Now Playing.
    function landAfterPlayOn(landed) {
      if (landed === false) { landOnMusic(); return; }
      showNowPlaying();
    }
    function showNowPlaying() {
      screen = 'np';
      clearJump();
      render();
      // the Now Playing lines were display:none while the menu was up, so the marquee measured
      // nothing at the last paint - let the engine re-measure them now that they show.
      if (typeof o.onShowNowPlaying === 'function') { try { o.onShowNowPlaying(); } catch (_) { /* best-effort */ } }
    }
    function activate(i) {
      var lvl = top();
      var pane = curPane();
      if (!lvl || !pane) return;
      if (pane.state === 'error') { pane.state = 'idle'; render(); return; } // the center retries a failed load
      var it = pane.items[i];
      if (!it) return;
      if (it.info) return; // About's rows are read-only
      pane.cursor = i;
      clearJump();
      if (it.node) {
        stack.push(makeLevel(it.node));
        // v1.355: keyboard search (flag read NOW, so Settings needs no reload) - the level opens in keyboard mode
        // and the input takes focus inside this same press, the only moment iOS will raise the keyboard
        var kbOpen = it.node.type === 'search' && kbWanted();
        if (kbOpen) curPane().s = { q: '', sc: 0, focus: 'strip', timer: null, err: false, kb: true };
        render();
        if (kbOpen) kbFocus();
        return;
      }
      if (it.action === 'nowplaying') { showNowPlaying(); return; }
      if (it.action === 'volume') { // v1.353: Speakers > Volume - Now Playing with the volume bar up
        showNowPlaying();
        if (typeof o.onVolume === 'function') { try { o.onVolume(); } catch (_) { /* best-effort */ } }
        return;
      }
      if (it.action === 'playon') {
        // v1.348 Listen Control: pick where the music plays (this device, or a PC that is listening).
        var landed = true;
        try { if (typeof cfg.onPlayOn === 'function') landed = cfg.onPlayOn(it.target || null); } catch (_) { /* view best-effort */ }
        landAfterPlayOn(landed);
        return;
      }
      if (it.action === 'shuffle') {
        try { if (typeof cfg.onShuffleAll === 'function') cfg.onShuffleAll(); } catch (_) { /* view best-effort */ }
        showNowPlaying();
        return;
      }
      if (it.action === 'radio') { // v1.368.0: a level's "Start radio" row (an artist, an album, a genre); v1.378.0: a Radio level's station row (its name rides)
        try { if (typeof cfg.onStartRadio === 'function') cfg.onStartRadio(it.seed, it.stationName); } catch (_) { /* view best-effort */ }
        showNowPlaying();
        return;
      }
      if (it.action === 'upright') { // Settings > Stay Upright (the Pocket portrait lock, R7): flip it, re-list the level
        try { SK.setPocketSideways(uprightOn(), win); } catch (_) { /* storage best-effort */ }
        var up = curPane();
        if (up) up.state = 'idle';
        render();
        return;
      }
      if (it.action === 'lighting') {
        // Settings > Lighting: the pick is stored and (on iOS) motion access is asked for INSIDE this
        // tap (the delegated click reaches here synchronously, so the user activation is live). The
        // level stays up; the check moves now, a note row appears once the answer is in.
        if (!lighting) { render(); return; }
        var pr = null;
        try { pr = lighting.choose(it.value); } catch (_) { pr = null; }
        render();
        Promise.resolve(pr).then(function () {
          if (destroyed) return;
          var p2 = curPane();
          if (p2 && p2.node.type === 'lighting' && screen === 'menu') render();
        }, function () { /* the driver's promise never rejects; belt-and-braces */ });
        return;
      }
      if (it.action === 'skin') {
        // Extras > Skins: Select SAVES the highlighted skin (the same per-device ft-music-skin the sticker and
        // Settings write). The preview and the saved skin are now one, so the LCD keeps what it shows.
        if (!onSkinChosen || typeof SK.setActiveSkin !== 'function') { render(); return; }
        previewShown = null; // the engine's onSkinChosen drops its preview in the same breath as the repaint (no flash of the old skin)
        SK.setActiveSkin(it.skinId);
        try { onSkinChosen(it.skinId); } catch (_) { /* view best-effort */ }
        return;
      }
      if (it.action === 'brick') {
        // Addendum C: the SAME launch v1.270's sticker Brick row made (that row went in v1.333; the view's hook: it mounts
        // the game on this engine's LCD and hands it the wheel). MENU, a repaint, a dock, a skin
        // switch and the view dying all end it through the existing v1.270 release; the menu
        // underneath stays on this level, so MENU out of the game lands back on Games.
        if (!gamesVisible()) { render(); return; }
        try { games.onTap(); } catch (_) { /* view best-effort */ }
        return;
      }
      if (it.song) {
        // the pane a song was chosen from is the PLAYING context: its cursor follows the queue
        // as it advances (afterPaint), so MENU from Now Playing lands on the song that plays.
        stack.forEach(function (l) { l.panes.forEach(function (p) { p.playing = false; }); });
        pane.playing = true;
        lastCurrent = null;
        try { if (typeof cfg.onPlay === 'function') cfg.onPlay({ tracks: pane.tracks || [], index: it.trackIndex, play: pane.play }); } catch (_) { /* view best-effort */ }
        showNowPlaying();
      }
    }
    // The v1.311 "re-register at EVERY advance" rule for a display that advances without a
    // reload: a chaptered album rolls its chapter (and a queue advances its track) through
    // paint(), so this runs at each advance and moves the playing list's cursor onto what now
    // plays. Keyed on the id, never a position (a later append or a sort never fools it).
    // Gate r1 K1 (adversary W1): never move the highlight of the list ON SCREEN - the device never
    // does, and a highlight that jumps as the track ends turns the next center press into a replay
    // of the wrong song (the v1.104 wrong-track class, timed by track length). The visible list
    // moves only its speaker mark (render reads currentId) and keeps the row you parked on. A list
    // off screen - the playing list is a leaf level, so off screen means Now Playing is up - follows
    // at once and is re-centred on the playing row when MENU brings it back.
    function followCurrent() {
      var cur = currentId();
      if (cur === lastCurrent) return;
      lastCurrent = cur;
      // gate r1 (qa S8): a new track is a new listen - the "recent" lists NOT on screen re-load
      // when next shown (the one on screen keeps its rows under your finger), their highlight put
      // back by identity (gate r2). The list being PLAYED FROM is never re-loaded here: it mirrors
      // the queue, and the follow below moves its highlight onto what plays (the K1 rule).
      markStale(function (p) { return !isVisible(p) && !p.playing && (p.node.type === 'recentArtists' || p.node.type === 'recentAlbums' || (p.node.type === 'playlist' && p.node.key === 'recent-played')); });
      if (!cur) return;
      stack.forEach(function (l) {
        l.panes.forEach(function (p) {
          if (!p.playing || isVisible(p)) return;
          for (var i = 0; i < p.items.length; i++) {
            if (p.items[i] && p.items[i].id === cur) { p.cursor = i; p.center = true; break; }
          }
        });
      });
    }
    function onScroll(e) {
      var list = listEl();
      if (!list || e.target !== list) return;
      var pane = curPane();
      if (pane) pane.scrollTop = list.scrollTop;
      // a FINGER's scroll (not one this controller wrote) shows the letter badge at the edge
      if (pane && !(expectTop !== null && Math.abs(list.scrollTop - expectTop) <= 1)) { expectTop = null; showBadge(pane, list); }
      if (listRaf != null) return;
      var raf = (win && win.requestAnimationFrame) ? win.requestAnimationFrame.bind(win) : function (cb) { return win.setTimeout(cb, 16); };
      listRaf = raf(function () { listRaf = null; if (!destroyed) { measure(); renderList(); } });
    }

    return {
      // the style the CURRENT skin carries ('' = no menus: every hook below declines)
      active: function () { return !!style(); },
      isMenuMode: function () { return !!style() && screen === 'menu'; },
      // quick scroll: is the wheel in letter mode right now? (the engine's haptic path reads it)
      inLetterMode: function () { return !!(lm.on && letterable(curPane())); },
      // v1.333 (gate r1 W2, both seats): a strength picked OUTSIDE the menu (the sticker's Lighting chips)
      // re-draws Settings > Lighting if it is the level on the LCD, so its check follows the pick
      refreshLighting: function () {
        if (destroyed || !style()) return;
        var p = curPane();
        if (p && p.node.type === 'lighting' && screen === 'menu') render();
      },
      // after every paint(): rebuild on a style change, follow the advance, re-draw.
      afterPaint: function (ctx) {
        if (style() !== builtFor) { clearJump(); stopSlides(); resetStack(); }
        npArt = (ctx && ctx.track && ctx.track.artUrl) || '';
        followCurrent();
        render();
      },
      // MENU: the A-Z picker closes first; then Now Playing climbs to the menu you came from; a
      // list climbs one level; the Main Menu declines (false) so the engine docks - the way out.
      onMenu: function () {
        if (!style()) return false;
        if (gridOpen && screen === 'menu') { closeGrid(); return true; }
        clearJump();
        if (screen !== 'menu') { screen = 'menu'; render(); return true; }
        var sp = curPane();
        if (isSearch(sp) && sp.s && !sp.s.kb) { // MENU undoes the search first: results -> strip, then one letter at a time (keyboard mode: MENU leaves)
          if (sp.s.focus === 'list') { sp.s.focus = 'strip'; applyStrip(); renderList(); syncPreview(); return true; }
          if (sp.s.q) { setQuery(sp, SK.searchEdit(sp.s.q, 'del')); return true; }
        }
        if (stack.length > 1) { stack.pop(); render(); return true; }
        return false;
      },
      onSelect: function () {
        if (!style() || screen !== 'menu') return false;
        if (gridOpen) { closeGrid(); return true; }
        if (checkData()) { render(); return true; } // a stale level re-loads; never act on its old rows
        var p = curPane();
        if (isSearch(p) && p.s && p.s.focus !== 'list') { if (p.s.kb) kbFocus(); else searchPress(p); return true; } // v1.355: keyboard mode, nothing to act on - the keyboard comes back up
        activate(p ? p.cursor : 0);
        return true;
      },
      // A new wheel gesture: the fast-move count starts again (never latched across a lift).
      onGestureStart: function () { lm.fastRun = 0; },
      // ONE call per pointermove in cursor mode: was this move fast (the engine's own band)?
      noteMove: function (fast) {
        lm.moveJumped = false;
        var p = curPane();
        if (!letterable(p)) { lm.fastRun = 0; return; }
        if (fast) lm.fastRun += 1; else if (!lm.on) lm.fastRun = 0;
        if (!lm.on && lm.fastRun >= LETTER_ENGAGE_MOVES) { lm.on = true; badge.timer = cancel(badge.timer); badge.on = false; }
      },
      // One wheel detent. Returns how many LETTERS it crossed (the engine ticks the haptic).
      moveCursor: function (delta) {
        if (checkData()) { render(); return 0; }
        var p = curPane();
        if (!p) return 0;
        if (gridOpen) closeGrid();
        if (isSearch(p)) return searchWheel(p, delta);
        if (lm.on && letterable(p)) {
          if (lm.moveJumped) return 0; // one letter per pointermove, however far the finger went
          lm.moveJumped = true;
          return letterStep(p, delta > 0 ? 1 : -1);
        }
        setCursor(p.cursor + delta);
        return 0;
      },
      // v1.356: a phone that came back attached to its speaker lands where a pick of it lands (hasTrack false = idle)
      landPlayOn: function (hasTrack) {
        if (destroyed || !style()) return false;
        landAfterPlayOn(hasTrack === false ? false : true);
        return true;
      },
      // the "on <device>" badge: open Main > Speakers (the same level the menu row opens)
      openPlayOn: function () {
        stack = stack.slice(0, 1);
        stack.push(makeLevel({ type: 'playon' }));
        screen = 'menu';
        render();
      },
      onItemTap: function (i) {
        if (screen !== 'menu') return;
        if (checkData()) { render(); return; }
        var tp = curPane();
        if (isSearch(tp) && tp.s && tp.items[i] && !tp.items[i].info) tp.s.focus = 'list';
        activate(i);
      },
      // quick scroll's taps (the overlay/badge open the picker, a letter jumps, a tap outside
      // closes it). True = consumed. ANY other tap while the picker is open only closes it.
      onPanelClick: function (e) {
        if (!style() || screen !== 'menu') return false;
        var t = e.target;
        var st0 = t.closest('[data-skin-strip]');
        var sp0 = curPane();
        // v1.355: a tap on the keyboard-search bar brings the keyboard up, inside this click (the gesture iOS needs). The
        // input itself takes no taps (pointer-events:none), so an overlay over the bar (the sticker menu) keeps its own.
        if (isSearch(sp0) && sp0.s && sp0.s.kb && t.closest('[data-skin-searchbar]')) { kbFocus(); return true; }
        if (st0 && isSearch(sp0) && sp0.s) {
          clearJump();
          sp0.s.sc = Math.max(0, Math.min(SK.SEARCH_STRIP.length - 1, parseInt(st0.getAttribute('data-skin-strip'), 10) || 0));
          searchPress(sp0);
          return true;
        }
        var lt = t.closest('[data-skin-letter]');
        if (lt) { pickLetter(parseInt(lt.getAttribute('data-skin-letter'), 10)); return true; }
        if (t.closest('[data-skin-letters]')) { openGrid(); return true; }
        if (!gridOpen) return false;
        if (t.closest('[data-skin-lettergrid]')) return true; // the picker's own dead space
        // gate r1 (adversary S2): the tap that closes the picker does nothing else - never a
        // play/pause, a skip or a row under it.
        closeGrid();
        return true;
      },
      onScroll: onScroll,
      // the document's visibility changed: the drift stops while hidden, restarts on return.
      onVisibility: function () { if (destroyed) return; if (doc.hidden) stopSlides(); else syncSlides(); },
      // a wheel takeover (Brick) started or ended: the drift pauses under it / resumes after.
      onTakeover: function () { if (destroyed || !style()) return; syncSlides(); },
      // test/diagnostic seam: the live state, read-only copies.
      state: function () {
        var p = curPane();
        return { screen: screen, depth: stack.length, title: p ? p.title : '', node: p ? p.node : null,
          cursor: p ? p.cursor : -1, count: p ? p.items.length : 0, loadState: p ? p.state : '', pane: top() ? top().pane : 0,
          letterMode: lm.on, letter: shownLetter, badge: badge.on, grid: gridOpen,
          slides: slide.on, slideTimers: (slide.timer != null ? 1 : 0) + (slide.fadeTimer != null ? 1 : 0),
          timers: (lm.timer != null ? 1 : 0) + (badge.timer != null ? 1 : 0) + (artTimer != null ? 1 : 0) +
            (slide.timer != null ? 1 : 0) + (slide.fadeTimer != null ? 1 : 0) };
      },
      destroy: function () {
        destroyed = true;
        kbRemove(); // v1.355
        stack.forEach(function (l) { l.panes.forEach(function (pp) { if (pp.s) pp.s.timer = cancel(pp.s.timer); }); });
        syncPreview(); // a level torn down mid-preview hands the panel back to the saved skin
        artTimer = cancel(artTimer);
        clearJump();
        stopSlides();
        slide.poolReq += 1;
        if (listRaf != null) { try { (win.cancelAnimationFrame || win.clearTimeout).call(win, listRaf); } catch (_) { /* ignore */ } listRaf = null; }
      },
    };
  }

  // ---- v1.408.0 HOLD (plan docs/exec-plans/completed/2026-11-15-ipod-hold-switch.md, W2; Dean's R3 / R6 / R8) ----------------
  // The real player's Hold switch on the phone's Click full player. While Hold is on, ONE capture-phase listener per event type
  // on the WINDOW (the first stop of every event's path; registered only while Hold is on, so no global non-passive touch
  // listener lives otherwise) swallows every way a finger, a mouse, a trackpad or a keyboard reaches the page - except the
  // Hold switch itself. A touch anywhere else only WAKES the screen (W3). The lock-screen / Control Center controls (the Media
  // Session's action handlers) and the hardware volume buttons are not DOM events, so nothing here can reach them (R6). A
  // long press needs no listener of its own: every long-press menu (interaction.js, the one home of the menu event, D6) starts
  // from a press this swallows, and the swallowed touchstart is what keeps the browser's own press-and-hold menu shut.
  var HOLD_EVENTS = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'touchstart', 'touchmove', 'touchend', 'touchcancel',
    'mousedown', 'mousemove', 'mouseup', 'click', 'dblclick', 'auxclick', 'wheel', 'keydown', 'keypress', 'keyup',
    'gesturestart', 'gesturechange', 'gestureend', 'selectstart', 'dragstart'];
  // the presses that wake the screen (a touch, a click, a key, a scroll)
  var HOLD_WAKE = { pointerdown: 1, touchstart: 1, mousedown: 1, keydown: 1, wheel: 1 };
  // what reaches the switch: its own presses, releases and moves, its click (the keyboard's Space / Enter) and keys aimed at it;
  // never a long-press menu, a scroll, a pinch, a selection or a drag, even on the switch
  var HOLD_SWITCH_OK = { pointerdown: 1, pointermove: 1, pointerup: 1, pointercancel: 1, touchstart: 1, touchmove: 1, touchend: 1, touchcancel: 1,
    mousedown: 1, mousemove: 1, mouseup: 1, click: 1, keydown: 1, keypress: 1, keyup: 1 };
  // the keys the focused switch takes (its activation); any other key aimed at it is swallowed like every key (gate r1: Tab
  // would move the focus off the switch, and then no key could reach it again; Escape reached the page's own listeners)
  var HOLD_SWITCH_KEYS = { ' ': 1, Enter: 1, Spacebar: 1 };
  // Pure: what Hold does with one event. `onSwitch` = its target is inside the switch; `switchGesture` = a pointer event of a
  // press that STARTED on the switch (a slide that ends off it is still the switch's). 'allow' | 'block' | 'wake' (block + wake).
  function holdEventDecision(e) {
    var type = e && e.type;
    if (e && e.onSwitch && HOLD_SWITCH_OK[type] && (type.indexOf('key') !== 0 || HOLD_SWITCH_KEYS[e.key])) return 'allow';
    if (e && e.switchGesture && (type === 'pointermove' || type === 'pointerup' || type === 'pointercancel')) return 'allow';
    return HOLD_WAKE[type] ? 'wake' : 'block';
  }
  // Pure: the switch's state after a press. A tap (under HOLD_SLIDE_PX of travel) flips it; a slide toward the CENTRE of the edge
  // turns Hold on and one toward the end turns it off, as the real switch does (`side` = which end the switch sits at; dx is
  // the travel in the player's own frame, so the Upright turn is undone first).
  var HOLD_SLIDE_PX = 8;
  function holdToggleDecision(o) {
    var dx = Number(o && o.dx) || 0;
    var dy = Number(o && o.dy) || 0;
    // a press that travelled mostly ACROSS the edge (a swipe down from the top, a scroll) is no use of the switch (gate r1 adversary S1)
    if (Math.abs(dy) >= HOLD_SLIDE_PX && Math.abs(dy) > Math.abs(dx)) return !!(o && o.on);
    if (Math.abs(dx) < HOLD_SLIDE_PX) return !(o && o.on);
    return (o && o.side === 'right') ? dx < 0 : dx > 0;
  }
  // a click that follows a pointer release by less than this is that press's own click (already decided); a click with no
  // press before it is the keyboard's or an assistive technology's activation, and flips the switch
  var HOLD_CLICK_DEDUP_MS = 700;
  // The stages while Hold is on (W3; Dean's R4, "C"): (1) awake, full brightness; (2) after HOLD_DIM_MS with no touch, the dimmed,
  // frozen look (no motion, the clock and the progress written once a HOLD_TICK_MS from the engine's own state); (3) after
  // HOLD_SLEEP_MS with no touch, the app stops keeping the phone awake and lets it lock (iOS's own always-on lock screen takes
  // over). A touch anywhere wakes back to (1) and restarts the clock; music never stops. One named constant each (R4: Dean may
  // move the stage-3 time).
  var HOLD_DIM_MS = 30 * 1000;
  var HOLD_SLEEP_MS = 5 * 60 * 1000;
  var HOLD_TICK_MS = 1000;
  // Pure: how long a stage lasts with no touch before the next one (each wake starts stage 1 again, so a timer only ever moves
  // one stage on): stage 1 for HOLD_DIM_MS, stage 2 for the rest of HOLD_SLEEP_MS, stage 3 until a touch (null).
  function holdStageWait(stage) { return stage === 1 ? HOLD_DIM_MS : (stage === 2 ? HOLD_SLEEP_MS - HOLD_DIM_MS : null); }

  function create(config) {
    var SKINS = (typeof window !== 'undefined' && window.FileTubeMusicSkins) || null;
    if (!SKINS || !config || !config.panel) return null;
    var panel = config.panel;
    var win = config.win || (panel.ownerDocument && panel.ownerDocument.defaultView) || window;
    var doc = panel.ownerDocument || document;
    var hostCtl = config.hostCtl || function (id) { return doc.getElementById(id); };
    var getCtx = config.getCtx || function () { return {}; };
    var baseGetSkinId = config.getSkinId || function () { return SKINS.activeSkinId(); };
    // v1.344 (W5): Extras > Skins previews a Click colorway on the LCD WITHOUT saving it. The preview is
    // ONE variable read by every consumer of the skin id (paint, the lighting scope, the menu style), so a
    // repaint mid-preview draws the previewed skin, never a mix; nothing is written to storage until Select.
    var previewSkin = null;
    var paintedSkinId = null;
    function getSkinId() { return previewSkin || baseGetSkinId(); }
    // v1.386.0 (W2): a picked skin's photos (the Transparent board and ring) are downloaded and decoded BEFORE the
    // panel shows it, so the frame never paints without them (Dean: "a weird picture, and then all of a sudden the
    // image shows"). SKINS.whenSkinArtReady answers null when there is nothing to wait for (no photos, or decoded
    // already) and the pick applies at once as before; otherwise the current look stays until the photos are ready
    // or SKINS.SKIN_ART_CAP_MS passes. A newer request on the same channel ('pick': the sticker's chips and the
    // Pocket's Select; 'preview': the Pocket's highlight) supersedes a waiting one; the channels never cancel each
    // other (a Select's re-synced preview of the same skin must not drop the Select's repaint).
    var skinArtSeq = { pick: 0, preview: 0 };
    var surfaceGone = false;
    var pickHold = null;        // the look a waiting Pocket Select holds on screen (null when none waits)
    var previewWarmed = false;  // the Pocket Skins list's photos were started for this visit
    // The pick that LANDS (the 'pick' channel's newest: a Pocket Select or a sticker chip) ends any hold, whichever of them
    // set it - a superseded pick's callback never runs, so the hold must not depend on it (gate r2 adversary CRITICAL: a
    // sticker pick over a waiting Select left the held look on screen after every MENU). A preview of another row the user
    // moved to meanwhile is kept; only the held look is dropped.
    function releasePickHold() {
      if (pickHold !== null && previewSkin === pickHold) previewSkin = null;
      pickHold = null;
    }
    function whenSkinArt(channel, id, go) {
      var mine = ++skinArtSeq[channel];
      var ready = null;
      try { ready = (id && typeof SKINS.whenSkinArtReady === 'function') ? SKINS.whenSkinArtReady(id, SKINS.SKIN_ART_CAP_MS, { doc: doc }) : null; } catch (_) { ready = null; }
      if (!ready) { go(true); return; }
      var done = function () { if (mine === skinArtSeq[channel]) go(!surfaceGone); };
      ready.then(done, done);
    }
    // gate r1 (adversary W1): the warm runs when the page is idle, never inside the tap that opens the list (its first
    // call per page builds the stylesheet index)
    function whenIdle(fn) {
      var run = function () { if (!surfaceGone) fn(); };
      try {
        if (win && typeof win.requestIdleCallback === 'function') win.requestIdleCallback(run, { timeout: 500 });
        else (win || window).setTimeout(run, 50);
      } catch (_) { run(); }
    }
    function warmSkinArtList() {
      whenIdle(function () {
        try { if (typeof SKINS.warmSkinArt === 'function') SKINS.warmSkinArt((SKINS.SKINS || []).map(function (x) { return x.id; }), { doc: doc }); } catch (_) { /* a warm is best-effort */ }
      });
    }

    function swapSkinClasses(id) {
      if (!panel.classList.contains('mms-full') || paintedSkinId === null || id === paintedSkinId) return;
      var from = SKINS.panelClass(paintedSkinId).split(' ');
      var to = SKINS.panelClass(id).split(' ');
      from.forEach(function (c) { if (c && to.indexOf(c) < 0) panel.classList.remove(c); });
      to.forEach(function (c) { if (c) panel.classList.add(c); });
      paintedSkinId = id;
    }
    var onSelectIndex = config.onSelectIndex || function () {};
    var onDock = config.onDock || function () {};
    // D7 (v1.332, Dean: "Right now I must press menu many times then the FileTube icon"): HOME from
    // the player - the sticker's first row, and press-and-hold MENU on the Click wheel. The VIEW owns
    // what home means (music.js / podcasts.js: dock quietly - the song keeps playing in the mini -
    // then the SPA router to /); the engine only offers the two gestures, and only in the main
    // document (the watch-back posture: the pop-out's router is the main window's).
    var onHome = (typeof config.onHome === 'function') ? config.onHome : null;
    var HOME_HOLD_MS = 600; // longer than the rewind/ffwd hold-to-scan (400 ms): a hold, never a slow tap
    function homeAvailable() { return !!onHome && (typeof document !== 'undefined') && doc === document; }
    function goHome() {
      closeStickerMenu();
      try { onHome(); } catch (_) { /* view nav best-effort */ }
    }
    var onShuffle = typeof config.onShuffle === 'function' ? config.onShuffle : null;
    var onArtist = typeof config.onArtist === 'function' ? config.onArtist : null; // v1.317 M1: the artist line's action
    var fastScan = !!config.fastScan;
    var marqueeOn = config.marquee !== false; // default ON (CSS-driven; inert without overflow)
    var stickerCfg = config.sticker || null;
    var extrasCfg = (stickerCfg && stickerCfg.extras) || null;
    // The pocket menus (2026-09-24) - only where the VIEW supplies a menu data source (music does;
    // podcasts pass none, so their Click screens keep today's behaviour byte-for-byte),
    // and even then only on a skin whose registry entry carries `menus`.
    // Extras only on a MAIN-document surface: the shared modals/toasts render in the main
    // window, so a pop-out offering Extras would open UI behind itself (v1.249 scope rule).
    // Dean wants pop-out Extras (2026-09-02) - that lifts WITH doc-aware shared dialogs, a
    // queued wave (see the plan doc's queue); until then this gate stays.
    var inMainDoc = (typeof document !== 'undefined') && doc === document;
    // v1.384.0 (native bridge D5 + D8): this engine's two host seams, both inert without a host (hostSync
    // returns at once) and both main-document only (a pop-out is another window with no host of its own).
    // `showing` = the full player is on the glass; the status-bar battery is drawn only on the Click structure.
    function fullPlayerShowing() { return !!(inMainDoc && bound && panel.isConnected && !panel.hidden && panel.classList.contains('mms-full')); }
    var orientOwner = { showing: fullPlayerShowing };
    var hostWatch = null;     // a MutationObserver on the panel's hidden/class (an exit with no engine call)
    // --pk-batt-level is declared on the .mms-ipod PANEL itself (style.css), which beats a value inherited from html,
    // so the live level is written there (never on .ip-batt i: ipScreen rebuilds it on every repaint). An unknown
    // level (null) removes the inline value, so today's drawing (the static 82%) comes back.
    function drawBattery(level) {
      var target = panel.classList.contains('mms-ipod') ? panel : (panel.querySelector('.mms-ipod') || panel);
      if (level === null) { target.style.removeProperty('--pk-batt-level'); return; }
      var pct = Math.round(Math.min(1, Math.max(0, level)) * 100);
      target.style.setProperty('--pk-batt-level', pct + '%');
    }
    var battOwner = { showing: function () { return fullPlayerShowing() && !!panel.querySelector('.ip-batt'); }, draw: drawBattery };
    // v1.385.0 (D3): the time (statusBar announced) and the connection glyph (network announced too) join the status bar's
    // right cluster, in front of the play mark. ipScreen rebuilds the bar on every repaint, so hostSync re-draws them (an
    // element already there is only touched when its text / kind changed). net = the latest `network` detail or null: an
    // unknown connection (nothing reported yet, or 'none') draws the no-connection mark; `constrained` dims it.
    function drawBar(clock, net, withNet) {
      var rt = panel.querySelector('.ip-status-rt');
      if (!rt) return;
      var c = rt.querySelector('.ip-clock');
      if (!c) { c = doc.createElement('span'); c.className = 'ip-clock'; rt.insertBefore(c, rt.firstChild); }
      if (c.textContent !== clock) c.textContent = clock;
      var g = rt.querySelector('.ip-conn');
      if (!withNet) { if (g) g.remove(); return; }
      var kind = net && typeof net.connection === 'string' ? net.connection : 'none';
      var dim = !!(net && net.constrained === true);
      if (!g) { g = doc.createElement('span'); g.className = 'ip-conn'; g.setAttribute('aria-hidden', 'true'); rt.insertBefore(g, c.nextSibling); }
      if (g.getAttribute('data-conn') !== kind) { g.setAttribute('data-conn', kind); g.innerHTML = SKINS.connGlyph(kind); }
      g.classList.toggle('is-constrained', dim);
    }
    var barOwner = { showing: function () { return fullPlayerShowing() && !!panel.querySelector('.ip-status-rt'); }, draw: drawBar };
    function hostSync() {
      if (!inMainDoc) return;
      if (orientHost()) { if (fullPlayerShowing()) orientClaim(orientOwner); else orientRelease(orientOwner); }
      if (batteryHost()) { if (battOwner.showing()) battClaim(battOwner); else battRelease(battOwner); }
      if (statusHost()) { if (barOwner.showing()) barClaim(barOwner); else barRelease(barOwner); }
    }
    function watchHost() {
      if (hostWatch || !inMainDoc) return;
      var MO = win.MutationObserver || (typeof MutationObserver !== 'undefined' ? MutationObserver : null);
      if (!MO || !(orientHost() || statusHost() || batteryHost())) return;
      hostWatch = new MO(function () { hostSync(); });
      try { hostWatch.observe(panel, { attributes: true, attributeFilter: ['hidden', 'class'] }); } catch (_) { hostWatch = null; }
    }
    // ---- v1.408.0 HOLD: the instance (the pure half is above create()) ----
    // Per player session, never stored (R8: a reload can never trap anyone in a locked page); released when the full player
    // closes (the panel hides or loses mms-full - observed, since a view can clear it with no engine call), when the page goes
    // away for good (pagehide, not persisted) and when the surface is destroyed.
    var hold = { on: false, gesture: null, armed: false, watch: null, lastPointerToggle: -Infinity,
      stage: 0, timer: null, ticker: null, ticking: false };
    // the web half of keeping the phone awake (W3): the Screen Wake Lock where it exists (an iOS 16.4+ home-screen app, Safari 18.4+,
    // Chromium); absent, nothing happens. The browser releases it whenever the page hides; the return re-asks (onHoldVisible).
    var wake = { sentinel: null, pending: false, want: false };
    function keepAwake(want) {
      wake.want = !!want;
      if (!wake.want) {
        if (wake.sentinel) { var held = wake.sentinel; wake.sentinel = null; try { held.release(); } catch (_) { /* already gone */ } }
        return;
      }
      if (wake.sentinel || wake.pending || doc.hidden) return;
      var api = null;
      try { api = win.navigator && win.navigator.wakeLock; } catch (_) { api = null; }
      if (!api || typeof api.request !== 'function') return;
      var asked;
      try { asked = api.request('screen'); } catch (_) { return; }
      wake.pending = true;
      Promise.resolve(asked).then(function (sentinel) {
        wake.pending = false;
        if (!sentinel) return;
        // let go while the request was in flight (Hold off, stage 3, the surface gone): release what just arrived
        if (!wake.want) { try { sentinel.release(); } catch (_) { /* gone */ } return; }
        wake.sentinel = sentinel;
        try { sentinel.addEventListener('release', function () { if (wake.sentinel === sentinel) wake.sentinel = null; }); } catch (_) { /* no events */ }
      }, function () { wake.pending = false; });
    }
    function holdTimers() {
      if (hold.timer != null) { try { win.clearTimeout(hold.timer); } catch (_) { /* gone */ } hold.timer = null; }
    }
    function holdTicker(on) {
      if (!on) { if (hold.ticker != null) { try { win.clearInterval(hold.ticker); } catch (_) { /* gone */ } hold.ticker = null; } return; }
      if (hold.ticker != null) return;
      hold.ticker = win.setInterval(function () { hold.ticking = true; try { reflect(); } finally { hold.ticking = false; } }, HOLD_TICK_MS);
    }
    // the host's half (idleDisplay, W4): this engine is an owner while Hold is on and its full player shows
    var dispOwner = { showing: function () { return hold.on && fullPlayerShowing(); },
      want: function () { return { hold: hold.stage === 1 || hold.stage === 2, dim: hold.stage >= 2 }; } };
    // Enter a stage: the dim layer and the freezes from 2, the keep-awake until 3 (0 = Hold off: everything back).
    function holdStage(n) {
      var was = hold.stage;
      hold.stage = n;
      var dim = n >= 2;
      if (panel.classList.contains('mms-hold-dim') !== dim) panel.classList.toggle('mms-hold-dim', dim);
      holdTicker(dim);
      keepAwake(n === 1 || n === 2);
      if (inMainDoc) { if (n > 0) dispClaim(dispOwner); else dispRelease(dispOwner); } // the host's real keep-awake and dim
      if ((was >= 2) !== dim) {
        // the player's own position loop (player.js fillTick) runs every frame while playing; under the dim it ticks once a
        // second instead (gate r1 adversary W2: measured 60 frames per 2 s from it alone)
        if (inMainDoc) { try { doc.dispatchEvent(new win.CustomEvent('filetube:hold-dim', { detail: { on: dim } })); } catch (_) { /* no CustomEvent */ } }
        if (pocket) pocket.onVisibility(); // the cover drift stops under the dim and comes back after it
        if (!dim && lighting) lighting.sync(); // the light follows the phone again (its next sample re-arms the loop)
        if (!dim) reflect(); // the screen catches up at once
      }
    }
    function holdSchedule() {
      holdTimers();
      var wait = hold.on ? holdStageWait(hold.stage) : null;
      if (wait == null) return;
      hold.timer = win.setTimeout(function () {
        hold.timer = null;
        if (!hold.on) return;
        holdStage(hold.stage + 1);
        holdSchedule();
      }, wait);
    }
    function holdNow() { try { return (win.performance && typeof win.performance.now === 'function') ? win.performance.now() : Date.now(); } catch (_) { return Date.now(); } }
    function holdSwitchEl() { return panel.querySelector('[data-skin-hold]'); }
    function onHoldSwitch(t) { var sw = holdSwitchEl(); return !!(sw && t && t.nodeType === 1 && sw.contains(t)); }
    function holdSync() {
      if (panel.classList.contains('mms-hold') !== hold.on) panel.classList.toggle('mms-hold', hold.on);
      var sw = holdSwitchEl(); var want = hold.on ? 'true' : 'false';
      if (sw && sw.getAttribute('aria-checked') !== want) sw.setAttribute('aria-checked', want);
    }
    // A touch (or a key, a scroll, the page coming back) while Hold is on: full brightness, the clock restarts. It does nothing else.
    function holdWake() {
      if (!hold.on) return;
      // stage 1, and keep awake again even when already there: a touch while the page was hidden reached stage 1 without its
      // wake lock (a hidden page may not ask), so the return must ask (test: the page hidden and back)
      if (hold.stage !== 1) holdStage(1); else keepAwake(true);
      holdSchedule();
    }
    function onHoldVisible() { if (!doc.hidden) holdWake(); }
    function holdBlock(e) {
      if (!hold.on) return;
      var g = hold.gesture;
      var d = holdEventDecision({ type: e.type, key: e.key, onSwitch: onHoldSwitch(e.target), switchGesture: !!(g && e.pointerId != null && e.pointerId === g.id) });
      if (d === 'allow') return;
      if (e.cancelable) e.preventDefault();
      e.stopImmediatePropagation();
      if (d === 'wake') holdWake();
    }
    function onHoldPageHide(e) { if (!(e && e.persisted)) setHold(false); }
    function armHold() {
      if (hold.armed) return;
      hold.armed = true;
      HOLD_EVENTS.forEach(function (t) { win.addEventListener(t, holdBlock, { capture: true, passive: false }); });
      try { win.addEventListener('pagehide', onHoldPageHide); } catch (_) { /* a detached fixture window */ }
      try { doc.addEventListener('visibilitychange', onHoldVisible); } catch (_) { /* a detached fixture */ }
      var MO = win.MutationObserver || (typeof MutationObserver !== 'undefined' ? MutationObserver : null);
      if (MO) {
        hold.watch = new MO(function () { if (hold.on && !fullPlayerShowing()) setHold(false); });
        try { hold.watch.observe(panel, { attributes: true, attributeFilter: ['hidden', 'class'] }); } catch (_) { hold.watch = null; }
      }
    }
    function disarmHold() {
      if (!hold.armed) return;
      hold.armed = false;
      HOLD_EVENTS.forEach(function (t) { win.removeEventListener(t, holdBlock, { capture: true }); });
      try { win.removeEventListener('pagehide', onHoldPageHide); } catch (_) { /* a detached fixture window */ }
      try { doc.removeEventListener('visibilitychange', onHoldVisible); } catch (_) { /* a detached fixture */ }
      if (hold.watch) { try { hold.watch.disconnect(); } catch (_) { /* gone */ } hold.watch = null; }
    }
    // The one writer of Hold. ON only while the full player is on the glass (nobody can be locked out of a player they cannot
    // see); a live wheel spin ends first, so no gesture outlives the lock.
    function setHold(on) {
      on = !!on;
      if (on === hold.on) return hold.on;
      if (on && !fullPlayerShowing()) return false;
      hold.on = on;
      if (on) {
        if (wheelSpin) { try { endWheel(wheelSpin, true); } catch (_) { /* the wheel is gone */ } }
        // a game holding the wheel (Brick) ends as MENU would end it: under Hold nothing could play it, and it must not keep
        // drawing every frame under the dim (gate r1 adversary W2)
        releaseWheelTakeover();
        // a focused control in the player (the Pocket's keyboard-search input, with the phone's keyboard up) lets go: Hold takes
        // every key, so a keyboard left up could type nothing and nothing could close it
        var focused = doc.activeElement;
        if (focused && focused !== doc.body && panel.contains(focused) && !onHoldSwitch(focused) && typeof focused.blur === 'function') { try { focused.blur(); } catch (_) { /* gone */ } }
        armHold();
      } else {
        disarmHold();
      }
      holdSync();
      if (on) { hold.stage = 0; holdWake(); } else { holdTimers(); holdStage(0); }
      return hold.on;
    }
    // The switch's own press, bound with the engine (Hold on or off): a press that starts on the switch is the switch's until it
    // lifts, wherever it lifts; the engine's own handlers (the wheel, the ghost, the delegated click) never see it.
    // The release listeners live only while a press on the switch is down (the wheel's own pattern): this press binds them and
    // endHoldGesture is their one remover, on every arm (the release, a cancel, a second press, the surface dying).
    function endHoldGesture() {
      if (!hold.gesture) return;
      hold.gesture = null;
      doc.removeEventListener('pointerup', onHoldUp, true);
      doc.removeEventListener('pointercancel', onHoldUp, true);
    }
    function onHoldDown(e) {
      if (!onHoldSwitch(e.target) || (e.button != null && e.button > 0)) return;
      endHoldGesture();
      hold.gesture = { id: e.pointerId, x: e.clientX, y: e.clientY };
      doc.addEventListener('pointerup', onHoldUp, true);
      doc.addEventListener('pointercancel', onHoldUp, true);
      e.stopPropagation();
      holdWake();
    }
    function onHoldUp(e) {
      var g = hold.gesture;
      if (!g || e.pointerId !== g.id) return;
      endHoldGesture();
      e.stopPropagation();
      if (e.type !== 'pointerup') return; // a cancelled press (iOS took the touch) changes nothing
      var deg = SKINS.turnOf ? SKINS.turnOf(panel, win) : 0;
      var d = (deg && SKINS.unturnDelta) ? SKINS.unturnDelta(e.clientX - g.x, e.clientY - g.y, deg) : { x: e.clientX - g.x, y: e.clientY - g.y };
      var top = panel.querySelector('.ip-top');
      hold.lastPointerToggle = holdNow();
      setHold(holdToggleDecision({ on: hold.on, dx: d.x, dy: d.y, side: top ? top.getAttribute('data-hs-side') : 'left' }));
    }
    function onHoldClick(e) {
      if (!onHoldSwitch(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      if (holdNow() - hold.lastPointerToggle < HOLD_CLICK_DEDUP_MS) return;
      setHold(!hold.on);
    }
    // Addendum C: the menus' Extras > Games > Brick rides the view's Brick hook (the sticker's own
    // Brick row was removed in v1.333, so this is now its only entry), under the SAME gate (main document only - v1.270 slim W4: the game mounts on the
    // IN-TAB engine's LCD, and wire() is per-view, not per-surface). The pop-out gets no hook, so
    // its menus draw no Extras/Games entry at all.
    var menuGames = (inMainDoc && stickerCfg && stickerCfg.brick) || null;
    // Pocket lighting (2026-09-24, plan pocket-gyro-lighting): one driver per surface, optional
    // like SKINS (a shell without pocket-lighting.js just has no lighting and no Settings row).
    // The scope question the driver must not answer itself: WHICH skins are lit - the registry's
    // menus === 'click' (every Click colorway).
    var LIT = (typeof window !== 'undefined' && window.FileTubePocketLighting) || null;
    var lighting = (LIT && typeof LIT.create === 'function')
      ? LIT.create({ panel: panel, win: win, doc: doc, store: config.lightingStore || null, now: config.lightingNow || null,
        onLight: function (x, y) { onStickerLight(x, y); }, // v1.334: the sticker catches the light
        isPocket: function () { try { return SKINS.menuStyle(getSkinId()) === 'click'; } catch (_) { return false; } },
        frozen: function () { return hold.stage >= 2; } }) // v1.408.0: Hold's dim freezes the light
      : null;
    var pocket = (config.menu && typeof config.menu.load === 'function')
      ? createPocketMenu({ cfg: config.menu, panel: panel, doc: doc, win: win, SKINS: SKINS, getSkinId: getSkinId, games: menuGames, lighting: lighting,
        frozen: function () { return hold.stage >= 2; }, // v1.408.0: Hold's dim stops the cover drift
        skinsAvailable: function () { return !!(stickerCfg && typeof stickerCfg.onSkinChange === 'function'); },
        onPreview: function (id) {
          var next = (id && SKINS.menuStyle(id) === 'click') ? id : null;
          // the Skins list opened: start every skin's photos ONCE per visit, not on every highlight (gate r1 W1)
          if (next && !previewWarmed) { previewWarmed = true; warmSkinArtList(); }
          if (!next) previewWarmed = false;
          // v1.386.0: the preview shows once the previewed skin's photos can paint (leaving the preview is at once).
          // While a Select is still waiting on its photos (pickHold), leaving the preview keeps the held look - the
          // saved skin must not paint before its photos (gate r1 qa: MENU pressed before the Coil's photos landed).
          whenSkinArt('preview', next, function () { previewSkin = next || pickHold; swapSkinClasses(getSkinId()); });
        },
        onSkinChosen: function () {
          // v1.386.0: the saved skin repaints once its photos can paint; until then the panel holds what it shows now
          // (the menu has already saved the new id, so a repaint in the gap would otherwise draw it without them)
          pickHold = paintedSkinId || null;
          if (pickHold) previewSkin = pickHold;
          whenSkinArt('pick', baseGetSkinId(), function (live) {
            releasePickHold(); // a live preview the user moved to meanwhile stays (gate r2 qa)
            if (live && stickerCfg && typeof stickerCfg.onSkinChange === 'function') stickerCfg.onSkinChange(); // the view repaints with the saved skin
          });
        },
        takeoverLive: function () { return !!wheelTakeover; },
        onVolume: function () { openVolume(); }, // v1.353: the Speakers menu's Volume row
        marquee: marqueeOn ? function () { var raf = (win && win.requestAnimationFrame) || function (cb) { return setTimeout(cb, 0); }; raf(function () { applyMenuMarquee(); }); } : null,
        onShowNowPlaying: function () { if (!marqueeOn) return; var raf = (win && win.requestAnimationFrame) || function (cb) { return setTimeout(cb, 0); }; raf(function () { applyMarquee(); }); } })
      : null;
    function stickerPlayer() {
      if (stickerCfg && typeof stickerCfg.getPlayer === 'function') { try { return stickerCfg.getPlayer(); } catch (_) { return null; } }
      return (typeof window !== 'undefined' && window.FileTube && window.FileTube.player) || null;
    }

    var WHEEL_STEP_DEG = 22;           // wheel degrees per one-item cursor step (music parity)
    // v1.233's fast-flick acceleration: rows per cursor step by angular speed (deg/ms). The ONE
    // speed signal the wheel has - the pocket menus' letter mode reads the same band (below).
    function cursorStepMult(speed) { return speed > 2.4 ? 4 : (speed > 1.5 ? 3 : (speed > 0.8 ? 2 : 1)); }
    // Quick scroll (2026-09-24): a pointermove counts as FAST for letter mode from the first band
    // where the wheel already stops moving one row per detent (> 0.8 deg/ms, about 2.2 turns a
    // second) - the engine's own "this is a flick" line, not a second velocity estimator. The
    // pocket menu arms letter mode after three such MOVES in a row inside one gesture.
    var LETTER_FAST_MULT = 2;
    // gate r1 Q1 (adversary W1): the ONE speed signal's time base. A handler runs late under load,
    // so the gap between two HANDLER runs can be far shorter than the gap between the two EVENTS
    // (measured at CPU x4: 14.8 ms vs 22 ms, a 0.63 deg/ms turn read as 0.93). The engine takes
    // the LONGER of the two gaps: never faster than either clock says (a batch of coalesced events
    // shares one handler instant; an event clock can lag a handler that ran on time).
    // An event clock in ANOTHER time base (an old WebKit's epoch-ms timeStamp; jsdom's) is ignored -
    // only a timeStamp on the performance.now() origin (within a minute of it) is a second clock.
    function evTime(ev) {
      var t = ev && Number(ev.timeStamp);
      if (!(isFinite(t) && t > 0)) return 0;
      return Math.abs(nowMs() - t) < 60000 ? t : 0;
    }
    var wheelCursorRow = -1;           // current list position the cursor sits on (-1 = list closed)
    var wheelSuppressClick = false;    // swallow the synthetic click a spin-ending pointerup fires
    var wheelSpin = null;              // the live gesture handle (one at a time)
    // v1.335 (the Original's "wheel that turns"): the wheel's accumulated turn in degrees, written as
    // --ip-turn on the WHEEL element only while the skin has a LOOK (gate r1 qa S3: on the wheel, not the
    // panel, so a turn restyles the wheel, not a 200-row queue). Every paint renders a fresh wheel, so no
    // other skin can ever carry it (qa S1); paint re-applies it to the Original's new wheel.
    // v1.340: the disc it turns is now PLAIN, as on the real first Click player (Dean), so the turn draws
    // nothing visible; the write stays so a future look on the disc (a sheen, a mark) follows the thumb.
    var wheelTurn = 0;
    function skinLook() {
      var e = (typeof SKINS.skinById === 'function' && SKINS.skinById(getSkinId())) || {};
      return (typeof e.look === 'string' && e.look) || '';
    }
    var bound = false;

    // ---- v1.353 VOLUME (Speakers): while this device controls a speaker, a tap on the Now Playing time
    // labels (or the Speakers menu's Volume row) swaps the scrubber for the volume bar, and the wheel
    // turns the SPEAKER's player volume, 5% a detent, while it shows. ~2 s with no turn, MENU or Select
    // puts the scrubbing wheel back (the Click player's own way back). The view supplies config.volume, an
    // {available, level, set} hook; without it (local play, podcasts) nothing here ever shows and the Now
    // Playing wheel scrubs, as Dean ruled on 2026-09-02.
    var volumeCfg = (config.volume && typeof config.volume.available === 'function') ? config.volume : null;
    var VOLUME_STEP = 0.05;
    var VOLUME_IDLE_MS = 2000;
    var volOpen = false;
    var volTimer = null;
    function volumeLevel() {
      if (!volumeCfg) return null;
      var v = null;
      try { if (volumeCfg.available()) v = volumeCfg.level(); } catch (_) { v = null; }
      return (typeof v === 'number' && isFinite(v)) ? Math.min(1, Math.max(0, v)) : null;
    }
    // The bar can show: a speaker with a reported volume, a painted Click skin (it renders the bar),
    // Now Playing on screen (not the song list, not a menu level).
    function volumeShowable() {
      return volumeLevel() !== null && panel.classList.contains('mms-full') && !!panel.querySelector('.ip-vol') &&
        !panel.classList.contains('mms-listmode') && !(pocket && pocket.isMenuMode());
    }
    function armVolumeIdle() {
      if (volTimer) { try { win.clearTimeout(volTimer); } catch (_) { /* ignore */ } }
      volTimer = win.setTimeout(function () {
        volTimer = null;
        if (wheelSpin && wheelSpin.mode === 'volume') { armVolumeIdle(); return; } // a thumb still on the wheel
        closeVolume();
      }, VOLUME_IDLE_MS);
    }
    function openVolume() {
      if (!volumeShowable()) return false;
      volOpen = true;
      panel.classList.add('mms-voladj');
      reflectVolume();
      armVolumeIdle();
      return true;
    }
    function closeVolume() {
      volOpen = false;
      if (volTimer) { try { win.clearTimeout(volTimer); } catch (_) { /* ignore */ } volTimer = null; }
      if (panel) panel.classList.remove('mms-voladj');
    }
    // ---- v1.364.0 (W2a) HOLD THE CENTER on Now Playing (Dean 2026-10-05, "speaker only"): with a speaker
    // on, the hold opens the volume bar above; with the phone playing itself, a short LCD note says to
    // use the side buttons (iPhone Safari ignores a page's volume writes). Its own small state, NOT a
    // wheel gesture (a dead-center press never spins). Same hold length as MENU's (HOME_HOLD_MS, 600 ms;
    // the wheel also has the 400 ms scan hold and LETTER_HOLD_MS). Armed only on Now Playing: never on a menu level (search is one), in list mode,
    // under a takeover, with the bar already up, on an un-rendered panel, or in the desktop pop-out.
    // Cancelled by an 8 px move, the release, pointercancel, any new press, every endWheel arm and
    // destroy. On fire: the wheel's tick, then the release click is swallowed (wheelSuppressClick) so
    // the hold never ALSO fires the tap. Passive listeners only, never a preventDefault (haptics rule 2).
    var CENTER_NOTE_MS = 1500;
    var centerHold = null; // {timer, x0, y0, onMove, onEnd, hap}
    function centerHoldArmable() {
      return inMainDoc && !wheelTakeover && !volOpen && panel.classList.contains('mms-full') &&
        !panel.classList.contains('mms-listmode') && !(pocket && pocket.isMenuMode());
    }
    function armCenterHold(e, wheel) {
      clearCenterHold();
      if (!centerHoldArmable()) return;
      var wcfg = readWheelCfg();
      var c = { timer: null, x0: e.clientX, y0: e.clientY, id: e.pointerId, onMove: null, onEnd: null,
        hap: { wheel: wheel, engine: wcfg.engine, detentDeg: wcfg.detentDeg, dither: wcfg.dither, buzz: wcfg.buzz, sweepAngle: 0 } };
      c.onMove = function (ev) {
        if (ev.pointerId !== c.id) return;
        if (Math.hypot(ev.clientX - c.x0, ev.clientY - c.y0) > 8) clearCenterHold();
      };
      c.onEnd = function (ev) { if (ev.pointerId === c.id) clearCenterHold(); };
      hapticGestureStart(c.hap, e); // the switch rides under the thumb from the press, as MENU's hold does
      c.placed = true;
      try {
        doc.addEventListener('pointermove', c.onMove);
        doc.addEventListener('pointerup', c.onEnd);
        doc.addEventListener('pointercancel', c.onEnd);
      } catch (_) { /* a detached fixture */ }
      c.timer = win.setTimeout(function () {
        c.timer = null;
        if (centerHold !== c) return;
        var ok = centerHoldArmable() && wheel.isConnected;
        if (ok) hapticLetterTick(c.hap, { clientX: c.x0, clientY: c.y0 }, 'detent'); // the wheel's own tick, once, where it ticks
        clearCenterHold();
        if (!ok) return;
        wheelSuppressClick = true; // the release's click is swallowed (MENU hold's way)
        if (volumeShowable()) openVolume();
        else showLcdNote('Use the side buttons');
      }, HOME_HOLD_MS);
      centerHold = c;
    }
    function clearCenterHold() {
      var c = centerHold;
      if (!c) return;
      centerHold = null;
      if (c.placed) hapticGestureEnd(); // the ghost back to its arming cover
      if (c.timer) { try { win.clearTimeout(c.timer); } catch (_) { /* ignore */ } c.timer = null; }
      try {
        doc.removeEventListener('pointermove', c.onMove);
        doc.removeEventListener('pointerup', c.onEnd);
        doc.removeEventListener('pointercancel', c.onEnd);
      } catch (_) { /* ignore */ }
    }
    var lcdNoteTimer = null;
    function hideLcdNote() {
      if (lcdNoteTimer) { try { win.clearTimeout(lcdNoteTimer); } catch (_) { /* ignore */ } lcdNoteTimer = null; }
      var old = panel && panel.querySelector('.ip-lcd-note');
      if (old && old.parentNode) old.parentNode.removeChild(old);
    }
    function showLcdNote(text) {
      hideLcdNote();
      var lcd = panel.querySelector('.ip-lcd-in');
      if (!lcd) return;
      var n = doc.createElement('div');
      n.className = 'ip-lcd-note';
      n.setAttribute('role', 'status');
      n.textContent = text;
      lcd.appendChild(n);
      lcdNoteTimer = win.setTimeout(function () { lcdNoteTimer = null; hideLcdNote(); }, CENTER_NOTE_MS);
    }
    function setVolumeLevel(v) {
      var lv = Math.round(Math.min(1, Math.max(0, v)) * 100) / 100;
      try { volumeCfg.set(lv); } catch (_) { /* the view's send is best-effort */ }
      reflectVolume();
    }
    function stepVolume(sign) {
      var cur = volumeLevel();
      if (cur === null) return;
      var next = Math.round(Math.min(1, Math.max(0, cur + sign * VOLUME_STEP)) * 100) / 100;
      if (next !== cur) setVolumeLevel(next);
    }
    // Paint the level into every volume control on the panel: the Click player bar's fill, the Cider/Nordic row's. A level the speaker has not reported leaves them as rendered.
    function reflectVolume() {
      var v = volumeLevel();
      if (v === null || !panel) return;
      var els = panel.querySelectorAll('[data-skin-vol]');
      for (var i = 0; i < els.length; i++) {
        var el = els[i];
        el.setAttribute('aria-valuenow', String(Math.round(v * 100)));
        var fill = el.querySelector('.ip-vol-fill, .mms-volfill');
        if (fill) fill.style.width = Math.round(v * 100) + '%';
      }
    }

    function wheelShortAngle(a) { while (a > 180) a -= 360; while (a < -180) a += 360; return a; }

    // ---- reflect the live #media-player into the skin (play glyph + progress fill + times) ----
    // Byte-for-behaviour with music.js reflectSkin: reads the element, never assumes music.
    function reflect() {
      healGhostLock(); // v1.256: the lock must never outlive its ghost (the v1.227 leak class)
      hostSync(); // v1.384.0: the same structural check for the host's rotation lock and battery (a no-op without a host)
      if (!panel || !panel.classList.contains('mms-full')) return;
      if (hold.stage >= 2 && !hold.ticking) return; // v1.408.0: under Hold's dim the screen is written once a second, by its own tick
      var mp = hostCtl('media-player'); if (!mp) return;
      // v1.406.0 A3 (plan 2026-11-08-smoothness): the element can still hold ANOTHER item while this frame is up (the launch
      // frame of a new track, a video left in the player): its time and play state are not this frame's. The view says so
      // (config.liveForeign); the painted frame then stays as painted, never "0:01 -0:18" of the item before.
      if (typeof config.liveForeign === 'function') { var foreign = false; try { foreign = !!config.liveForeign(); } catch (_) { foreign = false; } if (foreign) return; }
      // SWAP the play-button GLYPH (not just a class) - byte-for-behaviour with music.js
      // reflectSkin: the default Apple/Spotify skins render a real .mms-play SVG button, so a
      // class toggle alone would leave the wrong icon after an in-place pause (adversarial W1).
      var playBtn = panel.querySelector('.mms-play');
      if (playBtn) {
        playBtn.setAttribute('aria-label', mp.paused ? 'Play' : 'Pause');
        playBtn.innerHTML = mp.paused
          ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>'
          : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5h4v14H6zM14 5h4v14h-4z"/></svg>';
      }
      var dur = (isFinite(mp.duration) && mp.duration > 0) ? mp.duration : 0;
      var pos = Number(mp.currentTime) || 0;
      var frac = dur > 0 ? Math.min(100, Math.max(0, pos / dur * 100)) : 0;
      // reset to 0 while a track is LOADING (dur==0) instead of leaving the old fill (music parity).
      var fill = panel.querySelector('.mms-fill'); if (fill) fill.style.width = (dur > 0 ? frac : 0) + '%';
      // the Click player status-bar play indicator (music parity).
      var pind = panel.querySelector('.mms-playind'); if (pind) pind.classList.toggle('is-paused', !!mp.paused); // UI pass S7 (F60): both drawn marks sit in one cell; the class picks which shows
      var posEl = panel.querySelector('.mms-pos'); if (posEl) posEl.textContent = fmtTime(pos);
      var remEl = panel.querySelector('.mms-rem'); if (remEl) remEl.textContent = dur > 0 ? ('-' + fmtTime(Math.max(0, dur - pos))) : '';
      syncTapPlay(); // v1.334: a play/pause the element reports settles the Tap to play cue too
      reflectVolume(); // v1.353: the speaker's reported level
    }
    // ---- v1.334 TAP TO PLAY (Dean's ruling D9, plan 2026-09-25-pocket-open-ask-sticker-light item 3) ----
    // "tapping an iOS PWA notification and having it launch the app, go to the music page, but not actually
    // launch the song": iOS refuses the load's auto-start in a page no tap ever touched, and player.js raises
    // autoStartRefused(). While that holds and the element is paused, the painted skin shows ONE clear cue;
    // its tap presses the player's own play control (#pp-btn: the background-audio prime + play(), inside
    // this gesture). Main document only (the flag and its event live on the main window's player); the
    // cue goes with the flag (the element's 'play', a new load, close) and with every repaint that no
    // longer wants it.
    function tapPlayWanted() {
      if (!inMainDoc || !panel || panel.hidden || !panel.classList.contains('mms-full')) return false;
      var pl = stickerPlayer();
      var refused = false;
      try { refused = !!(pl && typeof pl.autoStartRefused === 'function' && pl.autoStartRefused()); } catch (_) { refused = false; }
      var mp = hostCtl('media-player');
      return refused && !!(mp && mp.paused);
    }
    function syncTapPlay() {
      var cue = panel ? panel.querySelector('[data-skin-tapplay]') : null;
      if (!tapPlayWanted()) { if (cue) cue.parentNode.removeChild(cue); return; }
      if (cue) return;
      cue = doc.createElement('button');
      cue.type = 'button';
      cue.className = 'mms-tapplay';
      cue.setAttribute('data-skin-tapplay', '');
      cue.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg><span>Tap to play</span>';
      panel.appendChild(cue);
    }
    function onAutoStartChange() { syncTapPlay(); }
    function tapToPlay() {
      var mp = hostCtl('media-player');
      if (mp && mp.paused) { var pb = hostCtl('pp-btn'); if (pb) pb.click(); }
      syncTapPlay(); // a still-refused or already-playing element settles the cue
    }
    // ==== the v1.238-249 STICKER quick-menu + Extras (F-UNIFY port from music.js) ==========
    // The menu items PROXY the existing controls so player.js stays BYTE-UNCHANGED:
    // speed -> #media-player.playbackRate AND defaultPlaybackRate (the latter survives the
    // next load(); player.js reads 'ft-rate' only once at init) + persist 'ft-rate';
    // loop -> player.setLoop/isLoopEnabled; skin -> SKINS.setActiveSkin + onSkinChange.
    var STICKER_KEY = 'ft-sticker';
    var RATE_KEY = 'ft-rate'; // MUST match player.js RATE_STORAGE_KEY (re-read on page init)
    // MUST mirror player.js PLAYBACK_RATES - source-locked behaviorally in music-sticker-menu.test.js.
    var MMS_SPEED_RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
    var STICKER_SIZES = ['default', '2x', '3x'];
    var STICKER_TILTS = ['straight', 'left', 'right'];
    function readStickerPref() {
      try {
        var raw = (typeof window !== 'undefined' && window.localStorage) ? window.localStorage.getItem(STICKER_KEY) : null;
        if (!raw) return { kind: 'logo' };
        var o = JSON.parse(raw);
        if (o && (o.kind === 'logo' || o.kind === 'emoji' || o.kind === 'custom')) return o;
      } catch (_) { /* private mode / bad json -> default */ }
      return { kind: 'logo' };
    }
    function stickerSize() { var s = readStickerPref().size; return STICKER_SIZES.indexOf(s) >= 0 ? s : 'default'; }
    function stickerTilt() { var t = readStickerPref().tilt; return STICKER_TILTS.indexOf(t) >= 0 ? t : 'left'; }
    // The offline page (and only it) defines FileTube.data; its stickerSources(kind) lists the bundle paths to try, best first. Online: null.
    function offlineStickerSources(kind) {
      try {
        var d = window.FileTube && window.FileTube.data;
        return d && typeof d.stickerSources === 'function' ? d.stickerSources(kind) : null;
      } catch (_) { return null; }
    }
    function stickerIconHtml() {
      var p = readStickerPref();
      if (p.kind === 'emoji' && p.value) return '<span class="mms-sticker-emoji" aria-hidden="true">' + escapeHtml(p.value) + '</span>';
      var off = offlineStickerSources(p.kind === 'custom' ? 'custom' : 'logo');
      if (off && off.length) return '<img class="mms-sticker-ic" src="' + escapeHtml(off[0]) + '"' + (off.length > 1 ? ' data-fallbacks="' + escapeHtml(off.slice(1).join(' ')) + '"' : '') + ' alt="" />';
      if (p.kind === 'custom') return '<img class="mms-sticker-ic" src="/api/me/sticker' + (p.v ? '?v=' + encodeURIComponent(p.v) : '') + '" alt="" />';
      return '<img class="mms-sticker-ic" src="/favicon.svg" alt="" />';
    }
    function liveRate() {
      var mp = hostCtl('media-player');
      var r = mp && Number(mp.playbackRate);
      return (r && MMS_SPEED_RATES.indexOf(r) !== -1) ? r : 1;
    }
    function liveLoop() {
      var pl = stickerPlayer();
      try { return !!(pl && typeof pl.isLoopEnabled === 'function' && pl.isLoopEnabled()); } catch (_) { return false; }
    }
    function extrasEligible() {
      if (!extrasCfg || !inMainDoc) return false;
      try { return !!extrasCfg.isEligible(); } catch (_) { return false; }
    }
    // ==== v1.388.0 THE STICKER SHEET (plan 2026-10-12-sticker-sheet) ==========================================
    // The sticker opens a FileTube bottom sheet (ui.sheet: grab bar, scrim, close button, Escape, drag down), not the old
    // hand-rolled popover. Page 1 is a 4 x 2 grid of the daily controls in a FIXED order (Like, Chapters, Loop, Shuffle /
    // Speed, Share, Download, More): a tile that does not apply renders DISABLED in place, never removed, so a thumb finds
    // each one where it was yesterday. Below the grid sits the Skin row; Skin and More are pages of the SAME sheet (the header
    // swaps to a Back button). The sheet is built with ui.js builders into the sheet's body - the engine owns what each
    // control DOES (the handlers below are the v1.238-v1.368 ones), this block owns what it LOOKS like.
    //   ctl = ui.sheet(...)        sheetBody = the content node ([data-skin-sticker-menu], data-sm-page = skins | more)
    //   sheetHead = the header slot (the playing item, or Back + the page name)
    var STICKER_RECENT_KEY = 'ft-sticker-recent-skins'; // the last skins picked FROM the sheet on this device (Skin page, Recent)
    var sheetCtl = null;
    var sheetBody = null;
    var sheetHead = null;
    var sheetPage = 'main'; // main | skins | more
    var speedOpen = false;  // the Speed strip under the grid
    // v1.397.0 native audio (D13): the Sleep tile + strip exist ONLY while the iOS app's engine owns playback (the browser has
    // no sleep timer and this release adds none there); a bad or absent api is "no tile", byte-identical to before.
    var sleepOpen = false;
    var sleepPick = null; // the minutes the user last picked on this sheet (the strip's selected chip; native reports only endsAt)
    var SLEEP_MINUTES = [15, 30, 45, 60];
    function nativeAudioApi() {
      if (!inMainDoc) return null;
      var n = (typeof window !== 'undefined' && window.FileTube) ? window.FileTube.nativeAudio : null;
      try { return (n && n.enabled && typeof n.active === 'function' && n.active()) ? n : null; } catch (_) { return null; }
    }
    function sleepState() { var na = nativeAudioApi(); if (!na) return { mode: 'off' }; try { return na.sleep() || { mode: 'off' }; } catch (_) { return { mode: 'off' }; } }
    function sleepCap(sl) {
      if (!sl || sl.mode === 'off') return 'Off';
      if (sl.mode === 'endOfItem') return 'End of track';
      var left = typeof sl.endsAt === 'number' ? Math.ceil((sl.endsAt - Date.now()) / 60000) : NaN;
      return isFinite(left) && left >= 1 ? left + ' min' : 'On';
    }
    function applyStickerSleep(v) {
      var na = nativeAudioApi();
      if (!na) return;
      if (v === 'off') { sleepPick = null; na.setSleep('off'); return; }
      if (v === 'end') { sleepPick = 'end'; na.setSleep('endOfItem'); return; }
      var m = Number(v);
      if (SLEEP_MINUTES.indexOf(m) === -1) return;
      sleepPick = m;
      na.setSleep('minutes', m);
    }
    function buildSleepStrip() {
      var U = uiApi();
      var sl = sleepState();
      var strip = mk('div', 'mms-ss__strip');
      strip.setAttribute('role', 'group');
      strip.setAttribute('aria-label', 'Sleep timer');
      strip.hidden = !sleepOpen;
      var opts = [{ v: 'off', label: 'Off', on: sl.mode === 'off' }];
      SLEEP_MINUTES.forEach(function (m) { opts.push({ v: String(m), label: m + ' min', on: sl.mode === 'minutes' && sleepPick === m }); });
      opts.push({ v: 'end', label: 'End of track', on: sl.mode === 'endOfItem' });
      opts.forEach(function (o) {
        var c = U.chip({ kind: 'filter', selected: o.on, label: o.label, doc: doc });
        c.setAttribute('data-skin-sleep', o.v);
        strip.appendChild(c);
      });
      return strip;
    }
    var offUnsub = null;    // the offline.onChange unsubscribe while the sheet is open (iOS app only)
    var naUnsub = null;     // v1.397.0: the nativeAudio.onChange unsubscribe while the sheet is open (the Sleep cap follows native)
    var stickerReturnSel = null; // the page-1 control that opened the Skin or More page: Back returns focus to it (#281 c)
    function uiApi() { return (typeof window !== 'undefined' && window.ui) || null; }
    function sheetOpen() { return !!(sheetCtl && sheetCtl.isOpen()); }
    function mk(tag, cls, text) {
      var n = doc.createElement(tag);
      if (cls) n.className = cls;
      if (text !== undefined && text !== null && text !== '') n.textContent = text;
      return n;
    }
    function flag(n, attrs) {
      for (var k in attrs) { if (Object.prototype.hasOwnProperty.call(attrs, k) && attrs[k] !== null && attrs[k] !== undefined) n.setAttribute(k, attrs[k]); }
      return n;
    }
    function noop() {}
    function clearNode(n) { while (n.firstChild) n.removeChild(n.firstChild); }
    function icn(name, size) { return uiApi().icon(name, { size: size || 'md', doc: doc }); }
    function setUnavailable(n) { n.setAttribute('aria-disabled', 'true'); n.classList.add('is-unavailable'); return n; }

    // ---- state the page reads (each from the view's own hook, as the v1.238-v1.368 rows did) ----
    function hookBool(group, name) {
      var h = stickerCfg && stickerCfg[group];
      if (!h || typeof h[name] !== 'function') return null;
      try { return !!h[name](); } catch (_) { return false; }
    }
    function isChapterNow() {
      try { return !!(stickerCfg && typeof stickerCfg.isChapterTrack === 'function' && stickerCfg.isChapterTrack()); } catch (_) { return false; }
    }
    function chapterPosition() { // "4 of 12": the playing chapter's place in the queue the skins list
      try {
        var c = getCtx() || {};
        if (c.total > 1 && c.curNum > 0) return c.curNum + ' of ' + c.total;
      } catch (_) { /* no ctx */ }
      return '';
    }
    function offlineApi() { // the iOS app only (offline.js: `enabled` needs the host's `downloads` capability); null in a browser
      var o = (typeof window !== 'undefined' && window.FileTube && window.FileTube.offline) || null;
      // opt-in by the VIEW (extras.offlineKind: music says 'track'): a view that names no kind (podcasts) keeps the browser download
      return (o && o.enabled && inMainDoc && extrasCfg && extrasCfg.offlineKind) ? o : null;
    }
    function skinAccentId() { var id = ''; try { id = (typeof SKINS.activeSkinId === 'function') ? SKINS.activeSkinId() : ''; } catch (_) { id = ''; } return id; }
    function trayIsActive() {
      if (inMainDoc || !stickerCfg || !stickerCfg.tray || typeof stickerCfg.tray.enabled !== 'function') return false;
      try { return !!stickerCfg.tray.enabled(); } catch (_) { return false; }
    }
    function trayBodyNow() { try { return !!(doc.body && doc.body.classList.contains('mms-tray')); } catch (_) { return false; } }

    // ---- the tile grid ----
    // o: { icon | glyph, label, cap, pressed, off (disabled in place), attrs, tag: 'a' (Download on the web) }
    function stickerTile(o) {
      var U = uiApi();
      var b = U.button({ variant: 'tonal', shape: 'stack', icon: o.icon, label: o.label, pressed: o.pressed, doc: doc });
      b.classList.add('mms-ss__tile');
      if (o.glyph) { // Speed: the current rate IS the tile's big glyph
        var g = mk('span', 'ui-btn__icon mms-ss__glyph', o.glyph);
        b.insertBefore(g, b.firstChild);
      }
      var lbl = b.querySelector('.ui-btn__label');
      b.appendChild(mk('span', 'mms-ss__cap', o.cap || ' '));
      if (lbl) lbl.classList.add('mms-ss__lbl');
      flag(b, o.attrs || {});
      if (o.tag === 'a') { // a link styled as a tile: the web Download tile keeps today's browser download
        var a = mk('a', b.className);
        while (b.firstChild) a.appendChild(b.firstChild);
        for (var i = 0; i < b.attributes.length; i++) { if (b.attributes[i].name !== 'class' && b.attributes[i].name !== 'type') a.setAttribute(b.attributes[i].name, b.attributes[i].value); }
        b = a;
      }
      if (o.off) setUnavailable(b);
      return b;
    }
    function ringNode(progress) { // the offline progress ring (--p is data the stylesheet consumes, as ui.thumb's progress does)
      var r = mk('span', 'ui-btn__icon mms-ss__ring');
      r.setAttribute('aria-hidden', 'true');
      r.style.setProperty('--p', String(Math.max(0, Math.min(1, Number(progress) || 0))));
      return r;
    }
    function downloadTile(item, ready) {
      var off = offlineApi();
      var baseId = extrasCfg ? extrasCfg.getBaseId() : null;
      if (off && baseId) {
        var st = off.state(extrasCfg.offlineKind, baseId);
        var active = st.state === 'queued' || st.state === 'downloading' || st.state === 'paused' || st.state === 'waitingForWifi';
        var pct = (typeof st.progress === 'number') ? Math.round(st.progress * 100) : null;
        var cap = st.state === 'done' ? 'Saved' : (active ? (pct === null ? 'Saving' : pct + '%') : (st.state === 'failed' ? 'Retry' : 'Save'));
        var t = stickerTile({ icon: st.state === 'done' ? 'check' : 'download', label: 'Download', cap: cap, pressed: st.state === 'done' || active, off: !baseId || !extrasEligible(),
          attrs: { 'data-skin-offline': '', 'data-skin-download': '' } });
        if (active) { var slot = t.querySelector('.ui-btn__icon'); if (slot) t.replaceChild(ringNode(st.progress), slot); }
        return t;
      }
      var href = '';
      if (item) { try { href = extrasDownloadHref(item); } catch (_) { href = ''; } }
      var d = stickerTile({ icon: 'download', label: 'Download', tag: 'a', off: !ready || !extrasMenu.has('download'),
        attrs: { 'data-skin-x': 'download', 'data-skin-download': '', href: (ready && extrasMenu.has('download') && href) || null, download: '' } });
      return d;
    }
    function extrasDownloadHref(item) {
      try { if (extrasCfg && typeof extrasCfg.downloadUrl === 'function') return extrasCfg.downloadUrl(item); } catch (_) { /* fall through */ }
      return '/video/' + encodeURIComponent(item.id) + '?download=1';
    }
    function buildGrid() {
      var rate = liveRate();
      var loopOn = liveLoop();
      var chapterNow = isChapterNow();
      var item = extrasMenu.getItem();
      var ready = extrasEligible() && !!item;
      var grid = mk('div', 'mms-ss__grid');
      grid.setAttribute('role', 'group');
      grid.setAttribute('aria-label', 'Player controls');
      // Like: says what it will like (R2) - the playing chapter when it has its own row, else the track
      var liked = !!(item && item.liked === true);
      var chapterLike = !!(item && typeof item.likeTargetId === 'string' && item.likeTargetId);
      var likeTile = stickerTile({ icon: { off: 'favorite', on: 'favorite.fill' }, label: 'Like', pressed: liked, off: !ready || !extrasMenu.has('like'),
        cap: liked ? 'Liked' : (chapterLike ? 'chapter' : 'track'), attrs: { 'data-skin-x': 'like', 'data-skin-like': '' } });
      grid.appendChild(likeTile);
      // Chapters: the existing Add / Edit chapters editor (Dean, 2026-10-13); only on a chaptered track the viewer may edit
      var chOk = chapterNow && hookBool('chapters', 'visible') === true;
      grid.appendChild(stickerTile({ icon: 'toc', label: 'Chapters', cap: chOk ? chapterPosition() : '', off: !chOk, attrs: { 'data-skin-chapters': '' } }));
      // Loop / Shuffle: toggles; on = the selected state (R3). The chapter-loop meaning (v1.279) rides the caption.
      grid.appendChild(stickerTile({ icon: 'repeat', label: 'Loop', pressed: loopOn, cap: loopOn ? (chapterNow ? 'Chapter' : 'On') : 'Off', attrs: { 'data-skin-loop': '' } }));
      var shHook = hookBool('shuffle', 'enabled');
      grid.appendChild(stickerTile({ icon: 'shuffle', label: 'Shuffle', pressed: shHook === true, cap: shHook === true ? 'On' : 'Off', off: shHook === null,
        attrs: { 'data-skin-shufflemode': '' } }));
      var sp = stickerTile({ glyph: (rate === 1 ? '1' : String(rate)) + '×', label: 'Speed', pressed: rate !== 1, cap: rate === 1 ? 'Normal' : (rate < 1 ? 'Slower' : 'Faster'),
        attrs: { 'data-skin-speedtoggle': '', 'aria-expanded': speedOpen ? 'true' : 'false', 'data-rate': String(rate) } });
      grid.appendChild(sp);
      if (nativeAudioApi()) { // v1.397.0 (D13): the sleep timer, native's alone
        var sl = sleepState();
        grid.appendChild(stickerTile({ icon: 'dark_mode', label: 'Sleep', pressed: sl.mode !== 'off', cap: sleepCap(sl),
          attrs: { 'data-skin-sleeptoggle': '', 'aria-expanded': sleepOpen ? 'true' : 'false' } }));
      }
      grid.appendChild(stickerTile({ icon: 'share', label: 'Share', off: !ready || !extrasMenu.has('share'), attrs: { 'data-skin-x': 'share', 'data-skin-share': '' } }));
      grid.appendChild(downloadTile(item, ready));
      grid.appendChild(stickerTile({ icon: 'more_horiz', label: 'More', attrs: { 'data-skin-more': '' } }));
      return grid;
    }
    function buildSpeedStrip() {
      var U = uiApi();
      var rate = liveRate();
      var strip = mk('div', 'mms-ss__strip');
      strip.setAttribute('role', 'group');
      strip.setAttribute('aria-label', 'Playback speed');
      strip.hidden = !speedOpen;
      MMS_SPEED_RATES.forEach(function (r) {
        var c = U.chip({ kind: 'filter', selected: r === rate, label: (r === 1 ? '1' : String(r)) + '×', doc: doc });
        c.setAttribute('data-skin-speed', String(r));
        strip.appendChild(c);
      });
      return strip;
    }
    function skinSwatch(id) { // the same swatch Settings draws (style.css .skin-swatch.mms-<id>); no per-skin colour is invented
      var s = (typeof SKINS.skinById === 'function') ? SKINS.skinById(id) : null;
      var w = mk('span', 'mms-ss__sw');
      w.setAttribute('aria-hidden', 'true');
      w.appendChild(mk('span', 'skin-swatch mms-' + id + (s && s.base ? ' mms-' + s.base : '') + (s && s.look ? ' mms-look-' + s.look : '')));
      return w;
    }
    function buildSkinRow() {
      var U = uiApi();
      var active = skinAccentId();
      var activeLabel = '';
      (SKINS.SKINS || []).forEach(function (s) { if (s.id === active) activeLabel = s.label; });
      var list = U.list({ size: 'media', media: 'avatar', actions: 1, grouped: true, label: 'Skin', doc: doc });
      var row = U.row({ title: 'Skin', meta: activeLabel, media: skinSwatch(active), actions: [icn('chevron_right')], onClick: noop, doc: doc });
      row.setAttribute('data-skin-skins', '');
      list.appendChild(row);
      return list;
    }
    // The TRAY keeps its short inline Color chips (v1.332: the registry's Click colorways - those picks genuinely restyle the
    // tray, the rest would no-op there; the plain-window pop-out fallback shows the tray with NO tray hook, so it lists the
    // whole registry headed Skin). The same picks, headings and data-skin-pick hook as ever, drawn as the sheet's own
    // filter pills (v1.388.0: the old .mms-sm-chip look retired with the popover).
    function buildTrayChips() {
      var U = uiApi();
      var trayActive = trayIsActive();
      var active = skinAccentId();
      var chipSkins = (SKINS.SKINS || []).filter(function (s) { return !trayActive || s.menus === 'click'; });
      var wrap = mk('div', 'mms-ss__tray');
      var h = mk('div', 'mms-ss__h', trayActive ? 'Color' : 'Skin');
      h.id = smId('skin');
      wrap.appendChild(h);
      var g = mk('div', 'mms-ss__chips mms-ss__chips--wrap');
      g.setAttribute('role', 'group');
      g.setAttribute('aria-labelledby', h.id);
      chipSkins.forEach(function (s) {
        var c = U.chip({ kind: 'filter', selected: s.id === active, label: s.label, doc: doc });
        c.setAttribute('data-skin-pick', s.id);
        g.appendChild(c);
      });
      wrap.appendChild(g);
      return wrap;
    }
    function offlineNote() { // the failed save's words (offline.js ERROR_COPY), under the grid
      var off = offlineApi();
      var baseId = extrasCfg ? extrasCfg.getBaseId() : null;
      if (!off || !baseId) return null;
      var st = off.state(extrasCfg.offlineKind, baseId);
      if (st.state !== 'failed') return null;
      var n = mk('p', 'mms-ss__note', off.errorCopy(st.error));
      n.setAttribute('role', 'status');
      return n;
    }
    function renderMain() {
      var body = sheetBody;
      if (!body) return;
      clearNode(body);
      body.removeAttribute('data-sm-page');
      body.appendChild(buildGrid());
      body.appendChild(buildSpeedStrip());
      if (nativeAudioApi()) body.appendChild(buildSleepStrip()); // v1.397.0 (D13)
      var note = offlineNote();
      if (note) body.appendChild(note);
      body.appendChild((trayIsActive() || trayBodyNow()) ? buildTrayChips() : buildSkinRow());
    }

    // ---- the header: the playing item on page 1, Back + the page name on a page ----
    function ctxTrack() { try { return (getCtx() || {}).track || {}; } catch (_) { return {}; } }
    function iconButton(name, label, attrs) {
      var b = uiApi().button({ variant: 'plain', shape: 'icon', icon: name, ariaLabel: label, doc: doc });
      return flag(b, attrs);
    }
    function renderHead() {
      var head = sheetHead;
      if (!head) return;
      clearNode(head);
      var U = uiApi();
      if (sheetPage === 'main') {
        var tr = ctxTrack();
        var title = tr.title || 'Now playing';
        head.appendChild(U.avatar({ kind: 'album', size: 'md', url: tr.artUrl || '', name: title, doc: doc }));
        var tx = mk('div', 'mms-ss__ttl');
        tx.appendChild(mk('b', 'mms-ss__t', title));
        var meta = [tr.artist, tr.album].filter(function (x) { return !!x; }).join(' · ');
        tx.appendChild(mk('span', 'mms-ss__m', meta));
        head.appendChild(tx);
        if (homeAvailable()) head.appendChild(iconButton('home', 'Home', { 'data-skin-home': '' }));
        var chOn = inMainDoc ? hookBool('channel', 'visible') : null;
        if (chOn) head.appendChild(iconButton('folder', 'Go to channel', { 'data-skin-channel': '' }));
      } else {
        var back = U.button({ variant: 'plain', size: 'md', icon: 'arrow_back', label: 'Back', doc: doc });
        back.setAttribute('data-skin-extras-back', '');
        head.appendChild(back);
        head.appendChild(mk('b', 'mms-ss__t mms-ss__pg', sheetPage === 'skins' ? 'Skin' : 'More'));
      }
    }
    // v1.333: can the lighting driver light the skin this surface shows? (the driver's own isPocket)
    function lightingHere() {
      if (!lighting) return false;
      // the driver's own answer: a Click colorway, and never the Nano tray (body.mms-tray - the tray is never
      // lit, whatever the sticker's tray hook says: the plain-window pop-out fallback has none)
      try { return SKINS.menuStyle(getSkinId()) === 'click' && !(doc.body && doc.body.classList.contains('mms-tray')); } catch (_) { return false; }
    }
    // Inject the sticker + its button into a freshly-painted panel. The
    // v1.240 marker keys off what stickerIconHtml ACTUALLY renders (a partial emoji pref
    // with no value falls through to the logo image and must be un-circled - both seats).
    function injectSticker() {
      var wrap = doc.createElement('div');
      wrap.className = 'mms-sticker-wrap';
      var pref = readStickerPref();
      var imgCls = (pref.kind === 'emoji' && pref.value) ? '' : ' mms-sticker--img';
      var szCls = ' mms-sticker-sz-' + stickerSize();     // default | 2x | 3x
      var tiltCls = ' mms-sticker-tilt-' + stickerTilt();  // straight | left | right
      closeStickerMenu(); // a repaint (an auto-advance, a skin change) replaces the surface the open sheet describes: it closes, as the popover did
      wrap.innerHTML =
        '<button type="button" class="mms-sticker' + imgCls + szCls + tiltCls + '" data-skin-sticker aria-haspopup="true" aria-expanded="false" aria-label="Player options">' + stickerIconHtml() + '</button>';
      // Offline: a bundle path that 404s moves to the next candidate; when none is left the image is removed (never a broken-image glyph).
      var stickerImg = wrap.querySelector('img[data-fallbacks], img.mms-sticker-ic');
      if (stickerImg && offlineStickerSources('logo')) {
        stickerImg.addEventListener('error', function () {
          var rest = (stickerImg.getAttribute('data-fallbacks') || '').split(' ').filter(Boolean);
          if (!rest.length) { if (stickerImg.parentNode) stickerImg.parentNode.removeChild(stickerImg); return; }
          stickerImg.setAttribute('data-fallbacks', rest.slice(1).join(' '));
          stickerImg.src = rest[0];
        });
      }
      // v1.408.0 (gate r1 qa S3): before Hold's dim layer, so the dim (the same local z) paints over it by DOM order
      var dimLayer = panel.querySelector('.ip-dim');
      if (dimLayer && dimLayer.parentNode === panel) panel.insertBefore(wrap, dimLayer); else panel.appendChild(wrap);
    }
    // ---- the Skin page: search, the last skins picked, then the registry's own groups (SKIN_LINES via skinFamilies) ----
    function recentSkinIds() {
      var raw = [];
      try { raw = JSON.parse(window.localStorage.getItem(STICKER_RECENT_KEY) || '[]'); } catch (_) { raw = []; }
      if (!Array.isArray(raw)) raw = [];
      var known = (SKINS.SKINS || []).map(function (s) { return s.id; });
      return raw.filter(function (id) { return typeof id === 'string' && known.indexOf(id) >= 0; });
    }
    function noteRecentSkin(id) {
      var list = recentSkinIds().filter(function (x) { return x !== id; });
      list.unshift(id);
      try { window.localStorage.setItem(STICKER_RECENT_KEY, JSON.stringify(list.slice(0, 8))); } catch (_) { /* private mode: no history */ }
    }
    function skinRowLabel(s) { // the group header names the line; the row carries the generation and colour: "Slim 4 Red" (v1.391.0: no G, no year)
      return s.label;
    }
    function renderSkins() {
      var body = sheetBody;
      if (!body) return;
      var U = uiApi();
      clearNode(body);
      body.setAttribute('data-sm-page', 'skins');
      warmSkinArtList(); // v1.386.0: start every listed skin's photos while the list is read
      var active = skinAccentId();
      var all = SKINS.SKINS || [];
      var byId = {};
      all.forEach(function (s) { byId[s.id] = s; });
      var search = mk('div', 'mms-ss__search');
      var input = mk('input', 'ui-field__input');
      input.setAttribute('type', 'search');
      input.setAttribute('placeholder', 'Search ' + all.length + ' skins');
      input.setAttribute('aria-label', 'Search skins');
      input.setAttribute('autocomplete', 'off');
      input.setAttribute('data-skin-search', '');
      search.appendChild(input);
      body.appendChild(search);
      // Recent: the active skin first, then the last picks (4 in all)
      var recent = [active].concat(recentSkinIds().filter(function (x) { return x !== active; })).filter(function (x) { return !!byId[x]; }).slice(0, 4);
      var recentWrap = mk('div', 'mms-ss__recent');
      recentWrap.appendChild(mk('div', 'mms-ss__h', 'Recent'));
      var chips = mk('div', 'mms-ss__chips');
      chips.setAttribute('role', 'group');
      chips.setAttribute('aria-label', 'Recent skins');
      recent.forEach(function (id) {
        var c = U.chip({ kind: 'filter', selected: id === active, label: byId[id].label, doc: doc });
        c.setAttribute('data-skin-pick', id);
        chips.appendChild(c);
      });
      recentWrap.appendChild(chips);
      body.appendChild(recentWrap);
      var groups = mk('div', 'mms-ss__groups');
      var fams = (typeof SKINS.skinFamilies === 'function') ? SKINS.skinFamilies() : [{ key: 'all', label: 'Skins', ids: all.map(function (s) { return s.id; }) }];
      // v1.388.0 (Dean): the groups are the registry's LINES (Classic, Mini, Slim, ...), each COLLAPSED to one header row
      // (name, count, chevron) except the one holding the active skin; a family with no line (Original, Cider, Nordic) is its own group
      var lineLabel = {};
      (typeof SKINS.skinLines === 'function' ? SKINS.skinLines() : []).forEach(function (ln) { lineLabel[ln.key] = ln.label; });
      var grp = [];
      var byKey = {};
      fams.forEach(function (fam) {
        var key = fam.line || fam.key;
        if (!byKey[key]) { byKey[key] = { key: key, label: fam.line ? (lineLabel[fam.line] || fam.line) : fam.label, ids: [] }; grp.push(byKey[key]); }
        byKey[key].ids = byKey[key].ids.concat(fam.ids);
      });
      grp.forEach(function (g) {
        var open = g.ids.indexOf(active) >= 0;
        var sec = mk('section', 'mms-ss__grp');
        sec.setAttribute('data-fam', g.label.toLowerCase());
        sec.setAttribute('data-open', open ? '1' : '0');
        var head = U.button({ variant: 'plain', size: 'md', icon: 'expand_more', label: g.label, doc: doc });
        head.classList.add('mms-ss__gh');
        head.setAttribute('data-skin-group', g.key);
        head.setAttribute('aria-expanded', open ? 'true' : 'false');
        head.appendChild(mk('span', 'mms-ss__gc', String(g.ids.length)));
        sec.appendChild(head);
        var list = U.list({ size: 'compact', media: 'avatar', aside: 'text', grouped: true, label: g.label, doc: doc });
        list.hidden = !open;
        g.ids.forEach(function (id) {
          var s = byId[id];
          if (!s) return;
          var label = skinRowLabel(s);
          var row = U.row({ title: label, media: skinSwatch(id), aside: id === active ? icn('check') : null, onClick: noop, doc: doc });
          row.setAttribute('data-skin-pick', id);
          row.setAttribute('data-label', (label + ' ' + s.label + ' ' + g.label).toLowerCase());
          if (id === active) row.setAttribute('aria-current', 'true');
          list.appendChild(row);
        });
        sec.appendChild(list);
        groups.appendChild(sec);
      });
      body.appendChild(groups);
      var none = mk('p', 'mms-ss__note', 'No skins match.');
      none.hidden = true;
      body.appendChild(none);
      input.addEventListener('input', function () {
        var q = input.value.trim().toLowerCase();
        var shown = 0;
        var secs = groups.querySelectorAll('.mms-ss__grp');
        for (var i = 0; i < secs.length; i++) {
          var rows = secs[i].querySelectorAll('.ui-row');
          var any = false;
          for (var j = 0; j < rows.length; j++) {
            var hit = !q || (rows[j].getAttribute('data-label') || '').indexOf(q) >= 0;
            rows[j].hidden = !hit;
            if (hit) { any = true; shown++; }
          }
          secs[i].hidden = !any;
          // search ignores collapse: while there is text every match shows and the header is not a toggle; clearing restores
          var hd = secs[i].querySelector('.mms-ss__gh');
          var isOpen = secs[i].getAttribute('data-open') === '1';
          secs[i].querySelector('.ui-list').hidden = q ? false : !isOpen;
          hd.setAttribute('aria-expanded', (q || isOpen) ? 'true' : 'false');
          if (q) hd.setAttribute('aria-disabled', 'true'); else hd.removeAttribute('aria-disabled');
        }
        none.hidden = shown > 0;
        recentWrap.hidden = !!q;
      });
    }

    // ---- the More page: today's Extras regrouped as FileTube rows (every render gate kept) ----
    function moreList(label) { return uiApi().list({ size: 'default', media: 'avatar', grouped: true, label: label, doc: doc }); }
    function moreRow(o) { // o: { title (text or node), icon, attrs, danger }
      var r = uiApi().row({ title: o.title, media: icn(o.icon), onClick: noop, danger: !!o.danger, doc: doc });
      return flag(r, o.attrs || {});
    }
    function toggleRow(o) { // a switch row: the ROW carries the flag (one toggle per tap), the switch only draws the state
      var U = uiApi();
      var sw = U.switch({ checked: !!o.on, label: o.title, doc: doc });
      var r = U.row({ title: o.title, media: icn(o.icon), onClick: noop, actions: [sw, null], doc: doc });
      return flag(r, o.attrs || {});
    }
    function actTitle(text) { var t = mk('span', 'mms-sm-actlbl', text); return t; } // extrasToggleFlag writes the label here
    function renderMore() {
      var body = sheetBody;
      if (!body) return;
      var U = uiApi();
      clearNode(body);
      body.setAttribute('data-sm-page', 'more');
      var item = extrasMenu.getItem();
      var canModify = extrasMenu.canModify();
      var ready = extrasEligible() && !!item;
      var pg = mk('div', 'mms-ss__pages');
      // group 1: Autoplay, Start radio, Watch (+ the pop-out's Tray); each only where the view supplies its hook
      var g1 = U.list({ size: 'default', media: 'avatar', actions: 2, grouped: true, label: 'Playback', doc: doc });
      var gAny = false;
      if (stickerCfg.autoplay && typeof stickerCfg.autoplay.enabled === 'function') {
        var apOn = hookBool('autoplay', 'enabled') === true;
        g1.appendChild(toggleRow({ title: 'Autoplay', icon: 'play_arrow', on: apOn, attrs: { 'data-skin-autoplay': '' } })); gAny = true;
      }
      if (hookBool('radio', 'visible')) { g1.appendChild(moreRow({ title: 'Start radio', icon: 'radio', attrs: { 'data-skin-radio': '' } })); gAny = true; }
      if (hookBool('watchBack', 'visible')) { g1.appendChild(moreRow({ title: 'Watch', icon: 'tv', attrs: { 'data-skin-watchback': '' } })); gAny = true; }
      if (!inMainDoc && stickerCfg.tray && typeof stickerCfg.tray.enabled === 'function') {
        var trOn = hookBool('tray', 'enabled') === true;
        g1.appendChild(toggleRow({ title: 'Tray', icon: 'picture_in_picture_alt', on: trOn, attrs: { 'data-skin-tray': '' } })); gAny = true;
      }
      if (gAny) pg.appendChild(g1);
      // group 2: Lighting as ONE segmented control (Off / Subtle / Bold / Ambient), only where the driver can light THIS skin
      if (!trayIsActive() && lightingHere()) {
        var lst = null;
        try { lst = lighting.state(); } catch (_) { lst = null; }
        var cur = (lst && lst.strength) || 'off';
        var sec = mk('section', 'mms-ss__light');
        sec.appendChild(mk('div', 'mms-ss__h', 'Lighting'));
        var seg = U.segmented({ label: 'Lighting', value: cur, doc: doc, options: (SKINS.LIGHTING_STRENGTHS || []).map(function (r) { return { value: r.value, label: r.label }; }) });
        var segItems = seg.querySelectorAll('.ui-segmented__item');
        for (var si = 0; si < segItems.length; si++) segItems[si].setAttribute('data-skin-lighting', segItems[si].getAttribute('data-value'));
        sec.appendChild(seg);
        if (lst && lst.note) sec.appendChild(mk('p', 'mms-ss__note', lst.note));
        pg.appendChild(sec);
      }
      // group 3: the item actions (a library-backed track, in the main document: Extras' own gate)
      if (ready) {
        var has = extrasMenu.has;
        var watched = item.watchState === 'watched';
        var wOn = (extrasCfg.watchedLabels && extrasCfg.watchedLabels.on) || 'Watched';
        var wOff = (extrasCfg.watchedLabels && extrasCfg.watchedLabels.off) || 'Mark watched';
        var hasWatchUrl = extrasMenu.hasSource(item);
        var g3 = moreList('Actions');
        if (has('queue')) g3.appendChild(moreRow({ title: 'Add to queue', icon: 'playlist_add', attrs: { 'data-skin-x': 'queue' } }));
        if (has('queue-next')) g3.appendChild(moreRow({ title: 'Play next', icon: 'queue_music', attrs: { 'data-skin-x': 'queue-next' } }));
        if (has('watched')) g3.appendChild(moreRow({ title: actTitle(watched ? wOn : wOff), icon: 'visibility', attrs: { 'data-skin-x': 'watched', 'aria-pressed': watched ? 'true' : 'false'} }));
        if (has('transcript') && item.hasSubtitles === true) g3.appendChild(moreRow({ title: 'Transcript', icon: 'subject', attrs: { 'data-skin-x': 'transcript' } }));
        if (has('reheat') && hasWatchUrl) g3.appendChild(moreRow({ title: 'Reheat', icon: 'local_fire_department', attrs: { 'data-skin-x': 'reheat' } }));
        if (g3.firstChild) pg.appendChild(g3);
        // group 4: chapters and the folder - the library-modify gates are Extras' own
        var g4 = moreList('Library');
        if (canModify && typeof extrasCfg.onChapterSnap === 'function' && typeof item.chapterSnapIndex === 'number') g4.appendChild(moreRow({ title: 'Fix chapter times', icon: 'schedule', attrs: { 'data-skin-x': 'chapter-snap' } }));
        if (canModify && typeof extrasCfg.onChapters === 'function' && has('chapters')) {
          var hasCh = Array.isArray(item.chapters) && item.chapters.length > 0;
          g4.appendChild(moreRow({ title: hasCh ? 'Edit chapters' : 'Add chapters', icon: 'edit', attrs: { 'data-skin-x': 'chapters' } }));
        }
        if (has('move') && canModify) g4.appendChild(moreRow({ title: 'Move to folder', icon: 'folder', attrs: { 'data-skin-x': 'move' } }));
        if (g4.firstChild) pg.appendChild(g4);
        // group 5: Delete, alone
        if (has('delete') && (canModify || extrasCfg.deleteNeedsModify === false)) {
          var g5 = moreList('Danger');
          g5.appendChild(moreRow({ title: 'Delete', icon: 'delete', danger: true, attrs: { 'data-skin-x': 'delete' } }));
          pg.appendChild(g5);
        }
      } else if (!inMainDoc && stickerCfg.chapters && hookBool('chapters', 'visible')) {
        // the pop-out has no item page: its one library action is the chapter editor, opened in THIS window
        var gp = moreList('Library');
        var chLbl = 'Add chapters';
        try { if (typeof stickerCfg.chapters.label === 'function') chLbl = String(stickerCfg.chapters.label() || chLbl); } catch (_) { /* keep the default */ }
        gp.appendChild(moreRow({ title: chLbl, icon: 'edit', attrs: { 'data-skin-chapters': '' } }));
        pg.appendChild(gp);
      } else if (inMainDoc && extrasEligible() && !item && !extrasLoadDone) {
        pg.appendChild(mk('p', 'mms-ss__note', 'Loading…'));
      } else if (inMainDoc && extrasEligible() && !item) {
        pg.appendChild(mk('p', 'mms-ss__note', 'More actions aren’t available for this track.'));
      }
      body.appendChild(pg);
    }
    // The "watched" row was drawn with .is-on by the old Extras page; the flag's flip toggles aria-pressed and the label only.
    // (extrasToggleFlag also toggles .is-on on the element: harmless on a row, it carries no .is-on rule.)

    function showPage(p) {
      if (!sheetBody) return;
      sheetPage = p;
      renderHead();
      if (p === 'skins') renderSkins(); else if (p === 'more') renderMore(); else renderMain();
    }
    var extrasLoadDone = false; // the sheet's open-time item load settled (a null item then means "not available", not "loading")

    // #281 (c) (v1.334) kept: a page switch or a rebuild replaces the focused control, and focus must not fall to BODY.
    // A page opens on its Back; Back returns to the control that opened it; a rebuild (a Speed / Loop / Lighting tap, a
    // late answer) refocuses the SAME control. The header (Back) and the body are both searched.
    function smId(name) { return 'mms-sm-' + name; } // the tray chips' heading id (aria-labelledby): one sticker sheet per document
    function focusInMenu(sel) {
      var host = sheetOpen() ? sheetCtl.el : null;
      var el = (host && sel) ? host.querySelector(sel) : null;
      // a ui.row with trailing actions is a DIV whose title carries the button (ui.js row): focus the control inside it
      if (el && !/^(BUTTON|A|INPUT)$/.test(el.tagName)) el = el.querySelector('button, a, input, [tabindex]') || el;
      if (el && typeof el.focus === 'function') { try { el.focus(); } catch (_) { /* detached */ } }
    }
    // The focused control's identity, as a selector that finds its twin after a rebuild.
    function menuFocusSel() {
      var host = sheetOpen() ? sheetCtl.el : null;
      var a = null;
      try { a = doc.activeElement; } catch (_) { a = null; }
      if (!a || !host || !host.contains(a) || typeof a.getAttribute !== 'function') return null;
      var el = a.closest ? (a.closest('[data-skin-lighting],[data-skin-speed],[data-skin-sleep],[data-skin-pick],[data-skin-x]') || a) : a;
      var valued = ['data-skin-lighting', 'data-skin-speed', 'data-skin-sleep', 'data-skin-pick', 'data-skin-x'];
      for (var i = 0; i < valued.length; i++) { var v = el.getAttribute(valued[i]); if (v !== null) return '[' + valued[i] + '="' + String(v).replace(/["\\]/g, '') + '"]'; }
      var flags = ['data-skin-loop', 'data-skin-shufflemode', 'data-skin-autoplay', 'data-skin-skins', 'data-skin-more', 'data-skin-speedtoggle', 'data-skin-sleeptoggle', 'data-skin-home', 'data-skin-watchback',
        'data-skin-channel', 'data-skin-chapters', 'data-skin-tray', 'data-skin-radio', 'data-skin-offline', 'data-skin-extras-back', 'data-skin-search'];
      for (var j = 0; j < flags.length; j++) { var f = a.closest ? a.closest('[' + flags[j] + ']') : null; if (f) return '[' + flags[j] + ']'; }
      return null;
    }
    // ---- v1.334 THE STICKER CATCHES THE LIGHT (Dean: "It should have like sheen on it ... as if it's
    // literally a sticker, like lightly raised ... I don't want us to go crazy on the lighting effects, but
    // like it should hit it"; plan 2026-09-25-pocket-open-ask-sticker-light, item 2) ----
    // The driver tells the engine every light it writes and every clear (onLight); the engine hands the
    // sticker it painted, the light (null = unlit) and the strength to the driver module's painter
    // (pocket-lighting.js paintSticker: the gloss and shade drawn from the sticker's own shape). Only a LIT
    // Click panel lights its sticker; a fresh sticker (every paint injects one) starts with nothing drawn.
    var stickerLight = null; // the light the driver last wrote ({x, y}; null = unlit)
    function onStickerLight(x, y) {
      stickerLight = (x === null || x === undefined) ? null : { x: Number(x) || 0, y: Number(y) || 0 };
      paintStickerLight();
    }
    function paintStickerLight() {
      var btn = panel.querySelector('[data-skin-sticker]');
      if (!btn || !LIT || typeof LIT.paintSticker !== 'function') return;
      var on = !!stickerLight && panel.classList.contains('mms-lit') && panel.classList.contains('mms-ipod');
      LIT.paintSticker(btn, on ? stickerLight : null, { strong: panel.classList.contains('mms-lit-strong'), win: win, doc: doc });
    }
    // Re-render the page the sheet is on (a toggle, a pick, a late answer), keeping the focused control. The Speed strip
    // state is the sheet's, so a re-render of page 1 keeps it as it is.
    function refreshStickerMenu(focusSel) {
      if (!sheetOpen() || !uiApi()) return; // (a late answer after the page is gone has no ui to draw with)
      var keep = focusSel || menuFocusSel(); // read BEFORE the rebuild replaces the control
      renderHead();
      if (sheetPage === 'skins') { /* the skin page is a list the user is scanning: a refresh never rebuilds it */ }
      else if (sheetPage === 'more') renderMore();
      else renderMain();
      if (keep) focusInMenu(keep);
    }
    function closeStickerMenu() {
      if (sheetCtl) { try { sheetCtl.close(); } catch (_) { /* already closing */ } }
    }
    // Opens the sheet: ui.sheet builds the container (scrim, grab bar, header with Close, scroll body); the item the
    // actions need loads once, here, and the tiles that depend on it redraw when it lands (a null item = those tiles
    // stay disabled in place).
    function openStickerSheet() {
      var U = uiApi();
      if (!U || typeof U.sheet !== 'function' || sheetOpen()) return;
      try { var FI = window.FTIcons; if (FI && typeof FI.inject === 'function') FI.inject(undefined, doc); } catch (_) { /* the main document already carries the sprite */ } // a pop-out document has no sprite of its own
      sheetPage = 'main';
      speedOpen = false;
      sleepOpen = false;
      stickerReturnSel = null;
      extrasLoadDone = false;
      var body = mk('div', 'mms-ss');
      body.setAttribute('data-skin-sticker-menu', '');
      sheetBody = body;
      var ctl = U.sheet({
        variant: 'bottom', label: 'Player options', content: body, doc: doc, win: win,
        signal: (extrasCfg && extrasCfg.signal) || undefined,
        onClosing: function () {
          if (sheetCtl === ctl) { sheetCtl = null; sheetBody = null; sheetHead = null; }
          if (offUnsub) { try { offUnsub(); } catch (_) { /* gone */ } offUnsub = null; }
          if (naUnsub) { try { naUnsub(); } catch (_) { /* gone */ } naUnsub = null; }
          extrasMenu.cancelPending(); // a late item never lands on a closed sheet
          var btn = panel.querySelector('[data-skin-sticker]');
          if (btn) btn.setAttribute('aria-expanded', 'false');
        },
      });
      sheetCtl = ctl;
      var closeBtn = ctl.el.querySelector('.ui-sheet__close');
      sheetHead = mk('div', 'mms-ss__head');
      ctl.el.querySelector('.ui-sheet__header').insertBefore(sheetHead, closeBtn);
      renderHead();
      renderMain();
      ctl.el.addEventListener('click', handleSheetClick);
      ctl.open();
      ctl.el.classList.add('mms-ss-root'); // AFTER open(): ui.sheet re-writes the element's className when it opens
      ctl.el.setAttribute('data-skin', skinAccentId());
      var sbtn = panel.querySelector('[data-skin-sticker]');
      if (sbtn) sbtn.setAttribute('aria-expanded', 'true');
      var off = offlineApi();
      if (off && typeof off.onChange === 'function') offUnsub = off.onChange(function () { if (sheetOpen() && sheetPage === 'main') redrawDownloadTile(); });
      var naNow = nativeAudioApi(); // v1.397.0 (D13): a sleep change native reports (it fired, it was armed elsewhere) redraws the tile
      if (naNow && typeof naNow.onChange === 'function') naUnsub = naNow.onChange(function () { if (sheetOpen() && sheetPage === 'main') refreshStickerMenu(); });
      if (extrasEligible()) extrasMenu.load().then(function () { extrasLoadDone = true; });
      else extrasLoadDone = true;
    }
    function redrawDownloadTile() { // an offline state change touches ONLY the Download tile (and the error line under the grid)
      if (!sheetBody) return;
      var old = sheetBody.querySelector('[data-skin-download]');
      var keep = (old && doc.activeElement === old);
      if (old && old.parentNode) {
        var item = extrasMenu.getItem();
        var fresh = downloadTile(item, extrasEligible() && !!item);
        old.parentNode.replaceChild(fresh, old);
        if (keep) { try { fresh.focus(); } catch (_) { /* detached */ } }
      }
      var oldNote = sheetBody.querySelector('.mms-ss__note');
      var note = offlineNote();
      if (oldNote && !note) oldNote.parentNode.removeChild(oldNote);
      else if (note && !oldNote) sheetBody.insertBefore(note, sheetBody.querySelector('.mms-ss__strip').nextSibling);
      else if (note && oldNote) oldNote.textContent = note.textContent;
    }
    function applyStickerSpeed(rate) {
      var r = Number(rate);
      if (MMS_SPEED_RATES.indexOf(r) === -1) return;
      var mp = hostCtl('media-player');
      if (mp) {
        mp.playbackRate = r;
        // v1.238 gate CRITICAL (both seats): set defaultPlaybackRate TOO. The HTML load()
        // algorithm resets playbackRate to defaultPlaybackRate on every new resource, and
        // player.js reads ft-rate only ONCE at page init - so WITHOUT this the chosen rate
        // silently reverts to 1x on the next track's load() (the v1.22.1 bug class).
        mp.defaultPlaybackRate = r;
      }
      try { window.localStorage.setItem(RATE_KEY, String(r)); } catch (_) { /* best-effort */ }
    }
    function toggleStickerLoop() {
      var pl = stickerPlayer();
      if (pl && typeof pl.setLoop === 'function') pl.setLoop(!liveLoop());
    }

    // v1.278: the Extras action core lives in the shared createExtrasMenu factory (reused by the desktop /music actions
    // menu). v1.388.0: the sheet loads the item once at open (load()) and dispatches Like / Share / Download and every More
    // row through the same handleAction; it passes no menu element or Back chrome - the sheet owns those.
    var extrasMenu = createExtrasMenu({
      getBaseId: function () { return extrasCfg ? extrasCfg.getBaseId() : null; },
      getPlayer: stickerPlayer,
      getSignal: function () { return (extrasCfg && extrasCfg.signal) || null; },
      close: closeStickerMenu,
      onLoaded: function () { if (sheetOpen() && sheetPage !== 'skins') refreshStickerMenu(); },
      onFlagChange: function () { if (sheetOpen() && sheetPage !== 'skins') refreshStickerMenu(); },
      onMutated: function (info) { if (extrasCfg && typeof extrasCfg.onMutated === 'function') { try { extrasCfg.onMutated(info); } catch (_) { /* view refresh best-effort */ } } },
      // v1.287: forward the media-type ADAPTER fields (undefined for music/video -> the factory
      // defaults preserve their behaviour; podcasts supply the podcast endpoints/capabilities).
      fetchItem: extrasCfg ? extrasCfg.fetchItem : undefined,
      downloadUrl: extrasCfg ? extrasCfg.downloadUrl : undefined,
      shareLinkUrl: extrasCfg ? extrasCfg.shareLinkUrl : undefined,
      capabilities: extrasCfg ? extrasCfg.capabilities : undefined,
      watchedLabels: extrasCfg ? extrasCfg.watchedLabels : undefined,
      deleteNeedsModify: extrasCfg ? extrasCfg.deleteNeedsModify : undefined,
      onDelete: extrasCfg ? extrasCfg.onDelete : undefined,
      onQueue: extrasCfg ? extrasCfg.onQueue : undefined,
      likeRequest: extrasCfg ? extrasCfg.likeRequest : undefined,
      watchedRequest: extrasCfg ? extrasCfg.watchedRequest : undefined,
      onChapterSnap: extrasCfg ? extrasCfg.onChapterSnap : undefined, // Chapter Snap (2026-09-24): "This chapter starts wrong"
      onChapters: extrasCfg ? extrasCfg.onChapters : undefined, // v1.363.1: Add / Edit chapters
    });
    // The sticker button's own click (it lives in the panel): open the sheet. Everything inside the sheet is handleSheetClick.
    function handleStickerClick(e) {
      if (!stickerCfg) return false;
      if (e.target.closest('[data-skin-sticker]')) {
        if (!sheetOpen()) { openStickerSheet(); }
        e.stopPropagation();
        return true;
      }
      return false;
    }
    // The sheet's delegated clicks (the header and the body). ORDER MATTERS as it did in the popover: a tap never falls
    // through to a surface behind the sheet. ui.sheet's activation guard (LESSONS 4): ctl.accepts(e) refuses a pointer
    // click inside the first 450 ms (the second tap of the double-tap that opened it) and any click once it is closing.
    function openSheetPage(p, returnSel) {
      stickerReturnSel = returnSel;
      showPage(p);
      focusInMenu('[data-skin-extras-back]'); // #281 (c): the page opens on its Back, never on BODY
    }
    function handleSheetClick(e) {
      if (!sheetCtl || !sheetCtl.accepts(e)) return;
      var t = e.target;
      if (!t || typeof t.closest !== 'function') return;
      if (t.closest('[aria-disabled="true"]')) { e.preventDefault(); return; } // R1: a tile that does not apply is dimmed in place and does nothing
      if (t.closest('[data-skin-home]')) { if (homeAvailable()) goHome(); return; } // D7
      if (t.closest('[data-skin-watchback]')) {
        closeStickerMenu();
        if (stickerCfg.watchBack && typeof stickerCfg.watchBack.onTap === 'function') { try { stickerCfg.watchBack.onTap(); } catch (_) { /* view nav best-effort */ } }
        return;
      }
      if (t.closest('[data-skin-channel]')) { // v1.317 M1: the same navigate-away shape as Watch
        closeStickerMenu();
        if (stickerCfg.channel && typeof stickerCfg.channel.onTap === 'function') { try { stickerCfg.channel.onTap(); } catch (_) { /* view nav best-effort */ } }
        return;
      }
      if (t.closest('[data-skin-chapters]')) { // v1.363.1: the chapter editor, opened in THIS document
        closeStickerMenu();
        if (stickerCfg.chapters && typeof stickerCfg.chapters.onTap === 'function') { try { stickerCfg.chapters.onTap(doc); } catch (_) { /* editor open best-effort */ } }
        return;
      }
      var gh = t.closest('[data-skin-group]');
      if (gh) { // a Skin-page line header: toggle its group (a disabled header, while searching, never reaches here)
        var gsec = gh.closest('.mms-ss__grp');
        var nowOpen = gsec.getAttribute('data-open') !== '1';
        gsec.setAttribute('data-open', nowOpen ? '1' : '0');
        gh.setAttribute('aria-expanded', nowOpen ? 'true' : 'false');
        gsec.querySelector('.ui-list').hidden = !nowOpen;
        return;
      }
      if (t.closest('[data-skin-more]')) { openSheetPage('more', '[data-skin-more]'); return; }
      if (t.closest('[data-skin-extras-back]')) { var back = stickerReturnSel; stickerReturnSel = null; showPage('main'); if (back) focusInMenu(back); return; }
      var offTile = t.closest('[data-skin-offline]');
      if (offTile) { // R7 (the iOS app): Save / cancel / remove through offline.js's own dispatcher
        var off = offlineApi();
        var offId = extrasCfg ? extrasCfg.getBaseId() : null;
        if (off && offId) { var oe = off.menuEntry(extrasCfg.offlineKind, offId); off.runMenuAction(oe.id, extrasCfg.offlineKind, offId); redrawDownloadTile(); }
        return;
      }
      var xact = t.closest('[data-skin-x]');
      if (xact) { extrasMenu.handleAction(xact.getAttribute('data-skin-x'), xact); return; }
      if (t.closest('[data-skin-speedtoggle]')) { speedOpen = !speedOpen; sleepOpen = false; refreshStickerMenu('[data-skin-speedtoggle]'); return; }
      var spOpt = t.closest('[data-skin-speed]');
      if (spOpt) { applyStickerSpeed(spOpt.getAttribute('data-skin-speed')); speedOpen = false; refreshStickerMenu('[data-skin-speedtoggle]'); return; }
      if (t.closest('[data-skin-sleeptoggle]')) { sleepOpen = !sleepOpen; speedOpen = false; refreshStickerMenu('[data-skin-sleeptoggle]'); return; } // v1.397.0 (D13)
      var slOpt = t.closest('[data-skin-sleep]');
      if (slOpt) { applyStickerSleep(slOpt.getAttribute('data-skin-sleep')); sleepOpen = false; refreshStickerMenu('[data-skin-sleeptoggle]'); return; }
      if (t.closest('[data-skin-loop]')) { toggleStickerLoop(); refreshStickerMenu(); return; }
      // v1.257: the tray toggle - the shell tears this window down and reopens at the
      // new dims, so no re-render here (this document is about to die).
      if (t.closest('[data-skin-tray]')) {
        if (stickerCfg.tray && typeof stickerCfg.tray.onToggle === 'function') { try { stickerCfg.tray.onToggle(); } catch (_) { /* shell best-effort */ } }
        return;
      }
      // v1.368.0: Start radio from the song now playing - the view replaces the queue; the sheet closes
      // onto Now Playing like any other play from the menu.
      if (t.closest('[data-skin-radio]')) {
        if (stickerCfg.radio && typeof stickerCfg.radio.onStart === 'function') { try { stickerCfg.radio.onStart(); } catch (_) { /* view best-effort */ } }
        closeStickerMenu();
        return;
      }
      // v1.368.0: the Shuffle mode toggle - flip via the view's hook, re-render for the new state.
      if (t.closest('[data-skin-shufflemode]')) {
        if (stickerCfg.shuffle && typeof stickerCfg.shuffle.onToggle === 'function') { try { stickerCfg.shuffle.onToggle(); } catch (_) { /* view toggle best-effort */ } }
        refreshStickerMenu();
        return;
      }
      // v1.254: the autoplay toggle - flip via the view's hook, re-render for the new state.
      if (t.closest('[data-skin-autoplay]')) {
        if (stickerCfg.autoplay && typeof stickerCfg.autoplay.onToggle === 'function') { try { stickerCfg.autoplay.onToggle(); } catch (_) { /* view toggle best-effort */ } }
        refreshStickerMenu();
        return;
      }
      // v1.333: the Skin row opens the grouped, searchable list on its own page (Back = page 1)
      if (t.closest('[data-skin-skins]')) { openSheetPage('skins', '[data-skin-skins]'); return; }
      // v1.333: a Lighting pick is the Settings > Lighting pick - lighting.choose() runs SYNCHRONOUSLY
      // inside this click, so on iOS the motion ask has its user activation (the first-tap ask's
      // capture listener, if armed, asked from the same gesture; choose() owns the answer from here).
      var lopt = t.closest('[data-skin-lighting]');
      if (lopt) {
        var lpr = null;
        if (lightingHere()) { try { lpr = lighting.choose(lopt.getAttribute('data-skin-lighting')); } catch (_) { lpr = null; } }
        refreshStickerMenu();
        if (pocket && typeof pocket.refreshLighting === 'function') pocket.refreshLighting(); // the LCD's check too (gate r1 W2)
        // the answer (a denied / no-sensor note) re-draws More if the sheet is still ON More - never over the page the
        // user moved to meanwhile - and the LCD's Lighting level
        Promise.resolve(lpr).then(function () {
          if (sheetOpen() && sheetPage === 'more') refreshStickerMenu();
          if (pocket && typeof pocket.refreshLighting === 'function') pocket.refreshLighting();
        }, function () { /* the driver's promise never rejects */ });
        return;
      }
      var pick = t.closest('[data-skin-pick]');
      if (pick) {
        var sid = pick.getAttribute('data-skin-pick');
        noteRecentSkin(sid);
        closeStickerMenu();
        // v1.386.0: saved and painted once its photos can paint (at once when it has none or they are decoded)
        whenSkinArt('pick', sid, function (live) {
          releasePickHold(); // a sticker pick that superseded a waiting Pocket Select ends its hold (gate r2 adversary CRITICAL)
          if (typeof SKINS.setActiveSkin === 'function') SKINS.setActiveSkin(sid);
          if (live && typeof stickerCfg.onSkinChange === 'function') stickerCfg.onSkinChange(); // re-render with the new skin
        });
        return;
      }
    }

    // ---- v1.232 marquee: overflowing title/artist/album lines scroll like a real click-wheel player ----
    // Only when motion is allowed (else the line keeps its ellipsis). Wraps the text in a
    // .mms-mq span + sets the shift distance + a constant-speed duration as CSS vars; the
    // .mms-marquee keyframe animates it. textContent both ways -> no injection.
    // v1.351: the per-element body is marqueeEl, with unmarqueeEl as its exact inverse (a row
    // that LOSES the cursor is toggled, not re-rendered, so it must be put back by hand).
    function motionOk() {
      try { if (win.matchMedia && win.matchMedia('(prefers-reduced-motion: reduce)').matches) return false; } catch (_) { /* keep going */ }
      return true;
    }
    function marqueeEl(el) {
      var over = el.scrollWidth - el.clientWidth;
      if (over > 2 && !el.querySelector('.mms-mq')) {
        var span = doc.createElement('span');
        span.className = 'mms-mq';
        span.textContent = el.textContent;
        el.textContent = '';
        el.appendChild(span);
        el.classList.add('mms-mq-on');
        el.style.setProperty('--mms-mq-shift', (-over) + 'px');
        el.style.setProperty('--mms-mq-dur', Math.max(4, over / 24).toFixed(1) + 's');
      }
    }
    function unmarqueeEl(el) {
      var span = null;
      for (var c = el.firstChild; c; c = c.nextSibling) { if (c.nodeType === 1 && c.classList.contains('mms-mq')) { span = c; break; } }
      if (!span) return;
      el.textContent = span.textContent;
      el.classList.remove('mms-mq-on');
      el.style.removeProperty('--mms-mq-shift');
      el.style.removeProperty('--mms-mq-dur');
    }
    // the highlighted menu row only: the row the cursor leaves is re-rendered plain (renderList), so it needs no unwind.
    function applyMenuMarquee() {
      if (!panel || !motionOk()) return;
      var els = panel.querySelectorAll('.ipm-row.is-cursor .ipm-name, .ipm-row.is-cursor .ipm-detail');
      for (var i = 0; i < els.length; i++) marqueeEl(els[i]);
    }
    function applyMarquee() {
      if (!panel || !motionOk()) return;
      var els = panel.querySelectorAll('.ip-ttl, .ip-artist, .ip-album, .mms-ttl, .mms-sub, .mms-ctx, .mms-remote');
      for (var i = 0; i < els.length; i++) marqueeEl(els[i]);
    }

    // song-list rows are toggled in place (not re-rendered): the row that loses the cursor is unwound, the one that gains it scrolls.
    var ROW_TEXT = '.mms-rt, .mms-ra, .mms-rd';
    function unwindRow(row) {
      var els = row.querySelectorAll(ROW_TEXT);
      for (var i = 0; i < els.length; i++) unmarqueeEl(els[i]);
    }
    function marqueeRow(row) {
      if (!motionOk()) return;
      var els = row.querySelectorAll(ROW_TEXT);
      for (var i = 0; i < els.length; i++) marqueeEl(els[i]);
    }

    // ---- move the list cursor to position `pos` (clamped); edge-follow scroll like a Click player ----
    function setWheelCursor(pos, center) {
      var lv = panel && panel.querySelector('.ip-listview'); if (!lv) return;
      var rows = lv.querySelectorAll('.mms-row'); if (!rows.length) return;
      pos = Math.max(0, Math.min(rows.length - 1, pos));
      wheelCursorRow = pos;
      for (var i = 0; i < rows.length; i++) {
        var was = rows[i].classList.contains('is-cursor');
        rows[i].classList.toggle('is-cursor', i === pos);
        if (was && i !== pos) unwindRow(rows[i]);
      }
      var el = rows[pos];
      var raf = (win && win.requestAnimationFrame) || function (cb) { return setTimeout(cb, 0); };
      raf(function () {
        if (el.classList.contains('is-cursor')) marqueeRow(el);
        var top = el.offsetTop - lv.offsetTop;
        if (center) lv.scrollTop = Math.max(0, top - (lv.clientHeight / 2) + (el.offsetHeight / 2));
        else if (top < lv.scrollTop) lv.scrollTop = top;
        else if (top + el.offsetHeight > lv.scrollTop + lv.clientHeight) lv.scrollTop = top + el.offsetHeight - lv.clientHeight;
      });
    }
    function setListMode(on) {
      if (!panel) return;
      if (on) closeVolume(); // v1.353: the song list is not Now Playing
      panel.classList.toggle('mms-listmode', !!on);
      var npEl = panel.querySelector('.ip-np');
      if (npEl) npEl.textContent = on ? 'Songs' : 'Now Playing';
      if (on) {
        var lv = panel.querySelector('.ip-listview');
        var rows = lv ? lv.querySelectorAll('.mms-row') : [];
        var startPos = 0;
        for (var i = 0; i < rows.length; i++) { if (rows[i].classList.contains('is-current')) { startPos = i; break; } }
        setWheelCursor(startPos, true);
      } else {
        var cr = panel.querySelector('.ip-listview .mms-row.is-cursor');
        if (cr) { cr.classList.remove('is-cursor'); unwindRow(cr); }
        wheelCursorRow = -1;
      }
    }

    // ---- render the chosen skin into the panel from the view's ctx ----
    // v1.270 (slim CRITICAL-2): anything that BLOWS AWAY the panel must first release
    // whatever was mounted inside it. paint() replaces innerHTML wholesale - and it runs
    // on every track change, every chapter roll, the skin picker and the dock - so a
    // takeover mounted in the LCD was silently orphaned while its rAF loop kept running
    // and this pointer stayed set, leaving the wheel dead until reload. Structural, not
    // event-driven (the v1.256 paused-dock lesson): the seam that destroys owns the
    // release, so one line covers every path including ones added later.
    function releaseWheelTakeover() {
      if (!wheelTakeover) return;
      var t = wheelTakeover;
      wheelTakeover = null;
      if (typeof t.onExit === 'function') { try { t.onExit(); } catch (_) { /* a dying takeover must not block the repaint */ } }
      if (pocket) pocket.onTakeover(); // the cover drift resumes (gate r1 Q4)
    }

    // v1.271: a repaint that replaces the wheel MID-GESTURE used to leave the drag for
    // dead - the node was swapped with its listeners still attached, pointer capture was
    // never released, endWheel never ran (so the lift-off click was NOT suppressed and
    // could fire onDock), and the haptic ghost the OS was tracking vanished. Measured:
    // 15 ticks before the repaint, 0 after; scrub delta 20.6s before, 0.0s after. It got
    // worse recently because paint() gained triggers - v1.254's network-timed autoplay
    // append repaints at an arbitrary moment after every track change, which is exactly
    // when a thumb reaches for the wheel.
    //
    // ENDING the gesture cleanly would fix the corruption but still lose the drag, so we
    // DEFER instead: while a spin is live the repaint is queued and flushed by endWheel,
    // the one seam that owns endings. The drag survives intact and the panel catches up
    // the instant the finger lifts.
    var paintPending = false;
    var lastPaintArt = ''; // the cover URL the last paint drew (UI pass D7: a same-URL repaint never re-reveals it)
    function paint() {
      // Defer ONLY for a gesture that can still REACH endWheel. The early return jumped
      // over `wheelSpin = null` below - which WAS the engine's stale-spin self-heal - so a
      // view-side panel clear (music.js and podcasts.js both empty innerHTML without
      // calling destroy(), and the v1.256 QA CRITICAL documents that path taking no
      // events) left wheelSpin set forever and FROZE every future repaint: a blank
      // full-screen skin with a dead wheel, no in-app recovery. Pre-v1.271 that same
      // event cost one gesture and healed on the next repaint; the deferral made it
      // permanent. So: if the wheel this spin is bound to is gone, end the stale gesture
      // here and paint anyway.
      if (wheelSpin) {
        if (wheelSpin.wheel && wheelSpin.wheel.isConnected) { paintPending = true; return; }
        var stale = wheelSpin;
        paintPending = false; // THIS paint is the flush - endWheel must not re-enter
        try { endWheel(stale, false); } catch (_) { /* the node is already gone */ }
      }
      paintPending = false;
      releaseWheelTakeover();
      var id = getSkinId();
      // v1.335: the classes come from the registry's ONE builder (a skin's base, and its LOOK - the
      // Original's structure class; music.js's launch cover calls the same builder, gate r1 W1).
      panel.className = SKINS.panelClass(id);
      if (hold.on) panel.classList.add('mms-hold'); // v1.408.0: Hold survives every repaint (the renderer draws the switch checked)
      if (hold.stage >= 2) panel.classList.add('mms-hold-dim'); // ...and so does its dimmed stage (gate r1 qa W1: a track change un-dimmed it)
      paintedSkinId = id;
      // a skin without a look starts the wheel at rest (the turn itself lives on the wheel, below)
      if (!skinLook()) wheelTurn = 0;
      // v1.271: no longer the normal heal (the guard at the top of paint() ends a stale spin
      // properly, with its timers). This is the BACKSTOP for an endWheel that throws inside
      // that try/catch - a repaint must never leave a live spin behind.
      wheelSpin = null;
      // v1.317 gate r1 W1 (both seats): the artist line is a CONTROL only where a handler exists
      // - this engine's onArtist (podcasts pass none, so their show line stays a plain div; the
      // pop-out shell instantiates this same engine, so it follows) - and the view may veto it
      // per track with ctx.artistTap === false (music: a listen video with no channel).
      var ctx = getCtx() || {};
      panel.innerHTML = SKINS.renderFull(id, Object.assign({}, ctx, { artistTap: !!onArtist && ctx.artistTap !== false, hold: hold.on }));
      panel.hidden = false;
      // UI pass D7 (F23 guard): a repaint whose cover is the SAME image the last paint showed is
      // not a reveal - the image is on screen already (and cached), so it is born revealed: no
      // art-shimmer on any <img> of that URL (the cover, the Nordic queue thumbs). Only a NEW
      // cover shimmers in. (A rotate no longer repaints at all; this covers every other
      // same-track repaint - an autoplay append, a chapter cross, a skin-change.)
      var paintArt = (ctx.track && ctx.track.artUrl) || '';
      if (paintArt && paintArt === lastPaintArt) {
        var warmImgs = panel.querySelectorAll('img.art-shimmer');
        for (var wi = 0; wi < warmImgs.length; wi++) { if (warmImgs[wi].getAttribute('src') === paintArt) warmImgs[wi].classList.remove('art-shimmer'); }
      }
      lastPaintArt = paintArt;
      if (wheelTurn) { var tw = panel.querySelector('.ip-wheel'); if (tw) tw.style.setProperty('--ip-turn', wheelTurn.toFixed(1) + 'deg'); } // the Original keeps its turn across a repaint
      // Adversarial gate W1 (v1.250): shimmerArt lives on the MAIN window - a pop-out is a
      // blank scriptless window, so win.FileTube is undefined there and the art-shimmer would
      // never clear (a permanent sweep on a slow/404 cover). shimmerArt works cross-document
      // (panel.querySelectorAll), exactly how the old music.js paintSkin called it.
      if (typeof window !== 'undefined' && window.FileTube && typeof window.FileTube.shimmerArt === 'function') window.FileTube.shimmerArt(panel);
      if (stickerCfg) injectSticker(); // v1.238: the quick-menu sticker on every skin paint
      syncTapPlay(); // v1.334: the Tap to play cue survives a repaint while iOS's refusal stands
      mountWheelGhost(); // v1.256: the haptic ghost (capable devices + a wheel skin only)
      if (pocket) pocket.afterPaint(ctx); // pocket menus: re-draw the menu level this repaint just replaced
      // v1.353: the class list was rebuilt above; a volume bar that was up stays up (a state report, a
      // track change), unless the speaker, the skin or the screen no longer offer it
      if (volOpen) { if (volumeShowable()) panel.classList.add('mms-voladj'); else closeVolume(); }
      if (lighting) lighting.sync();     // pocket lighting: re-apply the lit class (className was rebuilt) or stop on a non-Click skin
      if (marqueeOn) {
        // measure + start the marquee AFTER layout (rAF), so scrollWidth is real (music parity).
        var raf = (win && win.requestAnimationFrame) || function (cb) { return setTimeout(cb, 0); };
        raf(function () { applyMarquee(); });
      }
      if (!bound) bind();
      hostSync(); // v1.384.0: the full player is up (bound is true from here): lock portrait, subscribe the battery
    }

    // ---- the delegated click proxy (transport/seek/list/menu) ----
    function bind() {
      if (bound) return; bound = true;
      panel.addEventListener('click', onClick);
      panel.addEventListener('pointerdown', onDown);
      // v1.408.0: the Hold switch's press, ahead of the engine's own (capture on the panel; its release arms per press)
      panel.addEventListener('pointerdown', onHoldDown, true);
      panel.addEventListener('click', onHoldClick, true);
      if (pocket) {
        // pocket menus: the menu list's scroll re-windows its rows (scroll does not bubble - capture).
        panel.addEventListener('scroll', onMenuScroll, true);
        // Addendum E: the cover drift stops while the document is hidden and restarts on return.
        try { doc.addEventListener('visibilitychange', onDocVisibility); } catch (_) { /* a detached fixture */ }
      }
      try {
        win.addEventListener('resize', onViewportChange);
        win.addEventListener('orientationchange', onViewportChange);
      } catch (_) { /* a detached fixture window */ }
      if (inMainDoc) { try { doc.addEventListener('filetube:autostart', onAutoStartChange); } catch (_) { /* a detached fixture */ } } // v1.334
      watchHost(); // v1.384.0
    }
    function onMenuScroll(e) { if (pocket) pocket.onScroll(e); }
    function onDocVisibility() { if (pocket) pocket.onVisibility(); }
    function onClick(e) {
      if (wheelSuppressClick) { wheelSuppressClick = false; e.preventDefault(); e.stopPropagation(); return; }
      healGhostLock(); // v1.256: any tap self-heals a lock whose ghost the view tore down
      // v1.256: a click whose target is the invisible ghost belongs to the zone/center
      // under it. We route by re-dispatching a click on the REAL control - its own
      // handlers (incl. this delegated one, re-entered with a non-ghost target) run
      // untouched. The ghost's own toggle still happened (one stray tick on a zone tap -
      // accepted in the plan; arguably authentic, the Classic clicked on presses too).
      if (wheelGhost && e.target === wheelGhost) {
        var under = realTargetUnder(e);
        if (under && under !== wheelGhost && under.click) { e.stopPropagation(); under.click(); }
        return;
      }
      if (e.target.closest('[data-skin-tapplay]')) { tapToPlay(); return; } // v1.334: before anything that could eat it
      if (handleStickerClick(e)) return; // sticker/extras taps never fall through to transport
      if (pocket && !wheelTakeover) {
        // quick scroll: the letter overlay/badge open the A-Z picker, a letter jumps, a tap
        // outside closes it (MENU/Select there only close it).
        if (pocket.onPanelClick(e)) { hapticPress(e); return; } // the picker eats the tap, but a wheel button still pressed
        // pocket menus: a menu ROW tap selects it (phone users); the |<< >>| keep skipping
        // tracks, as the device's did.
        var mi = e.target.closest('[data-skin-mi]');
        if (mi) { pocket.onItemTap(parseInt(mi.getAttribute('data-skin-mi'), 10)); return; }
      }
      if (e.target.closest('[data-skin-playon]')) {
        if (pocket && pocket.active() && pocket.openPlayOn) pocket.openPlayOn();
        else if (typeof config.onPlayOnBadge === 'function') { try { config.onPlayOnBadge(); } catch (_) { /* view best-effort */ } }
        return;
      }
      // v1.353: the time labels bring up the volume bar; a tap on a volume control sets the level there
      if (e.target.closest('[data-skin-voltap]')) { openVolume(); return; }
      var volEl = e.target.closest('[data-skin-vol]');
      if (volEl) {
        // the level maps across the GROOVE (the Click player bar's .ip-vol-track; the Cider/Nordic bar is its own
        // groove); a tap on the Click player bar's speaker icons only keeps the bar up (gate r1 adversary S1)
        var groove = volEl.querySelector('.ip-vol-track') || volEl;
        if (groove !== volEl && !groove.contains(e.target)) { if (volOpen) armVolumeIdle(); return; }
        if (volumeLevel() !== null) {
          var vf = fractionAlong(groove, e);
          setVolumeLevel(Math.round(vf / VOLUME_STEP) * VOLUME_STEP);
          if (volOpen) armVolumeIdle();
        }
        return;
      }
      if (e.target.closest('[data-skin-play]')) { hapticPress(e); var pb = hostCtl('pp-btn'); if (pb) pb.click(); return; }
      if (e.target.closest('[data-skin-prev]')) { hapticPress(e); var pv = hostCtl('track-prev-btn'); if (pv) pv.click(); return; }
      if (e.target.closest('[data-skin-next]')) { hapticPress(e); var nx = hostCtl('track-next-btn'); if (nx) nx.click(); return; }
      if (e.target.closest('[data-skin-collapse]')) { onDock(); return; }
      if (onShuffle && e.target.closest('[data-skin-shuffle]')) { onShuffle(); return; }
      // v1.317 (M1): the artist line -> the view's artist drill. Both surfaces (the pop-out's
      // engine runs this too; the drill opens in the MAIN document, nothing window-bound).
      if (e.target.closest('[data-skin-artist]')) { if (onArtist) onArtist(); return; }
      // v1.270: while a takeover holds the wheel, MENU is its way OUT (the Click player rule
      // that MENU always backs out of wherever you are) and Select is its action
      // button. Both are folded INSIDE the existing single handler for their control
      // rather than added as earlier branches - a second handler silently stole the
      // v1.233 lock's first-occurrence anchor. (menu-returns-to-origin.test.js used to
      // match data-skin-menu -> onDock inside a character window; since the pocket
      // menus it reads this handler's own block and requires its LAST arm to dock.)
      if (e.target.closest('[data-skin-menu]')) {
        hapticPress(e); // once per accepted press, every arm below
        // Through the SAME release as paint()/destroy(), so the pointer is nulled by
        // the engine rather than depending on the view remembering to clear it (the
        // seat's m9: deleting music's setWheelTakeover(null) left a stale pointer and
        // a dead wheel). One owner for one invariant.
        if (wheelTakeover) { releaseWheelTakeover(); return; }
        if (volOpen) { closeVolume(); return; } // v1.353: MENU puts the scrubber back at once
        if (panel.classList.contains('mms-listmode')) { setListMode(false); }
        else if (pocket && pocket.onMenu()) { /* pocket menus: climbed one menu level */ }
        else { onDock(); }
        return;
      }
      if (e.target.closest('[data-skin-select]')) {
        hapticPress(e); // once per accepted press, every arm below
        if (wheelTakeover) { // v1.270: the takeover's action button
          if (typeof wheelTakeover.onSelect === 'function') { try { wheelTakeover.onSelect(); } catch (_) { /* best effort */ } }
          return;
        }
        if (volOpen) { closeVolume(); return; } // v1.353: the center goes back to the scrubber, as on the Click player
        if (panel.classList.contains('mms-listmode')) {
          var cur = panel.querySelector('.ip-listview .mms-row.is-cursor');
          var cgi = cur && parseInt(cur.getAttribute('data-skin-go'), 10);
          setListMode(false);
          if (cur && !isNaN(cgi)) onSelectIndex(cgi);
        } else if (pocket && pocket.onSelect()) { /* pocket menus: the menu selected / drilled in */ }
        else if (!panel.querySelector('.mms-remote') || panel.querySelector('.ip-listview .mms-row')) { setListMode(true); } // v1.354 (R4): a speaker with no list to show = the button does nothing
        return;
      }
      var seek = e.target.closest('[data-skin-seek]');
      if (seek) {
        var sb = hostCtl('seek-bar');
        if (sb) {
          var f = fractionAlong(seek, e);
          sb.value = String(f);
          sb.dispatchEvent(new Event('change', { bubbles: true }));
        }
        return;
      }
      var sgo = e.target.closest('[data-skin-go]');
      if (sgo) { var gi = parseInt(sgo.getAttribute('data-skin-go'), 10); if (!isNaN(gi)) { setListMode(false); onSelectIndex(gi); } return; }
    }

    // ---- v1.256 WHEEL HAPTICS: real per-detent Taptic ticks (device-confirmed) --------
    // WebKit's switch POINTER-TRACKING haptic path (exempt from the iOS 26.5 click gate)
    // fires an OS tick each time the dragging finger crosses the switch's track midline,
    // re-evaluated per touchmove THROUGH CSS transforms. An invisible switch covers the
    // wheel (scaled, so every rotation touchstart lands ON it and arms tracking ~200ms
    // in); at gesture start it shrinks to ride unscaled under the finger, and each
    // HAPTIC_STEP_DEG of rotation flips a +-18px bias so the next move reads as a
    // crossing = one tick. HARD RULES (each broke a probe iteration): no touch-action
    // anywhere on the ghost's ancestor chain (the mms-haptic carve-out + a body scroll
    // lock replace .mms-full's touch-action:none); never preventDefault its touches;
    // NEVER write .checked from JS (kills tracking). Exec plan: 2026-09-03-wheel-haptics.md.
    var WHEEL_CFG = (typeof window !== 'undefined' && window.FileTubeWheelConfig) || null; // v1.303: the wheel's source of truth (the Click wheel test writes it; read fresh per gesture below)
    var HAPTIC_STEP_DEG = (WHEEL_CFG && WHEEL_CFG.CONST.STEP_DEFAULT) || 3.75; // v1.256.2 (Dean, paraphrased: 3deg was a little too hot, match the Classic player): 96 detents/rev, the Classic's own number
    // v1.271 (Dean: "I want there to be more haptic feedback than not... it really
    // should feel like the real thing"). Was 30, which pegged delivery at a FLAT ~30
    // ticks/second no matter how fast the wheel turned - 69% of the ticks a 1 rev/s
    // spin demands were discarded, so ours was a constant buzz where a real Classic's
    // rate rises with your hand. 8ms sits below the 8.33ms ProMotion frame interval,
    // so it can never bind before the mechanism's own hard ceiling (one tick per
    // pointermove, because WebKit re-evaluates the switch's midline crossing per
    // touchmove) - i.e. it is functionally 0 while keeping a named, non-zero bound.
    // Yield vs 30ms: ~2x at 60Hz, up to 4x on ProMotion, at the SAME 3.75 spacing.
    //
    // The old comment called 30 "the Taptic engine's saturation floor" and the exec
    // plan filed it under "CONSTANTS (WebKit source)" - the investigation could find
    // NO evidence of any such rate limit in WebKit's pointer-tracking path or in
    // UIImpactFeedbackGenerator. It was our own guess, recorded as if it were sourced.
    // What IS evidenced: Dean device-confirmed the engine DROPS rather than queues
    // (ticks stop dead when his finger does), which is what makes lowering it safe -
    // a queueing engine would buzz on after the stop.
    var HAPTIC_MIN_MS = (WHEEL_CFG && WHEEL_CFG.CONST.MIN_MS) || 8;
    var HAPTIC_BIAS = (WHEEL_CFG && WHEEL_CFG.CONST.BIAS_DEFAULT) || 18; // v1.303: default ghost/sweep amplitude (px); the live dither per gesture comes from the config
    var DEAD_FRAC = (WHEEL_CFG && WHEEL_CFG.CONST.DEAD_FRAC) || 0.20; // v1.303: centre (Select) dead-zone, sourced from the shared module (was a magic 0.2)
    // v1.303: the live wheel config, read FRESH per gesture (device-local; the Click wheel
    // test is the source of truth) - a fresh read so a config saved AFTER this engine mounted
    // is honoured on the next spin, no re-create needed. Absent module or config -> today's
    // EXACT feel (Ghost / Fine-96 3.75deg / capture-after-8px / buzz on): an unset wheel is a no-op.
    function readWheelCfg() {
      var WC = (typeof window !== 'undefined' && window.FileTubeWheelConfig) || null;
      if (!WC) return { engine: 'ghost', detentDeg: HAPTIC_STEP_DEG, dither: HAPTIC_BIAS, capture: '8px', buzz: true };
      var c = WC.read();
      return { engine: WC.effectiveEngine(c), detentDeg: c.detent, dither: c.dither, capture: c.capture, buzz: c.buzz };
    }
    var wheelGhost = null;
    // v1.311.2: the body lock is the SHARED owner-keyed one (body-scroll-lock.js) -
    // this surface is one owner among the player's immersive views, so a skin
    // inside the expanded audio view never clobbers its saved scroll. Truthy while
    // this surface holds it.
    var bodyScrollLock = null;
    var bodyLockOwner = 'skin-ghost:' + (++skinLockSeq);
    var wheelTakeover = null; // v1.270: see the dispatches in MENU, Select and the move handler
    // v1.384.0 (native bridge, plan D6): a native host that announces `haptics` plays the wheel's ticks itself
    // (Core Haptics), so the switch-tracking trick below stays OFF: hapticCapable() is false (the ghost never
    // mounts: no arming cover, no body-scroll carve-out) and each haptic function opens with a HOST BRANCH,
    // BEFORE its ghost guard (there is no ghost to guard on). Returns the adapter, or null in every browser.
    function hostHaptics() {
      var h = (typeof window !== 'undefined' && window.FileTube && window.FileTube.host) || null;
      return (h && h.has('haptics')) ? h : null;
    }
    // ONE place decides "a detent was crossed": the accumulated rotation against the config's Detent step,
    // through the HAPTIC_MIN_MS throttle (a throttled detent is dropped, never queued). The ghost engine
    // flips its bias on it and the host posts a tick on it, for EVERY engine (the sweep path keeps no detent
    // counter of its own). Returns true when at least one detent was counted AND passed the throttle.
    function hapticDetentsCrossed(st, absD) {
      st.hapAccum += absD;
      var crossed = false;
      var step = st.detentDeg || HAPTIC_STEP_DEG; // v1.303: the config's Detent (default 3.75)
      while (st.hapAccum >= step) {
        st.hapAccum -= step;
        var now = nowMs();
        if (now - st.hapLast >= HAPTIC_MIN_MS) { crossed = true; st.hapLast = now; } // throttle: drop, never queue
      }
      return crossed;
    }
    function hapticCapable() {
      if (hostHaptics()) return false;
      try {
        var probe = doc.createElement('input');
        return ('switch' in probe) && ('ontouchstart' in win);
      } catch (_) { return false; }
    }
    // The arming cover scales to the WHEEL IT COVERS (slim W1, v1.261): a fixed 7.5
    // spilled over the (since removed) Zune pad's scrub bar - a routed seek click carries clientX=0,
    // so covered taps sought 0:00.
    //
    // v1.267 (Dean, device-confirmed): the 7.5 CAP is gone. The 52x32 ghost scaled
    // by 7.5 is 240px tall, but the Click player wheel is ~273px on a 390px phone - so a
    // ~16px strip along the TOP and BOTTOM of the wheel never armed the haptics.
    // The v1.256 adversarial seat RECORDED this exact residual (see
    // docs/exec-plans/active/2026-09-03-wheel-haptics.md) and left it for Dean; he
    // arbitrated it: "it's when it's near the top edge it feels bad."
    // Scaling to h/32 makes the cover exactly the wheel's height, so the WHOLE
    // wheel arms and the cover cannot extend above it into the LCD - which is the
    // job the cap was accidentally doing (v1.261 W1: a routed seek click carries
    // clientX=0 and sought 0:00).
    //
    // The h===0 fallback is the ONE case where cover height != wheel height, so
    // the "cover cannot reach the LCD" property is derived-not-absolute (slim W2).
    // It is the right trade - a collapsed cover would arm nothing at all - and it
    // is not reachable in production (the panel is position:fixed inset:0 and
    // un-hidden before mountWheelGhost runs; the only display:none wheel is the
    // desktop tray, which fails hapticCapable anyway). Bound as an explicit
    // exception in the invariant test rather than left as an unstated hole.
    function ghostRestTransform(wheel) {
      var h = 0;
      try { h = wheel ? wheel.getBoundingClientRect().height : 0; } catch (_) { /* fall back */ }
      return 'scale(' + (h > 0 ? h / 32 : 7.5) + ')';
    }
    function lockBodyScroll() {
      if (bodyScrollLock) return;
      var BL = sharedBodyLock();
      if (BL && BL.lock(doc, win, bodyLockOwner)) bodyScrollLock = BL;
    }
    function unlockBodyScroll() {
      if (!bodyScrollLock) return;
      var BL = bodyScrollLock; bodyScrollLock = null;
      BL.release(doc, win, bodyLockOwner);
    }
    // UI pass D7 (F59): the ghost's scale is the wheel's height, and a rotate (the landscape
    // layout fits the wheel to the SHORT side) or the iOS toolbar settling changes that height
    // after mount. Re-measure after the wheel settles (two stable frames, SKINS.observeSettled)
    // rather than trusting the one read at mount; never mid-gesture (the ghost rides the finger
    // then, and endWheel restores the rest transform itself).
    var ghostSettleStop = null;
    function unwatchGhostSize() { if (ghostSettleStop) { ghostSettleStop(); ghostSettleStop = null; } }
    function watchGhostSize(wheel, g) {
      unwatchGhostSize();
      if (!SKINS || typeof SKINS.observeSettled !== 'function') return;
      ghostSettleStop = SKINS.observeSettled(wheel, win, function () {
        if (wheelGhost !== g || !g.isConnected || wheelSpin) return;
        g.style.transform = ghostRestTransform(wheel);
      });
    }
    function mountWheelGhost() {
      wheelGhost = null;
      unwatchGhostSize();
      if (!hapticCapable()) return;
      var wheel = panel.querySelector('.ip-wheel');
      if (!wheel) { unlockBodyScroll(); unwatchGhost(); panel.classList.remove('mms-haptic'); return; }
      var g = doc.createElement('input');
      g.type = 'checkbox';
      g.setAttribute('switch', '');
      g.className = 'mms-haptic-ghost';
      g.setAttribute('aria-hidden', 'true');
      g.tabIndex = -1;
      g.style.transform = ghostRestTransform(wheel);
      wheel.appendChild(g);
      wheelGhost = g;
      watchGhostSize(wheel, g);
      panel.classList.add('mms-haptic'); // CSS lifts .mms-full's touch-action:none (rule 1)
      lockBodyScroll();                  // ...and the body lock takes over scroll suppression
      watchGhost();                      // QA gate CRITICAL (v1.256): the lock's structural release - see watchGhost's header
    }
    function healGhostLock() {
      // The engine gets no callback when the VIEW tears the skin down without destroy()
      // (the v1.227 leak class) - self-heal whenever we notice the ghost is gone.
      if (bodyScrollLock && (!wheelGhost || !wheelGhost.isConnected)) {
        unlockBodyScroll();
        wheelGhost = null;
        unwatchGhost();
        unwatchGhostSize();
      }
    }
    // v1.311.3 (Dean: rotating in music mode locked ALL scrolling). Then the full-screen
    // skin was `position:fixed` only under a max-width:768px media query, so a rotate to
    // landscape turned the cover back into an in-page panel WITHOUT removing the ghost, and the
    // body stayed pinned under a page that could no longer be covered. Since the UI pass (D7)
    // the takeover keys on html.is-phone (or the pop-out's html.mms-popout), which a rotate
    // never changes, so the skin stays up and keeps its lock. This listener stays as the
    // backstop for the invariant: a viewport change re-asks "does the panel still cover the
    // page?" and, if something ever un-fixes it, drops the lock and the ghost that needs it.
    // Viewport-only on purpose: nothing else un-fixes the panel while its ghost stays
    // attached (every view reset clears innerHTML, which the observer catches), and a
    // computed-style read per timeupdate would cost a style recalc 4x a second.
    function panelCovers() {
      try { return win.getComputedStyle(panel).position === 'fixed'; } catch (_) { return true; }
    }
    function onViewportChange() {
      if (panelCovers()) { healGhostLock(); return; }
      // v1.311.3 gate r1 W1 (adversary, measured): a rotate DURING a wheel scrub left a
      // deferred repaint queued (paint() defers while a spin can reach endWheel); the
      // finger's pointerup flushed it, re-drew the full skin over the desktop panel and
      // re-locked the body. Drop the deferred paint FIRST (endWheel flushes paintPending),
      // then end the spin, then release. Before the ghost heal, not after: the view's
      // re-render has usually detached the ghost already, and the heal would release and
      // leave the deferred paint armed.
      paintPending = false;
      if (wheelSpin) { try { endWheel(wheelSpin, false); } catch (_) { /* the node is already gone */ } }
      // A real resize runs a microtask checkpoint between listeners, so the ghost
      // observer may already have released the lock after the view's re-render.
      if (!bodyScrollLock) return;
      unlockBodyScroll();
      unwatchGhost();
      if (wheelGhost) { try { wheelGhost.remove(); } catch (_) { /* already gone */ } }
      wheelGhost = null;
      panel.classList.remove('mms-haptic');
    }
    // QA gate CRITICAL (v1.256 round 1): a PAUSED dock strands the lock - the view's
    // updateNowPlayingPanel clears the panel synchronously without destroy(), and with
    // the media paused NO reflect/click/endWheel ever runs again: the browse view is
    // pinned unscrollable. The event-driven heals cannot cover that path, so the lock's
    // PRIMARY release is structural: a MutationObserver on the panel unlocks the moment
    // the ghost leaves the DOM, whatever removed it (click-dock, OS-back, a future
    // teardown nobody has written yet). The reflect/click heals stay as belt-and-braces
    // for engines without MutationObserver (no capable device lacks it).
    var ghostObserver = null;
    function watchGhost() {
      if (ghostObserver) return;
      var MO = win.MutationObserver || (typeof MutationObserver !== 'undefined' ? MutationObserver : null);
      if (!MO) return;
      ghostObserver = new MO(function () { healGhostLock(); });
      try { ghostObserver.observe(panel, { childList: true, subtree: true }); } catch (_) { ghostObserver = null; }
    }
    // Belt-and-braces only: the once-armed observer on the SAME panel node serves every
    // later ghost too (adversarial S2) - disconnect/re-arm sequencing is NOT load-bearing.
    function unwatchGhost() {
      if (ghostObserver) { try { ghostObserver.disconnect(); } catch (_) { /* gone */ } ghostObserver = null; }
    }
    // Route a click/press whose target is the invisible ghost to the REAL control under
    // it (zones/center are covered by the scaled ghost; their semantics must survive).
    // v1.256.1 (Dean's device round, the "every zone acts like the middle button" bug):
    // iOS synthesizes a CHECKBOX's click event at the CONTROL'S CENTER, not the touch
    // point - and the ghost is centered on the wheel, so routing by e.clientX/Y sent
    // every zone tap to the select button. The POINTERDOWN's coordinates are the real
    // finger (they are what makes the wheel gesture itself work) - stash them and route
    // the click with the stash. And resolve the hit UPWARD to a real control: the
    // deepest element over a zone is its <svg> glyph, and WebKit's SVGElement has no
    // .click() (a tap would have been silently swallowed).
    var ghostDownPoint = null; // {x, y} of the last pointerdown that targeted the ghost
    // The Pocket portrait lock: with the Upright setting the full player is drawn turned back by the screen's angle, so a
    // finger's screen x/y must be turned into the player's own frame before it means "along the bar" or "where the
    // switch sits" (SKINS.turnOf reads the drawn turn; 0 = the unturned path, exactly as before).
    function panelTurn() { return (SKINS && typeof SKINS.turnOf === 'function') ? SKINS.turnOf(panel, win) : 0; }
    function localDelta(x, y, cx, cy, deg) {
      return (deg && SKINS && SKINS.unturnDelta) ? SKINS.unturnDelta(x - cx, y - cy, deg) : { x: x - cx, y: y - cy };
    }
    function fractionAlong(el, e) {
      var r = el.getBoundingClientRect();
      var deg = panelTurn();
      if (!deg) return Math.min(1, Math.max(0, (e.clientX - r.left) / (r.width || 1)));
      var d = localDelta(e.clientX, e.clientY, r.left + r.width / 2, r.top + r.height / 2, deg);
      var w = el.offsetWidth || 1;
      return Math.min(1, Math.max(0, (d.x + w / 2) / w));
    }
    function realTargetUnder(e) {
      if (!wheelGhost || e.target !== wheelGhost) return e.target;
      var px = (ghostDownPoint && e.type === 'click') ? ghostDownPoint.x : e.clientX;
      var py = (ghostDownPoint && e.type === 'click') ? ghostDownPoint.y : e.clientY;
      try {
        var els = doc.elementsFromPoint(px, py);
        for (var i = 0; i < els.length; i++) {
          if (els[i] === wheelGhost) continue;
          var ctl = els[i].closest ? els[i].closest('.ip-zone, [data-skin-select], button, a') : null;
          return ctl || els[i];
        }
      } catch (_) { /* jsdom / older engines: fall through */ }
      return e.target;
    }
    function hapticGestureStart(st, e) {
      var hh = hostHaptics();
      if (hh) { // the host branch (before the ghost guard: the host path never has a ghost)
        st.hapAccum = 0; st.hapLast = 0;
        if (st.buzz !== false) hh.post('haptics.prepare');
        return;
      }
      if (!wheelGhost || !wheelGhost.isConnected) return;
      st.hapAccum = 0; st.hapLast = 0; st.hapBias = 1;
      st.turn = panelTurn(); // read once per gesture (a computed-style read per move would cost a recalc)
      if (st.buzz === false) return; // v1.303: buzz OFF -> no haptic ghost tracking (rotation still scrubs/cursors)
      if (st.engine === 'sweep') { hapticPlaceSweep(st, e.clientX, e.clientY); return; } // v1.303: the tracked-switch sweep engine
      hapticPlaceGhost(st, e.clientX, e.clientY, false);
    }
    function hapticPlaceGhost(st, x, y, flip) {
      if (!wheelGhost || !wheelGhost.isConnected) return;
      var r = st.wheel.getBoundingClientRect();
      if (flip) st.hapBias = -st.hapBias;
      // unscaled under the finger, biased past the track midline (the probe-C math); the
      // bias amplitude is the config's Dither (default HAPTIC_BIAS = 18) - v1.303.
      var d = localDelta(x, y, r.left + r.width / 2, r.top + r.height / 2, st.turn);
      var tx = d.x + st.hapBias * (st.dither || HAPTIC_BIAS);
      var ty = d.y;
      wheelGhost.style.transform = 'translate(' + tx + 'px,' + ty + 'px)';
    }
    // v1.303: the SWEEP engine on the real wheel - the single tracked switch moved
    // smoothly under the finger, its midline carried past once per detent by a sine
    // (WHEEL_CFG.sweepOffset - the SAME feel math the Click wheel test's placeSweep uses,
    // so the tuned combo feels identical here). No bias flip; the switch genuinely sweeps.
    function hapticPlaceSweep(st, x, y) {
      if (!wheelGhost || !wheelGhost.isConnected) return;
      var r = st.wheel.getBoundingClientRect();
      var WC = (typeof window !== 'undefined' && window.FileTubeWheelConfig) || null;
      var off = WC
        ? WC.sweepOffset(st.sweepAngle, st.dither, st.detentDeg)
        : (st.dither * Math.sin((st.sweepAngle / (st.detentDeg || HAPTIC_STEP_DEG)) * Math.PI));
      var d = localDelta(x, y, r.left + r.width / 2, r.top + r.height / 2, st.turn);
      var tx = d.x + off;
      var ty = d.y;
      wheelGhost.style.transform = 'translate(' + tx + 'px,' + ty + 'px)';
    }
    function hapticOnMove(st, e, absD, signedD, lettered) {
      var hh = hostHaptics();
      if (hh) { // the host branch: in LETTER mode nothing per degree (the letter tick covers it), as the ghost path
        if (st.buzz === false || lettered) return;
        if (hapticDetentsCrossed(st, absD)) hh.post('haptics.tick', { style: 'detent' });
        return;
      }
      if (!wheelGhost || !wheelGhost.isConnected) return;
      if (st.buzz === false) return; // v1.303: buzz off -> no haptic
      // quick scroll: in LETTER mode the ghost/switch only rides under the finger - the tick is
      // one per letter crossed (hapticLetterTick, after the step), never one per 3.75 degrees.
      if (lettered) {
        if (st.engine === 'sweep') hapticPlaceSweep(st, e.clientX, e.clientY);
        else hapticPlaceGhost(st, e.clientX, e.clientY, false);
        return;
      }
      if (st.engine === 'sweep') {
        // signed accumulation: the switch sweeps WITH the finger (reverses when it reverses).
        st.sweepAngle += (typeof signedD === 'number' ? signedD : absD);
        hapticPlaceSweep(st, e.clientX, e.clientY);
        return;
      }
      var flip = hapticDetentsCrossed(st, absD);
      hapticPlaceGhost(st, e.clientX, e.clientY, flip);
    }
    // Quick scroll: ONE tick per letter the detent crossed. Ghost: one bias flip (the same 8 ms
    // floor drops, never queues). Sweep: the switch's phase moves to the middle of the next
    // half-period of the SHARED sweepOffset sine, so its midline is crossed exactly once.
    // `style` is the HOST tick's style: 'letter' for a real letter crossing (the default), 'detent' for the two
    // HOLD fires that share this function (the centre hold, the MENU hold-to-home). The ghost path ignores it.
    function hapticLetterTick(st, e, style) {
      var hh = hostHaptics();
      if (hh) { // the host branch: the same HAPTIC_MIN_MS drop-never-queue throttle as the ghost's bias flip
        if (st.buzz === false) return;
        var t = nowMs();
        if (t - st.hapLast < HAPTIC_MIN_MS) return;
        st.hapLast = t;
        hh.post('haptics.tick', { style: style || 'letter' });
        return;
      }
      if (!wheelGhost || !wheelGhost.isConnected || st.buzz === false) return;
      if (st.engine === 'sweep') {
        var det = st.detentDeg || HAPTIC_STEP_DEG;
        st.sweepAngle = (Math.floor(st.sweepAngle / det) + 1.5) * det;
        hapticPlaceSweep(st, e.clientX, e.clientY);
        return;
      }
      var now = nowMs();
      var flip = now - st.hapLast >= HAPTIC_MIN_MS;
      if (flip) st.hapLast = now;
      hapticPlaceGhost(st, e.clientX, e.clientY, flip);
    }
    // The five wheel BUTTONS (MENU, play, prev, next, Select): one firmest click per accepted press, called from
    // onClick (the click, never pointerdown, so a touch that turns into a wheel drag never presses). WHEEL ONLY:
    // the target must be one of the five buttons INSIDE .ip-wheel (the Cider and Nordic bars share the
    // data-skin-play/prev/next arms but are not a wheel: no press there). HOST branch only: with no host this does
    // nothing and the ghost/switch-tracking path is untouched. Off when the user turned wheel haptics off (buzz is
    // read fresh, as each gesture does). A ghost-routed tap re-dispatches a click on the real control, so only that
    // re-entered click (non-ghost target) reaches here: once per tap.
    function hapticPress(e) {
      var hh = hostHaptics();
      if (!hh || !e || !e.target || !e.target.closest) return;
      var b = e.target.closest('[data-skin-play],[data-skin-prev],[data-skin-next],[data-skin-menu],[data-skin-select]');
      if (!b || !b.closest('.ip-wheel')) return;
      if (readWheelCfg().buzz === false) return;
      hh.post('haptics.tick', { style: 'press' });
    }
    function hapticGestureEnd() {
      if (wheelGhost && wheelGhost.isConnected) wheelGhost.style.transform = ghostRestTransform(wheelGhost.parentElement);
      healGhostLock();
    }

    // ---- the click-wheel gesture: rotate = cursor (list) OR scrub (now playing) ----
    function endWheel(st, suppress) {
      if (st.ended) return; // v1.271: two end arms, one teardown (see st.onDocUp)
      st.ended = true;
      var w = st.wheel;
      // v1.242: tear down any fast-scan hold-timer / interval on EVERY end arm (the v1.163
      // dual-arm teardown discipline) so a pointerup OR pointercancel stops the scan clean.
      if (st.scanTimer) { try { st.win.clearTimeout(st.scanTimer); } catch (_) { /* ignore */ } st.scanTimer = null; }
      if (st.scanInterval) { try { st.win.clearInterval(st.scanInterval); } catch (_) { /* ignore */ } st.scanInterval = null; }
      if (st.homeTimer) { try { st.win.clearTimeout(st.homeTimer); } catch (_) { /* ignore */ } st.homeTimer = null; } // D7: every end arm drops the hold
      clearCenterHold(); // v1.364.0 (W2a): and the center hold, on every end arm
      try { if (st.captured) w.releasePointerCapture(st.id); } catch (_) { /* not captured */ }
      w.removeEventListener('pointermove', st.onMove);
      w.removeEventListener('pointerup', st.onUp);
      w.removeEventListener('pointercancel', st.onUp);
      if (st.onDocUp) {
        try {
          doc.removeEventListener('pointerup', st.onDocUp);
          doc.removeEventListener('pointercancel', st.onDocUp);
        } catch (_) { /* ignore */ }
      }
      if (suppress) wheelSuppressClick = true;
      if (wheelSpin === st) wheelSpin = null;
      hapticGestureEnd(); // v1.256: ghost back to its arming cover, lock self-heal check
      // v1.271: FLUSH a repaint deferred during this gesture. Last, so wheelSpin is
      // already null (paint() would otherwise re-defer forever) and the haptic teardown
      // has settled before the panel is replaced.
      // v1.311.3 gate r1 W1: only into a panel that is still the SKIN. Every view
      // un-render (a dock, a rotate to the desktop panel) resets the panel's classes; a
      // flush after that re-drew the full skin over what the view put there (un-hiding a
      // docked panel, re-locking the body in landscape).
      if (paintPending) {
        if (panel.classList.contains('mms-full')) paint();
        else paintPending = false;
      }
    }
    function onDown(e) {
      wheelSuppressClick = false;
      // v1.256.1 slim-gate CRITICAL: the stash must refresh on EVERY ghost press, BEFORE
      // any early return - written below the dead-center guard, a CENTER tap kept the
      // LAST ZONE'S stash and the lying click replayed that zone instead of Select.
      if (wheelGhost && e.target === wheelGhost) ghostDownPoint = { x: e.clientX, y: e.clientY };
      clearCenterHold(); // v1.364.0 (W2a): any new press drops a pending center hold (a second finger included)
      if (wheelSpin) return; // one gesture at a time
      var listMode = panel.classList.contains('mms-listmode');
      var menuMode = !!(pocket && pocket.isMenuMode()); // pocket menus: a menu level is a cursor list too
      var wheel = e.target.closest('.ip-wheel'); if (!wheel) return;
      var r = wheel.getBoundingClientRect();
      var cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      // a press on the dead center (the Select button) never spins the wheel: its tap passes through.
      // v1.364.0 (W2a): on Now Playing it may arm the center HOLD (its own small state, never a spin).
      if (Math.hypot(e.clientX - cx, e.clientY - cy) < r.width * DEAD_FRAC) { armCenterHold(e, wheel); return; }
      var st = {
        wheel: wheel, id: e.pointerId, captured: false, moved: false,
        // Now Playing is never idle: the wheel SCRUBS the timeline on EVERY surface
        // (Dean 2026-09-02 - the pop-out's old wheel-volume gave way to a consistent scrub).
        // v1.353: the ONE exception - the volume bar is up (a speaker is being controlled): the wheel
        // turns that speaker's volume until the bar goes.
        mode: (listMode || menuMode) ? 'cursor' : ((volOpen && volumeShowable()) ? 'volume' : 'scrub'), scrubRatio: null, menu: menuMode,
        lastAngle: Math.atan2(e.clientY - cy, e.clientX - cx) * 180 / Math.PI,
        lastT: nowMs(), lastEvT: evTime(e), accum: 0, x0: e.clientX, y0: e.clientY, onMove: null, onUp: null,
        win: win, scanTimer: null, scanInterval: null, scanning: false, scanDir: 0, homeTimer: null,
        onDocUp: null, ended: false,
      };
      // v1.303: read the wheel config ONCE for THIS gesture (engine/detent/dither/capture/buzz),
      // set on st so onMove + the haptic path honour it. Works even without a ghost (non-haptic
      // devices still need st.capture for the pointer-capture branch below).
      var wcfg = readWheelCfg();
      st.engine = wcfg.engine; st.detentDeg = wcfg.detentDeg; st.dither = wcfg.dither;
      st.capture = wcfg.capture; st.buzz = wcfg.buzz; st.sweepAngle = 0;
      // capture:'press' grabs the pointer immediately (the test's "On press"); '8px' waits for a
      // real rotation (below); 'off' never grabs. Default '8px' == today's behaviour.
      if (st.capture === 'press') { try { st.wheel.setPointerCapture(st.id); st.captured = true; } catch (_) { /* best effort */ } }
      // v1.242 fastScan: HOLD the rewind/ffwd zone to FAST-SCAN the timeline (~2x, audio keeps
      // playing); release resumes where it landed. Independent of st.mode - keyed off the
      // pressed ZONE. A quick TAP still skips a track (the hold never fires); a ROTATE becomes
      // a scrub/cursor (cancels the hold-timer). Steps currentTime on the PANEL's own window
      // timer so a Document-PiP pop-out (which throttles the opener) still scans.
      hapticGestureStart(st, e); // v1.256: ghost rides under the finger from the first move
      if (menuMode && pocket) pocket.onGestureStart(); // quick scroll: the fast-move count is per gesture (gate r1 Q1)
      if (fastScan) {
        // v1.256: the scaled ghost covers the zones - route the press to the REAL control.
        var downTgt = realTargetUnder(e);
        st.scanDir = (downTgt.closest && downTgt.closest('[data-skin-next]')) ? 1 : ((downTgt.closest && downTgt.closest('[data-skin-prev]')) ? -1 : 0);
        var startScan = function () {
          var mp0 = hostCtl('media-player');
          var d0 = (mp0 && isFinite(mp0.duration) && mp0.duration > 0) ? mp0.duration : 0;
          if (!d0) return; // nothing to scan (still loading) - leave it a plain tap/skip
          st.scanning = true; st.moved = true; // moved => the release's skip click is suppressed
          // v1.303: fast-scan (a HOLD on rewind/ffwd) ALWAYS captures, independent of st.capture -
          // the capture config governs the ROTATION grab; a hold-scan structurally needs the
          // pointer to keep stepping if the finger drifts off the zone. endWheel still releases it.
          try { st.wheel.setPointerCapture(st.id); st.captured = true; } catch (_) { /* best effort */ }
          var step = function () {
            var m = hostCtl('media-player');
            var d = (m && isFinite(m.duration) && m.duration > 0) ? m.duration : 0;
            if (!d) return;
            m.currentTime = Math.min(d, Math.max(0, (Number(m.currentTime) || 0) + st.scanDir * 0.4)); // ~2x realtime
          };
          step();                                   // react immediately on the hold, then keep going
          st.scanInterval = st.win.setInterval(step, 200);
        };
        if (st.scanDir) st.scanTimer = st.win.setTimeout(function () { st.scanTimer = null; if (!st.moved) startScan(); }, 400);
      }
      // D7: press-and-HOLD MENU goes home - the hold-to-scan's own machinery (this ONE pointerdown,
      // a timer on the panel's window, cancelled by the 8px rotation below and by every end arm in
      // endWheel). On fire the gesture ENDS first with the click-suppress flag, so the release's
      // MENU click never also climbs or docks, and every listener the press added is released. A
      // takeover (Brick) owns MENU, so no hold arms under it; an un-rendered panel (a dock from
      // elsewhere mid-hold) never goes home.
      if (homeAvailable() && !wheelTakeover) {
        var homeTgt = realTargetUnder(e);
        if (homeTgt && homeTgt.closest && homeTgt.closest('[data-skin-menu]')) {
          st.homeTimer = st.win.setTimeout(function () {
            st.homeTimer = null;
            if (st.ended || st.moved || wheelSpin !== st || wheelTakeover) return;
            if (!st.wheel.isConnected || !panel.classList.contains('mms-full')) { endWheel(st, false); return; }
            hapticLetterTick(st, { clientX: st.x0, clientY: st.y0 }, 'detent'); // the wheel's own tick, where it ticks
            endWheel(st, true);
            goHome();
          }, HOME_HOLD_MS);
        }
      }
      st.onMove = function (ev) {
        if (ev.pointerId !== st.id) return; // ignore a SECOND finger (jump guard)
        // v1.242 (gate WARNING): once a HOLD has engaged the fast-scan, the scan OWNS the
        // gesture until release - a subsequent rotation must NOT also scrub (else the scan
        // interval and the scrub branch fight over currentTime AND both commit on release).
        if (st.scanning) return;
        var ang = Math.atan2(ev.clientY - cy, ev.clientX - cx) * 180 / Math.PI;
        var d = wheelShortAngle(ang - st.lastAngle); st.lastAngle = ang;
        var now = nowMs(); var evNow = evTime(ev);
        var dt = Math.max(1, now - st.lastT, (evNow && st.lastEvT) ? evNow - st.lastEvT : 0);
        st.lastT = now; st.lastEvT = evNow;
        st.accum += d;
        var lettered = !!(st.menu && pocket && !wheelTakeover && pocket.inLetterMode());
        hapticOnMove(st, ev, Math.abs(d), d, lettered); // v1.256: ticks in BOTH modes (cursor + scrub); v1.303 signed d for the sweep engine; quick scroll: per letter in letter mode
        // v1.335: the Original's wheel turns under the thumb - every rotation, Brick's included (a plain
        // disc since v1.340, so nothing visible moves; see wheelTurn)
        if (skinLook()) {
          wheelTurn = (wheelTurn + d) % 360;
          try { st.wheel.style.setProperty('--ip-turn', wheelTurn.toFixed(1) + 'deg'); } catch (_) { /* detached */ }
        }
        // v1.270: ONE generic WHEEL TAKEOVER, deliberately not game-aware. While set it
        // consumes rotation (the haptic above already fired, which is the point - a
        // takeover gets the wheel AND its ticks for free), and MENU/Select route to it
        // below. The Brick easter egg is the only caller today; the engine never
        // learns what it is talking to.
        if (wheelTakeover && typeof wheelTakeover.onRotate === 'function') {
          st.moved = true;
          try { wheelTakeover.onRotate(d); } catch (_) { /* a takeover must never break the wheel */ }
          return;
        }
        if (!st.moved && Math.hypot(ev.clientX - st.x0, ev.clientY - st.y0) > 8) {
          st.moved = true;
          // a ROTATE is a scrub/cursor, not a scan: cancel the pending hold so it never scans.
          if (st.scanTimer) { try { st.win.clearTimeout(st.scanTimer); } catch (_) { /* ignore */ } st.scanTimer = null; }
          if (st.homeTimer) { try { st.win.clearTimeout(st.homeTimer); } catch (_) { /* ignore */ } st.homeTimer = null; } // D7: moved off - a spin, not a hold
          // v1.303: capture mode. '8px' (default == today) grabs the pointer HERE, once a real
          // rotation is confirmed; 'press' already grabbed on down; 'off' never grabs.
          if (st.capture !== 'press' && st.capture !== 'off') { try { st.wheel.setPointerCapture(st.id); st.captured = true; } catch (_) { /* best effort */ } }
        }
        if (st.mode === 'volume') {
          while (Math.abs(st.accum) >= WHEEL_STEP_DEG) {
            var vsign = st.accum > 0 ? 1 : -1; // clockwise = louder
            st.moved = true;
            stepVolume(vsign);
            st.accum -= vsign * WHEEL_STEP_DEG;
          }
          armVolumeIdle();
          return;
        }
        if (st.mode === 'scrub') {
          var mps = hostCtl('media-player');
          var durS = (mps && isFinite(mps.duration) && mps.duration > 0) ? mps.duration : 0;
          if (durS > 0) {
            var sp = Math.abs(d) / dt;
            var accel = sp > 2.4 ? 5 : (sp > 1.2 ? 2.5 : (sp > 0.5 ? 1.5 : 1));
            var t2 = Math.min(durS, Math.max(0, (Number(mps.currentTime) || 0) + d * 0.05 * accel));
            try { mps.currentTime = t2; } catch (_) { /* ignore a bad set */ }
            st.scrubRatio = t2 / durS;
            reflect();
          }
          return;
        }
        // cursor mode: songs-per-step scales with angular speed (a slow turn = 1, a flick = several)
        var speed = Math.abs(d) / dt;
        var mult = cursorStepMult(speed);
        if (st.menu && pocket) pocket.noteMove(mult >= LETTER_FAST_MULT); // the letter mode's per-move speed memory
        var letters = 0;
        while (Math.abs(st.accum) >= WHEEL_STEP_DEG) {
          var sign = st.accum > 0 ? 1 : -1;
          st.moved = true;
          // pocket menus: the SAME rotary step, onto the menu (letter mode was armed per MOVE by
          // noteMove above; the return = letters crossed, one at most per move)
          if (st.menu && pocket) letters += (pocket.moveCursor(sign * mult) || 0);
          else setWheelCursor(wheelCursorRow + sign * mult, false);
          st.accum -= sign * WHEEL_STEP_DEG;
        }
        // one tick per letter: the OS reads one midline crossing per pointermove at most, so two
        // letters crossed inside ONE move tick once (a second flip would cancel the first).
        if (letters > 0) hapticLetterTick(st, ev);
      };
      st.onUp = function (ev) {
        // v1.271 (gate round 2): the gesture now has TWO end arms (wheel + document), and
        // everything below COMMITS a seek - so a second pass would dispatch `change` twice.
        // MEASURED: it does not happen today. A release on the wheel runs this arm first,
        // and the endWheel below removes the document listeners before the event finishes
        // bubbling, which per the DOM rule on removal-during-dispatch means the doc arm is
        // never invoked (deleting this line leaves the whole file green, including the
        // "release commits via #seek-bar ... exactly once" test). It stays as a cheap
        // backstop for that ordering being disturbed - reordering endWheel's teardown below
        // the commit would otherwise silently double-seek. Read-only here on purpose:
        // endWheel is the SETTER, or the call at the end of this function would no-op.
        if (st.ended) return;
        if (st.mode === 'scrub' && st.moved && ev && ev.type === 'pointerup' && st.scrubRatio != null) {
          var sb = hostCtl('seek-bar');
          if (sb) { sb.value = String(st.scrubRatio); sb.dispatchEvent(new Event('change', { bubbles: true })); }
        }
        // v1.242 fast-scan: a real pointerUP after a scan COMMITS the landed position through
        // the same seek pipeline (a pointercancel aborts with no commit, like scrub).
        if (st.scanning && ev && ev.type === 'pointerup') {
          var mpu = hostCtl('media-player');
          var du = (mpu && isFinite(mpu.duration) && mpu.duration > 0) ? mpu.duration : 0;
          if (du) { var sbu = hostCtl('seek-bar'); if (sbu) { sbu.value = String(Math.min(1, Math.max(0, (Number(mpu.currentTime) || 0) / du))); sbu.dispatchEvent(new Event('change', { bubbles: true })); } }
        }
        endWheel(st, st.moved);
      };
      // v1.271 (gate round 2): a DOCUMENT-level second end arm - the v1.163 dual-arm
      // teardown discipline. Pointer capture is only taken after 8px of travel (or on a
      // fast-scan start), and a MOUSE gets no implicit capture at pointerdown the way a
      // touch does. So a mouse press near the wheel's edge whose first move already leaves
      // the wheel releases on some OTHER element, and the wheel-only listeners never fire:
      // the spin stayed live on a still-CONNECTED wheel, which the isConnected defer above
      // reads as "a gesture that can still reach endWheel" - freezing every future paint().
      // Measured by the adversarial seat on the desktop pop-out, which renders a real wheel.
      // Filtered by pointerId so this arm ends only ITS OWN gesture; the wheel arm above
      // stays unfiltered, preserving today's "a second finger's up on the wheel ends it".
      st.onDocUp = function (ev) {
        if (ev && ev.pointerId !== undefined && ev.pointerId !== st.id) return;
        st.onUp(ev);
      };
      wheel.addEventListener('pointermove', st.onMove);
      wheel.addEventListener('pointerup', st.onUp);
      wheel.addEventListener('pointercancel', st.onUp);
      try {
        doc.addEventListener('pointerup', st.onDocUp);
        doc.addEventListener('pointercancel', st.onDocUp);
      } catch (_) { /* no document events (a detached fixture) */ }
      wheelSpin = st;
    }
    function nowMs() { return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now(); }

    function destroy() {
      releaseWheelTakeover(); // v1.270: the surface dying takes its takeover with it
      closeVolume();          // v1.353: and its volume bar's idle timer
      clearCenterHold();      // v1.364.0 (W2a): a pending center hold dies with the surface
      hideLcdNote();          // ...and so does its LCD note's timer
      paintPending = false;   // v1.271: a deferred repaint must not outlive the surface
      closeStickerMenu();     // v1.388.0: and an open sticker sheet (it lives on <body>, outside the panel)
      surfaceGone = true;     // v1.386.0: a pick still waiting on its photos saves, but never repaints a dead surface
      setHold(false);         // v1.408.0: Hold dies with the surface (R8): its window listeners and its observer
      endHoldGesture();       // ...and a press on the switch still down
      if (bound) {
        panel.removeEventListener('click', onClick);
        panel.removeEventListener('pointerdown', onDown);
        panel.removeEventListener('pointerdown', onHoldDown, true);
        panel.removeEventListener('click', onHoldClick, true);
        if (pocket) {
          panel.removeEventListener('scroll', onMenuScroll, true);
          try { doc.removeEventListener('visibilitychange', onDocVisibility); } catch (_) { /* ignore */ }
        }
        try {
          win.removeEventListener('resize', onViewportChange);
          win.removeEventListener('orientationchange', onViewportChange);
        } catch (_) { /* a detached fixture window */ }
        if (inMainDoc) { try { doc.removeEventListener('filetube:autostart', onAutoStartChange); } catch (_) { /* ignore */ } } // v1.334
      }
      if (wheelSpin) { try { endWheel(wheelSpin, false); } catch (_) { /* ignore */ } }
      extrasMenu.destroy();   // stop the reheat poll + invalidate a late extras fetch (shared factory)
      if (pocket) pocket.destroy(); // pocket menus: drop the art timer + invalidate a late menu load
      if (lighting) lighting.destroy(); // pocket lighting: unbind the sensor / pointer / visibility listeners, cancel the frame loop
      unlockBodyScroll();     // v1.256: the haptic body lock dies with the surface
      unwatchGhost();
      unwatchGhostSize();
      wheelGhost = null;
      bound = false;
      // v1.384.0: the host seams die with the surface (bound is false now, so fullPlayerShowing() is false)
      if (hostWatch) { try { hostWatch.disconnect(); } catch (_) { /* gone */ } hostWatch = null; }
      if (inMainDoc) { orientRelease(orientOwner); battRelease(battOwner); barRelease(barOwner); }
      // clear the full-screen body class this view may have set (the v1.227 leak lesson - a
      // podcasts<->music swap must never strand the frozen-scroll cover).
      try { doc.body.classList.remove('mms-on'); } catch (_) { /* ignore */ }
    }

    return {
      paint: paint, reflect: reflect, setListMode: setListMode, destroy: destroy,
      isListMode: function () { return panel.classList.contains('mms-listmode'); },
      // pocket menus: the pocket menu's live state (null when the view supplies no menus).
      menuState: function () { return pocket ? pocket.state() : null; },
      // pocket lighting: the driver's live state (null when pocket-lighting.js is not loaded).
      lightingState: function () { return lighting ? lighting.state() : null; },
      // v1.270: set (or clear, with null) the single wheel takeover -
      // {onRotate, onSelect, onExit}, all optional. Generic on purpose: the engine
      // never learns what is listening. The caller owns its own teardown.
      setWheelTakeover: function (t) { wheelTakeover = (t && typeof t === 'object') ? t : null; if (pocket) pocket.onTakeover(); },
      // v1.270: the fallback MUST stay `|| null`, never `|| panel` - the geometry lock
      // derives its mount target from this selector, so a panel fallback would restore
      // the full-screen overlay at runtime while the test still measured the LCD (slim I).
      lcdHost: function () { return panel.querySelector('.ip-lcd-in') || null; },
      // v1.250 (F-UNIFY): is a wheel SCRUB gesture live on this surface right now? The view's
      // chapter-loop enforcement reads this so a deliberate scrub past a chapter boundary is
      // not yanked back mid-drag (music.js's v1.240 carried interaction).
      isScrubbing: function () { return !!(wheelSpin && wheelSpin.mode === 'scrub'); },
      // v1.353: the volume bar (a phone controlling a speaker) - the Speakers menu's Volume row opens it
      openVolume: openVolume,
      isVolumeOpen: function () { return volOpen; },
      // v1.356: the resume on launch lands the pocket menu as a Speakers pick would (false: no menus here)
      landPlayOn: function (hasTrack) { return pocket ? pocket.landPlayOn(hasTrack) : false; },
      // v1.408.0: Hold (the switch is the user's only way; these are the read and the one writer, for the view and the tests)
      isHold: function () { return hold.on; },
      holdStage: function () { return hold.stage; },
      setHold: setHold,
    };
  }

  // ---- v1.251 (R2): the SHARED desktop now-playing panel builder --------------------------
  // Music's v1.223 whole-queue panel (meta + windowed rows with played/current/next states,
  // played greyed but clickable for jump-back), extracted VERBATIM so podcasts renders the
  // SAME desktop treatment instead of its legacy forward-only fragment. `np` = { title,
  // subline, subArtist? }; each row = { id, artUrl, title, artist, index, state, durLabel? } - the view precomputes
  // its own subline/artUrl (music: artist·album + /albumart; podcasts: show·meta +
  // /podcastart). Escaped here - podcast titles/notes are FEED PROSE. Row taps are the
  // VIEW's delegated .mnp-queue-row listener (data-index), exactly music's contract.
  function panelEscape(text) {
    return String(text == null ? '' : text)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#039;');
  }
  // v1.317 (M1+M2), both OPTIONAL so podcasts' panel stays BYTE-IDENTICAL: `np.subArtist` (a
  // non-empty string) renders the sub-line as a `data-artist` button the view's delegated
  // click acts on (music: the artist drill, or the channel grid for a listen video; podcasts
  // pass nothing = the plain div), titled `np.subArtistTitle` when given (music's "Go to
  // channel"), else "Go to artist"; a row's `durLabel` (a non-empty string) renders
  // `.mnp-queue-dur` after the title block - a chaptered album's row shows that chapter's own
  // length; '' = no span.
  // Step 7 (retire R2): the Up next is a ui-list of ui-rows (plan D4.3) - the art is a ui-art in
  // the reserved media column, the title over the artist line, the length in the aside column
  // (declared only when some row has one, so podcasts' rows keep the full width), the playing
  // row is ui-row--current; the sub-line control is the ui-link primitive. The hook classes
  // (mnp-queue-row / -thumb / -title / -sub / -dur, data-index) are the views' delegation's
  // and the tests', not a style.
  function buildPanelHtml(np, rows) {
    np = np || {};
    var subArtist = (typeof np.subArtist === 'string') ? np.subArtist : '';
    var sub = '';
    if (np.subline) {
      sub = subArtist
        ? '<button type="button" class="ui-link ui-link--block mnp-sub" data-artist="' + panelEscape(subArtist) + '" title="' + panelEscape((typeof np.subArtistTitle === 'string' && np.subArtistTitle) ? np.subArtistTitle : 'Go to artist') + '">' + panelEscape(np.subline) + '</button>'
        : '<div class="mnp-sub">' + panelEscape(np.subline) + '</div>';
    }
    // v1.378.0 (D10): a context line above the title ("Radio: <name>" while a named station plays)
    var ctxLine = (typeof np.context === 'string' && np.context) ? '<div class="mnp-ctx">' + panelEscape(np.context) + '</div>' : '';
    var meta = '<div class="mnp-meta">' + ctxLine +
      '<div class="mnp-title" title="' + panelEscape(np.title) + '">' + panelEscape(np.title || 'Unknown track') + '</div>' +
      sub +
      '</div>';
    var queue = '';
    if (Array.isArray(rows) && rows.length) {
      var hasDur = rows.some(function (it) { return typeof it.durLabel === 'string' && !!it.durLabel; });
      queue = '<div class="mnp-queue ui-list ui-list--default ui-list--media-art' + (hasDur ? ' ui-list--aside-text' : '') + '"><div class="mnp-queue-head">Up next</div>' +
        rows.map(function (it) {
          var state = (it.state === 'played' ? ' is-played' : '')
            + (it.state === 'current' ? ' is-current ui-row--current' : '');
          // Number() coercion (QA gate S4): a two-consumer API now - an attribute-position
          // interpolation must never trust a caller's index shape (both callers pass ints).
          return '<button type="button" class="mnp-queue-row ui-row ui-row--default' + state + '"' + (it.state === 'current' ? ' aria-current="true"' : '') + ' data-index="' + Number(it.index) + '">' +
            '<span class="ui-row__lead"></span>' +
            '<span class="ui-row__media"><span class="ui-art ui-avatar--lg"><img class="ui-avatar__img mnp-queue-thumb art-shimmer" src="' + panelEscape(it.artUrl) + '" alt="" loading="lazy" /></span></span>' +
            '<span class="ui-row__body">' +
            '<span class="ui-row__title mnp-queue-title">' + panelEscape(it.title || 'Track') + '</span>' +
            (it.artist ? '<span class="ui-row__meta mnp-queue-sub">' + panelEscape(it.artist) + '</span>' : '') +
            '</span>' +
            // the aside slot is always there (reserved, AC5); only a real length carries the hook
            (typeof it.durLabel === 'string' && it.durLabel ? '<span class="ui-row__aside mnp-queue-dur">' + panelEscape(it.durLabel) + '</span>' : '<span class="ui-row__aside"></span>') +
            '<span class="ui-row__actions"></span>' +
            '</button>';
        }).join('') +
        '</div>';
    }
    return meta + queue;
  }

  // ---- v1.251 (R3): the SHARED desktop pop-out SHELL --------------------------------------
  // The window lifecycle extracted VERBATIM from music.js (v1.234-235 + every gate scar):
  // Document-PiP grant with the plain-window fallback, the pipPending double-click guard,
  // the post-await mount re-checks (view destroyed / viewport shrunk - the TOCTOU class),
  // same-origin style copy, the pop-out's OWN 250ms reflect clock (the true-PiP freeze fix),
  // pagehide/unload teardown, and the teardown ordering (engine.destroy BEFORE refs drop).
  // The VIEW supplies via cfg: engineConfigFor(panel, win) - its per-surface engine config;
  // supported() - its gate (viewport + capability), re-checked at open AND mount; aborted() -
  // the view-signal check for the mount TOCTOU; onStateChange() - button refresh, called on
  // every open/close edge; windowName; panelId (defaults to the shared panel identity).
  function createPopoutShell(cfg) {
    var W = 380, H = 700; // ~phone size; mount() marks the window html.mms-popout, which the skin takeover CSS keys on (D7)
    // v1.257 TRAY PLAYER (Dean, screenshot-validated): an optional Nano presentation
    // parked above the taskbar. Tray = the CLICK skin's LCD sans wheel, reshaped by CSS
    // (the engine is untouched); the marker class lives on the PIP BODY because engine.paint()
    // rebuilds the panel's className every render. Position/z-order are the OS's: the
    // pip window is always-on-top over apps, the taskbar outranks it, and Chrome
    // remembers where the user drags it (the plan's platform facts).
    var TRAY_KEY = 'ft-tray-mode';
    var TRAY_W = 310, TRAY_H = 190; // v1.258 (Dean's feel round): slightly smaller on net
    function trayOn() { try { return window.localStorage.getItem(TRAY_KEY) === '1'; } catch (_) { return false; } }
    function setTrayStored(on) { try { window.localStorage.setItem(TRAY_KEY, on ? '1' : '0'); } catch (_) { /* best-effort */ } }
    function dims() { return trayOn() ? { width: TRAY_W, height: TRAY_H } : { width: W, height: H }; }
    function toggleTray() {
      // Persist, tear the window down, reopen at the new dims - the sticker click's
      // user activation carries the requestWindow re-grant; pipPending guards doubles.
      setTrayStored(!trayOn());
      teardown();
      open();
    }
    var pipWin = null, pipPanel = null, pipClock = null, pipPending = false, pipEngine = null;
    var supported = cfg.supported || function () { return true; };
    var aborted = cfg.aborted || function () { return false; };
    var onStateChange = cfg.onStateChange || function () {};
    var windowName = cfg.windowName || 'ft-music-pip';
    var panelId = cfg.panelId || 'music-nowplaying-panel';
    function copyStyles(doc) {
      var links = document.querySelectorAll('link[rel="stylesheet"]');
      for (var i = 0; i < links.length; i++) {
        var l = doc.createElement('link'); l.rel = 'stylesheet'; l.href = links[i].href; doc.head.appendChild(l);
      }
      var styles = document.querySelectorAll('style');
      for (var j = 0; j < styles.length; j++) {
        var s = doc.createElement('style'); s.textContent = styles[j].textContent; doc.head.appendChild(s);
      }
      // v1.255 slim-gate W2: carry the opener's chosen icon set - the [data-icons=...]
      // overrides are documentElement-scoped, so without the copy the pop-out's glyphs
      // always render the base masks (a design-language split on this wave's own axis).
      try { var ic = document.documentElement.getAttribute('data-icons'); if (ic) doc.documentElement.setAttribute('data-icons', ic); } catch (_) { /* best-effort */ }
      // UI pass D7: the skin takeover CSS keys on the <html> class (html.is-phone in a tab, this
      // one in the pop-out) instead of a max-width query, so the window must carry it.
      try { doc.documentElement.classList.add('mms-popout'); } catch (_) { /* best-effort */ }
    }
    function mount(win) {
      pipPending = false; // the async grant resolved (or the sync fallback) - clear the open-in-flight guard
      if (!win) return;
      // the single async funnel: re-check BOTH view-liveness and the gate, and close the
      // just-granted window if either holds ("never both live" stays an actual invariant).
      if (aborted() || !supported()) { try { win.close(); } catch (_) { /* ignore */ } return; }
      pipWin = win;
      var doc = win.document;
      try { copyStyles(doc); doc.title = 'FileTube'; } catch (_) { /* best effort */ }
      var panel = doc.createElement('div');
      panel.id = panelId; // the identity the skin CSS expects
      panel.className = 'music-nowplaying-panel';
      try { doc.body.classList.add('mms-on'); doc.body.appendChild(panel); } catch (_) { teardown(); return; }
      pipPanel = panel;
      var tray = trayOn();
      if (tray) { try { doc.body.classList.add('mms-tray'); } catch (_) { /* best-effort */ } }
      var ec = cfg.engineConfigFor(panel, win);
      // v1.257: tray borrows the CLICK skin's DOM (Dean's Nano-5g reference: the tray IS
      // a Classic LCD without the wheel). v1.258 (his feel round, "a few colorways -
      // black/white"): an ipod-FAMILY pick keeps its VARIANT - the family's silver and
      // black body palettes ARE the colorways - and anything else falls to base silver.
      // The user's chosen skin still governs the full pop-out and the phone. The sticker
      // gains the pop-out-only Tray row - injected HERE so music.js/podcasts.js stay
      // untouched.
      if (tray) {
        var origGetSkin = ec.getSkinId;
        ec.getSkinId = function () {
          var id = null;
          try { id = origGetSkin ? origGetSkin() : null; } catch (_) { id = null; }
          // v1.260: the tray is the Click Nano - its colorways are the registry's Click
          // colorways (v1.332: derived, never a hand-kept trio).
          var reg = (typeof window !== 'undefined' && window.FileTubeMusicSkins) || null;
          if (reg && typeof reg.isClickColorway === 'function' && reg.isClickColorway(id)) return id;
          return 'ipod';
        };
      }
      var dipip = !!(window.documentPictureInPicture && typeof window.documentPictureInPicture.requestWindow === 'function');
      if (ec.sticker && dipip) ec.sticker = Object.assign({}, ec.sticker, { tray: { enabled: trayOn, onToggle: toggleTray } }); // QA W1: no row on the plain-window fallback (its named-window reuse breaks the toggle)
      pipEngine = create(ec);
      if (!pipEngine) { teardown(); return; }
      pipEngine.paint();
      // the pop-out's OWN timer drives its reflect - the opener tab throttles under true PiP.
      try { pipClock = win.setInterval(function () { if (pipEngine) pipEngine.reflect(); }, 250); } catch (_) { pipClock = null; }
      // QA gate W1 (v1.257): SCOPE the teardown to its own window - close() QUEUES
      // pagehide, so after a tray toggle the OLD window's late pagehide would tear
      // down the NEW one (and mid-grant it disarmed the v1.235 pipPending guard).
      var onClose = function () { if (pipWin === win) teardown(); };
      try { win.addEventListener('pagehide', onClose); win.addEventListener('unload', onClose); } catch (_) { /* ignore */ }
      onStateChange();
    }
    function open() {
      if (!supported()) return; // re-check at CLICK time - the view's gate (off-phone + an item current) is the authority
      if (pipWin) { try { pipWin.focus(); } catch (_) { /* ignore */ } return; }
      if (pipPending) return; // the double-click-during-grant guard (v1.235 adversarial)
      if (window.documentPictureInPicture && typeof window.documentPictureInPicture.requestWindow === 'function') {
        try {
          pipPending = true;
          window.documentPictureInPicture.requestWindow(dims())
            .then(function (w) { mount(w); })
            .catch(function () { pipPending = false; openPlain(); });
          return;
        } catch (_) { pipPending = false; /* fall through to the plain window */ }
      }
      openPlain();
    }
    function openPlain() {
      var w = null;
      try {
        var d = dims();
        w = window.open('', windowName, 'width=' + d.width + ',height=' + d.height + ',menubar=no,toolbar=no,location=no,status=no');
      } catch (_) { w = null; }
      if (!w) return; // popup blocked - nothing we can do without a gesture
      try { w.document.body.innerHTML = ''; } catch (_) { /* same-origin blank */ }
      mount(w);
    }
    function teardown() {
      pipPending = false;
      // clear the clock on the window that CREATED it, before closing that window.
      if (pipClock != null) { try { (pipWin && pipWin.clearInterval ? pipWin : window).clearInterval(pipClock); } catch (_) { /* ignore */ } pipClock = null; }
      // destroy the engine instance (unbinds listeners, stops any extras poll, clears the
      // PIP document's mms-on) BEFORE dropping the panel/window refs.
      if (pipEngine) { try { pipEngine.destroy(); } catch (_) { /* ignore */ } pipEngine = null; }
      pipPanel = null;
      if (pipWin) { try { if (pipWin.close && !pipWin.closed) pipWin.close(); } catch (_) { /* ignore */ } pipWin = null; }
      onStateChange();
    }
    return {
      open: open,
      toggle: function () { if (pipWin) { teardown(); return; } open(); }, // close -> its pagehide also calls teardown (idempotent)
      teardown: teardown,
      isOpen: function () { return !!pipWin; },
      isConnected: function () { return !!(pipPanel && pipPanel.isConnected); },
      repaint: function () { if (pipEngine && pipPanel && pipPanel.isConnected) pipEngine.paint(); },
      reflect: function () { if (pipEngine && pipPanel && pipPanel.isConnected) pipEngine.reflect(); },
      // the view's chapter-loop enforcement asks the pop-out surface too (music v1.250 seam).
      isScrubbing: function () { return !!(pipEngine && pipEngine.isScrubbing()); },
    };
  }

  var api = { create: create, buildPanelHtml: buildPanelHtml, createPopoutShell: createPopoutShell, createExtrasMenu: createExtrasMenu,
    HOLD_EVENTS: HOLD_EVENTS, HOLD_SLIDE_PX: HOLD_SLIDE_PX, HOLD_CLICK_DEDUP_MS: HOLD_CLICK_DEDUP_MS, holdEventDecision: holdEventDecision, holdToggleDecision: holdToggleDecision,
    HOLD_DIM_MS: HOLD_DIM_MS, HOLD_SLEEP_MS: HOLD_SLEEP_MS, HOLD_TICK_MS: HOLD_TICK_MS, holdStageWait: holdStageWait };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.FileTubeSkinSurface = api;
})();
