---
plan: tts-probe-never-gates
harness: v2 · full
branch: fix/v1.416.1-tts-probe
anchor: outcome
status: Shipped v1.416.1
next: none (Dean owes the device checks)
design: Dean, 2026-12-22 (device report: no Listen button with a working server); Root re-root-cause below
gate: APPROVED r1 @427ab111032383f1a5fc7938ca1c729b281a5af9 (adversary + qa + security-brief)
builder: smart
---

# Listen from Here lights with your TTS server even when FileTube's boot is busy (v1.416.1)

Kickoff 2026-12-22 (FileTube Root). **Builder: Smart (Opus)** - a shipped feature failed on Dean's device; the cause is
re-rooted below with a reproduction, and the fix reverses a Root ruling (v1.416.0 R5) in the TTS availability seam.

## The outcome Dean will see

With his five `FILETUBE_TTS_*` variables set (engine `openai`, URL `http://10.5.37.182:1237/v1`, model, voice, key), a
restart shows the headphones (Listen from Here) button in the reader, every restart, however long FileTube's boot takes.
If his TTS server is down when he taps it, that chapter says it failed and a later tap retries; the button never
depends on the server being up at the instant FileTube started.

## What happened (measured, 2026-12-22)

- Dean's report: the Listen button is missing; the boot log says `TTS engine 'openai' at 10.5.37.182:1237 is unreachable
  (TimeoutError)` on EVERY restart. From inside the FileTube container, with the real key: `GET <URL>/models` -> HTTP
  200 in ~1 s; `POST <URL>/audio/speech` -> a 28 KB WAV in 0.74 s. From the Root's box: 401 (no key) in 2-54 ms by curl
  and by Node `fetch`. So the server, network, URL and key are all fine.
- The probe (`server.js` `probeTtsServer`, started at MODULE LOAD at `server.js:1721`
  `const ttsServerProbe = ttsConfig.engine === 'openai' ? probeTtsServer() : null;`) arms
  `AbortSignal.timeout(TTS_OPENAI_PROBE_TIMEOUT_MS = 5000)` and then the rest of server.js boot runs SYNCHRONOUSLY
  (module requires, the first `loadDatabase()`, `sweepAgedTranscodes`, `evictTranscodeCache`, `reconcileTtsCacheAtBoot`,
  ... `server.js:7660-7680`) on Dean's large library. When the event loop frees, Node runs the TIMERS phase before the
  POLL phase, so the abort fires before the already-arrived response is read.
- Reproduced by the Root: Node `fetch` to Dean's server with a 5 s `AbortSignal.timeout`, then 6 s of synchronous
  work -> `FAILED TimeoutError 6049 ms` (the server had answered within ms). This is the cause; the builder re-measures it
  in a test (W1) and confirms Dean's boot is long with `docker logs -t` timestamps if he is around (not a stop).
- The deeper fault is the Root's v1.416.0 R5: ONE boot probe gated the whole feature, so any transient (busy boot,
  the TTS container starting after FileTube, a network blip) darkened Listen until the next restart.

## Rulings

| # | Ruling |
|---|---|
| R1 | (reverses v1.416.0 R5) The `openai` engine is AVAILABLE when it is configured (URL + voice, `openaiConfigured`) and ffmpeg is present. No network check gates `ttsAvailable()`. |
| R2 | The probe stays as a DIAGNOSTIC log only: it starts after `app.listen` (inside its callback, via `setImmediate`/a short unref'd timer), with a timeout that is not raced by boot (10 s), and retries on failure (e.g. 3 tries, 30 s apart, unref'd) logging each result once: reachable (with the existing 401/403 and 3xx hints) or unreachable (code/name only, never the key or URL path). It never flips availability either way. |
| R3 | A server down at synthesis time keeps today's behavior: that chapter is `failed`, the reader shows it, the next ensure retries. No change to `synthesizeOpenAiBlock`, its timeout, caps or key scrubbing. |
| R4 | Stats > About `tts.available` follows R1. No new setting, no Settings toggle. |
| R5 | espeak-ng and piper availability probes are unchanged (they check a local binary/model, not a network). |

## Step 0 (read before anything)

- `AGENTS.md`, `docs/LESSONS.md` sections 0, 1, 2, 3, 11 (a shipped fix that fails on the device = re-root-cause; test
  binding; live seams), `docs/CONTRIBUTING.md`, `docs/RELEASING.md`, the completed plan
  `docs/exec-plans/completed/2026-12-22-tts-server-engine.md` (v1.416.0 and its gate findings).
- Environment and git exactly as AGENTS.md + memory: fnm Node PATH (22.23.1 and 24.20.0); stage by name; `-F <file>`
  commits; never `--no-verify`, force-push or self-merge; main is PROTECTED (PR flow; ask Dean before `gh pr merge`).
  Work in the worktree the launcher made.
- Stop rules: (a) W1 cannot make today's code go dark with a blocked loop (the mechanism above is wrong) -> stop, report
  the measurement, ask; (b) anything else reads `ttsEngineAvailable` / `ttsServerProbe` in a way R1 breaks (a route, a
  test contract the gate approved) -> report and ask; (c) a dependency -> stop.

## Seams (verified by the Root at main 43b944c2)

- `server.js:1670-1722` - `ttsOpenAiHost`, `probeTtsServer`, `TTS_OPENAI_PROBE_TIMEOUT_MS`, the module-load
  `ttsServerProbe`; `server.js:1724-1750` the local-binary `probeTtsEngine`; `ttsAvailable()` (`ttsEngineAvailable &&
  ffmpegAvailable`).
- `server.js:7777` `app.listen(PORT, '0.0.0.0', () => {...})` - where the diagnostic probe starts.
- `server.js:7876` exports `ttsServerProbe`; tests await it: `test/integration/books-tts-openai{,-probe,-probe-redirect,
  -dark,-novoice}.test.js`. Re-shape the export (e.g. a `startTtsServerProbe()` that returns the promise, or the first
  try's promise) and update those tests to the new contract: `-dark` (server unreachable) now asserts Listen is
  AVAILABLE and the log says unreachable; `-novoice` stays dark (not configured).
- `lib/books/tts-config.js` `openaiConfigured`; `lib/books/routes.js:197` `/api/books/tts/config`;
  `lib/media/routes.js:1776` Stats.
- `docs/CONFIGURATION.md` TTS section (line ~233): the "lights only when the server answers at boot" wording.

## Waves

- **W1 - the failing test first.** An integration test that starts the openai engine against a local fake server that
  answers in 1 ms, then blocks the event loop > the probe timeout right after module load (a sync busy-wait in the test
  harness after require), and asserts `/api/books/tts/config` -> `available: true`. On today's code it must go RED
  (record the red run verbatim in the evidence). Also a test: the server is DOWN at boot -> available true, the log line
  says unreachable, then the server comes up -> ensure -> ready.
- **W2 - the fix.** R1 + R2. Keep the probe's log lines (key-free), add the retry, move the start after listen. Re-run
  W1 green; re-run the whole TTS set (config, engine, openai*, espeak, piper paths, stats-books-about) on both Nodes.
  Mutants: re-gate availability on the probe (red), start the probe at module load again (W1 red), drop the retry (its
  test red).
- **W3 - docs + lesson.** CONFIGURATION.md wording (lit when configured; the log line is a diagnostic; a down server
  shows as a failed chapter). LESSONS.md section 11: "a timeout armed before synchronous boot work measures the boot,
  not the peer; a one-shot boot probe must never gate a feature" (with the v1.416.1 reproduction).
- Full dual-Node suite once before the gate.

## Gate

adversary (floor) + qa + security-brief (the network boundary and the key are touched). Brief with LESSONS 1, 2, 3, 10, 11
and surfaces: the key in the new retry log lines; a probe still racing boot; the unconfigured case staying dark;
espeak/piper unchanged; the tests' new contract not weakening a v1.416.0 guard. Ship on CRITICAL/WARNING closure; after
two rounds ask Dean at round three.

## Release

v1.416.1 per `docs/RELEASING.md` + AGENTS.md; close this plan in the same PR
(`node scripts/plan-complete.js docs/exec-plans/active/2026-12-22-tts-probe-never-gates.md "Shipped v1.416.1" --apply`).
Ask Dean before `gh pr merge`. Send Dean a PushNotification when the tag's Publish run is green: he pulls the image and
restarts.

## Device checks Dean will owe (docs/DEVICE-CHECKS.md, "TTS server button (v1.416.1)")

(a) Pull v1.416.1, restart: the reader shows the headphones button; the log says reachable (maybe after a retry).
(b) Tap it: his server's voice reads. (c) Restart FileTube 3 times: the button is there every time. (d) Stop the TTS
server, restart FileTube: the button is still there; tapping it says the chapter failed; start the server, tap again:
it reads. Then the v1.416.0 checks (b)-(e) still owed.

## Out of scope

Any change to synthesis, caps, scrubbing, the cache key; a voice picker; the iOS app.

## Evidence (the builder fills this)

- W1 red run on the old code (43b944c2 server.js, Node 22.23.1, the fake server in its own process, a 6000 ms busy-wait
  after `require('../../server')`), verbatim:
  `# TTS engine 'openai' at 127.0.0.1:43807 is unreachable (TimeoutError) -- "Listen from Here" disabled (books still work).`
  `not ok 1 - a boot that blocks the event loop past the probe timeout still lights Listen` /
  `+   available: false,` `-   available: true,` / `# tests 1 # pass 0 # fail 1`.
  Control, same test with BLOCK_MS = 0 on the same code: `is reachable -- "Listen from Here" enabled.`, `# pass 1 # fail 0`.
  So the blocked loop alone makes it dark (stop rule (a) not hit).
