import { describe, expect, test } from "bun:test";

import { OPERATOR_PAUSE_RESUME_ACTOR } from "@/lib/pauseResumeActor";
import type { Pipeline } from "@/lib/pipelines/types";
import { patchTask } from "@/lib/tasks/commands";
import type { BoardTask, TaskStatus } from "@/lib/tasks/types";

import { boardColumnOf, columnOfStatus, lanePullRequestOf, readySubject, shiftTarget, type LanePullRequest, type ReadyInput } from "./boardColumns";

/* docs/design/board-columns.md §3.2, row by row. Fixed ids and times. */

const AT = "2026-11-07T10:00:00.000Z";
const CLOSED = "2026-11-07T12:00:00.000Z";
const task: BoardTask = { id: "t1", project: "fixture", text: "Board columns", status: "assigned", placement: "unplaced", assignments: [], createdAt: AT, updatedAt: AT };

function lane(id: string, over: Partial<Pipeline> = {}): Pipeline {
  return { id, state: "completed", closedAt: CLOSED, runs: [], stages: [], taskIds: [task.id], ...over } as unknown as Pipeline;
}
function merge(state: string, prNumber: number | null = 24): Pipeline["merge"] {
  return { state, prNumber, repository: "owner/repo", requestedAt: CLOSED, chain: [] } as unknown as Pipeline["merge"];
}
function card(over: Partial<ReadyInput> = {}, lanes: Pipeline[] = [lane("l1")]): ReadyInput {
  return { task, status: "inbox", pipelines: lanes.map((pipeline) => ({ pipeline })), working: 0, reasons: [], ...over };
}
const open: LanePullRequest = { number: 24, url: "https://github.com/owner/repo/pull/24", state: "open" };
const prs = (map: Record<string, LanePullRequest>) => (id: string) => map[id] ?? null;

