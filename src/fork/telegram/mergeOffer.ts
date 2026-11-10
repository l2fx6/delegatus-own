import { mergeEligible } from "@/lib/forge/autoMerge";
import { lanePullRequest } from "@/lib/forge/resolve";
import type { CachedPullRequest } from "@/lib/forge/workLinks";
import type { Pipeline } from "@/lib/pipelines/types";

/** A lane that finished longer ago than this gets no new merge card; the board still offers Merge. */
export const MERGE_CARD_WINDOW_MS = 3 * 24 * 60 * 60_000;

export interface MergeOffer { repository: string; prNumber: number; head: string }
export type CachedPullRequestRead = (repository: string, number: number) => Pick<CachedPullRequest, "state" | "headRefOid"> | null;

/**
 * What a Merge button may name: a completed, reviewed, visible lane whose pull
 * request is open at the head the review passed, with no merge running or done.
 * A stopped merge (blocked or cancelled) is offered again; its retry is the
 * explicit manual action. Without a known head there is nothing to bind to.
 */
export function laneMergeOffer(lane: Pipeline, pullRequest: CachedPullRequestRead, now: number): MergeOffer | null {
  if (lane.state !== "completed" || lane.hiddenAt || !lane.lastPassedCommit) return null;
  const finished = Date.parse(lane.closedAt ?? "");
  if (Number.isFinite(finished) && now - finished > MERGE_CARD_WINDOW_MS) return null;
  const merge = lane.merge;
  if (merge && ((merge.state !== "blocked" && merge.state !== "cancelled") || merge.refresh?.pipelineId)) return null;
  if (!mergeEligible(lane)) return null;
  const identity = merge?.prNumber ? { repository: merge.repository, number: merge.prNumber } : lanePullRequest(lane);
  if (!identity) return null;
  const cached = pullRequest(identity.repository, identity.number);
  if (cached?.state !== "open" || cached.headRefOid !== lane.lastPassedCommit) return null;
  return { repository: identity.repository, prNumber: identity.number, head: lane.lastPassedCommit };
}
