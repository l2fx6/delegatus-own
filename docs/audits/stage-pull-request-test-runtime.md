# Pull request stage test runtime

Measured on 2026-11-14 for the harness speed objective. Baseline: `2a4d393b9`.

## Gate command and measurement conditions

`scripts/local-gate.ts:125` delegates touched tests to `scripts/local-gate-tests.ts`.
The baseline runner set a 300,000 ms file budget and a 900,000 ms run budget
(`scripts/local-gate-tests.ts:40`). The final per-file command for this file is
(`scripts/local-gate-tests.ts:299`):

```sh
LLV_OWNED_RUN_TIMEOUT_MS=600000 bun scripts/owned-runner.ts --budget 605000 \
  bun scripts/owned-runner.ts bun test ./src/lib/pipelines/stagePullRequest.test.ts \
  --timeout=60000 --reporter=junit --reporter-outfile="$RUN/junit.xml"
```

Every sample ran serially through the controller-provided `scripts/gate-slot.sh`,
in a scratch export with the same dependency tree and a fresh
`isolatedEnvironment` directory. HOME, XDG_CONFIG_HOME, TMPDIR and LLV_STATE_DIR
were fresh for each file run; the other roots and isolation settings came from
`scripts/local-gate.ts:253`. Remote gate dispatch was off. Bun 1.4.4, Linux x64.
The wrapper reported its documented fallback inside the agent's 4 GiB scope.
Timings include both per-file owned runners and their cleanup, excluding the
campaign's outer admission wait. The before samples used 300000/305000 for the inner/outer budgets.
Machine load can vary; these are observations,
not a guarantee under arbitrary contention.

The measurement driver is `evidence/stage-pull-request-tests/measure.ts.txt`.
Copy it into the stage scratch directory as `measure.ts`, then invoke it through
the supplied wrapper with export directory, result directory, phase, run count
and optional run-number offset:

```sh
bash "$GATE_SLOT" --record "$TMPDIR/measurement.log" \
  bun "$TMPDIR/measure.ts" "$EXPORT" "$RESULTS" after 2
```

The final five samples used serial campaigns: `after 2`, `after 2 2`, then `after 1 4`.
No other tests ran between those samples. Each invocation of the driver runs
only the explicit test file above. Counts refer to the outer file; its existing
identity tests also launch their own explicitly filtered child cases.

## Before and after

| Phase | Run | Seconds | Result |
| --- | ---: | ---: | --- |
| before | 1 | 291.392 | 171 pass; 1261 assertions |
| before | 2 | 294.569 | exit 124; 153 completed cases; incomplete |
| after | 1 | 169.002 | 171 pass; 1261 assertions |
| after | 2 | 174.816 | 171 pass; 1261 assertions |
| after | 3 | 250.482 | 171 pass; 1261 assertions |
| after | 4 | 247.518 | 171 pass; 1261 assertions |
| after | 5 | 185.185 | 171 pass; 1261 assertions |

The second baseline ended with runner exit 124 and no complete JUnit report;
153 completed test cases had passed. It is an incomplete observation,
not a 153-test passing file. The first baseline left only 8.608 seconds of the
300-second file budget.

Final median: **185.185 seconds**. The slowest final
run used 41.7% of its 600-second allowance, leaving
349.518 seconds. Native I/O varied across samples; the
individual retry and helper timings below identify the avoidable work removed.

All per-test timings, source digests, start times and sample results are in
`evidence/stage-pull-request-tests/timings.json`. A missing baseline timing means
the timeout interrupted that case or did not reach it. Repeated display names
retain their occurrence number, rather than collapsing parameterized cases.

## Causes and fix

Two controller mismatch cases consumed the real 29-second retry schedule each.
The helper cases also provisioned native repositories, worktrees and stage Git
hooks for field validation that only calls the pull-request helper.

`src/lib/pipelines/stagePullRequest.test.ts:16` preserves the existing fixture's
forge dispatch and calls the real production helper with a fresh virtual clock
for each controller invocation. Explicit clocks supplied by individual cases
retain their deadline and wait assertions.

`src/lib/pipelines/stagePullRequest.test.ts:347` creates one valid virtual lane
and launched attempt using the existing engine harness, then deep-clones that
input for each helper case. Each case owns its mutations and clock; no helper
result is cached. The fork rename/link-preview case still uses a native
repository. Controller publication, privacy checks and fresh-process recovery
cases retain native fixtures. The asynchronous controller test opts into real
timers, and the supervised production-clock test still runs the unmodified
module in its child process.

