import { afterAll, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import type { TaskPipelineReadModel } from "@/lib/pipelines/taskBinding";
import type { BoardTask } from "@/lib/tasks/types";
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "task-completion-api-"));
const oldState = process.env.LLV_STATE_DIR;
process.env.LLV_STATE_DIR = scratch;
process.env.LLV_VIEWER_CONTROL_URL = "http://127.0.0.1:1";
const { saveTasks, loadTasks } = await import("@/lib/tasks/store");
const { buildPipeline, savePipelines, loadPipelines } = await import("@/lib/pipelines/store");
const { viewerMcpBindings, productionDomainDependencies } = await import("./bindings");
const { createMcpToolService, MemoryMcpReceiptStore } = await import("./server");
const rest = await import("@/app/api/tasks/route");
const { PATCH } = await import("@/app/api/tasks/[id]/route");
const { taskRevision } = await import("@/lib/tasks/revision");
afterAll(() => {
  if(oldState === undefined)
    delete process.env.LLV_STATE_DIR;
  else
    process.env.LLV_STATE_DIR = oldState; fs.rmSync(scratch, { recursive: true, force: true });
});
type TaskAnswer = {
  ok: boolean;
  code?: string;
  total: number;
  tasks: TaskPipelineReadModel[];
  task: TaskPipelineReadModel;
};
const AT = "2026-11-18T10:00:00.000Z", MOVE = "2026-11-18T10:00:01.000Z";
const task = (id: string, over: Partial<BoardTask> = {}): BoardTask => ({ id, project: "fixture", text: `Export ${id}`, status: "done", doneAt: AT, doneAdmissions: [], placement: "unplaced", assignments: [], createdAt: AT, updatedAt: AT, ...over });
const lane = (id: string) => ({ ...buildPipeline({ id: `lane-${id}`, task: "Export", taskIds: [id], project: "fixture", repoDir: "fixture-repo", stages: [{ id: "build", kind: "run", prompt: "Export", next: null, effectiveRole: { roleId: null, engine: "codex", model: null, effort: null, access: "read-write", promptScaffold: null } }], srcPath: null, srcConversationId: null, now: AT, state: "draft" }), state: "completed" as const, cursor: null, closedAt: AT, baseRef: "b".repeat(40), baseBranch: "develop", lastPassedCommit: "a".repeat(40), taskFinishes: [{ taskId: id, at: MOVE, outcome: "moved" as const }] });
test("indexed and fallback MCP, REST filters and write acknowledgements agree before and after landing", async () => {
  const delivery = lane("delivery");
  const manual = task("manual", { operatorStatusAt: MOVE, statusBy: { actor: { kind: "operator" }, from: "assigned", at: MOVE } });
  saveTasks([task("delivery"), manual]);
  savePipelines([delivery]);
  let sequence = 0;
  const indexed = createMcpToolService(viewerMcpBindings(), new MemoryMcpReceiptStore());
  const fallback = createMcpToolService(viewerMcpBindings(undefined, undefined, { ...productionDomainDependencies, taskSelectionSource: () => null, pipelineSelectionSource: () => null } as never), new MemoryMcpReceiptStore());
  const call = (service: typeof indexed, name: string, args: Record<string, unknown>) => service.callTool(name, { clientRequestId: `completion-${++sequence}`, ...args }) as unknown as Promise<TaskAnswer>;
  for(const service of [indexed, fallback]) {
    for(const full of [false, true]) {
      const page = await call(service, "list_tasks", { project: "fixture", openOnly: true, limit: 1, full });
      expect(page.ok).toBe(true);
      expect(page.total).toBe(1);
      expect(page.tasks[0]).toMatchObject({ id: "delivery", status: "assigned", column: "ready", completionBasis: "unfinished", mergeProgress: { state: "waiting" } });
      const done = await call(service, "list_tasks", { project: "fixture", statuses: ["done"], full });
      expect(done.tasks.map((t: TaskPipelineReadModel) => t.id)).toEqual(["manual"]);
    }
    const read = await call(service, "get_task", { taskId: "delivery", compact: true });
    expect(read.task).toMatchObject({ status: "assigned", column: "ready" });
  }
  const restOpen = await rest.GET(new NextRequest("http://localhost/api/tasks?project=fixture&status=assigned"));
  expect((await restOpen.json()).tasks.map((t: TaskPipelineReadModel) => t.id)).toEqual(["delivery"]);
  const before = JSON.stringify(loadTasks());
  const refused = await call(indexed, "update_task", { taskId: "delivery", status: "done" });
  expect(refused).toMatchObject({ ok: false, code: "TASK_MERGE_UNVERIFIED" });
  expect(JSON.stringify(loadTasks())).toBe(before);
  const ack = await call(indexed, "update_task", { taskId: "delivery", text: "Export ready for integration" });
  expect(ack.task).toMatchObject({ status: "assigned", column: "ready" });
  const rows = loadPipelines();
  rows[0]!.taskLanding = { source: "git", repository: "fixture-repo", head: "a".repeat(40), baseBranch: "develop", baseTip: "c".repeat(40), commit: "c".repeat(40), verifiedAt: MOVE, method: "ancestry" };
  savePipelines(rows);
  for(const service of [indexed, fallback]) {
    const read = await call(service, "get_task", { taskId: "delivery", compact: true });
    expect(read.task).toMatchObject({ status: "done", column: "done", completionBasis: "merged" });
    const open = await call(service, "list_tasks", { project: "fixture", openOnly: true });
    expect(open.total).toBe(0);
  }
});
test("projection and actor fields submitted over REST cannot bypass completion; authenticated operator Done can be reaffirmed", async () => {
  const id = "authority";
  saveTasks([task(id, { status: "assigned", doneAt: undefined })]);
  savePipelines([lane(id)]);
  const req = (body: Record<string, unknown>, headers: Record<string, string> = {}) => new NextRequest(`http://localhost/api/tasks/${id}`, { method: "PATCH", headers: { "content-type": "application/json", host: "localhost", origin: "http://localhost", ...headers }, body: JSON.stringify(body) });
  const row = loadTasks()[0]!;
  const before = taskRevision(row);
  const refused = await PATCH(req({ status: "done", statusBy: { actor: { kind: "operator" } }, completionBasis: "merged", column: "done", taskLanding: { commit: "a".repeat(40) } }), { params: Promise.resolve({ id }) });
  expect(refused.status).toBe(400);
  expect((await refused.json()).code).toBe("TASK_READ_ONLY_FIELD");
  expect(taskRevision(loadTasks()[0]!)).toBe(before);
  const oldToken = process.env.LLV_OPERATOR_TOKEN;
  const token = crypto.randomUUID();
  process.env.LLV_OPERATOR_TOKEN = token;
  try {
    for(let i = 0;i < 2;i++) {
      const response = await PATCH(req({ status: "done" }, { "x-llv-operator-token": token }), { params: Promise.resolve({ id }) });
      expect(response.status).toBe(200);
      expect((await response.json()).task).toMatchObject({ status: "done", column: "done", completionBasis: "operator" });
    }
    expect(loadTasks()[0]!.statusBy?.actor.kind).toBe("operator");
  }
  finally {
    if(oldToken === undefined)
      delete process.env.LLV_OPERATOR_TOKEN;
    else
      process.env.LLV_OPERATOR_TOKEN = oldToken;
  }
});
test("selection retains PR obligations and invalidates a child when its parent target changes", async () => {
  const linked = lane("linked");
  linked.baseRef = linked.lastPassedCommit;
  linked.workLinks = [{ repository: "acme/atlas", number: 28, kind: "pr", addedAt: AT, addedBy: "agent" }];
  saveTasks([task("linked")]);
  savePipelines([linked]);
  const indexed = createMcpToolService(viewerMcpBindings(), new MemoryMcpReceiptStore());
  const fallback = createMcpToolService(viewerMcpBindings(undefined, undefined, { ...productionDomainDependencies, taskSelectionSource: () => null, pipelineSelectionSource: () => null } as never), new MemoryMcpReceiptStore());
  let seq = 0;
  const read = (service: typeof indexed) => service.callTool("list_tasks", { project: "fixture", openOnly: true, clientRequestId: `metadata-${++seq}` }) as unknown as Promise<TaskAnswer>;
  for(const service of [indexed, fallback])
    expect((await read(service)).tasks[0]).toMatchObject({ id: "linked", status: "assigned", column: "ready" });
  const parent = { ...lane("parent"), taskIds: [], finishesTaskIds: [], taskFinishes: [] };
  const child = { ...lane("nested"), baseBranch: parent.branch, taskFinishes: [], taskLanding: { source: "git" as const, repository: "fixture-repo", head: "a".repeat(40), baseBranch: "develop", baseTip: "c".repeat(40), commit: "c".repeat(40), verifiedAt: MOVE, method: "ancestry" as const } };
  saveTasks([task("nested", { status: "assigned", doneAt: undefined })]);
  savePipelines([child, parent]);
  for(const service of [indexed, fallback])
    expect((await read(service)).total).toBe(0);
  savePipelines([child, { ...parent, baseBranch: "staging" }]);
  for(const service of [indexed, fallback])
    expect((await read(service)).tasks[0]).toMatchObject({ id: "nested", status: "assigned", column: "ready" });
});
