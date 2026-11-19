import { agentRegistry, resolveConversationAlias } from "@/lib/agent/registry";
import { lastScannedFiles, persistedFileScanSnapshot } from "@/lib/scanner/scanCache";
import fs from "node:fs";
import { forgeCacheFile, forgeCacheView } from "./cache";
import { pipelineWorkLinks } from "./resolve";
import { lanePullRequestOf } from "@/fork/board/boardColumns";
import type { CompletionPorts } from "@/lib/pipelines/taskFinish";
import type { Pipeline } from "@/lib/pipelines/types";
import type { MergeReadiness } from "./mergeReadiness";
// A reservation already owns its role before a transcript/conversation exists.
// The immutable registry snapshot owns this lookup and releases it on revision.
const reservedRoles = new WeakMap<object, Map<string, string>>();
function reservationRoles(registry: ReturnType<ReturnType<typeof agentRegistry>["readOnlySnapshot"]>) {
  let roles = reservedRoles.get(registry);
  if (!roles) {
    roles = new Map();
    for (const receipt of Object.values(registry.receipts)) if (receipt.agentRole) roles.set(resolveConversationAlias(registry,receipt.conversationId),receipt.agentRole);
    reservedRoles.set(registry,roles);
  }
  return roles;
}
export function taskCompletionWorkerRole(key: string, registry = agentRegistry().readOnlySnapshot()): string | null {
  if (!key.startsWith("conversation_")) return null;
  const id = resolveConversationAlias(registry,key as `conversation_${string}`);
  return registry.conversations[id]?.agentRole ?? registry.lineageEdges[id]?.role ?? reservationRoles(registry).get(id) ?? null;
}
let readinessRevision = 0;
let generation: {
  forge: ReturnType<typeof forgeCacheView> | string;
  readiness: number;
  workers: readonly import("@/lib/types").FileEntry[] | undefined;
  registry: ReturnType<ReturnType<typeof agentRegistry>["readOnlySnapshot"]>;
} | undefined;
const observations = new Map<string, {
  head: string;
  repository: string;
  baseBranch: string;
  at: number;
  value: MergeReadiness;
}>();
/** One owner, a 30 second lifetime and at most 64 head-bound observations. */
export function rememberTaskReadiness(lane: Pipeline, value: MergeReadiness) {
  readinessRevision++;
  observations.delete(lane.id);
  observations.set(lane.id, { head: lane.lastPassedCommit, repository: lane.repoDir, baseBranch: lane.baseBranch, at: Date.parse(value.readAt), value });
  while(observations.size > 64)
    observations.delete(observations.keys().next().value!);
}
/** Invalidate derived read caches on forge changes, readiness writes or expiry. */
export function taskCompletionGeneration(now = Date.now()) {
  for(const [id, value] of observations)
    if(now - value.at >= 30000) {
      observations.delete(id);
      readinessRevision++;
    }
  // The shared file reader deliberately returns a fresh empty value for a missing
  // file. Absence is one generation, so cold pagination can still advance.
  const file = forgeCacheFile();
  const forge = fs.existsSync(file) ? forgeCacheView() : file;
  const workers = lastScannedFiles() ?? persistedFileScanSnapshot()?.files;
  const registry = agentRegistry().readOnlySnapshot();
  if(!generation || generation.workers !== workers || generation.registry !== registry || generation.forge !== forge || generation.readiness !== readinessRevision)
    generation = { forge, readiness: readinessRevision, workers, registry };
  return generation;
}
export function taskCompletionPorts(now = Date.now(), cache = forgeCacheView(), workers?: {
  registry: ReturnType<ReturnType<typeof agentRegistry>["readOnlySnapshot"]>;
  files: readonly import("@/lib/types").FileEntry[];
}): CompletionPorts {
  const registry = workers?.registry ?? agentRegistry().readOnlySnapshot();
  const files = workers?.files ?? lastScannedFiles() ?? persistedFileScanSnapshot()?.files ?? [];
  return {
    files,
    assignmentRole: assignment => taskCompletionWorkerRole(assignment.conversationId ?? "",registry),
    now, prState: lane => lanePullRequestOf(pipelineWorkLinks(lane, cache))?.state,
    ready: lane => {
      const observation = observations.get(lane.id);
      if(!observation)
        return false;
      if(observation.head !== lane.lastPassedCommit || observation.repository !== lane.repoDir || observation.baseBranch !== lane.baseBranch || now - observation.at >= 30000) {
        observations.delete(lane.id);
        return false;
      }
      const value = observation.value;
      const linked = lanePullRequestOf(pipelineWorkLinks(lane, cache));
      if(!linked || linked.number !== value.pr?.number || linked.url !== value.pr?.url)
        return false;
      return !value.error && value.reviewPassed && value.headInChain === true && value.pr?.state === "open" && !value.pr.isDraft
        && value.checks.length > 0 && value.checks.every(c => c.verdict === "green") && !["BLOCKED", "BEHIND"].includes(value.mergeStateStatus ?? "");
    }
  };
}
