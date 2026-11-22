import { continuationFence, continuationReviewed, sameDeliveryContinuation, selectedCleanDelivery } from "@/lib/pipelines/approvedContinuation";
import type { BoardTask } from "@/lib/tasks/types";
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
import { completionParentKey, indexCompletionParents, integrationBase, noCodeDelivery, laneHasPr, verifiedLanding, type CompletionParentIndex, type CompletionParent } from "@/lib/pipelines/taskFinish";
import type { Pipeline, TaskLanding } from "@/lib/pipelines/types";
import type { AutoMergePorts } from "./autoMerge";
import { patchPresent, readBatchLanding } from "./batchLanding";
import { recoveredSelection } from "@/lib/pipelines/completionRecovery";
import { verifiedReportDelivery, completeReportDelivery, type ReportDelivery } from "@/lib/pipelines/reportDelivery";
const SHA = /^[0-9a-f]{40}$/i;
const SAFE_REF = /^(?!-)(?!.*(?:\.\.|[\s~^:?*\[\\]))[\w./-]+$/;

/** Classify the entire recorded diff, then hash only regular delivered HTML.
 * Nothing executes from the writable checkout and Git never writes its index. */
export async function verifyReportDelivery(lane: Pipeline, now = Date.now, execute: typeof realExec = realExec): Promise<ReportDelivery | null> {
  if (lane.state !== "completed" || laneHasPr(lane) || !SHA.test(lane.baseRef ?? "") || !SHA.test(lane.lastPassedCommit)) return null;
  const env = { GIT_NO_REPLACE_OBJECTS: "1", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_OPTIONAL_LOCKS: "0" };
  const args = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false"];
  const deadline = performance.now() + 10000;
  const checked = async (command: string[], pinned = env) => {
    const remaining = Math.ceil(deadline - performance.now());
    if (remaining <= 0) throw new Error("report delivery deadline");
    const r = await execute("git", [...args, ...command], lane.repoDir, pinned, { timeoutMs: remaining });
    if (r.code !== 0) throw new Error("report delivery unavailable");
    return r.stdout;
  };
  try {
    const gitDir = (await checked(["rev-parse", "--absolute-git-dir"])).trim();
    const pinned = { ...env, GIT_DIR: gitDir, GIT_WORK_TREE: lane.repoDir };
    const changes = (await checked(["diff", "--name-only", "-z", "--no-renames", "--no-ext-diff", "--no-textconv", lane.baseRef!, lane.lastPassedCommit, "--"], pinned)).split("\0").filter(Boolean);
    if (!changes.length || changes.length > 256 || changes.some(p => !p.startsWith("reports/") || p.split("/").some(s => s === ".." || s === "."))) return null;
    const delivered: ReportDelivery["delivered"] = [];
    const requiredFiles = changes.filter(p => /\/(?:report|index)\.html$/.test(p));
    for (const file of requiredFiles) {
      const absolute = path.join(lane.repoDir, file);
      if (!fs.existsSync(absolute) || fs.realpathSync(absolute) !== absolute || !fs.lstatSync(absolute).isFile()) continue;
      const entry = (await checked(["ls-tree", lane.lastPassedCommit, "--", file], pinned)).trim();
      const blob = /^100644 blob ([a-f0-9]{40})\t/.exec(entry)?.[1];
      if (blob && (await checked(["hash-object", "--no-filters", "--", file], pinned)).trim() === blob) delivered.push({ path: file, blob });
    }
    return { repository: lane.repoDir, base: lane.baseRef!, head: lane.lastPassedCommit, fence: continuationFence(lane), verifiedAt: new Date(now()).toISOString(), requiredFiles, delivered };
  } catch { return null; }
}
/** Only this observer creates evidence. All object-writing work lives in scratch. */
export async function verifyGitLanding(lane: Pipeline, lanes: readonly Pipeline[], hint?: string, now = Date.now, execute: typeof realExec = realExec, sharedDeadline?: number): Promise<TaskLanding | null> {
  const base = integrationBase(lane, lanes);
  if((lane.state !== "completed" && !(lane.state === "closed" && laneHasPr(lane))) || !SHA.test(lane.lastPassedCommit) || !base || !SAFE_REF.test(base) || hint !== undefined && !SHA.test(hint))
    return null;
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "task-landing-"));
  const deadline = sharedDeadline ?? now() + 60000;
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
/** One owner per store loader. Snapshots are immutable revision-validated rows;
 * replacing a snapshot retires removed rows and rechecks changed owners/targets.
 * Outstanding rows rotate with a bounded visit and network budget. */