- What changed in the test after the fix: the probe timeout is a clamped env hook (`FILETUBE_TTS_OPENAI_PROBE_TIMEOUT_MS`,
  with `_PROBE_RETRY_MS`), so the committed test blocks 2.6 s against a 2 s timeout. Added a REAL `node server.js` boot
  whose listen() is blocked: the probe line comes after the listen line and says reachable first time.
  `-dark` is renamed `-down` and carries the new contract. The reachable log line lost its `"Listen from Here" enabled`
  suffix (the probe no longer decides that).
- W1 green + mutants (sandbox copy of 8d1678e9, all books-tts integration files, unmutated CONTROL green): killed by name:
  re-gate availability on the probe; the probe flips it off on failure; probe at module load again; drop the retry; never
  start the probe; unconfigured lit; auth header in the unreachable line; keep probing after reachable. Two gaps found and
  closed in the follow-up commit: "retry forever" only HUNG (now a 20 s test timeout kills it by name), and
  "piper/espeak lit without a probe" was not caught by books-tts-unavailable, which was dark only because ffmpeg was
  absent (now a stub ffmpeg and a missing piper binary; killed by name).
- Suites @427ab111, `npm test`: Node 22.23.1 tests 13759, pass 13723, fail 0, skipped 36; Node 24.20.0 tests 13759,
  pass 13723, fail 0, skipped 36.
