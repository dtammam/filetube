---
plan: offline-view
harness: v2 · full (moves the bridge trust boundary)
branch: plan/offline-view
anchor: spec
status: Shipped v1.413.0
next: the review gate on both Phase 1 branches (FileTube v1.413.0, iOS v0.21.0), then Dean's device checks (docs/DEVICE-CHECKS.md), then Phase 2
design: Rulings approved by Dean 2026-12-02 (AskUserQuestion): see Dean's rulings
gate: pending
builder: Sonnet subagents under the FileTube Root
---

# Offline that looks like FileTube (a cached web view)

Dean, 2026-12-02: the offline experience becomes FileTube itself. A new lean FileTube "Offline" page (web code owned by
this repo) that the iOS app saves from the user's own server whenever it is online and serves locally when it is not, so
it always matches the server's version. Day-one scope: (1) the downloads library grouped like FileTube (music by album,
shows, videos) with artwork; (2) FileTube's own player with resume and lock-screen controls; (3) Pocket and the chosen
skin; (4) manage downloads (delete, storage used). Spike first.

This plan supersedes the ROADMAP entry's "B: the app bundles FileTube's web pages" (a copy shipped in the app binary) with
a copy fetched from the server at run time. It amends ios-host.md "Offline is native-only" (a dated addendum, D9). It is a
design: no product code lands from it until Dean answers the open questions and the spike passes.

## Research (what exists, read 2026-12-02)

FileTube (this repo):
- No fetch service worker, by lock: `public/filetube-worker.js` is push-only and `test/unit/v1264-service-worker.test.js`
  fails on a `fetch` listener or cache storage (a fetch handler sees every media byte-range request, WebKit 184447, and iOS
  suspends the worker in the background). ios-host.md adds the second reason: WKWebView allows service workers only for at
  most 10 domains fixed at build time. This design never needs one: the page is served by the app, not by a worker.
- `public/js/host-adapter.js`: the one door to the host, mirrors the schema, validates every event. `public/js/offline.js`:
  the `downloads` capability, one subscription per page, `localSrc` used only as a media `src`.
- `public/js/player.js` (11,591 lines, 689 KB): `resolveOfflineLocalSrc` (line 1199) picks the phone's copy for an online
  load; `setupForMedia` (line 10530) uses it. 27 `/api` call sites: `/api/settings`, `/api/progress/<id>` reads,
  `/api/queue`, `/api/subtitles/<id>`, `/api/videos/<id>` status polls, `/api/auth/me`. With `nativeAudio` the web's own
  saves and stand-downs already route through `nativeActive()`.
- `public/js/native-audio.js`: builds Items, owns the one `audio.subscribe`, drives the silenced element as a proxy.
- `public/js/skin-surface.js` (302 KB, Pocket): 7 `/api` sites, and most are already injectable: `cfg.fetchItem` (default
  `GET /api/videos/:id`), like / watched / delete requests, `/api/config`, `/api/subscriptions/status`, `/api/me/sticker`.
  Pocket's own keys (sideways, sticker, rate, tray) are in `localStorage`.
- `public/js/music.js` (6,296 lines): 59 `/api` sites (browse, stations, radio, plays, resume, queue). Not reusable offline
  as a whole; its skins live in `music-skins.js` and draw from data handed to them.
- Preferences: `public/js/prefs-sync.js` mirrors 26 synced `localStorage` keys (`ft-era`, `ft-mode`, `ft-music-skin`, ...)
  to the server; `localStorage` is the read path.
- Static JS and CSS sit behind the login gate (`lib/auth/gate.js` ALLOW_EXACT lists only the login-page files).
- Size: a plausible offline set (player, skin-surface, native-audio, host-adapter, music-skins, ipod-brick, wheel-config,
  pocket-lighting, icons, the three CSS files) is 2.3 MB raw, about 0.6 MB gzipped; `common.js` alone is another 1.08 MB.

filetube-ios (read only):
- `WebHost` builds one `WKWebView` for the configured server; every configuration property, including the
  `filetube-local` scheme handler, is set before the view exists. `HostPolicy.acceptsMessage` = main frame AND origin
  equals the configured server's.
- `LocalMediaSchemeHandler`: `filetube-local://<kind>/<sha256 stem>`, only `done` rows, 206 ranges from a FileHandle.
  The kind is the URL's HOST, so each kind is its own origin (fine for a media `src` on the server page, wrong for a page).
- `OfflineStore` / `CatalogueItem`: `catalogue.json` carries title, subtitle, album, track and disc order, season,
  episode, duration, chapters, subtitles, artwork path, parent container, origin (D11), state, the resume `position`.
  `OfflineLibrary` already groups by album, show and season. `ArtworkStore` keeps artwork beside each file (native only).
- `OfflinePlayer` (the Downloads screen's AVPlayer) writes positions to the row and `ProgressQueue` atomically; `ProgressSync`
  sends them in the foreground (newer moment wins on the server).
- `NativeAudioService` / `NativeAudioHost`: the engine's resolver is `tokens.url(forPath: item.src)`, always the SERVER
  with a media token. **Finding:** native-bridge.md says "Downloaded items: native looks its own catalogue up by kind + id and
  plays the local copy", but no code in the engine path reads the catalogue (no match for a catalogue lookup in
  NativeAudio*.swift or MediaTokenProvider.swift). Either that sentence is unbuilt or the lookup lives somewhere I did not
  find; the spike must settle it, because this design depends on a local-first resolver (D5).
