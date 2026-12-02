---
plan: actions-majors
harness: v2 · full (a dependency change: scrutiny.toml network-boundary-and-deps)
branch: deps/actions-majors
anchor: outcome
status: Gating
next: the full gate, then a PR that supersedes Dependabot #4, #5 and #11
builder: Sonnet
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
| checkout v6.1 / v7 | Checking out fork PR code is blocked under `pull_request_target` and `workflow_run` unless `allow-unsafe-pr-checkout: true` | No. No workflow uses either trigger (triggers are `pull_request`, `push`, `workflow_dispatch`, tags) | Nothing, and the new input stays unset |
| checkout v7 | Action moved to ESM, dependency updates | No, internal to the action | Nothing |
| checkout v5 (already ours) | node24 runtime, runner v2.327.1 | Already met on v5 | Nothing |
| metadata-action v6 | node24 runtime, runner v2.327.1 or later | No, hosted runners; v5 to v6 `action.yml` differs only in `using: node24` | Nothing |
| metadata-action v6 | List inputs keep `#` inside values (full-line `#` comments still work) | No. Our `tags:` lines have no `#` in a value | Nothing |
| metadata-action v6 | ESM and dependency updates | No. Inputs `images`, `tags`, `flavor` default and the `labels` output we consume are unchanged | Nothing |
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
- Pre-edit grep: 15 `actions/checkout@v5`, 1 `docker/setup-buildx-action@v3`, 1 `docker/metadata-action@v5`; no other file pins these.
- `ci-pipeline-locks.test.js` and `visual-workflow.test.js` pin `fetch-depth` and `persist-credentials` values, not versions; both still pass unedited.
- All four edited workflows parse with js-yaml (the repo's own dependency).
- `npm run lint`: 0 errors, 6 warnings. `npm run test:unit`: 10658 tests, 10653 pass, 4 fail, 1 skipped; the 4 are the known local set (3 NFC/NFD in delete-resolve-ondisk-path, 1 pre-commit docs fast-path mapfile).

Not verified: the workflows themselves, which only truly run on GitHub.

## Gate
