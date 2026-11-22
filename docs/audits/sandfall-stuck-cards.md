# Sand-fall completion diagnosis

Investigation of main `8e3361005`, 22 November 2026. No live state was
changed. A SQLite connection opened with `mode=ro` used SQLite's backup API
to create a scratch database. Replays set HOME, XDG_CONFIG_HOME, TMPDIR and
LLV_STATE_DIR to scratch directories and unset LLV_STATE_OWNER.
File lines in the findings below refer to that baseline revision.

## Findings before changes

The premise that the PR identities disappeared is incorrect. The copied
records still name #39, #40, #42, #43, #47 and #51 in `delivery.target.pr`
and stage provenance. Main's actual resolver returns these links. The
`workLinks` property stores **manual** associations only
(`src/lib/forge/workLinks.ts:5`, `src/lib/forge/resolve.ts:75`). Derived
delivery/provenance links are deliberately not persisted there
(`src/lib/forge/workLinks.ts:313`). Both retained SQLite backups inspected
(the earliest, 22 November 11:52 UTC, and 20:25 UTC) also have no manual
links for this project. There is no evidence of a destructive link write or
pruning, and the available backups do not establish whether a manual link
ever existed before that window. No lost links should be fabricated.

The completion blockers are **other attached internal lanes**, rather than
the merged delivery lanes. Baseline replay:

| Task | Basis | Column | Outstanding lanes |
| --- | --- | --- | --- |
| SND-3 | unfinished | ready | b18cc5c1, 113d6498, 3fe951d8 |
| SND-4 | unfinished | ready | b18cc5c1, 113d6498, eeaffc48 |
| SND-7 | unfinished | assigned | 7dd42e41, 6f061f65, e3c972fe |
| SND-8 | unfinished | assigned | 7dd42e41, c8633bcb |
| SND-12 | unfinished | ready | b04fcfe0 |
| SND-13 | unfinished | assigned | a18f97a5, 3cde9060 |
| SND-18 | unfinished | assigned | 08d22baf |

`laneNeedsNoPr` only recognizes unchanged heads, read-only work, a read-only
output based on the original base, or published prototypes
(`src/lib/pipelines/taskFinish.ts:98`). These historical report lanes have
writable report-generation stages, changed commits, and no outputBaseHead.
Git inspection confirms the report blockers change only `reports/` files.
Publication being `internal` is correctly insufficient: other internal lanes
also change game code. Report delivery summaries describe verified copies,
but prose is not a machine-verifiable delivery receipt.

The pure completion rule additionally has no automatic transition from an
unfinished report-only task to no-code Done (`src/lib/pipelines/taskFinish.ts:246`).
It can label an already-done no-code task but otherwise returns Inbox.

Mixed code/report lanes require a separate decision: the clean merged PRs
intentionally excluded reports, and sometimes excluded unapproved code.
For example, #40's recorded selection excludes the tray-label changes in
the older internal work. Whole-tree replay must continue to fail there.
The #83 fallback requires an attributed manual selection plus a particular
summary author, finish marker and base ancestry
(`src/lib/pipelines/approvedContinuation.ts:64`,
`src/lib/forge/taskLanding.ts:315`). These records do not satisfy it.
Simply copying a PR number, ignoring report files in every code comparison,
or treating all internal lanes as no-code would erase approval boundaries.
SND-18 is the control: its explicit manual selection remains outstanding.

## Shared write and read boundaries

Pipeline producers are creation, stage settlement, merge observation,
continuation observation and archival. Task producers are creation, patch,
seat synchronization, finish reconciliation and explicit recovery. Stores
clone and normalize rows; archive rows and compact MCP completion projections
must retain evidence. The board, task commands, task lists and finish sweep
consume the same pure completion functions. New evidence defaults to absent;
changing its head, base, approval, selection or project must invalidate it.
No runtime-host change is in scope.

## Additional blockers established by replay

SND-7 and SND-8 each retain one unanswered historical report-feedback form.
That independently holds their column in Assigned, even after their code
obligations verify. SND-13 also has a later operator status timestamp. The
current explicit recovery therefore records its own approval time and the
two exact retired feedback-form identities. It preserves the original
forms and operator timestamps; a new question or later operator decision
continues to hold completion (`src/lib/pipelines/taskFinish.ts:228`).

Three publication approvals predate the structured reviewer-role convention.
Lanes 9e505c2a and e858360e have passed read-only verifier attempts at their
exact delivery heads. Lane 2796fb1d has a retained independent integration
review, completed 17 November at 21:45 UTC, at its final head 368c71a6;
its in-lane review covers the earlier preparation head. These were inspected
individually. Recovery pins those exact heads and rejects subsequently failed
review/verifier attempts; it does not globally reinterpret merger summaries
as approvals (`scripts/repair-sandfall-completion.ts:46`).

