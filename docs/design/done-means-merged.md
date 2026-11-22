The operator, 2026-11-18, relayed by the project orchestrator (originating requirement, verbatim):

> i dont understand why tasks which is in progress of merging are in done section. done SECTION ONLY FOR MERGED TASKS. OTHERWISE IT SHOULD BE IN READY TO MERGE. IF TASK IS IN PROGRESS OF MERGING, IT SHOULD BE IN READY TO MERGE COLUMN AND THIS STATE SHOULD BE REPRESENTED TO DISTINGUISH TASKS. CREATE ticket in delegatus board

# Done means merged: build brief

Design date: 2026-11-18. Basis: `000c59529f0288f796d10eb3bdaa9bb573540e35`.
The subsequent go-ahead was “do dlg50”, on 2026-11-18. This brief specifies
the implementation; it does not implement it or change live tasks.

## 1. Decisions

Build the correction. For code delivery, completing a lane establishes
implementation completion, not integration into the base branch. Automatic
Done needs verified landing evidence for the approved change. The merge setting
controls permission to merge, never the definition of Done.

Keep `TaskStatus = inbox | assigned | blocked | done`. **Ready To Merge and
its Merging substates are derived**, shared by the server and board. Storing
another ready/merging enum would duplicate pipeline, worker and merge records
and require keeping it current across crashes, retries and separate merger
lanes. Persist facts that cannot be reconstructed after checkout deletion:
verified landing receipts. Use the existing task migration mechanism for the
narrow correction of old automatic Done writes; no new task status column or
database schema is needed.

Preserve report-only/no-change/prototype completion, explicit operator Done,
operator reopening and moving cards, pipeline phase names, and finite review
gates. An operator override is not evidence of a merge. No operator decision
is outstanding: the pinned specification explicitly keeps no-code policy.

## 2. Evidence and the earlier answer

Read the current files below, PR #42's body and file list with `gh pr view 42`,
and its committed design with `git show 3c0ce18c:docs/design/board-columns.md`
and `git show 3c0ce18c:docs/design/merge-policy-and-task-finishing.md`.
PR #42 merged at **2026-11-12T21:17:08Z**, commit `3c0ce18c`.
It made a finishes-task lane with a PR wait for that PR to merge, regardless
of the setting. It deliberately retained no-PR completion when the setting
is off. Its design §3.2 also explicitly lets an agent's Done write win before
Ready projection. Both limitations are in this task's scope.

Earlier-answer searches used project-scoped `finishesTask Ready Merge` and
`merging done internal`, then unscoped `DLG-7 Done`; opened the earlier fix
conversation and the current seat's originating relay/go-ahead records.
Memory searches for `done merged task PR` and `finishesTask` found no relevant
entries. The earlier fix's review found two pitfalls still relevant here:
multiple unresolved PR links must not count as “no PR”, and an agent write
must not erase the operator's last decision. `operatorStatusAt` was introduced
to solve the latter. These records corroborate the committed design, not
replace current code inspection.

### Current path

| Surface | Source at the design basis | Present behaviour and consequence |
| --- | --- | --- |
| Lane completion | `src/lib/pipelines/engine.ts`, terminal advancement and `nudgeAutoMerge`; `src/lib/forge/autoMerge.ts:1944` | Settlement completes the lane and schedules merge/finish work. A passing stage report alone precedes settlement. |
| Finish intent | `src/lib/pipelines/taskFinish.ts:21`; `src/components/pipelines/finishesTask.ts:22` | `finishesTaskIds` must also belong to `taskIds`. The menu sets intent with `link-task`; it does not verify integration. |
| Finish eligibility | `src/lib/forge/autoMerge.ts:1725-1779` | `laneFinishedForTasks` requires `completed`, then accepts `merge.state=merged` or the resolved PR's cached merged state. With no PR and setting off it accepts absence of PR links; setting on uses `laneNeedsNoPr`. This is the internal-code-lane defect. |
| No-code exemptions | `autoMerge.ts:1725-1757` | Exact base/head equality, read-only output attempts, a settled read-only output proving no writer commits, or a published terminal prototype. Read-only controller commits are intentionally exempt. Internal publication by itself is not a no-code exemption. |
| Durable task write | `autoMerge.ts:1799-1863` | Waits for other started lanes, calls `finishBoardTask`/`patchTask(status:done)`, then writes `taskFinishes` as `moved` or `already-done`. Task-first/receipt-second is crash tolerant. Today the task write has no named status actor. The receipt says a move happened, not that a merge happened. |
| Lane finish row/menu | `taskFinish.ts:33`; `finishesTask.ts:25` | Any `taskFinishes` entry reads “finished” and hides the toggle, even when it records the obsolete no-PR rule. Reclassification must repair this presentation too. |
| Read-derived Done | `src/lib/attention/finishedWork.ts:61`; `src/fork/board/forgePorts.ts:16` | Assigned/inbox tasks with terminal lanes may derive Done if any lane merged and no resolved open PR remains. It does not correct stored Done, and an unmerged internal lane can be overlooked beside a merged sibling. |
| Server board response | `src/app/api/files/response.ts:972-976` | Calls `finishedWorkIndex` and `withDerivedDoneAt`. The latter can use lane end as a fallback time. A lane-end time must not become a claimed Git merge time. |
| Card and partitions | `src/components/kanban/kanbanModel.ts:653,1020,1047`; `src/fork/board/boardColumns.ts:119-172` | Motion can correctly say working while the card remains Done. Stored/optimistic Done wins first. Ready requires no running lane/worker, no hold or decision, and the newest completed lane to have an open PR or awaiting merge record. `refreshing` is explicitly excluded. Thus a separate active merger and an internal completed lane both miss Ready. |
| Automatic merge lifecycle | `src/lib/pipelines/types.ts:1374-1455`; `autoMerge.ts:982,1115,1702` | Existing states are refreshing, queued, checking, waiting-checks, updating, merging, merged, blocked, cancelled. Success is recorded after observing `MERGED`, not merely after issuing the command. Records carry reviewed head/chain, actual head, merge commit and time. External/batch reconciliation also exists. |
| Existing card wording | `src/components/pipelines/pipelineBlockModel.ts:372`; `src/components/kanban/cardState.ts:68,128` | Queued/checking/waiting-checks become waiting; refreshing/updating become updating; merging becomes merging; blocked becomes stopped. Generic card motion can supersede this with “Working”. Keep phase labels; give task integration its own explicit projection. |
| Task writes | `src/lib/tasks/commands.ts:683,805`; `src/lib/mcp/bindings.ts:2380-2442` | `update_task status` accepts only the four stored statuses. MCP writes are agent-attributed (`pauseResumeActorOf`); ordinary task PATCH is operator-attributed. Neither currently requires code landing evidence for Done. |
| Other task reads | `src/lib/mcp/bindings.ts:6406-6523`; `src/app/api/tasks/route.ts:46-70`; `src/lib/mcp/boardSelection.ts` | MCP list/get and REST task list use stored statuses. Indexed MCP selection filters before serializing a page. A client-only correction, or projecting after pagination, cannot make status filters/openOnly agree. |
| Retention | `src/lib/pipelines/store.ts:2371`; `src/lib/tasks/completion.ts` | Unfinished marked lanes stay hot; already-finished marked lanes can archive. Task Done controls retention and admission snapshots. Repair must find archived receipts and clear obsolete completion metadata without changing membership. |

