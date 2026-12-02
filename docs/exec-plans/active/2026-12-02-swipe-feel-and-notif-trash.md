---
plan: swipe-feel-and-notif-trash
harness: v2 · full (a destructive surface: a full swipe moves a file to Trash)
branch: feat/swipe-full-delete
anchor: outcome
status: Building
next: Sonnet builder, then the full gate (adversary + qa + security-brief)
design: Dean's ask 2026-12-02 (below); defaults taken from v1.403.0's approved rulings
builder: Sonnet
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
   others collapse, animated), and the host's `haptics.tick` `{ style: 'snap' }` fires once (and once again if the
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

## Gate

(gate fills in)