- Close-out after the approval is bookkeeping only (no seat re-check): `git diff --name-only 427ab111..HEAD` = ROADMAP.md,
  docs/DEVICE-CHECKS.md, docs/releases.json, package.json and package-lock.json (version lines only), and this plan
  (moved to completed/). Gate suggestions went to ROADMAP Planned; no code changed after the approval.
- Gate verdicts:
  - Gate: APPROVED r1 @427ab111032383f1a5fc7938ca1c729b281a5af9 - security-brief. By reading only (no Bash: no diff, no tests run). 0 CRITICAL, 0 WARNING, 3 SUGGESTIONS (S1 invalid key logs as "unreachable (TypeError)"; S2 no canary test for that arm; S3 no cooldown on ensure while the server is down).
  - Gate: APPROVED r1 @427ab111032383f1a5fc7938ca1c729b281a5af9 - qa. No CRITICAL or WARNING; 4 SUGGESTIONs (the retry log claims Listen "stays on" even without ffmpeg; the tts-engine.js probe comment still says "boot ... (R5)"; the server.js "boot work cannot race" comment ignores the post-listen scan; the -down test re-binds a released port). TTS set 79/79 on Nodes 22.23.1 and 24.20.0; -down and -busy-boot 24/24 runs under 8-way load; 3 sandbox mutants killed.
  - Gate: APPROVED r1 @427ab111032383f1a5fc7938ca1c729b281a5af9 - adversary. 14 mutants in a sandbox: 11 killed, 3 survived (drop the ffmpeg gate, also uncaught at base; probe timeout default 5 s; retry timer unref). No key in any log line, malformed keys included. TTS set 12/12 runs green under 2x CPU load (Node 22 and 24). SUGGESTIONS only: the "boot work cannot race its timeout" comment is false for work after the listen (an 11 s block there logged a false "unreachable (TimeoutError)", the retry said reachable; Listen unaffected); a malformed key logs "unreachable (TypeError)" and stays lit.
