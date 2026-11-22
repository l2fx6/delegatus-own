import type { Pipeline } from "./types";
import type { BoardTask } from "@/lib/tasks/types";
import { deliveryPullRequestRepository } from "@/lib/forge/workLinks";
import { recoveredSelection } from "./completionRecovery";

/** Only structured, server-observed review outcomes certify the replacement head. */
export function continuationReviewed(lane: Pipeline): boolean {
  let covered = false;
  for (const stage of lane.stages ?? []) {
    if (stage.kind !== "review-loop" && stage.role?.roleId !== "reviewer" && stage.effectiveRole?.roleId !== "reviewer") continue;
    const latest = lane.runs.find(r => r.stageId === stage.id)?.attempts.filter(a => !a.historical).at(-1);
    if (!latest) continue;
    const cleanHead = (a: typeof latest) => a.report?.provenance.head === lane.lastPassedCommit
      && a.report.provenance.state !== "pending" && a.report.provenance.state !== "unknown"
      && a.report.provenance.uncommitted?.length === 0;
    if (latest.state === "passed" && cleanHead(latest)) { covered = true; continue; }
    const canContinueAfterFix = stage.next !== null || stage.onFail?.onExhausted === "stop-after-fix";
    const fix = canContinueAfterFix && latest.state === "failed" && latest.budgetSpent && stage.onFail && stage.onFail.onExhausted !== "park"
      ? lane.runs.find(r => r.stageId === stage.onFail!.to)?.attempts.filter(a => !a.historical).at(-1) : undefined;
    const fixedAtNamedCheckpoint = fix?.state === "passed" && fix.activatedBy?.edge === "fail" && fix.activatedBy.budgetSpent
      && fix.activatedBy.stageId === stage.id && fix.activatedBy.attempt === latest.n && cleanHead(fix);
    const acceptedStopAfterFix = stage.onFail?.onExhausted === "stop-after-fix" && fixedAtNamedCheckpoint
      && lane.reviewAcceptances?.some(acceptance => acceptance.stageId === stage.id && acceptance.attempt === latest.n
        && acceptance.fixStageId === stage.onFail!.to && acceptance.fixAttempt === fix!.n
        && acceptance.reviewedHead === (latest.reviewedHead ?? latest.reviewHeadSha ?? latest.report?.provenance.head ?? null)
        && acceptance.currentHead === lane.lastPassedCommit);
    if (fixedAtNamedCheckpoint && (stage.onFail?.onExhausted !== "stop-after-fix" || acceptedStopAfterFix)) { covered = true; continue; }
    return false;
  }
  return covered;
}

/** Bind both ends, including changes to approval, publication ownership and base provenance. */
export function continuationFence(lane: Pipeline): string {
  return JSON.stringify([lane.id, lane.state, lane.repoDir, lane.project, lane.branch, lane.baseBranch, lane.baseRef,
    lane.lastPassedCommit, lane.workLinks?.filter(l => l.kind === "pr").map(l => [l.repository, l.number]), lane.taskIds, lane.finishesTaskIds, lane.delivery?.target, lane.delivery?.ownerId,
    lane.delivery?.epoch, lane.delivery?.disposition,
    (lane.reviewAcceptances ?? []).map(a => [a.stageId, a.attempt, a.fixStageId, a.fixAttempt, a.reviewedHead, a.currentHead]),
    (lane.stages ?? []).map(s => [s.id, s.kind, s.next, s.role?.roleId, s.effectiveRole?.roleId, s.onFail]),
    (lane.runs ?? []).map(r => [r.stageId, r.attempts.map(a => [a.n, bool(a.historical), a.state, bool(a.budgetSpent), a.activatedBy ? [a.activatedBy.stageId, a.activatedBy.attempt, a.activatedBy.edge, bool(a.activatedBy.budgetSpent)] : null,
      a.reviewedHead, a.reviewHeadSha, a.expectedReviewHeadSha, a.outputBaseHead,
      a.report?.provenance.head, a.report?.provenance.state, a.report?.provenance.uncommitted])])]);
}

/** SQLite json_extract exposes stored JSON booleans as 0/1 in indexed reads. */
function bool(value: unknown): boolean | null {
  if (value === true || value === 1) return true;
  if (value === false || value === 0) return false;
  return null;
}

export function sameDeliveryContinuation(original: Pipeline, successor: Pipeline): boolean {
  const a = original.delivery, b = successor.delivery;
  const repo = deliveryPullRequestRepository(a?.target), nextRepo = deliveryPullRequestRepository(b?.target);
  const linked = [...new Set((original.workLinks ?? []).filter(l => l.kind === "pr" && l.repository.toLowerCase() === repo?.toLowerCase()).map(l => l.number))];
  const pr = a?.target.pr ?? (linked.length === 1 ? linked[0] : undefined);
  return !!a && !!b && !!repo && repo.toLowerCase() === nextRepo?.toLowerCase()
    && a.disposition === "owner" && b.disposition === "owner" && a.ownerId === original.id && b.ownerId === successor.id
    && Number.isSafeInteger(a.epoch) && b.epoch > a.epoch
    && a.target.repository === b.target.repository && (a.target.branch === b.target.branch || !a.target.pr && linked.length === 1)
    && !!pr && pr === b.target.pr;
}

/** The task's attributed delivery selection is an identity, never its summary prose. */
export function selectedCleanDelivery(task: BoardTask, original: Pipeline, successor: Pipeline): boolean {
  const author = task.summary?.author;
  const repository = deliveryPullRequestRepository(successor.delivery?.target);
  const pr = successor.delivery?.target.pr;
  const explicitlyLinked = !!repository && Number.isSafeInteger(pr) && task.workLinks?.some(link => link.kind === "pr"
    && link.repository.toLowerCase() === repository.toLowerCase() && link.number === pr
    && (link.addedBy === "operator" || (link.addedBy === "agent" && link.approvedBySeat?.project === task.project
      && typeof link.approvedBySeat.conversationId === "string" && link.approvedBySeat.conversationId.length > 0)));
  if (!original.taskIds.includes(task.id) || !successor.taskIds.includes(task.id) || !explicitlyLinked) return false;
  if (original.repoDir === successor.repoDir && original.project === successor.project && task.project === original.project
    && recoveredSelection(task, original, successor, continuationFence)) return true;
  return !original.runs.some(r => r.attempts.some(a => !!a.report?.provenance.pullRequest))
    && !original.delivery?.target.pr && !original.merge?.prNumber && !original.workLinks?.some(l => l.kind === "pr")
    && original.finishesTaskIds?.includes(task.id) === true && successor.finishesTaskIds?.includes(task.id) === true
    && author?.kind === "stage" && author.pipelineId === successor.id
    && successor.runs.some(r => r.stageId === author.stageId && r.attempts.some(a => a.n === author.attempt && !a.historical && a.state === "passed"
      && a.report?.provenance.head === successor.lastPassedCommit))
    && Date.parse(successor.createdAt) >= Date.parse(original.closedAt ?? "")
    && successor.taskFinishes?.some(f => f.taskId === task.id) === true;
}
