import { afterAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Pipeline } from "@/lib/pipelines/types";
import { verifyGitLanding, observeTaskLandings } from "./taskLanding";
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
