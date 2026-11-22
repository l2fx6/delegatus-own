import { expect, test } from "bun:test";

import { finishesTaskOffer } from "@/components/pipelines/finishesTask";

import { openPipelinesOnTask, pipelineTaskFinishState, taskFinishWaitCount } from "./taskFinish";
import type { Pipeline, PipelineState } from "./types";

/* The rules the board and the finish sweep share (#2187 §5-§6), on invented records. */
const TASK = "task-big";
const lane = (id: string, state: PipelineState, extra: Partial<Pipeline> = {}) => ({ id, state, taskIds: [TASK], ...extra }) as unknown as Pipeline;

test("only started, unended pipelines on the task hold its move to Done", () => {
  const pipelines = [
    lane("marked", "completed", { finishesTaskIds: [TASK] }),
    lane("running", "running"), lane("paused", "paused"), lane("review", "needs_review"), lane("decide", "needs_decision"), lane("boot", "provisioning"),
    lane("plan", "draft"), lane("done", "completed"), lane("gone", "closed"),
    lane("elsewhere", "running", { taskIds: ["task-other"] }),
  ];
  expect(openPipelinesOnTask(pipelines, TASK, "marked")).toEqual(["boot", "decide", "paused", "review", "running"]);
});

test("a lane row's state for its task: marked, waiting with the count, finished, or none", () => {
  expect(pipelineTaskFinishState(lane("a", "running", { finishesTaskIds: [TASK] }), TASK)).toEqual({ kind: "marked" });
  expect(pipelineTaskFinishState(lane("a", "completed", { finishesTaskIds: [TASK], taskFinishWaits: [{ taskId: TASK, since: "x", open: ["b", "c"] }] }), TASK)).toEqual({ kind: "waits", open: 2 });
  expect(pipelineTaskFinishState(lane("a", "completed", { finishesTaskIds: [TASK], taskFinishes: [{ taskId: TASK, at: "x", outcome: "moved" }] }), TASK)).toEqual({ kind: "finished" });
  expect(pipelineTaskFinishState(lane("a", "running"), TASK)).toBeNull();
  /* A flag for a task the lane no longer links says nothing. */
  expect(pipelineTaskFinishState(lane("a", "running", { taskIds: [], finishesTaskIds: [TASK] }), TASK)).toBeNull();
  const card = [lane("a", "completed", { finishesTaskIds: [TASK], taskFinishWaits: [{ taskId: TASK, since: "x", open: ["b"] }] }), lane("b", "running")];
  expect(taskFinishWaitCount(card, TASK)).toBe(1);
  expect(taskFinishWaitCount([lane("b", "running")], TASK)).toBe(0);
});

test("the menu offers the toggle checked or not, with the count of other open lanes, and not where it means nothing", () => {
  const pipelines = [lane("a", "running"), lane("b", "running"), lane("c", "draft")];
  expect(finishesTaskOffer(pipelines[0]!, TASK, pipelines)).toEqual({ checked: false, open: 1 });
  const marked = lane("a", "running", { finishesTaskIds: [TASK] });
  expect(finishesTaskOffer(marked, TASK, [marked, pipelines[1]!])).toEqual({ checked: true, open: 1 });
  expect(finishesTaskOffer(marked, TASK, [marked])).toEqual({ checked: true, open: 0 });
  expect(finishesTaskOffer(marked, null, [marked])).toBeNull();
  expect(finishesTaskOffer(lane("a", "closed"), TASK, [])).toBeNull();
  expect(finishesTaskOffer(lane("a", "completed", { taskFinishes: [{ taskId: TASK, at: "x", outcome: "moved" }] }), TASK, [])).toBeNull();
});

import type { BoardTask } from "@/lib/tasks/types";
import { patchTask } from "@/lib/tasks/commands";
import { taskCompletion, verifiedLanding, integrationBase, noCodeDelivery, lanePublishedPrototype } from "./taskFinish";
const HEAD = "a".repeat(40), BASE = "b".repeat(40), TIP = "c".repeat(40);
const END = "2026-11-18T10:00:00.000Z", MOVED = "2026-11-18T10:00:01.000Z";
const completionTask = (over: Partial<BoardTask> = {}): BoardTask => ({ id: TASK, project: "fixture", text: "Deliver export", status: "assigned", placement: "unplaced", assignments: [], createdAt: "2026-11-18T09:00:00.000Z", updatedAt: END, ...over });
const delivery = (over: Partial<Pipeline> = {}): Pipeline => ({ id: "delivery", taskIds: [TASK], state: "completed", closedAt: END, repoDir: "fixture-repo", branch: "work/export", baseBranch: "develop", baseRef: BASE, lastPassedCommit: HEAD, stages: [], runs: [], ...over } as Pipeline);
const proof = () => ({ source: "git" as const, repository: "fixture-repo", head: HEAD, baseBranch: "develop", baseTip: TIP, commit: TIP, verifiedAt: MOVED, method: "ancestry" as const });

