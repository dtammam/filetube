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

Measured (Node 22.23.5, macOS):
- `npm run lint`: 0 errors, 6 warnings (the same six no-unused-vars warnings in common.js as before). `npm run lint:ui`: "ui-lint: OK - the live debt equals docs/ui-exceptions.json" (its first run failed on my width / padding transitions; they were removed). `npm run lint:overlay`: clean (0 violations).
- `npm run test:unit`: `tests 10639, pass 10633, fail 5, skipped 1`. The 5 are environment, not this change: three NFC/NFD tests (macOS filesystem), the pre-commit docs fast-path test (`mapfile: command not found`, bash 3), and the release-ledger test (the local clone has no v1.410.0 tag: "ledger entries for versions that were never tagged: 1.410.0"). Not re-run on a clean main to confirm they fail there too.
- New or changed tests: interaction-policy.test.js (+9: gap follows the finger, cue toggles at the point and back, no cue where a release would not fire, haptic once per crossing and never without the host, committed release keeps `--swipe-x` off 0 and passes `restore()`, destroy on a committed row, flick, CSS lock), notif-delete-confirm.test.js (swipe Delete and full swipe trash the row's own id with no confirm, podcast route, engine row dismisses only, failed trash restores the row, Undo restores once, menu Delete still asks, double tap one request), plus the existing tests that encoded the old contract (a full swipe dismisses, Delete asks, class lists, the REST selector).

Could NOT verify:
- `npm run test:geometry:fast` and `node scripts/modern-swipe-probe.js`: both need Playwright in `tools/capture`, which is not installed in this worktree (`geometry: Playwright is not installed in tools/capture`); installing it downloads Chromium, which I did not do unasked. Acceptance 5 is open on those two, and the button-measure rule (the revealed buttons now `display: flex`, `flex: 1 0 auto`) is unmeasured.
- Real iOS touch, the haptic tick (the host's `haptics.tick` is only mocked), and how the fold looks; the fold is a layout change at the crossing, not eased (ui-lint's no-layout-transition rule bans easing width / flex).
- No height collapse of the notification row after the slide (it is removed at once, off screen).
- The unit tests cannot see CSS layout: the width sharing and the committed fill are unmeasured.

## Gate

(gate fills in)
