import fs from "node:fs";
import { forgeCacheFile, forgeCacheView } from "./cache";
import { pipelineWorkLinks } from "./resolve";
import { lanePullRequestOf } from "@/fork/board/boardColumns";
import type { CompletionPorts } from "@/lib/pipelines/taskFinish";
import type { Pipeline } from "@/lib/pipelines/types";
import type { MergeReadiness } from "./mergeReadiness";
let readinessRevision = 0;
let generation: {
  forge: ReturnType<typeof forgeCacheView> | string;
  readiness: number;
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
export function taskCompletionGeneration(now = Date.now()): object {
  for(const [id, value] of observations)
    if(now - value.at >= 30000) {
      observations.delete(id);
      readinessRevision++;
    }
  // The shared file reader deliberately returns a fresh empty value for a missing
  // file. Absence is one generation, so cold pagination can still advance.
  const file = forgeCacheFile();
  const forge = fs.existsSync(file) ? forgeCacheView() : file;
  if(!generation || generation.forge !== forge || generation.readiness !== readinessRevision)
    generation = { forge, readiness: readinessRevision };
  return generation;
}
export function taskCompletionPorts(now = Date.now(), cache = forgeCacheView()): CompletionPorts {
  return {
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
