---
plan: cleanup-sections
harness: v2 · full (a destructive surface: a section-wide Move to Trash)
branch: feat/cleanup-sections
anchor: outcome
status: Shipped v1.412.0
next: build, run the checks, measure at 320/390/430/desktop, then the full gate
builder: Sonnet
gate: APPROVED r1 @74c58697 by adversary, qa and security-brief (full)
---

# Cleanup page: clean a section, a bar that stays, a section index

## Why

Dean, 2026-12-02: make the Cleanup page "easier to navigate and easier to clean a section." He chose exactly three changes
(from the 2026-10-10 "a little messy" roadmap item): a Select all and a Move to Trash for each section, an action bar that stays
on screen while he scrolls, and a small index at the top that jumps between sections. Collapsible sections, thumbnails and new
groups were offered and NOT chosen.

## Design

Everything stays client-side in `public/js/cleanup.js` plus the shell in `lib/cleanup/shell.js`. No new route; routes.js still
has no delete.

1. **Per section.** Each section header gets a `ui.button` "Select all" (a stable-width toggle, `labels` + `ui.setPressed`, so
   its width never changes) that selects every row in that section, or clears them when all are already selected, a
   "N of M selected" line (the partial state), and a `ui.button` "Move these to Trash" (disabled at zero selected). It runs the
   SAME path as the bar: `ui.confirm` once with the count and size, a re-fetch of the shortlist, `cleanupStillSuggested` (any
   dropped id, or a changed reason or keeper, means nothing is deleted), then one `DELETE /api/videos/<id>` per id, sequential,
   401/403 stops, 404 counts as gone, one toast. Select all skips any id that is the keeper of a shown duplicate, and the trash
   path drops such an id again (the server already never lists a keeper; both sides assert it).
2. **The bar that stays.** The toolbar's count and Move to Trash move into a fixed bar at the bottom of the viewport. It reuses
   the multi-select bar's own classes (`select-bar`, `select-bar__head`, `select-bar__count`, `select-bar__spacer`), so its
   placement above the mobile tab pill and safe area, the player dock lift and the tokens are the same declarations, not a
   copy. It is hidden at zero selected and the list gets bottom clearance while it shows. Like main.js it publishes
   `html.has-select-bar` and `--select-bar-h` so the mini player rides above it, cleared when it hides and when the view is left.
3. **The index.** A `nav` under the "Older than" control with one `ui.button` per non-empty section (Watched, Unopened,
   Duplicates, Biggest), labelled with its count and size, wrapping. Shown from two non-empty sections up (one section needs no
   index). A tap calls `scrollIntoView` on the section (smooth, instant under reduced motion); the section's `scroll-margin-top`
   is the fixed header plus the safe area plus a gap, so the heading is not under the header. The scroller is the window (to be
   confirmed by measurement below), and this is not a view swap, so the reset/restore rule is untouched.
4. Header counts and the index recompute after rows are moved, so they never go stale.

Not built: collapsible sections, thumbnails, new groups. The "Older than" control and the empty state stay.

## Acceptance
1. Select all selects only that section's rows, never a keeper; the partial state shows; a second tap clears.
2. A section's Move to Trash confirms once with that section's count and size; Cancel and Esc send nothing; a changed shortlist
   deletes nothing; only `DELETE /api/videos/<id>` is ever sent.
3. The bar's count and size track the selection, it is hidden at zero, and it sits above the tab pill at 320, 390, 430 and desktop
   without covering the last row.
4. The index lists only non-empty sections with correct totals; a tap scrolls that section's heading below the header.
5. A source lock: the only delete call in cleanup.js is inside `cleanupRunDeletes`, reached only from the confirmed path.
6. lint, lint:ui, lint:overlay, the full `npm test` and `test:geometry:fast` show no new failure.

## Evidence

- Unit: cleanup-view 14 tests (8 new), with cleanup-suggest and button-label-rule `# tests 40 # pass 40 # fail 0`. Mutants killed: keeper filter removed
  (select-all and trash path), `ok !== true` weakened, dropped-id check disabled.
- `npm run lint`: 0 errors, 6 warnings (pre-existing). `lint:ui` OK (TOTAL 3141, equals the ledger). `lint:overlay`: 0 violations.
- Full `npm test`: `# tests 13569`, `# pass 13544`, `# fail 15`, `# skipped 10`. All 15 are in the known local set: NFC/NFD (415, 4215, 4216, 4222),
  pre-extract-audio (1064), roku-compat (1407, 1408), ytdlp-grandchild-hang (2206-2209, 2215, 2221, 2222), docs mapfile hook (9101). None touch Cleanup.
- `test:geometry:fast`: 14 checks - 14 ok, 0 FAIL, 0 XFAIL (expected), 0 XPASS; 5 scenes in 26s.
- Measured (headless Chromium, real app and CSS/JS, suggestions mocked to 28 items), width: bar top-bottom / left-right / tab pill top / index / heading after jump:
  - 320: 452-496 / 8-312 / 504 / top 234, 4 rows / 64
  - 390: 728-772 / 8-382 / 780 / top 216, 2 rows / 116 (page-end clamp)
  - 430: 816-860 / 8-422 / 868 / top 216, 2 rows / 204 (page-end clamp)
  - 1280: 744-788 / 12-1268 / no pill / top 187, 1 row / 111 (page-end clamp)
  Header bottom 56 at every width; the window is the scroller; section buttons 32 px tall; Select all 102 px in both states; last row clear of the
  bar at the end of the page; no page errors. The "Older than" control overflowed 320 by 7 px (pre-existing) and now scrolls in its row; no sideways scroll at any width.

