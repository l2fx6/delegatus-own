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

test("repair bounds archive visits, resumes its durable cursor in a new process and replays failed receipts", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "repair-restart-"));
  const runner = path.join(root, "worker.ts");
  // The child imports the real stores and repair in a fresh process for each phase.
  fs.writeFileSync(runner, `
    import fs from 'node:fs';
    const { saveTasks, loadTasks, loadTasksFile } = await import(${JSON.stringify(path.join(import.meta.dir, "store.ts"))});
    const { buildPipeline, savePipelines, loadCompletionPipelinesForList } = await import(${JSON.stringify(path.join(import.meta.dir, "../pipelines/store.ts"))});
    const { repairAutomaticDone, DONE_MEANS_MERGED, DONE_MEANS_MERGED_CURSOR } = await import(${JSON.stringify(path.join(import.meta.dir, "doneMeansMergedMigration.ts"))});
    const end = '2026-11-18T10:00:00.000Z', now = '2026-11-18T11:00:00.000Z';
    if (process.env.REPAIR_SEED) {
      const rows = Array.from({length:160}, (_,i) => {
        const id='owner-'+String(i).padStart(3,'0');
        const row=buildPipeline({id,task:'Export',taskIds:[id],project:'fixture',repoDir:'fixture-repo',stages:[{id:'build',kind:'run',prompt:'Export',next:null,effectiveRole:{roleId:null,engine:'codex',model:null,effort:null,access:'read-write',promptScaffold:null}}],srcPath:null,srcConversationId:null,now:end,state:'draft'});
        return {...row,state:'completed',cursor:null,closedAt:end,baseRef:'b'.repeat(40),baseBranch:'develop',lastPassedCommit:'a'.repeat(40),taskFinishes:[{taskId:id,at:now,outcome:'moved'}]};
      });
      savePipelines(rows); saveTasks(rows.map(row=>({id:row.id,project:'fixture',text:'Export',status:'done',doneAt:end,placement:'unplaced',assignments:[],createdAt:end,updatedAt:end})));
    }
    let raw=loadCompletionPipelinesForList(), rows=raw;
    let reads=0, receiptWrites=0, visits=0;
    const wrapped=new WeakMap();
    const wrap=()=>{ rows=raw.map(row=>{let copy=wrapped.get(row);if(!copy){copy={...row};Object.defineProperty(copy,'taskIds',{get(){reads++;return row.taskIds}});wrapped.set(row,copy);}return copy;}); };wrap();
    const counts=[];
    const ports={now:()=>Date.parse(now),loadPipelines:()=>rows,pullRequestOf:()=>null,
      log:(line)=>{ visits+=Number(line.match(/visited (\\d+)/)?.[1]??0); },
      mutate:async(id,change)=>{receiptWrites++;if(process.env.REPAIR_FAIL==='throw')throw Error('receipt interrupted');if(process.env.REPAIR_FAIL==='false')return false;
        const next=structuredClone(raw);const row=next.find(r=>r.id===id);const changed=!!row&&change(row);if(changed){savePipelines(next);raw=loadCompletionPipelinesForList();wrap();}return changed;}};
    for(let i=0;i<Number(process.env.REPAIR_CYCLES);i++){const before=reads, prior=visits;try{await repairAutomaticDone(ports);}catch(error){if(!process.env.REPAIR_FAIL)throw error;}counts.push({reads:reads-before,visits:visits-prior});}
    if(process.env.REPAIR_WARM){
      // New snapshots with identical historical record references and one unrelated lane.
      const unrelated={...raw[0],id:'unrelated',taskIds:[],taskFinishes:[],branch:'unrelated'};
      rows=[...rows,unrelated];
      reads=0;visits=0;
      for(let i=0;i<30;i++)await repairAutomaticDone(ports);
    }
    const migrations=loadTasksFile().migrations;
    console.log(JSON.stringify({counts,reads,visits,receiptWrites,cursor:migrations?.[DONE_MEANS_MERGED_CURSOR],complete:!!migrations?.[DONE_MEANS_MERGED],assigned:loadTasks().filter(t=>t.status==='assigned').length,reclassified:loadCompletionPipelinesForList().filter(l=>l.taskFinishes?.[0]?.reclassifiedAt).length}));
  `);
  const run = (extra: Record<string, string>) => {
    const preload = process.env.LLV_MINIMUM_SQLITE_LIBRARY ? ["--preload", path.resolve(import.meta.dir, "../state/minimumSqlite.preload.ts")] : [];
    const result = Bun.spawnSync([process.execPath, ...preload, runner], { cwd: path.resolve(import.meta.dir, "../../.."), env: { ...process.env, LLV_STATE_DIR: path.join(root, "state"), REPAIR_CYCLES: "80", ...extra }, stdout: "pipe", stderr: "pipe" });
    expect(result.exitCode).toBe(0);
    if (result.exitCode) throw new Error(result.stderr.toString());
    return JSON.parse(result.stdout.toString().trim().split("\n").at(-1)!);
  };
  try {
    const first = run({ REPAIR_SEED: "1", REPAIR_CYCLES: "11" });
    expect(first.assigned).toBe(32); expect(first.cursor).toBe("owner-031"); expect(first.complete).toBe(false);
    expect(Math.max(...first.counts.map((c: { reads: number }) => c.reads))).toBeLessThanOrEqual(192);
    const failed = run({ REPAIR_FAIL: "throw", REPAIR_CYCLES: "12" });
    expect(failed.assigned).toBe(64); expect(failed.reclassified).toBe(32); expect(failed.cursor).toBe(first.cursor);
    const unacknowledged = run({ REPAIR_FAIL: "false", REPAIR_CYCLES: "12" });
    expect(unacknowledged.cursor).toBe(first.cursor); expect(unacknowledged.reclassified).toBe(32);
    const finished = run({ REPAIR_WARM: "1" });
    expect(finished.complete).toBe(true); expect(finished.assigned).toBe(160); expect(finished.reclassified).toBe(160);
    expect(finished.visits).toBe(0); expect(finished.reads).toBe(0);
    expect(finished.counts.every((c: { visits: number }) => c.visits <= 32)).toBe(true);
    const restarted = run({ REPAIR_WARM: "1" });
    // Completed migration does not revisit the archive after rebuilding indexes.
    expect(restarted.counts.every((c: { visits: number }) => c.visits <= 32)).toBe(true);
    expect(restarted.receiptWrites).toBe(0); expect(restarted.visits).toBe(0);
    console.info("repair-work", JSON.stringify({ owners:160, firstCursor:first.cursor, maxMembershipReads:Math.max(...first.counts.map((c: { reads:number })=>c.reads)), maxOwners:Math.max(...finished.counts.map((c: { visits:number })=>c.visits)), warmMembershipReads:finished.reads, warmOwners:finished.visits }));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test("a warm parent-target change repairs only its agent-completed owner without a finish receipt", async () => {
  const parent = { ...lane("parent-index"), taskIds: [], taskFinishes: [] };
  const child = { ...lane("child-index"), baseBranch: parent.branch, taskFinishes: [], taskLanding: { source: "git" as const, repository: "fixture-repo", head: "a".repeat(40), baseBranch: "develop", baseTip: "c".repeat(40), commit: "c".repeat(40), verifiedAt: MOVE, method: "ancestry" as const } };
  const protectedTask = task("protected-index", { statusBy: { actor: { kind: "operator" }, from: "assigned", at: NOW }, operatorStatusAt: NOW });
  saveTasks([task(child.id, { statusBy: { actor: { kind: "agent", role: "builder", conversationId: null }, from: "assigned", at: END } }), protectedTask]);
  const current = ports([child, parent]);
  await repairAutomaticDone(current);
  expect(loadTasks().find(t => t.id === child.id)!.status).toBe("done");
  current.loadPipelines = () => changed;
  const changed = [child, { ...parent, baseBranch: "staging" }];
  await repairAutomaticDone(current);
  expect(loadTasks().find(t => t.id === child.id)!.status).toBe("assigned");
  expect(loadTasks().find(t => t.id === "protected-index")!.status).toBe("done");
  expect(child.taskFinishes).toEqual([]);
});

test("known merged and unavailable PR proof defer durable correction while settled unmerged completion repairs", async () => {
  const rows = ["proof-pending", "proof-unavailable", "settled-open"].map(lane);
  for (const row of rows) row.delivery = { target: { repository: "fixture", remote: "https://github.com/acme/atlas.git", branch: `refs/heads/${row.id}`, pr: 7 } } as Pipeline["delivery"];
  saveTasks(rows.map(row => task(row.id)));
  const p = ports(rows);
  p.pullRequestOf = () => ({ repository: "acme/atlas", number: 7 });
  rows[0]!.merge = { state: "merged" } as Pipeline["merge"];
  p.cachedState = () => null;
  for (let i = 0; i < 5; i++) await repairAutomaticDone(p);
  expect(loadTasks().every(t => t.status === "done")).toBe(true);
  p.cachedState = () => "open";
  // Snapshot replacement enqueues the newly observed settled delivery.
  p.loadPipelines = () => rows.map(row => ({ ...row }));
  // Keep a stable immutable snapshot while the repair indexes it.
  const settledRows = p.loadPipelines(); p.loadPipelines = () => settledRows;
  for (let i = 0; i < 5; i++) await repairAutomaticDone(p);
  expect(loadTasks().find(t => t.id === "proof-pending")!.status).toBe("done");
  expect(loadTasks().find(t => t.id === "settled-open")!.status).toBe("assigned");
});
