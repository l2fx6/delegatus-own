import { afterAll, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Pipeline } from "@/lib/pipelines/types";
import type { AutoMergePorts } from "@/lib/forge/autoMerge";
import type { BoardTask } from "./types";
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "completion-repair-"));
const oldState = process.env.LLV_STATE_DIR;
process.env.LLV_STATE_DIR = scratch;
const { saveTasks, loadTasks, loadTasksFile } = await import("./store");
const { buildPipeline, savePipelines, loadPipelines, isStoredPipeline, loadCompletionPipelinesForList, archiveSettledPipelines, mutateArchivedTaskCompletion } = await import("@/lib/pipelines/store");
const { repairAutomaticDone, DONE_MEANS_MERGED } = await import("./doneMeansMergedMigration");
const { pipelineTaskFinishState } = await import("@/lib/pipelines/taskFinish");
afterAll(() => {
  if(oldState === undefined)
    delete process.env.LLV_STATE_DIR;
  else
    process.env.LLV_STATE_DIR = oldState; fs.rmSync(scratch, { recursive: true, force: true });
});
const END = "2026-11-18T10:00:00.000Z", MOVE = "2026-11-18T10:00:01.000Z", NOW = "2026-11-18T11:00:00.000Z";
const task = (id: string, over: Partial<BoardTask> = {}): BoardTask => ({ id, project: "fixture", text: "Deliver export", status: "done", doneAt: END, doneAdmissions: [], placement: "unplaced", assignments: [], createdAt: "2026-11-18T09:00:00Z", updatedAt: END, ...over });
function lane(id: string): Pipeline {
  const row = buildPipeline({ id, task: "Export", taskIds: [id], project: "fixture", repoDir: "fixture-repo", stages: [{ id: "build", kind: "run", prompt: "Export", next: null, effectiveRole: { roleId: null, engine: "codex", model: null, effort: null, access: "read-write", promptScaffold: null } }], srcPath: null, srcConversationId: null, now: END, state: "draft" });
  return { ...row, state: "completed", cursor: null, closedAt: END, baseBranch: "develop", baseRef: "b".repeat(40), lastPassedCommit: "a".repeat(40), finishesTaskIds: [id], taskFinishes: [{ taskId: id, at: MOVE, outcome: "moved" }] };
}
function ports(rows: Pipeline[], failReceipt = false): AutoMergePorts {
  return {
    now: () => Date.parse(NOW), loadPipelines: () => rows, pullRequestOf: () => null, mutate: async (id: string, change: (lane: Pipeline) => boolean) => {
      if(failReceipt)
        throw new Error("receipt write interrupted"); const row = rows.find(r => r.id === id); return !!row && change(row);
    }
  } as unknown as AutoMergePorts;
}
test("repair uses real completion writes, preserves protected outcomes and replays a task-first crash", async () => {
  const rows = ["automatic", "manual", "already", "report", "merged", "ambiguous"].map(lane);
  rows[2]!.taskFinishes![0]!.outcome = "already-done";
  rows[3]!.baseRef = rows[3]!.lastPassedCommit;
  rows[4]!.taskLanding = { source: "git", repository: "fixture-repo", head: "a".repeat(40), baseBranch: "develop", baseTip: "c".repeat(40), commit: "c".repeat(40), verifiedAt: MOVE, method: "ancestry" };
  saveTasks(rows.map(row => task(row.id, row.id === "manual" ? { operatorStatusAt: NOW, statusBy: { actor: { kind: "operator" }, from: "done", at: NOW } } : row.id === "ambiguous" ? { doneAt: "2026-11-18T10:30:00Z" } : {})));
  await expect(repairAutomaticDone(ports(rows, true))).rejects.toThrow("receipt write interrupted");
  const corrected = loadTasks().find(t => t.id === "automatic")!;
  expect(corrected.status).toBe("assigned");
  expect(corrected.doneAt).toBeUndefined();
  expect(corrected.doneAdmissions).toBeUndefined();
  expect(corrected.statusBy?.actor).toMatchObject({ kind: "agent", role: "completion-correction" });
  expect(loadTasks().filter(t => t.status === "done").map(t => t.id).sort()).toEqual(["already", "ambiguous", "manual", "merged", "report"]);
  await repairAutomaticDone(ports(rows));
  expect(rows[0]!.taskFinishes![0]!.reclassifiedAt).toBe(NOW);
  expect(pipelineTaskFinishState(rows[0]!, "automatic")).toEqual({ kind: "marked" });
  savePipelines(rows);
  expect(loadPipelines().find(r => r.id === "automatic")!.taskFinishes![0]!.reclassifiedAt).toBe(NOW);
  const before = JSON.stringify(loadTasks());
  await repairAutomaticDone(ports(loadPipelines()));
  expect(JSON.stringify(loadTasks())).toBe(before);
  expect(loadTasksFile().migrations?.[DONE_MEANS_MERGED]).toBe(NOW);
});
test("optional proof decoding, reload and archived ownership keep the same completion evidence", async () => {
  const row = lane("archived");
  row.finishesTaskIds = [];
  row.taskFinishes = [];
  row.hiddenAt = END;
  row.taskLanding = { source: "git", repository: "fixture-repo", head: "a".repeat(40), baseBranch: "develop", baseTip: "c".repeat(40), commit: "c".repeat(40), verifiedAt: MOVE, method: "ancestry" };
  expect(isStoredPipeline(row)).toBe(true);
  expect(isStoredPipeline({ ...row, taskLanding: { ...row.taskLanding, head: "main" } })).toBe(false);
  savePipelines([row]);
  expect(loadPipelines()[0]!.taskLanding).toEqual(row.taskLanding);
  await archiveSettledPipelines(Date.parse("2026-11-25T10:00:00Z"));
  expect(loadCompletionPipelinesForList().find(l => l.id === row.id)!.taskLanding).toEqual(row.taskLanding);
  expect(await mutateArchivedTaskCompletion(row.id, live => { live.taskFinishes = [{ taskId: row.id, at: MOVE, outcome: "moved", reclassifiedAt: NOW }]; return true; })).toBe(true);
  expect(loadCompletionPipelinesForList().find(l => l.id === row.id)!.taskFinishes![0]!.reclassifiedAt).toBe(NOW);
});

test("an unacknowledged receipt remains replayable with unchanged inputs", async () => {
  const row = lane("receipt-retry");
  saveTasks([task(row.id)]);
  const retryPorts = ports([row]);
  retryPorts.mutate = async () => false;
  await repairAutomaticDone(retryPorts);
  expect(loadTasks()[0]!.status).toBe("assigned");
  await repairAutomaticDone(retryPorts);
  retryPorts.mutate = ports([row]).mutate;
  await repairAutomaticDone(retryPorts);
  expect(row.taskFinishes![0]!.reclassifiedAt).toBe(NOW);
});
