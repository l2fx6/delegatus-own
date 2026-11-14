# Where lane wall time goes — November 2026

Originating requirement, 2026-11-13, operator goal relayed in the pinned audit task: make the Delegatus harness faster while preserving quality. A board scrolling change prompted the audit because rendered verification took much longer than expected. This is a paraphrase; private conversation quotations are intentionally omitted.

**Coverage:** The accepted census is a bounded, task-linked sample of 26 completed and 9 closed lanes, with 151 retained attempt rows. `list_pipelines` was not available to this stage, so task links supplied the discovery boundary; this sample is accepted as sufficient to rank the speedups.

**Coverage limitation:** this report measures every completed lane discoverable through this stage's task records and local branch cross-check, but it cannot certify the requested exhaustive seven-day census. The stage's MCP catalog does not expose `list_pipelines`; its normal HTTP MCP endpoint refused the attempted read with HTTP 403, access key required. No live state files were read. An authorized `list_pipelines` read is needed to finish the census, particularly for lanes without retained task links. The findings and rankings below are a measured, bounded audit, not a claim that the missing lanes cost nothing.

## Measurement boundary and method

- Frozen completion window: **2026-11-07T00:12:32.141Z through 2026-11-14T00:12:32.141Z**, the audit lane `63f0c17f/audit#1` creation time minus seven days through creation. All times below are UTC; durations are minutes, calculated from milliseconds before rounding.
- Inspected checkout: `93d488a6d0b23c6743c43d25589025581bdae021`. Record retrieval took place on 2026-11-14 after the boundary. A later completion is excluded even if it appeared during retrieval.
- `list_tasks` for this project, with `updatedSince` at the lower boundary and `limit:200`, returned all 27 matching tasks, `hasMore:false`. The full `get_task` record for the Agents release supplied the lane omitted by the compact task's lane-id cap. Combined task links identified 41 lanes, matching the 41 local pipeline branch suffixes. Branches are only a cross-check; they cannot prove that an archived or deleted lane is absent.
- Read all discovered lanes with `get_pipeline(full:true)`, then `get_pipeline(pipelineId,stageId,attempt)` for every retained attempt. The completed and closed cohorts' attempt start/end/state fields agreed between both reads. The completed-state cohort has 83 attempt records; the closed cohort has 68, including unstarted pending slots. These counts refer to the lane/stage rows in Appendix A.
- At the frozen boundary, the discoverable set contains **26 completed lanes** (Table 1), **9 closed lanes** (Table 2), and 6 unfinished lanes: `cadc1f75/build,review`, `ec4e3eb7/build,review`, `1c0423a7/build`, `903b5faf/build`, `c737f2db/build`, and this `63f0c17f/audit`. `cadc1f75` completed later, at 2026-11-14T00:13:51.968Z, so it remains outside the frozen cohort.
- Opened orchestrator and stage transcripts only through `conversation_messages`. Retained `list_pipelines` answers in those transcripts confirm individual lane states but are mostly filtered reads, not an exhaustive census. For example, the answer at 2026-11-13T23:41:01.371Z names `c7a5ca5a`, `05a2fa95`, and `d8f1e603`; the answer at 2026-11-13T21:10:34.472Z places `3d851814` in its visual stage. A later orchestrator's open-lane read at 2026-11-13T23:04:39.475Z returned no open lanes at that time.
- Earlier-answer search: project-scoped and unscoped transcript searches for lane delays, captures and wall time; memory searches for capture performance and lane wall time returned no relevant memory. The earlier repository audit `docs/audits/privacy-gate-and-test-cost.md` was read and checked against current code. Its October gate/hosted-CI assumptions are historical, not this report's current policy.
- No audit report path existed in Git history. No inspected open branch diff touches this declared output. Product sources, pipeline metadata, branches and services were not changed.

### What the clocks mean

**Lane wall time** is `closedAt - createdAt`, including setup, execution, pauses, decisions and final settlement. **Stage elapsed** is `completedAt - startedAt`. It is the best available per-role upper bound for agent work, but includes tool execution, waiting, account-limit recovery and some settlement. It is **not** CPU time or active model time.

**Residual** is lane wall time minus the union of complete stage intervals, clipped to the lane boundary. With complete, non-overlapping records, residual equals initial setup + stage handoffs + final settlement. With a missing end, residual also contains the unmeasured part of that attempt. It must not all be called controller latency.

Appendix A gives every attempt's role, timestamps, state, verdict and retry markers. Appendix B gives every adjacent start/end gap separately, including negative gaps that expose stale overlapping records. Merger elapsed is shown as its own stage; no merge lane is silently counted again in its source lane.

## Measured completed lanes

Table 1. Each row names a completed lane; its stages are in Appendix A. Stage sum includes all retries with both timestamps. Review starts / verdicts counts launched reviewer attempts versus actual pass/fail review judgments, so an infrastructure restart is not mistaken for an independent review round. A completed lane is a controller state, not proof that its final reviewer passed.

