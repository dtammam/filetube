---
plan: dependabot-automerge-after-ci
harness: v2 · full (a CI workflow with a write token)
branch: ci/dependabot-automerge-after-ci
anchor: outcome
status: Shipped v1.412.0
next: the full gate, then a PR; the first real Dependabot PR after merge is the live proof
builder: Sonnet
gate: APPROVED r2 @7b06c9e4 by adversary, qa and security-brief (full)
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
1. `pull_request` job `label` (r2): runs on every event of a dependabot-authored PR. Tier (r2, Dean via
   the gate): npm direct:development minor/patch, not jsdom, ONLY; github-actions bumps left the tier
   (a workflow-token merge of a workflows edit is refused). It adds `automerge-ok` (created if missing)
   only when the actor is dependabot[bot] and the tier is AUTO, else removes it.
2. `workflow_run` job `merge` on the "CI" workflow, `completed`. Acts only if: conclusion success,
   event pull_request, PR author dependabot[bot], PR open, PR labelled (exact name), CI run head_sha
   equals the PR's current head, head commit authored by dependabot[bot] with a verified signature
   (checked on PRs #132 and #133: login `dependabot[bot]`, verified true). An empty
   `workflow_run.pull_requests` falls back to `commits/$HEAD_SHA/pulls`. Green is judged from the run's job list via the API (secret-scan, audit,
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
Round 1 (aa086e08): locks 25/25, lint 0 errors, unit 10657/10662 (4 known local failures).
Round 2 (gate r1: QA C1/W1, adversary W1/W2/S1):
- C1: the first line parsed `.pull_requests[0]` out of a bare array; fixed to `.[0].number`. Bound by
  test/unit/dependabot-auto-merge-behaviour.test.js, which runs the extracted script under bash with a
  fake gh (mutating it back to the old jq fails 21 tests).
- Behaviour test cases that must NOT merge: failed, cancelled and skipped jobs; missing secret-scan,
  audit, lint or ci legs; empty job list; differing head sha; human author; closed PR; no label; a
  label name that merely contains `automerge-ok`; head commit not by dependabot or unverified; no PR
  anywhere. Must merge: green (`--merge --match-head-commit`), squash fallback, empty
  pull_requests via the commit lookup. Deleting the all-success check fails 5 tests; deleting the
  commit-author check fails 3.
- W2: github-actions removed from the tier; the lock asserts `github_actions` appears nowhere in the file.
- Counts: see the final report.

## Not verified
Everything that needs GitHub: that `workflow_run` fires and carries `pull_requests` for a
Dependabot PR, that the Dependabot-token label step has write access, that `gh pr merge` from the
workflow token is allowed by the repo's Actions permission setting ("Allow GitHub Actions to create
and approve pull requests" is not needed for merge), the job names as the API reports them, and
the merge style the repo allows, that the label job's remove step behaves on a human push, and
whether a workflow_run caused by a Dependabot run gets a write token. The behaviour test runs the
script against a fake gh, not GitHub. No actionlint on this machine.

## Gate
Gate: APPROVED r1 @aa086e08 - security-brief (none blocking; W1 low: label match is a substring test on a comma-joined list, so a write-access user could create a label named like 'x,automerge-ok,y' (fix: select(.name=="automerge-ok") in jq); INFO: merge needs author dependabot[bot] + open + label + head_sha==PR head + all CI jobs success + --match-head-commit, event values only via env, no checkout, fork runs carry empty pull_requests; unverified on GitHub: Dependabot-token label write, merge of a PR touching .github/workflows with the workflow token (both fail safe))
Gate: CHANGES r1 @aa086e08 - adversary (locks 25/25 pass; 8 mutants on the workflow, 7 killed (head-sha check, label check, author check, --match-head-commit, jsdom exclusion, direct:development, workflows: CI only), 1 survived; the tier rule is conservative for grouped PRs: fetch-metadata v2 reports the MAX dependency-type (production beats development) and the MAX update-type (major beats minor), read in its source; docker never matches; CI has no paths filter or concurrency, and only CI starts the merge; W1 the label is never taken away, and merge checks only who OPENED the PR, not who pushed its head: the label job is skipped for any non-Dependabot actor and never removes a label when the tier fails, so a commit a person or an agent pushes to a labelled Dependabot PR (any content) merges itself after green CI, and a grouped PR that Dependabot refreshes in place to take in jsdom would keep its label (in-place refresh not verified); fix: run the label job on every pull_request event of a dependabot-authored PR, add the label only when actor is dependabot and the tier is AUTO, else gh pr edit --remove-label automerge-ok; and in merge require the head commit's author is dependabot[bot] and its signature verified (gh api repos/REPO/commits/HEAD); W2 a GITHUB_TOKEN merge of a PR that edits .github/workflows is refused without the workflows permission, which the token can never have, at least when main changed that workflow file since the PR branched (third-party reports: mahAnuj/astro-ai#931 for mergePullRequest, kairos-io/kairos#5102 for auto-merge; not verified here); with up to 3 github-actions PRs editing ci.yml or visual.yml, after the first merge the rest fail red, and nothing retries them (CI runs only on PR events, and Dependabot rebases only on conflict); fix: before merging, detect workflow files changed on main since the merge-base and skip with a notice for Dean, and list this under Not verified; S1 the job-level all-success check is unbound (deleting it passes the locks); S2 after a token merge nothing qualifies main (CI has no push trigger, and the edge publish with its qualify step does not run), so a bumped docker action first runs on the next real tag; fix: after merging, gh workflow run docker-publish.yml --ref main (workflow_dispatch is exempt from the token rule; needs actions: write) for a dry run; S3 the late-label race needs a CI re-run or a Dependabot rebase; acceptable, given CI takes minutes and the label takes seconds)
Gate: CHANGES r1 @aa086e08 - qa (lint 0 errors/6 warnings; test:unit 10662 tests, 10657 pass, 4 fail (3 NFC/NFD + 1 mapfile), 1 skipped; tier rule byte-identical to base; C1 dependabot-auto-merge.yml merge step line 1 parses RUN_PRS with jq ".pull_requests[0].number" but RUN_PRS is toJSON(workflow_run.pull_requests), a bare array: jq errors "Cannot index array with string", set -e fails the job, so NO PR ever merges (reproduced with a fake gh and the real CI job list of run 46949611854; with ".[0].number" all 11 green/fail/cancel/skip/missing-job/head-differs/style cases behave correctly), and no T5 lock executes or checks that line (a nonsense jq expression passes 25/25); W1 pull_requests may be empty in the workflow_run payload (REST read of the finished qs run showed 0), add a fallback via gh api repos/$REPO/commits/$HEAD_SHA/pulls; W2 unverified whether a workflow_run caused by a Dependabot run gets a write token, first live check; S1 plan Evidence section is empty; T5 mutants all red: no head-sha, no jobs-API, no label check, added checkout, no --match-head-commit, no open check, no author check, green-any; merge style --merge is right (repo allows merge+squash, allow_auto_merge false, history uses merge commits); grep -P fine on ubuntu GNU grep)
Gate: APPROVED r2 @7b06c9e4 - security-brief (none blocking; W2 low hardening: the head-commit check trusts .author.login + verified, but a write-access user can author a commit as dependabot[bot] and sign it with their own key (fix: also require .committer.login == web-flow, GitHub's signer for Dependabot commits); INFO: exact label match fixes W1, remove-label step is scoped to PRs opened by dependabot[bot] with env-only values, fallback lookup is pinned to $REPO and still passes the author/label/head/CI checks, no new run: interpolation, github-actions tier removal shrinks the surface)
Gate: APPROVED r2 @7b06c9e4 - adversary (locks + behaviour test: 48 tests, 48 pass on 7b06c9e4; 14 non-equivalent mutants, all killed: dropping the verified check, dropping the head-commit author check, inverting or removing the remove-label step, putting github_actions back, dropping the commits/<sha>/pulls fallback, the old .pull_requests[0] jq path (22 red), the all-success check (5 red), the label step's actor guard, the job gate back to github.actor, the head-sha check, the label check, the jsdom exclusion; 1 equivalent mutant survives (the fallback reading .[] | head -1 instead of .[0]); W1 closed: a human push or a human reopen now removes the label, and the merge needs a head commit authored by dependabot[bot] and verified; W2 moot: github-actions is out of the tier, and comments, RELEASING and locks agree; S1 closed; measured: the head commits of real Dependabot PRs #4, #5 and #11 are author dependabot[bot], committer web-flow, verified=true reason valid; Dean's local commits are unsigned (%G? = N), so a local amend or rebase that keeps Dependabot as author is unverified and blocked today; S2 harden for the day signing is on: also require committer.login == web-flow, which every real Dependabot head has and a locally signed amend lacks (a web-UI edit is already authored by the human, and the web Update-branch rebase keeps the content and removes the label); S3 the label job has no concurrency group, so out-of-order completion can strip a valid label (it never adds a wrong one, and the head-commit check guards the merge); a human reopen or Update-branch also strips it, recovered by @dependabot rebase; worth one line in RELEASING; my first scratch worktree vanished mid-run (pruned by something else), and its one apparent failure was that, not the code: 48/48 on every run after)
Gate: APPROVED r2 @7b06c9e4 - qa (C1 fixed: my C1 mutant (old jq) fails 22 of the 48 tests in behaviour+locks, and my own fixtures with the real CI job list merge for pull_requests [{n}] and for [] via the commit fallback, and refuse failed/cancelled/skipped/missing jobs; W1 fixed (fallback mutant fails 2); S1 fixed; 16 further mutants all red (no head-sha, label, state, author, verified, commit-author, all-success, need list, ci legs, --match-head-commit, style, label substring, github-actions back in tier, label-remove step, actor gate); behaviour test passes on macOS bash 3.2 via the perl grep shim, on ubuntu GNU grep -P it uses no shim (jq preinstalled); RELEASING.md and dependabot.yml and the workflow header all say npm dev minor/patch only, github-actions manual; lint 0 errors/6 warnings; test:unit 10685 tests, 10680 pass, 4 fail (3 NFC/NFD + 1 mapfile), 1 skipped; W2 still open: first live check is the next npm dev patch/minor Dependabot PR, expect label on open, merge job log, and watch for 403 if a Dependabot-triggered workflow_run gets a read-only token; S2 plan says old jq fails 21 tests, I count 22 across both files, immaterial)

## Follow-ups (gate r2 suggestions, not taken)
- Also require `committer.login == web-flow` on the head commit (security W2, adversary S2): every real Dependabot head has it; only matters if local commit signing is ever turned on.
- The label job has no concurrency group, so an out-of-order finish, a human reopen or "Update branch" can strip a valid label; `@dependabot rebase` restores it (adversary S3).
- First live check: the next npm dev minor/patch Dependabot PR gets `automerge-ok`, its green CI fires the merge job; an HTTP 403 there means the workflow_run token is read-only for Dependabot-caused runs (QA W2), fixed with an app token.

## Close-out (bookkeeping after approval, no re-check per RELEASING.md)
Ships with v1.412.0 (CI and docs only). `git diff --name-only 7b06c9e4..HEAD` before this commit:
```
docs/exec-plans/active/2026-12-02-dependabot-automerge-after-ci.md
```