### Time-bounded reproduction, not a claim about today's live columns

Read-only MCP task/lane observations during this design, around
2026-11-18T21:07–21:09Z, confirmed internal completed implementation lanes
with no PR links and `taskFinishes.outcome=moved`. Separate merge-preparation
lanes contain roles `merger → reviewer → builder → merger`, have completed,
and their resolved PRs were still cached open at 21:04:50Z. A task lane also
started from another implementation lane's branch rather than the integration
branch: merging into that intermediate branch cannot finish the task.

The two reported cards now carry **later operator-attributed Done writes**
at 21:06:22Z and 21:07:31Z. Those records must be preserved by the repair,
whatever caused them; the stored actor is the available authority record.
Do not hard-code these tasks or use their present columns as the regression
fixture. Recreate the earlier automatic-move sequence with invented records.
No live mutation, fetch, merge, test or render was performed.

## 3. One completion rule, separate from permission and motion

Extend the pure rules in `src/lib/pipelines/taskFinish.ts` rather than importing
the I/O-heavy merge runner into the board. Give it immutable, pre-indexed facts:
linked lanes (including relevant archived owners), current worker lifecycle,
resolved PR identities and persisted verification results. It returns task
status/column, a completion basis, outstanding code deliveries, and an optional
merge presentation. The same facts decide automatic finishing and visible Done.
The runner is the owner of new observations; reads consume them without Git or
forge calls.

Classify outcomes before evaluating landing:

1. A completed lane with no PR or unresolved PR links, satisfying today's
   `laneNeedsNoPr`, is a no-code outcome. A read-only lane that actually carries
   a PR keeps today's PR-first completion rule; do not let this exemption
   bypass its outstanding PR.
   Move that predicate into the shared rules, preserving its exact evidence
   requirements. A missing role, missing SHA, symbolic base, empty attempts
   without exact base/head equality, `publication:internal`, or “report” in a
   title proves nothing. Mixed writer/read-only attempts use the existing
   settled `outputBaseHead` rule, not just the last stage's role.
2. A completed code delivery without landing proof is implementation complete
   and remains outstanding, with or without a PR, with the setting on or off.
3. A code delivery is integrated only when its approved revision has a valid
   PR or Git landing receipt (§4). Reopened/review-changed heads invalidate the
   receipt for current completion. Hidden lanes' actual code obligations do
   not disappear; closed/discarded work is not an approved delivery.

`finishesTaskIds` continues to mean “this lane delivers the whole task”, not
“merge permission”. The durable finish sweep still needs that mark, waits for
other started lanes, writes the task first, then the receipt once. It must not
skip an outstanding code delivery merely because a different task lane merged.
For unmarked tasks, preserve existing merged-on-read support, but require
terminal relevant lanes, no outstanding code deliveries, and a verified delivery
on the task. Draft-only lanes do not hold completion. Administrative or report
lanes are not additional code obligations.

After implementation completion, merger-only activity belongs to Ready even
while it runs. New implementation work reopens In Progress until it completes.
Keep the existing “operator reopened after finishing stays open” fence: old
finish receipts must not automatically close a later operator status decision.
Manual Done and report-only Done have explicit completion bases, never
`merged:true` or invented commit/time fields.

## 4. Where merged-ness is established

### With a PR

Use the existing `autoMerge.ts` observer, including merges performed outside
the runner. Preserve its actual dispatch/readback, approved-head chain, and
`readBatchLanding` verification in `src/lib/forge/batchLanding.ts`. A queued
operation, a successful merger stage, a closed PR, or a command's exit code
alone is not a merge receipt. An uncertain dispatch remains unverified until
readback. Do not repeat the write to obtain evidence.

The coarse cached `state=merged` can trigger reconciliation, but cannot by
itself certify the task's approved change: `CachedPullRequest` currently has
head and time but no merge commit or target base. Reconcile that lane through
the existing bounded PR read and persist verified evidence before deriving
Done. Check repository, PR identity, approved head (or existing admitted update
chain), intended integration base, and observed merged result. Preserve valid
existing `Pipeline.merge` receipts when their bound head/target matches; enrich
incomplete legacy evidence asynchronously. Do not rewrite all forge cache rows
or add network reads to list/get/board projections.

For a PR that lands into an intermediate feature branch, landing is evidence
for that branch only. Task Done waits for the verified integration target.
For batch merges, keep the existing authenticated receipt, ancestry and full
patch-presence checks; a title mentioning a PR is not sufficient proof.

### Without a PR

There is **no current no-PR merge verifier** in the finish path. Add a narrow
observer beside it, for completed code deliveries awaiting integration. Store
one optional `Pipeline.taskLanding` receipt, bound to repository identity,
approved head, integration base branch, observed base tip, landing commit and
`verifiedAt`; identify its source as Git. Absence is unverified, never merged.
Keep this independent of `PipelineMerge`, whose repository/PR/queue fields
describe the automatic forge runner. Do not fabricate a PR number or set its
state to merged for a Git-only landing.

Resolve the integration target from the owning lane's recorded repository and
base. If its `baseBranch` exactly names another linked lane's branch, follow
that recorded relationship to the outer integration base. Normalize only the
`refs/heads/` spelling; do not guess from `pipeline/` prefixes, current checkout
branch or a hard-coded `main`. Use indexed linked/archived owners, detect cycles,
and leave missing/conflicting target evidence unverified. The observed example
uses `develop`, including a nested lane that first targets its parent lane.
Separate unrelated repository/base deliveries remain separate obligations.

