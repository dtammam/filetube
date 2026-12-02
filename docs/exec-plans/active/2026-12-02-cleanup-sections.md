---
plan: cleanup-sections
harness: v2 · full (a destructive surface: a section-wide Move to Trash)
branch: feat/cleanup-sections
anchor: outcome
status: Building
next: build, run the checks, measure at 320/390/430/desktop, then the full gate
builder: Sonnet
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
