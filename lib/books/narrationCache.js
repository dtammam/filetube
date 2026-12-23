'use strict';
// v1.417.0 (R11): the ONE purge of the narration cache (TTS_CACHE_DIR: <key>.m4a + <key>.blocks.json) and its status
// rows. Three callers: POST /api/cache/clear (everything, with the transcodes), POST /api/cache/clear-narration
// (Settings) and DELETE /api/books/:id/narration ("Re-record narration", one book). The loop and the row reset were
// moved verbatim out of server.js with the cache routes (Wave 7b, lib/config/routes.js) and from there to here, then
// given the one-book filter.
//
// A chapter that is being streamed (served within RECENT_STREAM_MS) is never deleted, whoever asks. Its key comes back
// in `spared`; the two narration-only callers hand it to `rerecordLater`, so its next Listen makes it again once it is
// idle (server.js queueChapterTts) - without that the chapter somebody just heard would keep the old voice for good.

function createNarrationPurge(deps) {
  const { TTS_CACHE_DIR, activeProtectedPaths, booksDb, booksStore, fs, path, updateDatabase } = deps;

  // onlyKeys: a Set of cache keys (one book's), or null for every key. onlyBook: the book whose status rows go, or null
  // for all. -> { removed, freedBytes, spared, statusReset } (statusReset: a promise of the row write).
  function purge(onlyKeys, onlyBook) {
    let removed = 0;
    let freedBytes = 0;
    let ttsFiles;
    try { ttsFiles = fs.readdirSync(TTS_CACHE_DIR); } catch (_) { ttsFiles = []; }
    const protectedPaths = activeProtectedPaths(Date.now());
    const spared = new Set(); // keys whose audio survived (actively streaming)
    for (const name of ttsFiles) {
      // In-flight work dirs / temps: the worker cleans those itself.
      if (name.startsWith('.tmp-') || name.endsWith('.tmp.m4a') || name.endsWith('.blocks.json.tmp')) continue;
      const key = name.endsWith('.m4a') ? name.slice(0, -'.m4a'.length)
        : (name.endsWith('.blocks.json') ? name.slice(0, -'.blocks.json'.length) : null);
      if (onlyKeys && !onlyKeys.has(key)) continue;
      // The .m4a is protected via markServed on serve; its sibling .blocks.json is spared with it.
      if (key !== null && protectedPaths.has(path.join(TTS_CACHE_DIR, `${key}.m4a`))) { spared.add(key); continue; }
      const p = path.join(TTS_CACHE_DIR, name);
      try {
        const st = fs.statSync(p);
        if (st.isDirectory()) continue;
        fs.unlinkSync(p);
        removed++;
        freedBytes += st.size;
      } catch (e) {
        console.error(`Failed to clear cached TTS audio ${p}:`, e.message);
      }
    }
    // Drop the status rows whose files we deleted, but KEEP a spared chapter's row so its /status stays truthful.
    const statusReset = updateDatabase(() => booksDb.mutate((db) => {
      const ns = booksStore.ensureBooks(db);
      for (const bookId of Object.keys(ns.audio)) {
        if (onlyBook !== null && bookId !== onlyBook) continue;
        const chapters = ns.audio[bookId];
        for (const idx of Object.keys(chapters)) {
          const entry = chapters[idx];
          if (!entry || !entry.key || !spared.has(entry.key)) delete chapters[idx];
        }
        if (Object.keys(chapters).length === 0) delete ns.audio[bookId];
      }
      return true;
    }));
    return { removed, freedBytes, spared, statusReset };
  }

  return {
    purgeAll: () => purge(null, null),
    purgeBook: (bookId, keys) => purge(new Set(keys), bookId),
  };
}

module.exports = { createNarrationPurge };
