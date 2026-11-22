import { afterAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Pipeline } from "@/lib/pipelines/types";
import { continuationFence, continuationReviewed, selectedCleanDelivery } from "@/lib/pipelines/approvedContinuation";
import { verifyGitLanding, verifyReportDelivery, observeTaskLandings } from "./taskLanding";
import { batchLandingFixture } from "./batchLanding.fixture";
import type { AutoMergePorts } from "./autoMerge";
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "task-landing-tests-"));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
const AT = "2026-11-18T10:00:00Z";
const prDelivery = (id: string): NonNullable<Pipeline["delivery"]> => ({target:{repository:"fixture-repo",remote:"https://github.com/acme/atlas.git",branch:"refs/heads/delivery"},disposition:"owner",publish:"enabled",ownerId:id,epoch:1,active:true,journal:[]});
const git = (dir: string, ...args: string[]) => execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "user.name=Fixture", "-c", `user.email=${["fixture", "example.invalid"].join("@")}`, "-c", "commit.gpgsign=false", ...args], {
  cwd: dir, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_DATE: AT, GIT_COMMITTER_DATE: AT, GIT_CONFIG_NOSYSTEM: "1" }, stdio: ["ignore", "pipe", "pipe"],
}).trim();
function graph(name: string) {
  const repo = path.join(scratch, name);
  fs.mkdirSync(repo);
  git(repo, "init", "-b", "develop");
  fs.writeFileSync(path.join(repo, "base.txt"), "Base\n");
  git(repo, "add", ".");
  git(repo, "commit", "-m", "Base");
  const base = git(repo, "rev-parse", "HEAD");
  git(repo, "checkout", "-b", "delivery");
  fs.writeFileSync(path.join(repo, "export.txt"), "Reviewed export\n");
  git(repo, "add", ".");
  git(repo, "commit", "-m", "Export");
  const head = git(repo, "rev-parse", "HEAD");
  const lane = { id: name, state: "completed", repoDir: repo, baseBranch: "develop", branch: "delivery", baseRef: base, lastPassedCommit: head, taskIds: ["delivery-task"], stages: [], runs: [] } as unknown as Pipeline;
  return { repo, base, head, lane };
}
test("ordinary merge and fast-forward yield bound evidence without touching the source repository", async () => {
  for(const kind of ["merge", "ff"]) {
    const g = graph(kind);
    git(g.repo, "checkout", "develop");
    git(g.repo, "merge", kind === "merge" ? "--no-ff" : "--ff-only", "delivery", "-m", "Land export");
    const landed = git(g.repo, "rev-parse", "HEAD"), refs = git(g.repo, "show-ref"), objects = git(g.repo, "count-objects", "-v");
    const result = await verifyGitLanding(g.lane, [g.lane], undefined, () => Date.parse(AT));
    expect(result).toMatchObject({ source: "git", head: g.head, baseBranch: "develop", commit: landed, method: kind === "merge" ? "ancestry" : "fast-forward" });
    expect(git(g.repo, "show-ref")).toBe(refs);
    expect(git(g.repo, "count-objects", "-v")).toBe(objects);
    expect(git(g.repo, "status", "--porcelain")).toBe("");
    expect(fs.existsSync(path.join(g.repo, ".git", "FETCH_HEAD"))).toBe(false);
  }
});
test("unmerged, intermediate-only, missing ref, changed approved head and lying hint never certify a delivery", async () => {
  const g = graph("unlanded");
  expect(await verifyGitLanding(g.lane, [g.lane])).toBeNull();
  expect(await verifyGitLanding(g.lane, [g.lane], g.base)).toBeNull();
  expect(await verifyGitLanding({ ...g.lane, baseBranch: "missing" }, [g.lane])).toBeNull();
  expect(await verifyGitLanding({ ...g.lane, repoDir: path.join(scratch, "deleted") }, [g.lane])).toBeNull();
  const parent = { ...g.lane, id: "parent", branch: "intermediate", lastPassedCommit: g.base };
  git(g.repo, "branch", "intermediate", g.head);
  const nested = { ...g.lane, baseBranch: "intermediate" };
  expect(await verifyGitLanding(nested, [nested, parent])).toBeNull();
  git(g.repo, "checkout", "develop");
  git(g.repo, "merge", "--ff-only", "delivery");
  expect(await verifyGitLanding({ ...g.lane, lastPassedCommit: "d".repeat(40) }, [g.lane])).toBeNull();
  expect(await verifyGitLanding(g.lane, [g.lane], g.base)).toBeNull();
});
test("remote-backed verification uses the authoritative ref rather than a stale tracking ref or a local landing", async () => {
  const g = graph("authoritative");
  const remote = path.join(scratch, "origin.git");
  git(g.repo, "clone", "--bare", g.repo, remote);
  git(g.repo, "remote", "add", "origin", remote);
  git(g.repo, "checkout", "develop");
  git(g.repo, "merge", "--ff-only", "delivery");
  expect(await verifyGitLanding(g.lane, [g.lane])).toBeNull();
  git(g.repo, "push", "origin", "develop");
  expect(await verifyGitLanding(g.lane, [g.lane])).toMatchObject({ head: g.head, baseTip: g.head });
  expect(await verifyGitLanding({ ...g.lane, delivery: { target: { remote: path.join(scratch, "different.git") } } as Pipeline["delivery"] }, [g.lane])).toBeNull();
});
test("rewritten landing requires whole-tree replay and reverse-patch presence on the actual base", async () => {
  const g = batchLandingFixture(scratch);
  const lane = { id: "squashed", state: "completed", repoDir: g.directory, branch: "lane", baseBranch: "main", baseRef: "b".repeat(40), lastPassedCommit: g.head, taskIds: ["delivery-task"], stages: [], runs: [] } as unknown as Pipeline;
  expect(await verifyGitLanding(lane, [lane], g.landing)).toMatchObject({ method: "replay", commit: g.landing });
  expect(await verifyGitLanding(lane, [lane], g.tip)).toBeNull();
  expect(await verifyGitLanding(lane, [lane], "f".repeat(40))).toBeNull();
});
test("observation is bounded and PR read failures or wrong head/base never manufacture a receipt", async () => {
  const rows = Array.from({ length: 5 }, (_, i) => ({ ...graph(`budget-${i}`).lane, delivery: prDelivery(`budget-${i}`), id: `budget-${i}` }));
  let calls = 0;
  const ports = { loadPipelines: () => rows, now: () => Date.parse(AT), pullRequestOf: () => ({ repository: "acme/atlas", number: 7 }), run: async () => { calls++; throw new Error("unreadable"); }, mutate: async () => { throw new Error("no evidence may be written"); } } as unknown as AutoMergePorts;
  await observeTaskLandings(ports);
  expect(calls).toBe(4);
  await observeTaskLandings(ports);
  expect(calls).toBe(8);
  for(const mode of ["wrong-head", "wrong-base", "valid"]) {
    const lane = { ...rows[0]!, id: mode };
    let writes = 0;
    await observeTaskLandings({ ...ports, loadPipelines: () => [lane], run: async () => JSON.stringify({ state: "MERGED", headRefOid: mode === "wrong-head" ? "e".repeat(40) : lane.lastPassedCommit, baseRefName: mode === "wrong-base" ? "other" : "develop", mergeCommit: { oid: "c".repeat(40) }, mergedAt: AT }), mutate: async (_id, change) => { writes++; return change(lane); } });
    expect(writes).toBe(mode === "valid" ? 1 : 0);
  }
});
test("a base that moves after an awaited read retries observation instead of persisting stale proof", async () => {
  const { realExec } = await import("@/lib/workflows/provision");
  const g = graph("moving-base");
  git(g.repo, "checkout", "develop");
  git(g.repo, "merge", "--ff-only", "delivery");
  let moved = false;
  const execute: typeof realExec = async (...args) => {
    const result = await realExec(...args);
    if(!moved && args[1].includes("refs/heads/develop^{commit}")) {
      moved = true;
      fs.writeFileSync(path.join(g.repo, "later.txt"), "Later base\n");
      git(g.repo, "add", ".");
      git(g.repo, "commit", "-m", "Advance base");
    }
    return result;
  };
  expect(await verifyGitLanding(g.lane, [g.lane], undefined, Date.now, execute)).toBeNull();
  expect(moved).toBe(true);
  expect(await verifyGitLanding(g.lane, [g.lane])).not.toBeNull();
});
test("an authenticated batch landing supplies the same task proof even though the original PR is closed", async () => {
  const g = batchLandingFixture(scratch);
  const lane = { delivery: { target: { remote: "https://github.com/acme/atlas.git" } }, id: "batch-original", state: "completed", repoDir: g.directory, branch: "lane", baseBranch: "main", baseRef: "b".repeat(40), lastPassedCommit: g.head, taskIds: ["delivery-task"], stages: [], runs: [] } as unknown as Pipeline;
  const run = async (args: string[]) => {
    if(args[0] === "pr")
      return args[2] === "7" ? JSON.stringify({ state: "CLOSED", headRefOid: g.head, baseRefName: "main", mergeCommit: null }) : JSON.stringify({ state: "MERGED", baseRefName: "main", mergeCommit: { oid: g.tip }, mergedAt: AT });
    if(args[1]?.includes("/issues/"))
      return JSON.stringify({ author_association: "COLLABORATOR", body: `Landed on main as ${g.landing} through #9.` });
    if(args[1]?.includes("/compare/")) {
      const sha = args[1].split("/compare/")[1]!.split("...")[0];
      return JSON.stringify({ status: "ahead", merge_base_commit: { sha } });
    }
    if(args[1]?.includes("/branches/"))
      return g.base;
    throw new Error("unexpected read");
  };
  await observeTaskLandings({ now: () => Date.parse(AT), loadPipelines: () => [lane], pullRequestOf: () => ({ repository: "acme/atlas", number: 7 }), run, mutate: async (_id: string, change: (lane: Pipeline) => boolean) => change(lane) } as unknown as AutoMergePorts);
  expect(lane.taskLanding).toMatchObject({ source: "pr", head: g.head, commit: g.landing, baseBranch: "main" });
});
test("observation rotation reaches deliveries beyond the cache bound and coalesces identical source revisions", async () => {
  const rows = Array.from({ length: 67 }, (_, i) => ({ id: `rotation-${String(i).padStart(3, "0")}`, state: "completed", repoDir: "fixture-repo", baseBranch: "develop", branch: `delivery-${i}`, lastPassedCommit: "a".repeat(40), baseRef: "b".repeat(40), delivery: { target: { remote: "https://github.com/acme/atlas.git" } }, taskIds: [`task-${i}`], stages: [], runs: [] } as unknown as Pipeline));
  const seen = new Set<string>();
  let calls = 0;
  const ports = {
    now: () => Date.parse(AT), loadPipelines: () => rows, pullRequestOf: (lane: Pipeline) => ({ repository: "acme/atlas", number: 1 + Number(lane.id.split("-").at(-1)) }), run: async (args: string[]) => {
      calls++; if(args[0] === "pr")
        seen.add(args[2]!); throw new Error("unreadable");
    }, mutate: async () => false
  } as unknown as AutoMergePorts;
  for(let tick = 0;tick < 34;tick++)
    await observeTaskLandings(ports);
  expect(seen.size).toBe(67);
  expect(calls).toBeLessThanOrEqual(34 * 4);
  const twins = rows.slice(0, 2).map((lane, i) => ({ ...lane, id: `twins-${i}` }));
  calls = 0;
  await observeTaskLandings({ ...ports, loadPipelines: () => twins, pullRequestOf: () => ({ repository: "acme/atlas", number: 1 }) });
  expect(calls).toBe(2);
});