Verify asynchronously in a scratch object repository, never by checking out,
resetting or changing the operator's repo/worktree. For a remote-backed
repository, read/fetch the recorded authoritative base ref; a stale local
tracking ref or the agent's local integration commit is insufficient. For a
local-only repository, read its explicitly resolved base ref with read-only Git
operations, copying objects to scratch for any object-writing verification.
Disable replacement objects. Require the actual landing commit to be reachable
from the pinned base tip and to contain the exact approved head through its
merged ancestry. An ordinary merge commit supplies its real parent/ancestry
proof. A fast-forward can use the approved commit itself as the landed commit;
describe it as a fast-forward, not as a manufactured merge commit.

For a rewritten/squashed change, original-head ancestry alone cannot establish
equivalence. Reuse/factor the full tree replay and reverse-patch verification
already used by `batchLanding.ts`, bound to the proposed actual landing SHA
and original approved head. The current helper accepts a single-parent landing
commit; keep that restriction for rewritten commits and handle ordinary merge
commits through the ancestry path above. Run object-writing replay in scratch
rather than retaining the helper's current repository object writes. Never
substitute a text search, patch-id alone,
or “some PR on this task merged”. A changed conflict resolution needs its
existing independent review/accepted head before verification. A failure to
prove equivalence stays Ready and names “merge not verified”.

Provide `pipeline_action: verify-task-merge` for a no-PR merger to supply an
actual landing commit as a **hint**. It neither merges nor accepts arbitrary
receipt JSON: server resolution chooses the repository/base/approved head,
performs the checks above, and only the observer writes the receipt. Discover
ordinary ancestry landings in the existing completion observation cycle too,
so a user who merged normally need not call a new command. PR reconciliation
can supply candidate commits for source internal lanes on the same task, but
each source revision must be verified separately. An open publication PR never
certifies those internal lanes. This supports separate preparation lanes
without a durable new task workflow or guessing success from their reports.

Reread the base tip and the lane's bound head/target before committing a
receipt; a race retries observation, not a merge. Use the existing async merge
scheduler, bounded work and deadlines, with no Git/forge work under task or
pipeline locks. Label observation `tasks.verify-landing`. Coalesce by
repository/base/head, retain at most one pending observation per lane, cap
concurrency with the existing merge reader budget, and evict completed/departed
entries. Deleted checkouts retain their durable receipts; unavailable objects,
refs or permissions leave a visible verification wait. This brief claims no
performance gain; add a bounded-work test, not a benchmark claim.

## 5. Derived placement and Merging substates

The shared projection replaces the “Done first” shortcut **for code delivery
without operator authority**. Preserve optimistic operator moves, manual Done,
and the operator's later status choice (`operatorStatusAt`, with legacy
operator `statusBy` fallback). Only actual operator writes get this exception;
an agent's supplied `statusBy`, actor, receipt or derived column cannot grant it.

Establish the implementation subject from outstanding completed code deliveries,
not simply the newest completed lane. A newer merger/report lane must not hide
that subject. Select the newest outstanding delivery deterministically by
settled finish time then id; retain other delivery ids for the existing review
screen. A subject can have no PR and no automatic merge record. Closed-unmerged
and ambiguous-PR deliveries stay outstanding with an explanatory state.

Recognize a merger lane using structured role `merger` in its resolved stage
graph/attempts, not title, stage id, prompt text or phase label. Its whole
prepare/review/fix/publish sequence is merge work once attached to an
implementation-complete task. Recognize automatic refresh successors through
`refreshOf` and `merge.refresh.pipelineId`, including their builder/reviewer
stages. A standalone spawn is merger work only when durable lineage says role
`merger` and task membership joins it; follow conversation identity across
generation changes. A live host with an idle turn is not actively merging.
Queued launch assignments count as waiting, failed reservations as a stop.
Other active build/review lanes remain implementation work and use In Progress.

While merge work is the remaining delivery step, stays in Ready include
provisioning, preparation, publication, review/fix within that merge lane,
automatic base refresh, check waiting, refusal, pause and merge decisions.
Merge-related holds/forms/needs do not eject the card to In Progress. General
unrelated task decisions and renewed implementation work keep their existing
In Progress treatment. Preserve attention routing and actionable decision forms;
placement changes do not dismiss or answer them. Manual later column moves
continue to override automatic placement as in PR #42.

Derive a single task integration line; leave stage/phase text below it intact.
Use distinct visible words, not just colour. Ordered precedence is decision or
permission wait, current failure/refusal, uncertain/unverified claimed landing,
active merge work, a specific queue/check/provider/pause wait, readiness proved
for the named actor, then the generic waiting-to-merge fallback. A historical
failed attempt superseded by a live
retry does not override current activity. For parallel deliveries choose the
highest-priority unresolved state; verified siblings cannot hide an unresolved
one. Done requires no remaining code delivery or open started lane.

| Facts of the current unresolved delivery/merge work | Visible en text | uk text | Column |
| --- | --- | --- | --- |
| No published PR/landing, or queued merger not executing | Waiting to merge | Очікує на мердж | Ready To Merge |
| Current readiness observation satisfies the existing review/head/check bar; no actor executing | Ready to merge | Готово до мерджу | Ready To Merge |
| Merger executing preparation/publication; auto updating/refreshing executing | Merging · preparing | Мердж · підготовка | Ready To Merge |
| Auto `merging` or merger turn executing its merge step | Merging | Виконується мердж | Ready To Merge |
| Auto `queued`/`checking`/`waiting-checks`, or refresh/provider retry waiting | Waiting to merge · checks (or the actual wait) | Очікує на мердж · перевірки (або фактична причина) | Ready To Merge |
| Current merge refusal/failed stage/closed-unmerged PR | Merge stopped · reason | Мердж зупинено · причина | Ready To Merge |
| Merge form or permission needs an answer | Merging · needs decision | Мердж · потрібне рішення | Ready To Merge |
| Paused/cancelled merge or setting turned off | Waiting to merge · paused (or manual merge) | Очікує на мердж · пауза (або ручний мердж) | Ready To Merge |
| PR/Git result claimed but landing verification unavailable | Merge not verified | Мердж не підтверджено | Ready To Merge |
| Verified integration and finish fences satisfied | Merged | Змерджено | Done |
| Explicit operator Done / report-only completion | Existing completion wording; no merged claim | Existing translated wording | Done |

Use the existing readiness computation; open PR alone does not prove ready.
For manually merged lanes with no automatic merge record, reuse the bounded
`createMergeReadinessReader` in `src/lib/forge/mergeReadiness.ts` (30-second
TTL, 64 entries) through the async observation path. Expose its latest
head-bound snapshot to the shared projection, not a separate check parser in
React. Cold/expired/mismatched snapshots say waiting for verification while
one coalesced read refines them; they do not block a board response or claim
ready. Schedule only affected outstanding deliveries, evict departed ones,
and serialize the derived result with the task. A readiness snapshot is a
cached observation, not a durable task lifecycle state or merge proof.
The deliberate no-checks/manual-merge presentation (`laneHasNoChecks`) remains
distinct from automatic admission: it can say ready for its named actor while
the automatic runner stays stopped. `effectUncertain` says verification wait,
not success. A live generic merger cannot reveal which command it is executing;
say Merging during its active work, or preparing when its structured phase
actually supplies that fact. Do not invent a new persisted step tracker.

