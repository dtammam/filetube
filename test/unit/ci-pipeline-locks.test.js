'use strict';

// [UNIT] v1.148 - source locks on the CI/CD pipeline files. The workflows
// cannot EXECUTE locally (no GitHub runner, no docker on the dev box), so
// these locks are drift tripwires, not behavioral proof - the behavioral
// validation is the workflow_dispatch dry-run (docs/RELEASING.md). Honest
// scope: a lock here binds that a mechanism EXISTS and its load-bearing
// spelling; it cannot bind that GitHub interprets it as intended.
//
// Comment discipline (the repo's 5th-strike class): every YAML file is
// stripped of full-line comments ONCE at read, so a mechanism mentioned in
// comment prose can never satisfy a lock. (Inline trailing comments are
// deliberately NOT stripped - a '#' can legally appear inside YAML strings,
// and none of the locked spellings below carry trailing comments.)

const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert');
const yaml = require('js-yaml'); // declared devDependency (gate round 1, adversarial S1)

function raw(rel) {
  return fs.readFileSync(path.join(__dirname, '..', '..', rel), 'utf8');
}

function stripped(rel) {
  return raw(rel).replace(/^\s*#.*$/gm, '');
}

const PIPELINE_FILES = [
  '.github/dependabot.yml',
  '.github/workflows/ci.yml',
  '.github/workflows/docker-publish.yml',
  '.github/workflows/release-notes.yml',
  '.github/workflows/dependabot-auto-merge.yml', // v1.206: the tiered auto-merge workflow
];

test('every pipeline YAML parses (an invalid dependabot.yml = the bot silently does nothing FOREVER)', () => {
  for (const f of PIPELINE_FILES) {
    assert.doesNotThrow(() => yaml.load(raw(f)), `${f} must be valid YAML`);
  }
});

const CI = stripped('.github/workflows/ci.yml');
const PKG = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf8'));

// ---- T2: the audit gate ----------------------------------------------------

test('ci.yml carries the audit job wired to npm run audit:check (its own job, no npm ci needed)', () => {
  assert.match(CI, /^ {2}audit:$/m, 'the audit job exists');
  const jobBody = CI.slice(CI.indexOf('\n  audit:'), CI.indexOf('\n  lint:'));
  assert.match(jobBody, /npm run audit:check/, 'the job runs the gate script');
  assert.doesNotMatch(jobBody, /npm ci/, 'lockfile-only: the job must not install');
});

test('package.json audit:check points at the real script, and the script exists with its exports', () => {
  assert.equal(PKG.scripts['audit:check'], 'node scripts/audit-check.js');
  const mod = require('../../scripts/audit-check.js');
  assert.equal(typeof mod.evaluateAudit, 'function');
  assert.equal(typeof mod.validateExceptions, 'function');
});

test('the audit gate stays OUT of the local git hooks (network-dependent local gates: the v1.147 scar)', () => {
  for (const hook of ['hooks/pre-commit', 'hooks/pre-push']) {
    const body = fs.readFileSync(path.join(__dirname, '..', '..', hook), 'utf8');
    assert.doesNotMatch(body, /audit/, `${hook} must not run the audit gate`);
  }
});

// ---- T3: dependabot --------------------------------------------------------

const DEPENDABOT = stripped('.github/dependabot.yml');

test('dependabot watches exactly the three agreed ecosystems, weekly', () => {
  const ecosystems = [...DEPENDABOT.matchAll(/package-ecosystem: "([a-z-]+)"/g)].map((m) => m[1]).sort();
  assert.deepEqual(ecosystems, ['docker', 'github-actions', 'npm']);
  assert.equal((DEPENDABOT.match(/interval: "weekly"/g) || []).length, 3, 'every ecosystem is weekly');
  assert.equal((DEPENDABOT.match(/open-pull-requests-limit:/g) || []).length, 3, 'every ecosystem is PR-bounded');
});

test('npm updates group minor+patch (majors arrive individually for individual scrutiny)', () => {
  assert.match(DEPENDABOT, /applies-to: version-updates/);
  assert.match(DEPENDABOT, /update-types:\s*\n\s*- "minor"\s*\n\s*- "patch"/);
});

// ---- T4: build once, smoke, promote by identity ----------------------------

const PUBLISH = stripped('.github/workflows/docker-publish.yml');

test('docker-publish: the build step LOADS a local candidate and nothing builds-and-pushes in one breath', () => {
  assert.equal((PUBLISH.match(/docker\/build-push-action/g) || []).length, 1, 'exactly ONE action build - a second build is the rebuild sin this wave kills');
  // Gate round 1 (adversarial W1-B): a RAW `docker build` run-step would
  // also be a second build - bind its absence in the whole stripped file.
  assert.doesNotMatch(PUBLISH, /docker build /, 'no raw docker build anywhere');
  // Anchored spellings (W1-F: an inline `# load: true` comment satisfied
  // the old unanchored lock).
  assert.match(PUBLISH, /^\s*load: true\s*$/m);
  assert.match(PUBLISH, /^\s*tags: filetube-candidate:local\s*$/m);
  assert.doesNotMatch(PUBLISH, /^\s*push: true\s*$/m, 'the old build-and-push spelling is gone');
  // Gate round 1 (adversarial W1-C): a quoted `push: 'true'` (or ANY push
  // key) inside the BUILD step would ship before the smoke - the build
  // step's slice must carry no push key at all.
  const buildStep = PUBLISH.slice(PUBLISH.indexOf('Build image (load only'), PUBLISH.indexOf('Smoke-test the built image'));
  assert.doesNotMatch(buildStep, /push:/, 'the build step must not push, under any spelling');
});

test('docker-publish: the smoke asserts the MEASURED contract and blocks the push on failure', () => {
  const smoke = PUBLISH.slice(PUBLISH.indexOf('Smoke-test the built image'), PUBLISH.indexOf('Log in to Docker Hub'));
  assert.match(smoke, /docker run -d --name smoke/);
  assert.match(smoke, /curl -sL --max-time \d+[^\n]*\/login/, 'polls /login FOLLOWING redirects, time-bounded (302 -> /welcome -> 200, measured 2026-08-18)');
  assert.match(smoke, /"\$code" = "200"/);
  assert.match(smoke, /--max-time \d+[^\n]*\/api\/stats/);
  assert.match(smoke, /"\$api" = "401"/, 'the unauthenticated API contract (measured)');
  assert.match(smoke, /docker logs smoke/, 'a failed smoke dumps the container logs');
  // Gate round 1 (adversarial W1-A, the named mutant): fail() must
  // actually FAIL - deleting its exit survived every lock.
  assert.match(smoke, /exit 1/, 'the smoke failure path exits nonzero - without this a broken image pushes');
});

test('v1.392.0 (R3): the smoke asserts PID 1 = tini, node under it, the bundled yt-dlp runs, and docker stop exits 0', () => {
  const smoke = PUBLISH.slice(PUBLISH.indexOf('Smoke-test the built image'), PUBLISH.indexOf('Log in to Docker Hub'));
  assert.match(smoke, /docker exec smoke cat \/proc\/1\/comm/);
  assert.match(smoke, /"\$pid1" = "tini" \] \|\| fail/);
  assert.match(smoke, /"\$node_ppid" = "1" \] \|\| fail/);
  assert.match(smoke, /docker exec smoke yt-dlp --version/);
  assert.match(smoke, /\|\| fail "the bundled yt-dlp did not run/);
  assert.match(smoke, /docker stop -t \d+ smoke/);
  assert.match(smoke, /"\$stopped" = "0" \] \|\| fail/);
  // ORDER: every check runs before the container is removed.
  assert.ok(smoke.indexOf('"$stopped" = "0"') < smoke.lastIndexOf('docker rm -f smoke'), 'the stop check runs before the final rm');
});

