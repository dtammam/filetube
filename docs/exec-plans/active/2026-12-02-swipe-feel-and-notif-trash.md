---
plan: swipe-feel-and-notif-trash
harness: v2 · full (a destructive surface: a full swipe moves a file to Trash)
branch: feat/swipe-full-delete
anchor: outcome
status: Gate APPROVED r4 @ce43e9f6, PR open, not merged
next: Dean merges and releases v1.411.0, then the device checks (docs/DEVICE-CHECKS.md)
design: Dean's ask 2026-12-02 (below); defaults taken from v1.403.0's approved rulings
builder: Sonnet
gate: APPROVED r4 @ce43e9f6 by adversary, qa and security-brief (full)
---

# Swipe that follows through, and a full swipe on a notification moves it to Trash

## Why

Dean, 2026-12-02: "I want the option when swiping notifications ... to be able to delete them easily, like if I fully
swipe all the way versus just clear notification." And on the swipe itself (Home cards and notifications): "the
animation for it stops like almost all the way, like halfway through ... it just feels very janky ... I'd like that to
mirror kind of how it works on like iOS or like the Microsoft Outlook app, where like it goes all the way through, and
the more you scroll, it shows like the action that will be done, and then it like kind of closes out in a clean way."
"One of the things I deal with regularly is just wanting to delete stuff that I'm not going to watch ... Doing that full
like swipe over to tap is just excessive. I'd rather just do like a full swipe as like a delete."

Today (`public/js/interaction.js` swipeRow, the one swipe used by the notifications panel and Modern home cards):
- Mid-drag the buttons sit at their own width behind the row; nothing grows with the finger and nothing says the drag
  passed the full-swipe point (v1.403.0 follow-up 4, "no commit cue").
- A release past half the buttons parks the row open at the buttons' width: the "stops halfway".
- A full swipe calls `snapClosed()` first, so the row slides BACK to 0 and then the caller removes it: not a clean exit.
- Notifications: a full swipe only dismisses; Delete is a button that opens a confirm (`requestDelete`, common.js).

## Design (defaults, Dean may redirect)

1. **The underlay follows the finger.** While dragging left, the action area is as wide as the revealed gap; the
   buttons share it (each keeps its label centred in its share).
2. **Commit cue.** When the drag passes the full-swipe point, the full-swipe action takes the whole revealed gap (the
   others fade, animated), and the host's `haptics.tick` `{ style: 'snap' }` fires once (and once again if the
   finger comes back across it). Rows with no full-swipe action show no cue.
3. **Release past the point:** the row continues off the left edge (the same easing), the full-swipe action runs, and
   the caller's removal collapses the row's height. It never slides back to 0 first. A refusal (the server says no)
   brings the row back as it was.
4. **Release short of the point:** unchanged decision (park open past half the buttons, else close), with a quick
   ease so it settles rather than stops. A fast leftward flick parks open; a rightward flick closes.
5. **Notifications:** on a media or podcast row the full swipe moves the item to Trash, no confirm, then a toast with
   Undo (the restore route; Undo restores the file; the notification stays dismissed). The revealed Delete button does
   the same (as the revealed Trash does on Home). The row menu's Delete keeps its confirm. A row with no file (an engine
   event) keeps full swipe = Dismiss.
6. Every guard v1.403.0's gate added stays: `dangerFullSwipe: true` is required, the row must be closed at the press,
   the drag mostly horizontal at release, and 24 px past the revealed buttons.

## Acceptance

1. Notifications panel, a media row: a full swipe left trashes the video with no question; the toast's Undo restores
   it. Podcast row: the same through the podcast routes. Engine row: full swipe dismisses.
2. Mid-drag the action area widens with the finger; past the point the full action fills the gap and one haptic tick
   fires (host only); back across, the others return.
3. A full swipe exits to the left and the row collapses; it never returns to 0 first. A failed trash brings it back.
4. Home Modern cards get 2 to 4 with no change to what each action does.
5. Unit suite, lint, lint:ui, and the fast geometry set pass; the swipe probe (`scripts/modern-swipe-probe.js`) still
   passes; device checks added to `docs/DEVICE-CHECKS.md`; FEATURES / ROADMAP / version per `docs/RELEASING.md`.

## Evidence