Draw the integration state in the existing card state line/header location,
not an extra duplicate banner. It must remain visible on the first screen
with the task title at 390 px and desktop, including when a worker count and
phase are present. For no-PR subjects, the existing review screen shows its
summary/verification wait and leaves Merge disabled until current prerequisites
are met. Do not add a Git merge button or bypass the existing merge guard.

## 6. Write/API agreement and old Done correction

The stored status for an unfinished delivered task remains `assigned`, or
`blocked` for an explicit hold; its derived column is Ready. Add the shared
projection's `column` and merge substate to task read answers, including compact
MCP rows and update acknowledgements. Extend `TaskPipelineReadModel` and the
serializers in `src/lib/mcp/listAnswers.ts`, not the persisted task schema:
`completionBasis` is `merged | operator | no-code | legacy | unfinished`, and
`mergeProgress` is null or `{ state, reason, pipelineIds }` using the states
in §5. `status` is the effective existing four-value status. These additional
fields are read-only and rejected as write authority. Keep stored status names
unchanged and document the distinction. A task in Ready must not be returned as Done by
status filters or excluded by `openOnly`.

Guard agent `status:done` in `patchTask` with server-owned completion facts for
code-delivery tasks. A code task with outstanding landing returns a structured
409 `TASK_MERGE_UNVERIFIED`, preserving its row, revision, hold and metadata;
the reply exposes the actual non-Done status/column. No-code and operator paths
remain allowed. Obtain facts before locks and fence the relevant collection
revisions when writing. Missing evidence for a known code delivery fails closed.
Do not make caller-supplied `kind`, actor or merge SHA authoritative. The finish
sweep uses the same guard and records its pipeline attribution on new moves.
Support an explicit operator Done reaffirmation even when stored Done already
matches; today's reaffirmation covers assigned/inbox only. This is necessary
to distinguish a manual confirmation from the obsolete automatic Done.

Use one idempotent, cooperative migration named `done-means-merged-v1`, owned by
task startup/reconciliation, with the existing `TaskMigrations` marker. Read
linked hot/archive finish receipts with a bounded cursor and retain progress
until complete. Evaluate the predicate against the fresh row under its write
fence. The eligible legacy case requires:

- Stored Done, a completed code lane's `taskFinishes.outcome=moved`, and no
  valid landing receipt or no-code exemption for that outstanding delivery.
- The current Done interval belongs to that move: `doneAt` lies between the
  settled lane end and that finish receipt, with no newer Done admission or
  contradictory status evidence. A newer agent Done with known code evidence
  can also be corrected; it must not be mistaken for an operator move.
- No current operator Done and no later `operatorStatusAt`/operator status
  decision. `already-done` proves no automatic move and is not sufficient.

Move eligible rows to assigned (preserve blocked/hold semantics if applicable),
clear `doneAt`/`doneAdmissions` through the ordinary completion helper, stamp a
system correction actor/revision, and let the shared projection place them
in Ready. Preserve text, summaries, progress, links, assignment identities,
board choices and history. Keep the historical `taskFinishes` entry: it truthfully
records the old move. Add an optional `reclassifiedAt` to that receipt so
`unfinishedMarkedTasks`, archival retention, `pipelineTaskFinishState` and the
menu stop treating it as current completion. After verified landing it gains
the new genuine finish outcome while retaining the old move as history in the
existing lifecycle journal; operator reopen fences still
apply. No fake `merge.state=merged`, commit, PR or timestamp is backfilled.

Readers use the same eligibility predicate to demote a provably wrong automatic
Done immediately while the migration catches up. Crucially, apply effective
status **before** `status`/`openOnly` filtering and pagination, including the
SQLite `boardSelection` path, not just to rows after a page is selected. Keep
the existing incremental index pattern: maintain affected task ids/effective
statuses by task, linked lane and forge observation revision; populate the
correction set cooperatively once, then update changed memberships. No complete
task/archive scan per request or poll. Unchanged inputs reuse the projection.
REST task list, MCP list/get (indexed and fallback), board `/api/files` and
update acknowledgements consume the same result. A caller must not see stored
Done on one path and effective assigned/Ready on another.

Ambiguous legacy records are not evidence that automation or an operator acted.
Do not mass-reopen unattributed Done tasks simply because they have no PR. Leave
those stored choices intact and never label them Merged without a verified
receipt; report skipped/unverifiable counts as a migration result. In particular,
the later operator writes observed in §2 are ineligible. This is the safety
boundary of “wrongly Done because of this rule”, not permission to invent missing
history. Preserve valid merged, manually completed and no-code outcomes.

### Shared-path inventory for the builder

| Producer/consumer | Required treatment |
| --- | --- |
| `commands.ts` create/patch, MCP `updateBoardTask`, REST task POST/PATCH, board drag/menu/keyboard and optimistic overlay | Keep default inbox and current actor provenance; require server completion facts for agent code Done; preserve operator actions. Read back the effective projection after a write. |
| `autoMerge.ts` finish sweep, external observation, refresh propagation, new Git verifier | Share completion predicate, persist bound proof and correction receipt, keep task-first/receipt-second replay safe. Setting default off cannot change eligibility. |
| `finishedWork.ts`, `forgePorts.ts`, `response.ts`, `kanbanModel.ts`, `boardColumns.ts` | Replace independent “any merge” and “Done wins” shortcuts; same outstanding-delivery set and proof basis. Pass facts through immutable caches and include changed heads/receipts/worker lifecycle in invalidation. |
| MCP task model, `src/lib/mcp/listAnswers.ts` compact/ack serializers, `TaskPipelineReadModel` in `taskBinding.ts`, `boardSelection`, task GET list/status/openOnly/paging | Carry the same effective status, column, completion basis and substate. No post-page demotion. |
| `src/lib/links/taskFeed.ts`, `taskWire.ts`, sync stamps | The wire explicitly whitelists fields and carries status, not lane proof or operator attribution. Keep that protocol unchanged; durable corrections publish through the existing status sync group. Treat a remote task as its owner's replicated status, not a locally verified merge, and do not demote it using absent local lanes. Never serialize new local projection fields into the strict wire schema. |
| `tasks/store.ts` validation, revision stamping, SQLite rows, JSON mirror and link synchronization | Accept real writer output and preserve optional receipts/unknown fields; no broad destructive rewrite. Repair status through existing task mutation, not direct SQL JSON replacement. |
| `pipelines/store.ts` validation, hot/archive rows, copies/snapshots; task-finish row/menu | Validate optional landing and reclassification fields; keep unresolved corrected owners observable and replayable after restart/archival. |
| `tasks/completion.ts`, retention/board visibility, task motion, attention/lifecycle projectors | Drop stale Done retention on correction; preserve real move history, questions and permission waits. A move receipt is not merge evidence. |
| `dismissUnstartedLaunch` in `commands.ts`; `ghostSettlement.ts`; `seatRecoveryCleanup.ts`; `systemRun.ts` | Administrative placeholder closure is unchanged. Existing predicates exclude real named/container work; test that delivery tasks cannot accidentally enter these exceptions. Do not send service grouping through a code merge gate. |
| `tasks/proactive.ts` rejection and decision delivery guards | Preserve operator-attributed rejection and `TASK_DECISION_UNDELIVERED`. Do not weaken these guards to finish a code task. |
| Pipeline create/clone/link/reopen/reset/refresh, stage reports and `verify-task-merge` input | New lanes default to no proof; never copy evidence to another head/base. Reports may offer hints only. Bound optional receipts survive serialization but not identity-changing copies. |