test("internal code completion waits regardless of PR publication; one landed sibling cannot finish it", () => {
  const build = delivery();
  expect(taskCompletion(completionTask(), [build])).toMatchObject({ status: "assigned", column: "ready", mergeProgress: { state: "waiting" } });
  for (const prState of ["open", "draft", "closed", "merged", "unknown"]) {
    expect(taskCompletion(completionTask(), [build], { prState: () => prState }).column).toBe("ready");
  }
  expect(taskCompletion(completionTask(), [build, delivery({ id: "sibling", taskLanding: proof() })]).column).toBe("ready");
  expect(taskCompletion(completionTask(), [delivery({ taskLanding: proof() })])).toMatchObject({ status: "done", column: "done", completionBasis: "merged" });
});

test("every receipt binding is required and intermediate landings do not finish the outer delivery", () => {
  const lane = delivery({ taskLanding: proof() });
  expect(verifiedLanding(lane)).toBe(true);
  for (const over of [{ head: BASE }, { repository: "other-repo" }, { baseBranch: "main" }, { commit: "" }, { baseTip: "" }, { verifiedAt: "invalid" }]) {
    expect(verifiedLanding({ ...lane, taskLanding: { ...proof(), ...over } })).toBe(false);
  }
  const nested = delivery({ id: "child", baseBranch: "work/export" });
  expect(integrationBase(nested, [nested, lane])).toBe("develop");
  expect(integrationBase({ ...lane, baseBranch: lane.branch }, [lane])).toBeNull();
  expect(verifiedLanding({ ...nested, taskLanding: { ...proof(), baseBranch: "work/export" } }, [nested, lane])).toBe(false);
  expect(integrationBase({ ...nested, baseBranch: "work/export" }, [nested, { ...lane, baseBranch: nested.branch }])).toBeNull();
});

test("merge sequence stays Ready through active work, wait, refusal, decision and refresh; renewed build reopens progress", () => {
  const build = delivery();
  const merge = delivery({ id: "merger", state: "running", closedAt: null, stages: [{ id: "prepare", kind: "run", role: { roleId: "merger" } } as Pipeline["stages"][number]], runs: [{ stageId: "prepare", attempts: [{ state: "running", effectiveRole: { roleId: "merger" } }] } as Pipeline["runs"][number]], cursor: { stageId: "prepare" } as Pipeline["cursor"] });
  expect(taskCompletion(completionTask(), [build, merge])).toMatchObject({ column: "ready", mergeProgress: { state: "merging" } });
  expect(taskCompletion(completionTask(), [build, { ...merge, state: "needs_decision" }])).toMatchObject({ column: "ready", mergeProgress: { state: "decision" } });
  expect(taskCompletion(completionTask(), [build, { ...merge, state: "paused" }])).toMatchObject({ column: "ready", mergeProgress: { state: "paused" } });
  expect(taskCompletion(completionTask(), [build, { ...merge, stages: [], runs: [], refreshOf: { pipelineId: build.id, base: BASE } }]).column).toBe("ready");
  expect(taskCompletion(completionTask(), [build, { ...merge, stages: [], runs: [] }]).column).toBe("assigned");
  for (const [state, word] of [["blocked", "stopped"], ["merging", "merging"], ["waiting-checks", "checks"], ["updating", "preparing"], ["merged", "unverified"], ["cancelled", "paused"]] as const) {
    expect(taskCompletion(completionTask(), [{ ...build, merge: { state } as Pipeline["merge"] }])).toMatchObject({ column: "ready", mergeProgress: { state: word } });
  }
});

test("old automatic Done is corrected, later operator Done and ambiguous or already-done receipts are preserved", () => {
  const old = delivery({ taskFinishes: [{ taskId: TASK, at: MOVED, outcome: "moved" }] });
  const done = completionTask({ status: "done", doneAt: END });
  expect(taskCompletion(done, [old])).toMatchObject({ status: "assigned", column: "ready", corrected: true });
  for (const task of [ { ...done, operatorStatusAt: MOVED }, { ...done, statusBy: { actor: { kind: "operator" as const }, from: "assigned" as const, at: END } }, { ...done, doneAt: "2026-11-18T11:00:00Z" } ]) {
    expect(taskCompletion(task, [old])).toMatchObject({ status: "done", corrected: false });
  }
  expect(taskCompletion(done, [{ ...old, taskFinishes: [{ taskId: TASK, at: MOVED, outcome: "already-done" }] }]).status).toBe("done");
  expect(taskCompletion(done, [delivery({ baseRef: HEAD, taskFinishes: old.taskFinishes })])).toMatchObject({ status: "done", completionBasis: "no-code" });
  expect(taskCompletion(done, [{ ...old, taskLanding: proof() }]).status).toBe("done");
});

