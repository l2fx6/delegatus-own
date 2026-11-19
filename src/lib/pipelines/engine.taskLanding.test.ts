import { afterAll, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import type { PauseResumeActor } from "@/lib/pauseResumeActor";
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "verify-task-action-"));
const previous = process.env.LLV_STATE_DIR;
process.env.LLV_STATE_DIR = path.join(scratch, "state");
fs.mkdirSync(process.env.LLV_STATE_DIR);
const { buildPipeline, savePipelines, loadPipelines, pipelineRevision } = await import("./store");
const { patchPipeline } = await import("./engine");
const { verifiedLanding } = await import("./taskFinish");
afterAll(() => {
  if(previous === undefined)
    delete process.env.LLV_STATE_DIR;
  else
    process.env.LLV_STATE_DIR = previous; fs.rmSync(scratch, { recursive: true, force: true });
});
const AT = "2026-11-18T10:00:00.000Z";
function git(dir: string, ...args: string[]) { return execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "user.name=Fixture", "-c", `user.email=${["fixture", "example.invalid"].join("@")}`, "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_AUTHOR_DATE: AT, GIT_COMMITTER_DATE: AT } }).trim(); }
const role = { roleId: null, engine: "codex" as const, model: null, effort: null, access: "read-write" as const, promptScaffold: null };
test("verification action authenticates before Git, accepts a hint only, and never dispatches a merge", async () => {
  const repo = path.join(scratch, "repo");
  fs.mkdirSync(repo);
  git(repo, "init", "-b", "develop");
  fs.writeFileSync(path.join(repo, "export"), "Base\n");
  git(repo, "add", ".");
  git(repo, "commit", "-m", "Base");
  const base = git(repo, "rev-parse", "HEAD");
  git(repo, "checkout", "-b", "delivery");
  fs.writeFileSync(path.join(repo, "export"), "Reviewed export\n");
  git(repo, "add", ".");
  git(repo, "commit", "-m", "Export");
  const head = git(repo, "rev-parse", "HEAD");
  const source = { ...buildPipeline({ id: "verified-source", task: "Export", taskIds: ["task-export"], project: "fixture", repoDir: repo, stages: [{ id: "build", kind: "run", prompt: "Export", next: null, effectiveRole: role }], srcPath: null, srcConversationId: null, now: AT }), state: "completed" as const, cursor: null, closedAt: AT, baseBranch: "develop", baseRef: base, lastPassedCommit: head };
  savePipelines([source]);
  const ports = { now: () => AT } as import("./engine").PipelinePorts;
  const request = { action: "verify-task-merge" as const, landingCommit: head, expectedRevision: pipelineRevision(source) };
  for(const actor of [null, { kind: "agent", role: "merger", conversationId: "conversation_unrelated" }] as (PauseResumeActor | null)[]) {
    expect((await patchPipeline(source.id, request, ports, actor)).status).toBe(403);
  }
  const unlanded = await patchPipeline(source.id, request, ports, { kind: "operator" });
  expect(unlanded.status).toBe(409);
  expect(loadPipelines()[0]!.taskLanding).toBeUndefined();
  expect(git(repo, "rev-parse", "develop")).toBe(base);
  git(repo, "checkout", "develop");
  git(repo, "merge", "--no-ff", "delivery", "-m", "Land export");
  const landing = git(repo, "rev-parse", "HEAD"), refs = git(repo, "show-ref");
  expect((await patchPipeline(source.id, { ...request, expectedRevision: "f".repeat(64) }, ports, { kind: "operator" })).status).toBe(409);
  const answer = await patchPipeline(source.id, { ...request, landingCommit: landing }, ports, { kind: "operator" });
  expect(answer.pipeline?.taskLanding?.commit).toBe(landing);
  expect(verifiedLanding(loadPipelines()[0]!)).toBe(true);
  expect(git(repo, "show-ref")).toBe(refs);
  const changed = loadPipelines();
  changed[0]!.lastPassedCommit = base;
  savePipelines(changed);
  expect(verifiedLanding(loadPipelines()[0]!)).toBe(false);
});
test("an attached merger is scoped to its project and task, and authority or head changes after Git reads prevent persistence", async () => {
  const { realExec } = await import("@/lib/workflows/provision");
  const { resolvePipelineRole, pipelineRoleLookup } = await import("./roles");
  const resolved = resolvePipelineRole({ role: { roleId: "merger" }, engine: "codex", model: null, effort: "high", access: "read-write" }, "run", pipelineRoleLookup);
  if(!resolved.role)
    throw new Error(resolved.error);
  const mergerRole = resolved.role;
  const repo = path.join(scratch, "racing-repo");
  fs.mkdirSync(repo);
  git(repo, "init", "-b", "develop");
  fs.writeFileSync(path.join(repo, "export"), "Base\n");
  git(repo, "add", ".");
  git(repo, "commit", "-m", "Base");
  const base = git(repo, "rev-parse", "HEAD");
  git(repo, "checkout", "-b", "delivery");
  fs.writeFileSync(path.join(repo, "export"), "Reviewed export\n");
  git(repo, "add", ".");
  git(repo, "commit", "-m", "Export");
  const head = git(repo, "rev-parse", "HEAD");
  git(repo, "checkout", "develop");
  git(repo, "merge", "--no-ff", "delivery", "-m", "Land export");
  const landing = git(repo, "rev-parse", "HEAD");
  const source = { ...buildPipeline({ id: "race-source", task: "Export", taskIds: ["race-task"], project: "fixture", repoDir: repo, stages: [{ id: "build", kind: "run", prompt: "Export", next: null, effectiveRole: role }], srcPath: null, srcConversationId: null, now: AT }), state: "completed" as const, cursor: null, closedAt: AT, baseBranch: "develop", baseRef: base, lastPassedCommit: head };
  const merger = buildPipeline({ id: "race-merger", task: "Integrate", taskIds: ["race-task"], project: "fixture", repoDir: repo, stages: [{ id: "merge", kind: "run", prompt: "Integrate", next: null, role: { roleId: "merger" }, effectiveRole: mergerRole }], srcPath: null, srcConversationId: null, now: AT });
  merger.state = "running";
  merger.runs[0]!.attempts.push({ n: 1, state: "running", effectiveRole: mergerRole, launchId: null, conversationId: "conversation_joined_merger", sessionId: null, agentPath: null, paneId: null, flowId: null, startedAt: AT, completedAt: null, input: null, output: null, activatedBy: null, verdict: null, error: null });
  const actor = { kind: "agent" as const, role: "builder", conversationId: "conversation_joined_merger" };
  const request = { action: "verify-task-merge" as const, landingCommit: landing, expectedRevision: pipelineRevision(source) };
  const ports = { now: () => AT, exec: realExec } as import("./engine").PipelinePorts;
  for(const changed of [{ ...merger, project: "outside" }, { ...merger, taskIds: ["unrelated-task"] }]) {
    savePipelines([source, changed]);
    expect((await patchPipeline(source.id, request, ports, actor)).status).toBe(403);
  }
  savePipelines([source, merger]);
  expect((await patchPipeline(source.id, request, ports, actor)).pipeline?.taskLanding?.head).toBe(head);
  for(const mode of ["head", "authority"]) {
    savePipelines([source, merger]);
    let changed = false;
    const exec: typeof realExec = async (...args) => {
      const answer = await realExec(...args);
      if(!changed) {
        changed = true;
        const rows = loadPipelines();
        if(mode === "head")
          rows.find(l => l.id === source.id)!.lastPassedCommit = base;
        else
          rows.find(l => l.id === merger.id)!.runs[0]!.attempts[0]!.state = "passed";
        savePipelines(rows);
      }
      return answer;
    };
    const result = await patchPipeline(source.id, request, { ...ports, exec }, actor);
    expect(result.status).toBe(mode === "head" ? 409 : 403);
    expect(loadPipelines().find(l => l.id === source.id)!.taskLanding).toBeUndefined();
    expect(changed).toBe(true);
  }
  expect(git(repo, "rev-parse", "develop")).toBe(landing);
});

test("the real verification action must include archived outer-base owners",async()=>{
 const END=AT;
 const task=(): import("@/lib/tasks/types").BoardTask=>({id:"review-task",project:"fixture",text:"Export",status:"assigned",placement:"unplaced",assignments:[],createdAt:END,updatedAt:END});
 const {projectTaskPipelineIds}=await import("./taskBinding");
 const {boardColumnOf}=await import("@/fork/board/boardColumns");
 const fs=await import("node:fs"),os=await import("node:os"),path=await import("node:path"),{execFileSync}=await import("node:child_process");
 const {buildPipeline,savePipelines,loadPipelines,loadCompletionPipelinesForList,archiveSettledPipelines,pipelineRevision}=await import("./store");
 const {patchPipeline}=await import("./engine");
 const root=fs.mkdtempSync(path.join(os.tmpdir(),"review-archived-base-"));
 const git=(...args:string[])=>execFileSync("git",["-c","core.hooksPath=/dev/null","-c","user.name=Fixture","-c",`user.email=${["fixture","example.invalid"].join("@")}`,"-c","commit.gpgsign=false",...args],{cwd:root,encoding:"utf8",env:{...process.env,GIT_AUTHOR_DATE:END,GIT_COMMITTER_DATE:END},stdio:["ignore","pipe","pipe"]}).trim();
 try{
  git("init","-b","develop");fs.writeFileSync(path.join(root,"export"),"Base\n");git("add",".");git("commit","-m","Base");const base=git("rev-parse","HEAD");
  git("checkout","-b","pipeline/export-review-archived-parent");git("checkout","-b","pipeline/export-review-archived-child");fs.writeFileSync(path.join(root,"export"),"Reviewed change\n");git("add",".");git("commit","-m","Export");const head=git("rev-parse","HEAD");git("checkout","pipeline/export-review-archived-parent");git("merge","--no-ff","pipeline/export-review-archived-child","-m","Land on intermediate");const landing=git("rev-parse","HEAD");
  const seed=(id:string,taskIds:string[])=>({...buildPipeline({id,task:"Export",taskIds,project:"fixture",repoDir:root,stages:[{id:"build",kind:"run",prompt:"Export",next:null,effectiveRole:{roleId:null,engine:"codex",model:null,effort:null,access:"read-write",promptScaffold:null}}],srcPath:null,srcConversationId:null,now:END}),state:"completed" as const,cursor:null,closedAt:END,baseRef:base,lastPassedCommit:head});
  const parent={...seed("review-archived-parent",[]),branch:"pipeline/export-review-archived-parent",baseBranch:"develop",hiddenAt:END};savePipelines([parent]);await archiveSettledPipelines(Date.parse("2026-11-25T10:00:00Z"));
  const child={...seed("review-archived-child",["review-task"]),branch:"pipeline/export-review-archived-child",baseBranch:"pipeline/export-review-archived-parent"};savePipelines([child]);
  expect(loadPipelines().map(l=>l.id)).toEqual([child.id]);
  const reply=await patchPipeline(child.id,{action:"verify-task-merge",landingCommit:landing,expectedRevision:pipelineRevision(child)},{now:()=>END} as import("./engine").PipelinePorts,{kind:"operator"});
  const all=loadCompletionPipelinesForList();const live=all.find(l=>l.id===child.id)!;
  const server=projectTaskPipelineIds([task()],all)[0]!;const board=boardColumnOf({task:server,status:server.status,pipelines:[{pipeline:live}],working:0,reasons:[]});
  expect(reply.status).toBe(409); expect(git("rev-parse","develop")).toBe(base);
  expect(reply.pipeline?.taskLanding).toBeUndefined();expect(board.column).toBe(server.column);
  git("checkout","develop"); git("merge","--no-ff",parent.branch,"-m","Integrate export");
  const finalCommit=git("rev-parse","HEAD");
  git("branch","staging",base);
  const {realExec}=await import("@/lib/workflows/provision");
  const {mutateArchivedTaskCompletion}=await import("./store");
  let changed=false;
  const exec:typeof realExec=async(...args)=>{
    const answer=await realExec(...args);
    if(!changed) { changed=true;await mutateArchivedTaskCompletion(parent.id,p=>{p.baseBranch="staging";return true;}); }
    return answer;
  };
  const request={action:"verify-task-merge" as const,landingCommit:finalCommit,expectedRevision:pipelineRevision(child)};
  expect((await patchPipeline(child.id,request,{now:()=>END,exec} as import("./engine").PipelinePorts,{kind:"operator"})).status).toBe(409);
  expect(changed).toBe(true);expect(loadPipelines()[0]!.taskLanding).toBeUndefined();
  await mutateArchivedTaskCompletion(parent.id,p=>{p.baseBranch="develop";return true;});
  const landed=await patchPipeline(child.id,request,{now:()=>END} as import("./engine").PipelinePorts,{kind:"operator"});
  expect(landed.pipeline?.taskLanding?.baseBranch).toBe("develop");
  expect(projectTaskPipelineIds([task()],loadCompletionPipelinesForList())[0]!.column).toBe("done");
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