Exact-identifier searches under `src` at the design basis found no existing
`taskLanding`, `reclassifiedAt`, `TASK_MERGE_UNVERIFIED`, `verify-task-merge`,
`done-means-merged-v1`, `completionBasis` or `mergeProgress` contract. Their
parsers/validators are pipeline types/store/action validation, task command
guard, and task read/compact/ack serializers respectively; the task migration
marker uses the existing migrations decoder. Do not reuse the unrelated
`taskDeliveryText` helper for this projection.

## 7. Files and build order

1. **Shared behaviour and proof:** extend `src/lib/pipelines/taskFinish.ts`;
   add the no-PR observer beside `src/lib/forge/autoMerge.ts` (suggested
   `taskLanding.ts`, plus its behaviour test); reuse the verifier in
   `src/lib/forge/batchLanding.ts` and reuse/extend the existing readiness reader
   in `src/lib/forge/mergeReadiness.ts`. Update `src/lib/pipelines/types.ts` and
   validators/archive eligibility in `src/lib/pipelines/store.ts` for optional
   receipts. Wire the hint action through existing pipeline action parsing,
   `src/lib/pipelines/engine.ts`, `src/lib/mcp/bindings.ts` and
   `src/lib/mcp/server.ts`; reuse their authority/fence rules, without changing
   stage advancement or review gates.
2. **Task writes, read agreement and repair:** `src/lib/forge/autoMerge.ts`,
   `src/lib/tasks/commands.ts`, `src/lib/tasks/completion.ts`,
   `src/lib/tasks/store.ts` and a focused migration module beside the existing
   task migrations. Update `src/lib/attention/finishedWork.ts`,
   `src/fork/board/forgePorts.ts`, `src/app/api/files/response.ts`,
   `src/app/api/tasks/route.ts`, `src/app/api/tasks/[id]/route.ts`, MCP task
   read/acknowledgement code, `src/lib/mcp/listAnswers.ts`,
   `src/lib/pipelines/taskBinding.ts` and `src/lib/mcp/boardSelection.ts`.
3. **Board:** `src/fork/board/boardColumns.ts`,
   `src/components/kanban/kanbanModel.ts`, `cardState.ts`, `KanbanCard.tsx`,
   `src/components/pipelines/finishesTask.ts`, and only the necessary card CSS.
   Reuse `pipelineBlockModel.ts`'s mapping/readiness; do not rename phases.
   Include `src/fork/board/MergeReview.tsx` if the no-PR subject needs its
   existing unavailable/disabled presentation adjusted. Add en/uk keys in
   `src/lib/i18n/en.ts` and `uk.ts` for the table in §5.
4. **Descriptions/evidence:** update the specific finishing clause in
   `src/lib/orchestrator/prompt.ts` using the established mandate upgrade;
   correct `docs/design/board-columns.md` and
   `docs/design/merge-policy-and-task-finishing.md`. Add cases to the existing
   `src/components/kanban/kanbanBoard.browser.test.tsx` and
   `issue1695Evidence.fixture.tsx`; record final source digests and matrix.

This is the intended footprint, not authority for unrelated cleanup. Confirm
concrete copies and callers above while building; add only the fields/adapters
needed to carry the same facts. New optional fields live inside existing
serialized records. Migrate with existing transactions/markers and additive
decoding, preserving unknown fields and old rows. No new SQL syntax is needed;
any index query changes must compile on SQLite 3.39 and be covered on that
engine. No separate ADR: the derived projection and additive receipts are
reversible within this bounded correction.

## 8. Behaviour tests and rendered acceptance

Use frozen clocks, fixed invented ids/commits and scratch repositories. Keep
tests about observable transitions/authority, never phrase matching in prompts,
descriptions, role scaffolds or this document.