test("PR evidence binds the intended repository, fork upstream and identity after awaited reads", async () => {
  const { lanePullRequest } = await import("./resolve");
  const { updateForgeCache, emptyRepositoryEntry } = await import("./cache");
  updateForgeCache(cache => { cache.repositories["acme/legacy"] = {...emptyRepositoryEntry(),canonical:"acme/atlas"}; });
  const head = "a".repeat(40), commit = "c".repeat(40);
  for (const mode of ["foreign", "valid", "fork", "renamed", "repository-race", "pr-race", "parent-race"]) {
    const intended = mode === "fork" ? "acme/upstream" : "acme/atlas";
    const lane = { id:`identity-${mode}`,project:"fixture",state:"completed",repoDir:"fixture-repo",branch:"delivery",baseBranch:"develop",baseRef:"b".repeat(40),lastPassedCommit:head,closedAt:AT,taskIds:["delivery-task"],stages:[],runs:[],
      delivery:{target:{remote:"https://github.com/acme/atlas.git", ...(mode === "fork" ? {prRepository:intended,pr:7} : {})}},
      workLinks:[{repository:mode === "foreign" ? "acme/other" : mode === "renamed" ? "acme/legacy" : intended,number:7,kind:"pr",addedAt:AT,addedBy:"agent"}] } as unknown as Pipeline;
    const rows = [lane];
    const ports = {loadPipelines:()=>rows,now:()=>Date.parse(AT),pullRequestOf:lanePullRequest,run:async()=>{
      if (mode === "repository-race") lane.delivery!.target.remote="https://github.com/acme/other.git";
      if (mode === "pr-race") lane.workLinks![0]!.number=8;
      if (mode === "parent-race") rows.push({...lane,id:"parent",taskIds:[],branch:"develop",baseBranch:"staging"});
      return JSON.stringify({state:"MERGED",headRefOid:head,baseRefName:"develop",mergeCommit:{oid:commit},mergedAt:AT});
    },mutate:async (_id:string,change:(l:Pipeline)=>boolean)=>change(lane)} as unknown as AutoMergePorts;
    await observeTaskLandings(ports);
    if (["valid", "fork", "renamed"].includes(mode)) expect(lane.taskLanding).toMatchObject({source:"pr",prRepository:intended,prNumber:7,head,commit});
    else expect(lane.taskLanding).toBeUndefined();
  }
});


