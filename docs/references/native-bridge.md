# The native bridge (contract v1)

The contract between FileTube's web UI and a native host (today: the iOS app, `filetube-ios`). Why it exists and the rules
around it: [ios-host.md](ios-host.md). The machine-readable authority is
[native-bridge.v1.schema.json](native-bridge.v1.schema.json); this page explains it. If the two disagree, the schema wins and
this page is fixed.

## Rules

- **Add-only within v1.** A new message type or a new optional field is fine; renaming or removing anything needs v2.
- **Both sides ignore what they do not know.** Unknown message types and unknown fields are ignored, never errors.
- **Fire and forget, web to native.** No web-to-native message waits for a reply; native-to-web news arrives as events.
- **The host releases every capability request** (orientation lock, hidden status bar, battery and network subscriptions) on
  every main-frame navigation commit and when the web view goes away. A page restored from the back-forward cache (`pageshow`
  with `event.persisted`) must re-post every capability request it still holds.
- **Only the configured server.** Native accepts a message only from the main frame whose security origin equals the server
  origin the user configured.

## 1. Discovery (native injects, web reads)

Before any page script runs (a `WKUserScript` at document start, main frame only), the host defines:

```js
window.FileTubeHost = {
  bridge: 1,                       // the contract major version
  app: { name: 'filetube-ios', version: '0.1.0', build: '1' },
  platform: 'ios',                 // informational only; the web never branches on it
  capabilities: ['orientation', 'haptics', 'battery', 'serverSettings', 'statusBar', 'network', 'downloads', 'mediaFetch', 'nativeAudio', 'nativeVideoAudio', 'nativeVideo', 'nativeVideoDock', 'nativeVideoPip', 'nativeTabBar', 'idleDisplay', 'offlineLibrary', 'offlineView', 'serverState'],
  post: function (msg) { window.webkit.messageHandlers.filetube.postMessage(msg); }
};
```

The web reads it once, through `public/js/host-adapter.js`. No `window.FileTubeHost` (every browser, the PWA) = no host: the
adapter's calls are silent no-ops and nothing changes.

**`mediaFetch` (v1.391.0, add-only).** A pure declaration: it has no messages and no events. It means "this host build may show
the web's server-side downloader UI" (the Subscriptions page, the header and bottom-nav Download entries, the watch page's
Subscribe, Pin and Re-pull controls, and the Settings Downloads section). The web shows that UI when there is no host, or when
the host announced `mediaFetch` (`host.allowsMediaFetch()`); with a host that did not announce it, none of it renders and the
web never asks the server's downloader health route. The App Store build leaves it out. It is separate from `downloads`
(native offline copies), which is untouched.

## 2. Web to native messages

Every message is a plain object `{ v: 1, type: '<type>', ... }`.

