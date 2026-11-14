# Lane publication: privacy before push, full gate before merge

Trace captured from `565b6c338` on 2026-11-14, before implementation.
This follows the 2026-11-13 goal of making the harness faster without losing
quality, and the repository's rule that pushes scan privacy while merges run
the full gate.

## Acceptance step 1: existing path and policy owner

1. `src/lib/pipelines/git.ts:2398` selects preparation only when the target
   checkout has `scripts/local-gate.ts` and declares `publicationPrepare: 1`.
   `src/lib/git/publicationCheckReceipt.ts:10` reads that bounded regular-file
   declaration without executing unknown arguments. Otherwise the publisher
   makes its ordinary native gated push. Other projects own their hook policy.
2. `src/lib/pipelines/git.ts:2406` binds operation, epoch, ownership fence,
   accepted head, destination ref and observed remote head. Line 2415 executes
   `bun scripts/local-gate.ts pre-push --publication-prepare` before transport.
   Lines 2424 and 2425 validate the receipt and re-read the accepted head.
3. At the captured base, `scripts/local-gate.ts` passes `publication: true`
   for preparation, transport and the admitted custody child. Its planner at
   lines 81–86 returned after privacy for ordinary pre-pushes; every custody
   publication selected the full plan, regardless of destination. Commit
   `01e4e271d` moved ordinary push checks to merge but retained that custody
   behavior.
4. The complete selected list at the captured base is privacy with required
   fingerprints and commit identity/message checks (lines 74–80); types for
   non-prose, non-runtime source (line 96); a frozen install for supply-chain
   inputs (lines 97–103); changed-file eslint (lines 104–106); touched tests
   (lines 107–125); scoped Linux backend and tests (lines 126–131); runtime
   verdict tests, Viewer build, MCP size budgets, Viewer runtime, runtime host
   and runtime negative controls (lines 132–141); native Codex engine checks
   per configured version and shared contracts (lines 143–148); audit retry
   tests and supply-chain audit (lines 150–153). An empty diff runs only privacy;
   prose skips types. Discovery at `scripts/local-gate.ts:206` and
   `scripts/gate-suites.json` supply scope, test membership and native versions.
5. The current `scripts/local-gate.ts` selects local or Cloud execution. Cloud
   carries the caller's `pre-merge` or `pre-push` mode in its command and receipt digest, so
   it runs the same selected plan as local execution. Tool presence
   affects media OCR and platform availability affects native checks. Pass
   receipts at line 1112 and `scripts/gate-cache.ts:60` can reuse heavy results
   only for their bound inputs; privacy is always fresh. Those are execution,
   scope and cache decisions within this repository's own gate. The publisher
   supplies custody and deadlines; it does not mandate types, lint or tests.
6. `src/lib/pipelines/git.ts:2430` invokes native Git push. `.githooks/pre-push:18`
   checks the actual pushed head and destination and line 47 enters the gate.
   At the captured base, transport reconstructs the same full plan for the
   receipt digest, consumes its receipt once (`scripts/local-gate.ts:1105`),
   then executes only fresh privacy (line 1128), rechecks inputs and deadline,
   and admits transport. Heavy execution happens during preparation or its
   admitted child, rather than being repeated in native transport.
7. `scripts/merge-pr.ts:84` checks a requested exact head; line 93 calls the
   gate; line 158 runs `local-gate.ts pre-merge` with that head. A refusal exits
   before the forge write. Line 100 merges with `--match-head-commit` so a
   changed PR head cannot be merged using an earlier verdict. Pre-merge selects
   the same full plan, including conditional runtime/platform/supply-chain
   checks and the existing input-bound cache rules. The explicit
   `LLV_SKIP_HOOKS=1` escape hatch remains existing behavior, not a default.

The exact-head merge gate covers lane publications. Every custody publication
runs privacy only during preparation and native transport, including a
publication bound to `refs/heads/main`. Publication custody, identity,
input-change and cleanup checks remain in place for every destination.

## Change and retained refusals

`scripts/local-gate.ts:82` returns after privacy for every pre-push. Preparation
binds that plan, and transport reconstructs and verifies the same plan before
running fresh privacy. Cloud execution retains the caller's gate mode in its
command and receipt digest: pre-merge selects the full plan. Publication custody
is stripped from reusable check environments by `scripts/gate-cache.ts:118`;
there is no destination exception to propagate to Cloud. No shared publisher,
receipt schema, merge command or other project's hook is changed.

