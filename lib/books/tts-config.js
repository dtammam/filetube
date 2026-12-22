'use strict';

// v1.38.0 TTS — PURE env-config parsing (the yt-dlp opt-in posture). No fs, no
// spawning; the server does the availability probe. Piper is the default and is
// STRICTLY opt-in: absent binary/model ⇒ books still work and the Listen
// control stays dark. espeak-ng is a config-selectable fallback engine value.
// v1.416.0: `openai` selects an OpenAI-compatible TTS SERVER (Kokoro-FastAPI,
// Speaches, openedai-speech, LocalAI, OpenAI itself) over HTTP instead of a
// local binary; it lights only with a URL AND a voice (no default voice).

// Trim, then drop trailing slashes, so a base URL joins to `<base>/audio/speech`
// the same way with or without one. Only http(s) URLs are accepted; anything
// else (a typo, a file: URL) is treated as unset so the engine stays dark.
function normalizeBaseUrl(raw) {
  if (!raw) return null;
  const trimmed = String(raw).trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^/]/i.test(trimmed)) return null;
  let parsed;
  try { parsed = new URL(trimmed); } catch (_) { return null; }
  // fetch() refuses a URL with user:pass@ in it, so it could never work; refuse
  // it here too (the key goes in FILETUBE_TTS_OPENAI_KEY, never the URL).
  if (parsed.username || parsed.password) return null;
  // A query or fragment cannot be joined to `/audio/speech` (it would land
  // inside the query, or be dropped), so every chapter would fail (gate r1 A6).
  if (/[?#]/.test(trimmed)) return null;
  return trimmed;
}

// A positive integer env value no larger than `max`, else `fallback` (a test
// hook's override can never be negative, zero, text or past a timer's range).
function envPositiveInt(raw, fallback, max) {
  const n = Number(raw);
  return (Number.isInteger(n) && n > 0 && n <= max) ? n : fallback;
}

function envString(v) {
  if (v === undefined || v === null) return null;
  const t = String(v).trim();
  return t === '' ? null : t;
}

// Parse the FILETUBE_TTS_* environment into a normalized config object.
function parseTtsConfig(env = {}) {
  const engine = env.FILETUBE_TTS_ENGINE === 'espeak-ng' ? 'espeak-ng'
    : (env.FILETUBE_TTS_ENGINE === 'openai' ? 'openai' : 'piper');
  const config = {
    engine,
    // PATH-resolved literal default, exactly like yt-dlp's 'yt-dlp'.
    piperBin: (env.FILETUBE_TTS_PIPER_BIN && String(env.FILETUBE_TTS_PIPER_BIN)) || 'piper',
    // No default: Piper needs an explicit voice model to light.
    piperModel: (env.FILETUBE_TTS_PIPER_MODEL && String(env.FILETUBE_TTS_PIPER_MODEL)) || null,
    // null ⇒ let piper derive <model>.json (its own default).
    piperConfig: (env.FILETUBE_TTS_PIPER_CONFIG && String(env.FILETUBE_TTS_PIPER_CONFIG)) || null,
    espeakBin: (env.FILETUBE_TTS_ESPEAK_BIN && String(env.FILETUBE_TTS_ESPEAK_BIN)) || 'espeak-ng',
    espeakVoice: (env.FILETUBE_TTS_ESPEAK_VOICE && String(env.FILETUBE_TTS_ESPEAK_VOICE)) || 'en',
    // v1.416.0 OpenAI-compatible server (read for every engine, used only by 'openai').
    openaiUrl: normalizeBaseUrl(env.FILETUBE_TTS_OPENAI_URL),
    openaiModel: envString(env.FILETUBE_TTS_OPENAI_MODEL) || 'tts-1',
    openaiVoice: envString(env.FILETUBE_TTS_OPENAI_VOICE), // required, no default
  };
  // The API key is NON-ENUMERABLE: `JSON.stringify(config)`, a spread, or a
  // console.log of the config object can never carry it into a response or a
  // log line (R7). Read directly only where it is SENT (the server's speech
  // and probe requests) or SCRUBBED from a server's error text.
  Object.defineProperty(config, 'openaiKey', {
    value: envString(env.FILETUBE_TTS_OPENAI_KEY),
    enumerable: false,
    writable: false,
    configurable: false,
  });
  return config;
}

// v1.416.0: is the openai engine CONFIGURED (URL + voice)? v1.416.1: this alone
// (with ffmpeg) lights it; the server's probe only logs reachability.
function openaiConfigured(config) {
  return !!(config && config.engine === 'openai' && config.openaiUrl && config.openaiVoice);
}

// The binary the active engine will spawn (for the availability probe). The
// openai engine spawns nothing: null (configuration alone lights it).
function activeBin(config) {
  if (config.engine === 'openai') return null;
  return config.engine === 'espeak-ng' ? config.espeakBin : config.piperBin;
}

// v1.41.0: parse a version string from an engine's `--version` stdout, for the
// Stats About section. ESPEAK-NG ONLY: it prints e.g. "eSpeak NG text-to-speech:
// 1.51  Data at: ...". PIPER is deliberately excluded -- the maintained
// piper1-gpl parses unknown flags via parse_known_args and can emit synthesized
// AUDIO for `--version` (the v1.38.0 gate lesson), so its stdout is not a
// trustworthy version string; return null and show just the engine name. The
// v1.416.0 OPENAI engine has no binary and no version either (null). Pure;
// tolerant of missing/garbage input.
function parseEngineVersion(engine, versionOutput) {
  if (engine !== 'espeak-ng' || typeof versionOutput !== 'string') return null;
  const m = versionOutput.match(/(\d+\.\d+(?:\.\d+)?)/);
  return m ? m[1] : null;
}

module.exports = { parseTtsConfig, activeBin, parseEngineVersion, openaiConfigured, normalizeBaseUrl, envPositiveInt };