| type | fields | capability | what native does |
|---|---|---|---|
| `host.hello` | `web: { version }` (the server's FileTube version) | (always) | logs it; may show "server too old" |
| `host.ready` | (none) | (always) | v1.406.0, add-only: sent once per document load when the web's first screen of real content is painted (cards with decoded thumbnails, or the last-known home snapshot), also on a full reload and on an error page; native holds its launch screen (no black, no spinner over black) until it arrives, capped at about 2 s by native, then shows the web view. An older app ignores the unknown type |
| `orientation.lock` | `orientation: 'portrait'` | `orientation` | locks the app to portrait now, whatever the phone's own rotation lock says |
| `orientation.unlock` | (none) | `orientation` | returns to the app's normal rotation |
| `haptics.prepare` | (none) | `haptics` | warms the haptic engine (sent at the start of a wheel gesture) |
| `haptics.tick` | `style: 'detent' \| 'letter' \| 'snap' \| 'press'`, optional `intensity` 0..1 | `haptics` | plays one Core Haptics transient; `press` (v1.409.0) = a click-wheel button press (MENU, play/pause, previous, next, Select), the host plays its firmest click (add-only: an older host drops an unknown style, so it is safe for old apps) |
| `battery.subscribe` | (none) | `battery` | starts sending `battery` events (one immediately) |
| `battery.unsubscribe` | (none) | `battery` | stops them |
| `host.openServerSettings` | (none) | `serverSettings` | shows the native server address screen |
| `statusBar.hide` | (none) | `statusBar` | hides the system status bar now (v1.385.0) |
| `statusBar.show` | (none) | `statusBar` | restores it |
| `network.subscribe` | (none) | `network` | sends one `network` event now, then one per change |
| `network.unsubscribe` | (none) | `network` | stops them |
| `downloads.add` | `kind: 'track' \| 'album' \| 'podcastEpisode' \| 'video' \| 'tvEpisode' \| 'tvSeason'`, `id` (string, 1..512) | `downloads` | makes the item available offline: native fetches `GET /api/offline/manifest` itself with its device token (docs/references/offline-api.md) and downloads every item the manifest lists; nothing else crosses the bridge (v1.387.0) |
| `downloads.remove` | `kind`, `id` (as above) | `downloads` | removes the offline copy; for an `album` or `tvSeason` native removes every member it holds |
| `downloads.subscribe` | (none) | `downloads` | sends one `downloadsSnapshot` now (every item the phone holds or is working on), then one `download` event per change |
| `downloads.unsubscribe` | (none) | `downloads` | stops them |
| `downloads.show` | (none) | `downloads` | opens the native Downloads screen |
| `audio.load` | `queue: [Item]` (at most 2000), `index`, `positionSec`, `autoplay: boolean`, `modes: { autoplay, shuffle, loop: 'off' \| 'one' }`, `rate` 0.5..3, `rev` | `nativeAudio` | replaces its queue with the WHOLE list, loads item `index` at `positionSec` (clip-relative for a clip Item) and plays when `autoplay`; `rev` stamps every snapshot it sends back (v1.397.0) |
| `audio.play`, `audio.pause`, `audio.stop` | (none) | `nativeAudio` | play / pause the current item; stop ends the session (the queue is dropped, the lock screen clears) |
| `audio.seek` | `positionSec` (clip-relative for a clip Item) | `nativeAudio` | seeks the current item |
| `audio.skip` | `to: 'next' \| 'previous'` | `nativeAudio` | the lock-screen step: the next or previous queue item (`previous` inside the first seconds restarts the item, as iOS does) |
| `audio.jump` | `index` | `nativeAudio` | plays queue item `index` from its start (a tap on an up-next row) |
| `audio.setModes` | `modes` (as in `audio.load`) | `nativeAudio` | applies the modes now: `loop: 'one'` repeats the current item (a clip Item: the chapter, D6); `autoplay` off = stop at the end of the queue and ask for no radio |
| `audio.setRate` | `rate` 0.5..3 | `nativeAudio` | the playback speed, kept across items |
| `audio.sleep` | `mode: 'off' \| 'minutes' \| 'endOfItem'`, `minutes` 1..720 (required with `'minutes'`) | `nativeAudio` | arms, re-arms or clears the sleep timer; when it fires native pauses and reports `sleep.mode: 'off'` |
| `audio.subscribe` | (none) | `nativeAudio` | sends one full `audioState` now, then one per real change, plus `audioTick` about once a second while playing |
| `audio.unsubscribe` | (none) | `nativeAudio` | stops them (playback goes on) |
| `video.surface` | `rect: { x, y, w, h }` (CSS px), `space: 'document' \| 'viewport'`, `visible: boolean`, `fit: 'contain' \| 'cover'`, `radius` >= 0, optional `layer: 'below' \| 'above'` (v1.401.0; sent only when `nativeVideoDock` is announced; `'above'` only with `space: 'viewport'`) | `nativeVideo` (+ `nativeVideoDock` for `layer`) | places (or hides) the picture layer where the web's player box is; a new rect only moves the layer, never the player (v1.399.0); `layer: 'above'` moves the picture view above the web view for the docked mini player, touches passing through (v1.401.0) |
| `video.pip` | `action: 'start' \| 'stop'` | `nativeVideoPip` | `start` begins `AVPictureInPictureController` on the native player's layer (a user-initiated start: the web sends it from the button's click); `stop` ends it; a `start` while already in picture-in-picture, or a `stop` while not, is a no-op (v1.404.0) |
| `nav.bar` | `items: [{ id, label, active, imageUrl? }]` (at most 32; `id` 1..64, `label` 1..128, `imageUrl` a same-origin PATH), `visible: boolean` | `nativeTabBar` | draws the icon-only glass tab pill (`UIGlassEffect`) above the web view with the items in this order, the `active` one selected, each `id` mapped to an SF Symbol pair from a table native owns (an unknown id = a generic symbol, never nothing; `imageUrl` = the account photo: native accepts only a value that starts with `/` and a non-`/` character, resolves it against the configured server origin without percent-decoding first, refuses it when the result's origin differs, and fetches it with the web view's own session cookie, never the device token); `label` is the accessibility label and the long-press name; `visible: false` hides it at once (v1.405.0) |
| `display.hold` | `on: boolean` | `idleDisplay` | v1.408.0, add-only: Hold on the Click full player. `true` while Hold keeps the phone awake (stages 1 and 2: Hold on, and up to 5 min with no touch); `false` at stage 3 (let iOS lock), at Hold off and when the full player closes. Native sets `UIApplication.isIdleTimerDisabled` to `on`. Sent only on a change |
| `display.dim` | `on: boolean` | `idleDisplay` | v1.408.0, add-only: Hold's dimmed stage. `true` entering stage 2 (30 s with no touch; it stays `true` in stage 3); `false` on a wake, at Hold off and when the full player closes. Native remembers the brightness and ramps it down, asks for the lowest frame rate it can, and restores the brightness on `false`. Sent only on a change |

## 3. Native to web events

Native calls `window.dispatchEvent(new CustomEvent('filetube-host', { detail }))` with `detail = { v: 1, type, ... }`:

| type | fields | when |
|---|---|---|
| `battery` | `level` 0..1 (or null when unknown), `state: 'unplugged' \| 'charging' \| 'full' \| 'unknown'` | on subscribe, then on every change |
| `network` | `connection: 'wifi' \| 'cellular' \| 'wired' \| 'other' \| 'none'` (required), optional `constrained: boolean` (Low Data Mode), `expensive: boolean` | on subscribe, then on every change |

