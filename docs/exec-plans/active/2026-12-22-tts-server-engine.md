---
plan: tts-server-engine
harness: v2 · full
branch: feat/v1.416.0-tts-server
anchor: outcome
status: Gate:CHANGES r1 @d2a8e0e3
next: r2 delta re-confirm of the r1 fix commit by the same three seats
design: Dean, 2026-12-22 (intake; his server speaks the OpenAI-style API)
gate: adversary + qa + security-brief (network boundary + secret); r1 CHANGES (A1-A3 = Q1-Q3 = S1-S2), fixed in the r1 fix commit
builder: smart
---

# Listen from Here through your own TTS server (an OpenAI-compatible engine) (v1.416.0)

Kickoff 2026-12-22 (FileTube Root). **Builder: Smart (Opus)** - a new network boundary and a secret (API key) in the
synthesis worker, plus a live seam the gate has caught before (the async availability probe). Parallel with
`2026-12-22-reader-top-and-bounce.md` (v1.415.2), which merges FIRST.

## The outcome Dean will see

Dean points FileTube at his own TTS server with a few environment variables, restarts the container, and the reader's
headphones button ("Listen from Here") reads books aloud in that server's voice instead of espeak-ng's robotic one.
Everything that works today keeps working: chapter-by-chapter synthesis with one chapter ahead, the cache, the
now-playing bar, lock-screen controls, the follow-along block highlight. Stats > About shows the engine as the server.

## Rulings