test("fresh processes index verified archives once and invalidate changed heads and parent targets", () => {
  const probe = path.join(scratch, "observer-work.mjs");
  fs.writeFileSync(probe, `
    import {observeTaskLandings} from ${JSON.stringify(new URL("./taskLanding.ts", import.meta.url).href)};
    const n=Number(process.argv[2]); let branches=0, proofs=0, calls=0;
    const head="a".repeat(40), tip="c".repeat(40), at="2026-11-18T10:00:00Z";
    let rows=Array.from({length:n},(_,i)=>{
      const proof={source:"git",repository:"fixture-repo",head,baseBranch:"develop",baseTip:tip,commit:tip,verifiedAt:at,method:"ancestry"};
      return {id:"owner-"+i,state:"completed",taskIds:["task-"+i],repoDir:"fixture-repo",baseBranch:"develop",baseRef:"b".repeat(40),lastPassedCommit:head,stages:[],runs:[],
        delivery:{target:{remote:"https://github.com/acme/atlas.git"}},
        get branch(){branches++;return "delivery-"+i},get taskLanding(){proofs++;return proof}};
    });
    const ports={loadPipelines:()=>rows,now:()=>Date.parse(at),pullRequestOf:()=>({repository:"acme/atlas",number:7}),mutate:async()=>{throw Error("unexpected write")},run:async()=>{calls++;throw Error("unreadable")}};
    const cycle=async()=>{branches=0;proofs=0;calls=0;await observeTaskLandings(ports);return {branches,proofs,calls}};
    const cold=await cycle(),warm=await cycle();
    rows=rows.map((r,i)=>{if(i!==0)return r;const changed=Object.defineProperties({},Object.getOwnPropertyDescriptors(r));changed.lastPassedCommit="d".repeat(40);return changed});
    const headChange=await cycle(),headWarm=await cycle();
    rows=[...rows,{id:"parent",repoDir:"fixture-repo",branch:"develop",baseBranch:"staging",taskIds:[],state:"running",stages:[],runs:[]}];
    const parentChange=await cycle(),parentWarm=await cycle();
    rows=rows.filter(r=>r.id!=="parent").map((r,i)=>{if(i!==0)return r;const changed=Object.defineProperties({},Object.getOwnPropertyDescriptors(r));changed.lastPassedCommit=head;return changed});
    const restored=await cycle(),restoredWarm=await cycle();
    console.log(JSON.stringify({n,cold,warm,headChange,headWarm,parentChange,parentWarm,restored,restoredWarm}));
  `);
  for (const n of [40,80,160]) for (let repeat=0;repeat<3;repeat++) {
    const result = JSON.parse(execFileSync(process.execPath, [probe,String(n)], { encoding:"utf8", env:process.env }));
    console.log(JSON.stringify({repeat,...result}));
    expect(result.cold.branches).toBeLessThanOrEqual(4*n);
    expect(result.cold.proofs).toBe(n);
    expect(result.warm).toEqual({branches:0,proofs:0,calls:0});
    expect(result.headChange.proofs).toBeLessThanOrEqual(2);
    expect(result.headChange.calls).toBe(2);
    expect(result.headWarm.proofs).toBe(0);
    expect(result.parentChange.branches).toBeLessThanOrEqual(6*n);
    expect(result.parentChange.proofs).toBeLessThanOrEqual(n+2);
    expect(result.parentChange.calls).toBeLessThanOrEqual(4);
    expect(result.parentWarm.proofs).toBeLessThanOrEqual(2);
    expect(result.parentWarm.branches).toBeLessThanOrEqual(8);
    expect(result.parentWarm.calls).toBeLessThanOrEqual(4);
    expect(result.restored.branches).toBeLessThanOrEqual(6*n);
    expect(result.restored.proofs).toBe(n);
    expect(result.restoredWarm).toEqual({branches:0,proofs:0,calls:0});
  }
});


