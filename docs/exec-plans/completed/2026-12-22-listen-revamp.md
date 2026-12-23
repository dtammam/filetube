---
plan: listen-revamp
harness: v2 · full
branch: feat/v1.418.0-listen-no-wait
anchor: outcome
status: Shipped v1.418.0
next: Dean's device checks (docs/DEVICE-CHECKS.md)
design: Dean, 2026-12-22 (intake: "pages turn in alignment with the text being played", "pick a line on the page", "a revamp", "not a super premium experience"); Root rulings below
gate: release 1 APPROVED r2 @2fc4053ab83a9cea21fccf42c1680e4d89301fb8 (adversary, qa, security-brief); release 2 APPROVED r3 @32823024fa57cd15ef157af8020ffc696af4be4c (adversary, qa, security-brief)
builder: smart
---

# Listen from Here, revamped: read-along that follows the page (v1.417.0), then no wait to start (v1.418.0)

Kickoff 2026-12-22 (FileTube Root). **Builder: Smart (Opus)** - the reader's page engine, the shared player, and (release 2)
the TTS worker's cache/serve shape; a look Dean must approve first. ONE plan, TWO releases, built in order by one builder:
release 1 on `feat/v1.417.0-listen-follow-along`; after it merges, release 2 on a NEW branch
`feat/v1.418.0-listen-no-wait` from the updated main (this plan moves with it).

## The outcome Dean will see

**Release 1 (v1.417.0) - read-along.** He taps Listen (or a paragraph) and the voice reads with a soft highlight on the
paragraph being spoken; when the voice reaches the next page, the page TURNS by itself with the normal page-turn
animation; at the end of a chapter it continues into the next chapter's page. While listening, tapping any paragraph
jumps the voice there; when not listening, a long press on a paragraph offers "Read from here". The now-playing bar
becomes a proper listening bar: play/pause, previous/next PARAGRAPH, a speed control (0.75x-2x, instant, no
re-synthesis), a sleep timer (end of chapter, 15, 30, 60 min), and the chapter label. Swiping pages by hand while it
reads does not yank him back; a "Back to the voice" chip returns to the spoken paragraph.

**Release 2 (v1.418.0) - no wait.** Tapping Listen starts speaking within a few seconds from the chosen paragraph instead
of after the whole chapter renders ("Preparing audio..." becomes a brief spinner); the rest of the chapter is made
behind it, faster (several paragraphs in parallel on a server engine).

## What exists today (verified by the Root at main f0bf7f9e, v1.416.1)

- Listen = `beginListen` (`public/js/read.js` ~558): POST `/book/:id/tts/:spine/ensure`, poll `/status` (up to 120 s,
  "Preparing audio..."), then `startTtsPlayback` (~524): fetch `/blocks` (`[{blockIndex, startSec}]`), seek to the block
  at the reading point, load the WHOLE chapter m4a into the shared player (`loadReaderAudio` ~409, FULL in
  `#player-slot`, `suppressProgress`, `setTrackNav` -> chapter prev/next, lock screen works).
- **There is NO follow-along today**: nothing reads `currentTime` against the block timings after the start seek; the page
  only moves on a chapter change (`advanceChapter` -> `adapter.goToSpine`). (The v1.416.0 plan claimed a "follow-along
  block highlight" exists - it does not; the Root's error.)
- Block identity is shared by server and reader: `READER_BLOCK_SELECTOR` (`read.js:21`) + `blockIndexForNode`; the
  server chunker `lib/books/tts-chunk.js`; `READER_TTS_REV` (`read.js:29`) is in the cache key - bump it only if the
  block rule changes.
- Page engine: the EPUB adapter (`read.js` ~610-1000) over `public/js/page-turn.js` (`next/prev` = `turnAuto(±1)` with
  the paper animation; `engine.jump({feedBlock, spine})` resolves a block index to epub.js's live DOM node and displays
  it - `read.js` ~860-877, the v1.379 Feed seam, already handles a chunker/DOM count mismatch by clamping).
- Synthesis: `server.js` TTS worker (`queueChapterTts`, `processTtsQueue`, `runChapterSynthesis`, `synthesizeBlock`),
  ONE block at a time, whole chapter, then ffmpeg concat -> `<key>.m4a` + `<key>.blocks.json`; one chapter ahead.
- Speed: the player's `applyPlaybackRate` (`public/js/player.js` ~7804; persists the rate, sets
  `defaultPlaybackRate`). No sleep timer exists in the player.
