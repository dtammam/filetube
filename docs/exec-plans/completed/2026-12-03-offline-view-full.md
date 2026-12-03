---
plan: offline-view-full
harness: v2 · full (widens the offline host's bridge table; a new offline data responder; the bundle grows and gains the logo)
branch: plan/offline-view-full
anchor: spec
status: Shipped v1.414.0
next: merge with Dean's OK, tag v1.414.0, then Dean's device checks (docs/DEVICE-CHECKS.md v1.414.0)
design: drafted 2026-12-03 by the designer (Opus); rulings by Dean 2026-12-03 (AskUserQuestion), see Dean's rulings
gate: APPROVED r3 @44e336fc+ios@ce82e5f by adversary, qa and security-brief
builder: Sonnet subagents under the FileTube Root (FileTube) and the iOS Root (filetube-ios)
---

# Offline view, the rest (Phases 2 and 3 together): FileTube v1.414.0 with filetube-ios v0.22.0

Dean, 2026-12-03: offline, the app is "basically visually identical to the main app", limited to what is on the phone. The
iOS half is filetube-ios's plan 2026-12-03-offline-view-full-ios.md (in that repo). Phase 1 (v1.413.0 / v0.21.0) is
`docs/exec-plans/completed/2026-12-02-offline-view.md` (D1 to D10, rulings 1 to 5, spike and gate findings); this plan
builds on it and changes only what it names. Everything stays behind the app setting "Offline view (beta)", off by default.

## Decisions for Dean

Five forks that are yours. My recommendation is listed first each time.

1. **If video turns out much bigger than planned, may I ship it separately?**
   - (a) Yes, split if the measurement step says so (recommended). The home grid, the full music and podcast players,
     Pocket and your skin, the logo and the easier-to-find setting ship first; downloaded videos and TV follow in the next
     release. Until then videos keep playing from the native Downloads screen, as today.
   - (b) No, one release. Nothing new reaches the phone until video is also done, which could take noticeably longer.
2. **Buttons that need the server (like, subscribe, comments, search, account menu, Subs and the other tabs):**
   - (a) Hidden offline (recommended). The screens look like FileTube with fewer buttons; the bottom bar shows Home only.
     Nothing on screen leads to a dead end.
   - (b) Shown but greyed out, with "Needs FileTube online" when tapped. Closer to the online look, but a screen full of
     buttons that do nothing.
3. **Subtitles on downloaded videos offline:**
   - (a) None in this release (recommended). The app does not save subtitle files today; videos play without captions
     offline.
   - (b) Save subtitle files with each video download and show them offline. Adds a download change in the app and a
     server change, roughly a third more iOS work, and only helps videos downloaded after the update.
4. **The saved offline page gets bigger (about 1.9 MB today, about 5.4 MB after this release).** After each FileTube
   update the phone fetches only the files that changed, usually 2 to 3 MB.
   - (a) Refresh on any connection, Wi-Fi or cellular (recommended, as today). The offline page always matches the last
     server version you opened.
   - (b) Wi-Fi only. Saves a few MB of cellular data per update; the offline page can be one or more versions older than
     the server until you next open FileTube on Wi-Fi.
5. **Which pages exist offline:**
   - (a) Home (the grid of everything on the phone), the full players and Pocket only (recommended). Tapping anything
     opens the same player screens you know; the Music, Podcasts and TV library pages wait for a later release.
   - (b) Also the Music library page (albums and artists of what is on the phone). Closer to "everything", but it is the
     largest single piece of extra work and would push the release out.

Settled by the code, not asked: the setting moves to the top of a labelled "Storage & Offline" button (Q below); the logo
is a saved file, never fetched; the content security policy does not change.

## Dean's rulings (2026-12-03)

1. **One release (1b).** Video and TV are NOT split out: if the measurement step or the build finds video bigger than
   planned, the release waits for it. A fail of M4 or M5 means re-design inside this release, not a cut.
2. **Hidden (2a).** Server-only controls are hidden offline; the bottom bar shows Home only.
3. **No subtitles (3a)** in this release.
4. **Any connection (4a)**, as today (taken as recommended; Dean was told and can override).
5. **Home, the full players and Pocket only (5a).**

## What exists (read 2026-12-03, origin/main d3e4b4ad)

The offline page today (Phase 1):
- `public/offline-view.html` loads host-adapter, offline-boot, icons, player-support, body-scroll-lock, ambient,
  native-audio, offline-data, player and offline-view (offline-view.html:16-17, 60-67), and no common.js. Its list is
  hand-built `.ov-*` rows (offline-view.js:70-104), music and podcasts only (offline-data.js:23-24).
- The bundle is an explicit list of 18 files, 1,950,515 bytes (lib/offline/bundle-files.js:10-29); TARGET 3 MB fails the
  test above it (test/unit/offline-bundle.test.js:48), HARD_CAP 8 MiB (bundle-files.js:39), 64 files (:37). The manifest
  is built once at startup (lib/offline/bundle.js:53-54, server.js:4783).
- The seam: `FileTube.data` is defined only by offline-data.js (:~118) and read in three places: player.js:6764-6768
  (`readSavedProgress`), native-audio.js:905 (`noServerQueue`). The rest of player.js's 18 `fetch(` sites are not seamed
  (video resume :6716, ended-advance :7014-7176, subtitles :3493, status poll :6512, settings :10578/10622).
- The offline host announces only `network`, `battery`, `nativeAudio`, `offlineLibrary` (native-bridge.md:352;
  filetube-ios OfflineWebHost.swift:97), and host-adapter.post refuses a type whose capability is not announced
  (host-adapter.js:409). So Pocket's orientation, status bar and haptics calls are inert offline today even though the
  table allows them.

The Modern home:
- Shell `public/index.html`, grid in `#view-root[data-view=home]`; Modern is a layout (`ft-modern-mode`, common.js:915-923,
  `resolveHomeLayout` :963-968), not an era. main.js `init` 1423, `fetchModernGrid` 1988 (`/api/home?view=grid...`,
  built at 2256-2265, fetched at 1996 and 2645), `renderModernHome` ~2194, `buildCardEl` 2777, `putCards` 2796,
  `buildVideoCardEl` 934-1026 (pure DOM), `cardKindPresentation` 615-705 (the kind dispatch: hrefs `/music?play=`,
  `/podcasts?play=`, `/watch.html?v=`, `/watch.html?tv=`; art `/thumbnail/<id>` :946, `/albumart` via `musicArtSrc` :181,
  `/podcastart/<subId>`, `/tvthumb/`). Server projection: `resolveModernGridItem` server.js:5404-5455, envelope
  lib/media/routes.js:568.
- main.js needs about 95 globals from common.js (`registerView`, `fetchConfigShared`, `formatRelativeTime`, ...), so it
  cannot run without common.js. main.js shows an error state if `/api/config` rejects (~2210): the one hard dependency.
- common.js (1,076,238 bytes) boot (DOMContentLoaded 18809-19060) calls `/api/auth/me` (714), subscriptions health
  (4003), books/music/tv config (5549-5581), podcasts health (5649), history (5683), `/api/config` (3987), badge and queue
  (deferred, 4467, 5207), HEAD `/logo` (15949). Every one has a catch that fails closed; nothing redirects to /login on a
  failed fetch (the only redirect is `maybeRestoreLastSession`, 9307, on a cold standalone start).
- The router (routerRuntime, common.js:12311): a fresh load needs no fetch (`bootRouter` 13298 inits the static
  `#view-root`); an in-app navigation FETCHES the target page's HTML (12704) and lazy-loads view scripts from
  `VIEW_SCRIPT_SRC` (12626: music.js, podcasts.js, tv.js, ...); a failed fetch falls back to `location.assign`.
- Every real shell (index, music, watch, podcasts) has inline scripts (boot-error recorder, FOUC guard, `FTIcons.inject()`,
  e.g. watch.html:5, 47, 99, 118, 531) that the offline CSP (`script-src 'self'`) blocks.

The players:
- Phone Now Playing is music.js: `loadTrack` 4657, `trackLoadData` 4594, `updateNowPlayingPanel` 3264,
  `renderNowPlayingSkin` 3155 calling `SkinSurface.create(skinEngineConfig(...))` (3158, builder 2073), gated by
  `skinIsActive` 1953 and `html.is-phone` (music-skins.js:605-640). Art via `musicArtUrl` / `albumArtSrc` (music.js:358, 395).
- Pocket (skin-surface.js) is data-free except injected hooks (2090-2140; Extras 3396-3419). Its only `/api` calls are in
  the Extras sheet (187, 332-333, 391, 420, 462, 505) plus `<img src=/api/me/sticker>` (2687). music-skins.js, ipod-brick.js,
  wheel-config.js, pocket-lighting.js make no fetch. Skin photos are CSS urls to `assets/skins/*.webp` (664 KB, not in the
  bundle today, so they are missing offline). Pocket's own keys (`ft-sticker`, `ft-rate`, `ft-tray-mode`,
  `ft-pocket-sideways`, `ft-wheel-config`, `ft-pocket-lighting`) are not among the seven mirrored prefs.