const readinessReaders = new WeakMap<AutoMergePorts, MergeReadinessReader>();
type ObservationState = {
  snapshot?: readonly Pipeline[];
  rows: Map<string, { lane: Pipeline; base: string | null; successorId?: string; successor?: Pipeline }>;
  parents: CompletionParentIndex;
  byTask: Map<string, Pipeline[]>;
  outstanding: Map<string, Pipeline>;
  priority: Map<string, Pipeline>;
  cleanSelections: Map<string, Pipeline>;
  observations: Map<string, { key: string; at: number }>;
};
const observationStates = new WeakMap<AutoMergePorts["loadPipelines"], ObservationState>();
async function observationState(ports: AutoMergePorts, lanes: readonly Pipeline[], readTask: (id: string) => BoardTask | undefined): Promise<ObservationState> {
  let state = observationStates.get(ports.loadPipelines);
  if (!state) {
    state = { rows: new Map(), parents: new Map(), byTask: new Map(), outstanding: new Map(), priority: new Map(), cleanSelections: new Map(), observations: new Map() };
    observationStates.set(ports.loadPipelines, state);
  }
  if (state.snapshot === lanes) return state;
  const parents = new Map<string, CompletionParent[]>();
  const byId = new Map(lanes.map(l => [l.id, l]));
  const byTask = new Map<string, Pipeline[]>();
  let work = 0;
  for (const lane of lanes) {
    const key = completionParentKey(lane.repoDir, lane.branch);
    const owners = parents.get(key) ?? [];
    owners.push(lane); parents.set(key, owners);
    for (const id of lane.taskIds) { const linked = byTask.get(id) ?? []; linked.push(lane); byTask.set(id, linked); }
    if (++work % 64 === 0) await new Promise<void>(resolve => setImmediate(resolve));
  }
  const rows: ObservationState["rows"] = new Map();
  for (const lane of lanes) {
    const base = integrationBase(lane, parents);
    const old = state.rows.get(lane.id);
    const changed = old?.lane !== lane || old.base !== base || !!old.successorId && old.successor !== byId.get(old.successorId);
    const proof = changed ? lane.taskLanding : undefined;
    const successorId = changed ? proof?.continuation?.pipelineId : old?.successorId;
    rows.set(lane.id, { lane, base, successorId, successor: successorId ? byId.get(successorId) : undefined });
    if (changed) {
      if (proof?.continuation?.taskIds) state.cleanSelections.set(lane.id, lane);
      else state.cleanSelections.delete(lane.id);
      const valid = proof?.continuation?.taskIds ? proof.continuation.taskIds.every(id => { const task = readTask(id); return !!task && verifiedLanding(lane, parents, task, proof); }) : verifiedLanding(lane, parents, undefined, proof);
      const pendingReport = verifiedReportDelivery(lane) && !!lane.finishesTaskIds?.length && !!lane.reportDelivery!.requiredFiles.length && !completeReportDelivery(lane);
      if ((lane.state === "completed" || lane.state === "closed" && laneHasPr(lane)) && lane.taskIds.length && !valid
        && (pendingReport || !noCodeDelivery(lane, { prState: l => ports.pullRequestOf(l) ? "unknown" : null, publishedPrototype: ports.hasPublishedPrototype }))) {
        state.outstanding.set(lane.id, lane);
        const pr = ports.pullRequestOf(lane);
        if (lane.merge?.state === "merged" || pr && ports.cachedState?.(pr.repository, pr.number) === "merged") state.priority.set(lane.id, lane);
        else state.priority.delete(lane.id);
        state.observations.delete(lane.id);
      } else {
        state.outstanding.delete(lane.id); state.priority.delete(lane.id); state.observations.delete(lane.id);
      }
    }
    if (++work % 64 === 0) await new Promise<void>(resolve => setImmediate(resolve));
  }
  for (const id of state.rows.keys()) if (!rows.has(id)) {
    state.outstanding.delete(id); state.priority.delete(id); state.cleanSelections.delete(id); state.observations.delete(id);
  }
  state.rows = rows; state.parents = parents; state.byTask = byTask; state.snapshot = lanes;
  return state;
}
export async function observeTaskLandings(ports: AutoMergePorts, readTask: (id: string) => BoardTask | undefined = id => ports.readTaskForLanding?.(id)): Promise<void> {
  return withViewerOperation("tasks.verify-landing", async () => {
    const lanes = ports.loadPipelines();
    const state = await observationState(ports, lanes, readTask);
    const { observations } = state;
    // Task selection may change without a lane revision. Recheck a bounded,
    // rotating set of clean-publication dependencies through the indexed reader.
    for (let i = 0, count = Math.min(32, state.cleanSelections.size); i < count; i++) {
      const [id, original] = state.cleanSelections.entries().next().value!;
      state.cleanSelections.delete(id); state.cleanSelections.set(id, original);
      const link = original.taskLanding?.continuation;
      const next = link ? state.rows.get(link.pipelineId)?.lane : undefined;
      if (!next || link?.taskIds?.some(taskId => { const task = readTask(taskId); return !task || !selectedCleanDelivery(task, original, next); })) {
        if (!state.outstanding.has(id)) { state.outstanding.set(id, original); observations.delete(id); }
      }
    }
    const observationKey = (lane: Pipeline) => JSON.stringify([lane.repoDir, integrationBase(lane, state.parents), lane.lastPassedCommit, ports.pullRequestOf(lane)]);
    const due: Pipeline[] = [];
    // Reserve one slot for known merges, one for ordinary rotating work. Archives
    // share the same index; a cold process reconstructs priority from durable facts.
    let visits = 0;
    const select = (queue: Map<string, Pipeline>, limit: number) => {
      const count = Math.min(32, queue.size);
      for (let i = 0; i < count && due.length < limit && visits < 64; i++, visits++) {
        const [id, lane] = queue.entries().next().value!;
        queue.delete(id); queue.set(id, lane);
        const old = observations.get(id);
        if (!due.some(l => l.id === id) && (!old || old.key !== observationKey(lane) || ports.now() - old.at >= 30000)) due.push(lane);
      }
    };
    select(state.priority, 1);
    select(state.outstanding, 2);
    const shared = new Map<string, {
      receipt: TaskLanding | null;
      readiness?: MergeReadiness;
    }>();
    for(const lane of due) {
      const key = observationKey(lane);
      const observedFence = continuationFence(lane);
      const related = [...new Map(lane.taskIds.flatMap(id => state.byTask.get(id) ?? []).map(l => [l.id, l])).values()];
      observations.set(lane.id, { key, at: ports.now() });
      while(observations.size > 64)
        observations.delete(observations.keys().next().value!);
      let receipt: TaskLanding | null = null;
      if (!completeReportDelivery(lane)) {
        const report = await verifyReportDelivery(lane, ports.now);
        if (report) {
          const saved = await ports.mutate(lane.id, live => {
            if (continuationFence(live) !== observedFence || ports.pullRequestOf(live)) return false;
            live.reportDelivery = report;
            return true;
          });
          if (saved && (!report.requiredFiles.length || report.delivered.length === report.requiredFiles.length || !lane.finishesTaskIds?.length)) {
            state.outstanding.delete(lane.id); state.priority.delete(lane.id); observations.delete(lane.id);
          }
          continue;
        }
      }
      const base = integrationBase(lane, state.parents);
      const pr = ports.pullRequestOf(lane);
      let readiness: MergeReadiness | undefined;
      if(shared.has(key) && !shared.get(key)!.receipt?.continuation) {
        receipt = shared.get(key)!.receipt;
        readiness = shared.get(key)!.readiness;
      }
      else {
        const hints: string[] = [];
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
            if (view.state === "MERGED" && view.baseRefName === base && SHA.test(view.mergeCommit?.oid ?? "")) hints.push(view.mergeCommit.oid);
            if(view.state === "MERGED" && view.baseRefName === base && SHA.test(view.mergeCommit?.oid ?? "")
              && (view.headRefOid === lane.lastPassedCommit || lane.merge?.reviewedHead === lane.lastPassedCommit && lane.merge.chain.includes(view.headRefOid))) {
              receipt = { source: "pr", repository: lane.repoDir, head: lane.lastPassedCommit, baseBranch: base, baseTip: view.mergeCommit.oid, commit: view.mergeCommit.oid, verifiedAt: view.mergedAt && Number.isFinite(Date.parse(view.mergedAt)) ? view.mergedAt : new Date(ports.now()).toISOString(), method: "pr", prRepository: pipelineRepository(lane)!, prNumber: pr.number };
            }
          }
          catch { /* An unreadable result is not merge evidence. */ }
        }
        if (!receipt) receipt = await approvedContinuationLanding(lane, related, readTask, state.parents);
        if (!receipt && (!pr || hints.length)) {
          const candidates = related.filter(l => l.repoDir === lane.repoDir)
            .flatMap(l => l.taskLanding?.commit ?? l.merge?.mergeCommit ?? []);
          const deadline = ports.now() + 60000;
          for (const hint of [...new Set([...hints, ...candidates]), undefined]) {
            if (ports.now() >= deadline) break;
            receipt = await verifyGitLanding(lane, lanes, hint, ports.now, realExec, deadline);
            if (receipt) break;
          }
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
      const currentParents = indexCompletionParents(current);
      if(integrationBase(lane, currentParents) !== base)
        continue;
      const saved = await ports.mutate(lane.id, live => {
        if(receipt?.source === "pr" && !receipt.continuation && (!taskPullRequestMatches(live, ports.pullRequestOf(live)) || ports.pullRequestOf(live)?.repository !== pr?.repository || ports.pullRequestOf(live)?.number !== pr?.number)) return false;
        if (continuationFence(live) !== observedFence) return false;
        if (!continuationStillValid(receipt!, live, ports.loadPipelines(), readTask)) return false;
        if((live.state !== "completed" && live.state !== "closed") || live.repoDir !== lane.repoDir || live.lastPassedCommit !== lane.lastPassedCommit || integrationBase(live, ports.loadPipelines()) !== base)
          return false;
        live.taskLanding = receipt!;
        return true;
      });
      if (saved) { state.outstanding.delete(lane.id); state.priority.delete(lane.id); observations.delete(lane.id); }
    }
  });
}