| `download` | one ITEM: `kind: 'track' \| 'podcastEpisode' \| 'video' \| 'tvEpisode'`, `id`, `state: 'none' \| 'queued' \| 'downloading' \| 'paused' \| 'waitingForWifi' \| 'done' \| 'failed'` (required); optional `progress` 0..1, `bytes`, `totalBytes`, `error: 'network' \| 'storageFull' \| 'revoked' \| 'notOnServer' \| 'notReady' \| 'notPlayable' \| 'other'` (only with `failed`; `notPlayable` = the server's 409 or the app's own AVURLAsset.isPlayable check, terminal), `localSrc` (only with `done`), `parentKind: 'album' \| 'tvSeason'` + `parentId` (only for a member of an album or season add) | after a subscribe, on every change of an item (v1.387.0) |
| `downloadsAddFailed` | `kind` (any `downloads.add` kind), `id` (string, 1..512, the id the web sent), `error` (the `download` error enum), all required | once per `downloads.add` that cannot produce any member (an `album` / `tvSeason`) or cannot start (a single item that never reached a `download` event) (v1.387.1) |
| `downloadsSnapshot` | `items`: an array (at most 10000) of the `download` fields above, one element per item the phone holds or is working on | once, in answer to every `downloads.subscribe` |
| `audioState` | `rev`, `queue: [Item]` (native's whole queue, radio appends included), `index`, `state: 'idle' \| 'loading' \| 'playing' \| 'paused' \| 'ended' \| 'failed'`, `positionSec`, `durationSec` (both clip-relative for a clip Item; 0 while unknown), optional `bufferedSec`, `rate`, `modes`, `sleep: { mode, endsAt? }`, optional `error` (the `audioError` enum, only with `failed`), optional `videoSize: { w, h }` (v1.399.0, a video Item's presentation size once known), optional `pictureReady: boolean` (v1.406.0, add-only: true when the current video Item's `AVPlayerLayer.isReadyForDisplay` is true, false on every item change and teardown; absent = unknown) | on subscribe, then on every real change: a new item, play / pause, a seek, the end of the queue, a mode / rate / sleep change, a failure (v1.397.0) |
| `audioTick` | `rev`, `positionSec`, optional `bufferedSec` | about once a second while playing; never while paused |
| `audioError` | `id` (the Item's id), `error: 'network' \| 'notPlayable' \| 'revoked' \| 'notOnServer' \| 'other'` | once per item native could not play (it then skips to the next item, or ends with `state: 'failed'` on the last) |
| `videoPip` | `active: boolean` | on every picture-in-picture start and stop, whoever caused it (the web's button, automatic picture-in-picture, Apple's own controls), and once at load with `false` (v1.404.0) |
| `navTap` | `id` (string, 1..64) | a tap on a native pill item; nothing else is sent and the selection does not move until the next `nav.bar` says so (v1.405.0) |
| `navBarMetrics` | `height` (CSS px, 0..400: the pill's height plus its gap above the safe area, the safe area excluded) | in reply to each page's FIRST `nav.bar` (the web listens from then; one sent earlier is lost), then on every change (rotation, Dynamic Type) (v1.405.0) |

The connection kind is `connection`, not `type`: the envelope's own `type` is `'network'`. The web reads a connection value it
does not know as `'other'`.

**Downloads (v1.387.0).** `kind` on a `download` event is always a single-item kind: an `album` or `tvSeason` add reports its
MEMBERS, each carrying `parentKind` + `parentId`, and the web rolls the album or season badge up from them.
`state: 'none'` means the item is not on the phone: after a `downloads.remove`, after a server `gone` (404) made native delete
the copy, or after a cancel. A chapter row (`<mediaId>::c<n>`, a chaptered audio file shown as an album in Music) is the WEB's
concern: public/js/offline.js reads and sends the PARENT id (`<mediaId>`) for any chapter row, so native only ever sees and
reports the parent (the manifest's item id). The web treats an unknown `state` as `'none'` and an unknown `error` as `'other'`; a bad optional
field drops that field, not the event; in a snapshot a bad element drops that element, not the snapshot (more than 10000
elements drops the whole event; the app never sends one). The web REPLACES its map with every snapshot; `download` events after
it are deltas. `localSrc` is an opaque string: the web uses it ONLY as an audio or video element `src`, never `fetch` / XHR, never
for artwork or a canvas (a 360 video never uses it: a cross-origin texture would taint the canvas); native serves it with 206 +
Content-Range through its own URL scheme (`filetube-local:` today). If FileTube ever adds a CSP, `media-src` must allow the app's
scheme (tech-debt tracker item 154).

**An add that fails as a whole (v1.387.1).** `downloadsAddFailed { kind, id, error }` tells the web that a `downloads.add` produced
nothing: the server was unreachable, the album or season is gone, the manifest could not be read, or the device was removed.
Native sends it ONCE per failed add, with the `kind` and `id` exactly as the web sent them; a retry is a new add and may fail
again with a new event. It is add-only: older pages ignore the unknown type, an unknown `error` reads as `other`, an unknown
`kind` drops the event. It is not part of `downloadsSnapshot` (a failed add holds nothing on the phone), and native keeps owning
the state. The web shows the reason (a toast once, and on the item's menu or pill) until the next add of it, any `download` event for it (or for a member of
it), a snapshot, or pagehide. A container whose members exist keeps rolling up from them; the failure never hides real progress.

**Native audio (v1.397.0).** With `nativeAudio` announced, the app plays MUSIC (native tracks, library audio shown in Music, and
one chapter of a chaptered file as a `clip` Item) and PODCASTS through its own engine; a video's picture stays on the web player (its
SOUND can move to the engine too since v1.398.0, below). The web sends
intents and renders native's snapshots; its own media element is silenced (no `src`), so two audio stacks never both play. **Item**
`{ kind: 'track' | 'podcastEpisode' | 'video' | 'tvEpisode', id, src, title, artist?, album?, artworkSrc?, durationSec?, clip?: { startSec, endSec }, progress: { route, key }, radioSeed? }`
(the two video kinds only with `nativeVideoAudio`, v1.398.0):
`src` and `artworkSrc` are server-relative paths native resolves against the configured origin and appends its media token to
(`?mt=`, minted from the device token at `POST /api/devices/media-token`, docs/references/offline-api.md section 8); `src` is
EXACTLY the iOS-playable file route of the Item's kind, `/api/offline/file/<kind>/<id>` (never `/track`, which 503s while an ALAC rendition
transcodes, never `/video` or `/tvepisode`; the app checks the prefix against this fixed list), and
`artworkSrc` one of `/albumart/<id>` (track), `/podcastart/<subId>` (podcastEpisode), `/thumbnail/<id>` (video, omitted when it has no
thumbnail) or `/tvthumb/<id>` (tvEpisode). A chapter row (`<id>::c<n>`) is its parent file plus `clip` in FILE
seconds; for it `positionSec`, `durationSec` and `audio.seek` are CLIP-relative, native ends the item at `clip.endSec`, and
`loop: 'one'` loops the clip. `progress` names the ONLINE route native POSTs positions and plays to with the same body the web sends
(`/api/music/progress`, `/api/progress` for library audio and for a video, `/api/podcasts/progress`, `/api/tv/progress` for a TV episode;
`key` is the id the web would save under: a chapter
saves under its parent file id with FILE-absolute seconds); native retries a failed POST once, then drops it. `radioSeed` is the seed
native asks `GET /api/music/radio` with (mirroring music.js fetchAutoplayPicks: ask when 2 or fewer items are left, send `exclude` and
`queued`, ask once more with `widen=1` when a batch kept nothing, drop ids already queued, and append the picks to its queue); only a
`track` carries one (never a podcast, a video or a TV episode). **Snapshots:** the web REPLACES its view with every `audioState` and reads `audioTick` as a position delta; a snapshot
whose `rev` is older than the web's last `audio.load` is dropped. **The server Up-next queue** (`/api/queue`): when it holds entries,
the web flattens them into the Item list it sends; a queue edit while hosted re-sends `audio.load` (rev + 1) at the current index and
position; native stays queue-dumb. **Downloaded items:** an Item carries no `localSrc`. CORRECTED 2026-12-02 (v1.413.0): until then this sentence said native looks its own
catalogue up by `kind` + `id` and plays the local copy; that was never built. The engine's resolver was token-only, so an Item played from the SERVER
page always streams from the server (with a media token), whether or not the phone holds a copy (the web's own `localSrc` path covers the
web element only). What is true since v1.413.0: a session loaded from the OFFLINE page (section 7) resolves every Item to the phone's file by `kind` +
`id`, with no token and no network, and fails an Item that names no downloaded row of this server; the server page's sessions are unchanged. **What stays on the web element** (the web stops native with `audio.stop` first): a video on
screen, the Feed's cards, a book's read-aloud audio, a library item opened on the watch page, and - without `nativeVideoAudio` - a
Listen row (a video played as audio from the watch page: its id is a video's, which the audio file route does not serve; with the
capability it is a `video` Item, below). **An engine that lost its queue** (the app's
audio engine was restarted) reports `audioState { rev: 0, state: 'idle', queue: [] }`; the web accepts that one older-rev snapshot
and re-sends its queue on the next play. **The Up-next queue:** only entries of the playing Item's kind are flattened (the bound
view can list and follow those; with `nativeVideoAudio` the Music view holds `track` and Listen `video` Items together). With no host, or a
host without `nativeAudio` (older app builds, browsers, the PWA), nothing changes at all.

**Video audio (v1.398.0).** A host that announces `nativeVideoAudio` beside `nativeAudio` accepts the two video kinds; without it (a
v0.14.0 build) the web never sends a `video` or `tvEpisode` Item. What the web sends in v1.398.0 is ONE thing: **a Listen row** (a video
played as audio from the watch page) loads into native as a `video` Item like a song - the whole file's iOS-playable rendition
(`/api/offline/file/video/<id>`), its `/thumbnail/<id>` art (only when the video has a thumbnail), progress
`{ route: '/api/progress', key: <video id> }`, never a `radioSeed`; a chaptered video's Listen rows are its file plus `clip` in FILE
seconds, exactly as a chaptered audio file's rows are (one row per chapter, the same clip-relative semantics, saving under the file id).
The Music view holds `track` and Listen `video` Items in one queue (with the Up-next pointer on a Listen row, the flattening hands
it the track entries after it). A web video load while
native plays a Listen Item stops native first (the stand-down rule above), and the watch page re-opening that same video takes it
back to its own element at native's position, playing only if native was playing. **A transcode still building** (the file route
answers 503 + `Retry-After`): native holds the Item in `loading` and retries, honouring `Retry-After` capped at 30 s per wait and 120 s
in total, then sends `audioError { error: 'other' }` (never `network`: that copy says "No connection"). No new intent, no new event,
no new `audioError` value; the web's video player on screen (chapters, scrubbing, subtitles, the skins) is unchanged, and a
backgrounded video keeps the v1.397.0 sidecar with or without the capability.