- Video: watch.js `init` 1093 fetches `/api/config` and `/api/videos/<id>` (1728-1729), TV via `initTvWatch` 4759
  (`/api/tv/episode/<id>` 4767, `/api/tv/<showId>` 4685). player.js `setupForMedia` 10528: `resolveOfflineLocalSrc`
  1196-1210 (the existing seam: `FileTube.offline.localSrcFor`, offline.js:124-133), then the native claim
  (`applyNativeVideoClaim` 10504) or `/video/<id>` (10914).
- The native surface, web side (native-audio.js): `surfaceOn` needs `nativeVideoAudio` + `nativeVideo` (167-170);
  `claimVideo` 1005; `videoItemFromDescriptor` 123-142 (Item src `/api/offline/file/<kind>/<id>`, which native resolves by
  kind and id); `surfaceSync` 603-630 posts `video.surface` once per animation frame on change; `pipPost` 375-378 posts
  `video.pip`; listens for `videoPip` (1087). The page paints the hole (`body.ft-native-video`, style.css:5141-5149).

The logo: `GET /logo` (server.js:4879) serves the uploaded light or dark logo (PNG, JPEG or WebP only, SVG refused,
1 MB cap, server.js:4791-4809) with cross-fallback, else the shipped banner `public/assets/brand/filetube-banner-{white,black}.png`
(server.js:4822-4830). Upload and reset live in lib/config/routes.js:912 and :952; a backup restore writes it too
(lib/admin/backup.js:574). The client swaps it in by `applyCustomLogoIfSet` (common.js:15949, a HEAD then an img).

iOS facts this plan relies on are in the iOS plan's Research section (surface and PiP are per server WebHost; the offline
resolver already resolves video rows; subtitles are never downloaded; the Storage button is an icon-only `Label`).

## Design

### E1. One offline page, the real shell, the real modules