| Explicit test file(s) | Cases that must pass |
| --- | --- |
| `src/lib/forge/taskFinish.test.ts`; `src/lib/pipelines/taskFinish.test.ts` | Internal code lane completes with merge setting on/off: no Done; open/draft/unread/closed PRs wait; multiple unresolved links are not no-PR; verified merge finishes once; other open started lanes hold; marked/unmarked semantics and operator reopen survive; read-only/no-change/published-prototype exemptions keep their current results. |
| New `src/lib/forge/taskLanding.test.ts`; existing `batchLanding.test.ts` when factored | Real merge commit and fast-forward on authoritative base; merged only into intermediate lane branch; wrong repo/base/head; stale tracking ref; missing/deleted checkout; pinned base moves after await; hint lies; missing object/access; rewritten patch with valid proof versus changed/reverted/partial/binary/mode mismatch; reload preserves only correctly bound evidence. No Git writes to the operator checkout. |
| `src/lib/attention/finishedWork.test.ts`; `src/fork/board/boardColumns.test.ts`; `src/components/kanban/kanbanModel.test.ts` | Completed no-PR subject Ready; active separate merger/refresh stays Ready; decision/failure/refusal stays Ready; generic active builder stays In Progress; newer merge/report sibling does not hide delivery; one merged sibling cannot finish outstanding internal code; manual later moves and optimistic operator Done still win. |
| `src/components/kanban/cardState.test.ts`; existing pipeline model tests | Waiting, ready, preparation, active merge, failed/refused, decision, uncertain effect and verified results are textually distinct; idle live merger is waiting; historical failure superseded by retry; existing phase text unchanged; no duplicated integration fact. |
| `src/lib/tasks/taskStatusBy.test.ts`; task command tests touching the guard; focused new repair test | Real writer→store→reload round trips; operator same-Done reaffirmation; later agent writes retain operator authority; automated old `moved` repaired; `already-done`/manual/report/merged/ambiguous rows untouched; rerun/restart safe; task write/receipt write crash boundaries and archived owners; reclassified receipt can later finish genuinely; no fake merge event. |
| `src/lib/mcp/http.test.ts` or a focused task integration test; `src/lib/mcp/answerSizes.test.ts` (existing selection coverage), or a new focused selection test; `src/app/api/tasks/route.test.ts`; task PATCH route tests; files response tests actually touched | Same task on MCP indexed/fallback list/get/full/compact, update ack, REST and board: effective non-Done/Ready until verified; Done/openOnly filters before paging; cursor revision invalidation after correction; submitted actor/statusBy/taskLanding cannot bypass guard; direct ordinary MCP code Done refused; operator Done and report completion succeed; existing decision-delivery refusal preserved; remote replicas and strict sync wire remain compatible. |
| `src/lib/forge/autoMerge.test.ts`, `autoMergeStore.test.ts`, `autoRefresh.test.ts` when those branches change | Existing admission, merge setting, exact head fence, refusal/readback, refresh delegation, cancellation and uncertain writes unchanged; completion uses the shared proof. |
| Pipeline action/API tests and `src/lib/pipelines/store.test.ts` or focused store tests actually touched | `verify-task-merge` accepts only a hint from an authorized caller, checks source/head/target after awaits, never dispatches a merge; absent/invalid receipt decoding; clone/reopen/refresh cannot inherit proof for another head; corrected archived lane remains observable. |

Run only test files actually touched, by explicit path; the table is not a
directory sweep. If additive SQL selection changes, run the affected explicit
test with `--preload ./src/lib/state/minimumSqlite.preload.ts` too.

Extend the existing kanban driver with a case for these defining card states:
internal completed/no PR, PR waiting on checks, ready/manual merge, merger
preparing/publishing, active merge, automatic refresh, failed/refused merge,
merge decision/permission wait, unverified result, verified merged, old automatic
Done corrected, manual Done, report-only Done, and resumed implementation.
Use multiple lanes/working workers and a long non-default phase/title in the
preparation fixture to reproduce the contradictory header. Include an
intermediate branch fixture and a merged sibling with an outstanding delivery.

Matrix at final source head: **390×844, 695×900, 1000×900, 1200×900 and
1440×900**, each **en/uk × light/dark**. This covers phone width, desktop,
the width between 390 and 1000, and intermediate desktop widths. Extend the
existing driver rather than naming another issue-specific driver. The current
board-columns case defaults to 1000/1200/1440, so an unchanged campaign does
not cover 390. Use the responsive KanbanBoard tab layout in that driver;
if a separately rendered mobile adapter consumes changed status, give it the
same shared projection without redesigning its navigation.

For each state, record visible defining text, its column, text-range geometry,
no clipping/foreign overlap, contrast and control target sizes. Open Ready's
existing review screen for no-PR/ready/refused states; test disabled Merge,
keyboard access, focus trapping and inert modal background. Show the current
merge reason once on the task surface; keep pipeline phases readable. Inspect
the generated frames yourself. Save images under `LLV_EVIDENCE_DIR` and the
manifest through the existing evidence conventions, with final revision,
command, source digests, language, theme, state and dimensions. Diagnostic
filtered selections are partial; final coverage must include the full matrix
for this case after the last product change.

### Check protocol for the builder

Work from a scratch export of the tested head, with fresh isolated `HOME`,
`XDG_CONFIG_HOME`, `TMPDIR` and `LLV_STATE_DIR`, and no `LLV_STATE_OWNER`.
Use the stage-provided `scripts/gate-slot.sh` wrapper, one heavy check at a
time. The project's test command is `bun test --timeout=60000 <explicit-file>`.
For long runs use `gate-slot.sh --record` with a fresh scratch log and call
`wait_for_check` once after recording starts. Read the exit record; a partial
or refused wait is unknown, not a pass. Types use **`bun scripts/gate-types.ts`**
through the wrapper. Never raw `bunx tsc`, whole runtime/registry test folders,
or a build against live state. Render through the existing browser case with
`LLV_KANBAN_BROWSER_TEST=1` and its configured `CHROME_BIN` in isolated scratch.
No full suite/build is requested by this design; the full merge check is
`bun scripts/merge-pr.ts <number>` on the approved final head.

Run the publication scan on changed docs, fixtures and evidence with committed
known-value fingerprints before publication. Keep paths repo-relative and data
invented; do not copy account/repository handles or live task details from the
private inspection into fixtures or public evidence.

## 9. Acceptance against the requirement

| Pinned criterion | Build obligation |
| --- | --- |
| 1: Done only after verified code integration | Shared proof rule (§3–4), code Done write guard, same obligations for read-derived Done. No-PR completion alone cannot pass. |
| 2: In-flight merge stays Ready with distinguishable states | Structured merger/refresh/worker classification and ordered state table (§5); merge failures/forms stay actionable there. |
| 3: automatic/API/column agree; safely repair old Done | Shared server projection before filtering/paging, durable guarded writes, narrow replayable repair (§6). No invented merge evidence; protect operator decisions. |
| 4: no-code behaviour unchanged | Preserve exact existing exemptions (§3), administrative closures and their tests (§6, §8). |
| 5: phase labels and finite gates unchanged | Integration is a task-level projection; no phase rename, gate bypass or added review rounds. |
| 6: transitions, translation, rendered evidence | Behaviour matrix and final-head en/uk, light/dark, phone/desktop campaign (§8). |
| 7: project checks and fences | Isolated explicit-file checks, project type gate and merge gate (§8); no runtime-host changes. |

## 10. Deferred — not currently justified

- New durable Ready/Merging task statuses, another merge queue, generic workflow
  engine, or a separate database schema. Existing lifecycle facts plus landing
  receipts suffice.
- Changing report-only/no-code completion policy, removing manual Done, or
  retrospectively asserting why an unattributed legacy task was completed.
- Treating phase names, prompts, success summaries, PR titles or green worker
  counts as integration evidence.
- Automatic Git merges for internal lanes, new merge authorization, bypassing
  existing project checks, or altering the merge setting/review budget.
