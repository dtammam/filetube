---
plan: reader-top-and-bounce
harness: v2 · full
branch: fix/v1.415.2-reader-top-and-bounce
anchor: outcome
status: Shipped v1.415.2
next: W1 measure the reader page on the phone shape
design: Dean, 2026-12-22 (screenshot from the iPhone app, book reader)
gate: adversary + qa APPROVED r1 @a8cd8106
builder: standard
---

# Book reader on the iPhone: the top bar clears the status bar, and the page stops rubber-banding (v1.415.2)

Kickoff 2026-12-22 (FileTube Root). **Builder: Standard (Sonnet)** - a contained phone-only CSS fix on a known seam,
with a measurement first. Parallel with `2026-12-22-tts-server-engine.md` (v1.416.0); this one merges FIRST.

## The outcome Dean will see (his words, 2026-12-22)

"When I open the iOS app, the book - you can't really see the top, and then the whole page is like rubber bands. If I
scroll or use my finger to go up and down, I can get the whole page to move, which doesn't seem right for the fixed book
modal." After the fix: the reader's own top bar (Back, title, Listen, Contents, Aa) sits fully BELOW the status bar /
Dynamic Island, readable and tappable; dragging anywhere on the reader never moves the whole page (no bounce, no
scroll of the document); page turns, the Contents/Aa sheets, PDF scroll and the now-playing bar keep working.

## Root diagnosis (Root, from the code; W1 confirms by measurement)

1. **Top hidden.** `public/css/style.css:4130-4135` (v1.44.3 immersive reader, phone only since v1.402.1) hides the shell
   `header` and sets `.app-container { padding-top: 0; }`. The normal phone shell clears the status bar through the
   header's `--mobile-header-h: calc(56px + env(safe-area-inset-top))` (`style.css:3686`). Zeroing the padding drops the
   `env(safe-area-inset-top)` with the header, so with `viewport-fit=cover` (`read.html:6`) the reader's `.reader-topbar`
   (`read.html:188`) starts at y=0 under the status bar. Dean's screenshot shows exactly that: back arrow, "Allen C...",
   the headphones icon drawn under 9:03 and the battery. Safari in a tab has a 0 inset, which is why it went unseen.
2. **Rubber band.** Nothing locks the document while the reader is open. The chassis is sized by `sizeReader()`
   (`public/js/read.js:1318-1335`, `Math.max(320, innerHeight - top - navH - npH)`), but the document itself can still
   scroll or overscroll (any bottom padding / nav spacer below the chassis, plus WebKit's root bounce, which happens even
   when content fits unless `overscroll-behavior` is `none` on the root). W1 measures which one it is.

## Rulings