**Not built: the background handoff (superseded 2026-10-28).** The v1.398.0 plan's first design handed a PLAYING video's sound to the
engine at the moment the web backgrounds it (where the sidecar handoff happens today): the web pauses its element, then posts
`audio.load` with one whole-file Item (`video` or `tvEpisode`, the `/tvthumb/<id>` art and `{ route: '/api/tv/progress' }` for an
episode), and on return reads the newest `audioState` / `audioTick` position, posts `audio.stop` and resumes its element only if
native was playing. The iOS Root's spike on Dean's iPhone 15 Pro showed it cannot work: the page's message reaches the app every
time, but the audio session cannot be activated from an app that has already entered the background (OSStatus 560557684 '!int',
cannot interrupt others), and pre-activating at willResignActive does not help (AVPlayer never leaves waiting / paused); WebKit pauses
the video 50-200 ms after didEnterBackground while the page still reports visible, and `visibilitychange -> hidden` follows 5-15 ms
later. Dean chose a native video SURFACE instead (one native player for sound and picture, drawn where the video sits, the web's
controls on top): the next plan, designed with the iOS Root first. The `tvEpisode` kind, the `/tvthumb` art and the
`/api/tv/progress` route stay in the contract (add-only; the server already serves them to the media token) for that plan; no web
code sends a `tvEpisode` Item today.

**No black before the first frame (v1.406.0, add-only).** While native owns a surface video, the web keeps its hole SHUT and the tapped
thumbnail (an `<img>` cover over the player box) up until the picture is ready: `audioState.pictureReady === true` for the current
item, or, from an app that does not send the field, the first `audioTick` while `state` is `'playing'`. `video.surface` still goes
out with `visible: true` from the claim (native places its layer and draws its first frame under the page), except for the docked
`layer: 'above'` placement, which posts `visible: false` until the picture is ready (the dock shows the thumbnail). Readiness is
latched per load and item; when it turns true the hole opens and the cover drops in the same task, so the box is always covered by
the hole or the cover. Native: post an `audioState` when `pictureReady` flips.