- A repository-wide Git-first rewrite from
  `docs/design/git-first-forge-optional.md`. Its ancestry principle is relevant;
  its transport/authority migration is not required for this correction.
- Runtime host changes, Bun pin changes, deployment/restart code, attention
  routing redesign, broad task cleanup, a new capture driver, or redesigning
  mobile board navigation.

## 11. Design-stage verification record

This stage inspected code/history and read-only MCP records; it did not run
behaviour tests or render product changes. Those are implementation acceptance
work, not evidence claimed by this document. Before writing, the checkout was
clean, HEAD and `origin/main` both named the design basis, and `gh pr list
--state open` returned no open PRs. The pre-handover recheck gave the same
HEAD/base and no open PRs; only this declared output was untracked. There
were no overlapping PR diffs to read. Whitespace validation passed. The
isolated, recorded `privacy-publication-gate.ts --require-known-values --paths
docs/design/done-means-merged.md` check passed (exit 0); rerun it after the last
document edit. No hook
configuration, staging, commit, branch change or production mutation belongs
to this read-only design stage.

## 12. Implementation record

The implementation shares completion classification across automatic task
finishing, task write guards, MCP indexed/fallback reads, REST and the board.
Ready and Merging remain derived. Optional `taskLanding` receipts bind observed
PR/Git integration to the approved head, repository and outer base; the Git
observer verifies in scratch and never dispatches a merge. An authorized
`verify-task-merge` action accepts a commit hint and repeats authority/revision
checks after observation.

The repair considers historical automatic moves and known agent Done writes,
protects operator decisions and ambiguous history, and visits at most 32 owners
per cycle. The v2 marker and task-key cursor use existing migration rows.
Task and lane snapshot indexes reconcile at most 32 records each per cycle;
task membership and parent-branch indexes restrict evaluation to relevant
lanes. Initial owner pages use the store's indexed keyset reader, and only
changed owners and branch dependents are queued after the initial pass. Task writes precede receipt acknowledgements; interrupted or refused
acknowledgements remain replayable, and the durable cursor advances only after
acknowledgement. Known agent Done provenance reopens renewed code obligations
without requiring a lane finish receipt. A later merger reservation supersedes
an older failed reservation; equal timestamps preserve the refusal. Existing read-only, unchanged-head and
terminal published-prototype exemptions share their original completion rule.
The incremental task selection index applies effective status before filters
and pagination, including parent-target and forge/readiness invalidation.

Card integration text is translated in en/uk and uses the existing state line.
The existing kanban browser driver includes the original 19 states plus six
agent-Done renewal and merger-retry states,
review-dialog keyboard/refusal checks, and an expanded preparation phase.
Its final source revision, digests, geometry, contrast, control measurements and
full matrix are recorded in `evidence/task-integration/built.json`.

Additional baseline probes found existing failures outside the touched test
set: three cases in `src/components/mobile/MobileKanban.dom.test.tsx` and one
in `src/lib/lifecycle/projector.test.ts`. They fail on the original design
basis too. The phone state-line case expects stopped work while that base
renders Done; this change renders waiting-to-merge for that completed code
fixture. The other failures concern timeline strip counts and a retired
review-loop fixture. They are preserved as baseline limitations, not evidence
against the new completion transitions.

Final implementation verification passed: the explicit touched test files,
`bun scripts/gate-types.ts`, the affected API/selection tests on SQLite 3.39,
changed-file lint and publication checks. Regression assertions fail on the
original base and with verified landing deliberately bypassed in a scratch
export. Checks ran through the stage gate wrapper with isolated home, config,
temp and state directories.

The final browser campaign passed 4,660 assertions: 19 states at 390, 695,
1000, 1200 and 1440 px, each in en/uk and light/dark. Its 380 card frames,
60 review-dialog frames and 20 expanded-phase frames total 460. Every card's
viewport bounds and state text were checked for clipping/foreign overlap and
contrast of at least 4.5. Review cases exercised disabled Merge, a real refused
press, Enter/Space, focus trapping, inert background and Escape. All frames
were inspected through contact sheets, with full-size review/phase spot checks.
The canonical manifest's source digests match the committed product sources;
subsequent changes are this verification record and the evidence metadata.


## 13. Review corrections

The landing action and ordinary PR observer resolve the outer integration base
through both hot and archived parents. The task adapter carries minimal parent
branch facts separately from task membership, so attention and the card keep the
same target even when a parent is not a member of the task. Indexed reads prefer
the hot version when an older archived copy of the same parent remains.

Both PR observers compare the selected PR repository with the canonical intended
repository, including an explicitly recorded fork upstream, before observation
and again when committing proof. PR receipts retain the repository and number;
the store accepts those writer outputs, and completion rejects evidence whose
recorded integration repository has changed.

Standalone merger classification consumes the shared worker snapshot and durable
registry roles, including reservations without transcripts. MCP indexed and
fallback reads, REST, acknowledgements and the board cover active, idle, queued
and failed assignments. Files responses reuse their request's registry snapshot.
Minimal assignment-role facts travel in the derived task payload, so a card
without a transcript row retains the same merge state. Worker changes invalidate
their owning tasks in the completion selection index.

A keyed task read selects only its own lane facts and parent context. It leaves
the global effective-status index to list filtering and pagination. Isolated
fixtures with 1, 80 and 160 completed tasks each read one full task and one lane
fact for a first keyed read without parents; this is a work-bound observation,
not a latency claim. Warm keyed contexts retain at most 64 tasks, evict the
least recently used entry and inspect only changed lane metadata before reuse.

The Ready column header lets counters wrap while keeping its name readable.
The existing integration browser case now measures heading text ranges as well
as card text. Its complete matrix contains 380 card frames, 60 review frames and
20 expanded-phase frames; the 380 card frames include heading measurements.


Final correction verification used the project type gate, explicit affected test
files, SQLite 3.39.4, changed-file lint and the publication gate in isolated state.
The six selected behavior regressions fail on the pre-fix source and with their
mechanisms disabled; the heading regression fails with the old header styles.
Three fresh-process 80-task comparisons each read 81 full tasks before the fix
and one afterwards. Warm keyed reads reuse their context across unrelated lane
changes, invalidate related changes and exercise the 64-task eviction bound.

The committed-source browser campaign passed 4,660 assertions and produced 460
frames. Heading ranges were checked in 380 card frames. The final rerun has 438
frames byte-identical to the inspected campaign; the other 22 were inspected too.
The files API retains the same 153 passes and three failing assertions on the
pre-fix and final source. An optional busy-admission probe fails during fixture
initialization on both sources, before the admission assertions; it is not used
as evidence about changed behavior.


## 14. Renewed standalone work and observation cost

