---
plan: actions-majors
harness: v2 · full (a dependency change: scrutiny.toml network-boundary-and-deps)
branch: deps/actions-majors
anchor: outcome
status: Shipped v1.412.0
next: the full gate, then a PR that supersedes Dependabot #4, #5 and #11
builder: Sonnet
gate: APPROVED @68a491b1 by adversary (r2), qa and security-brief (full)
---

# actions/checkout v7, docker/metadata-action v6, docker/setup-buildx-action v4

## Why

Dean wants the Dependabot backlog in safely. Three major bumps have sat as stale PRs: actions/checkout v5 to v7 (#4),
docker/metadata-action v5 to v6 (#5) and docker/setup-buildx-action v3 to v4 (#11). One branch takes all three, after
reading every major's release notes against how this repo uses each action. Only the version strings change in
`.github/workflows/{ci,docker-publish,visual,release-notes}.yml` (16 lines). No version bump.

## Breaking changes

| Action, major | Change | Does it hit us | What we did |
|---|---|---|---|
| checkout v6 | Credentials persist in a separate file under `$RUNNER_TEMP` instead of `.git/config` | No. The only authenticated `git push` is in visual.yml's baseline-refresh job, which sets `persist-credentials: false` and pushes with an explicit token URL. No job relies on the persisted credential | Nothing |
| checkout v6 | Authenticated git from a Docker container ACTION needs runner v2.329.0 | No. We use no Docker container actions with git auth; the two `container:` jobs in visual.yml run no git commands after checkout; hosted ubuntu-latest is newer | Nothing |
| checkout v6.1 / v7 | Checking out fork PR code is blocked under `pull_request_target` and `workflow_run` unless `allow-unsafe-pr-checkout: true` | No. No workflow uses either trigger (triggers are `pull_request`, `push`, `workflow_dispatch`, tags). Not new: the `v5` tag already resolves to v5.1.0, which backports this block | Nothing, and the new input stays unset |
| checkout v7 | Action moved to ESM, dependency updates | No, internal to the action | Nothing |
| checkout v5 (already ours) | node24 runtime, runner v2.327.1 | Already met on v5 | Nothing |
| metadata-action v6 | node24 runtime, runner v2.327.1 or later | No, hosted runners; v5 to v6 `action.yml` differs only in `using: node24` | Nothing |
| metadata-action v6 | List inputs keep `#` inside values (full-line `#` comments still work) | No. Our `tags:` lines have no `#` in a value | Nothing |
| metadata-action v6 | ESM and dependency updates | No. Inputs `images`, `tags`, `flavor` default and the `labels` and `tags` outputs we consume (`tags` in the push-only Promote step, docker-publish.yml:231) are unchanged | Nothing |
| setup-buildx v4 | node24 runtime, runner v2.327.1 or later | No, hosted runners | Nothing |
| setup-buildx v4 | Removed deprecated inputs `config`, `config-inline`, `install` | No. We pass no inputs to setup-buildx (`action.yml` diff v3.12.0 to v4.0.0 confirms only those three inputs and the runtime changed) | Nothing |
| setup-buildx v4 | ESM and dependency updates | No. No driver or buildkitd options are set | Nothing |

Sources: `gh release view` on each action, actions/checkout CHANGELOG.md and README, and the `action.yml` diffs of the
other two. Releases read: checkout v6.0.0, v6.1.0, v7.0.0, v7.0.1; metadata-action v6.0.0 to v6.2.0; setup-buildx
v4.0.0 to v4.4.1.

## Acceptance
1. CI is green on all jobs on the PR (lint, test legs, visual).
2. After merge, a `workflow_dispatch` dry run of "Publish Docker Image" is green (qualify, build once, smoke, promote), per
   `docs/RELEASING.md` "The publish pipeline".
3. The diff is version strings only: 16 changed lines across 4 workflows, no test lock edited.

## Evidence
- Pre-edit grep: 14 `actions/checkout@v5`, 1 `docker/setup-buildx-action@v3`, 1 `docker/metadata-action@v5`; no other file pins these.
- `ci-pipeline-locks.test.js` and `visual-workflow.test.js` pin `fetch-depth` and `persist-credentials` values, not versions; both still pass unedited.
- All four edited workflows parse with js-yaml (the repo's own dependency).
- `npm run lint`: 0 errors, 6 warnings. `npm run test:unit`: 10658 tests, 10653 pass, 4 fail, 1 skipped; the 4 are the known local set (3 NFC/NFD in delete-resolve-ondisk-path, 1 pre-commit docs fast-path mapfile).

Not verified: the workflows themselves, which only truly run on GitHub.

## Gate
Gate: APPROVED r1 @68a491b1 - security-brief (none; INFO1: tags resolve to the official actions and docker orgs (checkout v7 -> v7.0.1, metadata v6 -> v6.2.0, buildx v4 -> v4.4.1), no permissions: block touched, no new secrets or inputs needed; INFO2: floating major tags, same as before, so pinning every third-party action to a full sha is a worthwhile follow-up, not blocking; INFO3: docker-publish.yml has no permissions: block, pre-existing)
Gate: APPROVED r1 @68a491b1 - qa (.github diff is 16 version-string pairs only: 14 checkout v5->v7, 1 setup-buildx v3->v4, 1 metadata v5->v6, nothing else; no old major remains in any workflow or test (the only leftovers are prose in this plan); all 5 workflows and dependabot.yml parse with js-yaml; lint 0 errors/6 warnings; test:unit 10658 tests, 10653 pass, 4 fail (3 NFC/NFD + 1 mapfile), 1 skipped; ci-pipeline-locks + visual-workflow 38/38 and they match actions/checkout by prefix and pin fetch-depth/persist-credentials, not versions; S1 plan Evidence says 15 checkout pins, actual is 14 (14+1+1=16 matches the 16 changed lines); PR #208 CI NOT finished at check time: lint, audit, secret-scan pass, ci 22 shards 1-4, ci 24 and visual legs pending, auto-merge/baseline-refresh/rebaseline skipping; Acceptance 1 and the post-merge workflow_dispatch dry run of Publish Docker Image remain open and are checkable)
Gate: CHANGES r1 @68a491b1 - adversary (diff is 16 uses: lines, version strings only (15 checkout, 1 metadata, 1 buildx), measured; primary sources read with gh: checkout v6.0.0, v6.1.0, v7.0.0, v7.0.1 and v5.1.0 notes; action.yml of checkout v5 and v7 is byte-identical (same inputs, node24; v5 already resolves to v5.1.0, so the unsafe-PR block is already live on main); metadata v5 to v6 differs only in node24 + dist/index.cjs, and its src changes from v5.10.0 to v6.2.0 are imports plus commentNoInfix; buildx v3 to v4 drops only config, config-inline and install, none of which we pass; PR CI: lint, audit, secret-scan, ci 22 shards 1-3 green, ci 24 and shard 4 still running at review; checkout@v7 succeeded inside the Playwright jammy container (4 of 4 visual jobs sampled), visual still running; W1 docker-publish.yml, the only user of metadata v6 and buildx v4, does not run on the PR (only CI, Visual and auto-merge ran), and merging pushes main, which triggers a REAL publish of edge and sha-<short> with both actions untested, BEFORE the post-merge dry run the plan relies on; fix: before merge, run gh workflow run docker-publish.yml --ref deps/actions-majors (push-side steps are gated on event push, so it is a dry run), require it green, then merge; no code change; S1 the table says only the labels output is consumed, but Promote also reads steps.meta.outputs.tags (line 231; unchanged in v6, push-only, so the dry run cannot exercise it); S2 the table's v6.1/v7 unsafe-PR row should say v5.1.0 already carries it)
Gate: APPROVED r2 @68a491b1 - adversary (W1 closed: workflow_dispatch run 46960984967 on deps/actions-majors at 68a491b1, read from its job list and the publish log: qualify (22), audit, secret-scan and publish all success; publish downloaded setup-buildx-action@v4 (f87e5991), metadata-action@v6 (dc802804) and checkout@v7 (3d3c42e5); metadata-action@v6 is NOT push-gated, it ran and gave tags sha-68a491b and the OCI labels; the load-only build and the smoke (smoke OK, yt-dlp 2026.08.17.073947) passed; login and promote skipped on event push as designed, so the tags output was produced but never consumed and the edge rule (main only) stays unexercised until merge; PR CI: lint, audit, secret-scan, ci 22 shards 1-4 and 12 visual jobs succeeded; ci (24) attempt 1 failed and its re-run was in progress at review; I did not read that failure's text; correction of my r1: the checkout count is 14, not 15 (13 dash-prefixed plus 1 indented uses: line); S1 and S2 now in the plan, uncommitted)

## Close-out (bookkeeping after approval, no re-check per RELEASING.md)
Ships with v1.412.0 (CI and docs only). `git diff --name-only 68a491b1..HEAD` before this commit:
```
docs/exec-plans/active/2026-12-02-actions-majors.md
```
