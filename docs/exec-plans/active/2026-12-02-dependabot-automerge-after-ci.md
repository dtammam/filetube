---
plan: dependabot-automerge-after-ci
harness: v2 · full (a CI workflow with a write token)
branch: ci/dependabot-automerge-after-ci
anchor: outcome
status: Gating
next: the full gate, then a PR; the first real Dependabot PR after merge is the live proof
builder: Sonnet
---

# Dependabot auto-merge that waits for CI itself

## Why
The workflow armed `gh pr merge --auto --squash`, which waits for CI only when `main` has a
branch-protection rule requiring checks. `main` is unprotected and auto-merge is off in the repo
settings, so the AUTO tier never merged anything. Requiring checks would break the visual baseline
bot (its workflow-token PRs run CI for about a second and fail). Dean, 2026-12-02: low-risk
Dependabot PRs merge themselves once CI is green, with NO branch protection and NO settings change;
everything else waits for him.

## Design
1. `pull_request` job `label`: dependabot[bot] only, `dependabot/fetch-metadata@v2`, the SAME tier
   rule as before (non-major github_actions; npm direct:development minor/patch, not jsdom). It adds
   the `automerge-ok` label (created if missing). MANUAL tier gets no label.
2. `workflow_run` job `merge` on the "CI" workflow, `completed`. Acts only if: conclusion success,
   event pull_request, PR author dependabot[bot], PR open, PR labelled, CI run head_sha equals the
   PR's current head. Green is judged from the run's job list via the API (secret-scan, audit,
   lint and every `ci (...)` leg must be `success`; failure, cancelled or skipped is not green).
   Merges with `--match-head-commit`; style read at run time (merge commit preferred, else squash).
3. Least privilege: top-level `permissions: {}`; write only on the jobs that need it. The
   workflow_run job has no checkout and runs no PR code; event values go through env.
4. A merge by the workflow token starts no push workflows: main's edge image and the visual baseline
   refresh skip for an auto-merged bump until the next human merge. Releases (tags) unaffected.

Choice not in the brief: merge commit is preferred over squash because the repo history uses merge
commits; squash is the fallback.

## Acceptance
1. The workflow parses (js-yaml) and has a `label` and a `merge` job with the stated permissions.
2. No `--auto` anywhere; the tier rule is unchanged; the machinery stays in this one file.
3. T5 locks in `test/unit/ci-pipeline-locks.test.js` bind each design point and pass.
4. `docs/RELEASING.md` and the `dependabot.yml` comment no longer ask Dean for repo settings or
   branch protection.
5. Live (after merge): the next AUTO-tier Dependabot PR gets the label and merges after green CI;
   a MANUAL-tier PR stays open; a red CI merges nothing.

## Evidence
Filled in by the builder's final report (lint, unit counts, lock results).

## Not verified
Everything that needs GitHub: that `workflow_run` fires and carries `pull_requests` for a
Dependabot PR, that the Dependabot-token label step has write access, that `gh pr merge` from the
workflow token is allowed by the repo's Actions permission setting ("Allow GitHub Actions to create
and approve pull requests" is not needed for merge), the job names as the API reports them, and
the merge style the repo allows. No actionlint on this machine.

## Gate