test("a refused or failed receipt persistence keeps the observation eligible for retry", async () => {
  for (const mode of ["refused", "failed"]) {
    const lane = { id: `persist-${mode}`, state: "completed", repoDir: "fixture-repo", branch: "delivery", baseBranch: "develop", baseRef: "b".repeat(40), lastPassedCommit: "a".repeat(40), delivery: prDelivery(`persist-${mode}`), taskIds: ["delivery-task"], stages: [], runs: [] } as unknown as Pipeline;
    let rows = [lane], now = Date.parse(AT), writes = 0, reads = 0;
    const ports = { loadPipelines: () => rows, now: () => now, pullRequestOf: () => ({ repository:"acme/atlas", number:7 }),
      run: async () => { reads++; return JSON.stringify({state:"MERGED",headRefOid:lane.lastPassedCommit,baseRefName:"develop",mergeCommit:{oid:"c".repeat(40)},mergedAt:AT}); },
      mutate: async (_id:string,change:(live:Pipeline)=>boolean) => {
        const copy = structuredClone(rows[0]!);
        expect(change(copy)).toBe(true); writes++;
        if (writes === 1) { if (mode === "failed") throw new Error("persistence failed"); return false; }
        rows = [copy]; return true;
      }
    } as unknown as AutoMergePorts;
    if (mode === "failed") await expect(observeTaskLandings(ports)).rejects.toThrow("persistence failed");
    else await observeTaskLandings(ports);
    expect(rows[0]!.taskLanding).toBeUndefined();
    now += 31000;
    await observeTaskLandings(ports);
    expect(writes).toBe(2); expect(reads).toBe(2);
    expect(rows[0]!.taskLanding?.head).toBe(lane.lastPassedCommit);
    await observeTaskLandings(ports);
    expect(reads).toBe(2);
  }
});

import { taskCompletion, verifiedLanding } from "@/lib/pipelines/taskFinish";
import type { BoardTask } from "@/lib/tasks/types";
function approvedRecovery(g: ReturnType<typeof graph>) {
  fs.writeFileSync(path.join(g.repo, "followup.txt"), "Reviewed follow-up\n");
  git(g.repo, "add", "."); git(g.repo, "commit", "-m", "Follow-up");
  const head = git(g.repo, "rev-parse", "HEAD");
  const original: Pipeline = { ...g.lane, project: "fixture", delivery: prDelivery(g.lane.id) };
  original.delivery!.target.pr = 7;
  const next = { ...structuredClone(original), id: `${original.id}-recovery`, baseRef: g.head, lastPassedCommit: head,
    delivery: { ...structuredClone(original.delivery!), ownerId: `${original.id}-recovery`, epoch: 2 },
    stages: [{ id: "review", kind: "run", role: { roleId: "reviewer" }, next: null }],
    runs: [{ stageId: "review", attempts: [{ n: 1, state: "passed", report: { provenance: { head, state: "complete", uncommitted: [] } } }] }],
    taskLanding: { source: "pr", repository: g.repo, head, baseBranch: "develop", baseTip: "c".repeat(40), commit: "c".repeat(40), verifiedAt: AT, method: "pr", prRepository: "acme/atlas", prNumber: 7 },
  } as unknown as Pipeline;
  return { original, next };
}
function observeFixture(initial: Pipeline[]) {
  let rows = initial;
  const ports = { loadPipelines: () => rows, now: () => Date.parse(AT), pullRequestOf: (l: Pipeline) => l.delivery?.target.pr ? { repository: "acme/atlas", number: 7 } : null,
    run: async () => { throw Error("forge unavailable"); },
    mutate: async (id: string, change: (l: Pipeline) => boolean) => { const copy = structuredClone(rows.find(l => l.id === id)!); if (!change(copy)) return false; rows = rows.map(l => l.id === id ? copy : l); return true; },
  } as unknown as AutoMergePorts;
  return { ports, rows: () => rows };
}
const deliveredTask = (): BoardTask => ({ id: "delivery-task", project: "fixture", text: "Deliver feature", status: "assigned", placement: "unplaced", assignments: [], createdAt: AT, updatedAt: AT });

function reportGraph(name: string) {
  const g = graph(name);
  fs.mkdirSync(path.join(g.repo, "reports"));
  fs.writeFileSync(path.join(g.repo, "reports/report.html"), "Reviewed report\n");
  fs.writeFileSync(path.join(g.repo, "reports/generator.py"), "# Report generator\n");
  git(g.repo, "add", "."); git(g.repo, "commit", "-m", "Generate report");
  const head = git(g.repo, "rev-parse", "HEAD");
  const lane = { ...g.lane, project: "fixture", baseRef: g.head, lastPassedCommit: head, finishesTaskIds: ["delivery-task"],
    stages: [{ id: "build", kind: "run", next: "critic", role: { roleId: "builder" } }, { id: "critic", kind: "run", next: null, role: { roleId: "visual-critic" } }],
    runs: [{ stageId: "build", attempts: [{ n: 1, state: "passed", effectiveRole: { access: "read-write" } }] },
      { stageId: "critic", attempts: [{ n: 1, state: "passed", effectiveRole: { access: "read-only" }, report: { provenance: { head, state: "complete", uncommitted: [] } } }] }],
  } as unknown as Pipeline;
  return { ...g, lane };
}

test("report-only writable lanes acquire durable no-code evidence from the real observer", async () => {
  const g = reportGraph("report-delivery");
  const task = deliveredTask();
  expect(taskCompletion(task, [g.lane]).column).toBe("ready");
  const f = observeFixture([g.lane]);
  const refs = git(g.repo, "show-ref"), objects = git(g.repo, "count-objects", "-v");
  await observeTaskLandings(f.ports);
  const saved = f.rows()[0]!;
  expect(saved.reportDelivery?.delivered).toEqual([{ path: "reports/report.html", blob: git(g.repo, "rev-parse", `${saved.lastPassedCommit}:reports/report.html`) }]);
  expect(taskCompletion(task, JSON.parse(JSON.stringify(f.rows())))).toMatchObject({ column: "done", completionBasis: "no-code" });
  expect(git(g.repo, "show-ref")).toBe(refs);
  expect(git(g.repo, "count-objects", "-v")).toBe(objects);
  for (const change of [(l: Pipeline) => { l.lastPassedCommit = g.head; }, (l: Pipeline) => { l.baseRef = g.base; },
    (l: Pipeline) => { l.runs[0]!.attempts[0]!.state = "failed"; }, (l: Pipeline) => { l.repoDir = "other"; }]) {
    const invalid = structuredClone(saved); change(invalid);
    expect(taskCompletion(task, [invalid]).column).not.toBe("done");
  }
  expect(taskCompletion({ ...task, hold: { kind: "postponed", by: "operator", note: "Metadata hold", since: AT, until: "2026-11-23T16:00:00Z" } }, [saved]).column).not.toBe("done");
  expect(taskCompletion(task, [saved, { ...g.lane, id: "unmerged-code", reportDelivery: undefined, baseRef: g.base }]).column).not.toBe("done");
});