describe("boardColumnOf", () => {
  test("an optimistic write decides first; a write never targets Ready", () => {
    for (const [status, column] of [["done", "done"], ["assigned", "assigned"], ["blocked", "assigned"], ["inbox", "inbox"]] as const) {
      expect(boardColumnOf(card(), { override: status, pullRequest: prs({ l1: open }) }).column).toBe(column);
    }
  });

  test("derived Done is Done, even with an open PR on an older lane", () => {
    expect(boardColumnOf(card({ status: "done", task: { ...task, status:"done", statusBy:{actor:{kind:"operator"},from:"assigned",at:CLOSED} } }), { pullRequest: prs({ l1: open }) }).column).toBe("done");
  });

  test("a completed lane with an open or draft PR and no record is Ready, from Inbox and from In Progress", () => {
    for (const status of ["inbox", "assigned"] as TaskStatus[]) {
      const placed = boardColumnOf(card({ status }), { pullRequest: prs({ l1: open }) });
      expect(placed.column).toBe("ready");
      expect(placed.ready).toMatchObject({ pipelineId: "l1", pr: open, others: [] });
    }
    expect(boardColumnOf(card(), { pullRequest: prs({ l1: { ...open, state: "draft" } }) }).ready?.pr?.state).toBe("draft");
  });

  test("each live merge state and a blocked one is Ready; a blocked record with no PR yet too", () => {
    for (const state of ["queued", "checking", "waiting-checks", "updating", "merging", "blocked"]) {
      expect(boardColumnOf(card({}, [lane("l1", { merge: merge(state) })])).column).toBe("ready");
    }
    const noPr = boardColumnOf(card({}, [lane("l1", { merge: merge("blocked", null) })]));
    expect(noPr).toMatchObject({ column: "ready", ready: { pipelineId: "l1", pr: null, others: [] } });
  });

  test("a cancelled merge or automatic refresh stays Ready", () => {
    expect(boardColumnOf(card({}, [lane("l1", { merge: merge("cancelled") })]), { pullRequest: prs({ l1: open }) }).column).toBe("ready");
    const successor = lane("l2", { state: "running", closedAt: null });
    expect(boardColumnOf(card({ status: "assigned" }, [lane("l1", { merge: merge("refreshing") }), successor]), { pullRequest: prs({ l1: open }) }).column).toBe("assigned");
    expect(boardColumnOf(card({ status: "assigned" }, [lane("l1", { merge: merge("refreshing") })]), { pullRequest: prs({ l1: open }) }).column).toBe("ready");
  });

  test("a closed or coarsely merged PR stays Ready until integration is verified", () => {
    expect(boardColumnOf(card({ status: "inbox" }), { pullRequest: prs({ l1: { ...open, state: "closed" } }) }).column).toBe("ready");
    expect(boardColumnOf(card({ status: "assigned" }), { pullRequest: prs({ l1: { ...open, state: "merged" } }) }).column).toBe("ready");
    /* A record the runner holds while the forge already says closed. */
    expect(boardColumnOf(card({}, [lane("l1", { merge: merge("queued") })]), { pullRequest: prs({ l1: { ...open, state: "closed" } }) }).column).toBe("ready");
    /* No PR and nothing to merge: today's derived return. */
    expect(boardColumnOf(card({ status: "inbox" })).column).toBe("ready");
  });

  test("a hold, running work, a pending form or a conversation need keep the card In Progress", () => {
    const pr = { pullRequest: prs({ l1: open }) };
    expect(boardColumnOf(card({ status: "blocked", task: { ...task, status: "blocked", hold: { kind: "pr", note: "", ref: "31", by: "agent", since: AT } } as BoardTask }), pr).column).toBe("ready");
    expect(boardColumnOf(card({ status: "assigned", task: { ...task, hold: { kind: "operator", note: "x", by: "agent", since: AT } } as BoardTask }), pr).column).toBe("assigned");
    expect(boardColumnOf(card({ status: "inbox", task: { ...task, hold: { kind: "operator", note: "Answer first", by: "operator", since: AT } } as BoardTask }), pr).column).toBe("assigned");
    expect(boardColumnOf(card({ status: "assigned", working: 1 }), pr).column).toBe("assigned");
    expect(boardColumnOf(card({ status: "assigned" }, [lane("l1"), lane("l2", { state: "running", closedAt: null })]), pr).column).toBe("assigned");
    const form = { ...task, prototypeReview: { waitingReviewId: "pr_1", latestReviewId: "pr_1", title: "Layout", rounds: 1, createdAt: AT } } as BoardTask;
    expect(boardColumnOf(card({ status: "assigned", task: form }), pr).column).toBe("assigned");
    expect(boardColumnOf(card({ status: "assigned", reasons: [{ subject: "conversation", key: "c1" }] }), pr).column).toBe("assigned");
  });

  test("the subject lane's own merge stop is allowed; another lane's stop is not", () => {
    const stopped = card({ reasons: [{ subject: "pipeline", key: "pipeline:l1:merge" }] }, [lane("l1", { merge: merge("blocked") })]);
    expect(boardColumnOf(stopped).column).toBe("ready");
    expect(boardColumnOf(card({ reasons: [{ subject: "pipeline", key: "pipeline:l9" }] }, [lane("l1", { merge: merge("blocked") })])).column).toBe("inbox");
  });

  test("an operator status write after the lane ended decides the column", () => {
    const later = { ...task, statusBy: { actor: { kind: "operator" }, from: "inbox", at: "2026-11-07T13:00:00.000Z" } } as BoardTask;
    expect(boardColumnOf(card({ status: "assigned", task: later }), { pullRequest: prs({ l1: open }) }).column).toBe("assigned");
    expect(boardColumnOf(card({ status: "inbox", task: { ...later, status: "inbox" } }), { pullRequest: prs({ l1: open }) }).column).toBe("inbox");
    const earlier = { ...task, statusBy: { actor: { kind: "operator" }, from: "inbox", at: "2026-11-07T11:00:00.000Z" } } as BoardTask;
    expect(boardColumnOf(card({ status: "assigned", task: earlier }), { pullRequest: prs({ l1: open }) }).column).toBe("ready");
  });

  test("an agent status write after the lane ended leaves a qualifying card Ready", () => {
    /* DLG-5: an orchestrator reopened the task (done -> assigned) after its lane finished with an open PR. */
    const seat = { kind: "agent", role: "orchestrator", conversationId: "c-seat" };
    const reopened = { ...task, statusBy: { actor: seat, from: "done", at: "2026-11-07T13:00:00.000Z" } } as BoardTask;
    expect(boardColumnOf(card({ status: "assigned", task: reopened }), { pullRequest: prs({ l1: open }) })).toMatchObject({ column: "ready", ready: { pipelineId: "l1", pr: open, others: [] } });
    const stage = { ...task, status: "inbox", statusBy: { actor: { kind: "agent", role: "builder", conversationId: null }, from: "assigned", at: "2026-11-07T13:00:00.000Z" } } as BoardTask;
    expect(boardColumnOf(card({ status: "inbox", task: stage }), { pullRequest: prs({ l1: { ...open, state: "draft" } }) }).column).toBe("ready");
    /* It qualifies only through the other rules: an agent's write does not make a closed PR Ready. */
    expect(boardColumnOf(card({ status: "assigned", task: reopened }), { pullRequest: prs({ l1: { ...open, state: "closed" } }) }).column).toBe("ready");
  });

  test("the writers' own statusBy records: the operator's move decides, an agent's does not", () => {
    const stored: BoardTask = { ...task, status: "done" };
    const after = "2026-11-07T13:00:00.000Z";
    const byOperator = patchTask([stored], task.id, { status: "assigned" }, after, { statusActor: OPERATOR_PAUSE_RESUME_ACTOR });
    const byAgent = patchTask([stored], task.id, { status: "assigned" }, after, { statusActor: { kind: "agent", role: "orchestrator", conversationId: "c-seat" } });
    if (!byOperator.ok || !byAgent.ok) throw new Error("patch refused");
    const placed = (written: BoardTask) => boardColumnOf(card({ status: "assigned", task: written }), { pullRequest: prs({ l1: open }) }).column;
    expect(placed(byOperator.task)).toBe("assigned");
    expect(placed(byAgent.task)).toBe("ready");
  });

  test("an operator's write after the finish keeps deciding the column whatever an agent writes later", () => {
    const seat = { kind: "agent", role: "orchestrator", conversationId: "c-seat" } as const;
    const operatorAt = "2026-11-07T13:00:00.000Z";
    const agentAt = "2026-11-07T14:00:00.000Z";
    const placed = (written: BoardTask) => boardColumnOf(card({ status: written.status as "inbox" | "assigned", task: written }), { pullRequest: prs({ l1: open }) }).column;
    const byOperator = patchTask([{ ...task, status: "assigned" }], task.id, { status: "inbox" }, operatorAt, { statusActor: OPERATOR_PAUSE_RESUME_ACTOR });
    if (!byOperator.ok) throw new Error("patch refused");
    const byAgent = patchTask([byOperator.task], task.id, { status: "assigned" }, agentAt, { statusActor: seat });
    if (!byAgent.ok) throw new Error("patch refused");
    expect(byAgent.task.statusBy?.actor.kind).toBe("agent");
    expect(placed(byOperator.task)).toBe("inbox");
    expect(placed(byAgent.task)).toBe("assigned");
    /* An agent write with no named writer clears statusBy too; the operator's decision stays. */
    const unnamed = patchTask([byOperator.task], task.id, { status: "assigned" }, agentAt);
    if (!unnamed.ok) throw new Error("patch refused");
    expect(placed(unnamed.task)).toBe("assigned");
    /* A newer lane finishing ends the operator's decision. */
    const newer = lane("l2", { closedAt: "2026-11-07T15:00:00.000Z" });
    const both = card({ status: "assigned", task: byAgent.task }, [lane("l1"), newer]);
    expect(boardColumnOf(both, { pullRequest: prs({ l2: open }) }).column).toBe("ready");
  });

  test("the newest outstanding delivery is the subject; hidden deliveries retain their obligations", () => {
    const older = lane("old", { closedAt: "2026-11-06T10:00:00.000Z" });
    const newer = lane("new", { closedAt: "2026-11-07T15:00:00.000Z" });
    const both = prs({ old: { ...open, number: 20 }, new: open });
    expect(readySubject(card({}, [older, newer]), both)).toMatchObject({ pipelineId: "new", pr: open, others: ["old"] });
    expect(readySubject(card({}, [older, { ...newer, hiddenAt: CLOSED } as Pipeline]), both)?.pipelineId).toBe("new");
    /* The newest lane is not awaiting a merge: the card is not Ready. */
    expect(readySubject(card({}, [older, newer]), prs({ old: open }))?.pipelineId).toBe("new");
  });

  test("bands with no task keep today's place", () => {
    expect(boardColumnOf(card({ task: null, status: "inbox" })).column).toBe("inbox");
    expect(boardColumnOf(card({ task: null, status: "assigned" })).column).toBe("assigned");
  });
});

