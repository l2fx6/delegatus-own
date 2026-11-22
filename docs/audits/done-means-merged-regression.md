Originating requirement — operator, 2026-11-18, relayed to the Delegatus board as DLG-50 (verbatim):

> i dont understand why tasks which is in progress of merging are in done section. done SECTION ONLY FOR MERGED TASKS. OTHERWISE IT SHOULD BE IN READY TO MERGE. IF TASK IS IN PROGRESS OF MERGING, IT SHOULD BE IN READY TO MERGE COLUMN AND THIS STATE SHOULD BE REPRESENTED TO DISTINGUISH TASKS. CREATE ticket in delegatus board

# Audit: real merges reported as “Merge not verified” after #79

Audit date: 2026-11-19. Source revision: `c63761a2d30feaa2497582b39adf19051c5d6a67` (#79). This is an investigation and forward-fix specification; it changes no product code or production state.

## Conclusion

The reported symptom combines **cold verification catch-up** with a **persistent gap for approved continuation work in another lane**. It is not evidence that these PRs failed to merge. A separate merger lane normally leaves its own checkout at its starting commit; its successful stage report is not a structured landing receipt for the implementation lane.

DLG-52 initially reproduced the symptom, then acquired its missing PR receipt and read Merged during this audit. DLG-47 remains outstanding because PR #78 advanced from the original implementation head to an independently reviewed recovery head. The observer certifies the recovery lane but rejects the original lane's different head, and its PR path never attempts Git replay. Merely adding that fallback would still fail: replaying the original tree does not reproduce a squash containing an approved follow-up. DLG-42 likewise acquired its archived implementation receipt during the audit and now reads Merged. Its delay was background verification catch-up; it has no equivalent head mismatch.

At the stored-state observations below, the three sampled tasks were still stored Done. Their Assigned/Ready responses were projections. No `done-means-merged-v2` migration marker, cursor, correction actor or reclassified finish receipt was present at the recorded inspection times. Thus a deployed revert would restore these sampled stored Done cards at those times, but **a source revert is not a durable-state rollback**, and this is not a promise that it restores the whole previous board later.

## Method, earlier answers and limits

Sources read:

- `AGENTS.md`, `README.md`, `docs/agents/gate-hooks.md`, `docs/design/done-means-merged.md`, and #79's source changes and parent implementation.
- Delegatus MCP `list_tasks`, `get_task`, `get_pipeline`, `list_pipelines`, `search_transcripts`, `search_memory`, and `conversation_messages`. Project-scoped searches included “done means merged”, “landing receipts” and “task landing replay”; unscoped search included “DLG-50”. Memory searches for merge receipts, the design name and squash task completion returned no relevant entries. Opened the final review's conversation and the seat's 11:52–11:54 report.
- Read-only forge queries: `gh pr view 80`, `78`, `74` with `--json state,headRefOid,baseRefName,mergeCommit,mergedAt`; `gh pr list --state open --json number,title,headRefName` returned an empty list. No overlapping open PR was found. The relevant retained recovery/implementation worktrees were clean under `git --no-optional-locks status`; they were not edited.
- Direct file inspection of the live SQLite database through Python's SQLite reader, opened with URI `mode=ro`, `PRAGMA query_only=ON` and a read transaction. Queries selected raw `state_rows` task/lane JSON and migration markers. No repository module was loaded against live state. The installed `sqlite3` and `python` commands were unavailable; `python3 -B` supplied the read-only inspection.
- Isolated probes in a source export under the stage's `$TMPDIR`, with separate `HOME`, `XDG_CONFIG_HOME`, `TMPDIR` and `LLV_STATE_DIR`. Forge calls in the observer fixture were stubbed. Real Git replay used a scratch bare clone sharing the checkout's existing objects, with scratch `main` pinned to the audit revision and its origin removed. Source refs, indexes, objects and operator state were not written by those probes.

The earlier review explicitly raised multiple squash landing candidates, but the reviewed tests did not establish convergence for this board's original-lane/recovery-lane shape. The seat's earlier “no task shows Merged” statement describes its 11:52 observation, not the final state of this audit. Its suggestion that reverting automatically restores the board is conditional on the stored-state results below.

No `verify-task-merge`, task mutation, merge, fetch into the source repository, service restart, build, full suite or typecheck was run. The audit did not render the board; visible labels are traced to the shared completion result returned by MCP. Live per-lane observer attempt times and swallowed error details are not persisted by this implementation; absence of a receipt does not prove that a particular network request never ran.

## Primary records and the three affected tasks

All three forge records name base `main` and state `MERGED`. The timestamps here are GitHub's actual `mergedAt`, not the later observer/finish timestamps.

| Task | Implementation / delivery lane | Approved lane head | PR final head | Squash commit | Merge time UTC |
| --- | --- | --- | --- | --- | --- |
| DLG-52 | `c9abdcf4` | `dba7bbeb2d535f7c7ac85d7609bb9b7ba9b4032e` | same | `8bf4d66bcaaa81e88aa3089fe8b39db6fab85c9c` (#80) | 2026-11-19 10:04:26 |
| DLG-47 (also DLG-48) | `eeba3694` | `f487232f5ba255000b7d0533f99c9978f773554a` | `e5c5cddd519422ebe145429411b74f4b47198ebd` | `000c59529f0288f796d10eb3bdaa9bb573540e35` (#78) | 2026-11-18 19:14:59 |
| DLG-42 | `39f64b2c` (archived) | `8b390ee21814aacb773331847a52368de059e8e0` | same | `622b7ffdeab2627657e4ad68419d994c0e3234d0` (#74) | 2026-11-14 19:54:37 |

### Shared path from missing receipt to the displayed result

1. `src/lib/pipelines/taskFinish.ts:194` selects completed code deliveries. `:197` puts a delivery in `outstanding` when `verifiedLanding` fails. `verifiedLanding` at `:150–162` needs `lane.taskLanding` bound to the lane's approved head, repository and resolved integration base. A `taskFinishes` move, `merge.state=merged`, a report summary or a cached merged PR is not that receipt.
2. `taskFinish.ts:216–223` projects a known automatic Done back to assigned when an outstanding delivery remains. `:261–276` gives an already-merged PR/merge record with no receipt `mergeProgress={state:"unverified",reason:null}` and column `ready`. Null is expected here: `add("unverified")` supplies no diagnostic reason.
3. `src/lib/pipelines/taskBinding.ts:64–73` serializes the effective status/column/basis and removes `doneAt` and `doneAdmissions` from a non-Done response. Their absence in MCP is therefore not proof of deletion from storage. `src/lib/mcp/taskCompletionSelection.ts:296–313` computes status overrides before selection; MCP get/list also use the shared projection at `src/lib/mcp/bindings.ts:6419,6439`. `src/lib/attention/finishedWork.ts:59–65` shares the rule with board attention derivation.
4. The background producer is `src/lib/forge/autoMerge.ts:1926–1933`: ordinary merge sweep → `observeTaskLandings` → repair → task finishes, under one running promise. It has a 15-second admission debounce (`autoMerge.ts:70,1920–1923`). `src/lib/forge/taskLanding.ts:131–136` enqueues completed attached code deliveries lacking proof. `:154–160` visits at most 64 entries and selects at most two due deliveries; `:165–217` processes them serially. A Git verifier can consume its own 60-second deadline (`:23–29`), so 15 seconds is not a completion bound.

### DLG-52 / #80: observed catch-up, not a persistent head failure

**Observed:** the initial MCP answer was assigned / ready / unfinished / unverified, naming only `c9abdcf4` as outstanding. Its full lane record had no `taskLanding`. Its delivery target names PR #80; its final reviewed head equals GitHub's `headRefOid` exactly. Separate merger `ef12ce61` completed at its unchanged starting head `000c59529…`, equal to its `baseRef`; its report records the pinned merge command and squash commit. Its `taskFinishes` entry is `moved` at 10:05:39.847Z; the implementation's is `already-done` at 10:05:55.309Z. Neither is merge proof.

By 11:55:44Z, a later task read was Done / Merged. The subsequent full lane read showed the new `taskLanding={source:"pr",head:dba7bbeb…,commit:8bf4d66b…,baseBranch:"main",method:"pr",prNumber:80}`. The receipt's `verifiedAt=10:04:26Z` is copied from GitHub's merge time; it does not date receipt creation.

**Exact successful path:** `taskLanding.ts:179–193` reads #80 and accepts its matching head/base/commit; `:222–227` persists the receipt. `taskFinish.ts:197` then has no outstanding implementation delivery. The separate no-change merger is exempt through `laneNeedsNoPr` (`taskFinish.ts:102,146`). Existing stored Done reads Merged at `:222–223`. Squash replay is unnecessary on this matching-PR path.

**Inference:** its earlier missing receipt was observer catch-up. The observed absent→present transition proves the observer ran successfully for this lane; it does not establish the exact time or network outcome of earlier attempts. The matching-head/separate-merger scratch control reproduces both projections without rewriting the task.

### DLG-47 / #78: approved recovery head is outside the original lane's accepted chain

**Observed:** original lane `eeba3694` is completed at `f487232f…`, names delivery PR #78, and has `merge.state=merged` with `reviewedHead=f487232f…` and `chain=[f487232f…]`. It has no `taskLanding`. Its finish entries for both tasks are `already-done`. The first separate merger, `2348d057`, failed the merge gate and closed without merging. Recovery lane `68bfda89` starts at `baseRef=f487232f…`, commits `e5c5cddd…`, passes review, and then runs the pinned merge command in its merger stage. Its delivery target also names #78. It has a valid PR landing receipt for **its own** `e5c5cddd…` head.

Read-only `git merge-base --is-ancestor f487232f… e5c5cddd…` exited 0. The intervening diff is one test file, four changed lines: an imported type and a fixture tuple annotation. This is an approved continuation of the same PR, not an unrelated merged sibling.

**Exact rejection:** `taskLanding.ts:190–193` requires the PR head to equal the original lane head, or to belong to that lane's recorded `merge.chain` while `reviewedHead` equals its head. `e5c5cddd…` satisfies neither. The original therefore receives no receipt at `:216–217`. `:197–203` attempts Git replay **only when no PR resolves**; it is not a fallback after this PR-head mismatch. The readiness reader at `:204–210` does not create landing evidence. The recovery lane passes the exact-head branch, but `taskFinish.ts:197` correctly refuses to let that sibling proof erase the original outstanding obligation.

**Measured further limit:** replaying the real original head against #78's squash in the isolated bare clone returned null; replaying the final recovery head succeeded. `src/lib/forge/batchLanding.ts:33–37` demands that replay of the original head onto the landing parent equal the **entire** landing tree. The approved type follow-up makes those trees differ. Thus “try `verifyGitLanding` after any mismatch” is insufficient. No actual replay failure on the original live PR path is claimed: that path never calls replay under these inputs.

### DLG-42 / #74: archived matching delivery caught up during the audit

**Observed:** implementation `39f64b2c` and separate no-change merger `a83bcb16` are in `pipelines_archive`. The implementation has delivery PR #74, `merge.state=merged`, `reviewedHead=8b390ee2…`, `chain=[8b390ee2…]`, but no landing receipt. Its old move receipt is `moved` at 2026-11-14T19:56:04.020Z. The merger's unchanged head equals its base and its receipt is `already-done`; its report records the actual #74 merge. GitHub still reports exactly `8b390ee2…` as the merged PR head. At 12:02:38Z the implementation still had no receipt.

**Exact path:** the ordinary auto-merge sweep loads hot lanes (`src/lib/pipelines/controller.ts:139`; `autoMerge.ts:1352–1355`) and terminal merged records are not ordinary live merge work (`autoMerge.ts:1416`). It does not backfill this archived lane's old merge record. The dedicated observer receives hot **and archived** rows through `autoMerge.ts:1929` and `src/lib/pipelines/store.ts:2566–2572`; archive omission is not the defect. Until that observer obtains and persists #74's matching PR receipt at `taskLanding.ts:179–193,222–227`, `taskFinish.ts:197,271–276` produces unverified. There is no input-level head/base reason for this PR path to reject; isolated replay of its real squash also succeeds.

A scratch queue probe used normalized copies of 162 stored lane records, preserving hot-then-archive order and relevant completion fields, replacing repository identities/paths, with stubbed forge reads and no published-prototype override. It found 62 outstanding entries; `39f64b2c` was entry 51. The real observer selected PR #74 for the first time on **pass 26**. This demonstrates why a correct older merge can stay unverified during bounded catch-up. It is not a measurement of the live process's exact queue position or elapsed time: rows can change, no-PR calls have variable latency, and prototype exemptions may differ. Because failed reads are swallowed (`taskLanding.ts:195`) and due-state is in memory (`:109,167`), the records cannot distinguish “not yet selected” from an earlier transient read failure. At 12:06:04Z, a new read-only SQLite transaction found the archived lane had acquired `taskLanding={source:"pr",head:8b390ee2…,commit:622b7ffd…,baseBranch:"main",method:"pr",prNumber:74}`. A fresh MCP task read returned Done / Merged. Its stored status, Done time and finish receipts were unchanged. Thus live archived receipt persistence and task projection actually converged; this was not a persistent squash/replay failure. The exact earlier selection time remains unrecorded.

### DLG-19 corroborating classification defect

A task read still returned `completionBasis=no-code`. Its implementation lane `3d851814` is **closed**, carries PR #54 and real writer commits; its separate merger `5824962c` is completed, internal and unchanged from its base. `taskFinish.ts:194` considers only completed deliveries, excludes the closed implementation, and `:223` finds the no-code merger. This explains the label without implying the feature contained no code. A forward fix must distinguish delivered-and-closed implementation from discarded work, preserving report-only policy.

## Stored status, repair and what reverting actually does

Read-only raw SQLite inspection at 11:56:39Z found:

| Task | Raw stored status | Raw Done time UTC | Status provenance | Effective read |
| --- | --- | --- | --- | --- |
| DLG-52 | done | 2026-11-19 10:05:39.803 | no `statusBy` | initially assigned/ready, then done/merged |
| DLG-47 | done | 2026-11-18 19:17:37.065 | agent Done from assigned at that time | assigned/ready/unverified |
| DLG-42 | done | 2026-11-14 19:56:03.997 | no `statusBy` | initially assigned/ready, then done/merged by 12:06:04Z |

The three raw rows retained `doneAdmissions`. Their original update times were unchanged. At 11:56:39Z, 11:59:07Z, 12:02:38Z and the final 12:06:04Z inspection, the task collection contained neither `m:done-means-merged-v2` nor `m:done-means-merged-v2-cursor`. The corresponding queries found zero task records with `statusBy.actor.role=completion-correction`; the 11:59:07Z and 12:06:04Z queries found zero reclassified finish entries across the two pipeline collections. These are bounded observations, not a promise that the running repair will never write.

The durable path **does exist**. `src/lib/tasks/doneMeansMergedMigration.ts:8–10` names version **v2**, although the original design described v1. `:89–105` cooperatively bootstraps indexes and advances 32 task ids per batch. It runs after the observer, not as a synchronous part of MCP reads. `:112–130` revalidates projected correction and writes assigned or blocked, with actor `completion-correction`; the ordinary task helper clears Done metadata. `:139–146` marks old moved finish receipts `reclassifiedAt`. `:150–155` writes the cursor and completion marker. Subsequent changed tasks/lanes can still enqueue after initial completion. Do not delete markers as a speculative repair.

Revert consequences:

- For these sampled raw Done rows, reverting #79 removes the immediate demotion/proof requirement. The parent board logic preserves an already stored Done (`c63761a2^:src/lib/attention/finishedWork.ts`, `deriveTaskStatus`'s first guard). It would restore their pre-feature completion placement **if those rows remain as inspected**. The verification receipts already written remain extra persisted facts; old code does not use them to demand proof.
- If the repair has meanwhile changed a row to assigned/blocked and cleared `doneAt`/`doneAdmissions`, reverting source does not restore those values. Old merged-on-read derivation might put some such rows back in Done, but its operator/status timestamps, open-lane/worker and PR gates can prevent that. Restoring the previous stored record would require a separately authorized, provenance-aware state repair.
- `taskLanding`, `taskFinishes.reclassifiedAt`, v2 cursor/marker and correction actors survive a source revert. The old finish-state reader treats any finish entry as finished and ignores reclassification (`c63761a2^:src/lib/pipelines/taskFinish.ts`, `pipelineTaskFinishState`); therefore a corrected stored task is not guaranteed to be automatically finished again. A later reintroduction also sees the retained v2 marker.
- A revert restores the former no-PR completion behavior too, including the original false-Done defect for in-flight merges. It is a mitigation, not satisfaction of the originating requirement.

Conclusion on rollback: **conditionally effective for the sampled display at the inspection times; not sufficient as a general restoration guarantee**. Re-read raw status actors, Done metadata, correction receipts and markers immediately before any authorized rollback. This stage authorizes no rollback or state mutation.

## Smallest correct forward fix

Keep the shared completion rule and per-delivery proof. Do not restore “any merged sibling finishes the task”, trust merger prose, infer success from `finishesTask`, or classify internal publication as no-code.

1. **Certify approved continuations of the same delivery.** Extend the observer's accepted PR-head relation at `taskLanding.ts:190` and the equivalent `observedPrLanding` gate at `autoMerge.ts:541–545`. Reuse recorded delivery identities, base/head provenance and passed review evidence to connect an original approved head to a completed, approved recovery head for the same PR/repository/integration base. For this case the recovery's pinned base is exactly the original head, its final approved head is GitHub's final PR head, and it has its own matching receipt. Verify the Git ancestry in scratch as corroboration. Task overlap or ancestry alone is insufficient: require the authoritative continuation and its final review/finite-gate disposition, reject ambiguous/unapproved successors, and revalidate both lane identities/revisions and PR head/base after awaits. The approved continuation may intentionally alter the original patch, so certify the **final approved delivery**, rather than asserting byte equality of every earlier revision. Persist a receipt for each discharged original obligation, bound to its original approved head and actual landing commit. No fake `merge.state`, invented merge date or operator status is needed.

   This is the existing accepted `merge.chain` concept extended across lanes. The existing `mergeSuccessor` helper (`src/lib/pipelines/mergeSuccessor.ts:20–65`) is only an owner/admission hint: it requires ownership epochs and completed merge state that this recovery does not necessarily carry, and is not evidence by itself. Do not silently remove the original obligation or trust the recovery's own receipt without proving this relation. The receipt can use the existing shape, because the observer owns certification; if an explicit successor-head/path field is added for auditability, update `TaskLanding`, its validator and the SQLite completion-facts/fence projection together.

2. **Use replay for actual rewritten deliveries, with an available landing candidate.** For an original head which is itself the final approved delivery but lacks an exact PR-head/recorded-chain match, allow a bounded Git verification attempt using the authenticated PR merge commit or a verified related landing. Preserve repository/base/head and current-tip fences. Try eligible candidates within the budget rather than only `candidates[0]` (`taskLanding.ts:198–202`). Retain existing whole-tree/reverse-patch checks for this case. This handles no-PR or rewritten delivery; it does not replace item 1 for approved follow-up changes. If a tool's parent/merge output contains no structured commit, reconcile the known delivery PR rather than parse report prose.

3. **Make initial reconciliation converge before calling old genuine merges obsolete.** Use the existing outstanding index to prioritize known merged PRs missing proof, including archive owners, within the existing bounded work budget and fair rotation. Persist a matching receipt in the existing PR observer when it already has the authoritative result; do not require another full ordinary merge cycle just to observe a queued receipt. Keep board reads pure and asynchronous. Let repair distinguish verification pending/unavailable from a settled obsolete automatic completion before rewriting genuine legacy Done. No new background service, full-history per-request scan, task status enum or merge-permission change is justified. As a nonblocking follow-up, expose bounded per-lane last observation/outcome diagnostics so “not yet checked”, “head mismatch” and “read unavailable” can be audited without inventing a merge claim. No performance improvement is claimed here.

4. **Include delivered-and-closed code, preserve discarded/no-code outcomes.** Correct the completion delivery classification at `taskFinish.ts:194` for a closed lane with approved delivery evidence that actually landed (DLG-19 shape). Do not make every closed/discarded lane an obligation. Test the no-change merger beside a closed code delivery, and keep existing genuine report/prototype/operator completion exemptions.

Shared paths to check during implementation: observer and ordinary/external PR reconciliation produce receipts; direct Git verification produces Git receipts; `TaskLanding`/pipeline store decode and hot/archive mutation preserve them; `taskCompletion`/task finisher consume them; `taskCompletionFence`, `TaskCompletionSelection` SQL facts, REST/MCP task projections, board/attention derivation and repair consume copies. Clone/reopen/head/base changes must still invalidate proof. A new receipt field requires updates to each copy/validator, not only the producer. The standalone `merge-pr.ts` path (`scripts/merge-pr.ts:75–104`) gates and squash-merges GitHub but writes no Delegatus landing receipt, which is why asynchronous reconciliation must support this history shape.

Acceptance: the three named task histories resolve Merged after bounded background reconciliation, both #78 original obligations and its approved recovery are discharged, a closed landed code implementation is not labelled no-code, and unmerged/newly resumed/unapproved or unrelated work stays out of Done. MCP/REST filters and board columns must agree. Re-run the real-history calibration in scratch before enabling durable correction, then verify the projected result through read-only task reads. Do not invoke a live manual verifier as a substitute for automatic convergence.

## Regression and validation

The self-contained test below was run in the scratch source export at the audit revision. It uses invented records shaped like this board's implementation → separate merger → approved recovery history. It mutates only fixture memory and scratch Git repositories. No fixture contains a live identity, transcript or home path.

Command, with the stage's pinned `gate-slot.sh` runner and isolated environment: `bun test audit-history.test.ts`. The recorded check's terminal result was **exit 1: 3 passed, 1 failed, 12 assertions**. The expected failure is the last assertion in “approved recovery advances same PR”: expected Done/Merged, received Assigned/Ready with the original delivery outstanding. The matching-head/separate-merger control, bounded older-entry rotation and replay calibration passed. The failing assertion is the forward-fix acceptance, not a test error to waive.

A separate recorded queue probe exited 0: 162 normalized lane rows, 62 outstanding without prototype overrides, PR #74 first read on pass 26 (58 stubbed forge/readiness calls through that pass). This measures fixture ordering, not production speed.

A separate recorded real-Git calibration exited 0:

| Scratch input head → known landing | `verifyGitLanding` result |
| --- | --- |
| #80 approved head → #80 squash | replay |
| #74 approved head → #74 squash | replay |
| #78 final approved recovery head → #78 squash | replay |
| #78 original head → #78 combined squash | null |

The three known-good final-delivery controls passed (3/3) before interpreting the original-head result. Both the synthetic additive follow-up and the real #78 follow-up reproduce the exact-tree limitation. No assertion about later patch survival beyond the copied base revision is made. The recorded checks used fresh logs and each was joined once with `wait_for_check`; the terminal exit records were read. Report publication privacy with required known-value fingerprints and whitespace validation passed. The assigned checkout remained at the source revision, with only this declared report added.

Promote this fixture into the existing `src/lib/forge/taskLanding.test.ts` and completion integration tests when implementing the fix. Extend it to real Git ancestry and durable approved-continuation facts; the changed head alone must continue to fail when it has no such approval. Add negative cases for unrelated merged siblings, unapproved/reset/reopened heads, wrong repository/base, reverted/partial changes without an approved replacement, decision waits and restarted/archived reconciliation. Verify status/openOnly pagination, stored repair markers and operator reopen fences through the existing integration tests. Do not weaken the original wrong-head negative test without adding the continuation proof.

```ts
import { expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { observeTaskLandings, verifyGitLanding } from './src/lib/forge/taskLanding';
import { taskCompletion } from './src/lib/pipelines/taskFinish';
import type { AutoMergePorts } from './src/lib/forge/autoMerge';
import type { Pipeline } from './src/lib/pipelines/types';
import type { BoardTask } from './src/lib/tasks/types';
const H='a'.repeat(40), R='b'.repeat(40), B='c'.repeat(40), M='d'.repeat(40);
const END='2026-11-18T10:00:00Z', DONE='2026-11-18T10:01:00Z';
function lane(id:string,head=H):Pipeline { return {id,project:'fixture',repoDir:'fixture-repo',state:'completed',branch:id,baseBranch:'main',baseRef:B,lastPassedCommit:head,taskIds:['task'],stages:[],runs:[],closedAt:END,delivery:{target:{remote:'https://github.com/acme/atlas.git',branch:'refs/heads/'+id,pr:7},disposition:'owner'}} as unknown as Pipeline; }
function task():BoardTask { return {id:'task',project:'fixture',text:'Deliver feature',status:'done',statusBy:{actor:{kind:'agent',role:'worker',conversationId:null},from:'assigned',at:DONE},doneAt:DONE,updatedAt:DONE,createdAt:END,assignments:[],placement:'unplaced'} as BoardTask; }
function portsFor(initial:Pipeline[],finalHead=H) {
 let rows=initial; const calls:string[][]=[];
 const ports={loadPipelines:()=>rows,now:()=>Date.parse(DONE),pullRequestOf:(l:Pipeline)=>({repository:'acme/atlas',number:7}),run:async(args:string[])=>{calls.push(args);return JSON.stringify({state:'MERGED',headRefOid:finalHead,baseRefName:'main',mergeCommit:{oid:M},mergedAt:DONE});},mutate:async(id:string,change:(p:Pipeline)=>boolean)=>{const next=structuredClone(rows.find(p=>p.id===id)!);if(!change(next))return false;rows=rows.map(p=>p.id===id?next:p);return true;}} as unknown as AutoMergePorts;
 return {ports,calls,rows:()=>rows};
}
test('matching PR plus separate no-change merger eventually restores Merged without changing stored task',async()=>{
 const implementation=lane('implementation');
 const merger=lane('merger',B);delete merger.delivery;
 const fixture=portsFor([implementation,merger]);
 fixture.ports.pullRequestOf=p=>p.id==='implementation'?{repository:'acme/atlas',number:7}:null;
 const stored=task(),before=JSON.stringify(stored);
 expect(taskCompletion(stored,fixture.rows(),{prState:p=>p.id==='implementation'?'merged':null})).toMatchObject({status:'assigned',column:'ready',completionBasis:'unfinished',mergeProgress:{state:'unverified',reason:null}});
 await observeTaskLandings(fixture.ports);
 expect(fixture.rows()[0].taskLanding).toMatchObject({head:H,commit:M,source:'pr'});
 expect(taskCompletion(stored,fixture.rows())).toMatchObject({status:'done',column:'done',completionBasis:'merged'});
 expect(JSON.stringify(stored)).toBe(before);
});
test('approved recovery advances same PR: recovery proof leaves original delivery unverified (regression)',async()=>{
 const implementation=lane('implementation'), recovery=lane('recovery',R);
 const fixture=portsFor([implementation,recovery],R);
 await observeTaskLandings(fixture.ports);
 expect(fixture.rows()[1].taskLanding).toMatchObject({head:R,commit:M});
 expect(fixture.rows()[0].taskLanding).toBeUndefined();
 expect(taskCompletion(task(),fixture.rows(),{prState:()=> 'merged'})).toMatchObject({status:'done',column:'done',completionBasis:'merged'});
});
test('older matching PR rotates through bounded outstanding queue',async()=>{
 const rows=Array.from({length:8},(_,i)=>lane('owner-'+i));
 const fixture=portsFor(rows);
 fixture.ports.pullRequestOf=p=>({repository:'acme/atlas',number:Number(p.id.split('-')[1])+1});
 await observeTaskLandings(fixture.ports);
 expect(fixture.rows()[7].taskLanding).toBeUndefined();
 for(let i=0;i<3;i++)await observeTaskLandings(fixture.ports);
 expect(fixture.rows()[7].taskLanding).toMatchObject({head:H,commit:M});
});
test('whole-tree replay control passes but adding approved follow-up makes original exact-tree replay reject',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'history-graph-'));
 const git=(...args:string[])=>execFileSync('git',['-c','core.hooksPath=/dev/null','-c','user.name=Fixture','-c',`user.email=${['fixture','example.invalid'].join('@')}`,'-c','commit.gpgsign=false',...args],{cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 try {
 git('init','-b','main');fs.writeFileSync(path.join(root,'base.txt'),'base\n');git('add','.');git('commit','-m','Base');const base=git('rev-parse','HEAD');
 git('checkout','-b','delivery');fs.writeFileSync(path.join(root,'feature.txt'),'feature\n');git('add','.');git('commit','-m','Feature');const head=git('rev-parse','HEAD');
 git('branch','original',head);git('checkout','main');git('merge','--squash','original');git('commit','-m','Land original');const firstLanding=git('rev-parse','HEAD');
 const original={...lane('delivery',head),repoDir:root,baseRef:base};delete original.delivery;
 expect(await verifyGitLanding(original,[original],firstLanding)).toMatchObject({method:'replay'});
 git('reset','--hard',base);git('checkout','delivery');fs.writeFileSync(path.join(root,'followup.txt'),'approved follow-up\n');git('add','.');git('commit','-m','Follow-up');const recoveryHead=git('rev-parse','HEAD');
 git('checkout','main');git('merge','--squash','delivery');git('commit','-m','Land combined delivery');const landing=git('rev-parse','HEAD');
 const recovered={...original,lastPassedCommit:recoveryHead};
 expect(await verifyGitLanding(recovered,[recovered],landing)).toMatchObject({method:'replay'});
 expect(await verifyGitLanding(original,[original],landing)).toBeNull();
 } finally {fs.rmSync(root,{recursive:true,force:true});}
});
```

## Deferred — not currently justified

- Product implementation, live receipt repair, status restoration, revert, merge, deployment or manual `verify-task-merge`: outside this read-only report.
- A new durable Ready/Merging task-status enum, a general delivery dependency system, a new service or a separate verifier library: existing completion/receipt/observer paths suffice.
- Changing report-only/prototype/operator Done policy: preserve it. DLG-19 is a code-delivery classification error, not evidence for a new no-code policy.
- A complete census of affected tasks or other boards: list pagination reset while completion generations changed, and this audit makes no exact “25 tasks” or cross-board count claim.
- Live per-attempt network forensics and performance guarantees: no retained per-lane observation outcomes establish them; add bounded diagnostics in the fix instead of inferring failures from missing receipts.