/** A missing object cannot corroborate a reset. Exact recorded base edges can
 * bridge retained owner epochs; if Git has both objects it must agree. */
async function continuationAncestry(original: Pipeline, next: Pipeline, lanes: readonly Pipeline[], clean: boolean): Promise<boolean> {
  const from = clean ? original.baseRef : original.lastPassedCommit;
  const to = clean ? next.baseRef : next.lastPassedCommit;
  if (!SHA.test(from ?? "") || !SHA.test(to ?? "")) return false;
  const args = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false"];
  const env = { GIT_NO_REPLACE_OBJECTS: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  const options = { timeoutMs: 10000 };
  try {
    const dir = await realExec("git", [...args, "rev-parse", "--absolute-git-dir"], original.repoDir, env, options);
    if (dir.code === 0) {
      const pinned = { ...env, GIT_DIR: dir.stdout.trim(), GIT_WORK_TREE: original.repoDir };
      const objects = await realExec("git", [...args, "rev-list", "--no-walk", from!, to!], original.repoDir, pinned, options);
      if (objects.code === 0) return (await realExec("git", [...args, "merge-base", "--is-ancestor", from!, to!], original.repoDir, pinned, options)).code === 0;
    }
  } catch { /* Deleted repository: only recorded base continuity can substitute. */ }
  if (clean) return from === to;
  const heads = new Set([original.lastPassedCommit]);
  for (const owner of lanes.filter(l => sameDeliveryContinuation(original, l)).sort((a,b) => a.delivery!.epoch - b.delivery!.epoch)) {
    if (heads.has(owner.baseRef ?? "")) heads.add(owner.lastPassedCommit);
  }
  return heads.has(next.lastPassedCommit);
}

function continuationStillValid(proof: TaskLanding, original: Pipeline, lanes: readonly Pipeline[], readTask: (id: string) => BoardTask | undefined): boolean {
  const link = proof.continuation;
  if (!link) return true;
  const next = lanes.find(l => l.id === link.pipelineId);
  const candidates = continuationCandidates(original, lanes, indexCompletionParents(lanes), readTask);
  return candidates.length === 1 && candidates[0]!.id === link.pipelineId && !!next && link.original === continuationFence(original) && link.successor === continuationFence(next)
    && verifiedLanding(next, lanes) && next.taskLanding?.commit === proof.commit && continuationApproved(original, next, readTask)
    && (link.taskIds ? link.taskIds.every(id => { const task = readTask(id); return !!task && selectedCleanDelivery(task, original, next); }) : sameDeliveryContinuation(original, next));
}

async function approvedContinuationLanding(original: Pipeline, lanes: readonly Pipeline[], readTask: (id: string) => BoardTask | undefined, parents: CompletionParentIndex): Promise<TaskLanding | null> {
  const base = integrationBase(original, parents);
  if (!base) return null;
  const candidates = continuationCandidates(original, lanes, parents, readTask);
  if (candidates.length !== 1 || candidates[0]!.taskLanding?.continuation || !verifiedLanding(candidates[0]!, parents)) return null;
  const next = candidates[0]!, same = sameDeliveryContinuation(original, next);
  const proof: TaskLanding = { ...next.taskLanding!, repository: original.repoDir, head: original.lastPassedCommit,
    continuation: { pipelineId: next.id, original: continuationFence(original), successor: continuationFence(next), ...(!same ? { taskIds: [...original.taskIds] } : {}) } };
  // A clean publication may omit internal artifacts. Its task selection and
  // exact-head review certify that deliberate replacement, rather than replay.
  const explicitlyRecovered = original.taskIds.every(id => { const task = readTask(id); return !!task && recoveredSelection(task, original, next, continuationFence); });
  if (!explicitlyRecovered && !await continuationAncestry(original, next, lanes, !same)) return null;
  return proof;
}

function continuationCandidates(original: Pipeline, lanes: readonly Pipeline[], parents: CompletionParentIndex, readTask: (id: string) => BoardTask | undefined): Pipeline[] {
  const base = integrationBase(original, parents);
  return lanes.filter(next => next.id !== original.id && (next.state === "completed" || next.state === "closed" && !!next.taskLanding) && next.repoDir === original.repoDir && next.project === original.project
    && next.taskIds.some(id => original.taskIds.includes(id))
    && (sameDeliveryContinuation(original, next) || original.taskIds.every(id => { const task = readTask(id); return !!task && selectedCleanDelivery(task, original, next); }))
    && continuationApproved(original, next, readTask) && integrationBase(next, parents) === base);
}

function continuationApproved(original: Pipeline, next: Pipeline, readTask: (id: string) => BoardTask | undefined): boolean {
  return continuationReviewed(next) || original.taskIds.every(id => { const task = readTask(id); return !!task && recoveredSelection(task, original, next, continuationFence); });
}