Built by the Sonnet builder, v1.411.0 (package.json on this branch and on origin/main was 1.410.0 at the start; `git fetch origin main` showed origin/main at ad26497e, equal to this branch's base).

What changed (Design 1 to 6):
- `public/js/interaction.js` swipeRow: `--swipe-gap` (new custom property, in the header comment) is the revealed gap width and the buttons share it; `is-committing` past the full-swipe point, decided by one function (`wouldCommit`) that the cue, the haptic and the release all share, so a cue never shows for a release that would not fire (the v1.403.0 guards live inside it unchanged: danger needs `dangerFullSwipe: true`, closed at the press, mostly horizontal, 24 px past the buttons); `haptics.tick` `{ style: 'snap' }` once per crossing in either direction, only when `win.FileTube.host.has('haptics')`; a committed release adds `is-committed`, slides the content to `-rowW` (never back to 0 first) and passes `restore()` to `onSelect` (also `ctrl.restore()`, `ctrl.isCommitted()`); a committed row takes no new press until restored or destroyed; short releases add a flick (0.5 px/ms over 100 ms, at least 16 ms of span: fast left parks, fast right closes). The full-swipe button carries `ui-swipe__action--full`.
- `public/css/ui.css`, `style.css`: area width from `--swipe-gap`, equal-share buttons, the fold on `is-committing`, `is-committed` (no pointer events, underlay kept visible), the underlay hides after the content settles shut, reduced motion has no transition, Home's rest-state rules exclude `is-committed`, and the 481-1199 px two-by-two grid shares columns while dragging and is a flex row at the crossing.
- `public/js/main.js`: `trashCardFromSwipe` takes `sel.restore`; `bringBack` runs both the leaving-class undo and the helper's `restore()` (one way back for both exits; `slideCardAway` stays for the revealed-button path).
- `public/js/common.js` notifications: media/podcast rows `fullSwipe: 'delete'` + `dangerFullSwipe: true`; Delete button and full swipe call `trashNow` -> the shared `trashItem` (the same DELETE and dismiss as the menu path) with the Undo toast; Undo POSTs `/api/trash/<trashId from the delete's answer>/restore` (media) or `/api/podcasts/episodes/<id>/restore` (podcast), once. Menu Delete keeps `requestDelete`'s confirm. Engine rows keep `fullSwipe: 'dismiss'`. A failed trash calls `restore()` and toasts as before.
- Release bookkeeping: package.json/lock 1.411.0, ROADMAP (Shipped entry; v1.403.0 follow-up 4 marked addressed), `docs/releases.json`, FEATURES.md, `docs/DEVICE-CHECKS.md`.

Round 2 (Dean: "a snap is not acceptable"):
- The fold no longer reflows. Every button stays laid out at its share; past the point (`is-committing`, kept as `is-committed` after the release) the other buttons fade (opacity) and the area's `::before` in the full action's colour scales 0 to 1 from the right (transform); the wrapper carries `ui-swipe--full-<kind>` for that colour. Home's two-by-two grid no longer switches to a flex row at the crossing (that rule is gone). No z-index (ui-lint's raw-value rule): tree order paints the buttons over the wash.
- A release that leaves the stretched gap for the buttons' own width settles by transform: `is-settling` + `--swipe-settle` start the area scaled to where it was and ui.css eases it to 1 (the labels are scaled for about 280 ms).
- FLIP, `FTInteraction.flipReflow(container, mutate)`: children measured, `mutate()` runs, each child that moved gets `--flip-x/--flip-y` + `ui-flip`, then `ui-flip--run` (transform to none with a transition), cleared after 320 ms; no height transition; reduced motion just runs the mutation. Used by the notifications `removeNotifRowReconcile` and by Home's `slideCardAway` (the `is-gone` step), which was small and clean, so Home got it too.
- New unit tests: settle set then lifted and not set without a stretch; flipReflow transforms set, eased and cleared; reduced motion; nothing moved; the notifications panel removal sets and clears the transforms and skips them under reduced motion; CSS locks (fold is opacity and transform only, no layout property; no display:flex at the crossing; reduced-motion block); a source lock that Home's `is-gone` runs inside flipReflow.

