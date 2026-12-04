---
plan: offline-home-no-pull
harness: v2 · gate (the offline bundle's boot script changes; the online pull-to-refresh path is touched)
branch: feat/offline-home-no-pull
anchor: spec
status: Gating
next: the gate (adversary, qa, security-brief), then Dean's OK for the release
design: Architect 2026-12-04 from Dean's device report; no open decision
gate: pending
builder: a Sonnet subagent under the FileTube Root
---

# Offline view: no pull-to-rescan, always open on Home with All

Dean's report on v1.415.0 with iOS v0.23.0, 2026-12-04: "it works excellently ... I actually really significantly enjoy
it", with three asks. The first (switching to the offline view on weak signal with his always-on VPN) is the iOS plan
filetube-ios docs/exec-plans/active/2026-12-04-offline-auto-switch.md. The other two are web only:

1. "If I'm in offline mode and you swipe down from the top, I get an error that ... it's not connected, not available."
2. "Right now it launches in offline mode on the music tab ... I'd really rather just be the home tab where it has
   everything. And then I can choose up on the top with the pills."

## Root causes (confirmed by reading the code at main 2ee903b3)

1. The pull-to-refresh block in public/js/main.js (~3377) is wired on every page. A full pull calls runRescan(), which
   POSTs /api/scan; offline that fails and toasts "Network error trigger scanner."
2. Not a route: offline-boot.js already replaces the path with '/'. The Modern home's chip persists per device in
   localStorage `filetube_modern_chip` (main.js ~1691, written ~2174). The offline page's origin keeps its own storage and
   MIRROR_KEYS does not carry the chip, so a chip picked offline once (Audio; there is no Music chip) returns every launch.

## Acceptance

- A1: on the offline page (html.ft-offline-page) a top pull past the threshold sends no request, shows no indicator and no
  toast. Online, the same pull still rescans, unchanged.
- A2: the offline page opens on Home with the All chip at every launch, whatever chip was stored; picking a chip in the
  session still applies and persists for that session. Online, the stored chip is restored as before.
- A3: nothing else on the online page changes.

## Build (commit 60500124)

- public/js/main.js: `ptrOffline` from the html class; offline, the indicator is not appended and the four touch listeners
  are not bound (`ptrListen`).
- public/js/offline-boot.js: sets `filetube_modern_chip` to 'all' with the forced Modern write; comment item (3b).
- test/unit/offline-no-pull-home.test.js (new, 4 tests, both fixes bound); test/helpers/offline-page.js boot() options;
  test/unit/pull-to-refresh.test.js source-lock regexes follow `ptrListen`.

## Gate
