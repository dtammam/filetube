'use strict';

// v1.38.0 TTS — PURE argument-array builders for the synthesis engines and the
// WAV→m4a encode. No spawning, no fs, no shell here (the server worker owns the
// process lifecycle); these are the injection-safe argv shapes the worker hands
// to `cp.spawn(bin, args)`, mirroring server.js's buildAudioExtractArgs. Every
// builder is table-flat and unit-testable without a real binary.
//
// Engine flags are pinned to VERIFIED sources (the repo has shipped inert flag
// assumptions twice):
//   Piper (rhasspy/piper src/cpp/main.cpp + OHF-Voice/piper1-gpl): text on
//     STDIN (one utterance per line), `--model <onnx>`, `--config <json>`
//     (defaults to <model>.json), `--output_file <wav>`, `--length_scale <n>`
//     (SPEAKING RATE knob — there is NO --rate/--speed flag; >1 = slower,
//     <1 = faster), `--sentence_silence <sec>`. We do NOT pass --quiet: the
//     maintained piper1-gpl parses unknown flags AS SPOKEN TEXT (see below).
//   espeak-ng (man page): `--stdin`, `-w <wav>`, `-v <voice>`, `-s <wpm>`
//     (default 175).

// Speaking-rate multiplier bounds shared with db.books.settings.rate: 1.0 =
// normal, higher = faster. Bounded so a hostile/garbage setting can't produce
// absurd length_scale/wpm values.
const RATE_MIN = 0.5;
const RATE_MAX = 2.0;

function clampRate(rate) {
  const n = Number(rate);
  if (!Number.isFinite(n) || n <= 0) return 1.0;
  return Math.min(RATE_MAX, Math.max(RATE_MIN, n));
}

// Map the engine-agnostic rate multiplier to each engine's own knob.
//   piper.length_scale = 1/rate  (phoneme duration: >1 slower), bounded 0.5..2.
//   espeak.wpm         = 175*rate (words per minute, espeak's default is 175).
function mapRate(engine, rate) {
  const r = clampRate(rate);
  if (engine === 'espeak-ng') return { wpm: Math.round(175 * r) };
  return { lengthScale: Number(Math.min(2, Math.max(0.5, 1 / r)).toFixed(3)) };
}

const DEFAULT_SENTENCE_SILENCE = 0.4;

// Piper argv for synthesizing ONE block's WAV. `text` is NEVER an argv token —
// the worker writes it to the child's stdin (no interpolation/injection).
function buildPiperArgs({ model, config, wavOut, rate, sentenceSilence } = {}) {
  const { lengthScale } = mapRate('piper', rate);
  const args = ['--model', String(model)];
  // Omit --config to let piper derive <model>.json (its own default) when the
  // caller has no explicit config path.
  if (config) args.push('--config', String(config));
  args.push(
    '--length_scale', String(lengthScale),
    '--sentence_silence', String(Number.isFinite(sentenceSilence) ? sentenceSilence : DEFAULT_SENTENCE_SILENCE),
    '--output_file', String(wavOut),
  );
  // NB: deliberately NO --quiet. rhasspy/piper (archived 2025-10) accepts it,
  // but the MAINTAINED fork OHF-Voice/piper1-gpl (what `pip install piper-tts`
  // installs today) parses with parse_known_args() and treats any UNRECOGNIZED
  // token -- including --quiet -- as the TEXT to speak, so it would synthesize
  // the literal "--quiet" and never read our piped block text (false-success
  // garbage audio). We don't need it either way: the worker spawns piper with
  // stdout ignored and piper's progress logging goes to stderr (captured +
  // dropped on success). Verified against both sources (gate finding, v1.38.0).
  return args;
}

// espeak-ng argv for ONE block's WAV (the config-selectable fallback engine).
// Text is written to stdin (`--stdin`), never an argv token.
function buildEspeakArgs({ voice, wavOut, rate } = {}) {
  const { wpm } = mapRate('espeak-ng', rate);
  return [
    '--stdin',
    '-v', String(voice || 'en'),
    '-s', String(wpm),
    '-w', String(wavOut),
  ];
}

// ---- v1.416.0 OpenAI-compatible TTS server --------------------------------
//
// Request shape verified at primary source (2026-12-22): OpenAI's Create speech
// reference and Kokoro-FastAPI's OpenAISpeechRequest (api/src/structures/
// schemas.py) both take POST <base>/audio/speech with JSON {model, input, voice,
// response_format, speed}; "wav" is in both response_format enums; speed is
// bounded 0.25..4.0 in both (our clampRate's 0.5..2.0 sits inside it, R4).
// `stream: true` (v1.418.0) is not in OpenAI's own schema; Kokoro-FastAPI has it (its default) and so has Dean's relay. A
// streamed WAV is either one header with placeholder sizes (see wavDurationSec) or many small WAV files (joinWavs).