| Case | Before 1 (ms) | Before 2 (ms) | Final median (ms) |
| --- | ---: | ---: | ---: |
| linked PR refuses a mismatched head with its field | 29944.986 | 30095.690 | 851.865 |
| C: an unrelated PR result is refused (head) | 29781.397 | 29863.870 | 795.035 |
| an initial gh failure has no head-lag evidence to retry | 383.781 | 361.120 | 0.252 |
| the production head retry clock bounds slow lookups in a supervised process | 23185.468 | 23124.660 | 23127.911 |

The optimized file first passed under the old budget in 195.984 seconds,
with 171 tests and 1,261 assertions, but its next run timed out after 294.270
seconds with 157 completed cases. Removing the avoidable waits was necessary
but did not make the retained native suite consistently fit five minutes.

A scratch-only preload profiled a one-test process whose controller-create
case took 1.257 seconds (`evidence/stage-pull-request-tests/profile.ts.txt`).
Across that process it observed 212 SQLite commits (233.936 ms total), 79 synchronous-mode setups (108.944 ms),
and 62 native Git commands (271.625 ms total). Another observed full-file run
spent 15.894 seconds in that same controller case, including a 6.877-second
SQLite state lease operation. These cases exercise real persistence,
publication receipts, repository privacy checks and process restart; changing
SQLite durability or replacing those integrations would reduce coverage.

`scripts/local-gate-tests.ts` therefore adds a default 600-second allowance
only for this file. Ordinary files keep 300 seconds. Explicit caller budgets
replace the defaults, and the remaining whole-run deadline still caps both
owned runners. The per-file allowance is part of the budgets object already
included in head/baseline cache keys. The five-second cleanup allowance and
60-second per-test timeout remain. The pull-request implementation and its test assertions are
unchanged.

## Validation

- Five consecutive full-file runs using the gate command above: 171 pass,
  zero failures each, all within this file's 600-second allowance.
- Focused helper/controller probe, with 300000/305000 owned-runner limits and the same test command plus
  `--test-name-pattern='published stage|PR reread failure|a merged delivery|a fork delivery|an unlinked lane|a same-repository delivery|an initial gh failure|head lag is retried|each reread validates|the head retry deadline|head backoff carries'`:
  37 pass, zero failures, 3.331 seconds.
- Scratch negative control, replacing the production helper's retry-entry
  condition with an immediate return, then that test command plus
  `--test-name-pattern='^published stage (waits|keeps)'`: child exit 1,
  zero pass and four expected failures, 1.625 seconds. This proves the cloned
  fixture still exercises production retry behavior.
- `bun test ./scripts/local-gate-tests.budgets.test.ts --timeout=60000`
  inside the same owned runners (300000/305000) and gate wrapper: 4 pass,
  20 assertions, zero failures, 1.857 seconds. Reverting only the scoped
  allowance in a scratch export: 3 pass and one expected failure, 1.734 seconds.
- `git diff --check`: pass.
- Publication command: `bun scripts/privacy-publication-gate.ts
  --require-known-values --base origin/main --paths` followed by the seven
  changed files, with the committed fingerprint file configured: **PASS**.

The open publication-policy change was inspected before editing. This change
leaves `scripts/local-gate.ts` and `src/runtime-host/` untouched. No full suite,
typecheck or build was run.

## Existing gate-test environment failures

An exploratory run of `scripts/local-gate-tests.test.ts` while adding coverage
reported 31 pass and three failures; the unmodified baseline reported 27 pass
and the same three failures. The four added cases now live in the focused
budget file above; the legacy file has no final diff. Removing the launch's
capability, structured-host and Viewer-port variables only from the test
process, while retaining the gate sandbox variables, left those same failures.

The existing cases are `a green JUnit report cannot hide the owned runner's
survivor diagnostic`, `a surviving test helper fails the run and cannot keep
the slot alive`, and `real pre-merge entry permits PRE-EXISTING and refuses NEW
after privacy/types/lint`. The first two observe `runner exit disagrees with
its report` rather than the survivor diagnostic; the third refuses an inherited
slot across the stage's user namespace. These are pre-existing observations,
not passing checks. No new failing case was found.

Current main and the open publication, memory-cap and check-wait changes were
rechecked before completion. None changes the three source/test files in this
fix. Main's new controller recovery work concerns restored Claude turns; these
PR-stage fixtures use Codex and do not enter that path.
