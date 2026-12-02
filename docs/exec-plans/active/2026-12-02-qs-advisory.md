---
plan: qs-advisory
harness: v2 · full (a dependency change: scrutiny.toml network-boundary-and-deps)
branch: deps/qs-advisory
anchor: outcome
status: Gating
next: the full gate, then a PR after #204 (which fixes the cross-spawn audit failure on main)
builder: Sonnet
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