Measured (Node 22.23.5, macOS), after round 2:
- `npm run lint`: 0 errors, 6 warnings (the same six no-unused-vars in common.js). `npm run lint:ui`: "ui-lint: OK - the live debt equals docs/ui-exceptions.json". `npm run lint:overlay`: clean (0 violations).
- `npm run test:unit`: `tests 10645, pass 10639, fail 5, skipped 1`. The 5, checked on a detached worktree of origin/main (ad26497e): the four in delete-resolve-ondisk-path.test.js (three, NFC/NFD on macOS) and precommit-docs-fast-path.test.js (`mapfile: command not found`) FAIL ON MAIN TOO (`tests 31, pass 27, fail 4` for those three files there). The fifth, release-ledger "ledger entries for versions that were never tagged: 1.410.0", passes on main and is caused by this branch's 1.411.0 bump: v1.410.0 has no tag in this clone, so it goes away once v1.410.0 is tagged (or in a clone that has the tag).
- `npm run test:geometry:fast`: `geometry (fast): 14 checks - 14 ok, 0 FAIL, 0 XFAIL (expected), 0 XPASS; 5 scenes in 26s`.
- `node scripts/modern-swipe-probe.js chromium`: `ALL PASS: 98 passed, 0 failed` (includes `chromium 390x844 drag frames (4x CPU throttle, 40 moves): 135 frames, interval median 16.7 ms, p95 16.7 ms`). `node scripts/modern-swipe-probe.js both` stopped at WebKit: `browserType.launch: Executable doesn't exist at .../ms-playwright/webkit-2336/pw_run.sh` (`FAILURES: 97 passed, 1 failed`, the one failure being that launch). WebKit is not installed; I did not install it.

Could NOT verify:
- WebKit in the probe; real iOS touch and the haptic tick (only mocked); how the wash, the settle and the FLIP look in motion (unit tests see class and custom-property changes, not frames).
- The probe does not drive a full swipe on the notifications panel; that path is unit tests only.

Gate r1 fixes (builder, round 3):
- W1: every full-swipe caller path now ends in removal or `sel.restore()`: `dismissRow(m, row, sel)` restores on its busy/disconnected return and in its catch; `trashNow` restores on every early return including busy; Home restores before both early returns (`!live`, `swipeTrashing`); the ui-kit demo restores. The contract is stated in swipeRow's header. Bound by notif-delete-confirm.test.js (engine dismiss 500; dismiss-in-flight then full swipe on an engine row and on a media row; trash in flight then a full swipe) and modern-swipe-view.test.js (unreadable item). Unreachable by gesture: Home's `swipeTrashing` return (a committed or leaving card takes no second press) and trashNow's panel-closed guard (closing the panel destroys the swipe controllers first; the panel-closed test passes with that guard removed, so it binds the outcome, not the guard).
- W2: the panel keeps `swipeUndoToast` and dismisses the previous one before showing the next (Home already did; the two handles are separate, not shared). Test: only the newest trash offers Undo and it restores the newest.
- W3: Home's refusal test asserts `!is-committed` and `--swipe-x` 0px (mutation: dropping `restoreSwipe()` now fails it); the probe's 409 check asserts the same plus a computed translate of 0.
- W4: tests for no Undo without a trashId (media) and for a podcast already gone, the busy guard (no second DELETE), `restore()` on a row that is not committed, and `--flip-x` cleared. S1: `flipReflow` strips the marks and cancels the pending timer per container (WeakMap) on entry; test with two overlapping runs. Mutants run on the fixes: dropped dismiss restore, dropped trashNow restore, dropped Undo dismiss, dropped bringBack restore, dropped `!live` restore, dropped `!committed` guard, dropped `--flip-x` clear and dropped the overlap cancel each fail a test; the panel-closed guard survives (above).
- Comments: the "every delete path needs ui.confirm" comment is moved above `requestDelete` and says only the menu's Delete confirms; the header and the plan say the others fade, not collapse.
- QA S3: the probe's width sweep now holds a real mouse mid-drag at 320, 390, 430 and 820 and reads every button before and after the full-swipe point: same count, same tops and heights, one shared width per snapshot, widths never narrower after. Measured at 390 (Chromium): 4 buttons 48 wide by 272 high before the point, 57 wide after (they grow with the finger); tops 314 in both.