test("observer cannot reopen the report exemption after exact-head approval fails", async () => {
  const g = reportGraph("report-review-revoked");
  const task = deliveredTask();
  const reportObligation = { ...structuredClone(g.lane), id: "report-obligation", finishesTaskIds: [] };
  const finisher = { ...structuredClone(g.lane), id: "report-finisher" };
  const f = observeFixture([reportObligation, finisher]);
  await observeTaskLandings(f.ports);
  expect(taskCompletion(task, f.rows())).toMatchObject({ column: "done", completionBasis: "no-code" });

  const revoked = structuredClone(f.rows());
  revoked[0]!.runs.find(run => run.stageId === "critic")!.attempts[0]!.state = "failed";
  delete revoked[0]!.reportDelivery;
  const retry = observeFixture(revoked);
  await observeTaskLandings(retry.ports);

  const observed = retry.rows()[0]!;
  expect(observed.reportDelivery).toBeDefined();
  const completion = taskCompletion(task, retry.rows());
  expect(completion).toMatchObject({ status: "assigned", column: "ready", completionBasis: "unfinished" });
  expect(completion.outstanding.map(l => l.id)).toContain("report-obligation");
});

test("report classification refuses code, missing objects and PRs; missing or altered delivery cannot finish", async () => {
  const g = reportGraph("report-rejections");
  expect(await verifyReportDelivery({ ...g.lane, baseRef: g.base })).toBeNull();
  expect(await verifyReportDelivery({ ...g.lane, baseRef: "f".repeat(40) })).toBeNull();
  expect(await verifyReportDelivery({ ...g.lane, delivery: { ...prDelivery(g.lane.id), target: { ...prDelivery(g.lane.id).target, pr: 7 } } })).toBeNull();
  fs.writeFileSync(path.join(g.repo, "reports/report.html"), "Unreviewed edit\n");
  const r = await verifyReportDelivery(g.lane);
  expect(r?.delivered).toEqual([]);
  expect(taskCompletion(deliveredTask(), [{ ...g.lane, reportDelivery: r! }]).column).not.toBe("done");
  fs.unlinkSync(path.join(g.repo, "reports/report.html"));
  fs.symlinkSync(path.join(g.repo, "export.txt"), path.join(g.repo, "reports/report.html"));
  expect((await verifyReportDelivery(g.lane))?.delivered).toEqual([]);
});

test("report observation rechecks authority after its awaited reads", async () => {
  const g = reportGraph("report-observation-race"), f = observeFixture([g.lane]);
  const mutate = f.ports.mutate;
  f.ports.mutate = async (id, change) => mutate(id, live => { live.lastPassedCommit = g.head; return change(live); });
  await observeTaskLandings(f.ports);
  expect(f.rows()[0]!.reportDelivery).toBeUndefined();
});

test("a partial multi-file report delivery and a refused persistence cannot finish the task", async () => {
  const g = reportGraph("partial-report");
  fs.writeFileSync(path.join(g.repo, "reports/index.html"), "Reviewed index\n"); git(g.repo, "add", "."); git(g.repo, "commit", "-m", "Index");
  g.lane.lastPassedCommit = git(g.repo, "rev-parse", "HEAD");
  g.lane.runs[1]!.attempts[0]!.report!.provenance.head = g.lane.lastPassedCommit;
  fs.writeFileSync(path.join(g.repo, "reports/index.html"), "Unreviewed index\n");
  const receipt = await verifyReportDelivery(g.lane);
  expect(receipt?.requiredFiles).toHaveLength(2); expect(receipt?.delivered).toHaveLength(1);
  expect(taskCompletion(deliveredTask(), [{ ...g.lane, reportDelivery: receipt! }]).column).not.toBe("done");
  const merged = { ...g.lane, id: "merged-sibling", finishesTaskIds: [], reportDelivery: undefined,
    taskLanding: { source: "git" as const, repository: g.repo, head: g.lane.lastPassedCommit, baseBranch: "develop", baseTip: g.lane.lastPassedCommit,
      commit: g.lane.lastPassedCommit, verifiedAt: AT, method: "ancestry" as const } };
  expect(taskCompletion(deliveredTask(), [{ ...g.lane, reportDelivery: receipt! }, merged])).toMatchObject({ implementationPending: true, column: "assigned" });
  const retry = observeFixture([{ ...g.lane, reportDelivery: receipt! }]);
  fs.writeFileSync(path.join(g.repo, "reports/index.html"), "Reviewed index\n");
  await observeTaskLandings(retry.ports);
  expect(taskCompletion(deliveredTask(), retry.rows()).completionBasis).toBe("no-code");
  const f = observeFixture([g.lane]), persist = f.ports.mutate;
  f.ports.mutate = async () => false;
  await observeTaskLandings(f.ports); expect(f.rows()[0]!.reportDelivery).toBeUndefined();
  f.ports.mutate = persist; f.ports.now = () => Date.parse(AT) + 30001;
  await observeTaskLandings(f.ports);
  expect(taskCompletion(deliveredTask(), f.rows()).completionBasis).toBe("no-code");
});

