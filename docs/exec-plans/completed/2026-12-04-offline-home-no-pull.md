---
plan: offline-home-no-pull
harness: v2 · gate (the offline bundle's boot script changes; the online pull-to-refresh path is touched)
branch: feat/offline-home-no-pull
anchor: spec
status: Shipped v1.415.1
next: merge, tag v1.415.1, TestFlight 0.23.1, then Dean's v1.415.1 device checks
design: Architect 2026-12-04 from Dean's device report; no open decision
gate: APPROVED r2 @8e9f0bf4 by adversary, qa and security-brief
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
Gate: APPROVED r1 @1e093a71 - security-brief (static-only client change; bundle list and per-file hashes computed at startup, no regeneration; CSP script-src 'self', connect-src 'none' holds; no new request or untrusted storage read; INFO the offline marker is page-settable but only disables a convenience gesture; INFO loading /offline-view.html on the server origin resets that origin's chip, as the existing ft-modern-mode write already does)
Gate: APPROVED r1 @1e093a71 - qa (0 CRITICAL, 1 WARNING, 2 SUGGESTION; A1 and A2 reverts go red; W1 the source lock no longer checked that ptrListen passes opts, so dropped signal/passive stayed green; S1 the toast selector may be vacuous; S2 (3b) punctuation, left as is)
Gate: CHANGES r1 @1e093a71 - adversary (W1 the no-toast check queried .toast, ui.js builds .ui-toast, so it could not fail: measured with the guard forced false, Dean's "Network error trigger scanner." toast showed and the selector found nothing; S2 listeners bound offline survived (the isConnected guard keeps it inert); online leak, offline requests, chip order and route all checked, M1 M2 M4 M5 red)
Gate: APPROVED r2 @8e9f0bf4 - security-brief (test-only delta, no production, bundle or CSP file changed)
Gate: APPROVED r2 @8e9f0bf4 - qa (W1 and the toast suggestion fixed as prescribed; opts-dropped mutant red; toast check fails alone with A1 reverted)
Gate: APPROVED r2 @8e9f0bf4 - adversary (W1 fixed, M7 toast-only mutant red; S2 fixed by a source lock, M3 and M6 red, M1 still red; SUGGESTION the lock is exact-text, a reformat breaks it; nothing new)

Full npm test at 1e093a71 (the r2 delta is tests only): 13727 tests, 13697 pass, 17 fail, 13 skipped: the known local set only (NFC/NFD 4, pre-extract-audio 1, roku-compat and remux 4, ytdlp exit-grace 7, the docs hook 1).

## Close-out
Shipped in v1.415.1 with filetube-ios v0.23.1. All three seats APPROVED r2 at 8e9f0bf4. Bookkeeping after approval; `git diff --name-only 8e9f0bf4..HEAD` before this commit:
```
docs/exec-plans/active/2026-12-04-offline-home-no-pull.md
ROADMAP.md
docs/DEVICE-CHECKS.md
docs/exec-plans/completed/2026-12-04-offline-home-no-pull.md
docs/releases.json
package-lock.json
package.json
```
(the plan, its verdict lines, and this close-out: the version lines, ROADMAP.md, docs/releases.json, docs/DEVICE-CHECKS.md.) Full npm test at 1e093a71 (the r2 delta is tests only): 13727 tests, 13697 pass, 17 fail, 13 skipped: the known local set only.
Disclosed: the source lock on ptrListen is exact-text (a reformat breaks it; adversary r2 suggestion). Not device-verified: everything (jsdom only).