// Join an already-normalized base URL (no trailing slash; tts-config's
// normalizeBaseUrl) and an endpoint path. Tolerates a trailing slash anyway so
// a hand-built config cannot produce `//audio/speech`.
function openAiEndpoint(base, endpoint) {
  return `${String(base).replace(/\/+$/, '')}/${String(endpoint).replace(/^\/+/, '')}`;
}

// The request headers. The key rides ONLY here, as `Authorization: Bearer`, and
// only when set (a keyless local server gets no Authorization header at all).
function openAiHeaders(key, extra) {
  const headers = { ...(extra || {}) };
  if (key) headers.Authorization = `Bearer ${key}`;
  return headers;
}

// PURE builder for ONE block's synthesis request -> { url, init } for fetch().
// No network here (the worker adds the timeout signal). `redirect: 'error'`: a
// real speech server never redirects a POST, and following one could carry the
// request (and its key) to a host the admin did not configure (R7).
function buildOpenAiSpeechRequest({ url, model, voice, key, text, rate, stream } = {}) {
  return {
    url: openAiEndpoint(url, 'audio/speech'),
    init: {
      method: 'POST',
      redirect: 'error',
      headers: openAiHeaders(key, { 'Content-Type': 'application/json', Accept: 'audio/wav' }),
      body: JSON.stringify({
        model: String(model),
        voice: String(voice),
        input: String(text),
        response_format: 'wav',
        speed: clampRate(rate),
        ...(stream ? { stream: true } : {}),
      }),
    },
  };
}

// Several complete WAV files one after another -> one WAV with their sound in order; null when `buf` is a single one (it is
// kept as it came). A size past the end of the bytes (a stream's placeholder) means "to the end".
const WAV_CHUNKS_MAX = 20000; // a clip is seconds long; 64 MB of empty chunks would hold the event loop for seconds
function joinWavs(buf) {
  const sound = [];
  let fmt = null;
  let files = 0;
  let chunks = 0;
  let off = 0;
  const id = (at) => buf.toString('latin1', at, at + 4);
  while (off + 12 <= buf.length && id(off) === 'RIFF' && id(off + 8) === 'WAVE') {
    files += 1;
    off += 12;
    while (off + 8 <= buf.length && id(off) !== 'RIFF') {
      chunks += 1;
      if (chunks > WAV_CHUNKS_MAX) throw new Error('the speech server sent one clip in too many pieces');
      const body = off + 8;
      const end = Math.min(buf.length, body + buf.readUInt32LE(off + 4));
      if (id(off) === 'fmt ') {
        const mine = buf.subarray(body, end);
        if (fmt && !fmt.equals(mine)) throw new Error('the speech server changed its audio format inside one clip');
        fmt = mine;
      } else if (id(off) === 'data') sound.push(buf.subarray(body, end));
      off = end + ((end - body) % 2);
    }
  }
  if (files < 2 || !fmt) return null;
  const size = sound.reduce((n, b) => n + b.length, 0);
  const head = Buffer.alloc(12 + 8 + fmt.length + 8);
  head.write('RIFF', 0); head.writeUInt32LE(head.length - 8 + size, 4); head.write('WAVEfmt ', 8);
  head.writeUInt32LE(fmt.length, 16); fmt.copy(head, 20);
  head.write('data', 20 + fmt.length); head.writeUInt32LE(size, 24 + fmt.length);
  return Buffer.concat([head, ...sound]);
}

// PURE builder for the boot reachability probe (R5): GET <base>/models. The
// redirect is NOT followed ('manual'): any HTTP answer, a 3xx included, proves
// the server is reachable, and the key never travels to a redirect target.
function buildOpenAiProbeRequest({ url, key } = {}) {
  return {
    url: openAiEndpoint(url, 'models'),
    init: { method: 'GET', redirect: 'manual', headers: openAiHeaders(key) },
  };
}

// WAV→m4a encode argv, mirroring buildAudioExtractArgs exactly but for a concat
// of per-block WAVs. Speech, not music: mono + 96k (smaller cache, and a cheap
// future "export as audiobook" concat). `+faststart` for range/streaming; atomic
// `.tmp`→rename is the worker's job. concatListPath is an ffmpeg concat-demuxer
// file list (`file '<path>'` lines).
function buildTtsEncodeArgs(concatListPath, tmpM4aPath) {
  return [
    '-f', 'concat', '-safe', '0', '-i', String(concatListPath),
    '-c:a', 'aac', '-b:a', '96k', '-ac', '1',
    '-movflags', '+faststart',
    '-y', String(tmpM4aPath),
  ];
}

module.exports = {
  RATE_MIN,
  RATE_MAX,
  clampRate,
  mapRate,
  buildPiperArgs,
  buildEspeakArgs,
  buildTtsEncodeArgs,
  DEFAULT_SENTENCE_SILENCE,
  openAiEndpoint,
  buildOpenAiSpeechRequest,
  buildOpenAiProbeRequest,
  joinWavs,
};