test("explicit recovery retains attributed selection, exact review and source fences without rewriting history", async () => {
  const { original, next } = approvedRecovery(graph("explicit-task-recovery"));
  delete original.delivery;
  const task = deliveredTask();
  task.workLinks = [{ kind: "pr", repository: "acme/atlas", number: 7, addedAt: AT, addedBy: "operator" }];
  task.prototypeReview = { latestReviewId: "old-feedback", waitingReviewId: "old-feedback", title: "Report feedback", rounds: 1, createdAt: AT };
  task.completionRecovery = { at: AT, retiredReviewIds: ["old-feedback"], selections: [{ original: original.id, delivery: next.id,
    originalFence: continuationFence(original), deliveryFence: continuationFence(next) }] };
  const f = observeFixture([original, next]);
  await observeTaskLandings(f.ports, () => task);
  expect(taskCompletion(task, f.rows())).toMatchObject({ column: "done", completionBasis: "merged" });
  for (const change of [(t: BoardTask) => { delete t.completionRecovery; }, (t: BoardTask) => { t.workLinks![0]!.addedBy = "agent"; },
    (t: BoardTask) => { t.completionRecovery!.selections[0]!.deliveryFence = "changed"; }, (t: BoardTask) => { t.project = "foreign"; }]) {
    const invalid = structuredClone(task); change(invalid);
    expect(taskCompletion(invalid, f.rows()).column).not.toBe("done");
  }
  const newQuestion = structuredClone(task);
  newQuestion.prototypeReview = { ...task.prototypeReview, waitingReviewId: "new-feedback", latestReviewId: "new-feedback" };
  expect(taskCompletion(newQuestion, f.rows()).column).not.toBe("done");
  const newOperatorDecision = { ...task, operatorStatusAt: "2026-11-18T10:01:00Z" };
  expect(taskCompletion(newOperatorDecision, f.rows()).column).not.toBe("done");
  const { laneFinishedForTasks } = await import("./autoMerge");
  expect(laneFinishedForTasks(f.rows()[0]!, { ...f.ports, readTaskForLanding: () => task }, f.rows())).toBe(true);
  expect(laneFinishedForTasks(f.rows()[0]!, { ...f.ports, readTaskForLanding: () => deliveredTask() }, f.rows())).toBe(false);
  const changed = structuredClone(f.rows()); changed[1]!.runs[0]!.attempts[0]!.state = "failed";
  expect(taskCompletion(task, changed).column).not.toBe("done");
  delete changed[1]!.taskLanding;
  expect(taskCompletion(task, changed).column).not.toBe("done");
  const seat = structuredClone(task);
  seat.workLinks![0]!.addedBy = "agent";
  seat.workLinks![0]!.approvedBySeat = { project: task.project, conversationId: "fixture-seat" };
  expect(taskCompletion(seat, f.rows()).completionBasis).toBe("merged");
  seat.workLinks![0]!.approvedBySeat!.project = "foreign";
  expect(taskCompletion(seat, f.rows()).column).not.toBe("done");
});
test("same-PR approved recovery discharges the original head, with live approval and target fences", async () => {
  const { original, next } = approvedRecovery(graph("history-recovery"));
  const f = observeFixture([original, next]);
  expect(taskCompletion(deliveredTask(), f.rows()).column).toBe("ready");
  await observeTaskLandings(f.ports);
  expect(f.rows()[0]!.taskLanding?.continuation?.pipelineId).toBe(next.id);
  expect(taskCompletion(deliveredTask(), f.rows())).toMatchObject({ column: "done", completionBasis: "merged" });
  for (const change of [
    (l: Pipeline) => { l.state = "running"; },
    (l: Pipeline) => { l.baseRef = "f".repeat(40); },
    (l: Pipeline) => { l.lastPassedCommit = original.lastPassedCommit; },
    (l: Pipeline) => { l.delivery!.epoch++; },
    (l: Pipeline) => { l.runs[0]!.attempts[0]!.state = "failed"; },
  ]) {
    const rows = structuredClone(f.rows()); change(rows[1]!);
    expect(verifiedLanding(rows[0]!, rows)).toBe(false);
    expect(taskCompletion(deliveredTask(), rows).column).not.toBe("done");
  }
});
test("unapproved, ambiguous, reset, foreign and unrelated merged successors leave the original outstanding", async () => {
  for (const mode of ["unapproved", "ambiguous", "unresolved-competitor", "reset", "foreign", "base", "unrelated", "epoch", "raced"]) {
    const { original, next } = approvedRecovery(graph(`recovery-negative-${mode}`));
    const rows = [original, next];
    if (mode === "unapproved") next.runs[0]!.attempts[0]!.state = "failed";
    if (mode === "ambiguous" || mode === "unresolved-competitor") rows.push({ ...structuredClone(next), id: "competitor", delivery: { ...next.delivery!, ownerId: "competitor" } });
    if (mode === "unresolved-competitor") delete rows[2]!.taskLanding;
    if (mode === "reset") { next.lastPassedCommit = original.baseRef!; next.taskLanding!.head = next.lastPassedCommit; next.runs[0]!.attempts[0]!.report!.provenance.head = next.lastPassedCommit; }
    if (mode === "foreign") next.repoDir = "other-repo";
    if (mode === "base") next.baseBranch = "main";
    if (mode === "unrelated") next.delivery!.target.branch = "refs/heads/unrelated";
    if (mode === "epoch") next.delivery!.epoch = original.delivery!.epoch;
    const f = observeFixture(rows);
    if (mode === "raced") { const mutate = f.ports.mutate; f.ports.mutate = async (id, change) => { next.runs[0]!.attempts[0]!.state = "failed"; return mutate(id, change); }; }
    await observeTaskLandings(f.ports);
    expect(f.rows()[0]!.taskLanding).toBeUndefined();
    expect(taskCompletion(deliveredTask(), f.rows()).column).not.toBe("done");
  }
});
test("selected clean successor lands product code while deliberately omitting internal reports", async () => {
  const g = graph("clean-history"), { original, next } = approvedRecovery(g);
  git(g.repo, "checkout", "-b", "internal", g.head);
  fs.writeFileSync(path.join(g.repo, "internal-report.txt"), "Internal report\n");
  git(g.repo, "add", "."); git(g.repo, "commit", "-m", "Internal report");
  original.lastPassedCommit = git(g.repo, "rev-parse", "HEAD");
  git(g.repo, "checkout", "-b", "clean", g.base);
  git(g.repo, "cherry-pick", g.head);
  fs.writeFileSync(path.join(g.repo, "integration.txt"), "Reviewed integration\n");
  git(g.repo, "add", "."); git(g.repo, "commit", "-m", "Clean integration");
  next.lastPassedCommit = git(g.repo, "rev-parse", "HEAD");
  next.runs[0]!.attempts[0]!.report!.provenance.head = next.lastPassedCommit;
  git(g.repo, "checkout", "develop"); git(g.repo, "merge", "--squash", "clean"); git(g.repo, "commit", "-m", "Land clean product");
  const landed = git(g.repo, "rev-parse", "HEAD");
  next.taskLanding = { ...next.taskLanding!, head: next.lastPassedCommit, commit: landed, baseTip: landed };
  delete original.delivery; original.finishesTaskIds = ["delivery-task"];
  expect(await verifyGitLanding(original, [original], landed)).toBeNull();
  expect(await verifyGitLanding({ ...next, delivery: undefined }, [next], landed)).toMatchObject({ commit: landed });
  expect(fs.existsSync(path.join(g.repo, "internal-report.txt"))).toBe(false);
  next.finishesTaskIds = ["delivery-task"];
  next.createdAt = "2026-11-18T10:01:00Z"; original.closedAt = AT;
  // A clean publication is based on integration, rather than on private internal files.
  next.baseRef = original.baseRef;
  next.taskFinishes = [{ taskId: "delivery-task", at: "2026-11-18T10:02:00Z", outcome: "moved" }];
  const task = { ...deliveredTask(), summary: { headline: "Delivered", text: "Delivered", updatedAt: AT,
    author: { kind: "stage", pipelineId: next.id, stageId: "review", attempt: 1, conversationId: "fixture-review" } } } as BoardTask;
  expect(selectedCleanDelivery(task, original, next)).toBe(false);
  const summaryOnly = structuredClone(task);
  const noApproval = observeFixture(structuredClone([original, next]));
  await observeTaskLandings(noApproval.ports, () => summaryOnly);
  expect(noApproval.rows()[0]!.taskLanding).toBeUndefined();
  expect(taskCompletion(summaryOnly, noApproval.rows()).column).toBe("ready");
  task.workLinks = [{ kind: "pr", repository: "acme/atlas", number: 7, addedAt: AT, addedBy: "operator" }];
  const seatSelected = structuredClone(task);
  seatSelected.workLinks = [{ kind: "pr", repository: "acme/atlas", number: 7, addedAt: AT, addedBy: "agent",
    approvedBySeat: { project: task.project, conversationId: "fixture-seat" } }];
  const otherAgent = structuredClone(task);
  otherAgent.workLinks = [{ kind: "pr", repository: "acme/atlas", number: 7, addedAt: AT, addedBy: "agent" }];
  const foreignSeat = structuredClone(seatSelected);
  foreignSeat.workLinks![0]!.approvedBySeat!.project = "repo-00000000000000000000000000000000";
  expect(selectedCleanDelivery(task, original, next)).toBe(true);
  expect(selectedCleanDelivery(seatSelected, original, next)).toBe(true);
  expect(selectedCleanDelivery(otherAgent, original, next)).toBe(false);
  expect(selectedCleanDelivery(foreignSeat, original, next)).toBe(false);
  const replacement = { ...structuredClone(next), id: `${next.id}-selected` };
  replacement.delivery!.ownerId = replacement.id;
  for (const selected of [false, true]) {
    const f = observeFixture(structuredClone([original, next, replacement]));
    let current = selected ? task : deliveredTask();
    await observeTaskLandings(f.ports, () => current);
    expect(taskCompletion(current, f.rows()).column).toBe(selected ? "done" : "ready");
    if (selected) {
      expect(f.rows()[0]!.taskLanding?.continuation?.taskIds).toEqual([task.id]);
      expect(taskCompletion(deliveredTask(), f.rows()).column).toBe("ready");
      await observeTaskLandings(f.ports, () => current);
      current = { ...task, summary: { ...task.summary!, author: { kind: "stage", pipelineId: replacement.id, stageId: "review", attempt: 1, conversationId: "fixture-review" } } };
      expect(taskCompletion(current, f.rows()).column).toBe("ready");
      await observeTaskLandings(f.ports, () => current);
      expect(f.rows()[0]!.taskLanding?.continuation?.pipelineId).toBe(replacement.id);
      expect(taskCompletion(current, f.rows()).column).toBe("done");
    }
  }
  const unmergedRows = structuredClone([original, next]);
  delete unmergedRows[1]!.taskLanding;
  const unmerged = observeFixture(unmergedRows);
  unmerged.ports.run = async () => JSON.stringify({ state: "OPEN", headRefOid: next.lastPassedCommit, baseRefName: "develop", mergeCommit: null });
  await observeTaskLandings(unmerged.ports, () => task);
  expect(unmerged.rows()[0]!.taskLanding).toBeUndefined();
  expect(taskCompletion(task, unmerged.rows()).column).toBe("ready");
});
test("rewritten delivery tries a later landing candidate after an ineligible first candidate", async () => {
  const g = batchLandingFixture(scratch);
  const original = { id: "rewritten", state: "completed", repoDir: g.directory, branch: "delivery", baseBranch: "main", baseRef: "b".repeat(40), lastPassedCommit: g.head, taskIds: ["delivery-task"], stages: [], runs: [] } as unknown as Pipeline;
  const f = observeFixture([original, ...[g.tip, g.landing].map((commit, i) => ({ ...original, id: `candidate-${i}`, state: "closed", merge: { mergeCommit: commit } } as Pipeline))]);
  await observeTaskLandings(f.ports);
  expect(f.rows()[0]!.taskLanding).toMatchObject({ method: "replay", commit: g.landing });
});

