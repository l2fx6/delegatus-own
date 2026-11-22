import type { Pipeline } from "@/lib/pipelines/types";
import { afterAll, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { NextRequest } from "next/server";
import type { TaskPipelineReadModel } from "@/lib/pipelines/taskBinding";
import type { BoardTask } from "@/lib/tasks/types";
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "task-completion-api-"));
const oldState = process.env.LLV_STATE_DIR;
process.env.LLV_STATE_DIR = scratch;
process.env.LLV_VIEWER_CONTROL_URL = "http://127.0.0.1:1";
const { saveTasks, loadTasks, TASKS_FILE } = await import("@/lib/tasks/store");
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
  nextCursor?: string | null;
  tasks: TaskPipelineReadModel[];
  task: TaskPipelineReadModel;
};
const AT = "2026-11-18T10:00:00.000Z", MOVE = "2026-11-18T10:00:01.000Z";
const task = (id: string, over: Partial<BoardTask> = {}): BoardTask => ({ id, project: "fixture", text: `Export ${id}`, status: "done", doneAt: AT, doneAdmissions: [], placement: "unplaced", assignments: [], createdAt: AT, updatedAt: AT, ...over });
const lane = (id: string) => ({ ...buildPipeline({ id: `lane-${id}`, task: "Export", taskIds: [id], project: "fixture", repoDir: "fixture-repo", stages: [{ id: "build", kind: "run", prompt: "Export", next: null, effectiveRole: { roleId: null, engine: "codex", model: null, effort: null, access: "read-write", promptScaffold: null } }], srcPath: null, srcConversationId: null, now: AT, state: "draft" }), state: "completed" as const, cursor: null, closedAt: AT, baseRef: "b".repeat(40), baseBranch: "develop", lastPassedCommit: "a".repeat(40), taskFinishes: [{ taskId: id, at: MOVE, outcome: "moved" as const }] });

test("observed report receipts survive the store, a fresh process and indexed/fallback API projection", async () => {
  const { verifyReportDelivery } = await import("@/lib/forge/taskLanding");
  const { taskCompletion } = await import("@/lib/pipelines/taskFinish");
  const directory = path.join(scratch, "report-repository"); fs.mkdirSync(directory);
  const git = (...args: string[]) => execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "user.name=Fixture", "-c", `user.email=${["fixture", "example.invalid"].join("@")}`, "-c", "commit.gpgsign=false", ...args],
    { cwd: directory, env: { ...process.env, GIT_AUTHOR_DATE: AT, GIT_COMMITTER_DATE: AT }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git("init", "-b", "develop"); fs.writeFileSync(path.join(directory, "base.txt"), "Base\n"); git("add", "."); git("commit", "-m", "Base");
  const base = git("rev-parse", "HEAD");
  fs.mkdirSync(path.join(directory, "reports")); fs.writeFileSync(path.join(directory, "reports/report.html"), "Reviewed report\n"); git("add", "."); git("commit", "-m", "Report");
  const head = git("rev-parse", "HEAD"), id = "report-delivered";
  const report: Pipeline = { ...lane(id), repoDir: directory, baseRef: base, lastPassedCommit: head, finishesTaskIds: [id], taskFinishes: [] };
  report.worktreeDir = path.join(path.dirname(directory), `${path.basename(directory)}-pipeline-${report.id}`);
  report.stages[0]!.next = "review";
  const role = { roleId: "reviewer", engine: "codex", model: null, effort: null, access: "read-only", promptScaffold: "Review delivery" } as const;
  report.stages.push({ id: "review", kind: "run", prompt: "Review", role: { roleId: "reviewer" }, next: null, onFail: null, effectiveRole: role });
  report.runs.push({ stageId: "review", attempts: [{ n: 1, launchId: null, conversationId: null, sessionId: null, agentPath: null, paneId: null, flowId: null,
    startedAt: AT, completedAt: AT, historical: false, budgetSpent: false, input: null, activatedBy: null, output: null, verdict: { status: "pass", findings: [] }, error: null,
    state: "passed", effectiveRole: role, report: { seq: 1, at: AT, actor: { kind: "agent", role: "reviewer", conversationId: "fixture-review" }, verdict: { status: "pass", findings: [] }, summary: null, calls: 1,
      provenance: { state: "complete", head, branch: report.branch, uncommitted: [], pullRequest: null, outputs: [] } } }] });
  const receipt = await verifyReportDelivery(report, () => Date.parse(MOVE));
  expect(receipt?.delivered).toHaveLength(1);
  report.reportDelivery = receipt!;
  const stored = task(id, { status: "assigned", doneAt: undefined });
  saveTasks([stored]); savePipelines([report]);
  expect(loadPipelines()[0]!.reportDelivery).toEqual(receipt!);
  expect(taskCompletion(stored, loadPipelines()).completionBasis).toBe("no-code");
  const probe = path.join(scratch, "read-report.mjs");
  fs.writeFileSync(probe, `import {loadTasks} from ${JSON.stringify(new URL("../tasks/store.ts", import.meta.url).href)}; import {loadPipelines} from ${JSON.stringify(new URL("../pipelines/store.ts", import.meta.url).href)}; import {taskCompletion} from ${JSON.stringify(new URL("../pipelines/taskFinish.ts", import.meta.url).href)}; console.log(taskCompletion(loadTasks(${JSON.stringify(TASKS_FILE)})[0],loadPipelines()).completionBasis);`);
  expect(execFileSync(process.execPath, [probe], { env: process.env, encoding: "utf8" }).trim()).toBe("no-code");
  const indexed = createMcpToolService(viewerMcpBindings(), new MemoryMcpReceiptStore());
  const fallback = createMcpToolService(viewerMcpBindings(undefined, undefined, { ...productionDomainDependencies, taskSelectionSource: () => null, pipelineSelectionSource: () => null } as never), new MemoryMcpReceiptStore());
  let sequence = 0;
  for (const service of [indexed, fallback]) {
    const result = await service.callTool("list_tasks", { project: "fixture", full: true, statuses: ["done"], clientRequestId: `report-list-${++sequence}` }) as unknown as TaskAnswer;
    expect(result.tasks[0]).toMatchObject({ id, column: "done", completionBasis: "no-code" });
    const refused = await service.callTool("update_task", { taskId: id, completionRecovery: { at: AT, selections: [] }, clientRequestId: `report-spoof-${++sequence}` }) as unknown as TaskAnswer;
    expect(refused.ok).toBe(false);
  }
  const raw = loadPipelines(); raw[0]!.lastPassedCommit = base; savePipelines(raw);
  const changed = await indexed.callTool("list_tasks", { project: "fixture", full: true, clientRequestId: "report-changed" }) as unknown as TaskAnswer;
  expect(changed.tasks[0]!.column).not.toBe("done");
});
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
  const refused = await PATCH(req({ status: "done", statusBy: { actor: { kind: "operator" } }, completionBasis: "merged", column: "done", taskLanding: { commit: "a".repeat(40) }, completionParents: [], completionWorkers: [] }), { params: Promise.resolve({ id }) });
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