The offline entry stays `offline-view.html` (the manifest's `entry`, so the app needs no change to find it), but it is no
longer hand-made: it is DERIVED from `public/index.html` by a build script, `scripts/build-offline-shell.js`, and committed.
The script:
- copies index.html's markup;
- lifts each inline `<script>` into its own bundle file `js/offline-inline/index-<n>.js`, placed exactly where the inline
  one was (synchronous external scripts keep the order, so behaviour is the same and `script-src 'self'` holds);
- drops the server-only scripts (`offline.js`, `prefs-sync.js`, and, if M1 shows they are not needed at load, `remote.js`,
  `setup.js`, `feed-settings.js`) and inserts `offline-boot.js`, `offline-data.js`, `offline-fetch.js` before
  `host-adapter.js`, plus `offline-view.js` last;
- adds the CSP meta tag (the native header is still the authority) and `<html class="ft-offline">`;
- writes `public/js/offline-shells.js`: the derived `music.html`, `podcasts.html` and `watch.html` documents as strings
  (inline scripts lifted the same way), for the router (E2).

`test/unit/offline-shell-derived.test.js` runs the script in memory and fails if a committed output differs (drift is a red
build, never a surprise), and keeps Phase 1's assertion that the page has no inline script. The Phase 1 template copy and
its `scripts/ui-lint.js` skip go away with the hand-made page.

Loaded on the offline page: everything index.html loads except the dropped scripts, so common.js, main.js, ui.js,
interaction.js, music-skins.js, skin-surface.js, pocket-lighting.js, ipod-brick.js, wheel-config.js, glyph-pool.js, watch.js,
rich-text.js, ambient.js, player.js, native-audio.js; plus music.js, podcasts.js and tv.js as bundle files the router
lazy-loads (`VIEW_SCRIPT_SRC`, common.js:12626). This is the "reuse the real modules" requirement taken literally: no module
is redrawn.

### E2. The data seam: `FileTube.data` answers the page's reads

One interface, `FileTube.data`, defined only by `public/js/offline-data.js`, which only the offline page loads. It grows
from Phase 1's `{ items, item, storage, onChange, hasSnapshot, progressFor, noServerQueue, remove }` by:
- `respond(url, init)`: the local answer for a read the modules make (below);
- `artUrl(kind, id, size)`: the row's `artworkSrc` (`/art/<kind>/<stem>`) or null;
- kinds: video and tvEpisode rows are kept (Phase 1 dropped them, offline-data.js:24).

It also defines the existing `FileTube.offline.localSrcFor(kind, id)` (the seam player.js already reads, 1196-1210)
returning the row's `src` (`/media/<kind>/<stem>`), so a video the native surface does not claim (VR projection, a
stand-down) plays the phone's file in the element instead of `/video/<id>`.

How each reused module reads through it:

| Module | Reads | Door |
|---|---|---|
| common.js boot | `/api/auth/me`, `/api/config`, `/api/settings`, health and config probes | `respond` (fixed offline answers: no user, defaults, features off) |
| main.js Modern home | `/api/home?view=grid&filter&sort&limit&offset`, `/api/channels` | `respond` (rows mapped to `resolveModernGridItem`'s shape) |
| main.js card art | `/thumbnail`, `/albumart`, `/podcastart`, `/tvthumb` | `artUrl` (new seam, E3) |
| router | target page HTML (`/music?...`, `/podcasts?...`, `/watch.html?...`), HEAD revalidate | `respond` (from offline-shells.js) |
| music.js / podcasts.js play path | track, album context, resume, queue reads (exact list from M1) | `respond` |
| watch.js / initTvWatch | `/api/videos/<id>`, `/api/tv/episode/<id>`, `/api/tv/<show>`, related lists, comments, queue | `respond` (related = other phone rows, comments empty) |
| player.js | `/api/progress/<id>` (6716), `/api/settings`, queue reads, subtitles | `respond` (positions from rows; subtitles 404, decision 3) |
| skin-surface.js Extras | `/api/videos/<id>` via `cfg.fetchItem`, like/watched writes | `respond` for the read; writes refused (hidden, decision 2) |

`offline-fetch.js` installs `respond` as the page's `window.fetch` before any other script runs. It answers only the
routes in one explicit table (`ROUTES`, method + path pattern, GET and HEAD only); every write and every unlisted URL is
rejected with the same `TypeError` the CSP would raise, and logged once per route to the boot-error recorder, so a missed
route shows up on the device and in the tests. It NEVER calls the real fetch: `connect-src 'none'` stays structural.
The responder waits for the first `librarySnapshot` up to 3 s, then answers from an empty library (the Phase 1 follow-up:
the skeleton always clears, and "Nothing downloaded" shows after the wait).

Why a fetch-level answer and not a seam at each of the ~100 call sites: online code is then untouched at those sites (the
byte-identical requirement is met by not editing them), and the answer set is one table that tests can enumerate.
The cost is a second implementation of each answered route's shape; E8 binds it.

Proof that online is byte-identical, and how tests bind it:
1. `test/unit/offline-seam-census.test.js`: no online shell (`public/*.html` other than the offline entry) loads
   offline-data.js, offline-fetch.js, offline-shells.js or `js/offline-inline/*`; and the full list of `FileTube.data`
   read sites is an exact array (file and count), so a new read is a reviewed change.
2. Every online edit is the art seam (E3), each of the form `var d = FileTube.data; d && d.artUrl ? (d.artUrl(...) || old) : old`.
   `test/unit/offline-art-seam.test.js` runs each edited builder in a vm with no `FileTube.data` over a fixture and asserts
   the exact URLs the base version produced (recorded from origin/main at the plan's base sha).
3. The existing geometry and capture scenes for online pages must show no change (visual report, not a block).
4. With the setting off the app never loads the offline page, so (1) to (3) are the whole online surface.

### E3. The art seam (revised after M3: native art aliases, no online code change)

M3 counted 22 art URL builders on the offline path (bar 15), so the web-side seam is dropped. Every builder writes a
same-origin path in one of five shapes, and on `filetube-offline://app` every such load (img, `video.poster`,
`new Image()`, CSS backgrounds, Media Session art) already reaches the iOS scheme handler. The handler answers them from
`ArtworkStore` (iOS plan O20):

| Path (query ignored) | Server meaning | Offline answer |
|---|---|---|
| `/thumbnail/:id` | any item's thumbnail | the art of the `done` row with that `id` |
| `/albumart/:id` | a TRACK id (lib/music/routes.js:712) | the art of that `track` row |
| `/tvthumb/:id` | a TV episode | the art of that `tvEpisode` row |
| `/podcastart/:subId` | a podcast show | the art of the first `done` `podcastEpisode` row whose `parentId` is `subId` |
| `/tvposter/:showId` | a TV show | the art of the first `done` `tvEpisode` row whose `parentId` is `showId` |

Anything else 404s (the page shows its usual missing-thumbnail placeholder). Same guards as `/art/` (method, origin,
bound web view, main document, this origin's `done` rows only, the native CSP header). Online code: unchanged (zero edits;
music-art-version.test.js untouched). Storyboard previews and `/api/me/sticker` have no offline source: the synthesized
items say `hasPreview: false`; the custom sticker falls back to the built-in one. Security-brief reviews the five aliases.

### E4. Video and TV with FileTube's own player and the native surface

Dean's earlier ruling stands: FileTube's watch player, not the native full-screen player. On the offline page:
- A video or TV card opens `/watch.html?v=` or `?tv=` through the router (E1, E2); watch.js builds the page from the
  synthesized item; player.js `setupForMedia` claims the native surface exactly as online (native-audio.js 1005), because
  the offline host now announces `nativeVideoAudio`, `nativeVideo`, `nativeVideoDock` and (where supported) `nativeVideoPip`.
- The Item's `src` stays `/api/offline/file/<kind>/<id>`; native resolves it to the phone's file by kind and id (the
  offline resolver already accepts video rows; iOS plan). No token, no network.
- The surface, the docked mini player across router navigations, full screen and PiP behave as online. Picture in
  picture keeps playing when the offline view closes only if the app's PiP rules allow it today for the server page; the
  iOS plan ends PiP when the offline view closes (one owner at a time), matching a server navigation away.
- Chapters ride the row (new field, E5). Subtitles: none (decision 3). Width and height come from `audioState.videoSize`.

### E5. Bridge schema delta (x-revision 3, add-only)

FileTube is the authority; iOS pins the copy. Exactly these changes, nothing else gains:

| Type | Change | Why |
|---|---|---|
| `video.surface` (web to native) | `x-hosts` `["server"]` to `["server","offline"]` | the watch player's picture |
| `video.pip` (web to native) | `x-hosts` `["server"]` to `["server","offline"]` | PiP from the watch player |
| `videoPip` (native to web) | `x-hosts` `["server"]` to `["server","offline"]` | the PiP state the player reads |
| `libraryRow` | new optional `season`, `episode`, `chapters [{title,startSec}]`, `mime`; `discNumber` now emitted | grouping, TV order, chapters |
| `librarySnapshot` | description: video and tvEpisode rows are included | E4 |
| `prefs.mirror` key enum | add `ft-sticker`, `ft-rate`, `ft-tray-mode`, `ft-pocket-sideways`, `ft-wheel-config`, `ft-pocket-lighting` | Pocket looks the same offline |

`data` stays 1 (add-only; the Phase 1 page ignores the new kinds and fields). No new message type. Capabilities the
offline host now announces (descriptor, not the table): `nativeVideoAudio`, `nativeVideo`, `nativeVideoDock`,
`nativeVideoPip` (when supported), `orientation`, `statusBar`, `haptics` (their types were already on the offline table
and acted on by the offline host, except `statusBar.*`, which the iOS plan wires). `idleDisplay` stays unannounced on both
hosts (not built in the app). `downloads.*` except `remove`, `nav.bar`, `host.openServerSettings` and `prefs.mirror` stay
server-only; the offline page keeps the web bottom bar (Home only, decision 5) because `nav.bar` is not offered.

Native-side restrictions (field level; iOS plan O13), so the offline page can drive only the phone's own rows:
- `video.surface` from the offline host is applied only while the engine holds an OFFLINE session whose current item is a
  `done` video or tvEpisode row of this origin; otherwise it is dropped and logged. Fields are validated exactly as on the
  server host; `layer: "above"` only with `space: "viewport"` and only because the offline host announces `nativeVideoDock`.
- `video.pip` from the offline host: `start` only under the same condition; `stop` always allowed.
- `videoPip` is sent only to the host that owns the picture (one owner at a time).
- `audio.load` keeps its catalogue-only resolver; nothing about it widens.

### E6. The bundle: contents, size, the logo

The list (bundle-files.js) stays explicit. New files: the derived `offline-view.html`, `js/offline-inline/index-<n>.js`,
`js/offline-shells.js`, `js/offline-fetch.js`, common.js, main.js, ui.js, interaction.js, music.js, podcasts.js, tv.js,
music-skins.js, skin-surface.js, pocket-lighting.js, ipod-brick.js, wheel-config.js, glyph-pool.js, watch.js, rich-text.js,
the four `assets/skins/*.webp`, and the logo (below). Removed: nothing that the page still loads.

Measured 2026-12-03 (raw bytes, `os.path.getsize` over the candidate list at d3e4b4ad; shells estimated by the size of the
four real shells):

| Set | Files | Bytes |
|---|---|---|
| Phase 1 bundle today | 18 | 1,950,515 |
| + home stack (common, main, ui, interaction) | 4 | 1,426,631 |
| + audio players and Pocket (music, music-skins, skin-surface, pocket-lighting, ipod-brick, wheel-config, glyph-pool, podcasts) | 8 | 997,089 |
| + skin photos (`assets/skins/*.webp`) | 4 | 666,230 |
| + video (watch, rich-text, tv) | 3 | 312,299 |
| + default logos (both banners) | 2 | 130,603 |
| + derived shells (estimate: index, music, watch, podcasts) | 4 | 148,220 |
| **Proposed total** | **43** | **5,631,587 (5.37 MiB; 2,291,715 gzipped)** |
| if M1 shows remote, setup, feed-settings, prefs-sync and offline must stay | +5 | 6,024,322 (5.75 MiB) |

Growth, measured from git: the six large scripts (common, main, music, player, skin-surface, watch) plus style.css were
2,555,064 bytes at v1.254.0 (2026-09-03) and 3,824,735 at v1.413.0 (2026-12-02), about 0.42 MB a month. At that pace the
proposed bundle passes 8 MiB in about 6 months.

Proposal: TARGET 7 MiB (7,340,032; the test fails above it, so growth is looked at about every 4 months, with the number
printed in every PR as today) and HARD_CAP 16 MiB (16,777,216) in BOTH repos (the server's `build` throws above it; the
app refuses a manifest above it). 64 files stays (43 used). The phone keeps the current bundle and N-1: about 11 MB at
most today. A cap is a refusal, not a budget: 8 MiB would make the app silently fall back to the Downloads screen within
months of normal growth, which is the failure Dean would see.

Not bundled: the 119 mask icons in `/assets/icons/*.svg` (49,386 bytes; style.css:3380+) because the app refuses SVG
(security, Phase 1 gate). M1 lists which of them the offline screens show; any that matter are re-expressed through
icons.js glyphs or left blank (spike decides; no SVG enters the bundle).

**The logo as a bundle file.** The manifest lists `brand/logo-light` and `brand/logo-dark`, each exactly the bytes
`GET /logo` would serve for that variant (upload, cross-fallback, or the shipped banner), with its stored mime
(`image/png`, `image/jpeg` or `image/webp`, all on the app's allow-list; SVG is impossible because uploads refuse it).
- Composition: the base manifest is still built once at startup; the two logo entries are composed at request time from
  the files on disk, hashed and cached by (path, size, mtime), so an upload, a reset or a backup restore changes the
  manifest without hooking those three write paths. The bundle id is the hash of all path:sha lines, so a new logo is a
  new bundle id; the app fetches only the changed logo file (content-addressed).
- Absent: when neither an upload nor the shipped banner is readable, the entry is left out, and the page shows the text
  wordmark (the same degrade as online, server.js:4850-4856).
- Use: offline-boot.js sets `ft-custom-logo` and an `<img class="logo-img" src="brand/logo-<variant>">` by the current
  mode (common.js's `applyCustomLogoIfSet` HEAD fails under the responder and is a no-op offline). Never a network fetch.
- `GET /api/offline/bundle/file/<sha>` must serve the logo by hash too; the by-hash table gains the composed entries.

### E7. Pages, chrome and the findable setting

- Offline the page is the Modern home (decision 5): `ft-modern-mode` is forced on for the offline origin by offline-boot.js
  (the user's era and dark mode still apply through the mirror). The Modern chip row filters by kind (All, Videos,
  Music, Podcasts, TV); sort is newest download first.
- `html.ft-offline` rules in `css/offline.css` hide the server-only controls (decision 2): search, account menu, bell,
  queue chrome, subscribe and like and comment controls, Extras server actions, and every bottom-bar tab but Home. The
  card menu keeps "Remove download" (FileTube.data.remove, one `downloads.remove` per item, as Phase 1).
- offline-view.js shrinks to the offline glue: the "You're offline" banner and "Try the server again"
  (`offline.goOnline`), "Open FileTube" when the network returns, and the Storage panel (used per kind, cap, remove) as a
  sheet from a header "Storage" button.
- The setting (Dean could not find it): iOS changes the Downloads toolbar button to the text "Storage & Offline" and puts
  "Offline view (beta)" first on that page with one line saying what it does (iOS plan O15). FileTube's DEVICE-CHECKS
  setup line is updated to match.

### E8. Shape parity (the responder must not drift)

The responder is a second implementation of each answered route's JSON shape, so it is bound to the first:
`test/unit/offline-fetch-parity.test.js` runs each real route on the existing fixture server (the route tests' helpers)
and the responder over the equivalent snapshot, and asserts the same key set and value types per object, route by
route; a route in `ROUTES` without a parity case fails the census. When a server route gains a field the client reads, the
parity test goes red until the responder supplies it or the field is named as server-only in the test.

### E9. Phase 1 follow-ups

1. The offline page in the geometry scene matrix: `test/geometry/scenes.js` `VPM_SURFACES` (316) gains `offline-home`
   (the derived page with a fake host and a 12-row snapshot of all four kinds, ready on `#video-grid .video-card`) and
   `offline-watch`; the Phase 1 hand measurements (320, 390, 430, light and dark) become cells.
2. The skeleton never clearing without a snapshot: the 3 s wait in E2, bound by offline-page.test.js (no snapshot: the
   empty state shows after the wait, `host.ready` is sent once).
3. Plan-path comments citing `exec-plans/active/` in lib/offline/bundle-files.js:3, lib/offline/bundle.js:3,
   public/js/host-adapter.js:41, public/js/player-support.js:2, public/offline-view.html:7: point them at
   `completed/2026-12-02-offline-view.md` (offline-view.html is regenerated by E1, so its comment comes from the script).
4. The flaky iOS tests (OfflinePlayerTests, OfflineMainDocumentMeasureTests): iOS plan O17.

### E10. Compatibility

- New server, old app (v0.21.0): the bundle is 5.4 MB, under the old 8 MiB cap, so it is accepted; the old host announces
  no video or Pocket capabilities and sends no video rows, so the page shows music and podcasts with the real players and
  Pocket inert. Acceptable for a beta; once the bundle passes 8 MiB an old app falls back to the Downloads screen (ruling 4).
- Old server, new app: the Phase 1 bundle runs on the new host; the extra capabilities are unused.
- So either repo can ship first; the release notes say both are needed for the full experience.

## Measurement step (before committing to the approach)

Throwaway branches `spike/offline-full` in both repos, never merged. Each item has a number and a decision it settles.

- **M1 (FileTube, headless Chromium, Sonnet).** The derived page (E1) with the responder in record mode, under
  `connect-src 'none'`, a fake offline host and a 12-row snapshot. For each entry path (home, `/music?play=`,
  `/podcasts?play=`, `/watch.html?v=`, `/watch.html?tv=`): every URL fetched, every script error, time to first card, and
  which of remote, setup, feed-settings, prefs-sync and offline can be dropped without an error. Settles the `ROUTES`
  table (expected at most 30 routes; above 45, re-plan before building), the final file list and size, and the SVG icons
  that show. Also: does `maybeRestoreLastSession` ever fire on the offline origin, and does a router navigation complete
  without `location.assign`.
- **M2 (iOS, simulator then Dean's iPhone).** The M1 page from the custom scheme: cold start offline to first card
  (Phase 1 bar: under 2 s; above 3 s, the cut is to lazy-load watch.js and music.js through the router instead of at
  boot), memory, and the bundle fetch time for 43 files (security r2 S5 noted the per-byte read is slow).
- **M3 (FileTube).** The exact count of art URL builders (E3); above 15 sites, re-plan the art seam (a native alias
  route becomes the alternative, with its own security review).
- **M4 (iOS simulator).** The native surface and PiP in the offline web view: the hole, the picture, the docked mini player
  across a router navigation, PiP start and stop, closing the offline view with PiP up; and the owner handoff back to the
  server view.
- **M5 (iOS device, Dean).** A 1 GB downloaded video: seek to the middle, rotate to full screen, PiP, lock the phone.
- **M6 (FileTube).** The router's in-app navigation under the responder keeps the docked video playing (no full reload).

Pass: M1 has no script error that stops a view and a route count of 45 or fewer; M2 first card under 3 s on the iPhone;
M4 all steps on the simulator. A fail of M4 or M5 re-opens E4 inside this release (ruling 1: no split).

## Measurement results (2026-12-03, headless Chromium, spike/offline-full 85865dab, never merged)

Results doc: 2026-12-03-offline-full-measurements.md on the spike branch only (never merged).
- M1 PASS: 0 script errors, 0 unhandled rejections, 0 CSP violations across 5 entries and 4 router flows. 45 distinct read
  routes (at the bar): 25 answered, 20 dead probes and router prefetches. Answered: shells `/`, `/music`, `/podcasts`,
  `/watch.html` (GET and HEAD); `/api/auth/me`, `config`, `settings`, `channels`, `home`, `liked`, `watch-later/ids`,
  `music`, `podcasts/shows`, `podcasts/shows/:id/episodes`, `podcasts/episodes/:id`, `podcasts/pins`, `progress/:id`,
  `videos`, `videos/:id`, `videos/:id/comments`, `tv/episode/:id`, `tv/:show`; Pocket's menu adds `/api/music/{albums,
  artists,stations,radio}`. Writes refused (POST `/api/music/resume`, `/api/videos/:id/view`). First card 55 ms median
  (189 ms at 6x CPU throttle). remote, setup, feed-settings, prefs-sync and offline.js drop with no error.
- M3 FAIL by count (22 sites): E3 re-planned to native aliases (above).
- M6 PASS: 6 of 6 (video and TV; left by Home, history.back, FileTube.navigate): the same element keeps playing, 0 loads.
- Bundle: 45 files, 5,651,512 bytes raw (5.39 MiB), 2,318,935 gzipped; under the 7 MiB target.

Findings the build must carry (each fixed in the spike first):
1. The entry path is not a router route: the boot does `history.replaceState(null, '', '/')` before the router starts.
2. host-adapter.js loads at the end of the body, so `offline-boot.js` runs FIRST in head and reads the raw
   `window.FileTubeHost.offlinePrefs`, not `FileTube.host`.
3. The boot writes `ft-modern-mode` (forced Modern) or the home renders an empty classic page.
4. `/api/config` answers a non-empty `folders` or the "Configure media folders" welcome box shows instead of the grid.
5. `FileTube.offline` is a full stand-in (`enabled, onChange, menuEntry, runMenuAction, state, errorCopy, decorate,
   localSrcFor`, `enabled` true), not a one-method stub.
6. The 20 dead probes go in a silent known-dead list (no log per boot); any OTHER unlisted read logs once.
7. `maybeRestoreLastSession` fires on the offline origin (the host makes `appLike()` true) and did a `location.replace` to a
   deep path: the boot clears `ft-last-session` before anything reads it. Bound by a test.
8. Pocket's library reads come through music.js's menu hooks (not data-free): the four `/api/music/*` Pocket routes are
   in `ROUTES`.

Still to measure: M2 and M4 (iOS simulator), M5 (Dean's iPhone, a 1 GB video).

## Build: slices and waves

FileTube (Sonnet builders, one brief each; file sets are disjoint inside a wave):

| Slice | Files | Brief (done means) |
|---|---|---|
| F1 Derived shell and bundle | scripts/build-offline-shell.js (new), public/offline-view.html (generated), public/js/offline-inline/* (generated), public/js/offline-shells.js (generated), lib/offline/bundle-files.js, lib/offline/bundle.js, test/unit/offline-bundle.test.js, test/unit/offline-shell-derived.test.js (new) | E1, E6 list and caps (TARGET 7 MiB, HARD_CAP 16 MiB), logo composition by request with the (path,size,mtime) cache, the by-hash table, follow-up 3 for the two lib files; tests: drift, no inline script, budget printout, logo present, absent, changed (new id), served by hash |
| F2 Responder and data | public/js/offline-data.js, public/js/offline-fetch.js (new), test/unit/offline-fetch-parity.test.js (new), test/unit/offline-seam-census.test.js (new), test/helpers/offline-page.js | E2: `ROUTES` from M1, never calls the real fetch (bound by a net-recording test), 3 s first-snapshot wait, video and TV rows, `FileTube.offline.localSrcFor`, `artUrl`; E8 parity per route |
| F3 (dropped after M3) | none | the art seam moved to native aliases (E3, iOS O20) |
| F4 Schema and docs | docs/references/native-bridge.v1.schema.json (x-revision 3), public/js/host-adapter.js (schema mirror; follow-up 3 comment), public/js/player-support.js (comment), public/js/prefs-sync.js (six Pocket keys mirrored), test/unit/native-bridge-contract.test.js, docs/references/native-bridge.md, offline-api.md, ios-host.md (dated addendum) | E5 exactly; the contract test holds host-adapter to the schema |
| F5 Offline chrome | public/css/offline.css, public/js/offline-boot.js, public/js/offline-view.js, test/unit/offline-page.test.js, test/unit/offline-ui.test.js | E7 and follow-up 2: forced Modern, chips, hidden server controls, banner, Storage sheet, logo img, skeleton timeout |
| F6 Scenes and release | test/geometry/scenes.js, docs/DEVICE-CHECKS.md, ROADMAP.md, docs/releases.json, package.json | follow-up 1, device checks below, the release ceremony |

Waves: **W1** F1, F2, F4 in parallel (disjoint files; F2 uses the M1 route list).
**W2** F5 (needs F1's generated page and F2's data). **W3** F6, then the gate.

iOS slices and waves are in the iOS plan (I1 to I6); its W1 runs beside FileTube's W1. The device run needs both.

## Gate plan

Full gate in both repos (the offline table widens; the bundle content changes; a destructive path, remove, stays).
- **Adversary** (always): try to make the offline page reach the network (the responder, a script that saves the real
  fetch before offline-fetch.js runs, XHR, sendBeacon, EventSource, WebSocket, image beacons to another origin are blocked
  by `img-src 'self'`); try to make `video.surface` or `video.pip` act on a server-loaded or non-catalogue item; PiP
  surviving the offline view's close; an online page that loads an offline file; drift between the derived shell and
  index.html; logo path or mime injection (only two fixed paths, three mimes); setting off not equal to v0.21.0.
- **QA**: mutation-bind the art seam fixture, the responder never-calls-fetch test, the 3 s wait, parity per route, the logo
  id change, the cap numbers, the derived-shell drift test, the new scene cells; Node 22 suite; the full iOS suite with
  the two flaky tests green three runs in a row.
- **Security-brief** (required): the offline message table delta (E5, iOS O13), the scheme handler (no route added; confirm
  `/media` for video kinds and that the logo is only a bundle file), the bundle (new files, the 16 MiB cap, the request-time
  logo composition and its cache), and the CSP (unchanged; confirm `connect-src 'none'` still covers every new path,
  including the router's shell fetch, which the responder answers).

## Device checks for Dean (iPhone, setting ON, after both releases)

Setup: Downloads, "Storage & Offline", "Offline view (beta)" on; open FileTube once online; have downloaded at least an
album, a podcast episode, a video and a TV episode; upload a logo in Settings first if you want to check it.
- D1 Find the setting: Downloads shows a "Storage & Offline" button; the switch is the first thing on that page.
- D2 Looks like FileTube: Airplane mode, quit, open: the Modern home with your logo, your era and dark mode, cards for
  everything on the phone and nothing else, the chips filter by kind, under 2 s (3 s at most).
- D3 Music: tap a song: the same Now Playing as online with your skin; Pocket opens and looks the same (sticker,
  sideways, lighting); lock screen controls; 5 minutes locked keeps playing and advances.
- D4 Video: tap a downloaded video: FileTube's watch page, the picture plays, rotate to full screen, PiP, the mini player
  stays when you go back to Home; a TV episode the same.
- D5 Nothing leaks: no search, likes, subscribe, comments or other tabs; Try the server again works; with the switch OFF
  everything is exactly as v0.21.0.
- D6 Logo change: change the logo online, open FileTube, go offline: the new logo shows.

## Risks and the cut line

1. Running common.js and the full view stack offline (5.4 MB, about 95 globals, boot side effects: router, restore-last-session, injectors) under `connect-src 'none'`: failure modes and parse time on the phone are unmeasured until M1/M2.
2. The responder is a second implementation of 20 to 45 route shapes; parity tests bind it, but every online API change
   to those routes now costs a parity update.
3. The native picture in a second web view (single-owner engine hooks, PiP across the offline view's close) and the
   first widening of the offline table to video types.

Cut line, in order, if the measurement step or the build runs long (video and TV are not cuttable, ruling 1): (1) the Podcasts page path (podcast cards open the player's
expanded view as in Phase 1); (2) the skin photos (Pocket's photographic boards fall back to the drawn ones). The home grid,
the music Now Playing with skins and Pocket, the logo, the findable setting and the follow-ups are not cut.

## Not in this release

The Music, Podcasts and TV library pages (decision 5), search, likes, subscriptions, comments, radio, play counts,
subtitles (decision 3), storyboard previews, the custom sticker image, downloads started offline, a service worker, a
native close button.

## Gate

pending
Gate: APPROVED r1 @4bbae528+ios@edd53c0 - security-brief (L1 a closed OfflineWebHost still dispatches during the PiP end wait (up to 2 s): an audio.load re-arms an offline session and video.surface/pip start then pass the guard; I1 the displaced server host's video.pip/video.surface are not gated on picture ownership (suspicion, unverified); I2 recordPosition carries a device-clock future at forward by 1 ms per write, not page-controllable; I3 logo stat-then-read lets a swapped file exceed LOGO_MAX_BYTES and an over-cap compose 500s, admin-only; table delta, scheme aliases, CSP and derived page, logo mimes and paths, Pocket prefs clean; no CRITICAL or HIGH)
Gate: APPROVED r2 @95a48e40+ios@3dcc42a - security-brief (L1 I1 I3 verified fixed: a closed offline host drops all but a pip stop, the server host drops video.surface and pip start while a guest owns the picture (setting off unchanged), the logo cap holds on the bytes read; showId and resolvedShowId only compare against done rows of the current origin's store, the artwork path is parsed for an id and never read, art is still served by stem; manifest showId comes after each route's visibility check; new I4 showId is not length-capped native-side, so an over-512 id drops that row on the page (availability only); no other change on the named surfaces; no CRITICAL or HIGH)
Gate: CHANGES r1 @9ccdd56a+ios@a4895eb - adversary (2W 4S: W1 podcast and TV show ids from parentId are wrong in production (podcast rows never carry a parentId, a TV parentId is a SEASON id): every /podcastart 404s offline (Phase 1 showed podcast art), each TV season is its own show, single-added episodes get no poster; the parity and alias tests use impossible fixtures; W2 downloads.remove of the video playing in PiP stops the engine and deletes the file but never ends PiP; S1 VPM ALLOW (.ui-scrim.is-open, tab hit inside an allowed layer) loosens every online cell; S2 OfflinePlayer epoch guard survives its own test (mutant green); S3 the icons-inline-inject exemption reason is false (index-3.js injects, not offline-boot.js); S4 the security-brief line binds ios@edd53c0, ba9a73b landed after)
Gate: CHANGES r1 @9ccdd56a+ios@a4895eb - qa (0 CRITICAL, 2 WARNING, 6 SUGGESTION; W1 the six Pocket keys in offline-boot.js MIRROR_KEYS are unbound: dropping ft-pocket-lighting there leaves 40 of 40 offline-page and adapter tests green, so the offline page silently loses the user's Pocket prefs; W2 /podcastart and /tvposter key on parentId but a podcastEpisode row never has one and a tvEpisode parentId is a season id (ParentKind is album or tvSeason), so offline podcast art 404s and the alias and parity tests pass on impossible fixtures (concurs with adversary W1); S1 StoragePage footer still says music and podcasts only; S2 the "Storage & Offline" label is unbound (mutant to "Storage" green in DownloadsScreenTests); S3 about 10 plan-path comments per repo cite active/ and dangle after the close move (derived shells embed one); S4 search-history-api.test.js:104 same-millisecond flake, failed 1 of 4 runs, a Phase 1 S4 still open; S5 both plans front matter says status Design and gate pending and the Gate plan still names the art seam fixture; S6 verbatim &mdash; in the derived watch shell; suites: FileTube 13705 tests 13680 pass 15 fail 10 skipped (14 in the known local set, plus S4); iOS 752 of 752 three runs in a row; Store and generic Release builds succeed, 14 of 14 versions 0.22.0 / 32, no new Swift warnings)
Gate: APPROVED r2 @95a48e40+ios@3dcc42a - adversary (r1 W1 W2 S1 S2 S3 S4 fixed; all bound by mutation: showId on both sides, server manifest, adapter, legacy TV and podcast derivation, pip.end on remove, closed-host drop (L1), server picture gate surface and pip (I1), epoch guard. 2 new S, not blocking: S5 the VPM tab-allowance scoping is unbound (mutant reverting `o.storage && allowed(hit)` stays green: the new test is landscape, so no tabs); S6 stale comments: shell-census.js:9-10 still says offline-boot.js injects the sprite, and offline-fetch.js showIdOf says legacy podcast art 404s, but iOS resolvedShowId derives it from /podcastart)
Gate: APPROVED r2 @95a48e40+ios@3dcc42a - qa (0 CRITICAL, 0 WARNING, 1 SUGGESTION; r1 W1 fixed (84e2e95e: dropping ft-pocket-lighting from offline-boot MIRROR_KEYS now fails the 13-key test, mutant killed); W2 fixed (a003d7df and 2e54a9e: real showId in manifest, libraryRow and aliases, with a derived fallback for rows saved before it); S1 S2 S3 fixed (footer names videos and TV, DownloadsScreen.storageTitle asserted, no active/ plan citation left in code in either repo); S4 S6 accepted, S5 at close-out; schema pin byte-identical; podcasts-api.test.js 1042 confirmed an unrelated flake (v1.71 T5 recent-listening updatedAt ordering, failed 4 of 12 alone runs, files untouched by the branch); iOS full run at 3dcc42a 759 pass 1 fail, the failure OfflinePlayerTests.playingWritesPositionsAndFollowsTheAlbum at the 0.3 s paused-position tolerance (0.436 under load), passes alone 3 of 3 (14 of 14 each); S7 widen that 0.3 s tolerance in OfflinePlayerTests like the 0.25 s end window)
Gate: APPROVED r3 @44e336fc+ios@ce82e5f - security-brief (I4 verified fixed: LibrarySnapshot omits a resolvedShowId over 512 code points, never truncates; residual note: the page counts UTF-16 units, so a non-ASCII id near the limit could still drop its row, availability only; the rest of the delta is a test, a geometry test and comments; nothing else on the named surfaces changed; no CRITICAL or HIGH)
Gate: APPROVED r3 @44e336fc+ios@ce82e5f - adversary (S5 fixed and bound (reverting the tab-allowance scoping now fails geometry-checks 1 of 32); S6 both comments now true; be3c338 does not weaken the pause check but it never bound the pause write, before or after: 1 new S, not blocking: S7 OfflinePlayerTests.playingWritesPositionsAndFollowsTheAlbum stays green with the write in pause() deleted and with writePosition using the model currentTime, because the pause lands right after a tick whose write already matches; bind it by letting the AVPlayer time move past the last write before pausing)
Gate: APPROVED r3 @44e336fc+ios@ce82e5f - qa (0 CRITICAL, 0 WARNING, 0 SUGGESTION; r2 S7 fixed at be3c338 (pause check against the AVPlayer time at pause, 0.05 tolerance); targeted at ce82e5f: OfflinePlayerTests, LibraryFeedTests and OfflinePrefsStoreTests 28 of 28, Store and generic iOS Release builds succeed; FileTube geometry-checks 32 of 32 and VPM 61 of 61 at 44e336fc; the AVAudioPlayingTests run8 failure is in files the branch does not touch and passed alone 3 of 3 per the coordinator, not re-run by me; full suites not re-run)

## Close-out
Shipped in v1.414.0 (with filetube-ios v0.22.0) behind the app setting "Offline view (beta)", off by default. All three seats
APPROVED r3 at 44e336fc (FileTube) + ce82e5f (iOS). Bookkeeping after approval, no re-check per RELEASING.md;
`git diff --name-only 44e336fc..HEAD` before this commit:
```
docs/exec-plans/active/2026-12-03-offline-view-full.md
```
Suites at the approved shas: FileTube `npm test` (95a48e40, later deltas test and comments only) 13708 tests, 13684 pass, 14 fail,
10 skipped: the known local set (NFC/NFD 4, pre-extract-audio 1, ytdlp exit-grace 7, the docs hook 1) plus podcasts-api 1042
(a same-millisecond flake, fails about 1 in 3 alone, untouched by this branch). iOS at ce82e5f three full runs: 760/761
(AVAudioPlayingTests.playingToTheEndOfTheFileFiresNothingAndEndsOnce, untouched by this branch, 3 of 3 alone), 761/761, 761/761.

Disclosed (not fixed here):
- The server's progress clock correction includes each request's transit time, so two events for one item in different
  batches can order wrongly when the first batch was slower than the gap between them (rare: the app sends one flush at a
  time and keeps the latest event per item). Only a server change removes it (follow-up).
- Found and fixed during this work in Phase 1 code (iOS): a seek that landed after an item's end overwrote the finished
  position, and same-millisecond writes tied on the server.
- OfflinePlayerTests never bound the pause write itself (two mutants survive, adversary r3 S7; follow-up).
- The page counts a showId's length in UTF-16 units, native in code points: a non-ASCII id near 512 can drop its row
  (availability only; server ids are ASCII).
- search-history-api (Phase 1 S4) and podcasts-api 1042 same-millisecond flakes stay open; watch.html's `&mdash;` in a
  message hidden offline (QA r1 S6) is left at its source.
- Not device-verified: PiP on an iPhone (simulator has none; iPad simulator only), the 1 GB video, 5 minutes locked, timings.