- `AudioReporter` posts positions to the online routes, retries once, then drops: offline, every position the engine
  produces is lost today. This design must route them into `ProgressQueue` (D5).
- iOS ARCHITECTURE.md invariants this design touches: the bridge origin lock, "No web code is bundled", "Web view
  configuration is set before the web view is created", the `filetube-local` serving rule, "the native player and the web
  player never play together".

## Design

### D1. The offline bundle: what the server publishes

A new page, `public/offline.html`, plus one new module, `public/js/offline-view.js` (the library list, the storage page and
the glue to the player and Pocket). The bundle is that page and the exact files it loads, listed in one file the server
owns: `lib/offline/bundle-files.js` (an explicit list, never a glob, so a new file never rides in by accident).

Routes (device token only, `Authorization: Bearer ftd_...`, like the manifest; a cookie session and a media token are
refused; offline-api.md gains section 9):

- `GET /api/offline/bundle` returns the bundle manifest, `Cache-Control: no-store`, `ETag` = the bundle id:

  ```json
  { "bundle": 1, "id": "<sha256 of the sorted path:sha256 lines>", "version": "<FileTube version>",
    "bridge": { "min": 1, "max": 1 }, "data": 1, "entry": "offline.html",
    "files": [ { "path": "js/player.js", "sha256": "<hex>", "bytes": 689454, "mime": "text/javascript" } ],
    "totalBytes": 0 }
  ```

  `data` is the version of the library data the page reads (D3). Paths are relative, `[a-z0-9._/-]` only, no `..`, no
  leading `/`; the app refuses a manifest that breaks this, has more than 64 files, or exceeds the hard cap.
- `GET /api/offline/bundle/file/<sha256>` returns one file by its hash, `Cache-Control: private, max-age=31536000,
  immutable`. Content-addressed, so an unchanged file is never fetched twice across versions.

The server builds the manifest once at startup from the list (hashing a few MB takes milliseconds) and keeps it in memory.

Size budget: target 3 MB raw, hard cap 8 MB raw, enforced by a unit test over `bundle-files.js` (the test prints the total
so growth is visible in every PR). The spike measures the real set; if `player.js` cannot load without `common.js` (1.08
MB), that is still inside the cap, but the split in D6 is the better fix. Fonts ride in; the 1.3 MB `assets/` folder does
not (artwork comes from the phone, D2).

### D2. How the app caches and serves it

**When the app refreshes.** After every successful main-frame load of the server page (it already reads
`/api/host-info` before loading), native compares the server's `version` with the cached bundle's. If they differ, or no
bundle is cached, or the last check is older than 24 hours, it fetches `GET /api/offline/bundle` in the background (a
foreground URLSession task, no cookies, no URL cache, redirects refused, like every device-token request). Same `id` =
nothing to do. A missing device token (the phone was never paired for offline) = no bundle; pairing already happens on the
first `downloads.add`, and offline is pointless without a download.

**Atomic swap.** Files land in `Application Support/Offline/web/<origin stem>/staging/`; each is hashed as it is written
and must equal the manifest's `sha256` and `bytes`. Only when every file verifies: write the manifest beside them, rename
`staging` to `<bundle id>` (one directory rename on one volume is atomic), then atomically replace `current.json` (the
pointer: `{ id, version, fetchedAt }`). The previous bundle stays as N-1 until the next successful swap, then is deleted.
A failure at any step deletes `staging` and keeps the current bundle. The folder is excluded from backup, file protection
`completeUntilFirstUserAuthentication` like the catalogue.

**Keyed by server origin.** One bundle per configured origin (the same origin stem the D11 catalogue uses). A bundle from
server A never renders server B's rows.

**When the cache is missing or older than the catalogue.**
- No bundle for this origin, or its `bridge` range excludes the app's, or its verification fails at load: the app opens the
  native Downloads screen exactly as today. The native screen stays as the fallback forever (open question 4).
- A bundle older than the catalogue (rows downloaded by a newer server): the data is add-only (D3), so an older page shows
  every row it understands and ignores fields it does not know. `data` in the manifest lets native refuse a bundle whose
  data version it no longer speaks (fallback above).
- A bundle newer than the app (a server update before an app update): the `bridge.min` check refuses it, fallback above.

**Serving: a second scheme in a second web view.** A new handler, `OfflineViewSchemeHandler`, for the scheme
`filetube-offline` with one fixed host, `app`. The whole offline experience is one origin, `filetube-offline://app`:

| URL | Serves |
|---|---|
| `filetube-offline://app/` and `/<path>` | a file listed in the CURRENT bundle manifest, by exact path, with the manifest's mime; anything else 404 |
| `/media/<kind>/<stem>` | a `done` catalogue row of this origin, 206 + Content-Range (the `filetube-local` code, shared) |
| `/art/<kind>/<stem>` | that row's artwork file (ArtworkStore's file), `image/*` |

It runs in a NEW web view (`OfflineWebHost`), not the server's:
- The server web view never registers `filetube-offline`, and the offline web view never registers `filetube-local` or
  loads a server URL. So the live server page cannot frame, fetch or navigate to the offline page, and the offline page
  cannot reach the server.