test("agent Done is refused before changing any task field; operator reaffirmation and no-code completion remain available", () => {
  const task = completionTask();
  const refused = patchTask([task], TASK, { status: "done", summary: { headline: "Ready", text: "Ready for integration" } }, MOVED, { actor: "agent", completionLanes: [delivery()] });
  expect(refused).toMatchObject({ ok: false, status: 409, code: "TASK_MERGE_UNVERIFIED" });
  expect(task.status).toBe("assigned");
  expect(task.summary).toBeUndefined();
  expect(patchTask([task], TASK, { status: "done" }, MOVED, { actor: "agent", completionLanes: [delivery({ taskLanding: proof() })] }).ok).toBe(true);
  expect(patchTask([task], TASK, { status: "done" }, MOVED, { actor: "agent", completionLanes: [delivery({ baseRef: HEAD })] }).ok).toBe(true);
  const manual = patchTask([{ ...task, status: "done", doneAt: END }], TASK, { status: "done" }, MOVED, { statusActor: { kind: "operator" } });
  expect(manual.ok && manual.task.operatorStatusAt).toBe(MOVED);
  expect(manual.ok && manual.task.statusBy?.actor.kind).toBe("operator");
});

test("read-only controller output is no-code, but a PR and unresolved links take precedence", () => {
  const report = delivery({ stages: [{ id: "report", kind: "run" } as Pipeline["stages"][number]], runs: [{ stageId: "report", attempts: [{ state: "passed", effectiveRole: { access: "read-only" } }] } as Pipeline["runs"][number]] });
  expect(noCodeDelivery(report)).toBe(true);
  expect(noCodeDelivery({ ...report, merge: { prNumber: 8 } as Pipeline["merge"] })).toBe(false);
  expect(noCodeDelivery(delivery({ publication: "internal" }))).toBe(false);
});

test("an idle merger host waits, an executing merger merges, and a later builder turn reopens implementation",()=>{
 const build=delivery();const file={path:"fixture-worker",conversationId:"conversation_worker",proc:"running",activity:"live",mtime:Date.parse(END)/1000,lastTurn:{startedAt:Date.parse(END)+1000,endedAt:null},agentActivity:{lastRecordAt:Date.parse(MOVED),turnStartedAt:Date.parse(END)+1000},durableLineage:{kind:"spawn",role:"merger",parentConversationId:null,reviewsConversationId:null,memberships:[]}} as unknown as import("@/lib/types").FileEntry;
 const task=completionTask({assignments:[{path:file.path,conversationId:file.conversationId!,panePid:null,state:"linked",at:END,error:null}]});
 expect(taskCompletion(task,[build],{now:Date.parse(MOVED)},[file])).toMatchObject({column:"ready",mergeProgress:{state:"merging"}});
 const idle={...file,activity:"idle" as const,lastTurn:{...file.lastTurn!,endedAt:Date.parse(MOVED)}};
 expect(taskCompletion(task,[build],{now:Date.parse(MOVED)},[idle])).toMatchObject({column:"ready",mergeProgress:{state:"waiting"}});
 expect(taskCompletion(task,[build],{now:Date.parse(MOVED)},[{...file,durableLineage:{...file.durableLineage!,role:"builder"}}]).column).toBe("assigned");
 const refused=patchTask([task],TASK,{status:"done"},MOVED,{actor:"agent",completionLanes:[delivery({taskLanding:proof()})],completionValid:()=>false});
 expect(refused).toMatchObject({ok:false,code:"TASK_COMPLETION_CHANGED"});
});

test("renewed code reopens an automatically merged task while operator Done remains a manual override",()=>{
 const landed=delivery({taskLanding:proof(),taskFinishes:[{taskId:TASK,at:MOVED,outcome:"moved"}]});
 const task=completionTask({status:"done",doneAt:END});const build=delivery({id:"new-work",state:"running",closedAt:null});
 expect(taskCompletion(task,[landed,build])).toMatchObject({status:"assigned",column:"assigned",completionBasis:"unfinished"});
 const next=delivery({id:"new-delivery",closedAt:MOVED});
 expect(taskCompletion(task,[landed,next])).toMatchObject({status:"assigned",column:"ready"});
 expect(taskCompletion({...task,operatorStatusAt:MOVED,statusBy:{actor:{kind:"operator"},from:"done",at:MOVED}},[landed,build]).status).toBe("done");
});

