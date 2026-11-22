#!/usr/bin/env bun
/** Operator-authorized, one-time reconciliation. The default scope is a backup;
 * maintenance application requires its separate, explicit CLI option.
 * Never claims state ownership. Re-running preserves identical receipts. */
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { loadTasks, mutateTasks } from "../src/lib/tasks/store";
import { loadCompletionPipelinesForList, mutateArchivedTaskCompletion, withPipelineMutation } from "../src/lib/pipelines/store";
import { continuationFence, continuationReviewed } from "../src/lib/pipelines/approvedContinuation";
import { verifyReportDelivery, observeTaskLandings } from "../src/lib/forge/taskLanding";
import { noCodeDelivery, taskCompletion, verifiedLanding } from "../src/lib/pipelines/taskFinish";
import { lanePullRequest, pipelineRepository } from "../src/lib/forge/resolve";
import type { Pipeline } from "../src/lib/pipelines/types";
import type { AutoMergePorts } from "../src/lib/forge/autoMerge";
import { finishBoardTask } from "../src/lib/forge/autoMerge";

// The pinned operator request names these deliveries. This is NOT discovery by
// title, a guessed branch association, or authorization supplied by an agent.
export const SAND_FALL_REPAIR = [
  { key: "SND-3", idPrefix: "24a6334e", prs: [], replacements: [] },
  { key: "SND-4", idPrefix: "dc95a9ba", prs: [], replacements: [] },
  { key: "SND-7", idPrefix: "e2433130", prs: [40], replacements: [["6f061f65", "2796fb1d"], ["e3c972fe", "2796fb1d"]] },
  { key: "SND-8", idPrefix: "8e895565", prs: [39], replacements: [["c8633bcb", "9e505c2a"]] },
  { key: "SND-12", idPrefix: "a919ac4b", prs: [42], replacements: [] },
  { key: "SND-13", idPrefix: "c512cd74", prs: [43, 51], replacements: [["3cde9060", "bece8183"], ["a18f97a5", "e858360e"]] },
] as const;

const recordedHeads: Record<string, string> = {
  "6f061f65": "ce388cef7f2ed4e340f4d5bd60b653f9754d7c7c",
  "a18f97a5": "f109df5e568b5f1456de9e198a2a167f1459e996",
  "e858360e": "4e4b4e7d9440a3813a48b24cd37c9068b0c86bb8",
  "2796fb1d": "368c71a6e8f670ed28aa98c03b2c7c8043429230",
  "327eec8d": "140550115d6b1cafd2887ec311fe2761cb05f3d1",
  "3cde9060": "30c5c9ce537f3993ecee54a13c357ebf053f398c",
  "9e505c2a": "387ac5e9e9c8dbd66166b70e773b26b188bbf50c",
  "bece8183": "40e025022323a51edbf7c4761404ac78442d09a4",
  "c8633bcb": "5a827bf5c7c738d23f6a413b050e18c8b2ea182d",
  "e3c972fe": "b81bebf88517b3510b56c40b233edb37811a4820",
};

/** These three older approvals predate structured reviewer-role coverage:
 * two read-only verifier stages, and one retained independent integration
 * review. They were individually audited before authorizing this repair. */
function auditedApproval(lane: Pipeline): boolean {
  if (continuationReviewed(lane)) return true;
  const latest = lane.runs.map(r => r.attempts.filter(a => !a.historical).at(-1));
  if (latest.some(a => a?.report?.provenance.head === lane.lastPassedCommit
    && ["reviewer", "verifier"].includes(a.effectiveRole?.roleId ?? "") && a.state !== "passed")) return false;
  if (lane.id === "2796fb1d" && lane.lastPassedCommit === recordedHeads[lane.id]) return true;
  return ["9e505c2a", "e858360e"].includes(lane.id) && latest.some(a => a?.state === "passed"
    && a.effectiveRole?.roleId === "verifier" && a.effectiveRole.access === "read-only" && a.report?.provenance.head === lane.lastPassedCommit
    && a.report.provenance.state === "complete" && a.report.provenance.uncommitted?.length === 0);
}

