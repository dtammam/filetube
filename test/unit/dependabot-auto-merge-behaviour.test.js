'use strict';

// [UNIT] Behaviour test for the Dependabot auto-merge `merge` job. The source locks in
// ci-pipeline-locks.test.js are regexes and never run the script; this one EXTRACTS the
// merge step's bash with js-yaml and EXECUTES it under bash with a fake `gh` (and a
// `grep -P` shim when the host grep lacks -P, e.g. macOS) against fixtures. It proves the
// control flow (merge vs not), not that GitHub feeds it these payloads (that needs GitHub).

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const assert = require('node:assert');
const yaml = require('js-yaml');

const WF = yaml.load(fs.readFileSync(path.join(__dirname, '..', '..', '.github/workflows/dependabot-auto-merge.yml'), 'utf8'));
const SCRIPT = WF.jobs.merge.steps.find((s) => s.run).run;

const hasTool = (cmd, args) => spawnSync(cmd, args, { input: 'a\n' }).status === 0;
const HAVE_JQ = spawnSync('jq', ['--version']).status === 0;
const HAVE_PERL = spawnSync('perl', ['-v']).status === 0;
const HOST_GREP_P = hasTool('grep', ['-q', '-P', 'a']);

const FAKE_GH = `#!/bin/bash
if [ "$1" = "pr" ] && [ "$2" = "merge" ]; then echo "$*" >> "$FX/merges"; exit 0; fi
[ "$1" = "api" ] || { echo "unexpected gh $*" >&2; exit 9; }
shift; path=""; jq=""
while [ $# -gt 0 ]; do case "$1" in --paginate) ;; --jq) shift; jq="$1";; *) path="$1";; esac; shift; done
path="\${path%%\\?*}"
case "$path" in
  repos/R/pulls/*) f=$FX/pull.json;;
  repos/R/commits/*/pulls) f=$FX/commit-pulls.json;;
  repos/R/commits/*) f=$FX/commit.json;;
  repos/R/actions/runs/*/jobs) f=$FX/jobs.json;;
  repos/R) f=$FX/repo.json;;
  *) echo "unexpected path $path" >&2; exit 8;;
esac
if [ -n "$jq" ]; then jq -r "$jq" "$f"; else cat "$f"; fi
`;
const GREP_SHIM = `#!/bin/bash
[ "$1" = "-q" ] && [ "$2" = "-P" ] || { echo "shim: unsupported grep args $*" >&2; exit 9; }
perl -e '$p=shift; $f=0; while(<STDIN>){ $f=1 if /$p/ } exit($f?0:1)' "$3"
`;

const GREEN_JOBS = [
  ['secret-scan', 'success'], ['audit', 'success'], ['lint', 'success'],
  ['ci (22 shard 1/4)', 'success'], ['ci (22 shard 2/4)', 'success'], ['ci (22 shard 3/4)', 'success'],
  ['ci (22 shard 4/4)', 'success'], ['ci (24)', 'success'],
];

function scenario(over = {}) {
  return {
    runPrs: [{ number: 7 }],
    commitPulls: [{ number: 7 }],
    pull: { user: { login: 'dependabot[bot]' }, state: 'open', head: { sha: 'abc123' }, labels: [{ name: 'dependencies' }, { name: 'automerge-ok' }] },
    commit: { author: { login: 'dependabot[bot]' }, commit: { verification: { verified: true } } },
    jobs: GREEN_JOBS,
    repo: { allow_merge_commit: true, allow_squash_merge: true },
    headSha: 'abc123',
    ...over,
  };
}

function run(sc) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-behaviour-'));
  try {
    const fx = path.join(dir, 'fx'); const bin = path.join(dir, 'bin');
    fs.mkdirSync(fx); fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'gh'), FAKE_GH, { mode: 0o755 });
    if (!HOST_GREP_P) fs.writeFileSync(path.join(bin, 'grep'), GREP_SHIM, { mode: 0o755 });
    fs.writeFileSync(path.join(fx, 'pull.json'), JSON.stringify(sc.pull));
    fs.writeFileSync(path.join(fx, 'commit.json'), JSON.stringify(sc.commit));
    fs.writeFileSync(path.join(fx, 'commit-pulls.json'), JSON.stringify(sc.commitPulls));
    fs.writeFileSync(path.join(fx, 'jobs.json'), JSON.stringify({ jobs: sc.jobs.map(([name, conclusion]) => ({ name, conclusion })) }));
    fs.writeFileSync(path.join(fx, 'repo.json'), JSON.stringify(sc.repo));
    const script = path.join(dir, 'merge.sh');
    fs.writeFileSync(script, SCRIPT);
    const r = spawnSync('bash', [script], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, FX: fx, REPO: 'R', RUN_ID: '1', HEAD_SHA: sc.headSha, RUN_PRS: JSON.stringify(sc.runPrs), GH_TOKEN: 'x' },
    });
    const mf = path.join(fx, 'merges');
    return { rc: r.status, out: r.stdout + r.stderr, merges: fs.existsSync(mf) ? fs.readFileSync(mf, 'utf8').trim().split('\n') : [] };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const skip = !HAVE_JQ || (!HOST_GREP_P && !HAVE_PERL) ? 'needs jq (and perl when grep lacks -P)' : false;

test('merge script: a green run for a labelled dependabot PR merges with --merge and --match-head-commit', { skip }, () => {
  const r = run(scenario());
  assert.strictEqual(r.rc, 0, r.out);
  assert.deepStrictEqual(r.merges, ['pr merge 7 --merge --match-head-commit abc123 --repo R']);
});

test('merge script: falls back to --squash when merge commits are off, and refuses when neither is allowed', { skip }, () => {
  const sq = run(scenario({ repo: { allow_merge_commit: false, allow_squash_merge: true } }));
  assert.deepStrictEqual(sq.merges, ['pr merge 7 --squash --match-head-commit abc123 --repo R']);
  const none = run(scenario({ repo: { allow_merge_commit: false, allow_squash_merge: false } }));
  assert.deepStrictEqual(none.merges, []);
  assert.notStrictEqual(none.rc, 0);
});

const mutate = (jobs, name, conclusion) => jobs.map(([n, c]) => (n === name ? [n, conclusion] : [n, c]));
const NO_MERGE = {
  'a failed ci leg': { jobs: mutate(GREEN_JOBS, 'ci (24)', 'failure') },
  'a cancelled ci leg': { jobs: mutate(GREEN_JOBS, 'ci (22 shard 2/4)', 'cancelled') },
  'a skipped secret-scan': { jobs: mutate(GREEN_JOBS, 'secret-scan', 'skipped') },
  'a failed audit': { jobs: mutate(GREEN_JOBS, 'audit', 'failure') },
  'a failed lint': { jobs: mutate(GREEN_JOBS, 'lint', 'failure') },
  'a missing secret-scan job': { jobs: GREEN_JOBS.filter(([n]) => n !== 'secret-scan') },
  'a missing audit job': { jobs: GREEN_JOBS.filter(([n]) => n !== 'audit') },
  'a missing lint job': { jobs: GREEN_JOBS.filter(([n]) => n !== 'lint') },
  'no ci matrix legs': { jobs: GREEN_JOBS.filter(([n]) => !n.startsWith('ci (')) },
  'an empty job list': { jobs: [] },
  'a CI head sha that differs from the PR head': { headSha: 'zzz999' },
  'a human PR author': { pull: { ...scenario().pull, user: { login: 'dtammam' } } },
  'a closed PR': { pull: { ...scenario().pull, state: 'closed' } },
  'no automerge-ok label': { pull: { ...scenario().pull, labels: [{ name: 'dependencies' }] } },
  'a label that merely CONTAINS automerge-ok in a comma-joined name': { pull: { ...scenario().pull, labels: [{ name: 'x,automerge-ok,y' }] } },
  'an empty label list': { pull: { ...scenario().pull, labels: [] } },
  'a head commit not authored by dependabot': { commit: { author: { login: 'dtammam' }, commit: { verification: { verified: true } } } },
  'an unverified dependabot head commit': { commit: { author: { login: 'dependabot[bot]' }, commit: { verification: { verified: false } } } },
  'no PR anywhere (empty pull_requests and empty commit lookup)': { runPrs: [], commitPulls: [] },
};
for (const [label, over] of Object.entries(NO_MERGE)) {
  test(`merge script: does NOT merge on ${label}`, { skip }, () => {
    const r = run(scenario(over));
    assert.deepStrictEqual(r.merges, [], `must not merge: ${r.out}`);
    assert.strictEqual(r.rc, 0, `a skip is a clean exit: ${r.out}`);
  });
}

test('merge script: an empty workflow_run.pull_requests falls back to the commit lookup and still merges when every check passes', { skip }, () => {
  const r = run(scenario({ runPrs: [] }));
  assert.deepStrictEqual(r.merges, ['pr merge 7 --merge --match-head-commit abc123 --repo R']);
});

test('merge script: the empty-pull_requests fallback keeps every other check (a human-authored PR found by commit does not merge)', { skip }, () => {
  const r = run(scenario({ runPrs: [], pull: { ...scenario().pull, user: { login: 'dtammam' } } }));
  assert.deepStrictEqual(r.merges, []);
});