test("parallel deliveries show the most urgent unresolved state and remote status remains owner controlled",()=>{
 const running=delivery({merge:{state:"merging"} as Pipeline["merge"]});
 const stopped=delivery({id:"other-delivery",merge:{state:"blocked",reason:"Review refused"} as Pipeline["merge"]});
 expect(taskCompletion(completionTask(),[stopped],{ready:()=>true})).toMatchObject({mergeProgress:{state:"stopped"}});
 expect(taskCompletion(completionTask(),[running,stopped])).toMatchObject({column:"ready",mergeProgress:{state:"stopped",reason:"Review refused"}});
 const merger=delivery({id:"decision-lane",state:"needs_decision",stages:[{id:"prepare",kind:"run",role:{roleId:"merger"}} as Pipeline["stages"][number]]});
 expect(taskCompletion(completionTask(),[running,stopped,merger])).toMatchObject({column:"ready",mergeProgress:{state:"decision"}});
 const remote=completionTask({machine:"remote-fixture",status:"done",doneAt:END});
 expect(taskCompletion(remote,[delivery({taskFinishes:[{taskId:TASK,at:MOVED,outcome:"moved"}]})])).toMatchObject({status:"done",column:"done",completionBasis:"legacy",corrected:false});
});


test("a prototype exemption belongs to the latest terminal attempt and approved head", () => {
 const lane = delivery({stages:[{id:"publish",kind:"run",next:null} as Pipeline["stages"][number]],runs:[{stageId:"publish",attempts:[{n:1,state:"passed",report:{provenance:{head:HEAD}}}]} as Pipeline["runs"][number]]});
 const rounds=[{source:{pipelineId:lane.id,stageId:"publish",attempt:1}}] as unknown as BoardTask["prototypeReviews"];
 expect(lanePublishedPrototype(lane,rounds)).toBe(true);
 expect(lanePublishedPrototype({...lane,stages:[{...lane.stages[0]!,next:"later"}]},rounds)).toBe(false);
 expect(lanePublishedPrototype({...lane,runs:[{...lane.runs[0]!,attempts:[...lane.runs[0]!.attempts,{n:2,state:"failed"} as Pipeline["runs"][number]["attempts"][number]]}]},rounds)).toBe(false);
 expect(taskCompletion(completionTask({prototypeReviews:rounds}),[lane])).toMatchObject({column:"inbox",outstanding:[]});
});


test("a later implementation admission cannot be retired by an older verified landing", () => {
 const task=completionTask({assignments:[{path:"fixture-new-worker",conversationId:"conversation_new_worker",panePid:null,state:"spawning",error:null,at:MOVED}]});
 expect(taskCompletion(task,[delivery({taskLanding:proof()})])).toMatchObject({status:"assigned",column:"assigned",completionBasis:"unfinished"});
});

test("a real agent Done write without a finish receipt reopens for each renewed code obligation", () => {
  const landed = delivery({ taskLanding: proof() });
  const write = patchTask([completionTask()], TASK, { status: "done" }, MOVED, {
    actor: "agent", statusActor: { kind: "agent", role: "builder", conversationId: null }, completionLanes: [landed],
  });
  expect(write.ok).toBe(true);
  if (!write.ok) throw new Error("fixture Done was refused");
  expect(landed.taskFinishes).toBeUndefined();
  const renewed = [
    [landed, delivery({ id: "renewed", state: "running", closedAt: null })],
    [{ ...landed, lastPassedCommit: "d".repeat(40) }],
    [landed, delivery({ id: "renewed" })],
  ];
  for (const [i, rows] of renewed.entries()) {
    expect(taskCompletion(write.task, rows)).toMatchObject({ status: "assigned", column: i ? "ready" : "assigned", corrected: true });
    expect(taskCompletion({ ...write.task, operatorStatusAt: MOVED, statusBy: { actor: { kind: "operator" }, from: "done", at: MOVED } }, rows).status).toBe("done");
    expect(taskCompletion({ ...write.task, statusBy: undefined, doneAt: "2026-11-18T12:00:00Z" }, rows).status).toBe("done");
  }
  expect(taskCompletion(write.task, [landed])).toMatchObject({ status: "done", completionBasis: "merged" });
  expect(taskCompletion(write.task, [delivery({ baseRef: HEAD })])).toMatchObject({ status: "done", completionBasis: "no-code" });
});