describe("column helpers", () => {
  test("written statuses map to writable columns", () => {
    expect((["inbox", "assigned", "blocked", "done"] as TaskStatus[]).map(columnOfStatus)).toEqual(["inbox", "assigned", "assigned", "done"]);
  });

  test("previous/next steps over the writable columns; Ready steps to In Progress and Done", () => {
    expect([shiftTarget("inbox", -1), shiftTarget("inbox", 1), shiftTarget("assigned", 1), shiftTarget("done", 1), shiftTarget("done", -1)]).toEqual([null, "assigned", "done", null, "assigned"]);
    expect([shiftTarget("ready", -1), shiftTarget("ready", 1)]).toEqual(["assigned", "done"]);
  });

  test("a lane's PR is its delivery PR, else its only PR", () => {
    const link = (number: number, via: string[]) => ({ key: `r#${number}`, kind: "pr" as const, repository: "r", number, url: `u${number}`, source: "auto" as const, via: via as never, state: "open" as const, checkedAt: null });
    expect(lanePullRequestOf({ links: [link(1, ["lane-branch"]), link(2, ["delivery-pr"])], noPr: false })?.number).toBe(2);
    expect(lanePullRequestOf({ links: [link(1, ["lane-branch"])], noPr: false })?.number).toBe(1);
    expect(lanePullRequestOf({ links: [link(1, ["manual"]), link(2, ["manual"])], noPr: false })).toBeNull();
    expect(lanePullRequestOf(null)).toBeNull();
  });
});

