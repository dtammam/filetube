# Releasing FileTube

FileTube publishes a Docker image to `deantammam/filetube` on every push, but the
**tags** differ by what you push — so `latest` means "newest release," not
"newest commit."

## Image tags

| You push… | Image tags produced | Use it for |
|-----------|---------------------|------------|
| A commit to `main` | `edge`, `sha-<short>` | Bleeding-edge testing |
| A version tag `vX.Y.Z` | `X.Y.Z`, `X.Y`, `X`, `latest` | Real releases |

So consumers can:
- **Track releases:** `deantammam/filetube:latest` (updates only when you cut a release)
- **Pin exactly:** `deantammam/filetube:1.4.2`
- **Pin to a minor/major line:** `1.4` or `1` (get patches/minors automatically)
- **Live on the edge:** `deantammam/filetube:edge` (newest `main`)

[Watchtower](https://containrrr.dev/watchtower/) following `latest` auto-updates
on each release; following a pinned `1.4.2` never moves.

## Where each check runs (ci slim, 2026-10-11)

Each tree is tested once per lane, not once per trigger:
- **Pull request:** `lint` (once), `ci` (Node 22 in four shards, Node 24 as one whole-suite job), `audit`, `secret-scan`, and Visual. This is the merge gate, and it runs on the merge result.
- **Push to `main` (after the merge):** no `ci` run (the PR just tested that tree). Only `Publish Docker Image` runs, with a Node 22 `qualify`, to publish `edge`.
- **Tag `vX.Y.Z`:** `Publish Docker Image` with a Node 22 `qualify` + `audit` + `secret-scan` before `latest` moves.
- **Local:** Node 22.23.1 only. Node 24 is PR CI's job.

## Release notes (the ledger)

v1.144 (Dean): every release carries USER-LANGUAGE release notes, and the
app's account-menu version row links straight to them.

- **Source of truth:** `docs/releases.json` - one `{version, date, title,
  intent}` entry per release, appended in the release commit alongside the
  version bump. `intent` is 1-3 sentences for the person using the app:
  what changed and why they'd care. No process jargon - the
  `release-ledger` checker test enforces presence, ordering, tag
  completeness, and a jargon tripwire, so a release literally cannot ship
  without its note.
- **Publishing:** `.github/workflows/release-notes.yml` runs
  `scripts/sync-github-releases.js` on every tag push - it creates the
  GitHub Release for any tag that has a ledger entry and no release yet
  (idempotent; re-runs are always safe). The historical backfill (and any
  recovery re-run) is the same job triggered manually: Actions -> "Sync
  Release Notes" -> Run workflow.
- **The link:** the account menu's version row opens
  `https://github.com/dtammam/filetube/releases/tag/v<version>` - the
  running build's own notes.

## Cutting a release

> **Scope note:** the steps below are the minimal manual/Docker-tag
> mechanics. The full release ceremony actually used for this repo
> (release branch → gate → no-ff merge → tag → push) lives in
> `AGENTS.md` (Project context); this doc is authoritative only for how
> tags map to published images, plus the plan close-out in step 1.

1. Close the exec plan out (on the feature branch, its own bookkeeping
   commit, BEFORE the merge). A plan lives in `docs/exec-plans/active/`
   while it is open and moves to `docs/exec-plans/completed/` when it
   ships, and every plan file is DATE-LED: `YYYY-MM-DD-<slug>.md` (or
   `YYYY-MM-DD-<slug>/plan.md` for a directory plan), where the date is
   the day the plan was MADE (the commit that first added it), not the
   day it shipped. The script does all of it - `git mv` to the dated name
   under `completed/`, the `status: Shipped vX.Y.Z` rewrite (v2
   frontmatter) or the `> Completed: shipped in vX.Y.Z ...` banner on
   line 1 (a legacy v1 plan), then a re-read at the new path so a
   renames-only no-op cannot slip through:
   ```bash
   node scripts/plan-complete.js docs/exec-plans/active/<date>-<slug>.md "Shipped v1.4.0"          # dry-run
   node scripts/plan-complete.js docs/exec-plans/active/<date>-<slug>.md "Shipped v1.4.0" --apply
   git add docs/exec-plans/completed/<date>-<slug>.md   # the rename is staged by git mv; the edit is not
   bash .harness/lib/check-markers.sh
   ```
   A plan that will never ship closes the same way with `"Abandoned(<why>)"`.
   **After approval, bookkeeping needs no re-check (Dean's ruling, 2026-10-12).** Once every
   required seat is APPROVED at sha X, a close-out whose diff `X..HEAD` touches only release
   bookkeeping (`docs/**`, `*.md`, `docs/releases.json`, the plan move, and the `"version"`
   lines of `package.json` / `package-lock.json`) gets NO seat re-check. Bind it instead: run
   `git diff --name-only X..HEAD` (and `git diff X..HEAD -- package.json package-lock.json`
   showing only version lines) and paste both into the plan's evidence. Anything else in that
   range (code, tests, a merge of `main` that brings code) is not bookkeeping: re-run the suites
   and re-confirm with the seats as usual. Verdict lines never get a commit of their own; they
   ride the commit already happening (the fix commit or this close-out).
   Update any path-shaped reference the script lists (`git grep -nF <slug>`).
   `test/unit/exec-plans-census.test.js` (pre-commit) fails on an undated
   plan, a terminal status still under `active/`, or a non-terminal one
   under `completed/`. `.harness/lib/check-markers.sh` flags the same
   placement errors plus stale/sha-less approval markers, but it is NOT a
   git hook: it runs at session start (`.claude/hooks/session-start.sh`,
   non-blocking) and you run it BY HAND before merging or releasing, as
   above (it stays off pre-push on purpose - a building plan's bound
   design approval legitimately goes stale and must not block a push).
2. Make sure `main` is green (CI passes) and you're on it:
   ```bash
   git checkout main && git pull
   ```
3. Bump the version in `package.json` to match the release, commit it
   (stage EXPLICIT paths - never `-a`/`-A`; blind staging once swept scratch
   files into a release commit. A Claude Code PreToolUse hook blocks it in
   agent sessions; on a plain shell NOTHING blocks it - the discipline is
   yours):
   ```bash
   npm version 1.4.0 --no-git-tag-version
   git add package.json package-lock.json
   git commit -m "Release v1.4.0"
   git push
   ```
4. Tag and push the tag (this triggers the versioned image build):
   ```bash
   git tag v1.4.0
   git push origin v1.4.0
   ```
   — or, equivalently, **draft a GitHub Release** in the UI with tag `v1.4.0`
   (publishing it creates and pushes the tag, which triggers the same build).
5. Watch the **Publish Docker Image** workflow. When it's green,
   `deantammam/filetube:1.4.0` and `:latest` are live.

   > **Rapid tag chains:** publishes are serialized per concurrency group and
   > GitHub holds at most ONE pending run per group - pushing three tags in
   > quick succession cancels the MIDDLE tag's run, so its versioned image
   > never publishes (`latest` still ends correct). After a same-day hotfix
   > chain, check the Actions list for a cancelled publish and re-run it.

Use [semver](https://semver.org/): bump **patch** for fixes, **minor** for
backward-compatible features, **major** for breaking changes.

**A release's record** is its ROADMAP.md "Shipped" entry, its `docs/releases.json`
ledger entry, its completed plan and git - nothing else. If the wave taught a
reusable lesson (a bug class and its guard), add or update it in
[`docs/LESSONS.md`](LESSONS.md) in the release commit, deduplicating against the
existing entry. Never write a per-release file into an agent's memory (retired
2026-09-25: 276 such files had become a duplicate of the ROADMAP).

What Dean should tap on a device to confirm a release is appended to
[`docs/DEVICE-CHECKS.md`](DEVICE-CHECKS.md), one line per check tagged with the version; a release
never adds a tech-debt tracker row for its device checks.

## The visual job and baselines (a report, never a gate)

`.github/workflows/visual.yml` splits into 12 parallel legs, one per era (2021,
2014, 2009, 2005) x viewport (phone, land, desktop); a run takes about 10
minutes. A change that touches ONLY `.md` files or `docs/` skips the workflow:
the app renders nothing from those paths. **Visual never blocks a merge** (Dean,
2026-09-29: ceremony, not friction); merge on green unit CI plus the review.

- **`visual`** runs on every pull request (not on the push to `main`: the PR run
  already diffed the tree `main` receives). In the
  pinned Playwright container each leg seeds the synthetic fixture
  (`test/visual/seed.js`), boots a fresh read-only server, runs the geometry set
  (`npm run test:geometry`, 2021 desktop leg only), captures its era and
  viewport, and diffs against `test/visual/baselines/` with `run.js --report`:
  a changed look exits 0, only a CRASHED capture fails the leg. Each leg uploads
  its report crops (`visual-report-<era>-<vp>`) and shots (`visual-shots-...`)
  every run. With no committed baselines it still fails ("no baselines"), so it
  never passes vacuously.
- **`visual-comment`** (pull requests from this repo only) posts ONE comment,
  updated in place (hidden marker `<!-- visual-report -->`): per leg the changed
  scenes, and up to 12 side-by-side crops. The crops live on the orphan branch
  `visual-reports` under `pr-<number>/<run id>/` (the only ref it writes). No
  change: "No visual changes".
- **`refresh-source`** (push to `main`) looks for the PR run that already shot
  the merged tree: `main` before the merge is an ancestor of the PR head, the
  merge commit's tree equals the head's, and that run passed with all 12 legs'
  `visual-shots-*` uploaded (a leg that did not capture cleanly uploads none).
  Found: the refresh reuses those shots and nothing is re-shot.
- **`rebaseline`** retakes a full set in the same container: from "Run
  workflow", on a push to a `rebaseline/*` branch, or on a push to `main` when
  `refresh-source` found no PR run to reuse. `rebaseline-merge` joins the 12 into
  ONE flat `visual-baselines` artifact, only when every leg passed.
- **`baseline-refresh`** (push to `main` only) compares the fresh set to the
  committed one and, if it differs, opens a `chore/baselines-<short sha>` PR that
  changes ONLY `test/visual/baselines/` and merges it itself (Dean, 2026-09-30:
  the look was already shown in the PR comment of the change that caused it). A
  merge made with the workflow token starts no workflow, so it costs no run. An
  older open baselines PR is closed as superseded, and one refresh runs at a
  time. It needs the repo setting Settings > Actions > General > "Allow GitHub
  Actions to create and approve pull requests" (on since 2026-09-30); with it
  off, every merge to `main` went red and the baselines went stale.
  After every merge, check that its `baseline-refresh` went green or that a
  `chore/baselines-*` PR merged; a red one is a real failure to fix (v1.349's
  died with exit 141 when a pipe into `head` took SIGPIPE under `pipefail`).

**An intended look change: do nothing.** Read the PR comment and merge on green
unit CI; the baselines follow on their own. A red `Visual` run on `main` is now
signal (a crashed capture or a failed refresh), never a look change. Baselines
are never taken on a dev box: fonts and raster differ outside the container.

**Fallback (scenes added, renamed or removed, or the bot is unavailable):** cut
`rebaseline/<step>` at the reviewed sha, push it, download the merge job's
`visual-baselines` artifact (never a single per-leg one) into
`test/visual/baselines/`, commit it as its own baselines-only commit, and delete
the branch (remote and local).

## Schema versions and the rollback floor

FileTube's SQLite schema is versioned by `PRAGMA user_version`
(`SCHEMA_VERSION` in `lib/db/sqlite.js`). Two rules, both instated in
v1.127 after an external review proved the cost of skipping them
(v1.126 added the `folderDisplayNames` namespace at an unchanged version,
which made every durable write FAIL after a downgrade to <=v1.125):

1. **Any commit that adds or renames a persisted namespace bumps
   `SCHEMA_VERSION` in that same commit** - even when there is no
   structural migration to run (v18 is exactly such a marker). The stamp is
   what makes the change visible to other builds.
2. **A build refuses to open a database stamped newer than itself**
   (`migrateSchema` throws at boot, naming both versions). Silent
   forward-acceptance is how the v1.126 outage became possible.

**Rollback floor: a database touched by v1.126 or later is not writable by
v1.125 or earlier.** Released adapters can't be repaired retroactively
(they skip, rather than refuse, any version at or above their own), so
never downgrade an instance across that line; restore the matching backup
instead if you truly must run an older build.

**Second floor - schema v21 (v1.291, relational-migration arc Wave 1).** The
per-item view counter moved from the `doc_kv` `viewCounts` namespace into
the `media_view_counts` table, and the v21 migration deletes the doc rows
after copying them. A v1.290-or-earlier build REFUSES a v21 database at boot
(rule 2 above), so a downgrade is a clean refusal rather than lost counts.
To run an older build, restore that build's own backup bundle: the bundle
carries `viewCounts` in the same `{ id: count }` shape on both sides of the
line, so a v1.291+ bundle also restores into v1.290 and vice versa. Every
later wave of the arc adds a floor the same way (the plan lists them).

**Third floor - schema v22 (v1.292, Wave 2).** The frozen pre-auth watch
positions (`progress`) and the deferred-delete tombstones
(`deleteTombstones`) moved from `doc_kv` into `media_progress` and
`media_delete_tombstones`; the v22 migration copies the records verbatim
and deletes the doc rows. A v1.291-or-earlier build refuses a v22 database
at boot; bundles carry both keys in the same `{ id: record }` shapes on
both sides of the line.

**Fourth floor - schema v23 (v1.293, Wave 3).** The trashed-item records
(`trash`) moved from `doc_kv` into `media_trash`; the v23 migration copies
the records verbatim and deletes the doc rows. A v1.292-or-earlier build
refuses a v23 database at boot; bundles carry `trash` in the same
`{ trashId: record }` shape on both sides of the line, and a bundle
without the key still preserves the live records (the v1.65 rule).

**Fifth floor - schema v24 (v1.294, Wave 4, first group).** The app
settings (`settings`) moved from `doc_single` into `app_settings`, one row
per key; the v24 migration splits the object and deletes the doc row. A
v1.293-or-earlier build refuses a v24 database at boot; bundles carry
`settings` as the same merged object on both sides of the line.

**Sixth floor - schema v25 (v1.294, Wave 4, second group).** The folder
config (`folders`, `folderSettings`, `folderDisplayNames`) moved from
`doc_single` into `library_folders`, `library_folder_settings` and
`channel_folder_display_names`; the v25 migration splits the list and the
two maps into rows and deletes the doc rows. A v1.293-or-earlier build
refuses a v25 database at boot; bundles carry the three keys in their old
shapes on both sides of the line.

**Seventh floor - schema v26 (v1.294, Wave 4, third group).** The frozen
pre-auth likes (`liked`) moved from `doc_single` into `media_liked` (one row
per id, like order); the v26 migration copies the list and deletes the doc
row. A v1.293-or-earlier build refuses a v26 database at boot; bundles carry
`liked` as the same array on both sides of the line. After this floor no
top-level `doc_single` name remains - only container sub-keys.

**Eighth floor - schema v27 (v1.294, Wave 5, tv).** The Shows namespace
(`tv.folders`, `tv.episodes`, `tv.settings`) moved into `tv_folders`,
`tv_episodes` and `tv_settings`; the v27 migration copies the doc rows and
deletes them. A v1.293-or-earlier build refuses a v27 database at boot;
bundles carry `tv` in its old container shape on both sides of the line.

**Ninth floor - schema v28 (v1.294, Wave 5, music).** The music namespace
(`music.folders`, `music.tracks`, `music.settings`, `music.channels`) moved into
`music_folders`, `music_tracks`, `music_settings` and `music_channels`; bundles
carry `music` in its old container shape on both sides of the line.

**Tenth floor - schema v29 (v1.294, Wave 5, books).** The books namespace
(`books.folders/items/progress/pins/settings/audio`) moved into `books_folders`,
`books_items`, `books_progress`, `books_pins`, `books_settings` and `books_audio`;
bundles carry `books` in its old container shape on both sides of the line.

**Eleventh floor - schema v30 (v1.294, Wave 5, podcasts).** The podcasts
namespace (`podcasts.subscriptions/episodes/settings`) moved into
`podcasts_subscriptions` (an ordered record list), `podcasts_episodes` and
`podcasts_settings`; bundles carry `podcasts` in its old container shape on
both sides of the line. Feed URLs were never in the database and still are not
(the 0600 secrets file is untouched by this floor).

**Twelfth floor - schema v31 (v1.294, Wave 5, ytdlp).** The downloader's
namespace (`ytdlp.subscriptions/pins/downloadMeta/channelAvatars/
allowMembersOnly`) moved into `ytdlp_subscriptions`, `ytdlp_pins`,
`ytdlp_download_meta`, `ytdlp_channel_avatars` and `ytdlp_settings`; bundles
carry `ytdlp` in its old container shape on both sides of the line. After this
floor `metadata` is the only document-model namespace left (Wave 6), and no
`doc_single` row exists at all (Wave 7 dropped the table).

**Thirteenth floor - schema v32 (v1.295, Wave 6, the media index).** The
library index (`metadata`) moved into `media_items` (one row per indexed file,
verbatim, in rowid order; `lib/media/items.js`); the v32 migration copies the
doc rows and deletes them. A v1.294-or-earlier build refuses a v32 database at
boot; bundles carry `metadata` in the same shape on both sides of the line.
After this floor BOTH document tables are empty (Wave 7 dropped them).

**Fourteenth floor - schema v33 (v1.296, Wave 7, the teardown).** The two
document tables (`doc_kv`, `doc_single`) are DROPPED; nothing is copied
because every namespace left them in v21-v32, and the block REFUSES to run
(leaving the database at v32, still writable by v1.295) if a row is
nonetheless there - the message names the rows for the operator to export or
delete deliberately. A v1.295-or-earlier build refuses a v33 database at
boot; bundles are unchanged by this floor (no key moved). Also in this
release: the one-time import of a pre-v1.42 `db.json` is gone - a pre-v1.42
instance upgrades by running any v1.42-v1.295 build once first, and if a
v1.296+ boot already created an empty `filetube.db` beside the `db.json`,
that file (plus its `-wal`/`-shm` sidecars) must be deleted before the
older build runs - it would otherwise refuse the v33 schema (CONFIGURATION.md).

**Fifteenth floor - schema v34 (v1.343, Watch later).** One new table,
`user_watch_later` (`user_id`, `media_id`, `added_at`, `position`, PK
`(user_id, media_id)`, FK cascade on the user), born empty by an additive
migration. A v1.342-or-earlier build refuses a v34 database at boot; bundles
gain a per-user `watchLater` array (an older bundle without it restores as an
empty list, and an older build ignores the key it does not know).

**Sixteenth floor - schema v35 (v1.378.0, music stations).** Three new per-user
tables, born empty by one additive migration: `user_music_plays` (`user_id`,
`track_id`, `plays`, `skips`, `finishes`, `last_played_at`, PK `(user_id,
track_id)`), `user_music_stations` (`user_id`, `station_id`, `json`,
`created_at`, `updated_at`) and `user_music_station_hidden` (`user_id`,
`station_key`, `hidden_at`), each with the FK cascade on the user. A
v1.377.0-or-earlier build refuses a v35 database at boot; bundles gain the
per-user `musicPlays`, `musicStations` and `musicStationHidden` arrays (an older
bundle without them restores empty, and an older build ignores the keys it does
not know).

**Seventeenth floor - schema v36 (v1.379.0, Feed mode).** One new table,
`user_feed_sessions` (`user_id`, `id`, `started_at`, `planned_min`,
`extensions`, `actual_sec`, `summary_json`, PK `(user_id, id)`, FK cascade on
the user), born empty by an additive migration: one row per feed session, its
recap and the positions the feed moved (with what they moved from). A
v1.378.x-or-earlier build refuses a v36 database at boot; bundles gain a
per-user `feedSessions` array (an older bundle without it restores as empty,
and an older build ignores the key it does not know). v1.378.0's v35 landed
first in merge order; this floor was renumbered at release.

**Eighteenth floor - schema v37 (v1.387.0, offline playback).** One new table,
`device_tokens` (`id`, `user_id` FK cascade on the user, `token_hash` UNIQUE,
`name`, `platform`, `epoch`, `created_at`, `last_used_at`): one row per phone
the iOS app paired, holding the sha256 of its token and never the token. And one
new column, `users.device_epoch INTEGER NOT NULL DEFAULT 0` (presence-checked
ALTER): the generation a device row must match to be live, bumped by a password
change the user or an admin makes and by "Remove all devices", never by the login
re-hash. A v1.386.x-or-earlier build refuses a v37 database at boot. Bundles are
UNCHANGED: like `push_subscriptions`, `device_tokens` is deliberately absent (a
token is a credential), `device_epoch` does not ride either, and a
users-replacing restore drops every device row by cascade, so each phone pairs
again.

**Nineteenth floor - schema v38 (v1.394.0, real comments).** One new table,
`media_source_comments` (`media_id` PK, `payload` the sanitized comments JSON,
`fetched_at`, `state` 'ok' | 'disabled'), born empty by an additive migration:
a downloaded video's top comments. A v1.393.0-or-earlier build refuses a v38
database at boot; bundles gain a `sourceComments` map (an older bundle without
it keeps the live snapshots of the videos it restores, and an older build
refuses the bundle key it does not know - restore that build's own backup).

## The publish pipeline: build once, smoke, promote (v1.148)

Since v1.148 the publish job never rebuilds between testing and pushing:

1. The image is built ONCE (`load: true`, a local `filetube-candidate`
   tag) - nothing is pushed yet.
2. A SMOKE TEST boots that exact image against a fresh anonymous data
   volume and asserts the measured first-run contract: `GET /login`
   (following redirects) reaches 200 via `/welcome`, and an
   unauthenticated `GET /api/stats` answers 401. Since v1.392.0 it also
   asserts the process model: PID 1 is tini, node is its child, the
   bundled `yt-dlp --version` runs, and `docker stop` ends the container
   with exit 0 (the SIGTERM reached node; 137 would mean it went nowhere).
   A failed smoke dumps the container logs and blocks the push - nothing
   untested ships.
3. The SAME local image is promoted by identity (`docker tag` +
   `docker push`) to every release tag; the image id and repo digests
   are written to the run's step summary.

The pipeline is single-arch (amd64) by decision - build/load/run/push
depends on the runner executing the image.

**The dry-run lever (REQUIRED after any edit to docker-publish.yml):**
the workflow has a `workflow_dispatch` trigger that runs qualify, the
secret scan, the audit gate, the build, and the smoke with ALL push-side
steps skipped. (A dry-run shares the branch-push concurrency lane with
`edge` publishes - one pending slot; an evicted `edge` self-heals on the
next main push, and the tag lane is unaffected.)
The workflows cannot execute on the dev box, so a wave that changes
this file validates it with a post-merge dry-run (Actions -> "Publish
Docker Image" -> Run workflow) BEFORE the next real tag.

## The dependency audit gate (v1.148)

CI fails on any HIGH or CRITICAL `npm audit` advisory (full tree,
lockfile-only - `npm run audit:check`), and the SAME gate runs as its
own job on the release path inside docker-publish.yml (tag pushes skip
ci.yml - the v1.123 mirroring pattern), blocking a publish. The escape
hatch is
`docs/audit-exceptions.json`: EMPTY is the healthy state, and every
entry needs a GHSA id, a reason (>=15 chars), an added date, and a
revisit trigger - adding one is a reviewed commit, never a shrug. Stale
entries (advisory no longer reported) warn until removed. An upstream
advisory can red all CI overnight with zero local changes: that is the
gate working - fix with `npm audit fix` (preferred) or add the reviewed
exception. Dependabot (`.github/dependabot.yml`, weekly: npm grouped
minor+patch, the docker base image, github-actions) surfaces the fixes
as PRs; see the tiered auto-merge below.

**Reverting any of this** is one commit: delete `.github/dependabot.yml`
(bot stops; close open PRs), drop the `audit` job from ci.yml, or
`git revert` the docker-publish.yml change - all pure config, no data.

## Tiered Dependabot auto-merge (v1.206, reworked 2026-12-02 to wait for CI itself)

A low-risk Dependabot PR that passes full CI merges itself; a high-risk one waits
for Dean. `.github/workflows/dependabot-auto-merge.yml` has two jobs:

1. `label` (on every `pull_request` event of a Dependabot-authored PR): adds the
   `automerge-ok` label (creating it if missing) only when the actor is
   `dependabot[bot]` and the tier is AUTO; otherwise removes it, so a human push
   to a labelled PR drops the label.
2. `merge` (on `workflow_run`, the "CI" workflow completed): merges the PR only
   when the CI run succeeded, was a `pull_request` run, the PR is open, authored
   by `dependabot[bot]`, carries `automerge-ok`, the run's head sha equals the
   PR's current head, and that head commit is authored by `dependabot[bot]` with a
   verified signature. (If the CI run lists no PR, it is found by commit.) It reads the run's job list through the API: `secret-scan`,
   `audit`, `lint` and the `ci (...)` matrix legs must all be `success`; a
   failure, cancellation or skip is not green. `visual` is a report, never a gate.
   The merge is pinned with `--match-head-commit`, and uses the repo's merge-commit
   style when allowed, else squash.

- **AUTO** (labelled, merges itself once CI is green): only an npm **dev**
  dependency (`direct:development`) patch/minor bump that does not touch
  **jsdom**. The `npm-minor-patch` group is dev-only, so a grouped PR is
  all-development.
- **MANUAL** (Dean reviews a short digest): every **github-actions** bump of any
  size (a workflow-token merge of a PR that edits `.github/workflows` is refused,
  as the token cannot hold the `workflows` permission); every **major** (any ecosystem);
  every **runtime** dep (`direct:production` - dotenv/express/mime-types ship
  in the image); the **Docker base image**; and **jsdom** (test-infra the
  whole suite rides). No label, so the PR just sits.

**No repo settings and no branch protection are needed.** The workflow does not use
`gh pr merge --auto` (that only waits for CI when `main` requires checks); it does
the waiting itself. Keeping `main` unprotected also keeps the visual baseline bot
working, since its workflow-token PRs never run CI normally.

**Consequences to know.**
- A merge made with the workflow token starts no push workflows, so `main`'s edge
  image and the visual baseline refresh do not run for an auto-merged bump until
  the next human merge. Releases are unaffected (they run on tags).
- If CI finishes before the label lands, re-run CI to fire the merge check again.
- The `merge` job runs with a write token on the base repo, so it never checks out
  or runs PR code; it only reads metadata through the API.

Reverting the auto-merge: delete `.github/workflows/dependabot-auto-merge.yml` -
pure config, no data (the `automerge-ok` label can be deleted too).

## Notes

- The version tag drives the image version; `package.json` is kept in sync by
  step 3 for humans and tooling (it isn't read by the build).
- Only tags matching `v*.*.*` trigger a release build.
