'use strict';
// v1.384.0: the ONE door to a native host (the iOS app, docs/references/ios-host.md).
//
// Loaded on EVERY shell that loads common.js (a plain <script> before glyph-pool.js, allowlisted in
// lib/auth/gate.js ALLOW_EXACT because login.html and welcome.html load it too). It reads
// window.FileTubeHost ONCE at load and exposes window.FileTube.host. With no host (every browser, the PWA)
// every call is a silent no-op, so nothing else in the web UI changes.
//
// The tables below MIRROR docs/references/native-bridge.v1.schema.json (contract v1, add-only);
// test/unit/native-bridge-contract.test.js fails when either side drifts. The web treats everything that
// comes back as DATA: an event is validated against EVENTS and ignored when it does not fit.
(function (root) {
  var VERSION_RE = /^\d+\.\d+\.\d+/;
  var CAPABILITIES = ['orientation', 'haptics', 'battery', 'serverSettings', 'statusBar', 'network', 'downloads', 'mediaFetch', 'nativeAudio', 'nativeVideoAudio', 'nativeVideo', 'nativeVideoDock', 'nativeVideoPip', 'nativeTabBar', 'idleDisplay', 'offlineLibrary', 'offlineView', 'serverState'];
  // v1.387.0 offline playback (plan D5). The download kinds the web may ask for (the manifest's enum) and the
  // fields of one downloaded ITEM as native reports it: a `download` event, and each element of a
  // `downloadsSnapshot`. kind is always a single-item kind; an album or season add reports its MEMBERS, each
  // carrying parentKind + parentId (the album or season badge rolls up from them). state 'none' = not on the phone
  // (removed, gone, cancelled). error only with 'failed'; localSrc (an opaque URL) only with 'done', and the web
  // uses it ONLY as a media element src, never fetch / XHR / artwork / canvas.
  var DOWNLOAD_KINDS = ['track', 'album', 'podcastEpisode', 'video', 'tvEpisode', 'tvSeason'];
  var DOWNLOAD_ITEM_KINDS = ['track', 'podcastEpisode', 'video', 'tvEpisode'];
  var DOWNLOAD_STATES = ['none', 'queued', 'downloading', 'paused', 'waitingForWifi', 'done', 'failed'];
  // notPlayable (iOS Root review, 2026-10-12): the server's 409 or the app's own AVURLAsset.isPlayable failure - terminal.
  var DOWNLOAD_ERRORS = ['network', 'storageFull', 'revoked', 'notOnServer', 'notReady', 'notPlayable', 'other'];
  function downloadItemFields() {
    return {
      kind: { enum: DOWNLOAD_ITEM_KINDS.slice(), req: true },
      id: { is: 'string', min: 1, max: 512, req: true },
      state: { enum: DOWNLOAD_STATES.slice(), req: true },
      progress: { is: 'number', min: 0, max: 1 },
      bytes: { is: 'number', min: 0 },
      totalBytes: { is: 'number', min: 0 },
      error: { enum: DOWNLOAD_ERRORS.slice() },
      localSrc: { is: 'string', min: 1 },
      parentKind: { enum: ['album', 'tvSeason'] },
      parentId: { is: 'string', min: 1, max: 512 },
    };
  }
  var DOWNLOAD_LENIENT = { state: 'none', error: 'other' };
  // v1.413.0 offline view (plan docs/exec-plans/completed/2026-12-02-offline-view.md D3, D7). `offlineLibrary` is announced ONLY by the app's
  // offline web view (the cached offline page): library.subscribe / unsubscribe, offline.goOnline, and the librarySnapshot event.
  // `offlineView` is announced ONLY by the server web view while the user's "Offline view (beta)" setting is on: prefs.mirror.
  // The offline page's own mirrored preferences arrive as host.offlinePrefs (a document-start field, not an event).
  var MIRROR_KEYS = ['ft-era', 'ft-mode', 'ft-modern-mode', 'ft-icons', 'ft-music-skin', 'ft-music-shuffle', 'ft-star-ratings',
    // x-revision 3 (offline view, full, plan 2026-12-03-offline-view-full E5): Pocket looks the same offline.
    'ft-sticker', 'ft-rate', 'ft-tray-mode', 'ft-pocket-sideways', 'ft-wheel-config', 'ft-pocket-lighting'];
  var MIRROR_MAX_KEYS = 32, MIRROR_MAX_VALUE = 4096;
  function mirrorValuesOk(values) {
    if (!values || typeof values !== 'object' || Array.isArray(values)) return false;
    var n = 0;
    for (var k in values) {
      if (!Object.prototype.hasOwnProperty.call(values, k)) continue;
      if (MIRROR_KEYS.indexOf(k) < 0 || typeof values[k] !== 'string' || values[k].length > MIRROR_MAX_VALUE) return false;
      if (++n > MIRROR_MAX_KEYS) return false;
    }
    return true;
  }
  function libraryRowFields() {
    return {
      kind: { enum: DOWNLOAD_ITEM_KINDS.slice(), req: true },
      id: { is: 'string', min: 1, max: 512, req: true },
      title: { is: 'string', max: 1024, req: true },
      subtitle: { is: 'string', max: 1024 },
      album: { is: 'string', max: 1024 },
      trackNumber: { is: 'number', min: 0 },
      discNumber: { is: 'number', min: 0 },
      season: { is: 'number', min: 0 }, // x-revision 3: tvEpisode order
      episode: { is: 'number', min: 0 },
      showId: { is: 'string', min: 1, max: 512 }, // x-revision 3: the podcast subscription id or the TV show id (podcast and TV rows carry no usable parentId)
      chapters: { is: 'array', max: 500, items: { is: 'object', props: { title: { is: 'string', max: 1024, req: true }, startSec: { is: 'number', min: 0, req: true } } } },
      mime: { is: 'string', min: 1, max: 128 },
      durationSec: { is: 'number', min: 0 },
      parentKind: { enum: ['album', 'tvSeason'] },
      parentId: { is: 'string', min: 1, max: 512 },
      bytes: { is: 'number', min: 0 },
      addedAt: { is: 'number', min: 0 },
      position: { is: 'object', props: { positionSec: { is: 'number', min: 0, req: true }, durationSec: { is: 'number', min: 0, req: true }, at: { is: 'number', min: 0, req: true } } },
      src: { is: 'string', min: 1, max: 2048, req: true },
      artworkSrc: { is: 'string', min: 1, max: 2048 },
      updateAvailable: { is: 'boolean' },
    };
  }
  function libraryStorageFields() {
    return {
      usedBytes: { is: 'number', min: 0, req: true },
      capBytes: { is: 'number', nullable: true, min: 0 },
      freeBytes: { is: 'number', min: 0, req: true },
      byKind: { is: 'object', props: { track: { is: 'number', min: 0 }, podcastEpisode: { is: 'number', min: 0 }, video: { is: 'number', min: 0 }, tvEpisode: { is: 'number', min: 0 } } },
    };
  }
  // v1.397.0 nativeAudio (plan docs/exec-plans/completed/2026-10-28-native-audio.md, D4-D7): the iOS app plays music and podcasts
  // through a native engine. The web sends the WHOLE queue of Items in audio.load (D5) and intents after it; native echoes the
  // queue in every audioState (it may have appended radio picks itself) and the web REPLACES its view with each snapshot
  // (audioTick is a position delta). src and artworkSrc are server-relative paths native resolves and appends the media
  // token to (D7). clip = one chapter of a file (clip-relative time, D6). progress.route is the ONLINE route native posts
  // to with the web's own body (D8). public/js/native-audio.js owns the ONE subscription and every post.
  // v1.398.0 nativeVideoAudio (plan docs/exec-plans/completed/2026-10-28-native-video-audio.md, V3 + V4): a host that ALSO announces
  // `nativeVideoAudio` accepts two more kinds - a library video and a TV episode played as SOUND (in v1.398.0 the web sends one:
  // a Listen row, a video played as audio from the watch page; the background handoff of a playing video was designed and NOT
  // built - native-bridge.md section 3 "Not built"; tvEpisode is reserved for the next plan). Add-only: the kind and progress.route
  // enums widen, nothing else. The Item rules the schema's description
  // states and the app enforces (audioItemOk below, so a wrong Item never leaves the page): src is EXACTLY the kind's own
  // /api/offline/file/<kind>/ route, artworkSrc one of the four art routes, radioSeed only on a track.
  var AUDIO_KINDS = ['track', 'podcastEpisode', 'video', 'tvEpisode'];
  var AUDIO_PROGRESS_ROUTES = ['/api/music/progress', '/api/progress', '/api/podcasts/progress', '/api/tv/progress'];
  var AUDIO_FILE_ROUTE = '/api/offline/file/';
  var AUDIO_ART_PREFIXES = ['/albumart/', '/podcastart/', '/thumbnail/', '/tvthumb/'];
  function audioItemOk(it) {
    if (!it || typeof it !== 'object') return false;
    if (typeof it.src !== 'string' || it.src.indexOf(AUDIO_FILE_ROUTE + it.kind + '/') !== 0) return false;
    if (it.artworkSrc !== undefined) {
      var art = typeof it.artworkSrc === 'string' ? it.artworkSrc : '';
      var okArt = false;
      for (var i = 0; i < AUDIO_ART_PREFIXES.length; i++) { if (art.indexOf(AUDIO_ART_PREFIXES[i]) === 0) okArt = true; }
      if (!okArt) return false;
    }
    if (it.radioSeed !== undefined && it.kind !== 'track') return false;
    return true;
  }
  function audioQueueOk(queue) {
    if (!Array.isArray(queue)) return false;
    for (var i = 0; i < queue.length; i++) { if (!audioItemOk(queue[i])) return false; }
    return true;
  }
  var AUDIO_STATES = ['idle', 'loading', 'playing', 'paused', 'ended', 'failed'];
  var AUDIO_ERRORS = ['network', 'notPlayable', 'revoked', 'notOnServer', 'other'];
  var AUDIO_LOOP = ['off', 'one'];
  var AUDIO_SLEEP_MODES = ['off', 'minutes', 'endOfItem'];
  var AUDIO_QUEUE_MAX = 2000;
  function audioItemFields() {
    return {
      kind: { enum: AUDIO_KINDS.slice(), req: true },
      id: { is: 'string', min: 1, max: 512, req: true },
      src: { is: 'string', min: 1, max: 2048, req: true },
      title: { is: 'string', max: 1024, req: true },
      artist: { is: 'string', max: 1024 },
      album: { is: 'string', max: 1024 },
      artworkSrc: { is: 'string', min: 1, max: 2048 },
      durationSec: { is: 'number', min: 0 },
      clip: { is: 'object', props: { startSec: { is: 'number', min: 0, req: true }, endSec: { is: 'number', min: 0, req: true } } },
      progress: { is: 'object', req: true, props: { route: { enum: AUDIO_PROGRESS_ROUTES.slice(), req: true }, key: { is: 'string', min: 1, max: 512, req: true } } },
      radioSeed: { is: 'string', min: 1, max: 512 },
    };
  }
  function audioModesSpec(req) {
    var o = { is: 'object', props: { autoplay: { is: 'boolean', req: true }, shuffle: { is: 'boolean', req: true }, loop: { enum: AUDIO_LOOP.slice(), req: true } } };
    if (req) o.req = true;
    return o;
  }
  function audioQueueSpec() { return { is: 'array', req: true, max: AUDIO_QUEUE_MAX, items: { is: 'object', props: audioItemFields() } }; }
  var AUDIO_RATE = { is: 'number', min: 0.5, max: 3, req: true };
  // v1.399.0 nativeVideo (plan docs/exec-plans/completed/2026-10-28-native-video-surface.md, S3 + S4): where the picture goes, in CSS px.
  // rect = the #media-player box; space 'document' (the in-page player: native follows the scroll itself) or 'viewport' (CSS
  // fullscreen); visible false hides the layer (the docked mini player); fit = the element's object-fit; radius = the box's corner
  // radius as a hint (the web's own hole is already clipped to it). Native clamps every number to the web view and rejects w / h <= 0.
  // videoSize on audioState = the playing video's presentation size, which the element proxy answers videoWidth / videoHeight from.
  var SURFACE_SPACES = ['document', 'viewport'];
  var SURFACE_FITS = ['contain', 'cover'];
  // v1.401.0 nativeVideoDock (plan docs/exec-plans/completed/2026-11-01-live-dock-picture.md, the Contract): one optional field on
  // video.surface, `layer` - 'below' (absent = below: the v1.399.0 sibling under the web view, shown through the page's hole) or
  // 'above' (the docked mini player: the picture view moves ABOVE the web view at the rect, touches pass through to the web,
  // all four corners rounded by radius). The web sends `layer` ONLY when the host announces `nativeVideoDock` (fieldCaps below:
  // a message carrying a field whose capability is not announced is refused, so a v0.16 app never receives an unknown field),
  // and 'above' only with space 'viewport' (native rejects it with 'document').
  var SURFACE_LAYERS = ['below', 'above'];
  function surfaceRectSpec() { return { is: 'object', req: true, props: { x: { is: 'number', req: true }, y: { is: 'number', req: true }, w: { is: 'number', min: 0, req: true }, h: { is: 'number', min: 0, req: true } } }; }
  // v1.405.0 nativeTabBar (plan docs/exec-plans/completed/2026-11-08-glass-tab-pill.md, the Contract): the app draws Modern's bottom pill
  // natively (Liquid Glass) above the web view. nav.bar = the items in the web bar's visible order (id = a bottom-bar roster id or an
  // injected one such as 'you'; label = the item's accessible name; active = the lit item; imageUrl = the account photo, a same-origin
  // PATH only - a message carrying any other imageUrl is refused whole, never trimmed) and `visible` (common.js nativeTabBarVisible(),
  // the ONE predicate). navTap = a tap on a native item (the web clicks its live element); navBarMetrics = the pill's height + its gap
  // above the safe area, CSS px, the safe area excluded (the web sets --mobile-bottom-nav-h from it while native draws).
  var NAV_BAR_MAX_ITEMS = 32;
  function navBarItemFields() {
    return {
      id: { is: 'string', min: 1, max: 64, req: true },
      label: { is: 'string', min: 1, max: 128, req: true },
      active: { is: 'boolean', req: true },
      imageUrl: { is: 'string', min: 1, max: 2048 },
    };
  }
  // A path on the page's own origin: one leading '/', never '//' (a scheme-relative URL is another host), no backslash (WebKit
  // reads a backslash as a slash, so '/' + backslash + 'host' is '//host'), no whitespace or control character.
  function sameOriginPath(u) {
    if (typeof u !== 'string' || u.charAt(0) !== '/' || u.charAt(1) === '/' || u.indexOf('\\') >= 0) return false;
    for (var i = 0; i < u.length; i++) { var c = u.charCodeAt(i); if (c <= 32 || c === 127) return false; }
    return true;
  }
  function navBarImagesOk(items) {
    for (var i = 0; i < items.length; i++) { if (items[i] && items[i].imageUrl !== undefined && !sameOriginPath(items[i].imageUrl)) return false; }
    return true;
  }
  function videoSizeSpec() { return { is: 'object', props: { w: { is: 'number', min: 0, req: true }, h: { is: 'number', min: 0, req: true } } }; }

  // Web to native. cap = the capability that must be announced (null = always). fields: the allowed
  // fields; req = required; a field spec is one of { is: 'string'|'number'|'object', min, max } /
  // { enum: [...] } / { eq: value }. A nested object spec carries its own `props`.
  var MESSAGES = {
    'host.hello': { cap: null, fields: { web: { is: 'object', req: true, props: { version: { is: 'string', req: true } } } } },
    // v1.406.0 (E1, plan 2026-11-08-smoothness): once per document load, when the first screen's real content is painted.
    // Native holds its launch screen until it arrives (capped by native). Always allowed: an older app ignores an unknown type.
    'host.ready': { cap: null, fields: {} },
    'orientation.lock': { cap: 'orientation', fields: { orientation: { eq: 'portrait', req: true } } },
    'orientation.unlock': { cap: 'orientation', fields: {} },
    'haptics.prepare': { cap: 'haptics', fields: {} },
    'haptics.tick': { cap: 'haptics', fields: { style: { enum: ['detent', 'letter', 'snap', 'press'], req: true }, intensity: { is: 'number', min: 0, max: 1 } } },
    'battery.subscribe': { cap: 'battery', fields: {} },
    'battery.unsubscribe': { cap: 'battery', fields: {} },
    'host.openServerSettings': { cap: 'serverSettings', fields: {} },
    'statusBar.hide': { cap: 'statusBar', fields: {} },
    'statusBar.show': { cap: 'statusBar', fields: {} },
    'network.subscribe': { cap: 'network', fields: {} },
    'network.unsubscribe': { cap: 'network', fields: {} },
    // v1.387.0 offline playback: add / remove an item (native fetches the manifest itself with its token; nothing
    // else crosses), subscribe (one downloadsSnapshot now, then download deltas), unsubscribe, show (native opens
    // its Downloads screen). downloads.remove of an album or tvSeason removes every member native holds.
    'downloads.add': { cap: 'downloads', fields: { kind: { enum: DOWNLOAD_KINDS.slice(), req: true }, id: { is: 'string', min: 1, max: 512, req: true } } },
    'downloads.remove': { cap: 'downloads', fields: { kind: { enum: DOWNLOAD_KINDS.slice(), req: true }, id: { is: 'string', min: 1, max: 512, req: true } } },
    'downloads.subscribe': { cap: 'downloads', fields: {} },
    'downloads.unsubscribe': { cap: 'downloads', fields: {} },
    'downloads.show': { cap: 'downloads', fields: {} },
    // v1.397.0 nativeAudio: the whole queue up front, then intents. positionSec and audio.seek are clip-relative for a clip Item.
    'audio.load': { cap: 'nativeAudio', fields: { queue: audioQueueSpec(), index: { is: 'number', min: 0, req: true }, positionSec: { is: 'number', min: 0, req: true }, autoplay: { is: 'boolean', req: true }, modes: audioModesSpec(true), rate: AUDIO_RATE, rev: { is: 'number', min: 0, req: true } } },
    'audio.play': { cap: 'nativeAudio', fields: {} },
    'audio.pause': { cap: 'nativeAudio', fields: {} },
    'audio.seek': { cap: 'nativeAudio', fields: { positionSec: { is: 'number', min: 0, req: true } } },
    'audio.skip': { cap: 'nativeAudio', fields: { to: { enum: ['next', 'previous'], req: true } } },
    'audio.jump': { cap: 'nativeAudio', fields: { index: { is: 'number', min: 0, req: true } } },
    'audio.setModes': { cap: 'nativeAudio', fields: { modes: audioModesSpec(true) } },
    'audio.setRate': { cap: 'nativeAudio', fields: { rate: AUDIO_RATE } },
    // minutes is required when mode is 'minutes' (native-audio.js never posts one without it; the flat table cannot say so).
    'audio.sleep': { cap: 'nativeAudio', fields: { mode: { enum: AUDIO_SLEEP_MODES.slice(), req: true }, minutes: { is: 'number', min: 1, max: 720 } } },
    'audio.stop': { cap: 'nativeAudio', fields: {} },
    'audio.subscribe': { cap: 'nativeAudio', fields: {} },
    'audio.unsubscribe': { cap: 'nativeAudio', fields: {} },
    // x-revision 3: video.surface and video.pip are also sent by the OFFLINE host (x-hosts in the schema); native applies them only for an
    // offline session of a done video or tvEpisode row (native-bridge.md, The offline host).
    // v1.399.0 nativeVideo: the ONE new intent - where the picture goes (public/js/native-audio.js sends it, coalesced per frame).
    // v1.401.0 nativeVideoDock: `layer` rides the same intent, gated by its own capability (fieldCaps: the field, not the message).
    'video.surface': { cap: 'nativeVideo', fieldCaps: { layer: 'nativeVideoDock' }, fields: { rect: surfaceRectSpec(), space: { enum: SURFACE_SPACES.slice(), req: true }, visible: { is: 'boolean', req: true }, fit: { enum: SURFACE_FITS.slice(), req: true }, radius: { is: 'number', min: 0, req: true }, layer: { enum: SURFACE_LAYERS.slice() } } },
    // v1.404.0 nativeVideoPip (plan 2026-11-05-ios-pip, the Contract): start or stop Apple's picture-in-picture
    // on the native player's layer. public/js/native-audio.js sends it from the button's click, only while native owns the current video.
    'video.pip': { cap: 'nativeVideoPip', fields: { action: { enum: ['start', 'stop'], req: true } } },
    // v1.405.0 nativeTabBar: the native pill's items + whether it shows. common.js sends it coalesced, only on a change.
    'nav.bar': { cap: 'nativeTabBar', fields: { items: { is: 'array', req: true, max: NAV_BAR_MAX_ITEMS, items: { is: 'object', props: navBarItemFields() } }, visible: { is: 'boolean', req: true } } },
    // v1.408.0 idleDisplay (plan 2026-11-15-ipod-hold-switch, W4): Hold's stages on the phone (skin-surface.js owns the clock). hold = keep
    // the phone awake (the idle timer off) while true; dim = really dim the screen and ask for the lowest frame rate while true.
    'display.hold': { cap: 'idleDisplay', fields: { on: { is: 'boolean', req: true } } },
    'display.dim': { cap: 'idleDisplay', fields: { on: { is: 'boolean', req: true } } },
    // v1.413.0 offline view: the OFFLINE page asks for its library and for the server again; the SERVER page mirrors preferences.
    'library.subscribe': { cap: 'offlineLibrary', fields: {} },
    'library.unsubscribe': { cap: 'offlineLibrary', fields: {} },
    'offline.goOnline': { cap: 'offlineLibrary', fields: {} },
    'prefs.mirror': { cap: 'offlineView', fields: { values: { is: 'object', req: true } } },
  };

  // Native to web (event.detail of a 'filetube-host' CustomEvent on window).
  var EVENTS = {
    battery: {
      fields: {
        level: { is: 'number', nullable: true, min: 0, max: 1, req: true },
        state: { enum: ['unplugged', 'charging', 'full', 'unknown'], req: true },
      },
    },
    // v1.385.0. `connection` (not `type`: the envelope's own `type` is 'network'). A future connection kind this
    // web does not know is read as 'other' (`lenient`), never dropped, so the glyph cannot go stale on it.
    network: {
      lenient: { connection: 'other' },
      fields: {
        connection: { enum: ['wifi', 'cellular', 'wired', 'other', 'none'], req: true },
        constrained: { is: 'boolean' },
        expensive: { is: 'boolean' },
      },
    },
    // v1.387.0 offline playback: one event per ITEM. An unknown state reads as 'none', an unknown error as 'other'
    // (`lenient`); a bad optional field is dropped, never the event.
    download: { lenient: DOWNLOAD_LENIENT, fields: downloadItemFields() },
    // Sent once in answer to every downloads.subscribe: every item the phone holds or is working on. The web
    // REPLACES its map with it; download events after it are deltas. The same lenient mapping applies to each
    // element, and a bad element drops THAT element, not the snapshot; more than 10000 elements drops the whole
    // event (the app never sends one).
    // v1.387.1: an add that failed as a whole (a container that produced no member, a single item that never reached a
    // `download` event). id is the id the web sent; an unknown error reads as 'other', an unknown kind drops the event.
    downloadsAddFailed: { lenient: { error: 'other' }, fields: { kind: { enum: DOWNLOAD_KINDS.slice(), req: true }, id: { is: 'string', min: 1, max: 512, req: true }, error: { enum: DOWNLOAD_ERRORS.slice(), req: true } } },
    downloadsSnapshot: { fields: { items: { is: 'array', req: true, max: 10000, items: { is: 'object', props: downloadItemFields(), lenient: DOWNLOAD_LENIENT } } } },
    // v1.397.0 nativeAudio: a full snapshot on subscribe and on every real change (the web REPLACES its view; a rev older than
    // the web's last audio.load is dropped by native-audio.js), a small tick about once a second while playing, and an item
    // that failed. An unknown error reads as 'other'; an unknown state drops the snapshot (a required enum, like battery.state).
    audioState: {
      lenient: { error: 'other' },
      fields: {
        rev: { is: 'number', min: 0, req: true },
        queue: audioQueueSpec(),
        index: { is: 'number', min: 0, req: true },
        state: { enum: AUDIO_STATES.slice(), req: true },
        positionSec: { is: 'number', min: 0, req: true },
        durationSec: { is: 'number', min: 0, req: true },
        bufferedSec: { is: 'number', min: 0 },
        rate: AUDIO_RATE,
        modes: audioModesSpec(true),
        sleep: { is: 'object', req: true, props: { mode: { enum: AUDIO_SLEEP_MODES.slice(), req: true }, endsAt: { is: 'number', min: 0 } } },
        error: { enum: AUDIO_ERRORS.slice() },
        videoSize: videoSizeSpec(), // v1.399.0 nativeVideo (S4): only for a video Item; a bad one is dropped, never the snapshot
        pictureReady: { is: 'boolean' }, // v1.406.0 nativeVideo (A2): the current item's layer has a displayable frame (AVPlayerLayer.isReadyForDisplay); absent = unknown
      },
    },
    audioTick: { fields: { rev: { is: 'number', min: 0, req: true }, positionSec: { is: 'number', min: 0, req: true }, bufferedSec: { is: 'number', min: 0 } } },
    audioError: { lenient: { error: 'other' }, fields: { id: { is: 'string', min: 1, max: 512, req: true }, error: { enum: AUDIO_ERRORS.slice(), req: true } } },
    // v1.404.0 nativeVideoPip: every start and stop, whoever caused it (the button, automatic PiP, Apple's own controls), and { active: false } once at load.
    videoPip: { fields: { active: { is: 'boolean', req: true } } },
    // v1.405.0 nativeTabBar: a tap on a native pill item (the web clicks that item's live element; an id with none is ignored), and the
    // pill's height + its gap above the safe area in CSS px (safe area excluded), once after the announce and on every change.
    navTap: { fields: { id: { is: 'string', min: 1, max: 64, req: true } } },
    navBarMetrics: { fields: { height: { is: 'number', min: 0, max: 400, req: true } } },
    // v1.413.0 offline view (the OFFLINE host only): every done row (track, podcastEpisode, video, tvEpisode), whole; the page REPLACES its view. A bad row is
    // dropped, never the snapshot (the array rule above); data must be 1.
    // x-revision 4 (offline reachability, plan 2026-12-03-offline-reachability R2): the OFFLINE host only, capability serverState. true = the server itself answered.
    serverState: { fields: { reachable: { is: 'boolean', req: true } } },
    librarySnapshot: { fields: { data: { eq: 1, req: true }, items: { is: 'array', req: true, max: 10000, items: { is: 'object', props: libraryRowFields() } }, storage: { is: 'object', req: true, props: libraryStorageFields() } } },
  };

  function fieldOk(spec, v) {
    if (v === null) return !!spec.nullable;
    if (spec.eq !== undefined) return v === spec.eq;
    if (spec.enum) return spec.enum.indexOf(v) >= 0;
    if (spec.is === 'number') return typeof v === 'number' && isFinite(v) && (spec.min === undefined || v >= spec.min) && (spec.max === undefined || v <= spec.max);
    if (spec.is === 'string') return typeof v === 'string' && (spec.min === undefined || v.length >= spec.min) && (spec.max === undefined || v.length <= spec.max);
    if (spec.is === 'boolean') return typeof v === 'boolean';
    if (spec.is === 'object') return !!v && typeof v === 'object' && (!spec.props || fieldsOk(spec.props, v));
    // An array field: the length cap decides the field. On the way IN its ELEMENTS are sanitized one by one in `sanitize`
    // first (a bad element is dropped, never the whole event), so by the time this runs every element fits; on the way
    // OUT (a web-to-native message) nothing pre-cleans them, so each object element is judged against its props here and
    // one bad element drops the whole message (v1.397.0: a queue Item the web built wrong is never posted, and never
    // silently removed either - that would shift every index).
    if (spec.is === 'array') {
      if (!Array.isArray(v) || (spec.max !== undefined && v.length > spec.max)) return false;
      if (spec.items && spec.items.props) {
        for (var ai = 0; ai < v.length; ai++) { if (!fieldOk(spec.items, v[ai])) return false; }
      }
      return true;
    }
    return false;
  }
  function fieldsOk(fields, obj) {
    for (var k in fields) {
      if (!Object.prototype.hasOwnProperty.call(fields, k)) continue;
      if (obj[k] === undefined) { if (fields[k].req) return false; continue; }
      if (!fieldOk(fields[k], obj[k])) return false;
    }
    return true;
  }
  // Only the fields the table names are copied (an unknown field never leaves the page).
  function pick(fields, obj) {
    var out = {};
    for (var k in fields) {
      if (!Object.prototype.hasOwnProperty.call(fields, k) || obj[k] === undefined) continue;
      var spec = fields[k];
      if (spec.is === 'object' && spec.props) out[k] = pick(spec.props, obj[k]);
      else if (spec.is === 'array' && spec.items && spec.items.props) {
        var arr = [];
        for (var i = 0; i < obj[k].length; i++) arr.push(pick(spec.items.props, obj[k][i]));
        out[k] = arr;
      } else out[k] = obj[k];
    }
    return out;
  }
  // One object against a field table: the lenient mapping (an unknown enum value reads as the named fallback), then
  // every OPTIONAL field that does not fit is dropped (never the whole object), then an array field's elements are
  // sanitized the same way (a bad element is dropped, never the array). Returns the cleaned copy, or null when a
  // REQUIRED field is missing or wrong. Shared by the top-level event and each snapshot element (v1.387.0).
  function sanitize(fields, lenient, d) {
    if (!d || typeof d !== 'object') return null;
    var c = {}; for (var ck in d) c[ck] = d[ck];
    if (lenient) {
      for (var lk in lenient) {
        if (Object.prototype.hasOwnProperty.call(lenient, lk) && typeof c[lk] === 'string' && fields[lk] && fields[lk].enum && fields[lk].enum.indexOf(c[lk]) < 0) c[lk] = lenient[lk];
      }
    }
    for (var ok in fields) {
      if (!Object.prototype.hasOwnProperty.call(fields, ok) || c[ok] === undefined) continue;
      var spec = fields[ok];
      if (spec.is === 'array' && spec.items && spec.items.props && Array.isArray(c[ok]) && (spec.max === undefined || c[ok].length <= spec.max)) {
        var kept = [];
        for (var i = 0; i < c[ok].length; i++) {
          var el = sanitize(spec.items.props, spec.items.lenient, c[ok][i]);
          if (el) kept.push(el);
        }
        c[ok] = kept;
      } else if (!spec.req && !fieldOk(spec, c[ok])) {
        delete c[ok];
      }
    }
    return fieldsOk(fields, c) ? c : null;
  }

  function create(win) {
    var raw = null;
    var caps = [];
    try {
      var h = win && win.FileTubeHost;
      if (h && typeof h === 'object' && h.bridge === 1 && typeof h.post === 'function' && Array.isArray(h.capabilities)) {
        raw = h;
        for (var i = 0; i < h.capabilities.length; i++) {
          if (CAPABILITIES.indexOf(h.capabilities[i]) >= 0 && caps.indexOf(h.capabilities[i]) < 0) caps.push(h.capabilities[i]);
        }
      }
    } catch (_) { raw = null; caps = []; }
    var present = !!raw;

    function warn(why, type) {
      try { if (win.__ftHostDebug === true && win.console) win.console.warn('[host-adapter] dropped ' + type + ': ' + why); } catch (_) { /* dev aid only */ }
    }
    function has(cap) { return present && caps.indexOf(cap) >= 0; }

    function post(type, fields) {
      if (!present) return false;
      try {
        var def = Object.prototype.hasOwnProperty.call(MESSAGES, type) ? MESSAGES[type] : null;
        if (!def) { warn('unknown type', type); return false; }
        if (def.cap && !has(def.cap)) { warn('capability not announced (' + def.cap + ')', type); return false; }
        var f = fields && typeof fields === 'object' ? fields : {};
        if (!fieldsOk(def.fields, f)) { warn('fields do not match the contract', type); return false; }
        // v1.401.0: a field gated by its own capability (video.surface.layer by nativeVideoDock) never leaves the page without it -
        // the whole message is refused, never silently trimmed (a trimmed 'above' would mean 'below' to the host)
        if (def.fieldCaps) {
          for (var fk in def.fieldCaps) {
            if (Object.prototype.hasOwnProperty.call(def.fieldCaps, fk) && f[fk] !== undefined && !has(def.fieldCaps[fk])) { warn('field ' + fk + ' needs capability (' + def.fieldCaps[fk] + ')', type); return false; }
          }
        }
        if (type === 'video.surface' && f.layer === 'above' && f.space !== 'viewport') { warn("layer 'above' needs space 'viewport'", type); return false; } // v1.401.0: the pairing native enforces
        if (type === 'audio.load' && !audioQueueOk(f.queue)) { warn('an Item breaks the src / artworkSrc / radioSeed rules', type); return false; } // v1.398.0 (V4)
        if (type === 'prefs.mirror' && !mirrorValuesOk(f.values)) { warn('a key or value breaks the mirror rules', type); return false; } // v1.413.0
        if (type === 'nav.bar' && !navBarImagesOk(f.items)) { warn('an imageUrl is not a same-origin path', type); return false; } // v1.405.0
        var msg = pick(def.fields, f);
        msg.v = 1;
        msg.type = type;
        raw.post(msg);
        return true;
      } catch (_) { return false; }
    }

    function on(type, fn) {
      var noop = function () {};
      if (!present || typeof fn !== 'function' || !Object.prototype.hasOwnProperty.call(EVENTS, type)) return noop;
      var handler = function (ev) {
        try {
          var d = ev && ev.detail;
          if (!d || typeof d !== 'object' || d.v !== 1 || d.type !== type) return;
          // The lenient mapping, then an OPTIONAL field that does not fit is dropped, never the whole event (a bad
          // `constrained` must not swallow a real `connection` change and leave the page showing a stale value);
          // an array field's bad ELEMENT is dropped, never the array (v1.387.0).
          var clean = sanitize(EVENTS[type].fields, EVENTS[type].lenient, d);
          if (!clean) return;
          fn(pick(EVENTS[type].fields, clean));
        } catch (_) { /* a bad event or a throwing listener never breaks the page */ }
      };
      try { win.addEventListener('filetube-host', handler); } catch (_) { return noop; }
      return function () { try { win.removeEventListener('filetube-host', handler); } catch (_) { /* gone */ } };
    }

    // A home-screen PWA OR the native host: "an installed full-screen app" (D10). Computed per call.
    function standalone() {
      try {
        if (win.navigator && win.navigator.standalone === true) return true;
        if (typeof win.matchMedia === 'function' && win.matchMedia('(display-mode: standalone)').matches) return true;
      } catch (_) { /* no media queries */ }
      return false;
    }
    function appLike() { return present || standalone(); }
    // v1.391.0 (R1/R2): `mediaFetch` is a pure declaration (no messages, no events): "this host build may show the web's
    // server-side downloader UI". No host (every browser, the PWA) shows it as ever; a host shows it only when it announced
    // the capability. The App Store build leaves it out. Deliberately NOT the `downloads` capability (native offline copies).
    function allowsMediaFetch() { return !present || has('mediaFetch'); }

    // The app's identity from the injected host (schema `host.app`): name + version strings, build optional; null when no
    // host or malformed. v1.387.0 (Dean): the avatar menu shows "iOS app <version> (<build>)" inside the app.
    var appInfo = null;
    try {
      var a = raw && raw.app;
      if (a && typeof a === 'object' && typeof a.name === 'string' && a.name && typeof a.version === 'string' && VERSION_RE.test(a.version)) {
        appInfo = { name: a.name, version: a.version, build: typeof a.build === 'string' && /^[A-Za-z0-9._-]{1,32}$/.test(a.build) ? a.build : null };
      }
    } catch (_) { appInfo = null; }
    // v1.413.0: the offline page's mirrored preferences (host.offlinePrefs), only string values of mirrored keys.
    var offlinePrefs = {};
    try {
      var op = raw && raw.offlinePrefs;
      if (op && typeof op === 'object') {
        for (var ok2 in op) { if (Object.prototype.hasOwnProperty.call(op, ok2) && MIRROR_KEYS.indexOf(ok2) >= 0 && typeof op[ok2] === 'string' && op[ok2].length <= MIRROR_MAX_VALUE) offlinePrefs[ok2] = op[ok2]; }
      }
    } catch (_) { offlinePrefs = {}; }
    var host = {
      present: present,
      offlinePrefs: offlinePrefs,
      mirrorKeys: MIRROR_KEYS.slice(),
      bridge: present ? 1 : 0,
      app: appInfo,
      has: has,
      post: post,
      on: on,
      appLike: appLike,
      allowsMediaFetch: allowsMediaFetch,
      sameOriginPath: sameOriginPath, // v1.405.0: the nav.bar imageUrl rule, so common.js leaves out what post() would refuse
    };

    if (present) {
      var version = '';
      try {
        var m = win.document && win.document.querySelector('meta[name="ft-version"]');
        var v = m && m.getAttribute('content');
        if (typeof v === 'string' && VERSION_RE.test(v)) version = v;
      } catch (_) { /* no document */ }
      post('host.hello', { web: { version: version } });
    }
    return host;
  }

  var api = { create: create, MIRROR_KEYS: MIRROR_KEYS, mirrorValuesOk: mirrorValuesOk, MESSAGES: MESSAGES, EVENTS: EVENTS, CAPABILITIES: CAPABILITIES, DOWNLOAD_KINDS: DOWNLOAD_KINDS, DOWNLOAD_ITEM_KINDS: DOWNLOAD_ITEM_KINDS, DOWNLOAD_STATES: DOWNLOAD_STATES, DOWNLOAD_ERRORS: DOWNLOAD_ERRORS, AUDIO_KINDS: AUDIO_KINDS, AUDIO_PROGRESS_ROUTES: AUDIO_PROGRESS_ROUTES, AUDIO_ART_PREFIXES: AUDIO_ART_PREFIXES, audioItemOk: audioItemOk, AUDIO_STATES: AUDIO_STATES, AUDIO_ERRORS: AUDIO_ERRORS, AUDIO_SLEEP_MODES: AUDIO_SLEEP_MODES, AUDIO_QUEUE_MAX: AUDIO_QUEUE_MAX, SURFACE_SPACES: SURFACE_SPACES, SURFACE_FITS: SURFACE_FITS, SURFACE_LAYERS: SURFACE_LAYERS, sameOriginPath: sameOriginPath, NAV_BAR_MAX_ITEMS: NAV_BAR_MAX_ITEMS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root && root.document) {
    root.FileTube = root.FileTube || {};
    if (!root.FileTube.host) root.FileTube.host = create(root);
  }
})(typeof window !== 'undefined' ? window : null);