- Page, media and artwork share one origin: no CORS at all, a canvas is never tainted (artwork in a skin's canvas works),
  and `localStorage` belongs to `filetube-offline://app` alone.
- Why not extend `filetube-local`: its kind-as-host URLs make every kind a separate origin, and it is registered on the
  server's web view, so the server page could load the offline page as a frame. Keeping the two schemes in two web views is
  the isolation, not a policy check that could be got wrong.
- Navigation policy in the offline web view: allow only `filetube-offline://app/*` in the main frame; cancel every other
  URL, including `http(s)`, `about:` and `data:` frames, and `window.open`. No external opens day one.
- The website data store: `.default()` (the offline origin's storage is separate by origin anyway). Whether WebKit
  persists `localStorage` for a custom scheme across launches is a spike check; nothing depends on it (D7 sends prefs on
  every load).

**CSP.** The handler adds the header itself on every document (native-owned, so a tampered bundle cannot drop it), and
the page repeats it as a meta tag for the web tests:
`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self';
font-src 'self'; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`.
`connect-src 'none'` makes "the offline page never calls /api" structural: a missed fetch fails at once instead of
waiting on a dead network. (`style-src 'unsafe-inline'` because the skins set inline styles; no inline script.)

### D3. The data seam: the library over the bridge

The offline page reads nothing over the network. Native sends the library over the bridge as a new message, not an
extension of `downloadsSnapshot`: the online page has no use for the metadata (bytes on every subscribe of every page),
and `downloadsSnapshot`'s `localSrc` points at `filetube-local`, which the offline page must never see.

New capability `offlineLibrary`, announced ONLY by the offline web view's `window.FileTubeHost`.

- `library.subscribe` (web to native): native sends one `librarySnapshot` now and a fresh full snapshot after every
  catalogue change (throttled to one per second; download progress is not in it). `library.unsubscribe` stops them.
  Released on navigation like every other subscription.
- `librarySnapshot { data: 1, items: [Row] (at most 10000), storage: Storage }`, the web REPLACES its view with each one.
  - Row: `kind` (`track | podcastEpisode | video | tvEpisode`), `id`, `title`, optional `subtitle`, `album`,
    `trackNumber`, `discNumber`, `season`, `episode`, `durationSec`, `parentKind` + `parentId`, `bytes`, `addedAt`,
    `position { positionSec, durationSec, at }`, `chapters [{ title, startSec }]`, `subtitles [{ lang, label, src }]`,
    `src` (`/media/<kind>/<stem>`, same-origin path), `artworkSrc` (`/art/<kind>/<stem>`), `updateAvailable`.
    Only `done` rows of the bundle's origin; a row still downloading is the native screen's business.
  - Storage: `usedBytes`, `capBytes` (null = no cap), `freeBytes`, `byKind { track, podcastEpisode, video, tvEpisode }`.
- Versioning: v1 add-only rules, the schema is the authority, host-adapter.js validates and drops what does not fit. The
  manifest's `data` integer bumps only on a breaking change (which v1's rules forbid; it is the escape hatch for v2).

On the web, one module, `public/js/offline-data.js`, holds the subscription and exposes `items()`, `item(kind, id)`,
`storage()`, `onChange(fn)`. It is the ONLY data source on the offline page. Online pages never load it.

### D4. The bridge trust boundary

Two hosts, each origin-locked, each with its own message table. The schema gains a per-type `x-hosts` annotation
(`["server"]`, `["offline"]` or both); `HostPolicy` gets `acceptsOfflineMessage(type:isMainFrame:origin:)` built from it,
and a test binds the Swift table to the schema (as `native-bridge-contract.test.js` binds the web side).

The offline host accepts a message only from the main frame whose origin is exactly `filetube-offline://app`, and only
these types:

| Allowed from the offline page | Why |
|---|---|
| `host.hello`, `host.ready` | lifecycle, launch hold |
| `orientation.lock` / `unlock`, `statusBar.hide` / `show`, `haptics.prepare` / `tick`, `display.hold` / `dim` | Pocket |
| `battery.subscribe` / `unsubscribe`, `network.subscribe` / `unsubscribe` | Pocket's status bar; "back online" |
| `library.subscribe` / `unsubscribe` (new) | D3 |
| `audio.load`, `audio.play` / `pause` / `stop` / `seek` / `skip` / `jump` / `setModes` / `setRate` / `sleep`, `audio.subscribe` / `unsubscribe` | the player (D5), restricted to catalogue Items |
| `downloads.remove` | manage downloads (Phase 3) |
| `offline.goOnline` (new, no fields) | "Try the server again": native retries the server and swaps back to the server web view on success |

Server-only (dropped and logged when the offline page sends them): `downloads.add`, `downloads.subscribe` /
`unsubscribe` / `show`, `host.openServerSettings`, `nav.bar`, `video.surface`, `video.pip` (until Phase 3 decides video),
`prefs.mirror` (new, D7), and every future type unless the schema marks it `offline`. The server host, in turn, drops
`library.*` and `offline.goOnline`.

Native-side restrictions that do not trust the page:
- `audio.load` from the offline host: every Item must name a `done` catalogue row of this origin by `kind` + `id`; the
  engine plays the local file, never the network, never a media token. An Item that names no row fails that Item. Radio is
  off (no `radioSeed` honoured).
- `downloads.remove` from the offline host: only rows of this origin; there is no bulk message (the page sends one remove
  per item or container, so a "remove all" is visible in the log as many removes).

Threats and answers:
- **A stale cached bundle.** It is at most as old as the last time the phone was online, it speaks an add-only contract,
  and native refuses one outside its bridge or data range (fallback to the native screen). Nothing it can do is unsafe;
  at worst it lacks a newer feature.
- **A tampered cached bundle (on disk).** Every file is hash-checked when written and the whole set is re-hashed once per
  app launch before the first load (about 3 MB of SHA-256: milliseconds); a mismatch deletes that bundle and falls back.
  The handler serves only the manifest's paths. Writing into the app container needs a compromised or jailbroken device,
  outside this threat model; the re-hash catches accidental corruption.
- **A malicious or compromised server pushing a bundle.** The server is already trusted with the live page, which has the
  wider server-host table. What the cache adds is persistence while offline. Bounded by: the offline table above (no add,
  no network, no token), `connect-src 'none'` plus a navigation policy that cancels every non-offline URL (no way to
  exfiltrate to a third party, even when the phone is online), the engine's catalogue-only resolver, and per-origin keying
  (it sees only its own server's rows). Residual: it can show a misleading UI and delete that server's own offline copies,
  both of which the live page can already do. Disclosed, accepted.
- **A plain-http server.** The bundle crosses the network like the live page does; a LAN attacker who can inject into the
  live page can inject into the bundle, and the bundle then persists. Open question 5.
- **Cross-origin access to media.** Media and artwork are served only inside the offline web view, only to the
  `filetube-offline://app` origin (the handler checks the task's `mainDocumentURL` origin), only for `done` rows of the
  bundle's origin. The server page cannot reach them at all (no handler registered in its view).

The security-brief seat reviews D2, D4 and the scheme handler in BOTH repos before any merge (full gate).

### D5. The player, lock screen and progress

**Engine: native, not the HTML element.** The offline page plays audio through the native engine (`nativeAudio`), the
same path the online Music page uses since v1.397.0. An HTML media element in a WKWebView can show Media Session
controls, but iOS suspends the page's JavaScript in the background, so it cannot advance the queue, and two audio stacks
would fight over the lock screen; the native engine already owns the audio session, background playback, Now Playing and
the queue. So lock-screen control is native's, and the page renders `audioState` like the online page.

iOS changes the engine needs (the spike proves them):
- A local-first resolver: for an Item whose `kind` + `id` is a `done` row of the current origin, play
  `store.fileURL(for: row)` directly (no token); in the offline host, that is the ONLY resolution.
- Artwork for Now Playing from `ArtworkStore` for catalogue Items.
- Progress: for an Item played from the offline host, `AudioReporter` writes each position to the row and
  `ProgressQueue` (the existing atomic `OfflinePlayer` path) instead of POSTing; `ProgressSync` sends them when online, with
  the server's newer-moment-wins rule. No play counts offline (offline-api.md section 7 already discloses that).
- The two-players invariant: opening the offline web view stops `OfflinePlayer`; the native Downloads screen stops the
  engine. One audio stack.

Web modules:

| Module | Offline | What changes |
|---|---|---|
| `host-adapter.js` | reused as is | new schema entries (offlineLibrary, library.*, librarySnapshot, offline.goOnline, prefs.mirror, offlinePrefs) |
| `native-audio.js` | reused | Items for offline rows: same `kind` / `id`, `src` kept as the iOS file-route path (native resolves by kind + id), no `progress` POST expectations, no `radioSeed` |
| `player.js` | reused, behind a seam | its 27 `/api` sites move behind `FileTube.data` (`progressFor`, `settings`, `queue`, `subtitles`, `itemStatus`); online = today's fetches, offline = `offline-data.js` (position from the row, default settings, no server queue, subtitles from the row's `src`). `resolveOfflineLocalSrc` is not used offline: every Item is local |
| `skin-surface.js` (Pocket) | reused | pass `cfg.fetchItem` from `offline-data.js`; hide like, watched, re-pull and the server delete; the sticker falls back to a built-in one (`/api/me/sticker` is server-only) |
| `music-skins.js`, `ipod-brick.js`, `wheel-config.js`, `pocket-lighting.js`, `icons.js` | reused as is (spike confirms they make no fetch) | none expected |
| `music.js` | NOT loaded | its browse, stations, radio and play-count paths are server-shaped; `offline-view.js` draws the grouped library and hands the queue to the player |
| `common.js` | loaded only if the spike shows `player.js` cannot start without it | it runs prefs-sync and boot fetches; with `connect-src 'none'` they fail fast, but the clean answer is to split what `player.js` needs out of it (Phase 1 work, sized by the spike's count of blocked calls) |
| `offline.js` | NOT loaded | the `downloads` capability is server-only |

Video (Phase 3, open question 2): either the native presenter (`VideoPlayerPresenter`, full screen with PiP) reached by a
narrow `library.playVideo { kind, id }`, or FileTube's watch player over the `nativeVideo` surface, which would also need
`video.surface` on the offline table.

### D6. Library and Pocket on the offline page

`offline.html` is a single shell: a header (FileTube logo, "Offline", a "Try the server again" button that sends
`offline.goOnline`), tabs Music / Podcasts / TV / Videos, grouped with `OfflineLibrary`'s rules mirrored in JS (album by
`album` then disc and track; podcasts by show; TV by show and season; videos by channel, newest first), artwork from
`artworkSrc`, a docked player, and Pocket when the chosen skin is a Pocket skin. A storage row at the bottom (Phase 3):
used per kind, the cap, and per-item remove.

### D7. Settings and skin offline

The offline origin has its own `localStorage`, empty at first. The online page tells native what the offline page needs:

- `prefs.mirror { values: { <key>: <string> } }` (web to native, SERVER host only, `x-hosts: ["server"]`): sent by
  `prefs-sync.js` after its boot reconcile and on every change of a mirrored key. Keys: an enum in the schema, the subset
  that shapes the look and the player (`ft-era`, `ft-mode`, `ft-modern-mode`, `ft-icons`, `ft-music-skin`,
  `ft-music-shuffle`, `ft-star-ratings`, and Pocket's local keys: sideways, sticker choice, rate, tray); each value at
  most 4 KB, at most 32 keys. Native stores them per origin (UserDefaults), never sends them anywhere else.
- `offlinePrefs { values }` (native to web, offline host only): sent right after the discovery script, before the page's
  first script reads storage; `offline-data.js` writes them into `localStorage` before the skin boots.
- Changes made offline stay on the phone's offline origin and are overwritten by the next mirror (open question 3).

Why a bridge mirror and not a server route: a new device-token route to `/api/prefs` widens the token's scope (an
access-control change with its own gate) for data the online page already holds. The trade-off: prefs only reach the
offline page after the online page has run once since they changed, which is the normal case.

### D8. Entry points

- The can't-reach screen gets "Open offline" (the offline view when a bundle exists, else the native Downloads screen, as
  today). Whether the app goes there by itself when the server is unreachable: open question 1.
- The Downloads quick action and Siri "Open Downloads" open the offline view when a bundle exists.
- `offline.goOnline` and a `network` change to online let the page offer the switch back; native swaps the web views
  (the server view is kept alive in memory if it exists, else recreated).

### D9. Version drift and the "no bundled web code" invariant

The invariant exists so the web is built once and a web release reaches the app the moment the server updates; a copy
frozen in the app binary would drift from the server and need an App Store release to change. A server-sourced cache
keeps that intent: the code is FileTube's, published by the user's own server, refreshed whenever that server's version
changes, never older than the last time the phone was online, and never shipped in the app. The app holds no web code of
its own (the bridge test page stays a debug tool).

Doc changes for Dean to approve (written in the Phase 1 PRs, not now):
- FileTube `docs/references/ios-host.md`: a dated addendum "2026-12-02: offline looks like FileTube" amending "Offline is
  native-only": native still owns files, catalogue, engine and the fallback screen; the offline UI is a server-published
  page the app caches. The decision above it is not edited in place.
- FileTube `docs/references/ios-offline.md`: a dated note: the Downloads screen becomes the fallback; the offline view is
  the experience when a bundle is cached.
- FileTube `docs/references/native-bridge.md` + schema: a new section "The offline host" (the two-host table of D4, the
  `x-hosts` annotation, the new types); section 5 ownership rows for `offlineLibrary` and `prefs.mirror`.
- FileTube `docs/references/offline-api.md`: section 9, the bundle routes.
- filetube-ios `docs/ARCHITECTURE.md` invariants, proposed wording:
  - "No web code ships in the app binary. The app may cache the offline page its configured server publishes
    (FileTube's offline-api.md section 9): verified against the server's manifest, keyed by origin, replaced atomically
    when the server's version changes, served only in the offline web view. The bridge test page is a debug tool."
  - "The bridge accepts a message only from the main frame of its own web view's allowed origin: the configured server's
    origin in the server web view, `filetube-offline://app` in the offline web view, each with its own message table from
    the schema's `x-hosts`."
  - New: "`filetube-offline://app` serves only the current bundle's listed files and this origin's `done` rows, only to the
    offline web view, with a native CSP header; the offline web view navigates nowhere else."
- filetube-ios `AGENTS.md` attack surfaces: add "the offline host's message table and its scheme handler".

### D10. What this design does not do

No offline browse of the server's full library, no search, no downloads started offline, no play counts or likes offline,
no radio, no Feed, no books. No service worker. No change to the online pages' behaviour beyond `prefs.mirror` and the
player's data seam (byte-identical online, bound by tests).

## The spike (step 0)

The smallest proof that the risky parts hold on Dean's iPhone 15 Pro. Spike branches in both repos, never merged.

Order:
1. FileTube (`spike/offline-view`, Sonnet builder): `public/offline-spike.html` that loads `host-adapter.js`,
   `native-audio.js`, `player.js` (plus whatever it needs to start, counted), a 100-line `offline-spike.js` that subscribes
   to `library.subscribe` and lists rows, and taps play one through `player.js` into the native engine. A hard-coded
   `GET /api/offline/bundle` + `/file/<sha256>` behind the device token. The schema additions as a draft on the branch.
2. filetube-ios (`spike/offline-view`, iOS Root): `OfflineWebHost` (second web view), `OfflineViewSchemeHandler` (bundle
   files, `/media`, `/art`, the CSP header), the bundle fetch with per-file hash check (no N-1, no re-hash), the offline
   message table, the local-first engine resolver, `AudioReporter` to `ProgressQueue` for offline Items, a debug "Open
   offline view" button on the can't-reach screen. Points at Dean's server running the FileTube spike branch.
3. Device run by Dean (or the iOS Root with Dean): results in filetube-ios `docs/results/` and summarised in this plan.

Pass criteria (all must pass on the device):
- **S1 Cache.** Online, the app fetches the bundle, every file's SHA-256 matches, it is stored; log: file count, bytes,
  seconds.
- **S2 Serve offline.** Airplane mode, app killed and relaunched: "Open offline view" shows the page from the cache in
  under 2 s; the page makes no network request (connect-src 'none'; Web Inspector's network list shows only
  `filetube-offline://` URLs).
- **S3 Catalogue over the bridge.** The page lists every `done` row of this origin from `librarySnapshot`; the count
  equals the native Downloads screen's for that server; artwork shows from `/art/`.
- **S4 Play through FileTube's player.** Tapping a downloaded track plays it via `player.js` and `native-audio.js` in the
  native engine from the local file (the log shows a file URL, not the server); the dock shows title, time and progress.
- **S5 Lock screen and background.** Now Playing shows title and artwork; play, pause and next work from the lock screen;
  with the phone locked for 5 minutes the audio keeps playing and advances to the next track of the album.
- **S6 Resume and progress.** Stop at a point, relaunch offline, play again: it resumes within 2 s of that point. Back
  online, the queued positions reach the server (`ProgressQueue` drains, the server's position matches).
- **S7 Boundary.** From the offline page, `downloads.add` and `nav.bar` are dropped and logged; from the server page,
  `library.subscribe` is dropped and logged; the server page cannot load `filetube-offline://app/` in a frame (blocked).

Measured, not pass or fail: the number of `/api` calls `player.js` (and `common.js` if loaded) attempt under CSP (sizes
the D5 seam); whether `localStorage` on `filetube-offline://app` survives a relaunch; the real bundle size.

Fail: any of S1 to S7 fails. A failure of S4 or S5 reopens D5 (HTML element with Media Session as the fallback design);
a failure of S2 (WebKit refuses to run the page from a custom scheme, or blocks the bridge there) reopens D2 (a loopback
HTTP server inside the app is the known alternative, at the cost of a local port).

Thrown away afterwards: both spike branches (the spike page, the hard-coded routes, the debug button, the shortcuts in
the iOS fetch). Kept: the measurements, the schema draft as input to Phase 1, and any finding written here.

## Phases after the spike (each a shippable release in both repos)

1. **The offline view, music and podcasts (FileTube vX + iOS vY).** FileTube: the bundle list and routes (offline-api.md
   section 9), `offline.html` + `offline-view.js` + `offline-data.js`, the library grouped with artwork, the player's data
   seam (online byte-identical), schema additions with `x-hosts`, the size-budget test. iOS: bundle cache with staging,
   N-1 and per-launch re-hash, the second web view and scheme handler, the offline message table, the local-first engine
   resolver, offline progress into `ProgressQueue`, entry points. Doc changes of D9. **Gate: full, security-brief
   required (trust boundary, scheme handler, token routes), in both repos.**
2. **Pocket and the chosen skin.** `prefs.mirror` / `offlinePrefs`, Pocket on the offline page through `skin-surface.js`'s
   injection points, the skins list. **Gate: adversary + QA, security-brief for the new server-host message.**
3. **Manage downloads and video.** The storage section and per-item remove (`downloads.remove` on the offline table),
   video per open question 2. **Gate: full (a destructive path: removing files), security-brief for the table change.**

The iOS release of each phase needs the FileTube release that publishes its bundle; an older server publishes no bundle
and the app keeps the native screen, so the app can ship first.

## Dean's rulings (2026-12-02)

1. Server unreachable: the app opens the offline view by itself (as it opens Downloads today), with a way to try the
   server again.
2. Videos: NOT in the offline view on day one. They wait until FileTube's own video player works offline (a later phase).
   Until then, downloaded videos stay playable from the native Downloads screen.
3. A skin or setting changed offline stays on the phone only; the server's settings win again next time online. No new
   write path.
4. The native Downloads screen stays as the fallback (no saved offline page yet, or the saved copy fails its check).
5. A plain-http server's offline page is saved too (same trust as the live page, checked file by file, stays on the
   phone).

## Acceptance (for the design gate)

1. Every claim in Research names its file; the native-engine catalogue finding is settled by the spike (S4).
2. The offline message table (D4) lists every allowed type; everything else is server-only by default.
3. The spike's criteria are measurable on the device with a pass or fail each.
4. No em dashes in this document.

## Gate

pending

## The spike results (2026-12-02, simulator only)

Branches `spike/offline-view` in both repos (reference only, never merged); the iOS results doc is `results/2026-12-02-offline-spike-sim.md` in the filetube-ios repo.
S1 cache, S2 serve offline, S3 catalogue over the bridge, S4 play through FileTube's player, S6 resume and progress, S7 boundary: PASS on the simulator
(bundle 1,838,504 bytes in 14 files, fetched and verified in 0.05 to 0.1 s; the offline page up 331 ms after the web view was created; `localStorage` on
`filetube-offline://app` persists across launches; 2 `/api` attempts by `player.js` and `native-audio.js` for a music load, none by common.js, which was not
loaded). S5 (lock screen, background) is device-only. Six findings changed the design:

1. `player.js` reads `formatDuration`, `clampPositionState` and `resolveAudioArtUrl` as globals from `common.js`. Built: `public/js/player-support.js`.
2. The native-bridge.md sentence "native looks its own catalogue up" was never built; the engine's resolver was token-only. Built: a local-first resolver for
   sessions loaded from the OFFLINE page only (the server page streams as before); native-bridge.md corrected.
3. Music's smart-resume restarts any track under 10 minutes and needs a duration. Built: native backfills the duration from the engine; the rule stays and is
   stated in the device checks.
4. Every `public/*.html` is a shell to the census tests. Built: an explicit exemption list (`test/helpers/shell-census.js`), no inline script on the page.
5. The server view's policy handed an unknown scheme from a subframe to iOS. Built: the offline scheme is cancelled in every frame and an unknown subframe
   scheme is cancelled (iOS).
6. Every offline path (not only media and art) passes the same origin guards (iOS).

## Phase 1 build notes (v1.413.0, differences from the design above)

- The entry is `public/offline-view.html` (not `offline.html`: a lock test keeps that name deleted forever for the removed v1.26.4 offline worker page).
- `prefs.mirror` and `host.offlinePrefs` (D7) are in Phase 1 (Dean's rulings 3 and the scope list): the mirror is announced by the new capability
  `offlineView`, which the app announces only while its "Offline view (beta)" setting is on, so with the setting off the online pages send nothing new.
- The page carries music.html's player template inline (the census tests see a first-class shell), minus the fullscreen button and the picture-in-picture row, with the cog from the icon registry; a test holds it equal to music.html's. `scripts/ui-lint.js` skips only that template block for this one page (the lint:ui ratchet never lets a new page add counted debt, and the markup is the existing player's, not new UI).
- The player seam is two reads: `readSavedProgress` in `player.js` (`FileTube.data.progressFor` when it exists, else the same fetch) and the Up-next queue
  in `native-audio.js` (`FileTube.data.noServerQueue`). Only `offline-data.js` defines `FileTube.data`, so online pages are byte-identical in behaviour.
- Remaining phases unchanged: Phase 2 Pocket and the chosen skin; Phase 3 video. Manage downloads (remove, storage) shipped in Phase 1 by Dean's scope.

Gate: APPROVED r1 @4f65194f+ios@bc20845 - security-brief (W1 offline origin shares one persistent website data store across servers; W2 bundle fetch reads unbounded bodies; W3 WebRTC not covered by CSP connect-src (suspicion); S1 unbounded type string in public logs; S2 NativeAudioHost 401/503 recovery not guarded by offlineSession; S3 style-src unsafe-inline; no CRITICAL or HIGH)
Gate: CHANGES r1 @4f65194f+ios@bc20845 - qa (0 CRITICAL, 7 WARNING, 6 SUGGESTION; W1 iOS bundle SHA-256 checks unbound, same-size corruption stays green; W2 no test that every common.js shell loads player-support.js; W3 offline page shows "Nothing downloaded" before the first snapshot; W4 &mdash; in new offline-view.html; W5 device checklist cites a TestFlight Web Inspector and log lines that do not exist; W6 player-support.js cites a test that does not exist; W7 no phone-size coverage of the new page; S1 off path not exactly 0.20.3 for subframe schemes; S2 done-row guard unbound; S3 tautological assert; S4 search-history-api flake; S5 off switch clears one origin only; S6 sim evidence at 121514a5)
Gate: CHANGES r1 @4f65194f+ios@bc20845 - adversary (0C 3W 5S; W1 CSP header only on text/html: svg and xhtml bundle files are served as documents with no CSP, so connect-src none is not structural; W2 offline page audio intents drive a server-loaded queue: network URLs from the offline view, and opening it does not end a server session; W3 bundle download hash check unbound by tests (size-only corruption fixture, mutant survives); S1 a swap mid-session serves files of two bundle versions to one page; S2 manifest accepts manifest.json and dot segments, the stored manifest overwrites that file and the next launch deletes the bundle; S3 serveRow done-state guard unbound by tests; S4 offline-data kind filter unbound and player-support.js cites a test file that does not exist; S5 unbounded body read on bundle fetch, read only, same as security W2)

## Gate r1 follow-ups (FileTube side)

- Layout measured at 320, 390 and 430 px wide, light and dark (headless Chromium, the real page with a fake host and an 8-row snapshot incl. a very long title): the first run found a horizontal overflow (page scroll width 624 at every width, from the nowrap row button) and 7 row buttons 19 px tall; fixed (wrapping row text, 48 px minimum row height, stacked title and time). Final: scroll width equals the viewport width in all six cases, no element overflows, no button under 32 px. Screenshots: scratchpad geo-offline-*.png (not committed).
- No blank-then-pop: before the first snapshot a reserved-space skeleton shows and "Nothing downloaded" stays hidden; bound by offline-page.test.js.
- The transcode overlay (video only) and its em dash are gone from the offline template; offline-bundle.test.js holds the rest equal to music.html.
- player-support.js load order is censused over every shell (player-support-census.test.js).

Gate: APPROVED r2 @09045fb7+ios@0c02f5c - security-brief (W1 W2 W3 S1 S2 and the adversary W1 W2 verified fixed; S3 unsafe-inline unchanged, accepted; new S4 data-store removal swallows errors with try? and is unlogged; S5 per-byte async read is slow for the 3 MB bundle; no CRITICAL or HIGH)
Gate: APPROVED r2 @09045fb7+ios@0c02f5c - qa (0 CRITICAL, 0 WARNING, 3 SUGGESTION; all 7 r1 warnings and 6 r1 suggestions verified fixed by mutation; FileTube 13641 tests 13616 pass 15 fail all in the known local set; iOS 714 tests 713 pass 1 fail (OfflinePlayerTests AVPlayer timing, passes alone 2 of 2); S1 new Swift 6 warning at OfflineBundleStore.swift:242 where the results doc says none; S2 offline page still not in the geometry scene matrix, measured by hand at 320/390/430 light and dark with no overflow; S3 skeleton never clears if no librarySnapshot arrives)
Gate: CHANGES r2 @09045fb7+ios@0c02f5c - adversary (0C 1W 4S; r1 W1-W3 S1-S5 fixed and bound, P1 P3 P5 P6 now hold, IM7 IM12 M10 killed; W1 stopServerSession skips a server load still waiting for its token (state idle, queue empty), which then plays a network URL under the offline view while offline intents are dropped; S1 the streamed byte cap and the Content-Length pre-check call site are unbound (both mutants survive); S2 the WebRTC test checks the script text only (dropping RTCPeerConnection survives) although the script works on the simulator; S3 prefs.mirror replace-not-merge is unbound; S4 OfflineBundleStore.removeAll(for:) is now dead code whose comment says a server change calls it)
Gate: APPROVED r3 @09045fb7+ios@1e86e2d - security-brief (r2 S4 verified fixed; stopServerSession now always cancels a pending server load, no token use or network in the cancel path; bounded() refactor keeps the same cap, RefuseRedirects and session settings; new log text carries only the WebKit error description; no new findings; no CRITICAL or HIGH)
Gate: APPROVED r3 @09045fb7+ios@1e86e2d - adversary (0C 0W 1S; r2 W1 fixed: P7 now holds and reverting the guard (K1) or dropping the cancel (K2) or the stop (K3) is killed; S1 S2 bound (J10 J11 J13 killed); S4 removeAll deleted; my r2 S3 was wrong, OfflinePrefsStoreTests already bound replace-not-merge at 0c02f5c and kills J15, I had left that suite out of my run; S1 new: the host wiring forMainFrameOnly false for the hardening script is unbound (flipping it to true survives, the WebRTC tests build their own configuration), suggest asserting it on OfflineWebHost.webView or probing that view)
Gate: CHANGES r3 @09045fb7+ios@1e86e2d - qa (0 CRITICAL, 1 WARNING, 1 SUGGESTION; W1 the r2 fix for a server audio.load still waiting on its token is unbound: OfflineHostTests.aServerLoadStillWaitingForItsTokenNeverPlays... stays green with stopServerSession a total no-op, so the test never exercises a pending load; S1 full run 718 of 719, the one failure OfflinePlayerTests.playingWritesPositionsAndFollowsTheAlbum (AVPlayer timing, passes alone 2 of 2); Swift 6 warning at OfflineBundleStore gone, Store and generic Release builds succeed, 14 of 14 versions, bounded-read, WebRTC, prefs-replace and cleanup mutations all red)
Gate: APPROVED r4 @09045fb7+ios@48bf5a8 - security-brief (delta is tests, docs and NativeAudioHost.pendingLoad private to private(set), a read-only exposure with no new write path; nothing on the reviewed surfaces changed; no findings; no CRITICAL or HIGH)
Gate: APPROVED r4 @09045fb7+ios@48bf5a8 - adversary (0C 0W 0S; delta read: the only app change is NativeAudioHost.pendingLoad private(set), the rest is tests and docs; baseline 101 of 101 incl. the new control; K2 no cancel killed deterministically by the pendingLoad nil assert, K1 old guard killed, K3 no stop killed by 2, K4 forMainFrameOnly true now killed by the host assert; r3 S1 bound, nothing open)
Gate: APPROVED r4 @09045fb7+ios@48bf5a8 - qa (0 CRITICAL, 0 WARNING, 1 SUGGESTION; r3 W1 fixed: both mutants (delete cancelPendingLoad, stopServerSession no-op) fail the latch-driven test 3 of 3 each, the control case and 3 unmutated OfflineHostTests runs pass; full iOS run 719 of 720, the one failure OfflineMainDocumentMeasureTests (real WKWebView, 24 s under load) passes alone 3 of 3; S1 that test and OfflinePlayerTests flake under full-suite load, consider a longer poll window)

## Close-out
Phase 1 shipped in v1.413.0 (with filetube-ios v0.21.0) behind the app setting "Offline view (beta)", off by default. Phases 2 (Pocket and skins) and 3 (video) stay open in ROADMAP.md as their own work. Bookkeeping after approval, no re-check per RELEASING.md; `git diff --name-only 09045fb7..HEAD` before this commit:
```
docs/exec-plans/active/2026-12-02-offline-view.md
```
- Follow-up: code comments in lib/offline/bundle-files.js, lib/offline/bundle.js, public/js/host-adapter.js, public/js/player-support.js and public/offline-view.html still cite the active/ path (left to keep this close-out bookkeeping-only).
