# The offline playback API (the iOS app's reference)

What the FileTube app (`filetube-ios`) is written against for offline playback: pairing a phone, the download manifest,
the file route, the catalogue re-check and the offline position sync. Shipped in v1.387.0 (the server half of
[ios-offline.md](ios-offline.md)); the bridge messages the web uses to ask the app for downloads are in
[native-bridge.md](native-bridge.md). Words: the feature is "offline playback" ("Make available offline", "Remove offline
copy", the "Offline" badge); "Downloaded" means the server has a podcast file, "Save to device" is the browser save.

The app requires iOS 18. Every row of the playability table below was measured on an iPhone XS (iOS 18.7.10) and an iPhone
15 Pro (iOS 27.0.1), in AVPlayer from a local file and in the web view through the app's URL scheme. The app still checks
`AVURLAsset.isPlayable` after each download and reports `failed` (error `other`) for a file a future iOS cannot play.

## 1. Pairing: the per-device token

Pairing happens ONCE, from the signed-in web view: native code asks for the account password in its own prompt and posts it
with the web view's cookies (no secret crosses the JS bridge). The token comes back once and goes into the Keychain.

`POST /api/devices` (cookie session only; `Content-Type: application/json`)

```json
{ "name": "Dean's iPhone", "platform": "ios", "password": "..." }
```

`name` is the user's choice in the pairing prompt (prefilled "iPhone"): since iOS 16 `UIDevice.name` is just "iPhone" without
a special entitlement, so the app never reads a device name.

- `201 { id, token, name, platform, createdAt }`. `token` is `ftd_` + 43 url-safe characters; it is shown exactly once.
- `401 { error: "That password is not right." }` (the login rate bucket applies: 8 tries, then 429 with `retryAfterSec`).
- `400` a bad `name` (1..64 characters) or `platform` (only `ios`); `415` a body that is not JSON; `409 { error: "too many
  devices" }` past 20 live tokens for the account; `403 { error: "not available to devices" }` when the request itself came in
  on a device token (a token never mints a token).

The header from then on: `Authorization: Bearer ftd_...`. Only a Bearer value starting `ftd_` is read as a device token; the
token is stored on the server as its sha256 only.

Answers the app keys on, for every route below:

| Status | Body | Meaning | What the app does |
|---|---|---|---|
| `401` | `{ "error": "device token revoked", "deviceRevoked": true }` | unknown token, revoked in Settings, "Remove all devices", the account's password changed, the account disabled or deleted, or 180 days unused | every unfinished item becomes `failed` + `revoked` and the app offers to pair again; FINISHED copies stay on the phone and keep playing offline until the user re-pairs or deletes them (Dean's ruling, 2026-10-11: the server cannot reach them, and deleting them would lose what a merely re-paired phone had); after re-pairing the app runs the status check (section 4) BEFORE resuming downloads, so a restriction changed while unpaired removes what it must |
| `403` | `{ "error": "not available to devices" }` | a valid token on a route outside its scope (anything but the routes here, the byte and art routes the manifest names, `GET /api/auth/me` and `GET /api/host-info`) | an app bug; never retry |
| `404` | the route's own neutral body | the item does not exist OR this account cannot see it (indistinguishable by design) | the copy is deleted, then a `none` delta to the web |
| `409` | `{ "error": "not on server yet" }` | a podcast episode the server has not downloaded | `failed` + `notOnServer`; re-tried at each launch's status check and when the item is next added |
| `409` | `{ "error": "not playable on this device", "reason": "..." }` | the file cannot be served in a form iOS plays (see section 3) | terminal: `failed` + `notPlayable`, never retried (the app reports the same error when its own `AVURLAsset.isPlayable` check fails after a download) |
| `429` | `{ "error": "too many attempts", "retryAfterSec": n }` | 30 UNKNOWN tokens from one address in 10 minutes (a valid token is never blocked; a token revoked, removed or expired in the last 24 hours answers 401 and is not counted, so a removed phone's queued requests cannot block a second phone behind the same address) | stays `queued`, retried after `retryAfterSec` |
| `503` | `{ "error": "transcoding" }` + `Retry-After: 60` | a needed transcode is not cached yet; it has been queued | stays `queued` (no error), retried after the header's seconds |

Revocation is live: a revoke, a password change, a disable or a delete also ENDS any download the device has open at that
moment (the stream closes short). A token unused for 180 days is dead; every use slides it. Re-enabling a disabled account
restores its devices. A users-replacing restore of a backup drops every device row, so every phone pairs again (tokens never
ride backup bundles). Logout in the web view does NOT revoke devices.

Settings > Account > Devices lists the account's devices (name, added, last used) with Remove; an admin sees and removes any
user's devices from the Users panel, including "Remove all devices".

## 2. The download manifest

`GET /api/offline/manifest?kind=<kind>&id=<id>` (device token or cookie)

`kind`: `track` | `album` | `podcastEpisode` | `video` | `tvEpisode` | `tvSeason` (add-only). Ids:

- `track`: a native music track's id, a library audio item's media id (an audio file shown in Music), or a chapter row
  `<mediaId>::c<n>`. A chapter row answers with its PARENT file, once, with the file's chapters. The WEB owns the chapter
  mapping: public/js/offline.js reads and sends the parent id (`<mediaId>`) for any chapter row, so the app only ever
  receives, downloads and reports the parent (the manifest's item id); the server still resolves a chapter id if one arrives.
- `album`: the album key the album page uses (`<album artist or artist>` + U+001F + `<album>`, `albumKeyFor` in
  lib/music/store.js); the manifest lists the album's visible tracks in album order (a chaptered file is one item).
- `podcastEpisode`: the episode id. `video`: the media id. `tvEpisode`: the episode id.
- `tvSeason`: `<showId>:<season key>`, the key being the season number, or `x` for Extras (episodes with no season).

Response `200 { kind, id, title, items: [ item... ] }`; a single-item kind has one item, an album or season its visible
members in order. A hidden or missing single item is a neutral `404`; a collection silently OMITS members this account cannot
see and is `404` only when none remain. `400` for a bad kind or id.

Each item:

```json
{
  "kind": "video", "id": "3f2a...", "title": "Cartoon", "subtitle": "Kids Channel",
  "album": null, "trackNumber": null, "season": null, "episode": null, "durationSec": 1234,
  "file": { "url": "/api/offline/file/video/3f2a...", "bytes": 734003200, "mime": "video/mp4",
            "fingerprint": "734003200-1760000000000", "ready": true, "playable": true },
  "artwork": { "url": "/thumbnail/3f2a..." },
  "chapters": [ { "startSec": 0, "title": "Intro" } ],
  "subtitles": [ { "lang": "und", "label": "Subtitles", "url": "/api/subtitles/3f2a..." } ],
  "progress": { "positionSec": 42.5, "durationSec": 1234, "updatedAt": "2026-10-11T20:00:00.000Z" },
  "finished": false
}
```

- `subtitle` is the artist (tracks), the show (podcasts, TV) or the channel (videos). `season` / `episode` only for TV;
  `album` / `trackNumber` only for tracks. `artwork` is `null` when there is none. `chapters` come from the file (videos
  and library audio; manual edits win); `subtitles` only for videos with a sidecar (TV has none today).
- `showId` (add-only, optional): the podcast subscription id (`podcastEpisode`) or the TV show id (`tvEpisode`); absent
  for every other kind. A podcast episode has no `parentId` on the phone and a TV episode's is a season id, so the
  offline page uses `showId` to group shows and to reach `/podcastart/<id>` and `/tvposter/<id>`.
- `progress` is this account's saved position (`null` when never played); `finished` is the watched / played latch
  (always `false` for music, which has no latch).
- `file.fingerprint` is `<bytes>-<mtime ms>` of the SOURCE file, even when the file route serves a transcode: a transcode
  cache eviction never reads as "changed". `file.bytes` is the size the file route will serve when known (`null` while a
  transcode is pending), `file.mime` its type (the app sends it as Content-Type through its scheme; WebKit sniffs anyway).
- `file.ready` is `false` while a needed transcode is not cached yet (the file route queues it; retry later);
  `file.playable` is `false`, with a `reason`, when iOS can play neither the original nor any transcode.
- Ids are md5(path): a moved or renamed file gets a NEW id, and its offline copy reads as gone (404) at the next check.

## 3. The file route and the iOS playability rule

`GET /api/offline/file/<kind>/<id>` (`kind` a single-item kind) serves the file the rule picks, through `res.sendFile`: full
Range support including suffix ranges, `ETag`, `Last-Modified`, `If-Range`, `HEAD`; `Cache-Control: private, no-store`;
the manifest's mime as `Content-Type`. iOS background downloads resume from resume data, which needs the validator: a
transcode cache eviction between two resumes changes the ETag, and the app restarts that one file (the source fingerprint is
unchanged, so nothing else re-downloads). A served transcode is marked live, so the cache's LRU sweep leaves it alone while
the download runs.

The rule (lib/offline/playable.js, one pure function):

| Kind | Served as the ORIGINAL when | Otherwise |
|---|---|---|
| `video`, `tvEpisode` | container `.mp4` / `.m4v` / `.mov`, video `h264` (or `hevc` tagged `hvc1`), audio `aac` / `mp3` / `alac` / `flac` / `ac3` / `eac3` / `pcm*` / `opus` (or an unprobed codec) | the existing H.264 + AAC MP4 transcode (`503 transcoding` until cached); `409 not playable` when ffmpeg is absent or the transcode already failed |
| `track` (native), library audio | container `.m4a` / `.mp3` / `.aac` / `.flac` / `.wav` / `.caf` / `.ogg` / `.oga` / `.opus` (or an mp4-family container), audio codec as above or `vorbis` | `409 not playable` (`reason: container` or `audioCodec`); audio is never transcoded (ALAC and FLAC stay lossless) |
| `podcastEpisode` | extension `.mp3` / `.m4a` / `.aac` / `.mp4` / `.ogg` / `.oga` / `.opus` / `.flac` / `.wav` (no stored codec) | `409 not playable` |

A failed transcode is terminal: `409 { "reason": "transcodeFailed" }` on every later request, never a `503` loop. For a
`video` the failure is stored with the item; for a `tvEpisode` the server remembers it in memory, so a server restart tries
that episode once more (the app sees one more `503`, then the `409` again if it fails again).

Device results behind the table (2026-10-11/12): mp4 h264 + aac / eac3, mp4 hevc `hvc1`, mov h264 + pcm, m4v h264 + ac3,
m4a alac, m4a aac, mp3, flac, wav, ADTS aac, caf, mp4 h264 + opus, ogg vorbis and .opus all PLAY; mp4 hevc `hev1` (a
black, silent-picture video), mkv and webm are refused and take the transcode side. One test artifact worth knowing: on iOS
27 a MUTED `<audio>` element loads mp3, flac, ADTS aac, ogg and opus but its time never advances; FileTube's player plays
unmuted, so it is unaffected. The HEVC codec TAG is not in the server's index: the manifest runs one lazy, cached ffprobe for
an HEVC item; an unknown tag takes the transcode side.

## 4. The catalogue re-check

`POST /api/offline/status { "items": [ { "kind", "id", "fingerprint" } ] }` (at most 500 items, single-item kinds)

`200 { "items": [ { "kind", "id", "state": "ok" | "changed" | "gone" } ] }` in request order. `gone` = deleted, moved
(a new id) or now hidden from this account: the app REMOVES the copy (the restriction must win on the phone too) and sends a
`none` delta. `changed` = a new source fingerprint: the app offers to refresh in its own Downloads screen and keeps playing the
old copy until the user does (no bridge state for it; the web keeps showing Offline). One call on launch re-checks the whole
catalogue. `400` for a bad shape.

## 5. The offline position sync

`POST /api/offline/progress` (device token or cookie)

```json
{ "sentAt": 1760230000000,
  "events": [ { "kind": "video", "id": "3f2a...", "positionSec": 612.4, "durationSec": 1234, "at": 1760229000000, "finished": false } ] }
```

At most 200 events. `kind` is `track` | `podcastEpisode` | `video` | `tvEpisode` (a chapter row id writes its parent
file's position); `at` is the epoch ms when the position was reached ON THE PHONE; `sentAt` the phone's clock when this
request is sent; `finished: true` sets the item's watched / played latch (sticky) whatever the comparison says.

**The request is a normal foreground request whose body is built immediately before it is sent, never an iOS background
upload task**: a background upload fixes the body, `sentAt` included, when the task is created, and iOS may send it hours
later; the server would read that delay as clock skew and push old events past newer laptop writes. The app re-stamps every
retry. A batch whose `sentAt` is more than 5 minutes AHEAD of server time is refused with `400 { "error": "restamp" }`;
the app re-stamps and retries (a phone whose clock is far ahead cannot sync until its clock is fixed).

The rule, per event, in order:

1. Clock correction: `skew = serverNow - sentAt`, `atServer = min(at + skew, serverNow)`. A phone minutes or years BEHIND
   compares correctly; residual error = network latency plus any clock change on the phone between `at` and `sentAt`.
2. The numbers are checked (finite, `positionSec >= 0`, `durationSec > 0`, position at most one second past the duration,
   `at` between 0 and `sentAt` plus 5 minutes): `{ "applied": false, "reason": "invalid" }` otherwise. An invalid event
   never fails the batch (the answer is still 200 with every result in place).
3. The item is resolved through this account's visibility: hidden or missing = `{ "applied": false, "reason": "gone" }`.
4. NEWER WINS: the event lands only when `atServer` is strictly later than the stored position's `updatedAt` (a missing or
   unparsable stored stamp is the oldest possible); else `{ "applied": false, "reason": "older", "stored": { positionSec,
   durationSec, updatedAt } }`. Not forward-only: a rewind on the phone that is newer than the server's position is real
   intent and wins. The comparison includes the server's own write buffer (an online ping not yet flushed), so a laptop
   position seconds old is never overwritten by an older phone position.
5. The stored stamp becomes `atServer` as an ISO string (never the phone's string), and the same consequences an online
   play reaching that position has: the watched latch at 90% (videos, TV) or the played latch at 95% (podcasts), and a
   finished video or episode leaves Watch later. No presence is announced (an offline replay never shows as "playing now").

`200 { "results": [ ... ] }` in event order, one `{ kind, id, applied: true, updatedAt }` or a refusal per event; a refusal is
not an error (the app drops refused events from its queue). Replaying a batch changes no position (the strict rule; a
replayed stamp can move by the request latency). Not synced in this release: music play counts.

## 6. The byte and art routes a device token may reach

`GET /track/:id`, `/episode/:id`, `/video/:id`, `/tvepisode/:id` (the web player's byte routes, for playing online from the
server), `/albumart/:id`, `/thumbnail/:id`, `/tvthumb/:id`, `/tvposter/:showId`, `/podcastart/:subId`,
`/api/subtitles/:id`, plus `GET /api/auth/me` and `GET /api/host-info`. Since v1.397.0 (native audio) also `GET /api/music/radio`
(the native queue's radio picks, the same query the web sends: `seed`, `count`, `exclude`, `queued`, `widen`; the station-seed rate
limit applies to a phone too), `POST /api/music/progress`, `POST /api/progress`, `POST /api/podcasts/progress` and `POST /api/music/plays`
(the SAME online routes the web posts to, with the web's bodies: `{ id, position | timestamp, duration }`, `{ id, timestamp, duration }`,
`{ episodeId, position, duration }`, `{ events: [{ id, kind: 'play' | 'skip' | 'finish' }] }`; a hidden track is a neutral 404),
`POST /api/devices/media-token` (section 8), and since v1.398.0 (native video audio) `POST /api/tv/progress` (`{ id, timestamp, duration }`,
the TV episode's own progress route; a hidden episode is a neutral 404). Everything else is `403` (`POST /api/music/resume`, the web's own record of what was
opened, included). Every one applies this account's restrictions exactly as a browser session does (a kid's phone cannot fetch a
hidden file's bytes or art, count a play on it, or get it as a radio pick).

## Telling the web an add failed

When a `downloads.add` cannot produce any member (a container) or cannot start (a single item that never reached a `download`
event), send the page `downloadsAddFailed { kind, id, error }` once: `kind` and `id` as the web sent them, `error` from the
`download` error enum (`network`, `storageFull`, `revoked`, `notOnServer`, `notReady`, `notPlayable`, `other`). The page shows
that reason on the item's menu; tapping again is a new add. Do not send it for an item that did reach a `download` event (that
item reports `failed` itself). Contract: docs/references/native-bridge.md section 3.

## 7. Disclosed limits

- Ids are md5(path): moves and renames read as gone. A transcode cache eviction (5 GB LRU by default) changes a served
  transcode's ETag; the app restarts that file. Re-enabling a disabled account restores its devices.
- Cleanup suggestions date watched items by `updatedAt`, so an item finished offline long ago is suggested sooner
  (suggestions only). A restored backup keeps any far-future stamp it carried and blocks offline sync for that item until the
  next online write.
- TV has no subtitle sidecar route; music play counts are not synced; books are not offline items.

## 8. The media token (native audio, v1.397.0)

The native audio engine (AVPlayer) fetches audio bytes and artwork itself and cannot send the web view's cookies or a
custom header on an `AVURLAsset`, so it carries a short-lived MEDIA token in the query. The contract native builds the URLs
against is docs/references/native-bridge.md (the `nativeAudio` capability: an Item's `src` and `artworkSrc` are
server-relative paths).

`POST /api/devices/media-token` (device token ONLY: `Authorization: Bearer ftd_...`, platform `ios`; no body)

- `200 { "token": "ftm_...", "expiresAt": "2026-10-28T09:00:00.000Z" }` (`Cache-Control: no-store`). The token lives about
  6 hours and is bound to this account, this device row and the account's device epoch; nothing is stored on the server, so
  there is nothing to list or revoke on its own: it dies with the device.
- `401 { "error": "device token revoked", "deviceRevoked": true }`: the device token is unknown, revoked, epoch-stale (a
  password change, "Remove all devices"), the account is disabled or deleted, or the device was unused for 180 days. Nothing
  is minted. This is the answer native keys on: AVPlayer sees only the STATUS of a failed byte or art request, so on ANY
  `401` there native calls this route and lets its answer decide (a `200` = a fresh token, rebuild the URLs and retry; a
  `401 deviceRevoked` = surface `revoked`, as for a download).
- `403 { "error": "device token required" }`: a cookie session (the web view) can never mint one; `401 { "error": "media
  token not accepted here", "mediaTokenScope": true }`: a media token can never mint one (the gate refuses `mt` on a POST).
- `429 { "error": "too many attempts", "retryAfterSec": n }`: more than 6 mints in a minute from ONE device (a token
  bucket per device row, refilling one every 10 seconds); a sibling device is untouched. A native bug that loops
  mint -> rebuild -> 401 must back off by `retryAfterSec`.

Using it: append `mt=<token>` to the query of the Item's `src` or `artworkSrc` (`/api/offline/file/track/<id>?mt=...`,
`/albumart/<id>?s=600&mt=...`). It is accepted ONLY on `GET` / `HEAD` of `/api/offline/file/track/:id`,
`/api/offline/file/podcastEpisode/:id`, `/albumart/:id` and `/podcastart/:subId`, and since v1.398.0 (native video audio: the
`nativeVideoAudio` capability) also `/api/offline/file/video/:id`, `/api/offline/file/tvEpisode/:id`, `/thumbnail/:id` and
`/tvthumb/:id`, with this account's restrictions exactly as a
browser session (a hidden track, show, video or episode is a neutral `404`). Anywhere else (`/video`, `/tvepisode`, `/track`, the
manifest, any API),
or with any other method, a request carrying `mt` is `401 { "error": "media token not accepted here", "mediaTokenScope": true }`
whatever else it carries: it never falls through to a cookie, never redirects (a `Location` would echo it) and never sets a
cookie. Do not send `Authorization` with it; do not follow a redirect to another origin with it (the server sends none).

The byte and art routes' own `401` bodies (for the web and the logs; native only needs the status):

| Body | Meaning |
|---|---|
| `{ "error": "media token expired", "mediaTokenExpired": true }` | the token's 6 hours are over, OR the token never existed (a forgery, a garbage value, a device token in the query): the two answer the SAME, so a bad token learns nothing. Re-mint. |
| `{ "error": "device token revoked", "deviceRevoked": true }` | the token is genuine but its device row is gone, epoch-stale, or the account is disabled or deleted. The mint answers the same. |

Revocation is live for the token's open streams too: a device removed, "Remove all devices", a password change, a disable or
a delete ENDS any byte request the media token has open at that moment (the stream closes short), like a device-token
download. Expiry does not cut an open stream (the token was checked when the request started; a 6 h stream is a
`Range` request's lifetime, not the token's). The token is never written to a log line (`mt=[redacted]`).

## 9. The offline bundle (v1.413.0)

The offline page the app saves ([native-bridge.md](native-bridge.md) section 7). DEVICE TOKEN ONLY (`Authorization: Bearer ftd_...`): a cookie
session, a media token and a shortcut token answer `403 { "error": "not available to devices" }`, so a browser never reaches them. Both are listed
in the device scope (lib/auth/device-scope.js).

`GET /api/offline/bundle` returns the manifest, `Cache-Control: no-store`, `ETag` = the bundle id (a matching `If-None-Match` answers `304`):

```json
{ "bundle": 1, "id": "<sha256 of the sorted path:sha256 lines>", "version": "1.413.0", "bridge": { "min": 1, "max": 1 }, "data": 1,
  "entry": "offline-view.html", "files": [ { "path": "js/player.js", "sha256": "<hex>", "bytes": 689454, "mime": "text/javascript; charset=utf-8" } ],
  "totalBytes": 1950000 }
```

`bridge` is the range of bridge contract versions the page speaks and `data` the `librarySnapshot` data version it reads: the app refuses a bundle whose
range excludes its own and keeps the native Downloads screen. Paths are relative, `[a-z0-9._/-]` only, no `..`, no leading `/`. The app refuses a
manifest with more than 64 files, a total over 8 MiB, an entry that is not listed, or a bad path or hash. The server builds the manifest once at startup from
`lib/offline/bundle-files.js` (an explicit list, never a glob) and keeps it in memory; `test/unit/offline-bundle.test.js` binds the list to the page's own
tags, the 3 MB target and the cap, and prints the total.

`GET /api/offline/bundle/file/<sha256>` returns one listed file by its hash, `Cache-Control: private, max-age=31536000, immutable`, `Content-Type`
from the manifest. Content-addressed: an unchanged file is never fetched twice across versions. An unknown or malformed hash is `404`.

The app fetches the manifest after each successful load of the server's page (a `304` when nothing changed), then any file it does not hold, checks every file's size
and SHA-256 as it is written, and swaps the whole set in atomically (the previous bundle stays until the next swap).

### The bundle logo and the art aliases (offline view, full)

The logo is a bundle FILE, not a route: the manifest lists `brand/logo-light` and `brand/logo-dark` (the server's custom logo when one is set, else the
built-in one; `image/png`, `image/jpeg` or `image/webp`, composed by request and cached by path, size and mtime, so a changed logo is a new bundle id) and
`GET /api/offline/bundle/file/<sha256>` serves it by hash like any other entry. The offline page sets `<img class="logo-img" src="brand/logo-<variant>">`
from the current mode and never fetches the network. The size caps in the plan are a 7 MiB target and a 16 MiB hard cap (the "8 MiB" above is the earlier cap).

Artwork has no server route and no bridge type: the app's scheme handler answers five same-origin paths on `filetube-offline://app` from the phone's own art
(query ignored, `done` rows of this origin only, anything else is a 404): `/thumbnail/:id` (the row with that id), `/albumart/:id` (a track id),
`/tvthumb/:id` (a tvEpisode id), `/podcastart/:subId` (the first done podcastEpisode row whose `parentId` is that subscription) and `/tvposter/:showId` (the
first done tvEpisode row whose `parentId` is that show). These are the SAME paths the online pages build (section 6), so the online code is unchanged.
Storyboard previews have no offline source.

The Pocket sticker is the one PER-USER bundle file: when the device token's own user has uploaded a sticker, the manifest lists `brand/sticker` (the
bytes `GET /api/me/sticker` serves; raster only, `image/png`, `image/jpeg` or `image/webp` by the server's magic-byte sniffers, never SVG; at most the
1 MiB sticker cap, checked on the stat and on the bytes read). It is composed per request for that token's user and cached by user, path, size and mtime;
a changed or removed sticker is a new bundle id, and a user with none has no `brand/sticker` entry. The by-hash route serves a sticker hash only to
its owner (another user's token gets the same 404 as an unknown hash). The offline page (`FileTube.data.stickerSources`) tries `/brand/sticker` for a
custom sticker, then the square FileTube mark `/icons/icon-192.png` (a static `image/png` bundle entry: the 192px PNG of the favicon mark the online page
shows as `/favicon.svg`, which the bundle cannot carry); the default logo kind uses the mark directly. It never asks for `/api/me/sticker`, `/favicon.svg` or
the wide `brand/logo-*` wordmark, and an image that 404s moves to the next candidate (none left: the image is removed, never a broken glyph).