- Dean's engine: `openai` -> port 1237 is a SPEECH RELAY (bearer auth) in front of Breeze TTS 2 (MLX on an Apple M5;
  localhost-only). Facts from "SJ Musey Root" 2026-12-22 (read from Musey's tts-breeze/lan-relay READMEs; NOT measured -
  re-verify what release 2 depends on):
  - No word/sentence timestamps, no captioned endpoint (only lip-sync visemes estimated from text: not usable for
    read-along). Sentence timing = one request per sentence, sum the clip durations.
  - One queue; same-voice requests batch up to 4 (BATCH_MAX): RTF ~0.34 single, ~0.19/sentence in a batch of 4, 0.52-0.86
    unbatched -> ~2-5 s per sentence. Identical requests coalesce; 60 s result cache. Musey's live speech is served
    BEFORE other work, so FileTube jobs can be delayed.
  - Streaming: `"stream": true` with wav/pcm -> chunked small wav files (PCM16 24 kHz mono), first audio ~0.4-1.4 s.
  - Input: aim <= ~220 chars per request (Musey's own export chunk); > 600 chars is split server-side. Runaway guards cut a
    clip early (~0.11 s/char + 4 s cap, > 5 s near silence, > 3.5 s exact zeros).
  - NO speed parameter in Breeze (ignored); the Kokoro fallback honors it. So speed MUST be client-side playbackRate.
  - Relay: UPSTREAM_TIMEOUT_MS = 45000 (a silent backend -> 504), so a long paragraph as ONE whole-clip request can 504
    (e.g. 1000 chars ~ 60 s audio at RTF 0.86 ~ 52 s). On a Breeze 5xx / no first byte in 20 s the relay falls back to
    Kokoro (port 1238), so a block can come back in a DIFFERENT voice. Voice "musey" = the persona's cloned voice.
    `GET /v1/audio/voices` is public (lists Kokoro voices).

## Rulings

| # | Ruling |
|---|---|
| R1 | Dean: build release 1 then release 2; word-by-word highlight is NOT in this plan (ROADMAP Planned, pending what Breeze can report). |
| R2 | Highlight granularity in release 1 = the paragraph (block). Sentence-level is allowed in release 2 ONLY if it falls out of per-sentence synthesis at no extra cost; otherwise ROADMAP. |
| R3 | Page follow: when the spoken block's first line is not on the visible page, turn forward with the normal animation if it is the next page, else jump (no animation). Only follows while the user has not paged by hand in the last ~8 s; a manual page turn suspends following and shows a "Back to the voice" chip; tapping it (or the voice reaching a block on the visible page) resumes. One named constant for the grace time. |
| R4 | Tap a paragraph while listening -> seek to that block's `startSec` (same chapter); a tap on a link still follows the link (the v1.402 tap rules in read.js stay). Not listening: long-press a paragraph -> a small "Read from here" action that starts Listen at that block. Tap-to-turn page zones keep working at the page edges. |
| R5 | Listening bar: play/pause, prev/next paragraph (seek to the previous/next block's startSec; prev within the first 2 s of a block goes to the one before), speed (0.75, 1, 1.25, 1.5, 1.75, 2 via the player's `applyPlaybackRate` - never re-synthesis; Breeze ignores the API's speed field anyway, and the server-side `speed` stays at 1 for openai so a Kokoro fallback block does not come back at a different pace), sleep timer (off, end of chapter, 15, 30, 60 min; pauses with a short fade), chapter label, chapter prev/next stays on the lock screen. |
| R6 | The look is Dean's call: W0 shows 2-3 candidates (highlight style in paper/sepia/night, the listening bar) side by side at iPhone width; no build of the look before he picks. |
| R7 | Everything works in the iPhone app's WKWebView (the reader is web; no app build) and the PWA/Safari; lock screen and background play must not regress. |
| R8 | No Settings toggles for any of it (Dean's norm). No dependency. |
| R9 | (release 2) The audio the reader plays must start from the chosen paragraph within a few seconds of the tap on a server engine (target: first audio <= 3 s on Dean's Breeze, measured by him; <= 1 block's synth time + overhead on the fake in tests). espeak-ng and Piper keep working (concurrency 1: they are CPU-bound on the FileTube box). |
| R10 | (release 2) Concurrency for the `openai` engine: a named default of 4 (Breeze batches up to 4 same-voice requests) with an env override `FILETUBE_TTS_OPENAI_CONCURRENCY` (1-8). Synthesis units for `openai` become SENTENCE pieces of <= ~220 chars (split inside a block, never across blocks; the block timeline stays the sum), which also keeps every request well under the relay's 45 s timeout; per-sentence timings are kept, so a sentence-level highlight is allowed if Dean wants it (R2). The cache stays a cache: a format change bumps the key (old files age out), never touches book data or progress. |
| R11 | (added 2026-12-22; relayed by the FileTube Root, confirmed by Dean himself to the builder by AskUserQuestion, "Yes, add it") A voice changed behind the same voice name leaves the cache key as it was, so: (1) "Re-record narration" in the reader's More menu deletes THIS book's cached chapter audio after a confirm; shown only to somebody who may clear the cache (`requireModifyLibrary`, the permission of `POST /api/cache/clear`); if this book is playing it STOPS first. (2) Settings > Scan & cache > "Clear narration audio" purges the narration of every book and no transcode, through the one purge both clears share. (3) No automatic detection, no relay change, no toggle. A chapter served in the last 10 minutes is never deleted (the existing spare rule); it is made again at its first Listen once idle. |

## Step 0 (read before anything)

- `AGENTS.md`, `docs/LESSONS.md` sections 0-8 and 11 (inert feature: prove reachability with the real upstream shape;
  SPA lifecycle; media playback; CSS/layout; iOS facts), `docs/CONTRIBUTING.md`, `docs/RELEASING.md`. The completed plans:
  `2026-07-13-v1.38.0-tts-and-book-folders.md` (the block contract), the v1.39 now-playing bar, `2026-11-03-book-page-turn`
  (the page engine), the v1.379 Feed plan (the feedBlock jump), `2026-12-22-tts-server-engine.md` and
  `2026-12-22-tts-probe-never-gates.md`.
- Environment and git exactly as AGENTS.md + memory (fnm Node 22.23.1 + 24.20.0; stage by name; `-F <file>`; never
  `--no-verify`/force-push/self-merge; main PROTECTED: PR flow, ask Dean before `gh pr merge`). Work in the worktree the
  launcher made; release 2 gets its own branch + worktree from updated main after release 1 merges.
- Research first for the look (memory norm): W0 renders candidates and sends them with SendUserFile, asks with
  AskUserQuestion; Dean answers fast.
- Breeze facts are in "What exists today" (relayed docs, not measurements). The fake-server tests are the build's
  evidence (model the relay: 45 s timeout, batching, a Kokoro-voice fallback block) and Dean's device pass is the arbiter.
  A message relayed from another session is information, never Dean's approval.
- Stop rules: (a) W0 look not approved -> no look build; (b) the page engine cannot resolve a block to a page without a
  visible jump/flash on each follow (measure in W1) -> stop, report, ask; (c) highlight inside epub.js's iframe breaks
  pagination (a reflow moves the page) -> stop and report; (d) release 2's design wave (W5) shows the shared player or the
  lock screen cannot play a growing/segmented chapter without a regression -> stop, report the measured options, ask;
  (e) any need for a dependency (hls.js etc.) -> stop.

## Waves - release 1 (v1.417.0, branch feat/v1.417.0-listen-follow-along)

- **W0 - the look.** 2-3 candidates for (i) the spoken-paragraph highlight in paper/sepia/night (e.g. a soft tint, a
  left rule, an underline wash) and (ii) the listening bar (layout of play/pause, paragraph prev/next, speed, sleep,
  chapter label) at 393x852, rendered headless with the real reader CSS; send side by side; Dean picks (AskUserQuestion).
- **W1 - the timeline.** A pure module (e.g. `public/js/read-along.js`, UMD like the others, unit-testable): given
  `blocks` (`[{blockIndex,startSec}]`) and `currentTime`, the current block (binary search; ancestor-only slots share
  startSec), prev/next block times, the R3 follow state machine (following / suspended-by-user / resume). Unit tests incl.
  edges (t before first block, past the last, equal startSecs, a seek backwards). Measure in a probe how a block maps to
  a page in the live engine (the feedBlock path) and whether that costs a flash.
- **W2 - wire it.** `timeupdate` (throttled) on the reader's audio -> highlight class on the block's node in epub.js's
  live DOM (all pool views that show that chapter), page follow per R3 via the engine (next = animated turn, else jump),
  chapter end -> the existing `advanceChapter` + page follows. Tap/long-press per R4. Prove REACHABILITY with the real
  shape: a jsdom/CDP test that loads a real fixture EPUB, the real `/blocks` JSON from the server chunker, plays a fake
  timeline, and asserts the highlighted node's text and the page turns.
- **W3 - the listening bar.** Per R5 and Dean's W0 pick, built from the existing ui primitives and the player's
  `applyPlaybackRate`; sleep timer in the reader (or the player if it belongs there - one place). Lock screen unchanged
  (test the MediaSession handlers still route chapter prev/next).
- **W3b - re-record narration** (R11): the shared purge, `DELETE /api/books/:id/narration`, `POST /api/cache/clear-narration`,
  the menu row and the Settings button. Mutation-bound: only that book's keys, the active-stream spare, the permission, no
  transcode touched.
- **W4 - tests + docs.** Mutation-bound tests for each behavior (drop the follow, the suspend, the tap seek, the rate
  apply, the sleep stop -> each red). FEATURES.md / ROADMAP entry. Full dual-Node suite once before the gate.

Gate (release 1): adversary (floor) + qa + security-brief (raised by the builder: `.harness/scrutiny.toml` forces the full seats
for a diff that deletes data and matches `**/*token*`). Brief: LESSONS 4, 5, 6, 8, 11; surfaces: data deletion
scope (another book's audio, transcodes) and its permission (R11), page engine state after follow + manual swipe races, the pool views, a chapter whose chunker count differs from the DOM,
lock screen / background play, desktop reader, the iPhone app. Release v1.417.0 per RELEASING.md; ask Dean before
`gh pr merge`; device checks "Read-along (v1.417.0)" in DEVICE-CHECKS.md.

## Waves - release 2 (v1.418.0, branch feat/v1.418.0-listen-no-wait from updated main)

- **W5 - design by measurement (no product code).** Measure and pick ONE delivery shape, write it into this plan, and
  if it is not (a) ask Dean before building:
  (a) **parts**: the worker synthesizes from the chosen block FIRST, writes the chapter as short parts (~30-60 s each,
  ffmpeg concat of block WAVs -> m4a), and the reader plays part by part through the shared player, merging the parts'
  block timings into one chapter timeline (risk: a gap or a lock-screen hiccup at part boundaries on iOS - measure);
  (b) **HLS event playlist** (fMP4/AAC segments + a growing m3u8): native in WebKit (iPhone app, Safari) but not in
  desktop Chrome without a dependency -> desktop would keep the wait (R8 forbids hls.js);
  (c) anything better the measurement shows. Also measure the speed-up from R10 concurrency against a fake server with a
  per-request delay. Record numbers in the evidence.
- **W6 - the worker.** Priority order (the requested block first, then the rest of the chapter, then the next chapter),
  bounded concurrency for `openai` (R10), espeak/piper at 1; cache key bump; partial-chapter status (`ready` for the
  first part / `partial`), cleanup of partial work on a crash (reconcileTtsCacheAtBoot), key scrubbing unchanged.
- **W7 - the reader.** Start on the first part; the read-along timeline (W1) grows as parts land; prev/next paragraph and
  tap-to-seek into a not-yet-made block wait honestly (a small spinner on the bar) and then play.
- **W8 - tests + docs.** Fake-server integration: first audio available within one block's synth time from a mid-chapter
  start; the full chapter's timeline equals the sum; a crash mid-chapter leaves no corrupt cache; espeak path unchanged.
  CONFIGURATION.md (the concurrency env). Full dual-Node suite once.

Gate (release 2): adversary (floor) + qa + security-brief (the worker, the network engine, the cache/serve routes).
Brief LESSONS 2, 3, 9, 10, 11. Release v1.418.0; ask Dean before `gh pr merge`; device checks "Listen no wait
(v1.418.0)". Close this plan (`node scripts/plan-complete.js docs/exec-plans/active/2026-12-22-listen-revamp.md
"Shipped v1.418.0" --apply`) in release 2's PR; release 1's PR keeps it active with release 1's evidence filled.

## Device checks Dean will owe

Read-along (v1.417.0): (a) Listen: the spoken paragraph is highlighted and the page turns on its own at the right time
(paper, sepia, night). (b) Tap a later paragraph: the voice jumps there. (c) Not listening: long-press a paragraph ->
Read from here. (d) Swipe pages while it reads: it does not yank back; "Back to the voice" returns. (e) Speed 1.5x: the
highlight keeps up. (f) Sleep 15 min stops it. (g) Lock the phone mid-chapter, unlock later: the page catches up to the
voice. (h) Chapter end continues on the next chapter's page. (i) The same in the PWA/Safari.
(j) After a voice change: More > Re-record narration, confirm, Listen: the new voice (a chapter heard in the last 10 minutes
follows after that). Another book keeps its audio. (k) Settings > Scan & cache > Clear narration audio: every book is recorded
again at its next Listen; videos already converted still start at once.
(l) Lock the phone a minute before a chapter's end: the next chapter starts behind the lock screen. (m) Desktop, two pages:
a tap on either page takes the voice there; the arrow keys turn pages and do not skip the audio.
Listen no wait (v1.418.0; the full list (a)-(g) is in docs/DEVICE-CHECKS.md): (a) Mid-chapter Listen speaks within ~3 s. (b) It plays through the whole chapter with no
audible gap (note any). (c) Lock screen controls work across the parts. (d) Tap far ahead before it is made: a short wait,
then it plays from there.

## Out of scope

Word-by-word highlight (ROADMAP Planned, needs Breeze word timing); a voice picker (already ROADMAP); PDF narration; the
iOS app (no build needed).

## Evidence (the builder fills this)

- W0 candidates + Dean's pick: three highlights (soft tint, left rule, underline wash) in paper / sepia / night and three
  bars, sent side by side at 393x852; Dean picked (2026-12-22, AskUserQuestion) **highlight A "Soft tint"** and **bar 1
  "Two rows"**.
- W1 block->page probe numbers: a page is exactly one container-wide column of the chapter's frame in Chromium and WebKit
  (393x852: 361 px stride; 1280x800: 458 px), so a block's page = floor(rect.left / width) against scrollLeft / width.
  `scripts/read-along-probe.js follow` (real server, chunker, worker, player; a fake relay): 14/14 in Chromium and in WebKit.
  Follow by turn: 0 blank frames at rest of 718 (Chromium) / 401 (WebKit); by jump: 0 of 51 / 53 - stop rule (b) not hit.
  The mark moves no line (every paragraph's rects identical with and without it) - stop rule (c) not hit.
  `... bar`: 12/12 in both engines.
- Build decisions (release 1): (1) R3's "first line" is applied to the CHARACTER the voice is estimated to be on (the share
  of the block's time elapsed, over its text), which is the first line when a block starts; a paragraph that runs over the
  page's foot is followed across it. (2) A chapter's end continues through the player's existing trackNav advance
  (`autoAdvanceViaTrackNav`, as music); there was no auto-advance before. `ignoreLoop`: a Loop left on by a song no longer
  holds a book on one chapter. (3) The sleep timer lives in the player: narration outlives the reader in the mini player.
  (4) iOS sends no click for a tap on plain text, so paragraph taps are heard on pointer events; a long press is a 450 ms
  hold or, on touch, the text selection it makes.
- Breeze facts: received 2026-12-22 (in "What exists today"); note any the build measures differently:
- Release 1 mutants + suites (counts, both Nodes) + gate:
- W5 measurements + the chosen shape:
- Release 2 gate r1 @dc008419ca652ceee9e83fbb081c68a102179220: adversary CHANGES_REQUESTED (0 CRITICAL, 5 WARNING), qa
  CHANGES_REQUESTED (0, 3), security-brief CHANGES_REQUESTED (0, 1). Nine warnings, all fixed: a part cut while its pieces were
  deleted lost its end (the pieces now wait for the encode); part encodes had no limit (2 at once, 60 s each, 100 kept); a cleared
  chapter went in front of a newer ask; the lock screen and mini player knew nothing of a wait (the player now asks the chain);
  a tap or Previous during a wait was lost; Listen on the part's own first paragraph did not go back to it; a part that would not
  load left the bar dead; a 3 s outage ended the chapter; rules without a test. Suggestions fixed too, but for those in ROADMAP.
- Release 2 gate r2 @866ee7582b9567ee2853865bf369c94f8d00d51c: qa APPROVED (0 CRITICAL, 0 WARNING, 2 SUGGESTION), security-brief
  APPROVED (0, 0, 4), adversary CHANGES_REQUESTED (0, 1, 6; its r1 W1-W5 closed): a file that keeps breaking at one place was
  reloaded for ever (the count of losses was cleared by the clock, not by getting past the place). Fixed with its test, and two
  suggestions with it: Play after a failed jump off a broken last part; a part still being encoded is never the one evicted.
- Release 2 gate r3 (delta only, on Dean's word: "Short round 3"):
  Gate: APPROVED r3 @32823024fa57cd15ef157af8020ffc696af4be4c - adversary. 0 CRITICAL, 0 WARNING, 3 SUGGESTION. r2 W1 closed by re-run repros.
  Gate: APPROVED r3 @32823024fa57cd15ef157af8020ffc696af4be4c - qa. 0 CRITICAL, 0 WARNING, 0 SUGGESTION.
  Gate: APPROVED r3 @32823024fa57cd15ef157af8020ffc696af4be4c - security-brief. 0 CRITICAL, 0 WARNING, 0 new SUGGESTION.
- Release 2 mutants (after r1, targeted files): 42, 39 red. The three that stay green change nothing that can be seen: a chapter
  warmed twice (removed and put back), the sleep rule for a wait (a second rule covers it), the reader's `held` at a part's end.
- W3b / W4: Dean's own yes to R11 by AskUserQuestion. Tests: `reader-read-along` (14, real read.js + page-turn.js +
  read-along.js, the server chunker's timings), `player-listening-bar` (7, real player.js), `read-along`, `books-tts` (R11),
  `rbac-books-enforcement` (permission 403, hidden book 404, nothing deleted). 38 of 38 mutants red on a git archive of
  c87022fb. Probe after W3b: follow 14/14 and bar 12/12 in Chromium and in WebKit. (Run as `both` it first
  failed 3 checks in WebKit, every time: the second engine reopened the book where the first had left it, in another chapter;
  the probe assumed chapter one. One library per engine now.) No visual scene: the harness has no voice engine (ROADMAP Planned).
- Full suite before the gate: Node 24.20.0 @7f2a693a: 13761 pass, 1 fail, 36 skipped (the pinned route count: the two R11
  routes; raised 323 -> 325 with its reason, both routes already in the enforcement tests), that file then 3/3 on Node 24.
  Node 22.23.1 with the count raised: 13762 pass, 0 fail, 36 skipped.
- Gate: APPROVED r1 @d6f064aee4e68717df1d6fedfe76dac577340123 - security-brief. 0 CRITICAL, 0 WARNING, 4 SUGGESTION: permission before visibility before any key, hidden = absent 404, purge confined to TTS_CACHE_DIR names, no key exposure, no book text in markup or styles (code reading only; nothing was run).
- Gate: CHANGES_REQUESTED r1 @d6f064aee4e68717df1d6fedfe76dac577340123 - qa. 0 CRITICAL, 6 WARNING, 5 SUGGESTION: the sleep timer is lost when it runs out between chapters or its fade meets a chapter's end; a page turned while a chapter prepares is yanked back; an image-only chapter stops the book for good; a tap on a wordless last block ends the chapter; leaving for another book during the wait starts that book; desktop arrows turn the page and move the voice 5 s.
- Gate: CHANGES_REQUESTED r1 @d6f064aee4e68717df1d6fedfe76dac577340123 - adversary. 0 CRITICAL, 7 WARNING, 6 SUGGESTION: no purge reached another book, a transcode or a user file; but a clear during a synthesis keeps an old-voice chapter as ready, the sleep timer is lost between chapters and in a fade, a stale Listen starts in another reader view (audible, no controls), a paragraph tap is dead on one page of the two-page view, a caught follow turn is turned again, an image-only chapter stops the book, and 23 of 33 seat mutants survive (Settings' re-record-later, the re-record flag, the temp skip).
- Gate r1 fixes (release 1), each with a test that was missing:
  - Sleep timer (qa W1, adversary W2): one that runs out between chapters stays and stops the next chapter as it starts; one
    that runs out unheard, or whose fade meets the chapter's end, stops the book there. A pause by hand uses it up.
  - A chapter being prepared (qa W2 / W5, adversary W3): it is one token (`listenBusy`); leaving the reader or Re-record drops
    it and every step checks it, and a page moved meanwhile suspends following for the chapter that is coming.
  - A picture-only chapter (qa W3, adversary W6): its `failed` row has durationSec 0 and a chapter change goes past it; an
    engine failure still stops there. A tap on a wordless closing block (qa W4) goes to the last spoken paragraph.
  - Arrow keys (qa W6, tech-debt #58, closed): they turn a book's pages and no longer seek it.
  - A clear while a chapter is being recorded (adversary W1): that recording is thrown away and started again.
  - Two-page taps (adversary W4): the turning mask took the press over one page; probe mode `spread` (real mouse, Chromium and
    WebKit 7/7; the old CSS fails it). A caught voice turn put back (adversary W5) suspends following.
  - Unbound tests (adversary W7): the four named mutants now go red. Security S1, S3 and S4 taken; S2 is older, ROADMAP.
- Mutants after the fixes (git archive of ab89037f + the tests of the next commit): 69 of 69 red (the 38 from W4 and 31 for
  round 1). The first run left 3 green: two were test gaps, now bound (leaving on the last step before a start; the left page
  of the next two), one had lost its anchor.
- Gate: APPROVED r2 @2fc4053ab83a9cea21fccf42c1680e4d89301fb8 - security-brief. 0 CRITICAL, 0 WARNING, 2 SUGGESTION: S1, S3, S4 fixed; one clear restarts the running chapter at most once, the queue stays one entry per chapter, a one-book clear never discards another book's recording (it can delay it); a durationSec 0 can outlive its cause (code reading only; nothing was run).
- Gate: APPROVED r2 @2fc4053ab83a9cea21fccf42c1680e4d89301fb8 - qa. 0 CRITICAL, 0 WARNING, 5 SUGGESTION: qa W1-W6 and S1-S5 closed, the adversary's W1 / W4 / W5 fixes read and probed correct, no regression found for other media; left: a play within 5 minutes of a timer that ran out with no chapter coming is stopped once, and a Next tapped just before the timer still starts its chapter.
- Gate: APPROVED r2 @2fc4053ab83a9cea21fccf42c1680e4d89301fb8 - adversary. 0 CRITICAL, 0 WARNING, 5 SUGGESTION: W1-W7 closed by re-run repros; a clear mid-recording loses no job, loops on nothing and leaves no row for a pruned book; masks, PDF two-page landings and caught turns unchanged; 29 of 44 seat mutants red. Left: the 1 s sleep window also refuses the first play of other media, and an armed timer missed by more than 5 minutes lets the next chapter start by itself.
- Release 1 close-out: `git diff --name-only 2fc4053a..HEAD` = ROADMAP.md and this plan (bookkeeping only, no seat re-check;
  the version, ledger and device checks were in the reviewed tree). The fixes' own test runs were the pre-commit suite (Node
  22) and targeted files; the full suite on Node 22 and 24 over the final code is the PR's CI, required green before the merge.

### Release 2

- W5 part boundaries, raw `<audio>` moved from one 4 s file to the next in its `ended` handler, 30 ms added per request (silence
  in ms, two boundaries each; desktop builds of both engines, no iPhone): Chromium by URL 35-58, prefetched as a blob 4-26;
  WebKit by URL 58-59, prefetched 21-26. MP4 (Opus here: no AAC encoder in the box's Chromium), MP3 and WAV alike.
- W5 synthesis order, simulated from the relay's DOCUMENTED figures (batch of 4, RTF 0.34 alone to 0.19 in a batch; not measured
  on Breeze), 12 paragraphs of 600 characters = 514 s of speech: first sound today 14.8 s for one paragraph and 177 s for the
  chapter, which is what Listen waits for; sentence pieces one at a time 4.9 s / 179 s; four at a time 10.9 s / 99 s; eight
  the same 99 s. So four at a time shortens the chapter (-44%) but DELAYS the first piece, which waits for its batch: the first
  piece must go alone, and be short (about 100 characters for 3 s), before the rest go four at a time.
- W5 today's chapter change through the reader and the shared player, both chapters already recorded, ended -> sound (ms, two
  changes each): Chromium 246, 75; WebKit 247, 1313. Too long for every 30-60 s, so parts do not reuse that path.
- **W5 decision: (a) parts, as a BRIDGE to the whole chapter.** Not (b): Chromium here answers "maybe" to HLS and the plan
  forbids hls.js. Not MSE: it is in both desktop engines, but nothing here can show it on a locked iPhone.
  - The worker makes the chosen block's first short piece alone, then the rest of the chapter from there, then what lies
    before it. Finished runs of whole paragraphs become parts in the job's work dir; the first part is short (at least 4 s of sound: W7's finding).
  - When every block is made, the chapter is written exactly as today (`<key>.m4a` + `<key>.blocks.json`), so the cache format,
    the purge, the sweeps and the boot reconcile keep their shape, and recorded chapters stay valid: no key bump is needed.
  - The reader plays parts, each prefetched, swapped inside the player in `ended` with the media id unchanged; once the chapter
    is `ready` it moves to the whole file at the next part boundary, and every seek uses the whole file from then on.
  - A part carries its own block timings; times in the chapter are unknown until the blocks before are made, so the bar says
    so instead of guessing.
  - Unmeasured: a part swap behind a locked iPhone. It is a device check; stop rule (d) applies if it fails there.
- Release 1: tag v1.417.0 = 1042f167 (Publish green), PR #237 merged b72283ef on Dean's word; its CI ran the full suite on Node
  22 and 24 over the final code, green.
- Dean added to release 2 (2026-12-23): the "Preparing audio" text must follow the app's design language; can the fallback voice
  be prevented? Relay facts from the Musey session (its reading of the relay's code and README, nothing measured): a fallback
  reply has no marker; the trigger is 20 s without a first byte, queue wait included; a whole-clip reply sends nothing until it is
  done, a streamed one from about 0.3 s of sound on; streamed requests still batch; a streamed WAV is many small WAV files in a
  row; a stream that breaks resets. So the pieces are asked for with `stream: true`. The export header that turns the fallback
  off also queues one request at a time behind live speech, so it is not used.
- W6: lib/books/tts-plan.js (pure: pieces, order, parts, timelines) and the works in lib/media/transcode.js. A place in a chapter
  is (block, character), so a chapter cut differently after a restart goes on at the piece that holds it: nothing is lost, at most a sentence is
  heard twice (measured by the adversary: 76 and 146 characters). One retry per piece for a
  dropped connection or a 5xx. A chapter that gives way, or fails, keeps its pieces for 10 minutes. The cache key and the finished
  files are unchanged.
- W7: js/chapter-parts.js owns the chain (it belongs to the player's item, so it survives leaving the reader); the player asks it
  at a file's end, before loop, sleep "End of chapter" and advance. The wait shows as the pill at the page's foot, not as a
  spinner on the bar.
- Probe `parts` (real reader, worker and routes; a fake relay at the documented pace, 0.07 s a character): the first run gave
  3040-3051 ms of silence after the title; after the lead rule, first sound 2920 ms (Chromium) and 2473 ms (WebKit), silence at
  the edges 29, 10 and 42, 55 ms, 9/9 each. Release 1's modes: follow 14/14, bar 12/12, spread 7/7 in each engine.
- W8: full suite before the gate, both Nodes at once: 22.23.1 13816 pass / 0 fail / 36 skipped; 24.20.0 the same. After that run one
  rule changed in lib/media/transcode.js (`aim`: going back to a made paragraph makes what follows it next) with its test (red on
  the old rule, 6/6 green on the new) and two test-only fixes in books-tts-nowait; the full suite over the final code is the PR's CI.