test("a later snapshot re-enqueues a discharged obligation when its successor approval changes", async () => {
  const { original, next } = approvedRecovery(graph("successor-invalidation"));
  const f = observeFixture([original, next]);
  await observeTaskLandings(f.ports);
  expect(f.rows()[0]!.taskLanding?.continuation).toBeDefined();
  const changed = structuredClone(f.rows()); changed[1]!.runs[0]!.attempts[0]!.state = "failed";
  // Keep the original record's identity: only its dependency changed.
  changed[0] = f.rows()[0]!;
  let checks = 0;
  const ports = { ...f.ports, loadPipelines: () => changed, run: async () => { checks++; throw Error("unavailable"); } };
  // Same store loader, as in the server, observes replacement immutable snapshots.
  let snapshot = f.rows(); ports.loadPipelines = () => snapshot;
  await observeTaskLandings(ports);
  snapshot = changed;
  await observeTaskLandings(ports);
  expect(checks).toBeGreaterThan(0);
  expect(taskCompletion(deliveredTask(), snapshot).column).toBe("ready");
});

test("fresh observers prioritise archived known merges and still rotate ordinary pending work", () => {
  const probe = path.join(scratch, "priority-observer.mjs");
  fs.writeFileSync(probe, `
    import {observeTaskLandings} from ${JSON.stringify(new URL("./taskLanding.ts", import.meta.url).href)};
    const at="2026-11-18T10:00:00Z", head="a".repeat(40), commit="c".repeat(40); let seen=[];
    const rows=Array.from({length:80},(_,i)=>({id:"owner-"+i,state:"completed",taskIds:["task-"+i],repoDir:"fixture-repo",branch:"owner-"+i,baseBranch:"main",baseRef:"b".repeat(40),lastPassedCommit:head,stages:[],runs:[],
      delivery:{target:{remote:"https://github.com/acme/atlas.git",pr:i+1}},...(i===79?{hiddenAt:at,merge:{state:"merged"}}:{})}));
    const ports={loadPipelines:()=>rows,now:()=>Date.parse(at),pullRequestOf:l=>({repository:"acme/atlas",number:Number(l.id.split("-")[1])+1}),
      run:async args=>{seen.push(Number(args[2]));return JSON.stringify({state:"MERGED",headRefOid:head,baseRefName:"main",mergeCommit:{oid:commit},mergedAt:at})},mutate:async(id,change)=>change(rows.find(r=>r.id===id))};
    await observeTaskLandings(ports);console.log(JSON.stringify({seen,archived:rows[79].taskLanding?.commit,ordinary:rows[0].taskLanding?.commit}));
  `);
  for (let restart = 0; restart < 2; restart++) {
    const result = JSON.parse(execFileSync(process.execPath, [probe], { encoding: "utf8", env: process.env }));
    expect(result).toEqual({ seen: [80, 1], archived: "c".repeat(40), ordinary: "c".repeat(40) });
  }
});


