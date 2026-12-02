---
plan: qs-advisory
harness: v2 · full (a dependency change: scrutiny.toml network-boundary-and-deps)
branch: deps/qs-advisory
anchor: outcome
status: Gate APPROVED r1 @b5899c3f, PR after #204
next: the full gate, then a PR after #204 (which fixes the cross-spawn audit failure on main)
builder: Sonnet
gate: APPROVED r1 @b5899c3f by adversary, qa and security-brief (full)
---

# qs 6.16.2 for GHSA-6pq8-jhm2-2vcw

Dean, 2026-12-02: yes to bumping qs in its own small PR. The advisory (moderate, a stringify DoS with
arrayFormat 'comma') affects qs >= 6.7.0, <= 6.16.0; qs is a runtime dependency through express.

## Acceptance
1. package-lock.json changes qs's own entry only (version, resolved on registry.npmjs.org, integrity); package.json untouched.
2. The integrity equals the registry's for the new version, which is outside the vulnerable range.
3. `npm audit --package-lock-only` no longer lists qs; the full suite shows no new failure, nothing in query parsing.

## Evidence
- ae4cc2fb: qs 6.16.0 to 6.16.2, a 3-line lockfile diff; integrity equals `npm view qs@6.16.2 dist.integrity`; first patched 6.16.1.
- `npm audit --package-lock-only`: only cross-spawn (critical, fixed in #204), qs gone. lint 0 errors, 6 warnings.
- Full `npm test`: 13533 tests, 13506 pass, 14 fail, 13 skipped; all 14 in the set that fails on main on this machine
  (NFC/NFD, docs fast-path mapfile, pre-extract-audio, roku-compat, ytdlp-grandchild-hang). None touch query parsing.

Not verified: CI (Node 22 and 24), and audit:check stays red here until #204 lands.

## Gate
Gate: APPROVED r1 @b5899c3f - security-brief (none; qs 6.16.0 -> 6.16.2 lockfile-only, qs entry version/resolved/integrity only, registry.npmjs.org, integrity equals npm view, no new deps, package.json untouched, 6.16.2 outside advisory range 6.7.0-6.16.0 per npm audit; code diff has no new requires, network, or install scripts; INFO: parse tweaks (a [] key only when it ends the key, allowDots, no input mutation) should not affect express's default simple queries; run the suite)
Gate: APPROVED r1 @b5899c3f - adversary (lockfile: only qs's version, resolved and integrity, on registry.npmjs.org; my own sha512 of the 6.16.2 tarball equals the lock and npm view; package.json untouched; npm ls shows one qs 6.16.2, deduped under express and body-parser; npm audit --package-lock-only lists only cross-spawn; parse diffed under express 4.22.3's exact options (allowPrototypes, arrayLimit 1000): 0 differences in 305068 queries (every req.query param the app reads, with hostile values, plus random fuzz); 2889 of 400000 structural fuzz queries differ, all of one shape: the same key given as a[x]-style and scalar three or more times, where 6.16.0 already returned an array holding an object and 6.16.2 returns an object; never where 6.16.0 gave a string or an array of strings; no server code calls Array.isArray on a query value, and no client sends []=; the app does not require qs, uses no urlencoded body parser, and calls no stringify, so the advisory's stringify fix is not on a path it uses; 66 integration files that build query strings: 666 tests, 663 pass, 0 fail, 3 skip; S1 a harness note: my first fuzz used a weak random source and found 0 structural differences; Math.random found the 2889, so a fixed-seed modulo-2^31 LCG under-samples small alphabets)
Gate: APPROVED r1 @b5899c3f - qa (node_modules qs 6.16.2 and express resolves 6.16.2; lock diff is qs version/resolved/integrity only, integrity equals npm view qs@6.16.2 dist.integrity, package.json untouched; npm audit --package-lock-only: 1 critical, cross-spawn only, qs gone; lint 0 errors/6 warnings; test:unit 10630 tests, 10624 pass, 5 fail, 1 skipped: the known 4 plus ytdlp-oneshot-trace "X18 msSinceOutput" a timing flake (0 fail in 3 isolated reruns, no query parsing); 12 query-route integration files (search, search-history, home, home-grid, library-pagination, pocket paging, videos filters/pagination/subs, feed, watch-filter, watch-fulllist) 114 tests 114 pass; plan Evidence matches, its "14 fail" full-suite count not rerun by design)