test("a newer merger reservation supersedes an old refusal through queue, running and current refusal", () => {
  const old = { path: "spawn:old", conversationId: "conversation_old", panePid: null, state: "failed" as const, error: "Old refusal", at: END };
  const retry = { ...old, path: "spawn:retry", conversationId: "conversation_retry", state: "spawning" as const, at: MOVED, error: null };
  const ports = { assignmentRole: () => "merger" };
  expect(taskCompletion(completionTask({ assignments: [old] }), [delivery()], ports).mergeProgress).toMatchObject({ state: "stopped", reason: "Old refusal" });
  for (const assignments of [[old, retry], [retry, old]]) {
    const task = completionTask({ assignments });
    expect(taskCompletion(task, [delivery()], ports)).toMatchObject({ column: "ready", mergeProgress: { state: "waiting", reason: null } });
    const active = delivery({ id: "retry", state: "running", closedAt: null, cursor: { stageId: "merge" } as Pipeline["cursor"], stages: [{ id: "merge", kind: "run", role: { roleId: "merger" } } as Pipeline["stages"][number]], runs: [{ stageId: "merge", attempts: [{ state: "running", conversationId: retry.conversationId }] } as Pipeline["runs"][number]] });
    expect(taskCompletion(task, [delivery(), active], ports)).toMatchObject({ column: "ready", mergeProgress: { state: "merging", reason: null } });
    const failed = { ...task, assignments: assignments.map(a => a === retry ? { ...a, state: "failed" as const, error: "Current refusal" } : a) };
    expect(taskCompletion(failed, [delivery()], ports)).toMatchObject({ column: "ready", mergeProgress: { state: "stopped", reason: "Current refusal" } });
  }
  expect(taskCompletion(completionTask({ assignments: [old, { ...retry, at: END }] }), [delivery()], ports).mergeProgress?.state).toBe("stopped");
});


test("standalone implementation eligibility precedes stored Done and the agent write guard", () => {
  const landed = delivery({ taskLanding: proof() });
  const assignment = { path: "fixture-builder", conversationId: "conversation_builder", panePid: null, state: "linked" as const, at: END, error: null };
  const file = { path: assignment.path, conversationId: assignment.conversationId, proc: "running", lastTurn: { startedAt: Date.parse(MOVED), endedAt: null } } as import("@/lib/types").FileEntry;
  const done = completionTask({ status: "done", doneAt: END, assignments: [assignment], statusBy: { actor: { kind: "agent", role: "builder", conversationId: null }, from: "assigned", at: END } });
  const scenarios: Array<[BoardTask, import("./taskFinish").CompletionPorts]> = [
    [done, { files: [file] }],
    [{ ...done, assignments: [{ ...assignment, state: "spawning" as const, at: MOVED }] }, {}],
  ];
  for (const [task, ports] of scenarios) {
    expect(taskCompletion(task, [landed], ports)).toMatchObject({ status: "assigned", column: "assigned", implementationPending: true, completionBasis: "unfinished" });
    for (const status of ["assigned", "done"] as const) expect(patchTask([{ ...task, status }], TASK, { status: "done" }, MOVED, { actor: "agent", completionLanes: [landed], completionPorts: ports })).toMatchObject({ ok: false, code: "TASK_MERGE_UNVERIFIED" });
    expect(taskCompletion({ ...task, statusBy: { actor: { kind: "operator" }, from: "assigned", at: END } }, [landed], ports)).toMatchObject({ status: "done", completionBasis: "operator" });
  }
  expect(taskCompletion(done, [landed], { files: [file], assignmentRole: () => "merger" })).toMatchObject({ status: "done", implementationPending: false, completionBasis: "merged" });
});

test("closed landed implementation remains code beside an unchanged merger; discarded work stays exempt", () => {
  const unchanged = delivery({ id: "merger", baseRef: HEAD });
  const closed = delivery({ state: "closed", taskLanding: proof() });
  expect(taskCompletion(completionTask({ status: "done" }), [closed, unchanged])).toMatchObject({ completionBasis: "merged", column: "done" });
  for (const change of [{ lastPassedCommit: TIP }, { baseBranch: "main" }, { taskLanding: { ...proof(), head: BASE } }]) {
    const invalid = { ...closed, ...change };
    expect(taskCompletion(completionTask(), [invalid, unchanged])).toMatchObject({ column: "ready", completionBasis: "unfinished", outstanding: [invalid] });
  }
  delete closed.taskLanding;
  expect(taskCompletion(completionTask({ status: "done" }), [closed, unchanged]).completionBasis).toBe("no-code");
  expect(taskCompletion(completionTask(), [closed]).column).toBe("inbox");
});