## Fix and recovery boundary

The server observes the **entire** base-to-head Git diff before classifying
a lane as report-only. Only changes inside `reports/` qualify. A receipt binds
the base, head, repository and review/ownership fence. Each changed report or
index HTML page must be a regular delivered file matching its reviewed Git
blob before that report can automatically finish its task. Missing, altered,
partially delivered and symlinked pages do not finish it. Git commands pin the
trusted repository's Git directory, disable hooks and fsmonitor, and leave
the source index, refs and object store unchanged. An incomplete latest report
delivery also holds a task with merged code, and the bounded observer retries
its missing pages
(`src/lib/forge/taskLanding.ts:24`, `src/lib/pipelines/reportDelivery.ts:31`).

Mixed code/report recovery is an **explicit operator selection**, distinct
from automatic containment. It records original/delivery fences and an
operator-attributed PR link, while retaining ordinary #83 selection behavior.
Each selected delivery must have a verified landing. Plain agent links and
foreign seat attributions remain insufficient. Changed source heads,
delivery heads, approval records or link attribution invalidate the receipt.
Public task patch cannot submit either recovery or report evidence
(`src/lib/tasks/commands.ts:602`). The SQL completion projection retains report
evidence; the task store retains recovery evidence, including across a fresh
process. The finish sweep reads task-specific selection authority, too.

`scripts/repair-sandfall-completion.ts` is the bounded one-time repair. It
names only the six requested tasks and five recorded PRs, pins source and
delivery heads, and independently reads each PR's current forge state, head,
base and merge commit before writing. It creates **new approved selections**;
it does not claim to restore lost manual links. Unapproved tray-label work
excluded by #40 remains excluded. SND-18 is never selected or repaired.

The default copy mode requires an explicit state directory beneath TMPDIR and
a `copied-state.json` backup marker. After an update, an explicit
`--apply-approved-maintenance` invocation can apply the same pinned repair to
an explicit initialized state directory. Neither mode claims an owner token.
Only copy directories were used in this investigation, including testing the
maintenance invocation on the already-repaired copy. There was no deployment
or live maintenance application.

## Reproduction and results

1. Open the source SQLite database read-only, use its backup API, and retain
   the backup hash. Do not copy an open database file without its WAL.
2. Create a second backup for mutation. Set HOME, XDG_CONFIG_HOME, TMPDIR and
   LLV_STATE_DIR inside scratch; unset LLV_STATE_OWNER. Add the backup marker.
   Export the implementation to scratch, reuse its matching dependencies,
   clone the trusted project Git objects into scratch, and copy delivered
   reports there. Remap repository/worktree paths and existing receipt paths
   consistently before evaluating either side. The original backup stays intact.
3. Run `bun scripts/repair-sandfall-completion.ts --apply-to-copy` through
   `scripts/gate-slot.sh`. The script refuses a missing task, changed head,
   unexpected hold or new question, ambiguous delivery, or unproved forge result.
4. Restart and repeat against that same copy. Compare collection, row key,
   raw JSON and row revision for the entire `state_rows` table.

The final replay is in `evidence/task-integration/sandfall-dry-run.json`, with
the backup hash, implementation-file hashes, forge identities, before/after
columns, refusal checks and mutation counts. SND-3/4 finish as no-code;
SND-7/8/12/13 finish as merged. SND-18 stays unfinished in Assigned, pending
selection. Its raw stored task row is byte-identical. Of 4,050 compared rows,
only six task rows and twelve attached pipeline rows changed; other rows did
not change. The twelve pipeline writes are seven report receipts and five
selected-continuation receipts. The second fresh-process run changes no row
JSON or revision. OPEN, CLOSED and unreadable forge results were each replayed
and refused without changing rows.

All checks used the gate wrapper and isolated state. The four focused files
pass in separate Bun processes (83 tests); `bun scripts/gate-types.ts` passes.
The API suite also passes on the repository's actual SQLite 3.39.4 fixture
(17 tests). Changed-file ESLint has zero errors and one existing unused-import
warning. A combined four-file process has an existing fixture-state conflict
in the production finish-store test: the same assertion fails on the baseline
and head with an unavailable fixture database. Separate baseline and head
processes pass that file. Compatibility tests use a separate empty database;
an intermediate attempt that reused the copied-data test root was discarded
and the recovery evidence regenerated from the intact backup. No whole runtime
suite or build was run.