const execute = promisify(execFile);
export async function repairSandfallCompletion(at: string, run = async (args: string[]) => (await execute("gh", args, { timeout: 30000, maxBuffer: 1024 * 1024 })).stdout,
  scope: "copy" | "approved-maintenance" = "copy") {
  const root = process.env.LLV_STATE_DIR;
  const scratch = process.env.TMPDIR;
  if (process.env.LLV_STATE_OWNER || !root) throw new Error("requires an explicit state directory without an owner token");
  if (scope === "copy" && (!scratch || !path.resolve(root).startsWith(path.resolve(scratch) + path.sep)
    || !fs.existsSync(path.join(root, "copied-state.json")))) throw new Error("requires an explicitly marked SQLite backup inside TMPDIR; live state is refused");
  if (!Number.isFinite(Date.parse(at))) throw new Error("invalid observation time");
  const tasks = loadTasks();
  const lanes = loadCompletionPipelinesForList();
  const controls = tasks.filter(t => t.key === "SND-18" && t.id.startsWith("e8098bc3"));
  if (controls.length !== 1) throw new Error("missing or ambiguous control task");
  const control = controls[0]!;
  const controlBefore = JSON.stringify(control);
  const taskRows = SAND_FALL_REPAIR.map(plan => {
    const matches = tasks.filter(t => t.id.startsWith(plan.idPrefix) && t.key === plan.key);
    if (matches.length !== 1) throw new Error(`missing or ambiguous authoritative task ${plan.key}`);
    const task = matches[0]!;
    return { plan, task, before: JSON.stringify(task) };
  });
  const project = taskRows[0]!.task.project;
  const retiredReviewIds = ["pr_fd3632b29640c9c5174adfc60ea9b4ae", "pr_79e66b2d56311302be8cb0a84b788be5"];
  if (taskRows.some(({ task }) => task.prototypeReviews?.some(r => !r.decision && !retiredReviewIds.includes(r.id)))) throw new Error("new operator question requires a separate decision");
  if (taskRows.some(({ task }) => task.project !== project || task.machine || task.hold && (task.hold.kind !== "postponed" || task.hold.by !== "agent" || task.hold.until !== "2026-11-23T16:00:00.000Z")))
    throw new Error("task identity or metadata hold changed");

  // Preflight the COMPLETE plan before the first write. Remote failures, changed
  // review heads, foreign projects and ambiguous PR records leave the copy alone.
  const deliveries = new Map<string, Pipeline>();
  for (const { plan, task } of taskRows) for (const number of plan.prs) {
    const candidates = lanes.filter(l => l.project === project && l.taskIds.includes(task.id) && l.delivery?.target.pr === number && l.state === "completed");
    if (candidates.length !== 1) throw new Error(`ambiguous recorded delivery for ${plan.key}`);
    const lane = candidates[0]!, repository = pipelineRepository(lane);
    if (!repository || lane.lastPassedCommit !== recordedHeads[lane.id] || !auditedApproval(lane) || !verifiedLanding(lane, lanes)) throw new Error(`unapproved delivery for ${plan.key}`);
    const view = JSON.parse(await run(["pr", "view", String(number), "--repo", repository, "--json", "state,headRefOid,baseRefName,mergeCommit,mergedAt"]));
    if (view.state !== "MERGED" || view.headRefOid !== lane.lastPassedCommit || view.baseRefName !== lane.taskLanding!.baseBranch
      || view.mergeCommit?.oid !== lane.taskLanding!.commit) throw new Error(`forge delivery changed for ${plan.key}`);
    deliveries.set(lane.id, lane);
  }
  for (const { plan, task } of taskRows) for (const [from, to] of plan.replacements) {
    const original = lanes.find(l => l.id === from), next = deliveries.get(to);
    if (!original || !next || original.lastPassedCommit !== recordedHeads[from] || original.state !== "completed" || original.repoDir !== next.repoDir || original.project !== project
      || !original.taskIds.includes(task.id) || original.taskIds.some(id => !taskRows.some(r => r.task.id === id)) || lanePullRequest(original))
      throw new Error(`source obligation changed for ${plan.key}`);
  }
  const reports = new Map<string, NonNullable<Pipeline["reportDelivery"]>>();
  for (const lane of lanes.filter(l => l.project === project && l.state === "completed" && l.taskIds.some(id => taskRows.some(r => r.task.id === id)))) {
    if (noCodeDelivery(lane)) continue;
    const report = await verifyReportDelivery(lane, () => Date.parse(at));
    if (report) reports.set(lane.id, report);
  }
  const mutate = async (id: string, change: (lane: Pipeline) => boolean) => {
    const hot = await withPipelineMutation(async (rows, persist) => {
      const row = rows.find(l => l.id === id);
      if (!row || !change(row)) return false;
      await persist(); return true;
    });
    return hot || mutateArchivedTaskCompletion(id, change);
  };
  for (const [id, receipt] of reports) await mutate(id, lane => {
    if (continuationFence(lane) !== receipt.fence) throw new Error("report changed during observation");
    lane.reportDelivery = receipt; return true;
  });
  const before = [...taskRows.map(r => r.task), control].map(task => ({ task: task.key, completionBasis: taskCompletion(task, lanes).completionBasis, column: taskCompletion(task, lanes).column }));
  mutateTasks(current => {
    for (const { plan, task, before } of taskRows) {
      const live = current.find(t => t.id === task.id);
      if (!live || JSON.stringify(live) !== before) throw new Error("task changed during observation");
      const selections = plan.replacements.map(([original, delivery]) => ({ original, delivery,
        originalFence: continuationFence(lanes.find(l => l.id === original)!), deliveryFence: continuationFence(deliveries.get(delivery)!) }));
      if (selections.length && !live.completionRecovery) live.completionRecovery = { at, selections,
        retiredReviewIds: live.prototypeReviews?.filter(r => !r.decision && retiredReviewIds.includes(r.id)).map(r => r.id) ?? [] };
      for (const number of plan.prs) {
        const lane = [...deliveries.values()].find(l => l.delivery!.target.pr === number)!;
        const repository = pipelineRepository(lane)!;
        if (!live.workLinks?.some(l => l.kind === "pr" && l.number === number && l.repository === repository && l.addedBy === "operator"))
          (live.workLinks ??= []).push({ repository, number, kind: "pr", addedAt: at, addedBy: "operator" });
      }
      // Release only the agent's metadata holds on the six named tasks, on the
      // copy. Preserve every operator timestamp, summary, assignment and lane.
      if (live.hold) { delete live.hold; if (live.status === "blocked") live.status = "assigned"; }
    }
    return { tasks: current, result: undefined };
  });
  const relevant = () => loadCompletionPipelinesForList().filter(l => l.project === project && l.taskIds.some(id => taskRows.some(r => r.task.id === id)));
  const ports: AutoMergePorts = { now: () => Date.parse(at), loadPipelines: relevant, mutate,
    pullRequestOf: lanePullRequest, cachedState: () => "merged", run,
    write: async () => { throw new Error("recovery never writes to the forge"); },
    setting: () => ({ enabled: false, changedAt: at, changedBy: "operator" }) };
  // Each ordinary observer call is bounded to two lanes. Use its normal queue,
  // advancing the observation clock only between calls, without process waits.
  for (let i = 0; i < lanes.length; i++) {
    ports.now = () => Date.parse(at) + i * 30001;
    await observeTaskLandings(ports, id => loadTasks().find(t => t.id === id));
    if (taskRows.every(({ task }) => taskCompletion(loadTasks().find(t => t.id === task.id)!, loadCompletionPipelinesForList()).column === "done")) break;
  }
  for (const { task } of taskRows) if (finishBoardTask(task.id) === "refused") throw new Error(`completion still blocked for ${task.key}`);
  const afterTasks = loadTasks(), afterLanes = loadCompletionPipelinesForList();
  const after = [...taskRows.map(r => r.task.id), control.id].map(id => {
    const task = afterTasks.find(t => t.id === id)!;
    const completion = taskCompletion(task, afterLanes);
    return { task: task.key, completionBasis: completion.completionBasis, column: completion.column,
      ...(id.startsWith("e8098bc3") ? { selection: "pending selection" } : {}) };
  });
  if (after.some(t => t.task !== "SND-18" && t.column !== "done") || JSON.stringify(afterTasks.find(t => t.id === control.id)) !== controlBefore)
    throw new Error("dry run did not meet the requested outcomes or changed the control");
  return { before, after };
}

if (import.meta.main) {
  const copy = process.argv.includes("--apply-to-copy"), maintenance = process.argv.includes("--apply-approved-maintenance");
  if (copy === maintenance) throw new Error("choose --apply-to-copy or --apply-approved-maintenance explicitly");
  console.log(JSON.stringify(await repairSandfallCompletion(new Date().toISOString(), undefined, copy ? "copy" : "approved-maintenance"), null, 2));
}