| # | Ruling |
|---|---|
| R1 | Dean's server speaks the **OpenAI-style API**: `POST <base>/audio/speech` with JSON `{model, voice, input, response_format, speed}`, returns audio bytes (Dean, 2026-12-22). One engine covers Kokoro-FastAPI, Speaches, openedai-speech, LocalAI and OpenAI itself. |
| R2 | Config is environment-only, the Piper posture (Root default; Dean may overrule): `FILETUBE_TTS_ENGINE=openai`, `FILETUBE_TTS_OPENAI_URL` (base URL incl. `/v1`, e.g. `http://kokoro:8880/v1`), `FILETUBE_TTS_OPENAI_MODEL` (default `tts-1`), `FILETUBE_TTS_OPENAI_VOICE` (required, no default), `FILETUBE_TTS_OPENAI_KEY` (optional; sent as `Authorization: Bearer`). No Settings UI in this wave (ROADMAP Planned: a voice picker from the server's voice list). |
| R3 | The rest of the pipeline is unchanged: the engine only replaces `synthesizeBlock` (one block's text -> one WAV). Ask for `response_format: "wav"`; the existing ffmpeg concat/encode and block timings run as today. |
| R4 | Rate maps to `speed` = the clamped rate (OpenAI range 0.25-4.0; our clamp is narrower, keep it). |
| R5 | Availability: the engine is lit when URL + voice are set AND a boot probe reaches the server (`GET <base>/models` or any HTTP response at all within 5 s counts as reachable; a connection error/timeout = dark with one log line naming the URL host, never the key). A server down later fails that chapter as `failed` (the reader already shows it) and the next request retries; it does not flip the boot flag. |
| R6 | The cache key folds in engine + model + voice + rate + ttsRev (switching voice re-synthesizes into a new file). The URL is NOT in the key (moving the server keeps the cache). |
| R7 | Security: the key never appears in logs, errors, `/api/stats`, `/api/books/tts/config`, or the status rows. Per-block request timeout (120 s, one named constant) and a response size cap (64 MB) so a broken server cannot hang the worker or fill the disk. The URL is admin-set config, so no SSRF allowlist; say so in the code comment. Non-2xx = reject with status + a truncated, key-free body. |
| R8 | No new dependency: Node's built-in `fetch` (Node 22/24) with `AbortSignal.timeout`. |

## Step 0 (read before anything)

- `AGENTS.md`, `docs/LESSONS.md` sections 0, 2, 3, 10, 11 (test binding, live seams, security, server jobs),
  `docs/CONTRIBUTING.md`, `docs/RELEASING.md`, `docs/CONFIGURATION.md` (the TTS section), and the completed plan
  `docs/exec-plans/completed/2026-07-13-v1.38.0-tts-and-book-folders.md` (why the engine flags are pinned to verified
  sources).
- Environment and git exactly as AGENTS.md + memory: fnm Node PATH (22.23.1 and 24.20.0) before every npm/node/git-hook
  command; stage by name; `-F <file>` commits; never `--no-verify`, force-push or self-merge; main is PROTECTED (PR flow;
  ask Dean before `gh pr merge`).
- Work in the worktree `.claude/worktrees/feat/v1.416.0-tts-server`.
- Release order: v1.416.0 merges AFTER v1.415.2. Before the release commit, merge the updated origin/main into this
  branch and re-run the full suites. If the two plans touch the same files beyond ROADMAP / releases.json / LESSONS,
  stop and ask.
- Stop rules: (a) a primary-source read of the OpenAI speech API or Kokoro-FastAPI shows a field shape different from R1
  (name, `speed` range, `wav` support) -> report the source and ask; (b) the WAV the server returns does not go through the
  existing concat/encode unchanged (sample rate / header the worker assumes) -> report the measured shape and ask before
  adding a resample step; (c) any need for a dependency -> stop.

## Seams (verified by the Root at b47f181f)

- `lib/books/tts-config.js` `parseTtsConfig(env)` (engine is `'espeak-ng'` else `'piper'` today - the `openai` value must
  be added without changing the default for existing env), `activeBin`, `parseEngineVersion`.
- `lib/books/tts-engine.js` - pure builders (`buildPiperArgs`, `buildEspeakArgs`, `mapRate`, `clampRate`). Add a PURE
  `buildOpenAiSpeechRequest({ url, model, voice, key, text, rate })` -> `{ url, init }` so the request shape is
  unit-testable with no network.
- `server.js:1664-1694` - `ttsConfig`, `probeTtsEngine()` (execFile `--version`; the openai branch probes HTTP instead),
  `ttsAvailable()`.
- `server.js:1717-1723` - `ttsCacheKey` (voice today = espeakVoice or settings voice; add the openai model+voice).
- `server.js:1814-1838` - `synthesizeBlock(text, wavPath, rate)`: the one place the engine is called. The openai branch
  fetches and writes `wavPath`, resolving/rejecting with the same contract.
- `lib/media/routes.js:1776` - Stats `tts: {available, engine, version}` (a LIVE reader; keep it live).
- `lib/books/routes.js:197-198` - `/api/books/tts/config` returns `{available, engine}` (never the URL or key).
- Tests: `test/unit/books-tts-config.test.js`, `books-tts-engine.test.js`; the books-tts integration tests (find them by
  `grep -l tts test/`). A fake server = a local `http.createServer` in the test returning a tiny real WAV.

## Waves

- **W1 - config + pure request builder.** `parseTtsConfig` learns `openai` and the five env vars; `activeBin` and
  `parseEngineVersion` handle it (no binary). `buildOpenAiSpeechRequest` in `tts-engine.js`. Unit tests: env parsing
  (defaults, missing voice = not lit, key absent), the request (method, path join with/without a trailing slash, headers
  with and without the key, body fields, `speed` from the clamped rate). Mutate each field, watch the test go red.
- **W2 - worker + probe.** `probeTtsEngine` HTTP branch (R5); `synthesizeBlock` openai branch with timeout + size cap +
  key-free errors (R7); `ttsCacheKey` (R6). Integration test with a fake local server: a chapter goes pending -> ready,
  the m4a and blocks.json exist, block timings are sane; a 500 and a timeout mark the chapter `failed` and the next ensure
  retries; the key appears in no log line, error, status row or API response (assert by capturing console + reading the
  rows). Prove REACHABILITY: the reader's real ensure/status/serve routes against the fake server, not the function alone.
- **W3 - docs + live check.** `docs/CONFIGURATION.md` TTS section (the env vars, a Kokoro-FastAPI compose example, the
  cache note), `docker-compose.yml` commented example, README one line if TTS is listed there. If a real OpenAI-compatible
  server is reachable from the box (e.g. a throwaway local Kokoro container is NOT required - skip if none), note it;
  otherwise the fake-server test is the evidence and Dean's device check is the arbiter.
- Targeted tests per wave; full dual-Node suite once before the gate.

## Gate

Seats per `.harness/scrutiny.toml`: adversary (floor) + qa + **security-brief** (a network boundary and a secret). Brief
with LESSONS 2, 3, 10, 11 and surfaces: key leakage (logs, errors, stats, status rows, the cache key file names), a
hostile or broken server (slow, huge, non-audio, 3xx redirect), the live availability seam, existing espeak/piper
behavior unchanged (default env), the cache key change not invalidating espeak/piper caches. Ship on CRITICAL/WARNING
closure; after two rounds ask Dean at round three.

## Release

v1.416.0 per `docs/RELEASING.md` + AGENTS.md (ROADMAP entry, `docs/releases.json`, a LESSONS line if a new class, tag on
the local no-ff merge, one push of branch + tag, PR, CI green). Close the plan in the same PR
(`node scripts/plan-complete.js docs/exec-plans/active/2026-12-22-tts-server-engine.md "Shipped v1.416.0" --apply`).
Ask Dean before `gh pr merge`. Add to ROADMAP Planned: a voice picker in Settings fed by the server's voice list.

## Device checks Dean will owe (docs/DEVICE-CHECKS.md, "TTS server (v1.416.0)")

(a) Set the env vars to his server, restart: the boot log says the engine is available; Stats > About shows it.
(b) Open a book, tap Listen: his server's voice reads, the highlight follows, the next chapter continues. (c) Lock the
phone: it keeps reading, lock-screen controls work. (d) Stop his server, ask for a new chapter: the reader says it
failed; start it again, retry works. (e) Change the voice env + restart: the chapter re-synthesizes in the new voice.

## Out of scope

A Settings UI / voice picker; Wyoming or other protocols; streaming synthesis; PDF narration; any iOS app change.

## Evidence (the builder fills this)

- Primary-source check of the API shape: OpenAI Create speech reference (developers.openai.com, the openai-node
  speech.ts, openai-openapi) = POST /v1/audio/speech, JSON {model, input (max 4096), voice, response_format enum incl.
  wav (default mp3), speed 0.25..4.0, instructions, stream_format}, Bearer auth. Kokoro-FastAPI master
  api/src/structures/schemas.py OpenAISpeechRequest: the same fields, speed ge 0.25 le 4.0, `stream: bool = True`;
  config.py port 8880, default_voice af_heart, api_keys [] (auth only when set); openai_mappings.json models tts-1,
  tts-1-hd, kokoro, gpt-4o-mini-tts. R1 holds: stop rule (a) did not fire. Stop rule (b): Kokoro's streamed path never
  calls set_wav_sizes; the static ffmpeg's wav muxer on a pipe writes RIFF size = data size = 0xFFFFFFFF (plus a
  LIST chunk); two such WAVs concat+encode through buildTtsEncodeArgs unchanged (exit 0, 1.5 s + 2.0 s = 3.500000 s),
  so no resample step; only wavDurationSec misread them (89478.49 s per block), fixed by capping the data size at the
  bytes present (re-measured by qa and the adversary). Not verified: bytes captured from a live Kokoro (none on the
  box); Dean's device check (b) is the arbiter.
- Mutation results: W1 tts-config/tts-engine 25/25 killed. W2 server.js 20/21 killed; survivor = the `.part` unlink
  on a failed block, masked by runChapterSynthesis's finally (the work-dir sweep). Adversary r1: 16/16 of its own
  killed. r1 fix round: 9/10 killed; survivor F4 (the catch's `out !== null` guard removed) is EQUIVALENT once the
  first close nulls `out` (closeSync(null) throws ERR_INVALID_ARG_TYPE, swallowed); F3 (the nulling removed) is killed
  by the fd spy.
- Fake-server integration (counts): books-tts-openai 14/14 (chunked streamed WAV with a LIST chunk through the real
  ensure/status/serve/blocks/stats routes; sized WAV; 500 echoing the key; endless 500 body; a key straddling the 4 KB
  capture; hang; huge; declared-huge; html with an fd open/close spy; RIFF-not-WAVE; 400; redirect), -openai-dark 1/1,
  -openai-probe 1/1 (401), -openai-probe-redirect 1/1 (308), -openai-novoice 1/1; books-tts 10/10 and
  books-tts-espeak 1/1 pin the piper/espeak cache keys by exact sha1.
- Key-leak assertions: every console line from boot (captured before require), /api/books/tts/config, /api/stats,
  the status and ensure responses, the books namespace (status rows) and every file name and byte under DATA_DIR are
  checked for a canary key; the hostile echo is asserted to reach the log redacted (non-vacuity).
- Suites (counts, both Nodes): pre-gate @d2a8e0e3, `npm test` Node 22.23.1: tests 13750, pass 13713, fail 1,
  skipped 36; Node 24.20.0: tests 13750, pass 13713, fail 1, skipped 36. The 1 failure on both = release-ledger
  "tags with no ledger entry: 1.415.2" (the sibling builder's local-only tag in the shared tag namespace; gone by the
  r1 fix round, the ledger test then 7/7). Post-fix suites: see the release section below.
- Gate verdicts:
  - Gate: APPROVED r1 @d2a8e0e33465e7c38c4a599c05239d596795ec79 - security-brief. Read-only static review (no Bash: no test or mutant run by this seat; undici behavior reasoned, not executed). No CRITICAL/HIGH. MEDIUM S1: a non-2xx reply's body is read with an unbounded `res.text()` (server.js synthesizeOpenAiBlock, the `!res.ok` branch) before the 2048-char slice, so the 64 MB cap does not apply there; a broken server streaming a 500 body for the full 120 s can grow FileTube's heap by GBs on a LAN and OOM the whole process. Fix: read at most ~4 KB through the reader, then cancel. LOW S2: the scrub runs AFTER `body.slice(0, 2048)`, so a key echo cut at offset 2048 is not matched; a run of control characters before it collapses to one space and the cut key prefix lands inside the 200-char log snippet (fix: collapse, then scrub, then slice, and drop a trailing partial-key prefix). LOW S3: the 64 MB cap is per block, not per chapter: every block's WAV stays in `.tmp-<key>` until the concat, so a broken server can write blocks x 64 MB (plus the m4a) per chapter. The comment "a broken server cannot fill the disk" (server.js ~1708) overclaims; fix it with a per-chapter total or reword it. INFO: the key stays in process.env, so every child process (yt-dlp, ffmpeg) inherits it (the same posture as SESSION_SECRET); headers-then-stalled-body has no test (the AbortSignal covers reader.read; should work); the docs do not say that narrated book text goes to the configured server (it matters for OpenAI proper); with OpenAI proper, a member who can see a book can drive billed synthesis of every chapter (RBAC unchanged, the cache bounds repeats). Verified by tracing: the key never reaches a log, a response, a status row, the cache key or a file name; redirects are refused (speech: 'error') or not followed (probe: 'manual'); the URL, model and voice are env-only; the body is model/voice from env, book text, and a clamped rate; no new route.
  - Gate: CHANGES r1 @d2a8e0e33465e7c38c4a599c05239d596795ec79 - qa. Measured in a /tmp git-archive sandbox: the 9 targeted files (books-tts-config, books-tts-engine, stats-books-about, books-tts-openai{,-dark,-novoice,-probe}, books-tts, books-tts-espeak) 53/53 pass on Node 22.23.1 AND 24.20.0; eslint on every changed file exit 0; package.json/lock unchanged (no dependency). Re-measured the builder's stop-rule (b) claim with the static ffmpeg: two pipe-written WAVs (RIFF/data size 0xFFFFFFFF, plus a LIST chunk the test's fake lacks) concat+encode through buildTtsEncodeArgs exit 0, Duration 00:00:03.50; the new wavDurationSec reads them 1.5 and 2. WARNING Q1 (server.js synthesizeOpenAiBlock, the `!res.ok` branch, `await res.text()`): a non-2xx body is buffered whole, so the 64 MB cap does not apply. Measured: a fake answering 500 with a 600 MB body -> FileTube read all 600 MB, peak RSS 1322 MB, the chapter failed with "returned HTTP 500" and NO body (res.text() overflowed and was swallowed); an endless 500 body grows the heap for the full 120 s -> OOM of the whole process. The W3 docs line "a reply over 64 MB is refused" is false for this path. Fix: read at most ~4 KB through the reader, then cancel (same as security-brief S1). WARNING Q2 (same branch, `ttsScrubServerText(body.slice(0, 2048))`): slice-then-scrub leaks a key prefix. Measured on the exact pipeline: body = 'x' + 2020 newlines + 'Bearer ' + key -> logged "x Bearer sk-CANARY-7f3a9c-do-" (20 of 28 key chars), an R7 violation. Fix: capture up to 2048 + key.length chars, scrub, then cut (or drop a trailing partial-key prefix). WARNING Q3 (synthesizeOpenAiBlock: `fs.closeSync(out)` on the success path, then again in the catch): the fd is closed TWICE whenever the RIFF/WAVE check or the rename throws. Measured with an fs.closeSync spy: a 200 text/html reply -> "closeSync fd 27 count 1", "closeSync fd 27 count 2". Between the two closes a libuv-threadpool open (a video Range stream, a book read) can be handed the freed fd number; the second close then closes THAT stream's file (EBADF, or a later reuse reads/writes the wrong file). Fix: null `out` after the first close and guard the catch. SUGGESTION Q4 (lib/books/tts-config.js:53, lying comment): "Only the request builder reads config.openaiKey directly" - server.js:1685 (probe), :1867 (scrub) and :1882 read it. SUGGESTION Q5 (server.js probeTtsServer): a 3xx counts as reachable (redirect 'manual') but every speech POST refuses redirects ("request failed: unexpected redirect", measured), so an http URL behind an http->https proxy lights Listen and fails every chapter; add a boot hint for 3xx like the 401/403 one. SUGGESTION Q6: TTS_OPENAI_BLOCK_TIMEOUT_MS / TTS_OPENAI_MAX_BYTES read undocumented env overrides (R7 said one named constant; the same test-hook posture as FILETUBE_TTS_DEFER_POLL_MS); a negative value -> AbortSignal.timeout RangeError fails every chapter (measured the RangeError). NIT Q7 (public/js/stats.js renderAbout comment "otherwise just the engine name"): stale for openai, which now shows a label. Agree with security-brief S3 (the cap is per block, not per chapter; the "cannot fill the disk" comment overclaims). Verified OK: espeak-ng/piper raw cache keys byte-identical (both integration tests pin the sha1); default env still parses to piper / espeak-ng; the openai key folds model+voice JSON-encoded, not the URL; headers-then-stalled-body fails at the timeout (measured 530 ms at a 500 ms timeout) and a mid-body socket cut fails as UND_ERR_SOCKET (68 ms), both with no temp left; the probe settles exactly once (then/catch, 5 s signal), a failed chapter re-queues and the boot flag does not flip (tested); the key reaches no log, response, status row or file in the integration canary. Not verified: the fake's WAV is the ffmpeg-pipe shape, not bytes captured from a live Kokoro-FastAPI (Dean's device check (b) is the arbiter).
  - Gate: CHANGES r1 @d2a8e0e33465e7c38c4a599c05239d596795ec79 - adversary. Measured in a /tmp git-archive sandbox on Node 22.23.1 (and the openai files + my hostile suite on 24.20.0, 21/21): the builder's 8 targeted TTS files 53/53 pass; eslint on every changed file clean; 16 mutants of my own (declared-length cap, running cap, timeout signal, key scrub, wavDurationSec cap, RIFF-not-WAVE check, cache-key model fold, probe skip for openai, unconditional lit, probe err.message, lit only on 2xx, speech redirect follow, probe redirect follow, key enumerable, openai branch no-op, unscrubbed error body) all KILLED (the probe-skip one by a hang, not a red). Hostile fake server end to end through ensure/status: headers-then-stalled-body -> failed at the timeout (1544 ms at 1500), mid-body socket cut -> failed UND_ERR_SOCKET, endless 500 body -> failed at the timeout, 302 to 169.254.169.254 -> failed "unexpected redirect" (target never hit), byteRate-0 fmt -> ready with zero timings (degraded, not wedged); every case retried to ready, no `.tmp-`/`.part` left, fd count stable, ttsBusy never stuck. Probe vs a TCP black hole: resolved false once at 5713 ms, one host-only line. Primary source re-read (Kokoro-FastAPI master schemas.py, streaming_audio_writer.py, openai_compatible.py): `stream` defaults True, StreamingResponse chunked, header read before the seek-back patch; a static-ffmpeg pipe WAV is RIFF/data 0xFFFFFFFF WITH a LIST chunk; base wavDurationSec reads it 89478.49 s, the new one 1.5 s; concat+encode via buildTtsEncodeArgs exit 0, 3.50 s. espeak-ng/piper raw cache-key lines are unchanged in the diff and pinned by sha1 in both integration tests. Nothing user-controlled reaches the URL, model or voice (env-only; no process.env writes in server.js/lib).
    - WARNING A1 (server.js synthesizeOpenAiBlock, `!res.ok` -> `await res.text()`): the 64 MB cap does not apply to an error body. Measured: 500 with 600 MB -> peak RSS 1381 MB; 1200 MB -> 2634 MB (linear, ~2.2x the body; text() then overflows and the body is silently dropped). A broken server streaming a multi-GB 500 OOMs the whole FileTube process; the W3 docs "a reply over 64 MB is refused" is false for this path. Same as qa Q1 / security-brief S1. Fix: read at most ~4 KB through the reader, then cancel; bind it with a test whose fake streams an ENDLESS 500 body and asserts the chapter fails well before the timeout with the snippet (today it takes the full timeout: measured 1553 ms at 1500).
    - WARNING A2 (same branch, `ttsScrubServerText(body.slice(0, 2048))`): slice-then-scrub leaks a key prefix. Independently measured on the exact function: a body padded with newlines so the key straddles offset 2048 logs "{"detail":" Bearer sk-ADV-01" (9 of 23 key chars). Confirms qa Q2. Fix: scrub before the cut (capture 2048 + key.length, scrub, collapse, then slice), plus a test for the straddle.
    - WARNING A3 (synthesizeOpenAiBlock: `fs.closeSync(out)` on the success path, again in the catch): double close whenever the RIFF/WAVE check or the rename throws. Measured in the real code (sandbox probe on the second close): the builder's own suite hits it twice (html, riff-avi -> EBADF, i.e. the fd was already closed). The mechanism is not theoretical: a standalone repro of this exact pattern beside 8 concurrent fs.promises.open loops closed ANOTHER handle's fd 2 times in 16100 iterations and one victim read failed EBADF. In FileTube the victim can be a Range stream, a book read or a db write. Confirms qa Q3. Fix: `out = null` after the first close; the catch closes only a non-null fd.
    - SUGGESTION A4 (presence-not-binding): public/js/stats.js renderAbout's call to formatTtsAboutText is unbound: reverting renderAbout to the old inline label (shows "openai") passes stats-books-about + retire-r3-surfaces 25/25. Add one renderAbout assertion.
    - SUGGESTION A5 (divergent fixture): the fake's streamed WAV has no LIST chunk; real ffmpeg/PyAV output does (measured above). wavDurationSec handles it (measured 1.5 s), but put a LIST chunk in the fixture so the test exercises the real shape.
    - SUGGESTION A6: normalizeBaseUrl accepts a query or fragment: `http://k:8880/v1?x=1` -> `.../v1?x=1/audio/speech`, `#f` drops the path; the probe still lights (any answer) and every chapter fails. Reject `?`/`#`. Also an out-of-range FILETUBE_TTS_OPENAI_TIMEOUT_MS (negative, or > 4294967295) makes AbortSignal.timeout throw RangeError on every block (measured); clamp or ignore it.
    - SUGGESTION A7: an encoded echo of the key (base64) passes the scrub into the log (measured: "c2stQURWQ0FOQVJZLTEyMzQ="); the server already holds the key, log-readers are the widening. Disclose, no fix needed. The per-chapter disk bound is blocks x 64 MB (agree with security-brief S3 on the overclaiming comment).
    - NIT A8 (stale markers): this plan's front matter still says `status: Planned`, `next: W1 ...`, `gate: not run`, and the Evidence bullets are empty at the reviewed sha; fill them before close.
- r1 fix round (builder), each finding -> change -> binding:
  - A1/Q1/S1 unbounded error body: `ttsReadCapped` reads at most TTS_OPENAI_ERROR_BODY_BYTES (4096) then cancels.
    Bound by "a 500 with an endless body" (the body text is in the message, not a timeout; the fake's connection
    closes within < 40 of its 5 ms ticks). Mutants F1 (back to res.text) and F6 (read to the end) killed.
  - A2/Q2/S2 cut-then-scrub: ttsScrubServerText redacts the whole capture, then a trailing PARTIAL key the cap cut,
    then collapses and slices. Bound by "a key the capture cap cuts is still redacted" (9 key chars at the cut).
    Mutants F1, F2 killed.
  - A3/Q3 double close: `out` nulled at its close, the catch closes only a live fd. Bound by an fs.openSync/closeSync
    spy over the .part fds in the html case (opened >= 2, no double). Mutant F3 killed; F4 equivalent (above).
  - Q4 lying comment (tts-config: "only the request builder reads the key"): reworded to where it is sent/scrubbed.
  - Q5 probe lights on a 3xx: kept lit (a server is there) with a boot hint naming the redirect; bound by
    books-tts-openai-probe-redirect (308). Mutant F5 killed.
  - Q6/A6 env overrides: `envPositiveInt` (integer, > 0, <= max, else the default); the two vars stay as test hooks
    (the FILETUBE_TTS_DEFER_POLL_MS posture, undocumented). normalizeBaseUrl rejects `?` and `#`. Mutants F7-F9 killed.
  - Q7 stale stats.js comment: updated. A4 renderAbout unbound: a jsdom renderAbout test (mutant F10 killed).
  - A5 fixture shape: the fake WAV now carries a LIST/INFO chunk at the measured ffmpeg layout (78-byte header).
  - S3/A7 disk-bound overclaim: the comment now says the cap is per block (a chapter can hold blocks x 64 MB in its
    work dir); disclosed with the base64-echo limit, chapter text going to the server (billed with OpenAI itself)
    and OpenAI's 4096-char input cap in CONFIGURATION.md (W3 commit e1adc85e).