Not verified: a real phone (touch, safe area, the mini-player lift), CI (Node 22 and 24), the review gate.

## Gate
Gate: APPROVED r1 @74c58697 - security-brief (none; no server route or permission file changed (only lib/cleanup/shell.js static HTML shell, package version, css, docs, tests), delete still one DELETE /api/videos/<encodeURIComponent id> per item after confirm and a fresh-shortlist re-check, ids filtered to the server shortlist minus keepers, titles and labels set via textContent, localStorage only the existing ft-cleanup-days integer)
Gate: APPROVED r1 @74c58697 - adversary (no path trashes something unmeant: the server puts each id in ONE group and never lists a keeper (suggest.js: taken starts as the keeper set); a section button sends only its own section's selected ids; every path goes through moveToTrash: busy (one confirm, double tap and racing section buttons ask once), the confirm must answer exactly true, then a re-fetch, and cleanupStillSuggested drops all on any missing id or changed reason or keeper, so a keeper or an id changed between confirm and delete is never sent; 'Older than' is ignored while busy; the router destroys the outgoing view before init, and destroy clears the lift; Home leaves select mode on view abort, so the two bar writers never overlap; unit cleanup-view + cleanup-suggest 37/37; 79 integration files touching delete or cleanup: 886 tests, 884 pass, 1 fail (the known NFC/NFD), 1 skip; 15 mutants: 9 killed (keeper filter in the trash path, section button sending ALL selected, Select all taking keepers, no busy guard, no dropped-id check, Select all never clearing, bar never hiding, ok === false, plus the source lock), 6 survived; W1 nothing tests the bar's lift lifecycle: dropping destroy's publishBarLift(0) or the clear at zero selected passes, which is the has-select-bar / --select-bar-h leak you asked about; the code is right today and the cost is cosmetic (the mini player stays lifted on other pages), so it is safe to ship disclosed; add two tests; S1 render resetting the selection on a re-render or an 'Older than' change is unbound (safe anyway: moveToTrash keeps only shown ids and the re-check runs); S2 removeRows pruning the section lists is unbound (Design 4, headers and index never stale); S3 the busy guards on 'Older than' and Select all are unbound; the re-check makes both safe)
Gate: APPROVED r1 @74c58697 - qa (lint 0 errors/6 warnings; lint:ui OK; lint:overlay clean; focused tests cleanup-view+cleanup-suggest+button-label-rule 40/40; test:geometry:fast 14 ok/0 FAIL; no em dashes; own Playwright probe at 320x568, 390x844, 430x932, 1280x800 all pass: bar fixed inside viewport at 452-496, 728-772, 816-860, 744-788 and above the tab pill (pill top 504/780/868), no sideways scroll at any width, Select all 102x32 in both states, bar and section buttons 32 px tall, index 4 buttons 32 px tall, jump lands heading at 64 under the 56 px header with the window as scroller, last row clear of the bar at page end, Select all took only the section, Esc sent no DELETE, OK sent 8 DELETEs only the section ids, index recomputed 4 to 3, bar hidden and has-select-bar cleared, no page errors; 14 mutants run: Select all across sections, no toggle-clear, no partial text, section trash sends all, bar never hidden, index min 1, index lists empty sections, no scrollIntoView, stale index all red; S1 survivors with no unit binding: select-bar class in the shell, .cleanup-group scroll-margin-top, .cleanup-groups.has-bar clearance (only my probe binds them), add source locks; S2 publishBarLift is untestable in jsdom (offsetHeight 0), bound only by the probe (--select-bar-h 44px measured); bookkeeping 1.412.0 in package.json, lock x2, releases.json, ROADMAP, DEVICE-CHECKS (FEATURES.md does not list Clean up); builder full npm test 13569/15 fail not rerun; PR #211 CI not finished at check time: lint, secret-scan, ci 22 shards 2 and 4 pass, audit, ci shards 1 and 3, ci 24 and all visual legs pending)

## Follow-ups (gate r1 suggestions, not taken)
- Bind the bar lift lifecycle: `destroy()` and the zero-selection path must clear `has-select-bar` and `--select-bar-h` (adversary W1, qa S2; jsdom has no layout, so a probe or a stubbed `offsetHeight`).
- Source locks for the shell's `select-bar` class, `.cleanup-group` `scroll-margin-top` and `.cleanup-groups.has-bar` clearance (qa S1).
- Bind: a re-render or "Older than" change clears the selection; removeRows prunes the section lists; the busy guards on "Older than" and Select all (adversary S1 to S3; all safe today through the re-check).

## Close-out (bookkeeping after approval, no re-check per RELEASING.md)
`git diff --name-only 74c58697..HEAD` before this commit:
```
docs/exec-plans/active/2026-12-02-cleanup-sections.md
```