**Native video (v1.399.0; frozen 2026-10-30 as the W1 contract - the surface spike never ran, so the hole, the scroll following, the lock with the layer detached and rotation are the app's first device checks, not facts).**
With `nativeVideo` announced (always beside `nativeAudio` and `nativeVideoAudio`: the engine accepts the
two video kinds), ONE native AVPlayer owns a video's SOUND AND PICTURE on the watch page: a library `video` or a `tvEpisode` loads
through the same `audio.load` (one whole-file Item, no `clip`, no `radioSeed`: `/api/offline/file/video/<id>` with `/thumbnail/<id>`
art and `{ route: '/api/progress' }`, or `/api/offline/file/tvEpisode/<id>` with `/tvthumb/<id>` and `{ route: '/api/tv/progress' }`),
and play, pause, seek, setRate, stop, the subscription's `audioState` and `audioTick` drive it: there are no `video.*` transport
messages. The web's `#media-player` loads NOTHING and becomes the v1.397.0 proxy for the video; `audioState.videoSize` lets it answer
`videoWidth` / `videoHeight` (and fire `loadedmetadata` / `resize`). **The picture** is native's layer, a sibling BELOW the non-opaque
web view; the web paints its page with a transparent HOLE exactly where the picture goes (the player box and every ancestor up to the
root paint nothing there; FileTube's controls, captions, chapter markers and skins paint on top as today) and tells native where
with the ONE new intent, **`video.surface`** `{ rect: { x, y, w, h }, space, visible, fit, radius }` in CSS px, sent on any layout
change of the player box and coalesced to one per animation frame (nothing while nothing moves). **A transform moves the box too (v1.400.1):** the minimize pull, its spring-back and its fly-in move `#player-wrapper` with `style.transform` / a CSS transition, which no observer hears, so while the wrapper carries `is-minimize-drag`, `is-minimize-snap` or `is-minimize-settle` (and only then) the web measures and posts every animation frame (still at most one per frame, still only on a change) and ends with one exact measure; during that motion the hole opens on the intersection of this and the previously posted rect. The contract is unchanged: only the cadence in those three states. (v1.399.0 relied on a 1 s backstop for a transform; that was the pull's lag.) `space: 'document'` is the in-page
player (the page scrolls; native follows `scrollView.contentOffset` itself, so no message is sent per scroll frame; unverified
on a device until the app build - if it lags, the fix is a re-root-cause, never a message per scroll frame patched in); `space: 'viewport'` is a fixed placement, CSS fullscreen (`#player-wrapper.css-fullscreen`,
the web's own full screen with its bar and captions over the picture; `webkitEnterFullscreen` is never called: there is no media in
the element). **The docked mini player shows no picture without `nativeVideoDock`**: the page keeps scrolling under it, so the web sends `visible: false`
while docked, the sound continues, the dock shows the video's thumbnail, and the picture returns on expand (ruled 2026-10-28; with
`nativeVideoDock` the docked picture is live above the web view, the Live dock picture block below). `fit`
is the element's `object-fit`. `radius` is a hint: the web clips its hole to the box's rounded TOP corners itself (the bottom
corners are square, the control bar sits below the picture), so native may round its layer to match, a square layer is equally
correct, and native never rounds the bottom corners. **Native clamps a page-supplied rect:** non-finite values and `w` or `h` <= 0
are rejected; `x`, `y`, `w`, `h` are clamped to the web view (document space by `scrollView.contentSize`, viewport space by
`bounds`) and the area is capped at the web view's; `space` must be one of the two values; the layer can never draw over native UI
or web content, only show through the hole; `visible: false` hides it. **Backgrounding is native's business:** native detaches the
player from its layer so the sound continues (lock screen and AirPods controls like music) and reattaches it on foreground; the web's
background-audio path (the sidecar) is inert for a native video load and nothing is sent at hidden. **Progress:** native posts
`/api/progress` or `/api/tv/progress` as for a Listen row; the web saves nothing for a proxied video (never twice) and still counts
the view at open. **What stays on the web element** (a load of any of these stops native first, the v1.397.0 rule): a 360 / VR video,
the Feed's cards, hover previews (`/preview/:id`), read-aloud, and anything that is not a library `video` or a `tvEpisode`. **The
surface is released** like the other held capabilities (section 6): on every main-frame navigation commit the host hides the layer
(the sound plays on) and the next page sends a new `video.surface` when it shows the item; a persisted `pageshow` re-sends it.
Browsers, the PWA, desktop and app builds without `nativeVideo`: byte-identical.

**Live dock picture (v1.401.0; add-only, plan docs/exec-plans/completed/2026-11-01-live-dock-picture.md).** With **`nativeVideoDock`** announced (only
ever beside `nativeVideo`), the docked mini player keeps the LIVE picture instead of the thumbnail. Why a new placement: native's layer
sits BELOW the web view and the page keeps scrolling UNDER the fixed mini player, so a hole cannot hide the page's text from a docked
picture (v1.400.1 measured it mid-drag). So `video.surface` gains one optional field, **`layer: 'below' | 'above'`** (absent = `'below'`,
today's meaning). The web sends `layer` ONLY when `nativeVideoDock` is announced (host-adapter.js refuses a message carrying it without the
capability, so a v0.16 app never receives an unknown field), and `'above'` only with `space: 'viewport'` (native rejects `'above'` with
`'document'`). **Native with `layer: 'above'`:** the picture view moves ABOVE the web view at the rect (viewport space, CSS px, the same
clamps), its view has `isUserInteractionEnabled = false` so every touch reaches the web (tap to expand, play/pause, the X), all four corners
are rounded by `radius` (the dock clips its whole box), and every frame or layer change is applied with implicit animations disabled
(`CATransaction.setDisableActions(true)`; the v1.400.1 recording showed a one-frame clipped strip on each snap). A switch `'below'` <->
`'above'` keeps the AVPlayer and never re-buffers. **What the web sends while docked** (public/js/native-audio.js): `visible: true`,
`space: 'viewport'`, `layer: 'above'`, the rect of the dock's PICTURE (the `#media-player` box; the bar and the caption strip sit below it),
`radius` = the dock's own corner radius; the picture follows the fly-in per frame (the v1.400.1 cadence) and the web keeps its hole open
for two frames across a switch (going back to `'below'` on expand it opens the hole FIRST and posts on the next frame). **Covered =
thumbnail:** while a sheet, menu, dialog, popover or toast overlaps the dock's picture the web posts `visible: false` (the dock shows the
thumbnail, the sound never stops) and `visible: true` again the moment it is clear. Everything else in this section and section 6 is
unchanged: `visible: false` still hides the layer, and the host still hides it on every main-frame navigation commit. Safari, the PWA,
desktop and app builds without `nativeVideoDock` (the v0.16 app): byte-identical to v1.400.1 - the dock shows the thumbnail and no `layer`
field is ever sent.

**Picture-in-picture (v1.404.0; add-only, plan docs/exec-plans/completed/2026-11-05-ios-pip.md).** Under a native surface the web's `<video>` has no
`src`, so the standard `requestPictureInPicture()` can only be refused: PiP has to be native. With **`nativeVideoPip`** announced (only ever
beside `nativeVideo`) the settings menu's picture-in-picture row posts **`video.pip { action }`**, only while native owns the current video, and
its pressed state and label come ONLY from **`videoPip { active }`**. **Automatic PiP:** native sets
`canStartPictureInPictureAutomaticallyFromInline = true` while its owned video is PLAYING and `false` while paused, ended or idle; it holds while the
surface is docked or hidden (`visible: false`), so a video playing in the mini player also floats when the user leaves the app. **While PiP is active**
the web posts `visible: false` (the player box shows the thumbnail and "Playing in picture-in-picture") and `visible: true` again on
`active: false`. So `visible: false` hides the in-page layer but must never end PiP or take the player away from PiP's layer, and the v1.399.0 rule that
native detaches the player from its layer on backgrounding does not apply while PiP is active or about to start automatically. PiP's own controls act on
native's player; the web learns the state through the existing `audioState` and `audioTick`, unchanged. PiP's "return to app" ends PiP and the picture
returns to the web's last `video.surface` RECT (that message says `visible: false`: the layer shows when the web answers `active: false` with `visible: true`). PiP survives SPA navigation and the dock. **Native ends PiP** on a main-frame
navigation commit (section 6), on `audio.stop` and on every `audio.load` (the same Item re-sent included), and sends `active: false`. **The web does not wait for
that event at those points:** `audio.stop`, every `audio.load` and native's "I lost my queue" snapshot clear its pressed state and thumbnail, and so does a persisted `pageshow`. So on a new video the web's `visible: true` goes out just BEFORE the `audio.load` and can land while PiP is still up: it only unhides the layer. A `video.pip` nobody answers in 3 s is a toast on the web, for `start` and `stop` alike. **The one signal in the
page:** `public/js/native-audio.js` answers `webkitPresentationMode` on the proxied element (`'picture-in-picture'` or `'inline'`) and fires
`webkitpresentationmodechanged`, the shape WebKit's own PiP has, so every existing reader and listener follows it with no second predicate. **A host without
`nativeVideoPip`** (app v0.16, v0.17): the row is hidden while native owns a video and `video.pip` is never sent. A video on the web element in the app (the Feed,
previews, 360) uses the browser's own PiP if WebKit allows it, else the row is hidden. Safari, the PWA and desktop never send it.

**Glass tab pill (v1.405.0, `nativeTabBar`).** On the Modern look at phone width the web's bottom bar is a floating pill; a host
that announces `nativeTabBar` draws that pill natively (Liquid Glass) as a view ABOVE the web view, touches outside it passing through.
The web stays the source of truth: `public/js/common.js` builds `nav.bar` from the live `#bottom-nav` (the items the customizer
resolver left visible, in its order: the same items, order, active item and injected items - Download, Subs, You - the web bar shows)
and sends it coalesced, only when it changes, after the announce, every customization, every navigation, every visibility change and
a back-forward-cache restore. **`visible` is ONE predicate, `nativeTabBarVisible()`**: true only on the Modern look, at the phone
breakpoint in portrait, with nothing open that covers the bar today. The covering surfaces are enumerated from the stylesheets (every
`position: fixed` family above `--z-nav`, classified by `test/unit/native-tab-bar.test.js`, which fails a new family until it is
classified): an open ui.js sheet, dialog, menu or popover (`.ui-scrim` / `.ui-sheet` `is-open`), faux fullscreen
(`body.ft-css-fullscreen`), native fullscreen, the expanded audio player, the speed sheet, the watch-history calendar, the reader's
now-playing bar, the phone music skin (`.mms-full`), and the on-screen keyboard (a focused text field). While native draws (announced
and `visible`), the web pill is `[hidden]` but stays in the DOM: it is the item source and the `navTap` target (`.click()` on the live
`[data-nav=id]` element, so links go through the SPA router and Playlists opens its sheet; a hidden or missing id is ignored). The
offset follows the renderer: the web pill's CSS defines `--mobile-bottom-nav-h` (pill + gap + safe area); while native owns the page it is
`navBarMetrics.height` + the safe area (the web writes only `--native-tab-bar-h`, CSS derives the var), so the content's last row,
the docked mini player and the reader clear the pill with either renderer (the reader sizes itself in JS, so common.js tells it
on a `ft-bottom-nav-reserve` window event whenever native takes the page over or lets go, or its height changes). The offset
follows native's OWNERSHIP of the page (announced, metrics in, Modern phone portrait), not `visible`: while a sheet, a menu or
the keyboard covers the pill, native's reserve stands, so nothing re-flows under them. Native sends `navBarMetrics` in reply
to each page's first `nav.bar` - the web listens from its boot, after the announce, so a metric sent earlier would be lost - and
then on every change. **Without `nativeTabBar`** (Safari, the PWA, an app build
without it) no `nav.bar` is ever sent and the web pill shows.

## 4. Server side: `/api/host-info`

A public `GET /api/host-info` (no login) answers
`{ "app": "filetube", "version": "<FileTube version>", "bridge": { "min": 1, "max": 1 } }`. The app calls it to check a typed
address is a FileTube server and whether the bridge versions overlap, before loading the web UI.

## 5. Who owns what (spin one)

| Capability | State owner | Notes |
|---|---|---|
| orientation | web decides when, native enforces | the web's own upright drawing stays as the browser fallback |
| haptics | web decides when (each detent / letter / snap / button press), native plays | in the app the web's switch-tracking haptic trick is turned off |
| battery | native | the web only displays it |
| serverSettings | native | the web shows the entry point only when announced |
| statusBar | web decides when (Pocket shown or not), native enforces | Sideways does not block it (a sideways Pocket is still immersive) |
| network | native | the web only displays it |
| downloads | native owns the files and the state; the web asks and displays | public/js/offline.js holds the ONE subscription per page and the `{kind:id -> state}` map (v1.387.0) |
| nativeAudio | native owns playback (the engine, the audio session, the lock screen, the queue it was sent, radio appends, progress posts); the web sends intents and renders snapshots | public/js/native-audio.js holds the ONE subscription per page, builds the Items and drives the shared media element as a proxy of native's state (v1.397.0) |
| nativeVideo | native owns the video's playback AND its picture layer (sound, picture, the audio session, the lock screen, backgrounding, progress posts); the web owns WHERE the picture goes (the hole it paints and the `video.surface` rect), the controls, captions and skins on top | public/js/native-audio.js claims a watch-page video at the player's choke point, proxies the element (videoWidth / videoHeight from `audioState.videoSize`) and sends the ONE coalesced `video.surface` per layout change; the docked mini player sends `visible: false` without `nativeVideoDock` (v1.399.0; with it the dock is live, next row) |
| nativeVideoDock | native owns the picture view's side of the web view (`layer`), the touch passthrough and the rounded corners; the web decides WHEN the docked picture is live (`layer: 'above'`, `visible` false while a web surface covers the dock) | public/js/native-audio.js sends `layer` only under this capability; the dock's bar, X and caption strip stay web (v1.401.0) |
| nativeVideoPip | native owns picture-in-picture (the controller, automatic start, its own controls, ending it); the web asks with the button and displays what `videoPip` says | public/js/native-audio.js sends `video.pip` only while it owns the video and answers the proxy's `webkitPresentationMode` from `videoPip` (v1.404.0) |
| nativeTabBar | the web owns WHAT the pill holds and WHEN it shows (items, order, active, `visible`) and what a tap does; native owns the drawing (Liquid Glass, SF Symbols, the long-press name, accessibility) and the metrics | public/js/common.js sends the ONE coalesced `nav.bar`, clicks the live item on `navTap` and derives the offset from `navBarMetrics` (v1.405.0) |
| nativeVideoAudio | a pure widening of nativeAudio: the engine also accepts a video or a TV episode as SOUND; in v1.398.0 the web sends only a Listen row (a video played as audio from the watch page) | a Listen row is proxied like a track; the background handoff of a playing video was NOT built (the spike failed; a native video surface is the next plan) (v1.398.0) |
| idleDisplay | the web owns Hold and its stage clock (skin-surface.js: 30 s to the dim, 5 min to letting the phone lock, a touch wakes); native owns the idle timer, the brightness and the frame rate, and never times anything | a host with `idleDisplay` really keeps the phone awake and really dims it; without it the web's Screen Wake Lock and dim layer do what they can (v1.408.0) |

| offlineLibrary | native owns the library, the files and the page it serves; the OFFLINE page asks (`library.subscribe`) and displays | public/js/offline-data.js (v1.413.0). Announced ONLY by the offline web view |
| offlineView | native owns the setting and the mirrored values (per server, on the phone); the SERVER page decides what to mirror | public/js/prefs-sync.js (v1.413.0). Announced ONLY by the server web view while the app's "Offline view (beta)" setting is on |
| serverState | native owns the truth of whether the configured server itself answers; the OFFLINE page only displays it (the back-online banner) | public/js/offline-view.js (x-revision 4). Announced ONLY by the offline web view |

## 6. Release of held capabilities

Like `orientation` and `battery`, `statusBar` (hidden), `network` (subscribed), `downloads` (subscribed) and the `nativeAudio`
SUBSCRIPTION (never the playback: audio keeps playing across a navigation; the next page re-subscribes, and a fresh MUSIC page adopts
the snapshot - its queue becomes native's and the dock shows the playing item; the Podcasts page and every other shell only
re-subscribe) are released by the host on every main-frame navigation commit and when the web view goes away. A page restored from the back-forward cache runs no
scripts, so on a persisted `pageshow` the web re-sends whatever it currently wants (orientation lock, battery and network
subscriptions, status bar hidden, the downloads subscription - whose answer, a fresh `downloadsSnapshot`, replaces the web's map - and the
audio subscription, whose answer, a fresh `audioState`, replaces the web's view);
on `pagehide` it releases them all (idempotent for the host). The downloads subscription is owned by public/js/offline.js, which
binds its OWN `pagehide` / `pageshow` pair (skin-surface.js's re-assert covers only the registries a Pocket owner claims). The `nativeVideo`
SURFACE (v1.399.0) is released the same way: the host hides the picture layer on every main-frame navigation commit and when the
web view goes away (the sound plays on, as for `nativeAudio`), and the page that next shows the item sends a fresh `video.surface`
(a persisted `pageshow` re-sends the current one). The same release covers a `layer: 'above'` surface (v1.401.0): the host hides the
picture view on the navigation commit whichever side of the web view it is on, and the next page's `video.surface` places it again. Picture-in-picture (v1.404.0) ends with them: the host ends PiP on the navigation commit and when
the web view goes away, and the next page's `{ active: false }` at load says so; a page restored from the back-forward cache clears its own pressed state on a persisted `pageshow`. The native tab pill (v1.405.0)
hides on the navigation commit and when the web view goes away, and stays hidden until the next page's first `nav.bar`; a page
restored from the back-forward cache re-sends its current `nav.bar` on a persisted `pageshow`. Hold's `idleDisplay` (v1.408.0) is released the
same way: on every main-frame navigation commit, when the web view goes away, and on `willResignActive` / `didEnterBackground`, the
host turns the idle timer back on and restores the brightness it remembered, and on `didBecomeActive` re-applies the last
`display.hold` / `display.dim` it was sent; the web posts both false on `pagehide`, re-sends what Hold still wants on a persisted
`pageshow`, and re-sends both after a hide when the page shows again (the engine's registry, beside the status bar's).

## 7. The offline host (v1.413.0, contract v1, add-only; schema `x-revision` 2; section 7.1 is x-revision 3)

The iOS app can run a SECOND web view that shows the offline page this server publishes (`public/offline-view.html`, saved by the app from
[offline-api.md](offline-api.md) section 9 and served from its own scheme, `filetube-offline://app`) while the server is unreachable. It is behind the
app's "Offline view (beta)" setting, off by default. Two web views means two hosts, each locked to its own origin with its own message table; the
schema marks every type with `x-hosts` (`"server"`, `"offline"`, or both), and a type with no annotation is server-only.

| | Server host | Offline host |
|---|---|---|
| Origin it accepts messages from (main frame only) | the configured server | `filetube-offline://app` |
| Capabilities it announces | the usual set, plus `offlineView` while the setting is on | `network`, `battery`, `nativeAudio`, `offlineLibrary`, `serverState` |
| Types the web may send | every type EXCEPT `library.*` and `offline.goOnline` | `host.hello`, `host.ready`, `orientation.*`, `statusBar.*`, `haptics.*`, `display.*`, `battery.*`, `network.*`, `library.subscribe` / `unsubscribe`, `audio.*`, `downloads.remove`, `offline.goOnline` |
| Dropped and logged | `library.*`, `offline.goOnline` | everything else: `downloads.add` / `subscribe` / `unsubscribe` / `show`, `host.openServerSettings`, `nav.bar`, `prefs.mirror`, and every future type (x-revision 3 moved `video.surface` and `video.pip` to the offline table, 7.1) unless the schema marks it `offline` |

New types: `library.subscribe` / `library.unsubscribe` (offline), `offline.goOnline` (offline: "Try the server again"; native retries the server and swaps back
to the server web view when it answers), `prefs.mirror { values }` (server, with `offlineView`), and the event `librarySnapshot { data: 1, items, storage }`
(offline). `librarySnapshot` carries every DONE music and podcast row of this server (videos are not in the offline view): one on subscribe and a fresh full
one after every catalogue change (at most one per second, one per 5 s when only positions changed); the web REPLACES its view with each; a bad row is
dropped, never the snapshot, and `data` other than 1 drops it. A row's `src` and `artworkSrc` are same-origin paths (`/media/<kind>/<stem>`,
`/art/<kind>/<stem>`); the page uses them only as media and image sources. `prefs.mirror` carries the look and player preferences (`ft-era`, `ft-mode`,
`ft-modern-mode`, `ft-icons`, `ft-music-skin`, `ft-music-shuffle`, `ft-star-ratings`; at most 32 keys, each value at most 4096 characters; a bad key or value
drops the whole message); native keeps them per server on the phone and hands them to the offline page as `host.offlinePrefs` at document start. A skin or setting changed
on the offline page stays on the phone; the next mirror from the server page wins again (Dean's ruling 3: no new write path).

Native-side rules that do not trust the page: `audio.load` from the offline host plays only DONE rows of this server by `kind` + `id`, from the local file
(an Item with no row fails as `other`), never the network, never a media token, no radio; progress goes to the row and the app's offline progress
queue (synced with the server's newer-wins rule, offline-api.md section 5), with no play counts; `downloads.remove` removes only rows of this server, one
message per item or container. The offline web view navigates nowhere but `filetube-offline://app`, and `connect-src 'none'` makes "the offline page never calls
`/api`" structural. The server web view cancels `filetube-offline` in every frame.

### 7.1 The offline host, full (schema `x-revision` 3, add-only; plan 2026-12-03-offline-view-full E4, E5)

The offline page now runs FileTube's own watch player for downloaded videos and TV episodes, so the offline table gains exactly these entries and nothing else:

| Type | Change |
|---|---|
| `video.surface` (web to native) | `x-hosts` `["server"]` to `["server","offline"]` |
| `video.pip` (web to native) | `x-hosts` `["server"]` to `["server","offline"]` |
| `videoPip` (native to web) | `x-hosts` `["server"]` to `["server","offline"]` |
| `libraryRow` | new optional `season`, `episode` (numbers >= 0), `showId` (string, 1..512: the podcast subscription id or the TV show id from the manifest's `showId`; a podcast row has no `parentId` and a TV row's is a season id), `chapters` (`[{ title, startSec }]`, at most 500), `mime` (string, 1..128); `discNumber` is now emitted |
| `librarySnapshot` | video and tvEpisode rows are included (a Phase 1 page ignores the new kinds and fields); `data` stays 1 |
| `prefs.mirror` key list | adds `ft-sticker`, `ft-rate`, `ft-tray-mode`, `ft-pocket-sideways`, `ft-wheel-config`, `ft-pocket-lighting` (13 keys; the 32 key and 4096 character caps are unchanged) |

No new message type. The offline descriptor now announces `nativeVideoAudio`, `nativeVideo`, `nativeVideoDock`, `nativeVideoPip` (where supported), `orientation`,
`statusBar` and `haptics`; `idleDisplay` stays unannounced. `downloads.*` except `remove`, `nav.bar`, `host.openServerSettings` and `prefs.mirror` stay server-only
(the offline page keeps the web bottom bar, Home only, because `nav.bar` is not offered). The Pocket keys are per device and are not synced to the server;
`prefs-sync.js` mirrors a changed write or removal of one to the phone like the seven look keys.

Native-side restrictions (field level, so the offline page drives only the phone's own rows): `video.surface` from the offline host is applied only while the
engine holds an OFFLINE session whose current item is a `done` video or tvEpisode row of this origin, otherwise it is dropped and logged; fields are validated
exactly as on the server host, and `layer: "above"` needs `space: "viewport"` and the announced `nativeVideoDock`. `video.pip` `start` has the same
condition and `stop` is always allowed. `videoPip` goes only to the host that owns the picture (one owner at a time; closing the offline view ends picture in
picture). `audio.load` keeps its catalogue-only resolver. Artwork: the page keeps its usual same-origin art paths; the app answers `/thumbnail/:id`,
`/albumart/:id`, `/tvthumb/:id`, `/podcastart/:subId` and `/tvposter/:showId` itself on `filetube-offline://app` (offline-api.md section 9), so no bridge type
carries art.

### 7.2 Server reachability (schema `x-revision` 4, add-only; plan 2026-12-03-offline-reachability R2)

New capability `serverState` and new event `serverState { reachable: boolean }`, both OFFLINE host only (`x-hosts: ["offline"]`). `reachable: true` means the
configured server itself answered (its web view committed a page, or `/api/host-info` succeeded); `false` means that is lost. It is never sent from a path change
alone: a `network` event says a path exists (Wi-Fi, cellular, a tunnel), not that the server is there. When the host announces `serverState`, the offline page shows
its "back online" banner ONLY on `serverState { reachable: true }` and hides it on `false`; `network` events no longer show it. A host that does not announce it (an
older app) keeps the `network` behaviour, except that `connection` `none` and `other` both count as offline (only `wifi`, `cellular` and `wired` count as online).