The publication still uses `gateInputSnapshot` (`scripts/local-gate.ts:618`),
including head, tree, base, branch, runtime, toolchain, dependency bytes,
working inputs, environment and Git configuration. Custody remains bound at
`src/lib/git/publicationCheckReceipt.ts:34`; receipt age, permissions, size and
single consumption remain checked at lines 45 and 65. Preparation writes only
after its input recheck (`scripts/local-gate.ts:1168`). Native transport checks
the observed pushed ref, consumes the operation's receipt, compares its full
input digest, runs fresh privacy using private input copies, rechecks inputs
and deadline (`scripts/local-gate.ts:1097`), and releases its owned sandbox
(line 1172). The publisher's ownership watcher, pack margin, receipt cleanup
and remote reconciliation at `src/lib/pipelines/git.ts:2417` remain unchanged.

## Verification and measurement

The comparison artifact is `evidence/publication-gate/measurement.json`;
`evidence/publication-gate/measure.ts.txt` preserves the exact driver. It ran on
Linux with Bun 1.4.4 against the gate source identified in the artifact,
alternating before/after three times on one fixture's
captured head, base, tree, environment and dependency bytes. Each trial clears
only that fixture's pass cache. Real privacy and the real compiler run on the
tiny fixture; lint, touched tests and platform commands are fixed recorders.
The only source input varied is `scripts/local-gate.ts`, restored afterwards.
No remote is used by the comparator. Native smart HTTP transport is exercised
separately by the behavioral tests, on a local server bound to port zero.

| Trial | Before envelope (ms) | After envelope (ms) | Before privacy (ms) | After privacy (ms) | Before heavy (ms) | After heavy (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 5225.45 | 1919.48 | 113.19 | 102.86 | 1412.27 | 0.00 |
| 2 | 5402.98 | 1975.90 | 108.15 | 102.13 | 1431.87 | 0.00 |
| 3 | 5223.40 | 2112.24 | 101.14 | 139.87 | 1297.12 | 0.00 |

The envelope covers preparation and the native pre-push hook. Privacy is the
sum of its two real scanner spans; heavy is the sum of child command spans,
including the real fixture compiler. Those sums can overlap and exclude
runner setup, admission, input snapshots and cleanup. Envelope times include
those costs; the trials show that overhead can vary. Every after trial contains
exactly two privacy spans and zero heavy spans. The comparator exercises a
lane ref. Main custody publications follow the same privacy-only policy. These
data demonstrate the removed work on this fixture, not a projected production
latency reduction.

To reproduce under a fresh isolated HOME, XDG_CONFIG_HOME, XDG_CACHE_HOME,
TMPDIR and LLV_STATE_DIR, create a comparison folder beneath the stage scratch
directory.
Export `565b6c338` to its `repo/` folder and link the installed dependencies.
Save that export's `scripts/local-gate.ts` as `local-gate.before.ts` beside
`repo/`; overlay the final changed files into the export. Copy
`evidence/publication-gate/measure.ts.txt` beside `repo/` as `measure.test.ts`.
Then run `bash scripts/gate-slot.sh --record "$TMPDIR/measurement.log" bun run
test "$comparison/measure.test.ts"` with `LLV_GATE_RUNNER=off`. The exact
starting revision, captured fixture revisions, gate-source SHA-256 values,
per-step spans and recorded time live in the JSON artifact.

Focused checks run from scratch exports with fresh HOME, XDG_CONFIG_HOME,
XDG_CACHE_HOME, TMPDIR and LLV_STATE_DIR through the installed
`scripts/gate-slot.sh`. `evidence/publication-gate/checks.json` records the
revision, command, result and source hashes for each retained check. Older
checks without a verifiable revision were dropped. No project-wide typecheck,
build or directory suite runs.

The final four-file run recorded **221 pass, 1 host-scope skip and 5 fail**.
The cold native publication and real compiler-at-merge regression passed.
All five failures reproduce on pinned base `1f4a970f`: three native service
cleanup diagnostics require the host user manager, and two Cloud catalogue-404
cases return the wrong refusal result. These are retained limitations, not a
clean suite pass. The comparator passed one test with 18 assertions. The
recorded commands, revisions, source hashes and results are in
`evidence/publication-gate/checks.json`.