| Lane | Scope / category | Lane wall | Stage sum | Residual | Review starts / verdicts |
| --- | --- | ---: | ---: | ---: | ---: |
| `f0bd71bc` | Agents entity: design the structure (docs) | 38.56 | 33.12 | 5.43 | 0 / 0 |
| `e61d8570` | Agents 1a: final fixes before merge (#39) (backend) | 352.41 | 346.76 | 5.65 | 2 / 1 |
| `05a2fa95` | Agents 1b: sidebar section, agent page, New conversation (ui) | 636.83 | 440.85 | 195.98* | 2 / 2 |
| `0accd465` | Fix tests already failing on main (backend) | 13.01 | 10.36 | 2.66 | 1 / 1 |
| `d8f1e603` | Agents 1f: agent memory (backend) (backend) | 387.12 | 197.72 | 189.39 | 3 / 2 |
| `c7a5ca5a` | Agents 1d: asking agents from projects and orchestrators (backend) | 505.51 | 310.85 | 194.66 | 3 / 3 |
| `90b3b080` | Merge PR #41 through the merge gate (12 GiB) (merge) | 3.53 | 3.50 | 0.03 | 0 / 0 |
| `ff2fe8a8` | Merge Agents PRs #43 and #44 through the merge gate (merge) | 10.60 | 10.57 | 0.03 | 0 / 0 |
| `335684b6` | Ready To Merge fix: correct rule e wording in the board-columns doc (docs) | 7.93 | 1.19 | 6.74 | 1 / 1 |
| `4948f039` | Agents 1c: release finished runs' knowledge copies (extra round) (backend) | 22.46 | 17.44 | 5.02 | 1 / 1 |
| `1d3852ad` | Merge PR #42 through the merge gate (merge) | 4.36 | 3.57 | 0.79 | 0 / 0 |
| `86cdc048` | Agents: Knowledge and Memory tabs on the agent page (ui) | 604.44 | 462.96 | 141.48 | 4 / 4 |
| `d9b25402` | Agents: feed_agent MCP tool (backend) | 50.86 | 45.11 | 5.75 | 2 / 2 |
| `cd9a9e14` | Merge PR #47 (feed_agent) through the merge gate (merge) | 2.26 | 2.23 | 0.03 | 0 / 0 |
| `af7b0910` | Merge PR #46 (Knowledge and Memory tabs) through the merge gate (merge) | 2.96 | 2.92 | 0.03 | 0 / 0 |
| `9220a2fc` | Agents 1e: fix the last review findings and sync with main (backend) | 29.56 | 26.00 | 3.56 | 1 / 1 |
| `f5ef752a` | Merge PR #48 (Agents 1e) through the merge gate (merge) | 5.14 | 5.11 | 0.03 | 0 / 0 |
| `40e78a88` | Merge PR #49 (knowledge copies without following links) (merge) | 2.75 | 2.72 | 0.03 | 0 / 0 |
| `d873efeb` | Support Codex CLI 0.167 (backend) | 46.69 | 44.12 | 2.57 | 1 / 1 |
| `196317d4` | Refused stage report can be retried with the same key (backend) | 32.40 | 27.60 | 4.80 | 1 / 1 |
| `dcdfbc66` | Fix 17 tests failing on main (backend) | 64.28 | 50.97 | 13.31 | 1 / 1 |
| `4eadd1af` | Merge PRs #50, #51 and #52 through the merge gate (merge) | 16.96 | 16.92 | 0.04 | 0 / 0 |
| `0aef12c0` | Click a task code on a card to copy it (ui) | 33.73 | 29.42 | 4.30 | 2 / 2 |
| `c115e253` | Merge PR #53 (copy task code) through the merge gate (merge) | 4.18 | 4.15 | 0.03 | 0 / 0 |
| `5824962c` | Merge PR #54 (board single scroll) through the merge gate (merge) | 3.20 | 3.15 | 0.05 | 0 / 0 |
| `b0608ffc` | Stop the false unmerged-lane alarm for squash-merged lanes (backend) | 23.31 | 19.93 | 3.38 | 2 / 2 |

For Table 1's complete lane set, wall totals **2905.02**, complete stage intervals total **2119.25**, and residual totals **785.78**. These are summed lane-minutes; overlapping lanes mean this is not elapsed machine time. In `05a2fa95/build#1`, the end is missing: the next attempt starts **184.29** minutes later, so up to that much of its **195.98** residual may belong to that attempt. It is not a measured 195.98-minute handoff.

### Totals and medians by kind of work

The requested UI/backend/docs groups are work categories, not a measured size scale. Feature breadth and operational failures differ substantially. Merge/control lanes are separated so short merge-only jobs do not depress the backend median.

| Cohort (all lane ids) | Lanes | Total wall | Median wall and contributing lane(s) | Complete stage sum | Residual |
| --- | ---: | ---: | --- | ---: | ---: |
| ui: `05a2fa95`, `86cdc048`, `0aef12c0` | 3 | 1274.99 | 604.44; `86cdc048` (604.44) | 933.23 | 341.76 |
| backend: `b0608ffc`, `dcdfbc66`, `d873efeb`, `196317d4`, `4948f039`, `9220a2fc`, `c7a5ca5a`, `d8f1e603`, `d9b25402`, `e61d8570`, `0accd465` | 11 | 1527.60 | 46.69; `d873efeb` (46.69) | 1096.86 | 430.74 |
| docs: `f0bd71bc`, `335684b6` | 2 | 46.48 | 23.24; `335684b6` (7.93), `f0bd71bc` (38.56) | 34.31 | 12.17 |
| merge: `5824962c`, `c115e253`, `4eadd1af`, `40e78a88`, `af7b0910`, `cd9a9e14`, `f5ef752a`, `1d3852ad`, `90b3b080`, `ff2fe8a8` | 10 | 55.94 | 3.86; `90b3b080` (3.53), `c115e253` (4.18) | 54.84 | 1.10 |

The small completed UI example is `0aef12c0/build,review,fix`: **33.73** minutes. The two larger UI feature lanes, `05a2fa95` and `86cdc048`, have a median wall of **620.63** minutes, calculated as (636.83 + 604.44) / 2. Neither is a useful forecast for a small card change. The scroll example `3d851814` is closed rather than completed, so it belongs in Table 2, not the successful-UI median.

## Closed lanes and successor work

Table 2 retains costs that a completed-only report would hide. The stage sum can exceed lane wall because old failed launch records remain open over successor attempts. The interval union removes that arithmetic double count; it cannot turn the stale record into active work.

| Lane | Scope | Wall | Raw stage sum | Complete interval union | Residual | Review starts / verdicts |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| `d14df9e8` | Agents 1a: agent record and launch | 137.16 | 243.50 | 137.15 | 0.02 | 4 / 4 |
| `19d2d910` | Agents 1c: knowledge shelf v1 with provenance | 710.76 | 549.36 | 549.36 | 161.40 | 7 / 4 |
| `7447865c` | Finished tasks with an open PR show in Ready To Merge | 386.24 | 653.89 | 386.21 | 0.03 | 3 / 2 |
| `f48962a5` | Merge Agents PRs #45 and #40 (resolve #40's conflict) | 2.36 | 1.18 | 1.18 | 1.18 | 0 / 0 |
| `de28bb11` | Agents 1c: resolve conflict with main and merge #40 | 9.91 | 6.49 | 6.49 | 3.41 | 1 / 1 |
| `978a4815` | Agents 1d: resolve conflicts with main and merge #45 | 190.46 | 69.77 | 69.77 | 120.69 | 2 / 1 |
| `6985d81b` | Agents 1e: work asks in project worktrees | 498.14 | 108.44 | 108.44 | 389.70 | 4 / 4 |
| `fa0c8c10` | Agents: release knowledge copies without following links | 116.32 | 80.41 | 80.41 | 35.91* | 9 / 2 |
| `3d851814` | Board scrolls as one page, not per column | 229.51 | 216.36 | 216.36 | 13.15* | 2 / 2 |

- `d14df9e8/build#1` spans **137.15** minutes and overlaps its successful replacement `build#2` and subsequent reviews/fixes. Its protocol refusal is not evidence of 137.15 minutes of implementation. Similarly `7447865c/build#1` spans **386.21** minutes over its successor work. Their lane walls remain measurable, but role allocations cannot be repaired from the retained clocks alone.
- `fa0c8c10/review#9` has no end; `3d851814/visual#1` also has no end despite lane closure. These are recorded as unknown, not completed working intervals.
- Recovery/successor links prevent treating a closed lane as abandoned work: `d14df9e8 → e61d8570`, `19d2d910 → 4948f039`, `6985d81b → 9220a2fc`, `7447865c → 335684b6`, and `3d851814 → 5824962c/merge`. These are separate recorded lanes; combining their whole wall times would double-count overlaps in some chains.

## Largest measured sinks, before proposing changes

| Order | Lane and stage(s) | Measured minutes | What the record establishes |
| --- | --- | ---: | --- |
| 1 | `e61d8570/review#1` | 334.96 | Ends on an account usage/credit guard. Transcript shows review work through 03:21:06.669Z; termination is at 08:50:06.144Z. The long tail is not measured active review. |
| 2 | `05a2fa95/build#3`; `c7a5ca5a/build#2` | 195.23; 195.15 | Both end on a paused pipeline. They overlap in calendar time and must not be added as machine downtime. |
| 3 | `c7a5ca5a/build#3 → build#4`; `d8f1e603/build#2 → build#3` | 183.73; 180.75 | Long publication/recovery gaps. Retained publication history records type-check refusals, but does not attribute the entire gap to executing checks. |
| 4 | `19d2d910/build#1` | 172.88 | Ends after verdict-recovery checks exhaust, not after a successful build judgment. |
| 5 | `86cdc048/build#2` | 150.14 | Repeated builds, fixture repairs and desktop/phone capture campaigns; detailed below. |
| 6 | `86cdc048/build#1 → build#2` | 134.75 | A provider-retry cancellation followed by a later restart. No proof that the controller spent this whole time provisioning. |
| 7 | `86cdc048/fix#3`; `86cdc048/fix#5` | 71.97; 67.53 | Evidence-driver repair and repeated full campaigns; fix #5 also changes the actual unchanged-result placement. |
| 8 | `3d851814/build#1`; `review#1+#2`; `fix#1+#2` | 78.22; 74.48; 50.68 | The small scroll request expands into behavioral migration, baseline comparisons, screenshots and two real correction rounds. |

The biggest closure-only delay is `6985d81b/review#4 → lane close`, **371.83** minutes after review budget exhaustion. That is a parked-lane lifecycle interval, not 371.83 minutes of reviewer work. Its successor `9220a2fc/fix,review` takes **29.56** minutes of lane wall.

### Publication, controller and provisioning: what can be separated

`dcdfbc66/build#1 → review#1` takes **13.25** minutes. Its publication history records a check deadline at 2026-11-13T13:27:01.847Z and a retry scheduled at 13:28:01.847Z: **1.00** minute of explicit retry backoff. The remainder cannot be partitioned reliably between check execution, queueing, provisioning and controller handling.

`c7a5ca5a/build#3 → build#4` takes **183.73** minutes; publication type refusals are recorded at 17:20:15.178Z and 17:20:59.754Z, after build #3 completes at 17:17:31.264Z. `d8f1e603/build#2 → build#3` takes **180.75** minutes; its history records a type refusal at 14:19:09.564Z and supersession at 17:05:22.637Z. Those event times establish publication/recovery involvement, not 183.73 or 180.75 minutes of gate CPU.

The tiny docs lane `335684b6/docfix#1 → review#1` waits **6.68** minutes while its two stage intervals total only **1.19**. This is a useful handoff investigation target, but no record labels it entirely as a controller tick. Source `src/lib/pipelines/engine.ts` combines recovery, publication, launch and settlement; attempt timestamps do not expose each subphase.

### Screenshot-heavy stages: drivers, counts and repetitions

These counts come from normalized transcript records, not a fresh render. A launch attempt is not necessarily a finished render. A frame, a geometry reading and a whole campaign are different units.

| Lane / stage | Driver and measured work | Repetition evidence |
| --- | --- | --- |
| `86cdc048/build#2` (150.14 min) | `scripts/capture-board-geometry.ts`, agents case; `src/components/mobile/issue1671Evidence.browser.test.tsx`, agents case. Final desktop: **809 frames** at 1440/1280/768 in en/uk and light/dark; final phone: **352 readings** at 390. | At least **17 desktop launch attempts**, **6 application-build launches**, and **7 phone launch attempts** visible in parsed tool calls. Desktop logs run from the first unnumbered launch twice, then desk2 through desk16; phone log1 launches twice, then log2 through log6. Starts are counted, not assumed completions. A large clipped tool call prevents a certified exact upper count. |
| `86cdc048/fix#2` (30.33 min) | Full desktop agents capture produces **809 frames**, then phone capture. | Repairs evidence provenance and recreates both records; desktop success at 03:28:06.548Z. |
| `86cdc048/visual#1` (23.12 min) | Fresh application build, agents desktop **1077 frames**, phone **225 frames**. Adds 1000×700 to desktop sizes in its scratch copy. | Finds missing filter-empty/bounded-memory/edit-refusal states and a clipped rail target. This round found actual coverage defects, so dropping it would reduce quality. |
| `86cdc048/fix#3` (71.97 min) | Desktop agents campaign writes **1125 frames** three times: at 04:25:34.243Z with failures, 04:54:04.525Z and 05:15:38.228Z without reported driver failures. | At least **9 desktop runner starts** plus a separate probe runner. Early restarts repair build/state/capture-directory/browser-library setup. Later repeats repair scroller measurements and fixture data, then check the unchanged-result position. |
| `86cdc048/visual#2` (35.10 min) | Fresh build; desktop **1125 frames**, phone **368 readings**. | A second desktop campaign again writes **1125 frames** solely to probe the unchanged-result position, plus a phone probe. Normal desktop launch 05:37:01.409Z → result 05:49:58.800Z: **12.96 min**; probe launch 05:53:17.114Z → result 06:06:26.275Z: **13.15 min**. These are launch-to-observed-result intervals, including possible queue/wrapper delay. |
| `86cdc048/fix#5` (67.53 min) | Changes unchanged-result placement and its exact-standing visibility checks; complete desktop **1125 frames**, phone **368 readings**. | Full final campaigns remain necessary after the UI changes. Desktop completion observed at 07:13:30.493Z. |
| `86cdc048/visual#3` (28.93 min) | Fresh build; desktop **1125 frames**, phone **368 readings**. | Independent final confirmation of the same named states after the fix. Not interchangeable with looking at a sample of the builder's frames. |
| `05a2fa95/build#5` (13.94 min); `visual#1` (12.31 min) | Desktop agents case: **293 frames** each. Builder phone: **132 readings**; critic phone: **80 frames**. | Both use existing geometry/phone drivers. Counts differ because readings are not identical to screenshots and the critic uses a different desktop size mix. Both stages fetch missing browser tooling into scratch. |
| `3d851814/build#1` (78.22 min) | `src/components/kanban/kanbanBoard.browser.test.tsx`: single-page scrolling, panel independence, anchoring, column dwell, wire routing, launch layout and existing board flows. | Browser work spans first runner start **17:40:35.349Z** through final baseline result **18:50:33.041Z**: **69.96 min** containing edits, probes, waits and renders, not pure screenshot time. The single-scroll group has **8 identified starts**: run1, run2, run4, run5, run8, run13, run20 and run30. |
| `3d851814/fix#1` (15.94 min); `review#2` (37.52 min) | Tabs regression and final single-scroll group; reviewer repeats the **5-case** single-scroll group plus existing compositor/order/steadiness/panel cases. | Full group regenerated after the tabs correction; broad regression work remains partly red on the baseline. |
| `3d851814/fix#2` (34.74 min) | Wire-routing case in the existing kanban driver; **212 layouts** on base versus head. | A narrow wire fix still repeats a broad layout comparison. The retained stage summary states the browser case still throws on both; this is not a clean final browser pass. |

The explicit single-scroll run identifiers make that launch lower bound inspectable. The builder also invokes the animation comparison in a **3 × 2** head/base loop and then **2** further head runs (`3d851814/build#1`, tool-call records at 18:27:50.785Z and 18:32:30.056Z). Those loops support the finding of repeated comparisons; their overlapping execution must not be summed as lane wall time.

For `86cdc048/build#2`, the first desktop launch at **00:47:28.830Z** to the desk12 restart at **01:50:27.644Z** spans **62.98** minutes. Transcript tool calls show repairs to source/version identifiers, fixture size/budget assumptions, project-key validation, selectors, file-chooser handling and menu-scroll synchronization during that interval. This establishes a large *iteration window*. It does not establish that every minute was wasted or that every launch rendered the complete matrix.

For `3d851814/fix#1`, the retained final records at `evidence/board-single-scroll/` identify `ed65e124d8f6456bed91b7c4ee8df8114e47d4c7`: looks has **24 readings** (six layouts × two languages × two themes), desktop and drag **6** each, states **9**, tabs **8**. These are current committed evidence counts attributable to that correction, not a reconstruction of every earlier screenshot.

## Merge phase and time until merging starts

All Table 1 merger lanes use the existing merge gate. The durations are whole merger-stage time, including setup/verification/reporting inside that stage, not stopwatch time of the forge mutation alone.

| Source lane / stages | Merger lane / stage | Gap from source lane closure to merger lane creation | Merger stage |
| --- | --- | ---: | ---: |
| `0aef12c0/build,review,fix` | `c115e253/merge#1` | 178.28 | 4.15 |
| `3d851814/ui-brief,build,review,fix,visual` (closed) | `5824962c/merge#1` | 0.11 | 3.15 |
| `86cdc048/ui-brief,build,review,fix,visual` | `af7b0910/merge#1` | 1.87 | 2.92 |
| `d9b25402/build,review,fix` | `cd9a9e14/merge#1` | 2.15 | 2.23 |
| `9220a2fc/fix,review` | `f5ef752a/merge#1` | 1.73 | 5.11 |
| `05a2fa95/ui-brief,build,review,fix,visual`; `d8f1e603/build,review,fix` | `ff2fe8a8/merge#1` | 27.20; 58.58 | 10.57 shared |
| `196317d4/build,review`; `d873efeb/build,review`; `dcdfbc66/build,review` | `4eadd1af/merge#1` | 109.34; 95.25; 24.52 | 16.92 shared |

The other completed merger stages are `90b3b080/merge#1` **3.50**, `1d3852ad/merge#1` **3.57**, and `40e78a88/merge#1` **2.72**. The shared durations above are counted once in the merger cohort, never once per PR. `978a4815/merge#1` (**10.01**) and `de28bb11/merge#1` (**3.50**) report a passing merge but park on a subsequent publication refusal because the target PR is already merged. Their lane state is closed, so they remain in Table 2. That is completion/publication work after merging, not evidence that the merge failed.

The 178.28-minute `0aef12c0 → c115e253/merge` gap is not proved to be harness delay: merge authorization or operator scheduling may explain it. Keeping that distinction is essential before claiming a speedup.

## Ranked speedups that preserve quality

These are prospective estimates tied to the measured lane/stage, not before/after benchmarks. There is no measured average saving for an arbitrary future lane. Each estimate says the condition under which it applies; the lower bound is zero when the condition does not hold. Savings that remove the same repeat or wait are alternatives, not additive.

### Quick process changes: orchestrator briefs and lane composition

| Rank | Change and file/process area | Expected saving for the named lane, with arithmetic | Quality risk and verification |
| --- | --- | --- | --- |
| P1 | Compose UI lanes as fixture validation → a diagnostic run at one representative width/language/theme → fix → the entire required final matrix. Put this order and exact driver cases in the builder brief. First validate every seeded value against the real store/route validators. Keep the existing final critic and every required final state, width, language and theme. | For a repeat of `86cdc048/build#2`, the observed early desktop iteration window is **62.98 min**. If a diagnostic/fixture pass budgets **10 min** and catches the same seed/selector errors, the scenario saving is **62.98 − 10 = 52.98 min**. This is an avoidable-window estimate, not proof all 52.98 min disappear; range **0–52.98**. | Risk: diagnostic success mistaken for final acceptance. Verify a final matrix manifest names every required combination and the exact head; deliberately invalid fixture values fail before browser launch. Compare repeated equivalent UI lanes' build-stage elapsed and campaign starts, without reducing the final manifest. |
| P2 | When merging is already authorized, compose the merger as the lane's next explicit stage instead of waiting to create a separate merge-only lane. Keep `scripts/merge-pr.ts`, exact-head matching, current review policy and merge settings. If authorization is absent, keep the wait. | For `0aef12c0 → c115e253/merge#1`, conditional saving is **178.28 − 0 = 178.28 min** of inter-lane wait; the existing **4.15 min** merger stage remains. Expected saving is **0** if that gap was an intentional authorization hold. The already-fast comparison `3d851814 → 5824962c/merge#1` has only **0.11 min** to remove. | Risk: merging before permission or against a changed head. Verify the same permission guard refuses an unauthorized merge, changed heads rerun/refuse through the existing gate, and every required review/fix remains before the merger. Do not attribute a human wait to a controller defect. |
| P3 | Preflight browser binary, shared libraries, ffmpeg, short temporary paths, output directory and isolated state before starting a campaign. Reuse supported tooling already provisioned for the stage; do not download/build by trial and error after a long run starts. Existing driver/runner commands only. | `86cdc048/fix#3` first desktop runner starts **04:09:10.313Z**; the environment-corrected runner starts **04:13:33.260Z**: **4.38 min**. With an assumed **0.50 min** preflight, conditional saving is **4.38 − 0.50 = 3.88 min** per similarly cold screenshot stage; **0** when setup already works. | Risk: a different browser or font set changes results. Pin the same browser/library inputs; preflight executes a minimal page and checks the same fonts and capture path. The full final campaign still runs in isolated state. This overlaps C3 below. |
| P4 | Before launching parallel lanes, check the existing allowed account capacity and cooldowns; sequence work or choose a healthy *already allowed* account with the same role/model. Preserve dirty work and recorded verdicts before recovery. Never treat a limit as permission to weaken the role or review. | For `86cdc048/build#1 → build#2`, a healthy allowed account available at the first interruption could reduce the **134.75 min** gap to an assumed **0.50 min** admission: **134.25 min** conditional saving. With no healthy allowed account, expected wall saving is **0**; merely relabeling parked time makes the board clearer but does not finish sooner. | Risk: lost continuity or unauthorized fallback. Verify the continuation keeps the current diff and findings, the same model/role stays selected, disallowed accounts remain refused, and elapsed waits are compared under the same capacity conditions. The records do not prove spare capacity existed, so do not budget this as a guaranteed saving. |

P1 ranks ahead of the larger P2/P4 scenarios because the transcripts directly expose repeated repair/capture cycles. P2/P4 depend on authorization or capacity the historical records do not establish. None of these changes means skipping a failed review or merging without final rendered evidence. The historical scroll lane was closed during visual review; that route is not the proposed faster workflow.

### Code changes, separate from lane composition

| Rank | Change and existing file areas | Expected saving for the named lane, with arithmetic | Quality risk and verification |
| --- | --- | --- | --- |
| C1 | Add diagnostic state/viewport selection to the existing agents case in `scripts/capture-board-geometry.ts` and the agents case in `src/components/mobile/issue1671Evidence.browser.test.tsx`; use the existing kanban case selection for board work. Keep the full campaign as the default final acceptance path. A selected-state record must explicitly declare its partial coverage. No new issue-specific driver. | `86cdc048/visual#2` spends **13.15 min** launching a second entire desktop campaign to measure one unchanged-result position. If a direct selected-state probe budgets **1.00 min**, saving is **13.15 − 1.00 = 12.15 min** per such repeat, range **0–12.15** until timed. Its measured normal campaign was **12.96 min**, so a one-state question really does incur almost the whole-campaign cost. | Risk: missing prerequisites or accepting a partial campaign as complete. Establish the state through its real interaction prerequisites; compare text ranges, clipping and results against the full driver on identical head/data/browser. Run each selected case repeatedly, then a complete final campaign with unchanged coverage. Do not silently remove prerequisite states or locales. |
| C2 | Make this repository's pipeline publication use its privacy-only push policy while retaining the existing full pre-merge gate. Trace `src/lib/pipelines/git.ts:2398–2440` (preparation/transport producer), `scripts/local-gate.ts:81–86,988–995` (plan/default/custody paths), `.githooks/pre-push`, `src/lib/git/publicationCheckReceipt.ts` (receipt consumer), gate caches and `scripts/merge-pr.ts` (final gate). Preserve exact-head/input validation, fresh transport privacy, ownership fences and cleanup deadlines. Do not alter publication policy for other projects by accident. | `d8f1e603/build#2` retains one failed publication envelope of **830206 ms / 60000 = 13.84 min**. Saving is **13.84 − retained privacy/transport time**; with a provisional **0.50 min** retained budget, the conditional estimate is **13.34 min**, range **0–13.84** until replayed. `c7a5ca5a/build#3` retains two envelopes, **(159475 + 36790) / 60000 = 3.27 min**, so the same calculation gives **2.77 min** there. Do not claim the surrounding 180.75/183.73-minute recovery gaps as saved gate execution. | Risk: broken code is published earlier, although the required merge gate still refuses it; custody or privacy could be weakened accidentally. In an isolated publication fixture, a type error may publish a private-data-free branch but must fail the exact-head merge gate. Every privacy/identity/input-change/fence/cleanup refusal must still prevent unsafe publication, including preparation and native transport. Repeat the same captured head/base/inputs before and after, recording privacy and heavy-step spans separately. |
| C3 | Put a common environment preflight at the existing capture entry points (`scripts/capture-board-geometry.ts`, `scripts/capture-directory.ts`, and the shared browser harness). It checks dependencies and a short browser temporary path before fixtures/build work, and reports a bounded actionable refusal. | Same `86cdc048/fix#3` cold-start budget as P3: **4.38 − 0.50 = 3.88 min** conditional saving. **Not additional to P3**. Prefer the process check first; add code only if repeated lanes still miss it. | Risk: over-restricting supported platforms. Exercise the existing Linux/macOS paths, missing-library and missing-ffmpeg cases in isolated state; healthy runs reach the same full matrix. A dependency refusal must occur before the expensive campaign, not suppress a behavioral failure. |

A measurement prerequisite, not a claimed speedup: retain bounded phase events for publication, admission, provider waits, process cut/continuation and final settlement in the existing pipeline attempt/event records and expose them through stage reads. Also make the existing `list_pipelines` read discoverable to an architect doing this audit (`src/lib/mcp/toolVisibility.ts:42`). No new storage key, route or event name is chosen here. Expected execution saving is **0 min** for the measured lanes; it enables a later audit to separate the **13.25 min** `dcdfbc66/build#1 → review#1` handoff and the stale `05a2fa95/build#1` interval without guessing. Check all attempt writers/readers before designing that change.

### Existing mechanisms and a publication-policy exception

`scripts/local-gate.ts:19–21,86,995–998` already places the full gate before merge and describes ordinary pushes as privacy-only. However pipeline publication is a distinct custody path: `publication` is true for publication preparation, transport, or admitted receipt execution, and that path still enables the full steps. The observed type checks in `c7a5ca5a/build#3`, `d8f1e603/build#2`, `05a2fa95/build#5` and `dcdfbc66/build#1` therefore must not be dismissed as obsolete behavior. The timed refusal envelopes in C2 justify investigating this exception, but do not measure its type-check-only duration. Removing the exception must preserve publication custody and privacy; it must not bypass those controls.

Shared dependency installation already exists (`docs/design/pipeline-package-installs.md` and `src/lib/pipelines/worktreeDependencies.ts`). Do not add another dependency cache on the assumption every launch installs a private graph. The reviewed CLI pin correction is also already represented by `d873efeb/build,review`; stale protocol-error intervals from `d14df9e8/build#1` and `7447865c/build#1` are not evidence that the current pin still needs that same fix.

## What could not be measured

1. **Every lane in the requested seven days.** Fresh `list_pipelines` is missing from this stage's tool surface; the HTTP read lacked the perimeter credential. Task/branch discovery cannot find taskless, archived or deleted lanes. The measured terminal cohorts only cover discoveries created on November 12–13. Git history includes earlier November 7–10 changes, but a commit is not a pipeline timing record. No earlier lane is assumed absent, and no seven-day population total is claimed.
2. **Active agent work versus waiting inside a stage.** Attempt start/end clocks are not model/CPU spans. Provider guards, pauses, transcript recovery, rendering and other tools share those intervals. This prevents reporting a true active-work median or converting the table to cost.
3. **Ends of `05a2fa95/build#1`, `fa0c8c10/review#9`, and `3d851814/visual#1`.** The stage API returns null ends. No transcript message time is substituted for a missing completion clock.
4. **Clean role allocation for overlapping stale records.** `d14df9e8/build#1` and `7447865c/build#1` overlap successors and end just after lane closure. The raw sum is retained, union arithmetic is shown, and active roles remain unknown during those overlaps.
5. **An exact publication/controller/provisioning split.** Appendix B measures handoffs; sparse recovery events identify causes and occasional scheduled waits but not contiguous phase spans. No handoff is labeled entirely as a controller tick.
6. **Exact capture/render totals for every launch.** Some commands start a browser and fail in setup or on an early state; large normalized records can be clipped. Failed output may be overwritten. The report distinguishes observed launch lower bounds, completed campaign summaries, screenshots and geometry readings. It does not equate the 17 desktop starts in `86cdc048/build#2` with 17 complete 809-frame campaigns.
7. **Forge-action-only merge time and deployment time.** Merger stage time is measured. A work-link `checkedAt` is a read clock, not `mergedAt`; it is never used as a merge event. Deployment is outside the lane-completion clock and this report's speed estimates.
8. **Guaranteed future minutes saved or a quality-neutral benchmark.** No product change or experimental replay was authorized. The estimates use named historical windows with explicit assumptions; they need comparable repeated runs before being advertised as gains. Counts of defects found support retaining reviews, not removing them.
9. **An independent lane-size scale.** No agreed size metric exists in the brief. The category totals and the small-versus-feature UI examples are supplied instead of inventing a regression between lines changed and time.

To finish the census, rerun this stage with the ordinary read-only `list_pipelines` capability available, enumerate all project lanes with `includeClosed:true` through the last cursor **without a creation-time filter**, then filter by terminal completion time. This includes lanes created before the seven-day window but completed inside it. Reuse this report's stage arithmetic and add any missing lanes; do not replace unavailable values with zero.

## Deferred — not currently justified

- Fewer reviews, skipping the visual critic, dropping Ukrainian/dark/intermediate widths, accepting a failed final rendered case, or bypassing the merge gate. The measured visual rounds found real defects.
- Whole-program test sweeps in stages or another capture driver. Existing rules already require touched test paths, isolated state and existing drivers.
- New shared build/evidence caches before measuring the exact duplicate input/head/environment sets. A cache adds invalidation and trust work; targeted diagnostic runs are simpler.
- Aggressively shortening controller ticks or removing retry backoff based solely on handoff gaps. Publication, provider and human waits have not been separated.
- Broad provider recovery rewrites, telemetry infrastructure, a new scheduler or an ADR. This audit authorizes no implementation; any follow-up requires an accepted workstream and a measured narrow problem.
- Treating the oldest protocol failures, the historical October audit's hosted checks, or duplicated shared merge time as current measured optimization opportunities.

## Verification of this report

All cohort arithmetic is generated from the tool-returned attempt timestamps and independently reconciled against lane walls. Every per-attempt stage start/end/state in the terminal cohorts was checked through `get_pipeline(stageId,attempt)` against the full record; no mismatch was found. A separate read of Appendix A recomputed all recorded elapsed values and all Table 1 stage totals: 151 attempt rows across the 35 named terminal lanes reconcile. Private transcript quotations, account labels, remote URLs and home paths are omitted. The repository publication privacy scanner passed with the required committed fingerprint catalog in isolated state. No product tests, build, service restart or live-state read is part of this documentation-only audit.

At the final base check, this worktree remained at `93d488a6`; the local `origin/main` reference had advanced to `ee31ac0b` for the merge-plan refusal fix. Its actual diff changes forge merge handling and its documentation/tests; none of the source files cited in this audit or the declared report path changed. The frozen lane cohort is unchanged by that later development.

The intended goal is supported by a ranked route to less repeat work while preserving final evidence and review. The exhaustive-census acceptance remains blocked on the missing read capability; this report does not mark that criterion satisfied.

## Appendix A — per-attempt stage and role ledger

Source: `get_pipeline(pipelineId,stageId,attempt)`, cross-checked against full pipeline records. Date/time cells abbreviate **2026-11-DD HH:MM:SS.mmm UTC**. Durations use unrounded milliseconds. State and verdict are separate; `—` means missing, not pass. Markers: R = recorded restart context; C = restore continuation; V = verdict-recovery record; P = provider-recovery budget; E = recorded error; O = no start/end for an unstarted slot. An E marker does not imply a behavioral defect. This appendix includes the Table 1 completed lanes and Table 2 closed lanes.

| Lane | Stage / role | Attempt | Started UTC | Completed UTC | Elapsed min | State / verdict | Markers |
| --- | --- | ---: | --- | --- | ---: | --- | --- |
| `f0bd71bc` | `design` / architect | 1 | 12 00:08:37.876 | 12 00:27:29.380 | 18.86 | needs_decision / needs_decision | E |
| `f0bd71bc` | `design` / architect | 2 | 12 00:32:45.510 | 12 00:47:01.380 | 14.26 | passed / pass | — |
| `e61d8570` | `fix` / builder | 1 | 12 03:06:35.655 | 12 03:09:31.286 | 2.93 | passed / pass | — |
| `e61d8570` | `review` / reviewer | 1 | 12 03:15:08.567 | 12 08:50:06.144 | 334.96 | failed / — | E |
| `e61d8570` | `review` / reviewer | 2 | 12 08:50:06.230 | 12 08:58:58.791 | 8.88 | passed / pass | R |
| `05a2fa95` | `ui-brief` / architect | 1 | 12 09:17:23.636 | 12 09:30:38.343 | 13.25 | passed / pass | — |
| `05a2fa95` | `build` / builder | 1 | 12 09:30:58.824 | — | unknown | needs_decision / — | C, E |
| `05a2fa95` | `build` / builder | 2 | 12 12:35:16.020 | 12 13:50:00.581 | 74.74 | failed / — | E |
| `05a2fa95` | `build` / builder | 3 | 12 13:50:09.242 | 12 17:05:23.002 | 195.23 | failed / — | R, E |
| `05a2fa95` | `build` / builder | 4 | 12 17:05:27.981 | 12 18:50:00.168 | 104.54 | failed / — | R, P, E |
| `05a2fa95` | `build` / builder | 5 | 12 18:50:00.645 | 12 19:03:57.008 | 13.94 | passed / pass | R |
| `05a2fa95` | `review` / reviewer | 1 | 12 19:10:31.695 | 12 19:19:57.435 | 9.43 | failed / fail | — |
| `05a2fa95` | `review` / reviewer | 2 | 12 19:28:32.411 | 12 19:38:03.451 | 9.52 | failed / fail | — |
| `05a2fa95` | `fix` / builder | 1 | 12 19:19:58.210 | 12 19:25:58.877 | 6.01 | passed / pass | — |
| `05a2fa95` | `fix` / builder | 2 | 12 19:38:04.132 | 12 19:39:57.549 | 1.89 | passed / pass | — |
| `05a2fa95` | `visual` / visual-critic | 1 | 12 19:41:52.789 | 12 19:54:11.164 | 12.31 | passed / pass | — |
| `0accd465` | `build` / builder | 1 | 12 12:41:16.845 | 12 12:46:19.921 | 5.05 | passed / pass | — |
| `0accd465` | `review` / reviewer | 1 | 12 12:48:56.709 | 12 12:54:14.953 | 5.30 | passed / pass | — |
| `d8f1e603` | `build` / builder | 1 | 12 12:55:43.913 | 12 13:50:00.347 | 54.27 | failed / — | P, E |
| `d8f1e603` | `build` / builder | 2 | 12 13:50:05.520 | 12 14:05:04.061 | 14.98 | passed / pass | R, E |
| `d8f1e603` | `build` / builder | 3 | 12 17:05:49.006 | 12 17:11:10.082 | 5.35 | passed / pass | — |
| `d8f1e603` | `review` / reviewer | 1 | 12 17:16:27.184 | 12 18:50:00.584 | 93.56 | failed / — | P, E |
| `d8f1e603` | `review` / reviewer | 2 | 12 18:50:09.476 | 12 19:04:42.172 | 14.54 | failed / fail | R |
| `d8f1e603` | `review` / reviewer | 3 | 12 19:09:43.575 | 12 19:22:48.333 | 13.08 | passed / pass | — |
| `d8f1e603` | `fix` / builder | 1 | 12 19:04:42.789 | 12 19:06:39.256 | 1.94 | passed / pass | — |
| `c7a5ca5a` | `build` / builder | 1 | 12 13:02:46.154 | 12 13:50:09.199 | 47.38 | failed / — | P, E |
| `c7a5ca5a` | `build` / builder | 2 | 12 13:50:13.691 | 12 17:05:22.721 | 195.15 | failed / — | R, E |
| `c7a5ca5a` | `build` / builder | 3 | 12 17:05:33.749 | 12 17:17:31.264 | 11.96 | passed / pass | R, E |
| `c7a5ca5a` | `build` / builder | 4 | 12 20:21:14.965 | 12 20:25:59.380 | 4.74 | passed / pass | — |
| `c7a5ca5a` | `review` / reviewer | 1 | 12 20:30:16.840 | 12 20:46:57.173 | 16.67 | failed / fail | — |
| `c7a5ca5a` | `review` / reviewer | 2 | 12 20:56:51.895 | 12 21:09:14.957 | 12.38 | failed / fail | — |
| `c7a5ca5a` | `review` / reviewer | 3 | 12 21:16:02.649 | 12 21:28:14.310 | 12.19 | passed / pass | — |
| `c7a5ca5a` | `fix` / builder | 1 | 12 20:46:57.765 | 12 20:53:54.923 | 6.95 | passed / pass | — |
| `c7a5ca5a` | `fix` / builder | 2 | 12 21:09:15.858 | 12 21:12:40.794 | 3.42 | passed / pass | — |
| `90b3b080` | `merge` / merger | 1 | 12 13:58:13.595 | 12 14:01:43.336 | 3.50 | passed / pass | — |
| `ff2fe8a8` | `merge` / merger | 1 | 12 20:21:25.526 | 12 20:31:59.820 | 10.57 | passed / pass | — |
| `335684b6` | `docfix` / builder | 1 | 12 20:21:50.644 | 12 20:22:28.029 | 0.62 | passed / pass | — |
| `335684b6` | `review` / reviewer | 1 | 12 20:29:09.069 | 12 20:29:43.138 | 0.57 | passed / pass | — |
| `4948f039` | `fix` / builder | 1 | 12 21:08:51.354 | 12 21:16:59.372 | 8.13 | passed / pass | — |
| `4948f039` | `review` / reviewer | 1 | 12 21:21:57.599 | 12 21:31:15.884 | 9.30 | passed / pass | — |
| `1d3852ad` | `merge` / merger | 1 | 12 21:13:57.737 | 12 21:17:32.021 | 3.57 | passed / pass | — |
| `86cdc048` | `ui-brief` / architect | 1 | 12 21:46:45.584 | 12 21:54:19.381 | 7.56 | passed / pass | — |
| `86cdc048` | `build` / builder | 1 | 12 21:54:37.337 | 12 22:09:20.329 | 14.72 | needs_decision / — | P, E |
| `86cdc048` | `build` / builder | 2 | 13 00:24:05.105 | 13 02:54:13.401 | 150.14 | passed / pass | — |
| `86cdc048` | `review` / reviewer | 1 | 13 02:56:30.869 | 13 03:02:41.733 | 6.18 | failed / fail | — |
| `86cdc048` | `review` / reviewer | 2 | 13 03:06:13.618 | 13 03:11:23.433 | 5.16 | failed / fail | — |
| `86cdc048` | `review` / reviewer | 3 | 13 05:18:23.502 | 13 05:25:54.222 | 7.51 | failed / fail | — |
| `86cdc048` | `review` / reviewer | 4 | 13 07:15:30.401 | 13 07:22:12.492 | 6.70 | passed / pass | — |
| `86cdc048` | `fix` / builder | 1 | 13 03:02:42.345 | 13 03:05:22.901 | 2.68 | passed / pass | — |
| `86cdc048` | `fix` / builder | 2 | 13 03:11:24.083 | 13 03:41:43.749 | 30.33 | passed / pass | — |
| `86cdc048` | `fix` / builder | 3 | 13 04:05:39.023 | 13 05:17:37.521 | 71.97 | passed / pass | — |
| `86cdc048` | `fix` / builder | 4 | 13 05:25:55.118 | 13 05:31:14.359 | 5.32 | passed / pass | — |
| `86cdc048` | `fix` / builder | 5 | 13 06:07:07.084 | 13 07:14:38.971 | 67.53 | passed / pass | — |
| `86cdc048` | `visual` / visual-critic | 1 | 13 03:42:30.921 | 13 04:05:38.352 | 23.12 | failed / fail | — |
| `86cdc048` | `visual` / visual-critic | 2 | 13 05:32:00.446 | 13 06:07:06.398 | 35.10 | failed / fail | — |
| `86cdc048` | `visual` / visual-critic | 3 | 13 07:22:13.611 | 13 07:51:09.435 | 28.93 | passed / pass | — |
| `d9b25402` | `build` / builder | 1 | 13 00:47:28.351 | 13 01:05:08.684 | 17.67 | passed / pass | — |
| `d9b25402` | `review` / reviewer | 1 | 13 01:07:42.147 | 13 01:19:33.594 | 11.86 | failed / fail | — |
| `d9b25402` | `review` / reviewer | 2 | 13 01:27:49.177 | 13 01:38:17.565 | 10.47 | passed / pass | — |
| `d9b25402` | `fix` / builder | 1 | 13 01:19:34.859 | 13 01:24:41.366 | 5.11 | passed / pass | — |
| `cd9a9e14` | `merge` / merger | 1 | 13 01:40:29.160 | 13 01:42:42.948 | 2.23 | passed / pass | — |
| `af7b0910` | `merge` / merger | 1 | 13 07:53:04.212 | 13 07:55:59.614 | 2.92 | passed / pass | — |
| `9220a2fc` | `fix` / builder | 1 | 13 09:06:14.126 | 13 09:19:08.060 | 12.90 | passed / pass | — |
| `9220a2fc` | `review` / reviewer | 1 | 13 09:22:38.273 | 13 09:35:44.251 | 13.10 | passed / pass | — |
| `f5ef752a` | `merge` / merger | 1 | 13 09:37:30.065 | 13 09:42:36.883 | 5.11 | passed / pass | — |
| `40e78a88` | `merge` / merger | 1 | 13 10:53:08.402 | 13 10:55:51.601 | 2.72 | passed / pass | — |
| `d873efeb` | `build` / builder | 1 | 13 11:50:03.357 | 13 12:14:38.091 | 24.58 | passed / pass | — |
| `d873efeb` | `review` / reviewer | 1 | 13 12:17:09.953 | 13 12:36:42.282 | 19.54 | passed / pass | — |
| `196317d4` | `build` / builder | 1 | 13 11:50:15.382 | 13 12:03:48.927 | 13.56 | passed / pass | — |
| `196317d4` | `review` / reviewer | 1 | 13 12:08:34.444 | 13 12:22:36.936 | 14.04 | passed / pass | — |
| `dcdfbc66` | `build` / builder | 1 | 13 12:43:12.287 | 13 13:17:54.787 | 34.71 | passed / pass | — |
| `dcdfbc66` | `review` / reviewer | 1 | 13 13:31:10.074 | 13 13:47:25.722 | 16.26 | passed / pass | — |
| `4eadd1af` | `merge` / merger | 1 | 13 14:11:59.960 | 13 14:28:55.063 | 16.92 | passed / pass | — |
| `0aef12c0` | `build` / builder | 1 | 13 17:20:56.174 | 13 17:24:36.345 | 3.67 | passed / pass | — |
| `0aef12c0` | `review` / reviewer | 1 | 13 17:27:23.271 | 13 17:34:55.720 | 7.54 | failed / fail | — |
| `0aef12c0` | `review` / reviewer | 2 | 13 17:48:27.051 | 13 17:54:35.746 | 6.14 | passed / pass | — |
| `0aef12c0` | `fix` / builder | 1 | 13 17:34:56.620 | 13 17:47:00.804 | 12.07 | passed / pass | — |
| `c115e253` | `merge` / merger | 1 | 13 20:52:54.811 | 13 20:57:03.836 | 4.15 | passed / pass | — |
| `5824962c` | `merge` / merger | 1 | 13 21:10:51.502 | 13 21:14:00.405 | 3.15 | passed / pass | — |
| `b0608ffc` | `build` / builder | 1 | 13 23:08:53.448 | 13 23:14:11.004 | 5.29 | passed / pass | — |
| `b0608ffc` | `review` / reviewer | 1 | 13 23:16:34.864 | 13 23:24:19.043 | 7.74 | failed / fail | — |
| `b0608ffc` | `review` / reviewer | 2 | 13 23:27:34.287 | 13 23:32:07.566 | 4.55 | passed / pass | — |
| `b0608ffc` | `fix` / builder | 1 | 13 23:24:19.380 | 13 23:26:40.142 | 2.35 | passed / pass | — |
| `d14df9e8` | `build` / builder | 1 | 12 00:50:12.245 | 12 03:07:21.056 | 137.15 | needs_decision / — | E |
| `d14df9e8` | `build` / builder | 2 | 12 00:52:34.736 | 12 01:28:06.328 | 35.53 | passed / pass | — |
| `d14df9e8` | `review` / reviewer | 1 | 12 01:36:36.744 | 12 01:50:28.892 | 13.87 | failed / fail | — |
| `d14df9e8` | `review` / reviewer | 2 | 12 01:59:37.262 | 12 02:13:49.550 | 14.20 | failed / fail | — |
| `d14df9e8` | `review` / reviewer | 3 | 12 02:24:41.078 | 12 02:37:23.106 | 12.70 | failed / fail | — |
| `d14df9e8` | `review` / reviewer | 4 | 12 02:45:41.655 | 12 03:03:29.353 | 17.79 | failed / fail | E |
| `d14df9e8` | `review` / reviewer | 5 | — | — | unknown | pending / — | O |
| `d14df9e8` | `fix` / builder | 1 | 12 01:50:29.738 | 12 01:55:52.281 | 5.38 | passed / pass | — |
| `d14df9e8` | `fix` / builder | 2 | 12 02:13:50.153 | 12 02:16:20.762 | 2.51 | passed / pass | — |
| `d14df9e8` | `fix` / builder | 3 | 12 02:37:23.717 | 12 02:41:46.267 | 4.38 | passed / pass | — |
| `19d2d910` | `build` / builder | 1 | 12 09:17:49.932 | 12 12:10:42.756 | 172.88 | needs_decision / — | V, E |
| `19d2d910` | `build` / builder | 2 | 12 12:11:12.722 | 12 12:32:37.216 | 21.41 | passed / pass | — |
| `19d2d910` | `review` / reviewer | 1 | 12 12:35:11.414 | 12 12:49:04.643 | 13.89 | failed / fail | — |
| `19d2d910` | `review` / reviewer | 2 | 12 12:58:18.602 | 12 13:50:00.179 | 51.69 | failed / — | P, E |
| `19d2d910` | `review` / reviewer | 3 | 12 13:50:00.638 | 12 14:02:05.852 | 12.09 | failed / fail | R |
| `19d2d910` | `review` / reviewer | 4 | 12 14:22:55.416 | 12 14:35:26.062 | 12.51 | failed / fail | — |
| `19d2d910` | `review` / reviewer | 5 | 12 14:44:38.023 | 12 17:05:22.475 | 140.74 | failed / — | E |
| `19d2d910` | `review` / reviewer | 6 | 12 17:05:23.075 | 12 18:50:00.411 | 104.62 | failed / — | R, P, E |
| `19d2d910` | `review` / reviewer | 7 | 12 18:50:05.123 | 12 18:58:18.468 | 8.22 | failed / fail | R, E |
| `19d2d910` | `review` / reviewer | 8 | — | — | unknown | pending / — | O |
| `19d2d910` | `fix` / builder | 1 | 12 12:49:05.470 | 12 12:54:00.019 | 4.91 | passed / pass | — |
| `19d2d910` | `fix` / builder | 2 | 12 14:02:06.742 | 12 14:05:02.240 | 2.92 | passed / pass | — |
| `19d2d910` | `fix` / builder | 3 | 12 14:35:26.743 | 12 14:38:55.293 | 3.48 | passed / pass | — |
| `7447865c` | `build` / builder | 1 | 12 13:55:21.423 | 12 20:21:34.107 | 386.21 | needs_decision / — | E |
| `7447865c` | `build` / builder | 2 | 12 13:56:40.206 | 12 14:05:50.948 | 9.18 | passed / pass | — |
| `7447865c` | `review` / reviewer | 1 | 12 14:27:46.090 | 12 14:33:10.031 | 5.40 | failed / fail | — |
| `7447865c` | `review` / reviewer | 2 | 12 17:14:57.834 | 12 18:50:13.927 | 95.27 | failed / — | P, E |
| `7447865c` | `review` / reviewer | 3 | 12 18:50:14.044 | 12 18:54:58.471 | 4.74 | failed / fail | R, E |
| `7447865c` | `review` / reviewer | 4 | — | — | unknown | pending / — | O |
| `7447865c` | `fix` / builder | 1 | 12 14:33:16.904 | 12 17:05:18.079 | 152.02 | failed / — | E |
| `7447865c` | `fix` / builder | 2 | 12 17:05:18.225 | 12 17:06:22.736 | 1.08 | passed / pass | R |
| `f48962a5` | `merge-first` / merger | 1 | 12 21:33:39.767 | 12 21:34:50.639 | 1.18 | needs_decision / needs_decision | E |
| `f48962a5` | `merge-first` / merger | 2 | — | — | unknown | pending / — | O |
| `de28bb11` | `resolve` / builder | 1 | 12 21:36:18.138 | 12 21:38:15.164 | 1.95 | passed / pass | — |
| `de28bb11` | `review` / reviewer | 1 | 12 21:40:51.970 | 12 21:41:54.675 | 1.05 | passed / pass | — |
| `de28bb11` | `merge` / merger | 1 | 12 21:41:55.676 | 12 21:45:25.598 | 3.50 | needs_decision / pass | E |
| `978a4815` | `resolve` / builder | 1 | 12 21:36:36.392 | 12 21:48:10.445 | 11.57 | passed / pass | — |
| `978a4815` | `review` / reviewer | 1 | 12 21:51:16.160 | 12 22:29:12.990 | 37.95 | needs_decision / — | P, E |
| `978a4815` | `review` / reviewer | 2 | 13 00:24:09.583 | 13 00:34:24.375 | 10.25 | passed / pass | — |
| `978a4815` | `merge` / merger | 1 | 13 00:34:26.823 | 13 00:44:27.183 | 10.01 | needs_decision / pass | E |
| `6985d81b` | `build` / builder | 1 | 13 00:47:43.735 | 13 01:19:50.592 | 32.11 | passed / pass | — |
| `6985d81b` | `review` / reviewer | 1 | 13 01:28:17.912 | 13 01:43:21.744 | 15.06 | failed / fail | — |
| `6985d81b` | `review` / reviewer | 2 | 13 01:51:10.987 | 13 02:08:20.586 | 17.16 | failed / fail | — |
| `6985d81b` | `review` / reviewer | 3 | 13 02:24:24.526 | 13 02:35:49.341 | 11.41 | failed / fail | — |
| `6985d81b` | `review` / reviewer | 4 | 13 02:41:14.441 | 13 02:54:00.239 | 12.76 | failed / fail | E |
| `6985d81b` | `review` / reviewer | 5 | — | — | unknown | pending / — | O |
| `6985d81b` | `fix` / builder | 1 | 13 01:43:22.582 | 13 01:48:35.047 | 5.21 | passed / pass | — |
| `6985d81b` | `fix` / builder | 2 | 13 02:08:21.487 | 13 02:20:47.478 | 12.43 | passed / pass | — |
| `6985d81b` | `fix` / builder | 3 | 13 02:35:49.970 | 13 02:38:07.172 | 2.29 | passed / pass | — |
| `fa0c8c10` | `build` / builder | 1 | 13 09:06:52.407 | 13 09:13:46.564 | 6.90 | passed / pass | — |
| `fa0c8c10` | `review` / reviewer | 1 | 13 09:16:01.730 | 13 09:30:51.841 | 14.84 | failed / fail | — |
| `fa0c8c10` | `review` / reviewer | 2 | 13 09:36:57.341 | 13 09:49:14.428 | 12.28 | needs_decision / — | P, E |
| `fa0c8c10` | `review` / reviewer | 3 | 13 09:49:14.583 | 13 09:51:16.472 | 2.03 | needs_decision / — | P, E |
| `fa0c8c10` | `review` / reviewer | 4 | 13 09:51:16.606 | 13 09:52:17.699 | 1.02 | needs_decision / — | P, E |
| `fa0c8c10` | `review` / reviewer | 5 | 13 09:52:17.841 | 13 10:06:02.990 | 13.75 | failed / fail | — |
| `fa0c8c10` | `review` / reviewer | 6 | 13 10:10:01.998 | 13 10:18:51.595 | 8.83 | needs_decision / — | P, E |
| `fa0c8c10` | `review` / reviewer | 7 | 13 10:18:52.321 | 13 10:22:56.671 | 4.07 | needs_decision / — | P, E |
| `fa0c8c10` | `review` / reviewer | 8 | 13 10:22:56.890 | 13 10:33:55.588 | 10.98 | needs_decision / — | V, E |
| `fa0c8c10` | `review` / reviewer | 9 | 13 10:35:11.416 | — | unknown | needs_decision / — | C, E |
| `fa0c8c10` | `fix` / builder | 1 | 13 09:30:52.680 | 13 09:34:50.292 | 3.96 | passed / pass | — |
| `fa0c8c10` | `fix` / builder | 2 | 13 10:06:03.625 | 13 10:07:48.563 | 1.75 | passed / pass | — |
| `3d851814` | `ui-brief` / architect | 1 | 13 17:21:14.179 | 13 17:34:13.297 | 12.99 | passed / pass | — |
| `3d851814` | `build` / builder | 1 | 13 17:34:31.747 | 13 18:52:45.103 | 78.22 | passed / pass | — |
| `3d851814` | `review` / reviewer | 1 | 13 18:56:54.117 | 13 19:33:51.486 | 36.96 | failed / fail | — |
| `3d851814` | `review` / reviewer | 2 | 13 19:51:05.521 | 13 20:28:36.716 | 37.52 | failed / fail | — |
| `3d851814` | `fix` / builder | 1 | 13 19:33:52.372 | 13 19:49:48.852 | 15.94 | passed / pass | — |
| `3d851814` | `fix` / builder | 2 | 13 20:28:37.648 | 13 21:03:21.794 | 34.74 | passed / pass | — |
| `3d851814` | `visual` / visual-critic | 1 | 13 21:08:34.344 | — | unknown | running / — | — |

## Appendix B — measured stage handoffs and boundary gaps

Every entry names its lane and stage endpoints; `#` is the attempt number. `created` and `closed` are pipeline boundary clocks. Negative entries are overlaps in recorded intervals, not negative waiting. `unknown` follows a stage whose completion is missing. A final pending, unstarted slot is not counted as a launch. The full list makes retries and restarts visible instead of hiding them inside a median.

| Lane | From → to, chronological starts | Gap min |
| --- | --- | ---: |
| `f0bd71bc` | `created#0` → `design#1` | 0.16 |
| `f0bd71bc` | `design#1` → `design#2` | 5.27 |
| `f0bd71bc` | `design#2` → `closed` | 0.00 |
| `e61d8570` | `created#0` → `fix#1` | 0.02 |
| `e61d8570` | `fix#1` → `review#1` | 5.62 |
| `e61d8570` | `review#1` → `review#2` | 0.00 |
| `e61d8570` | `review#2` → `closed` | 0.01 |
| `05a2fa95` | `created#0` → `ui-brief#1` | 0.03 |
| `05a2fa95` | `ui-brief#1` → `build#1` | 0.34 |
| `05a2fa95` | `build#1` → `build#2` | unknown |
| `05a2fa95` | `build#2` → `build#3` | 0.14 |
| `05a2fa95` | `build#3` → `build#4` | 0.08 |
| `05a2fa95` | `build#4` → `build#5` | 0.01 |
| `05a2fa95` | `build#5` → `review#1` | 6.58 |
| `05a2fa95` | `review#1` → `fix#1` | 0.01 |
| `05a2fa95` | `fix#1` → `review#2` | 2.56 |
| `05a2fa95` | `review#2` → `fix#2` | 0.01 |
| `05a2fa95` | `fix#2` → `visual#1` | 1.92 |
| `05a2fa95` | `visual#1` → `closed` | 0.01 |
| `0accd465` | `created#0` → `build#1` | 0.03 |
| `0accd465` | `build#1` → `review#1` | 2.61 |
| `0accd465` | `review#1` → `closed` | 0.01 |
| `d8f1e603` | `created#0` → `build#1` | 0.03 |
| `d8f1e603` | `build#1` → `build#2` | 0.09 |
| `d8f1e603` | `build#2` → `build#3` | 180.75 |
| `d8f1e603` | `build#3` → `review#1` | 5.29 |
| `d8f1e603` | `review#1` → `review#2` | 0.15 |
| `d8f1e603` | `review#2` → `fix#1` | 0.01 |
| `d8f1e603` | `fix#1` → `review#3` | 3.07 |
| `d8f1e603` | `review#3` → `closed` | 0.01 |
| `c7a5ca5a` | `created#0` → `build#1` | 0.03 |
| `c7a5ca5a` | `build#1` → `build#2` | 0.07 |
| `c7a5ca5a` | `build#2` → `build#3` | 0.18 |
| `c7a5ca5a` | `build#3` → `build#4` | 183.73 |
| `c7a5ca5a` | `build#4` → `review#1` | 4.29 |
| `c7a5ca5a` | `review#1` → `fix#1` | 0.01 |
| `c7a5ca5a` | `fix#1` → `review#2` | 2.95 |
| `c7a5ca5a` | `review#2` → `fix#2` | 0.02 |
| `c7a5ca5a` | `fix#2` → `review#3` | 3.36 |
| `c7a5ca5a` | `review#3` → `closed` | 0.01 |
| `90b3b080` | `created#0` → `merge#1` | 0.03 |
| `90b3b080` | `merge#1` → `closed` | 0.00 |
| `ff2fe8a8` | `created#0` → `merge#1` | 0.03 |
| `ff2fe8a8` | `merge#1` → `closed` | 0.00 |
| `335684b6` | `created#0` → `docfix#1` | 0.05 |
| `335684b6` | `docfix#1` → `review#1` | 6.68 |
| `335684b6` | `review#1` → `closed` | 0.01 |
| `4948f039` | `created#0` → `fix#1` | 0.04 |
| `4948f039` | `fix#1` → `review#1` | 4.97 |
| `4948f039` | `review#1` → `closed` | 0.01 |
| `1d3852ad` | `created#0` → `merge#1` | 0.79 |
| `1d3852ad` | `merge#1` → `closed` | 0.00 |
| `86cdc048` | `created#0` → `ui-brief#1` | 0.03 |
| `86cdc048` | `ui-brief#1` → `build#1` | 0.30 |
| `86cdc048` | `build#1` → `build#2` | 134.75 |
| `86cdc048` | `build#2` → `review#1` | 2.29 |
| `86cdc048` | `review#1` → `fix#1` | 0.01 |
| `86cdc048` | `fix#1` → `review#2` | 0.85 |
| `86cdc048` | `review#2` → `fix#2` | 0.01 |
| `86cdc048` | `fix#2` → `visual#1` | 0.79 |
| `86cdc048` | `visual#1` → `fix#3` | 0.01 |
| `86cdc048` | `fix#3` → `review#3` | 0.77 |
| `86cdc048` | `review#3` → `fix#4` | 0.01 |
| `86cdc048` | `fix#4` → `visual#2` | 0.77 |
| `86cdc048` | `visual#2` → `fix#5` | 0.01 |
| `86cdc048` | `fix#5` → `review#4` | 0.86 |
| `86cdc048` | `review#4` → `visual#3` | 0.02 |
| `86cdc048` | `visual#3` → `closed` | 0.01 |
| `d9b25402` | `created#0` → `build#1` | 0.03 |
| `d9b25402` | `build#1` → `review#1` | 2.56 |
| `d9b25402` | `review#1` → `fix#1` | 0.02 |
| `d9b25402` | `fix#1` → `review#2` | 3.13 |
| `d9b25402` | `review#2` → `closed` | 0.01 |
| `cd9a9e14` | `created#0` → `merge#1` | 0.03 |
| `cd9a9e14` | `merge#1` → `closed` | 0.00 |
| `af7b0910` | `created#0` → `merge#1` | 0.03 |
| `af7b0910` | `merge#1` → `closed` | 0.00 |
| `9220a2fc` | `created#0` → `fix#1` | 0.05 |
| `9220a2fc` | `fix#1` → `review#1` | 3.50 |
| `9220a2fc` | `review#1` → `closed` | 0.01 |
| `f5ef752a` | `created#0` → `merge#1` | 0.03 |
| `f5ef752a` | `merge#1` → `closed` | 0.00 |
| `40e78a88` | `created#0` → `merge#1` | 0.03 |
| `40e78a88` | `merge#1` → `closed` | 0.00 |
| `d873efeb` | `created#0` → `build#1` | 0.03 |
| `d873efeb` | `build#1` → `review#1` | 2.53 |
| `d873efeb` | `review#1` → `closed` | 0.01 |
| `196317d4` | `created#0` → `build#1` | 0.03 |
| `196317d4` | `build#1` → `review#1` | 4.76 |
| `196317d4` | `review#1` → `closed` | 0.01 |
| `dcdfbc66` | `created#0` → `build#1` | 0.05 |
| `dcdfbc66` | `build#1` → `review#1` | 13.25 |
| `dcdfbc66` | `review#1` → `closed` | 0.01 |
| `4eadd1af` | `created#0` → `merge#1` | 0.04 |
| `4eadd1af` | `merge#1` → `closed` | 0.00 |
| `0aef12c0` | `created#0` → `build#1` | 0.06 |
| `0aef12c0` | `build#1` → `review#1` | 2.78 |
| `0aef12c0` | `review#1` → `fix#1` | 0.01 |
| `0aef12c0` | `fix#1` → `review#2` | 1.44 |
| `0aef12c0` | `review#2` → `closed` | 0.01 |
| `c115e253` | `created#0` → `merge#1` | 0.03 |
| `c115e253` | `merge#1` → `closed` | 0.00 |
| `5824962c` | `created#0` → `merge#1` | 0.05 |
| `5824962c` | `merge#1` → `closed` | 0.00 |
| `b0608ffc` | `created#0` → `build#1` | 0.07 |
| `b0608ffc` | `build#1` → `review#1` | 2.40 |
| `b0608ffc` | `review#1` → `fix#1` | 0.01 |
| `b0608ffc` | `fix#1` → `review#2` | 0.90 |
| `b0608ffc` | `review#2` → `closed` | 0.01 |
| `d14df9e8` | `created#0` → `build#1` | 0.02 |
| `d14df9e8` | `build#1` → `build#2` | -134.77 |
| `d14df9e8` | `build#2` → `review#1` | 8.51 |
| `d14df9e8` | `review#1` → `fix#1` | 0.01 |
| `d14df9e8` | `fix#1` → `review#2` | 3.75 |
| `d14df9e8` | `review#2` → `fix#2` | 0.01 |
| `d14df9e8` | `fix#2` → `review#3` | 8.34 |
| `d14df9e8` | `review#3` → `fix#3` | 0.01 |
| `d14df9e8` | `fix#3` → `review#4` | 3.92 |
| `d14df9e8` | `review#4` → `closed` | 3.86 |
| `19d2d910` | `created#0` → `build#1` | 0.03 |
| `19d2d910` | `build#1` → `build#2` | 0.50 |
| `19d2d910` | `build#2` → `review#1` | 2.57 |
| `19d2d910` | `review#1` → `fix#1` | 0.01 |
| `19d2d910` | `fix#1` → `review#2` | 4.31 |
| `19d2d910` | `review#2` → `review#3` | 0.01 |
| `19d2d910` | `review#3` → `fix#2` | 0.01 |
| `19d2d910` | `fix#2` → `review#4` | 17.89 |
| `19d2d910` | `review#4` → `fix#3` | 0.01 |
| `19d2d910` | `fix#3` → `review#5` | 5.71 |
| `19d2d910` | `review#5` → `review#6` | 0.01 |
| `19d2d910` | `review#6` → `review#7` | 0.08 |
| `19d2d910` | `review#7` → `closed` | 130.26 |
| `7447865c` | `created#0` → `build#1` | 0.03 |
| `7447865c` | `build#1` → `build#2` | -384.90 |
| `7447865c` | `build#2` → `review#1` | 21.92 |
| `7447865c` | `review#1` → `fix#1` | 0.11 |
| `7447865c` | `fix#1` → `fix#2` | 0.00 |
| `7447865c` | `fix#2` → `review#2` | 8.58 |
| `7447865c` | `review#2` → `review#3` | 0.00 |
| `7447865c` | `review#3` → `closed` | 86.59 |
| `f48962a5` | `created#0` → `merge-first#1` | 0.03 |
| `f48962a5` | `merge-first#1` → `closed` | 1.15 |
| `de28bb11` | `created#0` → `resolve#1` | 0.05 |
| `de28bb11` | `resolve#1` → `review#1` | 2.61 |
| `de28bb11` | `review#1` → `merge#1` | 0.02 |
| `de28bb11` | `merge#1` → `closed` | 0.73 |
| `978a4815` | `created#0` → `resolve#1` | 0.04 |
| `978a4815` | `resolve#1` → `review#1` | 3.10 |
| `978a4815` | `review#1` → `review#2` | 114.94 |
| `978a4815` | `review#2` → `merge#1` | 0.04 |
| `978a4815` | `merge#1` → `closed` | 2.57 |
| `6985d81b` | `created#0` → `build#1` | 0.03 |
| `6985d81b` | `build#1` → `review#1` | 8.46 |
| `6985d81b` | `review#1` → `fix#1` | 0.01 |
| `6985d81b` | `fix#1` → `review#2` | 2.60 |
| `6985d81b` | `review#2` → `fix#2` | 0.02 |
| `6985d81b` | `fix#2` → `review#3` | 3.62 |
| `6985d81b` | `review#3` → `fix#3` | 0.01 |
| `6985d81b` | `fix#3` → `review#4` | 3.12 |
| `6985d81b` | `review#4` → `closed` | 371.83 |
| `fa0c8c10` | `created#0` → `build#1` | 0.03 |
| `fa0c8c10` | `build#1` → `review#1` | 2.25 |
| `fa0c8c10` | `review#1` → `fix#1` | 0.01 |
| `fa0c8c10` | `fix#1` → `review#2` | 2.12 |
| `fa0c8c10` | `review#2` → `review#3` | 0.00 |
| `fa0c8c10` | `review#3` → `review#4` | 0.00 |
| `fa0c8c10` | `review#4` → `review#5` | 0.00 |
| `fa0c8c10` | `review#5` → `fix#2` | 0.01 |
| `fa0c8c10` | `fix#2` → `review#6` | 2.22 |
| `fa0c8c10` | `review#6` → `review#7` | 0.01 |
| `fa0c8c10` | `review#7` → `review#8` | 0.00 |
| `fa0c8c10` | `review#8` → `review#9` | 1.26 |
| `fa0c8c10` | `review#9` → `closed` | unknown |
| `3d851814` | `created#0` → `ui-brief#1` | 0.04 |
| `3d851814` | `ui-brief#1` → `build#1` | 0.31 |
| `3d851814` | `build#1` → `review#1` | 4.15 |
| `3d851814` | `review#1` → `fix#1` | 0.01 |
| `3d851814` | `fix#1` → `review#2` | 1.28 |
| `3d851814` | `review#2` → `fix#2` | 0.02 |
| `3d851814` | `fix#2` → `visual#1` | 5.21 |
| `3d851814` | `visual#1` → `closed` | unknown |