Measured after the fixes (Node 22.23.5):
- `npm run lint`: 0 errors, 6 warnings. `npm run lint:ui`: "ui-lint: OK - the live debt equals docs/ui-exceptions.json". `npm run lint:overlay`: clean (0 violations).
- `npm run test:unit`: `tests 10655, pass 10650, fail 4, skipped 1`; the 4 are the known ones that fail on main (three NFC/NFD in delete-resolve-ondisk-path.test.js, and the pre-commit docs fast-path `mapfile`). The release-ledger failure is gone now that the v1.410.0 tag is fetched.
- `npm run test:geometry:fast`: `geometry (fast): 14 checks - 14 ok, 0 FAIL, 0 XFAIL (expected), 0 XPASS; 5 scenes in 25s`.
- `node scripts/modern-swipe-probe.js both`: ONE run read `ALL PASS: 203 passed, 0 failed`; that did NOT reproduce (see Round 4 below: the WebKit Reduce Motion edge failed intermittently). An earlier run of the new mid-drag check failed 6 of 203 because it compared widths across two finger positions (they grow with the finger by design); the check was corrected to what must hold, not what was convenient.
- Still not verified: real iOS touch and the haptic; frames of the wash, settle and FLIP in motion.

Gate r2 fixes (round 4):
- W3 root cause (a probe state leak, not the product): the failing step was always the Reduce Motion edge's `open()` timing out at 30 s on `#video-grid .video-card[data-id]`. Captured in WebKit alone (3 of 7 loop runs before the fix gave 1 failure with output; I caught one failure, not two): `errors: []`, `failed: []`, the request log showed `GET /api/home?view=grid&filter=audio&...`, and the grid held one `ui-state` reading "No audio here yet." (`OPEN TIMEOUT diagnostics {"engine":"webkit","reducedMotion":"reduce",...}`). So the page opened on the Audio chip, which the library has no items for. Mechanism: the chip is a synced preference (`public/js/prefs-sync.js`, `filetube_modern_chip`, 1 s debounce); the earlier "Undo after a chip change" edge clicks Audio (synced to the server), then resets localStorage to 'all' and closes the browser at once; if the close lands inside the debounce the reset never reaches the server, and the next edge's fresh browser reads chip=audio from `/api/prefs`. It is timing-dependent, so it needs no new product code to explain it; I did not run the base to compare (the same edge and the same code are on base).
- Fix: the edge now waits until the server's `/api/prefs` holds 'all' before closing, and reports it as a check (`the chip preference is back to All on the server before the next edge (all, N ms after the reset)`). Measured over the 10 runs (20 engine runs): 15 read 'all' within 1 to 2 ms, 5 needed 253 to 1017 ms, so the race window is real and was being lost. The probe keeps a failure-only diagnostic in `open()` (pageerror, console, failed requests, API answers, grid state at the timeout).
- `node scripts/modern-swipe-probe.js both`, 10 consecutive runs: runs 1 to 10 each `ALL PASS: 205 passed, 0 failed` (10 of 10).
- Toast (adversary S2, pre-existing): `ui.toast`'s action click now returns when the toast is already dismissed, and `.ui-toast:not(.is-visible)` takes no pointer events. Test: overlays-toast-s9.test.js, a dismissed fading toast's Undo does nothing. That exposed a test that depended on the stale Undo (modern-swipe-view "Undo when the next neighbour has left"); it now trashes m4 then m3 and taps the live Undo.
- `npm run lint`: 0 errors, 6 warnings. `npm run lint:ui`: "ui-lint: OK - the live debt equals docs/ui-exceptions.json". `npm run lint:overlay`: clean (0 violations). `npm run test:unit`: `tests 10656, pass 10651, fail 4, skipped 1` (the same 4 that fail on main). `npm run test:geometry:fast`: `geometry (fast): 14 checks - 14 ok, 0 FAIL, 0 XFAIL (expected), 0 XPASS; 5 scenes in 25s`.

Gate r3 fix (round 5, test only): the rewritten view test (the later card already gone at trash time) no longer bound `cardReturnSlot`'s skip of a gone neighbour. A direct unit test of the exported `cardReturnSlot(after, before, present)` now binds both sides (the first later neighbour still loaded, skipping gone ones; else the nearest earlier one still loaded, skipping gone ones; else alone; string ids), and the view test is renamed for the path it covers. Mutants, each now RED (`# fail 1`, the new test): `const next = (after || []).map(String)[0];` and `const prev = (before || []).map(String)[0];` (the unconditional first-element versions); main.js restored with no diff. `npm run lint`: 0 errors, 6 warnings. `npm run test:unit`: `tests 10657, pass 10652, fail 4, skipped 1` (the same 4 that fail on main).