test("task PR selection records only the server-attributed project seat conversation", async () => {
  saveTasks([task("seat-link", { status: "assigned", doneAt: undefined }), task("unseated-link", { status: "assigned", doneAt: undefined }),
    task("foreign-seat-link", { status: "assigned", doneAt: undefined })]);
  savePipelines([]);
  let seats: Array<{ conversationId: string; project: string }> = [{ conversationId: "seat-conversation", project: "fixture" }];
  const dependencies = { ...productionDomainDependencies,
    callerAttribution: () => ({ kind: "manager", conversationId: "seat-conversation", role: "orchestrator" }),
    authorizedSeats: () => seats,
  } as never;
  const service = createMcpToolService(viewerMcpBindings(undefined, undefined, dependencies), new MemoryMcpReceiptStore());
  let request = 0;
  const attach = (taskId: string) => service.callTool("update_task", { taskId, attachLinks: "acme/atlas#7", linkKind: "pr", clientRequestId: `seat-link-${++request}` });
  expect(await attach("seat-link")).toMatchObject({ ok: true });
  expect(loadTasks().find(row => row.id === "seat-link")!.workLinks).toMatchObject([{ addedBy: "agent",
    approvedBySeat: { project: "fixture", conversationId: "seat-conversation" } }]);
  seats = [];
  expect(await attach("unseated-link")).toMatchObject({ ok: true });
  expect(loadTasks().find(row => row.id === "unseated-link")!.workLinks?.[0]).not.toHaveProperty("approvedBySeat");
  seats = [{ conversationId: "seat-conversation", project: "another-project" }];
  expect(await attach("foreign-seat-link")).toMatchObject({ ok: true });
  expect(loadTasks().find(row => row.id === "foreign-seat-link")!.workLinks?.[0]).not.toHaveProperty("approvedBySeat");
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

test("standalone merger lifecycle agrees across indexed and fallback MCP, REST, acknowledgements and board", async () => {
  const { setSystemTime } = await import("bun:test");
  const { agentRegistry } = await import("@/lib/agent/registry");
  const { currentFileScan, resetFilesRouteCacheForTests, setFileScanRunnerForTests } = await import("@/lib/scanner/scanCache");
  const { boardColumnOf } = await import("@/fork/board/boardColumns");
  const now = Date.parse(MOVE) + 1000;
  setSystemTime(new Date(now));
  const begun = agentRegistry().beginSpawnRequest({engine:"codex",cwd:scratch,role:"merger",explicitProject:"fixture",launchProfile:{title:"Integrate export"}});
  if (begun.kind !== "created") throw new Error("fixture merger was not reserved");
  const conversationId = begun.receipt.conversationId;
  const previous = agentRegistry().beginSpawnRequest({engine:"codex",cwd:scratch,role:"merger",explicitProject:"fixture",launchProfile:{title:"Previous integration"}});
  if (previous.kind !== "created") throw new Error("fixture previous merger was not reserved");
  const previousId = previous.receipt.conversationId;
  const indexed = createMcpToolService(viewerMcpBindings(), new MemoryMcpReceiptStore());
  const fallback = createMcpToolService(viewerMcpBindings(undefined, undefined, {...productionDomainDependencies,taskSelectionSource:()=>null,pipelineSelectionSource:()=>null} as never), new MemoryMcpReceiptStore());
  let sequence = 0;
  try {
    for (const state of ["active", "idle", "queued", "failed"]) {
      const delivery = {...lane("standalone"),taskFinishes:[]};
      const worker = {path:"fixture-merger",conversationId,proc:"running",activity:state === "active" ? "live" : "idle",mtime:now/1000,lastTurn:{startedAt:now-1000,endedAt:state === "active" ? null : now},agentActivity:{lastRecordAt:now,turnStartedAt:now-1000},durableLineage:{kind:"spawn",role:"merger",parentConversationId:null,reviewsConversationId:null,memberships:[]}} as unknown as import("@/lib/types").FileEntry;
      const t = task("standalone",{status:"assigned",doneAt:undefined,assignments:[{path:"spawn:previous-refusal",conversationId:previousId,panePid:null,state:"failed",at:AT,error:"Previous refusal"},{path:worker.path,conversationId,panePid:null,state:state === "queued" ? "spawning" : state === "failed" ? "failed" : "linked",at:MOVE,error:state === "failed" ? "Merge refused" : null}]});
      saveTasks([t]); savePipelines([delivery]);
      resetFilesRouteCacheForTests();
      setFileScanRunnerForTests(async()=>({files:state === "queued" || state === "failed" ? [] : [worker],projectCatalog:[],complete:true}));
      await currentFileScan({fresh:true});
      const expected = {status:"assigned",column:"ready",mergeProgress:{state:state === "active" ? "merging" : state === "failed" ? "stopped" : "waiting"}};
      for (const service of [indexed,fallback]) {
        for (const [name,args] of [["get_task",{taskId:t.id,compact:true}],["update_task",{taskId:t.id,text:`Export ${state}`}]] as const) {
          const reply = await service.callTool(name,{...args,clientRequestId:`standalone-${++sequence}`}) as unknown as TaskAnswer;
          expect(reply.ok).toBe(true);expect(reply.task).toMatchObject(expected);
        }
        const list = await service.callTool("list_tasks",{project:"fixture",openOnly:true,clientRequestId:`standalone-${++sequence}`}) as unknown as TaskAnswer;
        expect(list.tasks[0]).toMatchObject(expected);
      }
      const response = await rest.GET(new NextRequest("http://localhost/api/tasks?project=fixture&status=assigned"));
      const row = (await response.json()).tasks[0];expect(row).toMatchObject(expected);
      const ackResponse=await PATCH(new NextRequest(`http://localhost/api/tasks/${t.id}`,{method:"PATCH",headers:{"content-type":"application/json",host:"localhost",origin:"http://localhost"},body:JSON.stringify({text:`Export ${state} acknowledged`})}),{params:Promise.resolve({id:t.id})});
      expect(ackResponse.status).toBe(200);expect((await ackResponse.json()).task).toMatchObject(expected);
      const placement=boardColumnOf({task:row,status:row.status,pipelines:[{pipeline:delivery}],members:state === "queued" || state === "failed" ? [] : [{file:worker}],working:state === "active" ? 1 : 0,reasons:[]});
      expect(placement.column).toBe("ready");expect(placement.ready?.mergeProgress).toMatchObject(expected.mergeProgress);
    }
  } finally { setSystemTime();setFileScanRunnerForTests(null);resetFilesRouteCacheForTests(); }
});

test("cold keyed completion reads stay bounded as unrelated completed tasks grow", async () => {
  const { taskSelectionSource } = await import("@/lib/tasks/store");
  for (const count of [1,80,160]) {
    const tasks = Array.from({length:count},(_,i)=>task(`keyed-${count}-${i}`,{status:"assigned",doneAt:undefined}));
    saveTasks(tasks); savePipelines(tasks.map(t=>lane(t.id)));
    const source = taskSelectionSource()!;let reads=0;
    const service = createMcpToolService(viewerMcpBindings(undefined,undefined,{...productionDomainDependencies,taskSelectionSource:()=>({...source,read:(id:string)=>{reads++;return source.read(id);}})}),new MemoryMcpReceiptStore());
    const { taskCompletionSelection } = await import("./taskCompletionSelection");
    const index = taskCompletionSelection(source.filename,productionDomainDependencies.pipelineSelectionSource!()!.filename);
    const laneRows = index.work.laneRows;
    const reply = await service.callTool("get_task",{taskId:tasks[0]!.id,compact:true,clientRequestId:`keyed-${count}`}) as unknown as TaskAnswer;
    expect(reply.ok).toBe(true);expect(reply.task.column).toBe("ready");expect(reads).toBe(1);expect(index.work.laneRows-laneRows).toBe(1);
  }
});

test("observed PR repository proof survives the store reader and expires when its integration repository changes", async () => {
  const { observeTaskLandings } = await import("@/lib/forge/taskLanding");
  const { lanePullRequest } = await import("@/lib/forge/resolve");
  const { verifiedLanding } = await import("@/lib/pipelines/taskFinish");
  const delivery = {...lane("persisted-pr"),taskFinishes:[]};
  delivery.delivery = {target:{repository:"fixture-repo",remote:"https://github.com/acme/atlas.git",branch:`refs/heads/${delivery.branch}`,pr:7},disposition:"owner",publish:"enabled",ownerId:delivery.id,epoch:1,active:false,journal:[]};
  saveTasks([task("persisted-pr",{status:"assigned",doneAt:undefined})]);savePipelines([delivery]);
  await observeTaskLandings({loadPipelines,now:()=>Date.parse(MOVE),pullRequestOf:lanePullRequest,run:async()=>JSON.stringify({state:"MERGED",headRefOid:delivery.lastPassedCommit,baseRefName:"develop",mergeCommit:{oid:"c".repeat(40)},mergedAt:MOVE}),mutate:async(id:string,change:(lane:Pipeline)=>boolean)=>{
    const rows=loadPipelines();const row=rows.find(l=>l.id===id)!;if(!change(row)) return false;savePipelines(rows);return true;
  }} as unknown as import("@/lib/forge/autoMerge").AutoMergePorts);
  const [stored] = loadPipelines();
  expect(stored!.taskLanding).toMatchObject({source:"pr",prRepository:"acme/atlas",prNumber:7});expect(verifiedLanding(stored!)).toBe(true);
  const rows=loadPipelines();rows[0]!.delivery!.target.remote="https://github.com/acme/other.git";savePipelines(rows);
  expect(verifiedLanding(loadPipelines()[0]!)).toBe(false);
  const service=createMcpToolService(viewerMcpBindings(),new MemoryMcpReceiptStore());
  const reply=await service.callTool("get_task",{taskId:"persisted-pr",compact:true,clientRequestId:"persisted-pr-changed"}) as unknown as TaskAnswer;
  expect(reply.task).toMatchObject({status:"assigned",column:"ready"});
});

test("an unrelated worker scan does not reload other tasks into the completion index", async () => {
  const { currentFileScan, resetFilesRouteCacheForTests, setFileScanRunnerForTests } = await import("@/lib/scanner/scanCache");
  const { taskCompletionSelection } = await import("./taskCompletionSelection");
  const { taskSelectionSource } = await import("@/lib/tasks/store");
  const rows=Array.from({length:80},(_,i)=>task(`worker-index-${i}`,{status:"assigned",doneAt:undefined,assignments:[{path:`fixture-worker-${i}`,conversationId:`conversation_fixture_${i}`,panePid:null,state:"linked",at:AT,error:null}]}));
  saveTasks(rows);savePipelines(rows.map(t=>lane(t.id)));
  const source=taskSelectionSource()!;
  const index=taskCompletionSelection(source.filename,productionDomainDependencies.pipelineSelectionSource!()!.filename);
  const service=createMcpToolService(viewerMcpBindings(),new MemoryMcpReceiptStore());
  try {
    resetFilesRouteCacheForTests();setFileScanRunnerForTests(async()=>({files:[],projectCatalog:[],complete:true}));await currentFileScan({fresh:true});
    const first=await service.callTool("list_tasks",{project:"fixture",limit:1,clientRequestId:"worker-index-first"}) as unknown as TaskAnswer;expect(first.ok).toBe(true);
    const before=index.work.taskReads;
    resetFilesRouteCacheForTests();setFileScanRunnerForTests(async()=>({files:[{path:"fixture-unrelated",conversationId:"conversation_unrelated",proc:"running",activity:"live",mtime:Date.parse(MOVE)/1000} as unknown as import("@/lib/types").FileEntry],projectCatalog:[],complete:true}));await currentFileScan({fresh:true});
    const second=await service.callTool("list_tasks",{project:"fixture",limit:1,cursor:first.nextCursor,clientRequestId:"worker-index-second"}) as unknown as TaskAnswer;expect(second.ok).toBe(true);expect(second.tasks[0]!.id).not.toBe(first.tasks[0]!.id);
    expect(index.work.taskReads).toBe(before);
  } finally {setFileScanRunnerForTests(null);resetFilesRouteCacheForTests();}
});

test("keyed and indexed lists prefer a hot parent over its older archived record", async () => {
  const { archiveSettledPipelines } = await import("@/lib/pipelines/store");
  const parent={...lane("precedence-parent"),taskIds:[],taskFinishes:[],baseBranch:"staging",hiddenAt:AT};
  savePipelines([parent]);await archiveSettledPipelines(Date.parse("2026-11-25T10:00:00Z"));
  const child={...lane("precedence"),taskFinishes:[],baseBranch:parent.branch,taskLanding:{source:"git" as const,repository:"fixture-repo",head:"a".repeat(40),baseBranch:"develop",baseTip:"c".repeat(40),commit:"c".repeat(40),verifiedAt:MOVE,method:"ancestry" as const}};
  saveTasks([task("precedence",{status:"assigned",doneAt:undefined})]);savePipelines([child,{...parent,hiddenAt:null,baseBranch:"develop"}]);
  const service=createMcpToolService(viewerMcpBindings(),new MemoryMcpReceiptStore());
  const read=await service.callTool("get_task",{taskId:"precedence",compact:true,clientRequestId:"precedence-keyed"}) as unknown as TaskAnswer;
  expect(read.task).toMatchObject({status:"done",column:"done"});
  const list=await service.callTool("list_tasks",{project:"fixture",statuses:["done"],clientRequestId:"precedence-list"}) as unknown as TaskAnswer;
  expect(list.tasks[0]).toMatchObject({id:"precedence",status:"done",column:"done"});
});

test("keyed lane contexts reuse unchanged facts, ignore unrelated changes and evict after their bound", async () => {
  const { taskCompletionSelection } = await import("./taskCompletionSelection");
  const { taskSelectionSource } = await import("@/lib/tasks/store");
  const rows=Array.from({length:70},(_,i)=>task(`key-cache-${i}`,{status:"assigned",doneAt:undefined}));
  saveTasks(rows);savePipelines(rows.map(t=>lane(t.id)));
  const source=taskSelectionSource()!,index=taskCompletionSelection(source.filename,productionDomainDependencies.pipelineSelectionSource!()!.filename);
  const service=createMcpToolService(viewerMcpBindings(),new MemoryMcpReceiptStore());let sequence=0;
  const read=async(id:string)=>{const reply=await service.callTool("get_task",{taskId:id,compact:true,clientRequestId:`key-cache-${++sequence}`}) as unknown as TaskAnswer;expect(reply.ok).toBe(true);return reply;};
  await read(rows[0]!.id);const initial=index.work.laneRows;await read(rows[0]!.id);expect(index.work.laneRows).toBe(initial);
  const lanes=loadPipelines();lanes[69]!.closedAt=MOVE;savePipelines(lanes);await read(rows[0]!.id);expect(index.work.laneRows).toBe(initial);
  lanes[0]!.taskLanding={source:"git",repository:"fixture-repo",head:lanes[0]!.lastPassedCommit,baseBranch:"develop",baseTip:"c".repeat(40),commit:"c".repeat(40),verifiedAt:MOVE,method:"ancestry"};savePipelines(lanes);
  expect((await read(rows[0]!.id)).task.column).toBe("done");expect(index.work.laneRows).toBe(initial+1);
  for(const row of rows.slice(1)) await read(row.id);
  const before=index.work.laneRows;await read(rows[0]!.id);expect(index.work.laneRows).toBe(before+1);
});

test("link acknowledgement keeps archived parent context for a merger reservation without a transcript", async () => {
  const { agentRegistry } = await import("@/lib/agent/registry");
  const { archiveSettledPipelines } = await import("@/lib/pipelines/store");
  const begun=agentRegistry().beginSpawnRequest({engine:"codex",cwd:scratch,role:"merger",explicitProject:"fixture",launchProfile:{title:"Integrate linked export"}});
  if(begun.kind !== "created") throw new Error("fixture merger was not reserved");
  const parent={...lane("link-parent"),taskIds:[],taskFinishes:[],hiddenAt:AT};savePipelines([parent]);await archiveSettledPipelines(Date.parse("2026-11-25T10:00:00Z"));
  const child={...lane("link-context"),taskFinishes:[],srcConversationId:begun.receipt.conversationId,baseBranch:parent.branch,taskLanding:{source:"git" as const,repository:"fixture-repo",head:"a".repeat(40),baseBranch:parent.branch,baseTip:"c".repeat(40),commit:"c".repeat(40),verifiedAt:MOVE,method:"ancestry" as const}};
  saveTasks([task("link-context",{status:"assigned",doneAt:undefined})]);savePipelines([child]);
  const service=createMcpToolService(viewerMcpBindings(),new MemoryMcpReceiptStore());
  const ack=await service.callTool("link_task_to_pipeline",{taskId:"link-context",pipelineId:child.id,full:true,clientRequestId:"link-context-ack"}) as unknown as TaskAnswer;
  expect(ack.ok).toBe(true);expect(ack.task).toMatchObject({status:"assigned",column:"ready"});
  const read=await service.callTool("get_task",{taskId:"link-context",compact:true,clientRequestId:"link-context-read"}) as unknown as TaskAnswer;
  expect(read.task.column).toBe(ack.task.column);
});

test("direct MCP agent Done is reevaluated without a finish receipt across reads, filters, REST and board", async () => {
  const { setSystemTime } = await import("bun:test");
  const { boardColumnOf } = await import("@/fork/board/boardColumns");
  const id = "direct-done";
  const landed = { ...lane(id), taskFinishes: [], taskLanding: { source: "git" as const, repository: "fixture-repo", head: "a".repeat(40), baseBranch: "develop", baseTip: "c".repeat(40), commit: "c".repeat(40), verifiedAt: AT, method: "ancestry" as const } };
  const indexed = createMcpToolService(viewerMcpBindings(), new MemoryMcpReceiptStore());
  const fallback = createMcpToolService(viewerMcpBindings(undefined, undefined, { ...productionDomainDependencies, taskSelectionSource: () => null, pipelineSelectionSource: () => null } as never), new MemoryMcpReceiptStore());
  let seq = 0;
  const call = (service: typeof indexed, name: string, args: Record<string, unknown>) => service.callTool(name, { ...args, clientRequestId: `direct-done-${++seq}` }) as unknown as Promise<TaskAnswer>;
  setSystemTime(new Date(MOVE));
  try {
    for (const state of ["running", "head", "delivery"]) {
      saveTasks([task(id, { status: "assigned", doneAt: undefined })]); savePipelines([landed]);
      const written = await call(indexed, "update_task", { taskId: id, status: "done" });
      expect(written.ok).toBe(true); expect(loadTasks()[0]!.statusBy?.actor.kind).toBe("agent");
      expect(loadPipelines()[0]!.taskFinishes).toEqual([]);
      const renewed = { ...lane("direct-renewed"), taskIds: [id], taskFinishes: [], closedAt: MOVE };
      const rows = state === "head" ? [{ ...landed, lastPassedCommit: "d".repeat(40) }] : [landed, { ...renewed, ...(state === "running" ? { state: "running" as const, closedAt: null, cursor: { stageId: "build", state: "spawning" as const, input: null, activatedBy: null } } : {}) }];
      savePipelines(rows);
      const expected = { status: "assigned" as const, column: state === "running" ? "assigned" as const : "ready" as const };
      for (const service of [indexed, fallback]) {
        expect((await call(service, "get_task", { taskId: id, compact: true })).task).toMatchObject(expected);
        expect((await call(service, "list_tasks", { project: "fixture", openOnly: true })).tasks[0]).toMatchObject(expected);
        expect((await call(service, "list_tasks", { project: "fixture", statuses: ["done"] })).tasks).toEqual([]);
      }
      const response = await rest.GET(new NextRequest("http://localhost/api/tasks?project=fixture&status=assigned"));
      const row = (await response.json()).tasks[0]; expect(row).toMatchObject(expected);
      expect(boardColumnOf({ task: row, status: row.status, pipelines: rows.map(pipeline => ({ pipeline })), members: [], working: 0, reasons: [] }).column).toBe(expected.column);
    }
  } finally { setSystemTime(); }
});


test("running-only renewals agree across cold/warm indexed pagination, fallback, keyed, REST and board", async () => {
  const { boardColumnOf } = await import("@/fork/board/boardColumns");
  const ids = ["reopened-a", "reopened-b"];
  const rows = ids.map(id => ({ ...lane(id), state: "running" as const, closedAt: null, taskFinishes: [] }));
  saveTasks([...ids.map(id => task(id, { statusBy: { actor: { kind: "agent", role: "builder", conversationId: null }, from: "assigned", at: AT } })), task("operator-control", { statusBy: { actor: { kind: "operator" }, from: "assigned", at: AT } })]);
  savePipelines(rows);
  const indexed = createMcpToolService(viewerMcpBindings(), new MemoryMcpReceiptStore());
  const fallback = createMcpToolService(viewerMcpBindings(undefined, undefined, { ...productionDomainDependencies, taskSelectionSource: () => null, pipelineSelectionSource: undefined }), new MemoryMcpReceiptStore());
  let seq = 0;
  const call = (service: typeof indexed, name: string, args: Record<string, unknown>) => service.callTool(name, { ...args, clientRequestId: `running-only-${++seq}` }) as unknown as Promise<TaskAnswer>;
  for (let read = 0; read < 2; read++) for (const service of [indexed, fallback]) {
    for (const filter of [{ openOnly: true }, { statuses: ["assigned"] }]) {
      const first = await call(service, "list_tasks", { project: "fixture", ...filter, limit: 1 });
      expect(first.total).toBe(2); expect(first.nextCursor).toBeTruthy();
      const second = await call(service, "list_tasks", { project: "fixture", ...filter, limit: 1, cursor: first.nextCursor });
      expect(second.total).toBe(2); expect(second.nextCursor).toBeFalsy();
      expect([...first.tasks, ...second.tasks].map(t => t.id).sort()).toEqual(ids);
      for (const row of [...first.tasks, ...second.tasks]) {
        expect(row).toMatchObject({ status: "assigned", column: "assigned", completionBasis: "unfinished" });
        expect((await call(service, "get_task", { taskId: row.id, compact: true })).task).toMatchObject({ status: row.status, column: row.column });
        expect(boardColumnOf({ task: row, status: row.status, pipelines: rows.map(pipeline => ({ pipeline })), members: [], working: 0, reasons: [] }).column).toBe("assigned");
      }
    }
    const done = await call(service, "list_tasks", { project: "fixture", statuses: ["done"] });
    expect(done.total).toBe(1); expect(done.tasks.map(t => t.id)).toEqual(["operator-control"]);
  }
  const response = await rest.GET(new NextRequest("http://localhost/api/tasks?project=fixture&status=assigned"));
  expect((await response.json()).tasks.map((t: BoardTask) => t.id).sort()).toEqual(ids);
});

test("renewed standalone work refuses MCP/REST and automatic Done without inheriting old proof", async () => {
  const { setSystemTime } = await import("bun:test");
  const { currentFileScan, setFileScanRunnerForTests, resetFilesRouteCacheForTests } = await import("@/lib/scanner/scanCache");
  const { finishBoardTask } = await import("@/lib/forge/autoMerge");
  const { boardColumnOf } = await import("@/fork/board/boardColumns");
  const id = "standalone-renewed", now = Date.parse(MOVE) + 60000;
  const landed = { ...lane(id), taskLanding: { source: "git" as const, repository: "fixture-repo", head: "a".repeat(40), baseBranch: "develop", baseTip: "c".repeat(40), commit: "c".repeat(40), verifiedAt: AT, method: "ancestry" as const } };
  const assignment = { path: "fixture-standalone", conversationId: "conversation_standalone", panePid: null, state: "linked" as const, error: null, at: AT };
  const file = { path: assignment.path, conversationId: assignment.conversationId, proc: "running", activity: "live", mtime: now / 1000, lastTurn: { startedAt: now - 1000, endedAt: null }, agentActivity: { lastRecordAt: now, turnStartedAt: now - 1000 }, durableLineage: { kind: "spawn", role: "builder", parentConversationId: null, reviewsConversationId: null, memberships: [] } } as unknown as import("@/lib/types").FileEntry;
  const service = createMcpToolService(viewerMcpBindings(), new MemoryMcpReceiptStore());
  let seq = 0;
  const call = (name: string, args: Record<string, unknown>) => service.callTool(name, { ...args, clientRequestId: `standalone-${++seq}` }) as unknown as Promise<TaskAnswer>;
  setSystemTime(new Date(now));
  try {
    for (const mode of ["worker", "reservation"]) for (const status of ["assigned", "done"] as const) {
      savePipelines([landed]);
      saveTasks([task(id, { status, doneAt: status === "done" ? AT : undefined, assignments: [{ ...assignment, ...(mode === "reservation" ? { state: "spawning" as const, at: new Date(now - 1000).toISOString() } : {}) }], statusBy: { actor: { kind: "agent", role: "builder", conversationId: null }, from: "assigned", at: AT } })]);
      resetFilesRouteCacheForTests();
      setFileScanRunnerForTests(async () => ({ files: mode === "worker" ? [file] : [], projectCatalog: [], complete: true }));
      await currentFileScan({ fresh: true });
      const expected = { status: "assigned", column: "assigned", completionBasis: "unfinished" };
      expect((await call("get_task", { taskId: id, compact: true })).task).toMatchObject(expected);
      const before = JSON.stringify(loadTasks());
      expect(await call("update_task", { taskId: id, status: "done" })).toMatchObject({ ok: false, code: "TASK_MERGE_UNVERIFIED" });
      expect(finishBoardTask(id)).toBe("refused");
      const req = new NextRequest(`http://localhost/api/tasks/${id}`, { method: "PATCH", headers: { "content-type": "application/json", host: "localhost", origin: "http://localhost" }, body: JSON.stringify({ status: "done" }) });
      expect((await PATCH(req, { params: Promise.resolve({ id }) })).status).toBe(409);
      expect(JSON.stringify(loadTasks())).toBe(before);
      const response = await rest.GET(new NextRequest("http://localhost/api/tasks?project=fixture&status=assigned"));
      const row = (await response.json()).tasks[0]; expect(row).toMatchObject(expected);
      expect(boardColumnOf({ task: row, status: row.status, pipelines: [{ pipeline: landed }], members: mode === "worker" ? [{ file }] : [], working: 0, reasons: [] }).column).toBe("assigned");
    }
  } finally { setSystemTime(); setFileScanRunnerForTests(null); resetFilesRouteCacheForTests(); }
});

for (const state of ["completed", "closed"] as const) test(`${state} continuation obligations survive decoding and SQL projection after proof invalidation`, async () => {
  const { observeTaskLandings } = await import("@/lib/forge/taskLanding");
  const { finishBoardTask } = await import("@/lib/forge/autoMerge");
  const { taskCompletion } = await import("@/lib/pipelines/taskFinish");
  const id = "continued-delivery", original: Pipeline = lane(id), successor: Pipeline = { ...lane("continued-successor"), taskIds: [id], taskFinishes: [] };
  original.state = state; successor.state = state;
  successor.baseRef = original.lastPassedCommit;
  successor.lastPassedCommit = "d".repeat(40);
  original.delivery = { target: { repository: "fixture", remote: "https://github.com/acme/atlas.git", branch: "refs/heads/original", pr: 7 }, disposition: "owner", publish: "disabled", ownerId: original.id, epoch: 1, active: false, journal: [] };
  successor.delivery = { ...structuredClone(original.delivery), ownerId: successor.id, epoch: 2 };
  const reviewRole = { roleId: "reviewer", engine: "codex", model: null, effort: null, access: "read-only", promptScaffold: "Review delivery" } as const;
  successor.stages = [{ id: "review", kind: "run", role: { roleId: "reviewer" }, prompt: "Review", next: null, onFail: null, effectiveRole: reviewRole }];
  const attempt = { n: 2, launchId: null, conversationId: null, sessionId: null, agentPath: null, paneId: null, flowId: null, startedAt: AT, completedAt: AT, historical: false, budgetSpent: false, input: null, activatedBy: null, output: null, verdict: { status: "pass", findings: [] }, error: null, state: "passed", effectiveRole: reviewRole, report: { seq: 1, at: AT, actor: { kind: "agent", role: "reviewer", conversationId: "fixture-review" }, verdict: { status: "pass", findings: [] }, summary: null, calls: 1, provenance: { state: "complete", head: successor.lastPassedCommit, branch: successor.branch, uncommitted: [], pullRequest: null, outputs: [] } } } satisfies import("@/lib/pipelines/types").PipelineStageAttempt;
  const spent = { ...structuredClone(attempt), n: 1, state: "failed" as const, budgetSpent: true, verdict: { status: "fail" as const, findings: [] },
    report: { ...structuredClone(attempt.report), verdict: { status: "fail" as const, findings: [] } } } satisfies import("@/lib/pipelines/types").PipelineStageAttempt;
  successor.runs = [{ stageId: "review", attempts: [spent, attempt] }];
  successor.reviewAcceptances = [{ clientRequestId: "accepted-head-facts", expectedRevision: "a".repeat(64), stageId: "review", attempt: 1,
    fixStageId: "fix", fixAttempt: 1, reviewedHead: "b".repeat(40), currentHead: successor.lastPassedCommit, actor: { kind: "operator" }, at: AT }];
  successor.taskLanding = { source: "pr", repository: successor.repoDir, head: successor.lastPassedCommit, baseBranch: "develop", baseTip: "c".repeat(40), commit: "c".repeat(40), verifiedAt: AT, method: "pr", prRepository: "acme/atlas", prNumber: 7 };
  saveTasks([task(id, { status: "assigned", doneAt: undefined })]); savePipelines([original, successor]);
  const observerPorts: import("@/lib/forge/autoMerge").AutoMergePorts = { loadPipelines, now: () => Date.parse(AT), pullRequestOf: () => ({ repository: "acme/atlas", number: 7 }), run: async () => { throw Error("unavailable"); },
    mutate: async (key, change) => { const rows = loadPipelines(); if (!change(rows.find(l => l.id === key)!)) return false; savePipelines(rows); return true; },
    write: async () => { throw Error("unexpected write"); }, setting: () => ({ enabled: false, changedAt: AT, changedBy: "operator" }), cachedState: () => null,
  };
  await observeTaskLandings(observerPorts);
  const saved = loadPipelines();
  expect(saved.find(l => l.id === original.id)!.taskLanding?.continuation?.pipelineId).toBe(successor.id);
  const indexed = createMcpToolService(viewerMcpBindings(), new MemoryMcpReceiptStore());
  const fallback = createMcpToolService(viewerMcpBindings(undefined, undefined, { ...productionDomainDependencies, taskSelectionSource: () => null, pipelineSelectionSource: () => null } as never), new MemoryMcpReceiptStore());
  let sequence = 0;
  const assertProjection = async (column: "done" | "ready") => {
    for (const service of [indexed, fallback]) {
      const result = await service.callTool("list_tasks", { project: "fixture", full: true, statuses: [column === "done" ? "done" : "assigned"], clientRequestId: `continuation-${++sequence}` }) as unknown as TaskAnswer;
      expect(result.tasks[0]).toMatchObject({ id, column, completionBasis: column === "done" ? "merged" : "unfinished" });
      const keyed = await service.callTool("get_task", { taskId: id, full: true, clientRequestId: `continuation-${++sequence}` }) as unknown as TaskAnswer;
      expect(keyed.task.column).toBe(column);
    }
  };
  const read = async () => {
    const response = await rest.GET(new NextRequest("http://localhost/api/tasks?project=fixture"));
    return (await response.json() as TaskAnswer).tasks.find(t => t.id === id)!;
  };
  expect(await read()).toMatchObject({ column: "done", completionBasis: "merged" });
  await assertProjection("done");
  const certified = saved.find(l => l.id === original.id)!;
  const changes: ((owner: Pipeline, next: Pipeline) => void)[] = [
    (_owner, next) => { next.runs[0]!.attempts[1]!.state = "failed"; },
    (owner) => { owner.lastPassedCommit = "e".repeat(40); },
    (owner) => { owner.baseBranch = "main"; },
    (owner) => { owner.baseRef = "e".repeat(40); },
    (_owner, next) => { next.lastPassedCommit = "e".repeat(40); },
    (_owner, next) => { next.baseBranch = "main"; },
    (_owner, next) => { next.baseRef = "e".repeat(40); },
  ];
  for (const change of changes) for (const storedStatus of ["assigned", "done"] as const) {
    const owner = structuredClone(certified), next = structuredClone(successor);
    change(owner, next);
    saveTasks([task(id, { status: storedStatus, doneAt: storedStatus === "done" ? MOVE : undefined,
      statusBy: { actor: { kind: "agent", role: "task-finisher", conversationId: null }, from: "assigned", at: MOVE } })]);
    savePipelines([owner, next]);
    expect(taskCompletion(loadTasks()[0]!, loadPipelines()).outstanding.map(l => l.id)).toContain(owner.id);
    expect(await read()).toMatchObject({ column: "ready", completionBasis: "unfinished" });
    await assertProjection("ready");
    for (const service of [indexed, fallback]) {
      const open = await service.callTool("list_tasks", { project: "fixture", openOnly: true, clientRequestId: `continuation-${++sequence}` }) as unknown as TaskAnswer;
      expect(open.tasks.map(t => t.id)).toEqual([id]);
      expect((await service.callTool("list_tasks", { project: "fixture", statuses: ["done"], clientRequestId: `continuation-${++sequence}` }) as unknown as TaskAnswer).tasks).toEqual([]);
      expect(await service.callTool("update_task", { taskId: id, status: "done", clientRequestId: `continuation-${++sequence}` })).toMatchObject({ ok: false, code: "TASK_MERGE_UNVERIFIED" });
    }
    const before = JSON.stringify(loadTasks());
    expect(finishBoardTask(id)).toBe("refused");
    const req = new NextRequest(`http://localhost/api/tasks/${id}`, { method: "PATCH", headers: { "content-type": "application/json", host: "localhost", origin: "http://localhost" }, body: JSON.stringify({ status: "done" }) });
    expect((await PATCH(req, { params: Promise.resolve({ id }) })).status).toBe(409);
    expect(JSON.stringify(loadTasks())).toBe(before);
  }
  // Restoring exactly the certified approval and landing discharges the obligation.
  savePipelines(saved);
  expect(await read()).toMatchObject({ column: "done", completionBasis: "merged" });
  await assertProjection("done");
});
