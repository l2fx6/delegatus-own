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
   lines 81–86 returned after privacy for ordinary lane pre-pushes; custody
   publications to the exact main ref selected the full plan.
   This behavior was explicitly retained in commit `01e4e271d`, which moved
   ordinary push checks to merge; the current implementation adds a custody
   exception for the exact base ref below.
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
5. `scripts/local-gate.ts` selects local or Cloud execution. Cloud carries the
   caller's `pre-merge` or `pre-push` mode in its command and receipt digest, so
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

The exact-head merge gate covers lane publications. A custody publication
bound to `refs/heads/main` also runs the full plan before transport, because
there is no protected-branch rule to enforce that gate after the push.
Publication custody, privacy, identity, input-change and cleanup checks remain
in place for both destinations.

## Change and retained refusals

`scripts/local-gate.ts:82` returns after privacy for ordinary pushes and
custody publications bound to lane refs. A custody publication bound to the
exact `refs/heads/main` ref selects the full plan during preparation; its
receipt binds that plan, and transport reconstructs and verifies the same
plan before running fresh privacy. No shared publisher, receipt schema, merge
command or other project's hook is changed.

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
Linux with Bun 1.4.4 against the final gate source, alternating before/after three times on one fixture's
captured head, base, tree, environment and dependency bytes. Each trial clears
only that fixture's pass cache. Real privacy and the real compiler run on the
tiny fixture; lint, touched tests and platform commands are fixed recorders.
The only source input varied is `scripts/local-gate.ts`, restored afterwards.
No remote is used by the comparator. Native smart HTTP transport is exercised
separately by the behavioral tests, on a local server bound to port zero.

| Trial | Before envelope (ms) | After envelope (ms) | Before privacy (ms) | After privacy (ms) | Before heavy (ms) | After heavy (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 5262.95 | 2278.94 | 123.96 | 120.54 | 1162.71 | 0 |
| 2 | 5701.66 | 2154.98 | 127.74 | 136.58 | 1327.06 | 0 |
| 3 | 11115.65 | 2040.12 | 251.40 | 111.47 | 1251.48 | 0 |

The envelope covers preparation and the native pre-push hook. Privacy is the
sum of its two real scanner spans; heavy is the sum of child command spans,
including the real fixture compiler. Those sums can overlap and exclude
runner setup, admission, input snapshots and cleanup. Envelope times include
those costs; trial 3 shows that overhead can vary. Every after trial contains
exactly two privacy spans and zero heavy spans. The comparator exercises a
lane ref; main custody publications intentionally retain the heavy plan and
are outside this timing comparison. These data demonstrate the removed work
on this fixture, not a projected production latency reduction.

To reproduce under a fresh isolated HOME, XDG_CONFIG_HOME, TMPDIR and
LLV_STATE_DIR, create a comparison folder beneath the stage scratch directory.
Export `565b6c338` to its `repo/` folder and link the installed dependencies.
Save that export's `scripts/local-gate.ts` as `local-gate.before.ts` beside
`repo/`; overlay the final changed files into the export. Copy
`evidence/publication-gate/measure.ts.txt` beside `repo/` as `measure.test.ts`.
Then run `bash scripts/gate-slot.sh --record "$TMPDIR/measurement.log" bun run
test "$comparison/measure.test.ts"` with `LLV_GATE_RUNNER=off`. The exact
starting revision, captured fixture revisions, gate-source SHA-256 values,
per-step spans and recorded time live in the JSON artifact.

Focused checks run from scratch exports, with fresh HOME, XDG_CONFIG_HOME,
TMPDIR and LLV_STATE_DIR through `scripts/gate-slot.sh`. The publication and
Cloud test files run by explicit path. The Cloud catalog-404 cases were
repeated on base `565b6c338`; both failures reproduce there. The measurement
driver also runs from a scratch export against the final source. No
project-wide typecheck, build or directory suite runs.

The three older lifecycle failures reproduced on the original base under the
same isolation: two inherited slot leases could not certify their fixtures'
separate slot directories; a host user-manager scope could not be controlled
from inside a stage signal namespace. The fixtures now acquire their own
leases, and the host-scope test retains its real host coverage outside a signal
namespace and skips inside one. Other cleanup-refusal tests remain active.
The publisher's credential-expiry control now advances during preparation
privacy, replacing the removed typecheck trigger. A missing recorder log is
an empty call list when the real scanner runs without any heavy recorders.

The final lane-ref publication run passed **43 tests, 0 failed**. Cloud checks
passed **93 tests** and retained two catalog-404 failures; both also fail on
the pinned base `565b6c338` under the same isolated runner. The new Cloud-mode
binding case passed independently. The measured comparison passed (one driver
test, 18 assertions; three before/after pairs) against the final gate source.
Its fixture selects a lane ref; an explicit main-custody test asserts that
main retains the full plan. Final source hashes and commands are in
`evidence/publication-gate/checks.json`; measurement samples and the gate hash
are in `evidence/publication-gate/measurement.json`.