Completion eligibility now evaluates active implementation, standalone worker
turns, and newer non-merger reservations before accepting stored agent Done.
The shared result also guards `patchTask` and automatic finishing. MCP and REST
writes therefore cannot retire renewed work using an older landing receipt.
Explicit operator Done, ambiguous legacy Done, and existing no-code exemptions
remain controls. The flag is internal projection data, with no stored schema
change or new migration.

The completion selection index projects tasks with running-only lanes before
status filtering and pagination. Tasks without a linked lane retain their
stored status without loading a full task into the completion index. Cold and
warm indexed pages agree with keyed, fallback, REST and board reads.

The landing observer indexes recorded parent branches and keeps its outstanding
set against the store's immutable snapshot. A changed snapshot retires deleted
rows and rechecks changed owners or integration targets, yielding every 64 rows.
An unchanged snapshot visits at most 64 outstanding owners and observes at most
two; verified history is skipped. Each loader owns one current snapshot/index,
with deleted or replaced records released on refresh. Retry observations retain
the existing 64-entry bound and 30-second cooldown. A failed receipt write keeps
the owner eligible for retry.

On an identical synthetic corpus of verified owners, three fresh processes per
size measured branch-property reads, with no network access:

| Owners | Before cold | Before unchanged warm | After cold | After unchanged warm |
| --- | --- | --- | --- | --- |
| 40 | 1,600 | 1,600 | 120 | 0 |
| 80 | 6,400 | 6,400 | 240 | 0 |
| 160 | 25,600 | 25,600 | 480 | 0 |

Each repetition produced the table's counts. These are work counts, not latency
measurements. Separate fresh-process regressions change an approved head, add a
parent targeting another base, restore the original target, and verify cache
invalidation and the bounded observation budget.

Narrow shelf lane headers reserve their full metadata text width. The title
ellipsizes before the timestamp; phase labels remain unchanged. The existing
kanban integration driver checks visible character ranges for each expanded
lane header, including metadata containment and title/text collisions, across
the case's viewport, locale and theme matrix. Its new collision assertion fails
against the previous stylesheet.

The additional batch-landing store fixtures now record the intended integration
repository before exercising a mocked forge reply. Without that provenance,
the prior and changed source both correctly refuse task completion; those
fixtures previously expected an unbound PR reply to finish the task.


Final verification for these corrections passed 848 tests with 11,068 assertions
across 18 explicit behavior files, the project type gate, changed-file lint,
and the full-diff publication scan. Six affected files passed on SQLite 3.39.4
(72 tests, 824 assertions); a separate migration replay/restart run passed with
the minimum library inherited by its child processes. Five regression controls
fail on the preceding source and with the fixes disabled.

The final source browser campaign passed 6,020 assertions and regenerated 580
frames: 500 cards, 60 review dialogs and 20 expanded phases. Its 40 expanded
headers have zero visible character collisions. Inspected the 580 frames through
29 contact sheets, plus readable header strips and changed-frame detail crops.
Compared with the prior independent review capture, 548 frames are byte-identical;
the 32 differing frames were inspected. Source digests match. The source and
verification record are named in `evidence/task-integration/fix-verification.json`;
subsequent edits update only this design and the evidence metadata.

## Expanded lane titles and refused retries

Narrow desktop shelf headers give the lane title two lines above its state and
age, with the opener chevron beside the metadata. The title no longer competes
with the timestamp for one line. The integration driver requires the first
three title words at 1000, 1200 and 1440 px in both languages and themes, in
addition to metadata containment and zero visible character collisions.

A stopped merge without a conversation or lane need now supplies the card's
attention state and its column count. Its Answer opens merge review; the
separate phone view opens the task's delivery lane. A newer queued or active
merger reservation clears the earlier refusal's attention. Existing dismissed
and routed lane stops retain their handling. This adds no stored state or
completion rule and changes no pipeline phase words.

The driver compares the rendered edge, dot, card background, needs-you count
and action for failed, refused and retry-failed merges on each surface. It
also activates the retry-failed action by click, Enter and Space, and checks
that queued and active retries retain their existing treatment.

Focused verification passed 220 tests and 4,579 assertions in seven explicit
files, each in a separate isolated process. The type gate passed; the project's
changed-file lint introduced zero errors against the starting source (66
existing errors remain on the baseline). Both new regressions fail against
the starting source and with their mechanisms disabled. DOM fixtures were
corrected for the current waiting wording, the browser button global used by
merge-review focus handling, and a single observed work strip while retaining
both the completed and resumed stage bars.

The final-source browser campaign passed 6,504 assertions and regenerated 580
frames: 500 cards, 60 review dialogs and 20 expanded cards. The 24 desktop
lane headers show their first three words; all 40 expanded headers have zero
visible text collisions. Failed, refused and retry-failed merges have matching
attention readings on each of the 20 viewport/language/theme surfaces.
Inspected the campaign through 29 contact sheets and eight detail sheets for
the 57 frames differing from the preceding critic capture; 523 are byte-identical.
Final source digests match. See `evidence/task-integration/built.json` and
`evidence/task-integration/attention-titles-verification.json`.

## Approved follow-up deliveries

A landed replacement can discharge an earlier delivery only through recorded
identities. Recovery uses the same recorded PR and a newer delivery ownership
epoch, an exact-head passed review (or its permitted finite-gate fix), and Git
ancestry when the objects exist. A design lane's explicit PR link can bind it
to the implementation even when their branch names differ. Competing approved
claims, including ones still awaiting landing proof, prevent certification.

A clean publication that intentionally omits internal artifacts also requires
both lanes' finish intent, the task's attributed selection of the successor,
a passed delivery attempt, its exact-head review, a verified landing and
compatible base provenance. Summary text and merger prose supply no evidence.
The original receipt records both lane identities and their approval facts;
changed heads, bases, ownership or review outcomes invalidate it. The task's
selection remains part of the clean-publication read fence.

Known merges receive one reconciliation slot ahead of ordinary rotating work,
including archived owners. Other pending work retains a slot. Durable repair
leaves unknown or merged PR obligations pending while read projections remain
conservative. Closed lanes enter the code population once landing evidence
establishes delivery; discarded work retains the existing exemption.

`scripts/task-integration-dry-run.ts` evaluates a read-only copy of the state
and reconciles receipts in memory, using scratch Git repositories. Its
baseline export, repository map and output are explicit arguments. The
committed `evidence/task-integration/real-history-dry-run.json` records every
task on the Delegatus board, the additional clean-publication example, input
and implementation digests, and the active repair lane's effect separately
from the historical calibration. It makes no performance claim.