test("a design lane's explicit same-PR link binds an approved implementation on another branch", async () => {
  const { original, next } = approvedRecovery(graph("design-link-history"));
  delete original.delivery!.target.pr;
  original.workLinks = [{ kind: "pr", repository: "acme/atlas", number: 7, addedAt: AT, addedBy: "agent" }];
  original.delivery!.target.branch = "refs/heads/design";
  const f = observeFixture([original, next]);
  await observeTaskLandings(f.ports);
  expect(f.rows()[0]!.taskLanding?.continuation?.pipelineId).toBe(next.id);
  expect(taskCompletion(deliveredTask(), f.rows()).completionBasis).toBe("merged");
});

test("finite-gate continuation covers only the passed fix of the named exhausted review", async () => {
  for (const matching of [false, true]) {
    const { original, next } = approvedRecovery(graph(`finite-history-${matching}`));
    const review = next.runs[0]!.attempts[0]!;
    review.state = "failed"; review.budgetSpent = true;
    next.stages[0]!.next = "publish"; next.stages[0]!.onFail = { to: "fix", maxRounds: 1, onExhausted: "advance" };
    const fix = { ...structuredClone(review), state: "passed", activatedBy: { stageId: "review", attempt: matching ? 1 : 2, edge: "fail", budgetSpent: true } } as typeof review;
    next.runs.push({ stageId: "fix", attempts: [fix] });
    const f = observeFixture([original, next]);
    await observeTaskLandings(f.ports);
    expect(taskCompletion(deliveredTask(), f.rows()).column).toBe(matching ? "done" : "ready");
  }
});

test("stop-after-fix stays unapproved until its exact resulting head is accepted", async () => {
  for (const accepted of [false, true]) {
    const { original, next } = approvedRecovery(graph(`stop-after-fix-${accepted}`));
    const review = next.runs[0]!.attempts[0]!;
    review.state = "failed"; review.budgetSpent = true;
    next.stages[0]!.next = null;
    next.stages[0]!.onFail = { to: "fix", maxRounds: 1, onExhausted: "stop-after-fix" };
    const fix = { ...structuredClone(review), state: "passed", activatedBy: { stageId: "review", attempt: 1, edge: "fail", budgetSpent: true } } as typeof review;
    next.runs.push({ stageId: "fix", attempts: [fix] });
    if (accepted) next.reviewAcceptances = [{ clientRequestId: "accept-resulting-head", expectedRevision: "a".repeat(64),
      stageId: "review", attempt: review.n, fixStageId: "fix", fixAttempt: fix.n,
      reviewedHead: review.report!.provenance.head, currentHead: next.lastPassedCommit,
      actor: { kind: "operator" }, at: AT }];
    const f = observeFixture([original, next]);
    expect(continuationReviewed(next)).toBe(accepted);
    await observeTaskLandings(f.ports);
    expect(taskCompletion(deliveredTask(), f.rows()).column).toBe(accepted ? "done" : "ready");
    if (accepted) {
      const proof = f.rows()[0]!;
      expect(verifiedLanding(proof, f.rows())).toBe(true);
      const revoked = structuredClone(f.rows()); delete revoked[1]!.reviewAcceptances;
      expect(continuationFence(revoked[1]!)).not.toBe(continuationFence(f.rows()[1]!));
      expect(verifiedLanding(revoked[0]!, revoked)).toBe(false);
    }
  }
});
