---
plan: offline-polish
harness: v2 · full (the offline bundle gains a per-user file; the offline responder changes a served shape)
branch: fix/offline-polish
anchor: spec
status: Building
next: two Sonnet builders (P1 watch metadata, P2 sticker), then the gate, then v1.414.1
design: Architect 2026-12-03 from Dean's device report; no decision for Dean (both are bugs against what v1.414.0 promised)
gate: pending
builder: Sonnet subagents under the FileTube Root
---

# Offline polish: the watch page's endless shimmer and the Pocket sticker (v1.414.1)

Dean's device report on v1.414.0 with iOS v0.22.0 (build 375), 2026-12-03, Airplane mode, setting on: "It worked
beautifully ... a pretty goddamn premium experience", with two bugs, both screenshotted:

1. On a downloaded video's watch page, the description lines and the "About this file" Location row shimmer forever.
2. The Pocket sticker shows a broken image (a "?" in an empty tilted frame) instead of his sticker.

## Root causes (confirmed by reading the code, 2026-12-03, main ee71f6d6)

1. `deriveWatchPaintPlan` (public/js/common.js ~3809) marks a record FULL only when `size` is a number AND `filePath` is a
   string; only a full record paints the description block and the Location row (public/js/watch.js ~1930,
   ~2020, ~1245). The offline responder (public/js/offline-fetch.js) deliberately omits `filePath` (a server path), so every
   offline record is partial and the skeletons never clear. Not a missing request: the request is answered, with a shape the
   page reads as partial.
2. Pocket's sticker image (public/js/skin-surface.js ~2684 `stickerIconHtml`) is `/api/me/sticker` for a custom sticker and
   `/favicon.svg` for the default "logo" kind. Neither is in the offline bundle (the bundle never carries SVG: the app's
   mime allow-list refuses it), so on `filetube-offline://app` both 404 and render as a broken image. The phase 1 design
   (D5) said "the sticker falls back to a built-in one"; that fallback was never built.

## Design

- **P1.** The responder's video and TV detail records carry `filePath: 'On this iPhone'` (a display label, not a path; no
  server path ever reaches the phone) so the page treats them as full: the description settles (empty: descriptions are
  not in the offline catalogue, and an empty description collapses by design) and Location reads "On this iPhone". The
  parity rule "the responder may not invent keys" gains this one named exception with its reason. Online: unchanged.
- **P2.** The user's own sticker rides in the bundle like the logo: one more hash-checked file at the fixed path
  `brand/sticker`, composed per request for the device token's OWN user (the bundle routes already require the device
  token, which belongs to one user), mime from the existing `STICKER_TYPES` allow-list (raster only, never SVG), size
  capped, a (path, size, mtime) cache keyed per user, absent when the user has none; a changed sticker is a new bundle id.
  On the page, the sticker image source is read through the offline seam only when `FileTube.data` exists (only the
  offline page defines it), so online pages are byte-identical in behaviour: offline, a custom sticker uses `brand/sticker`
  and the default logo kind uses the bundled logo (`brand/logo-light` / `brand/logo-dark`), never a broken image. No iOS
  change: the path rule, the mime allow-list and the 16 MiB cap already admit it.

## Acceptance

1. Offline, a downloaded video's and TV episode's watch page: no element keeps `skeleton-shimmer` after load; Location reads
   "On this iPhone"; the description area collapses. Bound by a test on the derived page.
2. Offline, Pocket shows the user's own sticker when set, the logo when the sticker is the default, an emoji sticker as
   before; never a broken image. Bound by tests.
3. The bundle carries `brand/sticker` only for the token's own user (another user's token never gets it: a test with two
   users), only allow-listed raster mimes, within the size cap; a changed sticker changes the bundle id.
4. Online pages unchanged (the seam census and the existing sticker tests stay green).
5. Full npm test (known local set only); lint:ui; VPM geometry.

## Gate plan

Full: Adversary (always), QA, Security-brief (a per-user file enters the device-token bundle route: access control).

## Gate

pending