test("a merger permission remains actionable in Ready while an unrelated conversation ask stays In Progress",()=>{
 const merger=lane("merger",{state:"running",closedAt:null,stages:[{id:"prepare",kind:"run",role:{roleId:"merger"}} as Pipeline["stages"][number]]});
 const file={path:"fixture-merger",conversationId:"conversation_merge",proc:"running",durableLineage:{role:"merger"},pendingPermission:{id:"permission",tool:"Bash",command:"git push",reason:"Approve publication",reasonType:"safetyCheck",since:AT}} as unknown as import("@/lib/types").FileEntry;
 const row={...task,assignments:[{path:file.path,conversationId:file.conversationId,panePid:null,state:"linked" as const,error:null,at:AT}]};
 const subject=card({task:row,status:"assigned",members:[{file}],reasons:[{subject:"conversation",key:"permission",file}]},[lane("build"),merger]);
 expect(boardColumnOf(subject)).toMatchObject({column:"ready",ready:{mergeProgress:{state:"decision"}}});
 const unrelated={...file,path:"fixture-builder",durableLineage:{...file.durableLineage!,role:"builder"}};
 expect(boardColumnOf({...subject,reasons:[{subject:"conversation",key:"permission",file:unrelated}]}).column).toBe("assigned");
});


test("a merger decision's plain lane attention key remains in Ready", () => {
 const merger=lane("decision-merger",{state:"needs_decision",closedAt:null,stages:[{id:"prepare",kind:"run",role:{roleId:"merger"}} as Pipeline["stages"][number]]});
 const input=card({status:"assigned",reasons:[{subject:"pipeline",key:"pipeline:decision-merger"}]},[lane("delivery"),merger]);
 expect(boardColumnOf(input)).toMatchObject({column:"ready",ready:{mergeProgress:{state:"decision"}}});
});