## Gate

(gate fills in)
Gate: APPROVED r1 @a95a08df - security-brief (none; INFO: Undo URL is built from the DELETE answer's trashId, encoded, on a same-origin fixed-prefix route, no HTML sinks, haptics.tick {style:'snap'} is in the schema, server routes untouched)
Gate: CHANGES r1 @a95a08df - qa (lint 0 errors/6 warnings; lint:ui OK; lint:overlay clean; test:unit 10645 tests, 10640 pass, 4 fail (exactly the 3 NFC/NFD + 1 bash-3 mapfile, all fail on main), 1 skipped; geometry:fast 14 ok/0 FAIL; swipe probe chromium ALL PASS 98/0, WebKit half unverified (not installed); W1 common.js:4904,4908,4664-4680 a full-swipe Dismiss that fails (engine row, or a busy row) leaves the row stuck slid off with pointer-events none, no restore() wired (reproduced: toast shown, is-committed true, --swipe-x -390px); W2 common.js:4682-4691 comment still says every delete path needs ui.confirm, false now; S1 interaction.js:25 header says others collapse, round 2 fades them; S2 Home refusal restore (main.js bringBack) and --flip-x clear (interaction.js:791) survive mutation in unit tests, only the probe binds the first; S3 no measure of revealed button widths mid-drag at phone sizes)
Gate: CHANGES r1 @a95a08df - adversary (unit 10645: 10640 pass, 4 fail (known main failures), 1 skip; lint 0 err/6 warn; lint:ui OK; geometry fast 14/14; probe chromium 98/0; 22 mutants: 15 killed, 7 survived (M5, M9, M11, M12, M13, M17; M14 killed only by lint:ui); W1 a committed full swipe whose caller neither removes nor restores the row strands it slid off and untouchable: engine-row dismiss failure (repro), trashNow busy path (repro), Home !live/swipeTrashing early returns, ui-kit demo row; W2 notif Undo toasts queue, so the Undo on screen right after trashing B restores A (repro), Home's newest-only rule is missing; W3 Home full-swipe refusal restore is unbound: dropping restoreSwipe() passes the unit suite and the probe's refusal check reports PASS on an is-committed card; W4 unbound guards on named surfaces: no-Undo-without-trashId (M9), trashNow busy/panel-closed/restore (M11-M13), restore() committed guard (M5); S1 overlapping flipReflow runs: the second adds ui-flip--run already present so rows jump, and the first timer clears the second's marks (reasoned, not seen in a browser))
Gate: APPROVED r2 @77e28094 - security-brief (none; delta re-verified: DELETE/restore ids and encodeURIComponent unchanged, swipeUndoToast only holds the toast handle and dismisses the prior one so Undo binds to the newest trashId, no new HTML sink or host message, server routes untouched)
Gate: APPROVED r2 @77e28094 - adversary (unit 10655: 10650 pass, 4 fail (known main failures), 1 skip; lint 0 err/6 warn; lint:ui OK; geometry fast 14/14; probe chromium 102/0, webkit alone 101/0, 'both' 201/1 (one WebKit page-open timeout, gone on rerun); W1 fixed (R1, R2 rows come back at 0px and swipe again; M27-M29 killed); W2 fixed (R4 after the old toast leaves restores B; M23 killed); W3 fixed (M17 killed by unit S6; probe refusal check now reads is-committed, --swipe-x and the transform); W4 fixed (M5, M9, M11, M12, M13 killed; M12 IS bound, the builder's claim that it survives is wrong); S1 fixed (M24 killed; M25 strip-only survives, visual only); new probe mid-drag sweep binds (a forced reflow at the crossing fails 4/4 widths); disclosed, not blocking: S2 a dismissed Undo toast stays tappable for its 220 ms fade (ui.js toast click has no done check), so a tap in that window after a second trash restores the first item, as on Home since v1.403.0, fix: return if entry.done and pointer-events none off is-visible; S3 M26 Home swipeTrashing restore and M30 ui-kit restore are untested, unreachable by gesture or demo-only)
Gate: CHANGES r2 @77e28094 - qa (lint 0 errors/6 warnings; lint:ui OK; lint:overlay clean; test:unit 10655 tests, 10650 pass, 4 fail (the same 3 NFC/NFD + 1 mapfile), 1 skipped; geometry:fast 14 ok/0 FAIL; probe chromium ALL PASS, probe both 201 passed/1 failed (WebKit Reduce Motion edge, runtime.js open() waitForFunction timeout at probe line 673/97); W1 W2 S1 S2 S3 fixed and mutation-bound; W3 NEW modern-swipe-probe.js WebKit intermittently times out loading the grid in the Reduce Motion edge: branch webkit-only 3 fails of 6 runs (plus the both run), base ad26497e 0 of 4, so the plan Evidence "ALL PASS: 203 passed, 0 failed" was not reproducible; cause unfound, needs a root cause or a proven-environmental explanation)
Gate: APPROVED r3 @2854cf7b - security-brief (none; delta is a toast stale-action guard, a pointer-events CSS rule and a test-only probe: no new request, sink or host message in product code; probe diagnostics print only console text, request URLs, status codes and 200 chars of page text from its own local test server, no headers, cookies or secrets)
Gate: APPROVED r3 @2854cf7b - adversary (unit 10656: 10651 pass, 4 fail (known main failures), 1 skip; lint 0 err/6 warn; lint:ui OK; geometry fast 14/14; probe both 3 runs: 205/0, 205/0, 205/0 (webkit chip back to All after 2, 2, 1016 ms); S2 fixed: R4 tapped at 100 ms sends no restore, at 450 ms restores B; M33 (drop the entry.done return) and M34 (drop the pointer-events rule) each killed; no other code renders .ui-toast, and the guard only refuses a dismissed toast or an unpainted one; S4 the rewritten 'next neighbour has left' test no longer has the neighbour leave AFTER the trash (place.after is empty), but the old one did not bind cardReturnSlot's skip of a gone neighbour either (a mutant taking after[0] unfiltered passes both old and new), so nothing is lost; to bind it, 5 cards, m4 leaves by the menu after m3's swipe trash, Undo m3, expect m1,m2,m3,m5)
Gate: CHANGES r3 @2854cf7b - qa (lint 0 errors/6 warnings; lint:ui OK; lint:overlay clean; test:unit 10656 tests, 10651 pass, 4 fail (the same 3 NFC/NFD + 1 mapfile), 1 skipped; geometry:fast 14 ok/0 FAIL; probe both 5 of 5 runs ALL PASS 205/0; W3 CONFIRMED a probe race, reproduced on base ad26497e (both: 193 passed/1 failed with chip=audio on the server at close), fix bound; toast fix bound (2 mutants red); W4 NEW test/unit/modern-swipe-view.test.js:253 the rewritten "next neighbour has left" test no longer binds cardReturnSlot skipping a gone neighbour: mutant that takes after[0] unconditionally (main.js:809) passes all tests, the r2 version of the test failed it; add a direct cardReturnSlot unit test)
Gate: APPROVED r4 @ce43e9f6 - security-brief (none; delta from 2854cf7b is the plan doc and test/unit/modern-swipe-view.test.js only: no product, server or probe file changed)
Gate: APPROVED r4 @ce43e9f6 - adversary (test-only delta: the diff is the plan and modern-swipe-view.test.js, nothing under public, lib or scripts; unit 10657: 10652 pass, 4 fail (known main failures), 1 skip, the r3 counts plus the one added test; cardReturnSlot mutants: later neighbour unfiltered killed, earlier neighbour unfiltered killed, earlier-before-later order killed, so r3 S4 is closed; S5 dropping String() on 'present' survives because the 'ids compare as strings' case loads only string ids; add a case with numeric present ids, e.g. cardReturnSlot(['4'], [], [4]) expecting { before: '4' })
Gate: APPROVED r4 @ce43e9f6 - qa (W4 fixed as prescribed: direct cardReturnSlot test, 7 cases correct against the function; after[0] mutant and before[0] mutant each fail it (1 fail), a swapped before/after mutant fails 5; lint 0 errors/6 warnings; test:unit 10657 tests, 10652 pass, 4 fail (the same 3 NFC/NFD + 1 mapfile), 1 skipped; probe and geometry not rerun, no product or probe change since r3 where both 5 of 5 / 14 ok)