| # | Ruling |
|---|---|
| R1 | Phone only, where immersive applies today (the two existing selectors: `@media (max-width: 768px)` and `html.is-phone`). The desktop reader is untouched (Dean's v1.402.1 R1). |
| R2 | The reader top bar clears the top safe area on every phone (island, notch, SE with 20px, a phone held sideways where the inset is 0). Black / the page background above it, no new chrome. |
| R3 | While the reader is open on a phone the document never scrolls or bounces. Scrolling INSIDE the reader that exists today keeps working: `#reader-pane.pdf-scroll` (PDF column), the Contents and Aa sheets, epub.js's own paging. |
| R4 | The lock lives on the existing `reader-immersive` class (set pre-paint by `read.html:42`, added `read.js:1308`, removed `read.js:1731` on nav-away), so leaving the reader restores normal page scroll everywhere. No Settings toggle. |
| R5 | No iOS app change. The web fix must hold in the app's WKWebView AND the PWA / Safari. |

## Step 0 (read before anything)

- `AGENTS.md`, `docs/LESSONS.md` sections 0, 2, 4, 6, 8 (SPA shell lifecycle, CSS/layout traps, iOS/WebKit facts),
  `docs/CONTRIBUTING.md`, `docs/RELEASING.md`.
- Environment and git exactly as AGENTS.md + memory: export the fnm Node PATH (22.23.1 and 24.20.0) before every
  npm/node/git-hook command; stage by name; commit with `-F <file>`; never `--no-verify`, never force-push, never
  self-merge; main is PROTECTED (PR flow; ask Dean before `gh pr merge`).
- Work in the worktree `.claude/worktrees/fix/v1.415.2-reader-top-and-bounce` (the launcher makes it).
- Release order: this is v1.415.2 and merges BEFORE the TTS plan (v1.416.0). If origin/main moved, merge it into this
  branch and re-run the full suites before the release commit.
- Stop rules: (a) W1 shows the inset is 0 inside the app's WKWebView (the app adjusts content insets itself) -> stop,
  report the measured numbers, ask; (b) the scroll lock blocks a scroll the reader needs (PDF column, a sheet, a long
  Contents list) and it cannot be scoped -> stop and report; (c) the fix needs a change outside the reader's immersive
  rules and `read.js` sizing (e.g. the shared `.app-container`/bottom-nav rules for every view) -> stop and report the
  blast radius.

## Seams (verified by the Root at b47f181f)

- `public/css/style.css:4118-4135` - the immersive comment and the four rules (`header {display:none}`,
  `.app-container {padding-top:0}`) for both selectors.
- `public/css/style.css:3686` - `--mobile-header-h: calc(56px + env(safe-area-inset-top))`.
- `public/css/style.css:7934-7944` - `.reader-chassis` height fallback (`--reader-h`).
- `public/js/read.js:1300-1345` - `reader-immersive` add + `sizeReader()` (measures `chassis.getBoundingClientRect().top`,
  so a padding-top on the container is picked up automatically - confirm, do not assume).
- `public/js/read.js:1731` - destroy() removes the class.
- `public/read.html:6, 42, 181-212` - viewport meta, the FOUC class, the chassis/topbar/content/bottombar markup.
- `public/js/body-scroll-lock.js` exists (panels); read it, but prefer a pure CSS lock on the class unless W1 shows CSS
  cannot stop the root bounce.
- Probe pattern: `scripts/page-turn-probe.js` and `scripts/glass-pill-probe.js` (CDP, phone viewport); set
  `env(safe-area-inset-top)` via a CSS override or CDP device metrics with safe-area insets (iPhone 15 Pro: top 59).

## Waves

- **W1 - measure (no fix yet).** A probe (new `scripts/reader-inset-probe.js`, CDP, 393x852, a 59px top inset, the
  `is-phone` shape) that opens a test EPUB in /read and records: `.reader-topbar` top vs the inset; document
  `scrollHeight - innerHeight`; whether a synthetic drag moves `scrollY`; computed `overscroll-behavior` on html/body.
  Write the numbers into the evidence section. Confirms or kills the diagnosis above.
- **W2 - the top.** Under both immersive selectors, `.app-container` keeps `padding-top: env(safe-area-inset-top, 0px)`
  instead of 0. Re-run W1: topbar top == inset (59), bottom bar still fully visible above the nav, `--reader-h` shrinks
  by the inset. Update the immersive comment to say the safe area stays.
- **W3 - the bounce.** Under the same selectors: `html` and `body` get `overflow: hidden; overscroll-behavior: none;`
  (height locked to the viewport if W1 showed spare document height). Re-run W1: scroll extent 0, a drag does not move
  `scrollY`, PDF `#reader-pane.pdf-scroll` still scrolls, Contents/Aa sheets still scroll, nav-away restores document
  scroll on Home (measure Home's `scrollHeight` scroll after leaving the reader).
- **W4 - tests.** A unit/jsdom or source test that FAILS on the old rules (mutate: put `padding-top: 0` back, watch it
  red; drop the overscroll rule, watch it red), plus the probe numbers. Targeted: the reader/books suites while building;
  the full dual-Node suite once before the gate.

## Gate

Seats per `.harness/scrutiny.toml` for a CSS/layout change: adversary (floor) + qa. Brief them with LESSONS 4, 6, 8 and
named surfaces: the desktop reader unchanged, a sideways phone, nav-away restore, PDF scroll, the sheets, the
now-playing bar reserve. Ship on CRITICAL/WARNING closure; after two rounds ask Dean at round three.

## Release

v1.415.2 per `docs/RELEASING.md` + AGENTS.md (ROADMAP entry, `docs/releases.json`, LESSONS line if a new class, the
tag on the local no-ff merge, push branch + tag in one push, PR, CI green). Move this plan to completed in the same PR
(`node scripts/plan-complete.js docs/exec-plans/active/2026-12-22-reader-top-and-bounce.md "Shipped v1.415.2" --apply`).
Ask Dean before `gh pr merge`.

## Device checks Dean will owe (write into docs/DEVICE-CHECKS.md as "Reader top and bounce (v1.415.2)")

(a) iPhone app: open a book; the whole top bar is below the status bar and every button taps. (b) Drag up/down and
sideways anywhere on the page: nothing but the page turn moves. (c) Contents and Aa sheets open and scroll. (d) A PDF
scrolls. (e) Back to Home: Home scrolls normally. (f) The same in the PWA / Safari.

## Out of scope

The desktop reader; the TTS engine (its own plan); any iOS app change; reader typography.

## Evidence (the builder fills this)

- W1 numbers (before): 393x852, inset 59: topbar y=16, chassis 16..754, --reader-h 738px, doc extent 0, html/body overflow visible, overscroll auto; sideways 852x393 inset 0: extent 24; desktop 1440x900: topbar y=80, extent 24.
- W2/W3 numbers (after): phone inset 59: topbar y=75 (59+16), bottom bar bottom 754 / nav y 754 unchanged, --reader-h 679px, extent 0, touch drag + scrollTo(500) leave scrollY 0, overflow hidden, overscroll none; sideways extent 24 -> 0; desktop identical to before (extent 24, overflow visible). Home after the reader: class gone, overflow visible (full navigation; the SPA path is reasoned, not measured). WebKit bounce itself: device check (b).
- Mutation results: padding-top:0 back (2 red), overscroll-behavior dropped (1 red); adversary also: overflow drop red, env() swapped red, height:100% drop SURVIVES (ROADMAP Planned).
- Suites (counts, both Nodes): Node 22.23.1 pre-commit run at a8cd8106: 10824 tests, 10800 pass, 0 fail. Node 24: PR CI.
- Gate verdicts: adversary + qa APPROVED r1 @a8cd8106 (0 CRITICAL, 0 WARNING, 3 SUGGESTION each); lines below.

Gate: APPROVED r1 @a8cd8106 — qa (0 CRITICAL, 0 WARNING, 3 SUGGESTION; lint:ui OK, lint:overlay clean, reader-immersive + ipad-header-safe-area tests 7/7 on Node 22; probe reproduced: phone topbar y=75 inset 59 extent 0 drag 0, desktop unchanged; full npm test not run by qa)
Gate: APPROVED r1 @a8cd8106f4ff395223831f904cfc15be2d513e00 — adversary (0 CRITICAL, 0 WARNING, 3 SUGGESTION; probe: phone topbar y=75 at inset 59 (base 16), extent 0, drag 0, desktop identical to base; mutants: padding-top:0 x2 red, overflow drop red, overscroll drop red, height:100% drop SURVIVES)
