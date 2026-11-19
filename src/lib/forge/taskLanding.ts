import { pipelineRepository, taskPullRequestMatches } from "./resolve";
import { recordedProjectRemote } from "@/lib/projects/aliases";
import { githubRepositoryOfRemote } from "./workLinks";
import { rememberTaskReadiness } from "./taskCompletionPorts";
import { createMergeReadinessReader, type MergeReadinessReader, type MergeReadiness } from "./mergeReadiness";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { withViewerOperation } from "@/lib/viewerLoopMonitor";
import { realExec } from "@/lib/workflows/provision";
import { integrationBase, noCodeDelivery, verifiedLanding } from "@/lib/pipelines/taskFinish";
import type { Pipeline, TaskLanding } from "@/lib/pipelines/types";
import type { AutoMergePorts } from "./autoMerge";
import { patchPresent, readBatchLanding } from "./batchLanding";
const SHA = /^[0-9a-f]{40}$/i;
const SAFE_REF = /^(?!-)(?!.*(?:\.\.|[\s~^:?*\[\\]))[\w./-]+$/;
/** Only this observer creates evidence. All object-writing work lives in scratch. */
export async function verifyGitLanding(lane: Pipeline, lanes: readonly Pipeline[], hint?: string, now = Date.now, execute: typeof realExec = realExec): Promise<TaskLanding | null> {
  const base = integrationBase(lane, lanes);
  if(lane.state !== "completed" || !SHA.test(lane.lastPassedCommit) || !base || !SAFE_REF.test(base) || hint !== undefined && !SHA.test(hint))
    return null;
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "task-landing-"));
  const deadline = now() + 60000;
  const env = { GIT_NO_REPLACE_OBJECTS: "1", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0" };
  const exec = async (args: string[], cwd = scratch, extra: Record<string, string> = {}) => {
    const remaining = deadline - now();
    if(remaining <= 0)
      throw new Error("task landing observation deadline");
    return execute("git", ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", ...args], cwd, { ...env, ...extra }, { timeoutMs: Math.min(30000, remaining) });
  };
  const checked = async (args: string[], cwd?: string, extra?: Record<string, string>) => {
    const result = await exec(args, cwd, extra);
    if(result.code !== 0)
      throw new Error("task landing evidence unavailable");
    return result.stdout.trim();
  };
  try {
    // repoDir is the controller's recorded repository, never the writable lane checkout.
    const gitDir = await checked(["rev-parse", "--absolute-git-dir"], lane.repoDir);
    const sourceEnv = { GIT_DIR: gitDir, GIT_WORK_TREE: lane.repoDir };
    const remote = await exec(["config", "--get", "remote.origin.url"], lane.repoDir, sourceEnv);
    const remoteUrl = remote.code === 0 ? remote.stdout.trim() : "";
    const expectedRemote = lane.delivery?.target.remote || recordedProjectRemote(lane.project ?? "");
    if(expectedRemote) {
      const expected = githubRepositoryOfRemote(expectedRemote), actual = githubRepositoryOfRemote(remoteUrl);
      const same = expected && actual ? expected.toLowerCase() === actual.toLowerCase() : expectedRemote.replace(/\/+$|\.git$/g, "") === remoteUrl.replace(/\/+$|\.git$/g, "");
      if(!same)
        return null;
    }
    const readTip = async () => remoteUrl
      ? (await checked(["ls-remote", "--exit-code", remoteUrl, `refs/heads/${base}`])).split(/\s+/)[0]!
      : await checked(["rev-parse", "--verify", `refs/heads/${base}^{commit}`], lane.repoDir, sourceEnv);
    const tip = await readTip();
    if(!SHA.test(tip))
      return null;
    const bare = path.join(scratch, "objects.git");
    await checked(["init", "--bare", bare]);
    const objectEnv = { GIT_DIR: bare, GIT_WORK_TREE: scratch };
    const git = (args: string[]) => checked(args, scratch, objectEnv);
    await git(["fetch", "--no-tags", "--no-recurse-submodules", "--no-write-fetch-head", gitDir, lane.lastPassedCommit]);
    await git(["fetch", "--no-tags", "--no-recurse-submodules", "--no-write-fetch-head", remoteUrl || gitDir, `refs/heads/${base}`]);
    const ancestor = async (from: string, to: string) => (await exec(["merge-base", "--is-ancestor", from, to], scratch, objectEnv)).code === 0;
    let commit = hint ?? lane.lastPassedCommit;
    let method: TaskLanding["method"];
    if(await ancestor(lane.lastPassedCommit, tip)) {
      if(hint && (!await ancestor(lane.lastPassedCommit, hint) || !await ancestor(hint, tip)))
        return null;
      if(!hint && lane.lastPassedCommit !== tip) {
        // Find the first actual merge that brings this reviewed revision into base.
        const candidates = (await git(["rev-list", "--first-parent", "--reverse", "--max-count=128", `${lane.lastPassedCommit}..${tip}`])).split("\n").filter(SHA.test.bind(SHA));
        for(const candidate of candidates)
          if(await ancestor(lane.lastPassedCommit, candidate)) {
            const parents = (await git(["rev-list", "--parents", "-n", "1", candidate])).split(" ");
            if(parents.length > 2 && !await ancestor(lane.lastPassedCommit, parents[1]!)) {
              commit = candidate;
              break;
            }
          }
      }
      method = commit === lane.lastPassedCommit ? "fast-forward" : "ancestry";
    }
    else {
      if(!hint || !await ancestor(hint, tip) || !await patchPresent(bare, lane.lastPassedCommit, hint, tip))
        return null;
      method = "replay";
    }
    if(await readTip() !== tip)
      return null;
    return { source: "git", repository: lane.repoDir, head: lane.lastPassedCommit, baseBranch: base, baseTip: tip, commit, verifiedAt: new Date(now()).toISOString(), method };
  }
  catch {
    return null;
  }
  finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}
/** One bounded reader budget, rotating over changed outstanding revisions. */
const readinessReaders = new WeakMap<AutoMergePorts, MergeReadinessReader>();
const observations = new Map<string, {
  key: string;
  at: number;
}>();
let observationCursor = "";
export async function observeTaskLandings(ports: AutoMergePorts): Promise<void> {
  return withViewerOperation("tasks.verify-landing", async () => {
    const lanes = ports.loadPipelines();
    const liveIds = new Set(lanes.map(l => l.id));
    for(const id of observations.keys())
      if(!liveIds.has(id))
        observations.delete(id);
    const eligible = lanes.filter(lane => lane.state === "completed" && lane.taskIds.length && !verifiedLanding(lane, lanes)
      && !noCodeDelivery(lane, { prState: l => ports.pullRequestOf(l) ? "unknown" : null, publishedPrototype: ports.hasPublishedPrototype }));
    const observationKey = (lane: Pipeline) => JSON.stringify([lane.repoDir, integrationBase(lane, lanes), lane.lastPassedCommit, ports.pullRequestOf(lane)]);
    const ordered = eligible.filter(lane => {
      const old = observations.get(lane.id);
      return !old || old.key !== observationKey(lane) || ports.now() - old.at >= 30000;
    }).sort((a, b) => a.id.localeCompare(b.id));
    const start = ordered.findIndex(lane => lane.id.localeCompare(observationCursor) > 0);
    const due = start < 0 ? ordered.slice(0, 2) : [...ordered.slice(start), ...ordered.slice(0, start)].slice(0, 2);
    const shared = new Map<string, {
      receipt: TaskLanding | null;
      readiness?: MergeReadiness;
    }>();
    for(const lane of due) {
      observationCursor = lane.id;
      const key = observationKey(lane);
      observations.set(lane.id, { key, at: ports.now() });
      while(observations.size > 64)
        observations.delete(observations.keys().next().value!);
      let receipt: TaskLanding | null = null;
      const base = integrationBase(lane, lanes);
      const pr = ports.pullRequestOf(lane);
      let readiness: MergeReadiness | undefined;
      if(shared.has(key)) {
        receipt = shared.get(key)!.receipt;
        readiness = shared.get(key)!.readiness;
      }
      else {
        if(pr && base && taskPullRequestMatches(lane, pr)) {
          try {
            const view = JSON.parse(await ports.run(["pr", "view", String(pr.number), "--repo", pr.repository, "--json", "state,headRefOid,baseRefName,mergeCommit,mergedAt"]));
            if(view.state === "CLOSED" && view.baseRefName === base && (view.headRefOid === lane.lastPassedCommit || lane.merge?.reviewedHead === lane.lastPassedCommit && lane.merge.chain.includes(view.headRefOid))) {
              const landed = await readBatchLanding(pr.repository, pr.number, base, { head: view.headRefOid, repoDir: lane.repoDir }, ports.run);
              if(landed) {
                view.state = "MERGED";
                view.mergeCommit = { oid: landed.commit };
                view.mergedAt = landed.mergedAt;
              }
            }
            if(view.state === "MERGED" && view.baseRefName === base && SHA.test(view.mergeCommit?.oid ?? "")
              && (view.headRefOid === lane.lastPassedCommit || lane.merge?.reviewedHead === lane.lastPassedCommit && lane.merge.chain.includes(view.headRefOid))) {
              receipt = { source: "pr", repository: lane.repoDir, head: lane.lastPassedCommit, baseBranch: base, baseTip: view.mergeCommit.oid, commit: view.mergeCommit.oid, verifiedAt: view.mergedAt && Number.isFinite(Date.parse(view.mergedAt)) ? view.mergedAt : new Date(ports.now()).toISOString(), method: "pr", prRepository: pipelineRepository(lane)!, prNumber: pr.number };
            }
          }
          catch { /* An unreadable result is not merge evidence. */ }
        }
        else if(!pr) {
          const candidates = lanes.filter(l => l.repoDir === lane.repoDir && l.taskIds.some(id => lane.taskIds.includes(id)))
            .flatMap(l => l.taskLanding?.commit ?? l.merge?.mergeCommit ?? []);
          receipt = await verifyGitLanding(lane, lanes, candidates[0], ports.now);
          if(!receipt && candidates.length)
            receipt = await verifyGitLanding(lane, lanes, undefined, ports.now);
        }
        if(pr && !receipt && taskPullRequestMatches(lane, pr)) {
          let reader = readinessReaders.get(ports);
          if(!reader) {
            reader = createMergeReadinessReader({ run: ports.run, now: ports.now, pullRequest: ports.pullRequestOf });
            readinessReaders.set(ports, reader);
          }
          readiness = await reader.read(lane);
        }
        shared.set(key, { receipt, readiness });
      }
      if(readiness)
        rememberTaskReadiness(lane, readiness);
      if(!receipt)
        continue;
      const current = ports.loadPipelines();
      if(integrationBase(lane, current) !== base)
        continue;
      await ports.mutate(lane.id, live => {
        if(receipt?.source === "pr" && (!taskPullRequestMatches(live, ports.pullRequestOf(live)) || ports.pullRequestOf(live)?.repository !== pr?.repository || ports.pullRequestOf(live)?.number !== pr?.number)) return false;
        if(live.state !== "completed" || live.repoDir !== lane.repoDir || live.lastPassedCommit !== lane.lastPassedCommit || integrationBase(live, ports.loadPipelines()) !== base)
          return false;
        live.taskLanding = receipt!;
        return true;
      });
    }
  });
}