test('v1.392.0 (R3): the image runs node under tini (ENTRYPOINT), never npm as PID 1, and installs tini', () => {
  const dockerfile = raw('Dockerfile').replace(/^\s*#.*$/gm, '');
  assert.match(dockerfile, /^RUN apk add --no-cache [^\n]*\btini\b/m, 'tini is installed from Alpine');
  assert.match(dockerfile, /^ENTRYPOINT \[ "\/sbin\/tini", "--" \]$/m);
  assert.match(dockerfile, /^CMD \[ "node", "server\.js" \]$/m);
  assert.doesNotMatch(dockerfile, /npm", "start/, 'npm must not be PID 1 (or the child of tini that node signals pass through)');
  assert.doesNotMatch(raw('docker-compose.yml').replace(/^\s*#.*$/gm, ''), /^\s*init:\s*true/m, 'compose init: true would double up with tini');
});

test('docker-publish: promotion is BY IDENTITY (docker tag + push of the smoked image), push-event-gated', () => {
  const promote = PUBLISH.slice(PUBLISH.indexOf('Log in to Docker Hub'));
  assert.equal((promote.match(/if: github\.event_name == 'push'/g) || []).length, 2, 'login AND promote are both push-gated (the dispatch dry-run skips them)');
  assert.match(promote, /docker tag filetube-candidate:local "\$t"/);
  assert.match(promote, /docker push "\$t"/);
  assert.match(promote, /refusing a silent no-op publish/, 'an empty tag list on a push event is an error, never a quiet skip');
});

test('docker-publish: the dry-run trigger exists and the v1.129 C6 protections survive byte-for-byte', () => {
  assert.match(PUBLISH, /^\s*workflow_dispatch:\s*$/m);
  assert.match(PUBLISH, /group: docker-publish-\$\{\{ github\.ref_type \}\}/, 'C6 concurrency lane');
  assert.match(PUBLISH, /cancel-in-progress: false/);
  assert.match(PUBLISH, /Assert tag matches package\.json version/, 'C6 tag==version refusal');
  assert.match(PUBLISH, /needs: \[qualify, secret-scan, audit\]/, 'publish blocks on qualify + secret scan + the audit gate');
});

test('docker-publish: the audit gate is MIRRORED onto the release path (QA W2 - tag pushes skip ci.yml)', () => {
  assert.match(PUBLISH, /^ {2}audit:$/m, 'docker-publish carries its own audit job, the v1.123 qualify/secret-scan mirroring pattern');
  const jobBody = PUBLISH.slice(PUBLISH.indexOf('\n  audit:'), PUBLISH.indexOf('\n  secret-scan:'));
  assert.match(jobBody, /npm run audit:check/);
  assert.doesNotMatch(jobBody, /npm ci/, 'lockfile-only here too');
});

test('ci slim R1: CI runs on pull_request only (a main push re-tested the tree the PR just tested)', () => {
  const on = yaml.load(raw('.github/workflows/ci.yml')).on;
  assert.ok(on.pull_request !== undefined, 'ci.yml still runs on pull_request');
  assert.equal(on.push, undefined, 'ci.yml must not trigger on push');
});

test('ci slim R4: the PR suite is four Node 22 shards plus one whole-suite Node 24 job, lint once', () => {
  const wf = yaml.load(raw('.github/workflows/ci.yml'));
  const legs = wf.jobs.ci.strategy.matrix.include;
  assert.deepEqual(legs.filter((l) => l['node-version'] === '22').map((l) => l.shard), [1, 2, 3, 4], 'Node 22: shards 1..4, each exactly once');
  assert.deepEqual(legs.filter((l) => l['node-version'] === '24').map((l) => l.shard), [0], 'Node 24: one whole-suite job (shard 0)');
  assert.equal(legs.length, 5);
  const test = wf.jobs.ci.steps.find((st) => st.name === 'Test');
  assert.match(test.run, /--test-shard="\$SHARD\/4"/, 'a shard runs i/4 of the files');
  assert.match(test.run, /test\/\*\/\*\.test\.js/, 'the shard glob is the whole suite glob');
  assert.match(test.run, /set -o pipefail/, 'a failing suite must not report green through tee');
  assert.match(test.run, /npm test 2>&1/, 'shard 0 is the unsharded suite');
  const names = (job) => wf.jobs[job].steps.map((st) => st.name || '');
  assert.ok(!names('ci').includes('Lint') && !names('ci').includes('UI ratchet'), 'lint does not repeat in every suite leg');
  assert.ok(names('lint').includes('Lint') && names('lint').includes('UI ratchet'), 'lint and the UI ratchet still run (once)');
  const runOf = (n) => (wf.jobs.lint.steps.find((st) => st.name === n) || {}).run;
  assert.match(runOf('Lint'), /^npm run lint$/, 'the Lint step runs the real command');
  assert.match(runOf('UI ratchet'), /^npm run lint:ui$/, 'the ratchet step runs the real command');
  assert.ok(wf.jobs.ci.steps.find((st) => st.uses && st.uses.startsWith('actions/checkout')).with['fetch-depth'] === 0, 'the ratchet test in the suite needs the merge base');
  const up = wf.jobs.ci.steps.find((st) => st.uses && st.uses.startsWith('actions/upload-artifact'));
  assert.match(up.with.name, /shard\$\{\{ matrix\.shard \}\}/, 'per-shard artifact names are distinct');
});

test('ci slim R1: publish still needs a Node 22 qualify, on the tag lane and the main (edge) lane', () => {
  const wf = yaml.load(raw('.github/workflows/docker-publish.yml'));
  assert.deepEqual(wf.jobs.qualify.strategy.matrix['node-version'], ['22'], 'qualify runs on Node 22 only (production is node:22-alpine)');
  assert.ok(wf.jobs.publish.needs.includes('qualify'), 'publish needs qualify - no image ships without it');
  assert.ok(wf.on.push.branches.includes('main') && wf.on.push.tags, 'both the edge lane and the tag lane still publish');
  assert.match(PUBLISH, /npm test 2>&1/, 'qualify runs the full suite');
});

test('docker-publish: single-arch by decision - no QEMU, no platforms key (intake decision 6)', () => {
  assert.doesNotMatch(PUBLISH, /setup-qemu/);
  assert.doesNotMatch(PUBLISH, /platforms:/);
});

// ---- T5: TIERED auto-merge (v1.206, Dean 2026-08-29 - REVERSES v1.148's
// no-auto-merge; reworked 2026-12-02 to wait for CI itself: label on pull_request,
// merge on workflow_run of CI). Binds the tier split, the CI-green + head-sha gates,
// least privilege, and that the machinery is CONTAINED to that one file.
const AUTOMERGE = stripped('.github/workflows/dependabot-auto-merge.yml');

test('auto-merge: the machinery is CONTAINED to the dependabot-auto-merge workflow (never in ci/docker-publish/release-notes/dependabot.yml)', () => {
  // The other pipeline files must carry no auto-merge - the surface stays one
  // reviewable file (comment-stripped, so a mention in prose cannot satisfy it).
  // v1.206 fix round (adversarial): the net catches the COMMAND spelling
  // `gh pr merge --auto` too, not only the hyphenated noun (the porous-net
  // class - the old regex missed the command word-order).
  const AUTOMERGE_NET = /auto-?merge|merge\s+--auto|enablePullRequestAutoMerge/i;
  for (const f of ['.github/dependabot.yml', '.github/workflows/ci.yml', '.github/workflows/docker-publish.yml', '.github/workflows/release-notes.yml']) {
    assert.doesNotMatch(stripped(f), AUTOMERGE_NET, `${f} must carry no auto-merge machinery`);
  }
  assert.match(AUTOMERGE, AUTOMERGE_NET, 'the auto-merge workflow is where it lives');
});

const AUTOMERGE_DOC = yaml.load(raw('.github/workflows/dependabot-auto-merge.yml'));

test('auto-merge: label job runs on every event of a dependabot-authored PR, ADDS only for a dependabot actor, and REMOVES otherwise', () => {
  assert.match(AUTOMERGE, /if:\s*github\.event_name == 'pull_request' && github\.event\.pull_request\.user\.login == 'dependabot\[bot\]'/, 'label job gated to dependabot-authored PRs');
  const lab = AUTOMERGE_DOC.jobs.label.steps;
  assert.strictEqual(lab.find((x) => x.id === 'meta').if, "github.actor == 'dependabot[bot]'", 'metadata only for a dependabot actor');
  assert.match(lab.find((x) => x.id === 'label').if, /github\.actor == 'dependabot\[bot\]'/, 'the label is added only when the actor is dependabot too');
  const rm = lab.find((x) => /--remove-label automerge-ok/.test(x.run || ''));
  assert.ok(rm, 'a step removes the label');
  assert.match(rm.if, /steps\.label\.outcome != 'success'/, 'removal runs whenever the label step did not add it');
  assert.match(rm.run, /--remove-label automerge-ok \|\|/, 'a not-present label is tolerated');
  assert.match(AUTOMERGE, /uses:\s*dependabot\/fetch-metadata@/, 'reads the PR metadata');
  assert.match(AUTOMERGE, /--add-label automerge-ok/, 'the AUTO tier is marked with the automerge-ok label');
  assert.doesNotMatch(AUTOMERGE, /--auto\b/, 'no GitHub auto-merge: it only waits for CI when main is branch-protected, and it is not');
  assert.doesNotMatch(AUTOMERGE, /enablePullRequestAutoMerge/, 'no GraphQL auto-merge either');
});

test('auto-merge: the AUTO tier is npm DEV minor/patch only; majors, runtime deps, docker, jsdom and ALL github-actions bumps are excluded (Dean tiers)', () => {
  // The load-bearing gates in the label step's `if:` condition. Removing any one widens the
  // auto lane past Dean's tiering. BOTH arms gate POSITIVELY on minor/patch (an unknown
  // update-type fails CLOSED); no `!= major` gate survives.
  assert.doesNotMatch(AUTOMERGE, /!=\s*'version-update:semver-major'/, 'no negative != major gate (fail-open removed)');
  assert.strictEqual((AUTOMERGE.match(/version-update:semver-minor/g) || []).length, 1, 'the one (npm) arm positively requires minor');
  assert.strictEqual((AUTOMERGE.match(/version-update:semver-patch/g) || []).length, 1, 'the one (npm) arm positively requires patch');
  assert.match(AUTOMERGE, /package-ecosystem == 'npm_and_yarn'/, 'npm is the only ecosystem in the tier');
  assert.doesNotMatch(AUTOMERGE, /github_actions/, 'a github-actions update can never get the label (a workflow-token merge of a workflows edit is refused)');
  assert.match(AUTOMERGE, /dependency-type == 'direct:development'/, 'npm arm: DEV deps only (runtime = production = manual)');
  assert.match(AUTOMERGE, /!contains\(steps\.meta\.outputs\.dependency-names, 'jsdom'\)/, 'npm arm: never jsdom');
  const cond = AUTOMERGE_DOC.jobs.label.steps.find((x) => x.id === 'label').if;
  assert.ok(cond.length > 100, 'the tier condition was located');
  assert.doesNotMatch(cond, /package-ecosystem == 'docker'/, 'the Docker ecosystem is never auto-merged');
});

test('auto-merge: the merge job fires on workflow_run of CI completed, only for a successful pull_request run', () => {
  assert.deepStrictEqual(AUTOMERGE_DOC.on.workflow_run, { workflows: ['CI'], types: ['completed'] }, 'workflow_run on the CI workflow, completed');
  const m = AUTOMERGE_DOC.jobs.merge;
  assert.match(m.if, /github\.event_name == 'workflow_run'/);
  assert.match(m.if, /workflow_run\.conclusion == 'success'/, 'pre-filter: a successful CI conclusion');
  assert.match(m.if, /workflow_run\.event == 'pull_request'/, 'pre-filter: a pull_request run');
});

test('auto-merge: the merge job is label-gated, dependabot-only, open-only, and head-sha matched (--match-head-commit)', () => {
  const step = AUTOMERGE_DOC.jobs.merge.steps.map((x) => x.run || '').join('\n');
  assert.match(step, /dependabot\[bot\]/, 'author re-checked through the API');
  assert.match(step, /automerge-ok/, 'label-gated');
  assert.match(step, /"\$state" = "open"/, 'open PRs only');
  assert.match(step, /"\$head" = "\$HEAD_SHA"/, 'the CI run head_sha must equal the PR current head');
  assert.match(step, /--match-head-commit "\$head"/, 'the merge itself is pinned to that sha');
  assert.match(step, /gh pr merge "\$pr" "\$style"/, 'merges with the repo-appropriate style');
  assert.match(step, /commits\/\$head"/, 'the head commit is looked up');
  assert.match(step, /"\$c_author" != "dependabot\[bot\]"/, 'head commit author must be dependabot');
  assert.match(step, /"\$c_verified" != "true"/, 'head commit signature must be verified');
  assert.match(step, /commits\/\$HEAD_SHA\/pulls/, 'empty pull_requests falls back to the commit lookup');
  assert.match(step, /allow_merge_commit/, 'merge style read from the repo at run time');
  assert.match(step, /allow_squash_merge/, 'squash is the fallback');
});

test('auto-merge: green means every CI job succeeded (job list via the API) and the required jobs exist', () => {
  const step = AUTOMERGE_DOC.jobs.merge.steps.map((x) => x.run || '').join('\n');
  assert.match(step, /actions\/runs\/\$RUN_ID\/jobs/, 'reads the run jobs, not just the workflow conclusion');
  assert.match(step, /\$2 != "success"/, 'any non-success (failure, cancelled, skipped) is not green');
  assert.match(step, /for need in secret-scan audit lint/, 'secret-scan, audit and lint must be present');
  assert.match(step, /\^ci \\\(/, 'the ci matrix legs must be present');
  assert.doesNotMatch(step, /visual/, 'visual is a report, never a gate');
});

test('auto-merge: least privilege, and the workflow_run job NEVER checks out or runs PR code', () => {
  assert.deepStrictEqual(AUTOMERGE_DOC.permissions, {}, 'top-level permissions are empty');
  assert.deepStrictEqual(AUTOMERGE_DOC.jobs.label.permissions, { contents: 'read', 'pull-requests': 'write' });
  assert.deepStrictEqual(AUTOMERGE_DOC.jobs.merge.permissions, { contents: 'write', 'pull-requests': 'write', actions: 'read' });
  const m = AUTOMERGE_DOC.jobs.merge;
  for (const st of m.steps) {
    assert.ok(!(st.uses || '').startsWith('actions/checkout'), 'no checkout in the workflow_run job');
    assert.ok(!st.uses, 'the merge job runs no third-party/PR action, only the API through gh');
  }
  assert.doesNotMatch(JSON.stringify(m.steps), /npm |node |ref:\s*\$\{\{\s*github\.event\.workflow_run\.head/, 'no PR code is run');
  // Event values reach the script through env, never interpolated into it.
  assert.doesNotMatch(m.steps.map((x) => x.run || '').join('\n'), /\$\{\{/, 'no expression interpolation inside the run script');
});

test('auto-merge: the npm group is DEV-ONLY so a grouped PR can never carry a runtime dep past the direct:development gate', () => {
  assert.match(DEPENDABOT, /npm-minor-patch:\s+applies-to: version-updates\s+dependency-type: "development"/,
    'the npm-minor-patch group restricts to dependency-type development');
});
