---
plan: tts-server-engine
harness: v2 · full
branch: feat/v1.416.0-tts-server
anchor: outcome
status: Planned
next: W1 the engine config + request builder
design: Dean, 2026-12-22 (intake; his server speaks the OpenAI-style API)
gate: not run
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

- Primary-source check of the API shape:
- Mutation results:
- Fake-server integration (counts):
- Key-leak assertions:
- Suites (counts, both Nodes):
- Gate verdicts:
