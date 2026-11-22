import { continuationFence, continuationReviewed, sameDeliveryContinuation, selectedCleanDelivery } from "./approvedContinuation";
import { deliveryPullRequestRepository } from "@/lib/forge/workLinks";
import { isMergeReason, MERGE_SETTLE_MS } from "@/lib/forge/mergeReasons";
import { currentPrototypeSummary, prototypeReviewSummary, prototypeWaitsOnOperator } from "@/lib/prototypeReview/model";
import { turnIsRunning } from "@/components/turnDuration";
import { fileAgentActivity } from "@/lib/lifecycle/agentActivity";
import type { BoardTask, TaskStatus } from "@/lib/tasks/types";
import type { FileEntry } from "@/lib/types";
import type { Pipeline, PipelineState } from "./types";
import { verifiedReportDelivery, completeReportDelivery, reportDeliveryReviewed } from "./reportDelivery";
import { recoveredSelection } from "./completionRecovery";

/*
 * A pipeline that finishes its task (#2187 §5), the rules both the finish
 * sweep (`src/lib/forge/autoMerge.ts`) and the board read. Pure, so the board
 * imports it without the sweep's `gh` runner.
 */

/** The states of another pipeline on the task that hold its move to Done
    (§5.3). A draft asks nothing yet; completed and closed have ended. */
export const TASK_FINISH_HOLDING_STATES: ReadonlySet<PipelineState> = new Set(["provisioning", "running", "paused", "needs_review", "needs_decision"]);

/** The other pipelines on a task that hold its move to Done, by id. */
export function openPipelinesOnTask(pipelines: readonly Pipeline[], taskId: string, except: string): string[] {
  return pipelines
    .filter((candidate) => candidate.id !== except && (candidate.taskIds ?? []).includes(taskId) && TASK_FINISH_HOLDING_STATES.has(candidate.state))
    .map((candidate) => candidate.id)
    .sort();
}

export function finishesTask(pipeline: Pipeline, taskId: string): boolean {
  return (pipeline.finishesTaskIds ?? []).includes(taskId) && (pipeline.taskIds ?? []).includes(taskId);
}

/** What the lane row says about the task it sits on (§6): it finished it, its
    finished move waits on `open` other pipelines, or it is marked to finish
    it. Null for a lane that does not finish this task. */
export type PipelineTaskFinishState =
  | { kind: "finished" }
  | { kind: "waits"; open: number }
  | { kind: "marked" };

export function pipelineTaskFinishState(pipeline: Pipeline, taskId: string): PipelineTaskFinishState | null {
  if ((pipeline.taskFinishes ?? []).some((finish) => finish.taskId === taskId && !finish.reclassifiedAt)) return { kind: "finished" };
  if (!finishesTask(pipeline, taskId)) return null;
  const wait = (pipeline.taskFinishWaits ?? []).find((entry) => entry.taskId === taskId);
  return wait && wait.open.length > 0 ? { kind: "waits", open: wait.open.length } : { kind: "marked" };
}

/** How many more pipelines a task's move to Done waits on, the most any of
    its finished marked lanes recorded (§5.3); 0 when nothing waits. */
export function taskFinishWaitCount(pipelines: readonly Pipeline[], taskId: string): number {
  let open = 0;
  for (const pipeline of pipelines) {
    const state = pipelineTaskFinishState(pipeline, taskId);
    if (state?.kind === "waits") open = Math.max(open, state.open);
  }
  return open;
}

const SHA = /^[0-9a-f]{40}$/i;
const ms = (stamp: string | null | undefined) => Date.parse(stamp ?? "");
export const laneEnd = (lane: Pipeline): number => Math.max(0, ...[lane.closedAt, ...(lane.runs ?? []).flatMap(run => run.attempts.map(a => a.completedAt))].map(ms).filter(Number.isFinite));
export const completionBranch = (name: string | undefined) => (name ?? "").replace(/^refs\/heads\//, "");

export type CompletionWorker = Pick<BoardTask["assignments"][number], "conversationId" | "path"> & { role: string };

export type CompletionParent = Pick<Pipeline, "id" | "repoDir" | "branch" | "baseBranch">;

export type CompletionParentIndex = ReadonlyMap<string, readonly CompletionParent[]>;
export const completionParentKey = (repo: string, branch: string | undefined) => JSON.stringify([repo, completionBranch(branch)]);
export function indexCompletionParents(lanes: readonly CompletionParent[]): CompletionParentIndex {
  const index = new Map<string, CompletionParent[]>();
  for (const lane of lanes) {
    const key = completionParentKey(lane.repoDir, lane.branch);
    const owners = index.get(key) ?? [];
    owners.push(lane); index.set(key, owners);
  }
  return index;
}

/** Follow recorded parent branches, never a guessed default branch. */
export function integrationBase(lane: CompletionParent, lanes: readonly CompletionParent[] | CompletionParentIndex): string | null {
  const index = Array.isArray(lanes) ? indexCompletionParents(lanes) : lanes as CompletionParentIndex;
  let current = lane;
  const seen = new Set<string>();
  while (!seen.has(current.id)) {
    seen.add(current.id);
    if (!current.baseBranch) return null;
    const parents = (index.get(completionParentKey(current.repoDir, current.baseBranch)) ?? []).filter(other => other.id !== current.id);
    if (!parents.length) return completionBranch(current.baseBranch) === completionBranch(current.branch) ? null : completionBranch(current.baseBranch);
    if (parents.length !== 1) return null;
    current = parents[0]!;
  }
  return null;
}

export function mergerLane(lane: Pipeline): boolean {
  return !!lane.refreshOf || (lane.stages ?? []).some(stage => stage.kind === "run" && stage.role?.roleId === "merger")
    || (lane.runs ?? []).some(run => run.attempts.some(a => a.effectiveRole?.roleId === "merger"));
}

/** These are the existing no-code exemptions; internal publication is not one. */
export function laneNeedsNoPr(lane: Pipeline, publishedPrototype = false): boolean {
  if (SHA.test(lane.baseRef ?? "") && lane.lastPassedCommit === lane.baseRef) return true;
  const attempts = (lane.runs ?? []).flatMap(run => run.attempts
    .filter(a => !a.historical && a.state !== "pending" && a.state !== "skipped")
    .map(a => ({ a, readOnly: (lane.stages ?? []).some(s => s.id === run.stageId && s.kind === "run") && a.effectiveRole?.access === "read-only" })));
  if (attempts.length && attempts.every(a => a.readOnly)) return true;
  const writers = attempts.filter(a => !a.readOnly);
  if (SHA.test(lane.baseRef ?? "") && attempts.some(({ a, readOnly }) => readOnly && a.state === "passed" && a.outputBaseHead === lane.baseRef
    && writers.every(({ a: writer }) => ms(writer.completedAt) < ms(a.completedAt)))) return true;
  return publishedPrototype;
}

/** A published prototype exempts only its terminal passed attempt at this head. */
export function lanePublishedPrototype(lane: Pipeline, rounds: BoardTask["prototypeReviews"]): boolean {
  return (lane.stages ?? []).filter(stage => stage.next === null).some(stage => {
    const attempt = (lane.runs ?? []).find(run => run.stageId === stage.id)?.attempts.filter(a => !a.historical).at(-1);
    return attempt?.state === "passed" && attempt.report?.provenance.head === lane.lastPassedCommit
      && !!rounds?.some(round => round.source.pipelineId === lane.id && round.source.stageId === stage.id && round.source.attempt === attempt.n);
  });
}

export function laneHasPr(lane: Pipeline): boolean {
  return !!lane.merge?.prNumber || !!lane.delivery?.target?.pr
    || !!lane.workLinks?.some(link => link.kind === "pr")
    || (lane.runs ?? []).some(run => run.attempts.some(a => !!a.report?.provenance.pullRequest));
}

/** Existing manual no-check readiness, shared by task and lane presentation. */
export function laneNoChecksReady(lane: Pick<Pipeline, "state" | "merge" | "dismissedAt">, now: number): boolean {
  const merge = lane.merge;
  if (lane.state !== "completed" || !merge) return false;
  if (merge.state === "blocked") return isMergeReason(merge.reason, "noChecks") && !(lane.dismissedAt && ms(lane.dismissedAt) >= ms(merge.blockedAt ?? merge.updatedAt));
  if (merge.state !== "waiting-checks" || !merge.lastChecks || merge.lastChecks.length || merge.reason !== null && merge.reason !== "waiting for checks to settle") return false;
  return Number.isFinite(ms(merge.headSeenAt)) && now - ms(merge.headSeenAt) >= MERGE_SETTLE_MS;
}

export interface CompletionPorts {
  prState?: (lane: Pipeline) => string | null | undefined;
  publishedPrototype?: (lane: Pipeline) => boolean;
  ready?: (lane: Pipeline) => boolean;
  now?: number;
  files?: readonly FileEntry[];
  assignmentRole?: (assignment: BoardTask["assignments"][number]) => string | null;
}

export function noCodeDelivery(lane: Pipeline, ports: CompletionPorts = {}): boolean {
  const approvedReport = verifiedReportDelivery(lane) && completeReportDelivery(lane) && reportDeliveryReviewed(lane);
  return !laneHasPr(lane) && !ports.prState?.(lane) && (approvedReport || laneNeedsNoPr(lane, ports.publishedPrototype?.(lane)));
}

/** Receipts survive deleted checkouts; a changed head or target invalidates them. */
export function verifiedLanding(lane: Pipeline, lanes: readonly CompletionParent[] | CompletionParentIndex = [lane], task?: BoardTask, proof = lane.taskLanding): boolean {
  if (!proof || !SHA.test(lane.lastPassedCommit) || proof.head !== lane.lastPassedCommit
    || proof.repository !== lane.repoDir || proof.baseBranch !== integrationBase(lane, lanes)
    || !SHA.test(proof.baseTip) || !SHA.test(proof.commit) || !Number.isFinite(ms(proof.verifiedAt))) return false;
  if (proof.source === "pr") {
    const intended = deliveryPullRequestRepository(lane.delivery?.target);
    if (!proof.prRepository || !proof.prNumber || intended && intended.toLowerCase() !== proof.prRepository.toLowerCase()) return false;
    if (lane.delivery?.target.pr && lane.delivery.target.pr !== proof.prNumber) return false;
    if (lane.merge?.prNumber && lane.merge.prNumber !== proof.prNumber) return false;
  }
  if (proof.continuation) {
    const all = Array.isArray(lanes) ? lanes : [...(lanes as CompletionParentIndex).values()].flat();
    const next = all.find(l => l.id === proof.continuation!.pipelineId) as Pipeline | undefined;
    if (!next || next.state !== "completed" && next.state !== "closed" || next.taskLanding?.continuation || !verifiedLanding(next, lanes)
      || proof.continuation.original !== continuationFence(lane) || proof.continuation.successor !== continuationFence(next)
      || next.taskLanding!.commit !== proof.commit || !continuationReviewed(next) && !(task && recoveredSelection(task, lane, next, continuationFence))) return false;
    if (proof.continuation.taskIds) {
      if (task && (!proof.continuation.taskIds.includes(task.id) || !selectedCleanDelivery(task, lane, next))) return false;
    } else {
      const competitors = (all as Pipeline[]).filter(other => other.id !== lane.id && (other.state === "completed" || other.state === "closed" && !!other.taskLanding)
        && other.repoDir === lane.repoDir && other.project === lane.project && other.taskIds?.some(id => lane.taskIds.includes(id))
        && sameDeliveryContinuation(lane, other) && continuationReviewed(other) && integrationBase(other, lanes) === proof.baseBranch);
      if (!sameDeliveryContinuation(lane, next) || competitors.length !== 1) return false;
    }
  }
  return true;
}

export type MergeProgress = { state: "waiting" | "ready" | "preparing" | "merging" | "checks" | "stopped" | "decision" | "paused" | "unverified"; reason: string | null; pipelineIds: string[] };
export type CompletionBasis = "merged" | "operator" | "no-code" | "legacy" | "unfinished";
export type TaskCompletion = { status: TaskStatus; column: "inbox" | "assigned" | "ready" | "done"; completionBasis: CompletionBasis; mergeProgress: MergeProgress | null; outstanding: Pipeline[]; implementationPending: boolean; corrected: boolean };

export function operatorDecisionAt(task: BoardTask): number {
  return Math.max(Number.isFinite(ms(task.operatorStatusAt)) ? ms(task.operatorStatusAt) : -Infinity,
    task.statusBy?.actor.kind === "operator" ? ms(task.statusBy.at) : -Infinity);
}

/** Narrow provenance test shared by immediate reads and cooperative repair. */
export function obsoleteAutomaticDone(task: BoardTask, outstanding: readonly Pipeline[]): boolean {
  if (task.machine || task.status !== "done" || task.statusBy?.actor.kind === "operator") return false;
  const done = ms(task.doneAt);
  if (!Number.isFinite(done)) return false;
  return outstanding.some(lane => (lane.taskFinishes ?? []).some(finish => finish.taskId === task.id && finish.outcome === "moved"
    && done >= laneEnd(lane) && done <= ms(finish.at) && operatorDecisionAt(task) < done
    && (!task.statusBy || ms(task.statusBy.at) <= ms(finish.at))
    && !task.assignments.some(a => a.state !== "failed" && ms(a.at) > ms(finish.at))));
}

/** Pure task-wide rule: one merged sibling cannot erase another delivery. */
export function taskCompletion(task: BoardTask, lanes: readonly Pipeline[], ports: CompletionPorts = {}, files: readonly FileEntry[] = ports.files ?? [], attachedLanes?: readonly Pipeline[]): TaskCompletion {
  if (task.machine) return { status: task.status, column: task.status === "done" ? "done" : task.status === "inbox" ? "inbox" : "assigned", completionBasis: task.status === "done" ? "legacy" : "unfinished", mergeProgress: null, outstanding: [], implementationPending: false, corrected: false };
  const attached = attachedLanes ?? lanes.filter(l => l.taskIds?.includes(task.id));
  const workerRoles = (task as BoardTask & { completionWorkers?: CompletionWorker[] }).completionWorkers ?? [];
  const assignmentRole = (assignment: BoardTask["assignments"][number]) => ports.assignmentRole?.(assignment)
    ?? workerRoles.find(worker => assignment.conversationId ? worker.conversationId === assignment.conversationId : worker.path === assignment.path)?.role;
  const prototypes = (lane: Pipeline) => ports.publishedPrototype?.(lane) ?? lanePublishedPrototype(lane, task.prototypeReviews);
  const p = { ...ports, publishedPrototype: prototypes };
  const context = [...new Map([...((task as BoardTask & { completionParents?: CompletionParent[] }).completionParents ?? []), ...lanes].map(l => [l.id,l])).values()];
  const contextIndex = indexCompletionParents(context);
  // A recorded landing establishes a closed lane's delivery obligation even
  // after its proof is invalidated. Only a currently valid proof discharges it.
  const deliveries = attached.filter(l => (l.state === "completed" || l.state === "closed" && (!!l.taskLanding || p.prState?.(l) === "merged" || l.merge?.state === "merged")) && !noCodeDelivery(l, p));
  const outstanding = deliveries.filter(l => !verifiedLanding(l, contextIndex, task)).sort((a,b) => laneEnd(b) - laneEnd(a) || a.id.localeCompare(b.id));
  const reportFinishes = attached.filter(l => l.state === "completed" && finishesTask(l, task.id) && verifiedReportDelivery(l));
  const latestReportEnd = Math.max(-Infinity, ...reportFinishes.map(laneEnd));
  const reportPending = reportFinishes.some(l => laneEnd(l) === latestReportEnd && (!completeReportDelivery(l) || !reportDeliveryReviewed(l)));
  const corrected = obsoleteAutomaticDone(task, outstanding);
  const manualDone = task.statusBy?.actor.kind === "operator" || operatorDecisionAt(task) >= ms(task.doneAt ?? task.updatedAt);
  const active = attached.filter(l => TASK_FINISH_HOLDING_STATES.has(l.state));
  const mergeIds = new Set(attached.filter(mergerLane).map(l => l.id));
  for (const lane of attached) if (lane.merge?.refresh?.pipelineId) mergeIds.add(lane.merge.refresh.pipelineId);
  const merges = active.filter(l => mergeIds.has(l.id));
  const activeImplementation = active.some(l => !mergeIds.has(l.id));
  const end = Math.max(0, ...attached.filter(l => l.state === "completed" || l.state === "closed").map(laneEnd));
  const recoveredAt = task.completionRecovery && attached.some(l => {
    const next = lanes.find(p => p.id === l.taskLanding?.continuation?.pipelineId);
    return !!next && l.taskLanding?.continuation?.taskIds?.includes(task.id)
      && recoveredSelection(task, l, next, continuationFence) && verifiedLanding(l, contextIndex, task);
  }) ? ms(task.completionRecovery.at) : -Infinity;
  const operatorAfter = operatorDecisionAt(task) > Math.max(end, recoveredAt);
  const finishedBeforeDecision = recoveredAt <= operatorDecisionAt(task) && attached.some(l => l.taskFinishes?.some(f => f.taskId === task.id && !f.reclassifiedAt && ms(f.at) <= operatorDecisionAt(task)));
  const resumedFiles = files.filter(file => task.assignments.some(a => a.conversationId && a.conversationId === file.conversationId || a.path === file.path)
    || attached.some(l => (l.runs ?? []).some(r => r.attempts.some(a => a.conversationId && a.conversationId === file.conversationId || a.agentPath === file.path))));
  const isMergeFile = (file: FileEntry) => task.assignments.some(a => (a.conversationId && a.conversationId === file.conversationId || a.path === file.path) && assignmentRole(a) === "merger") || file.durableLineage?.role === "merger" || attached.some(l => mergeIds.has(l.id) && (l.runs ?? []).some(r => r.attempts.some(a => !!a.conversationId && a.conversationId === file.conversationId || !!a.agentPath && a.agentPath === file.path)));
  const resumedImplementation = resumedFiles.some(file => file.proc === "running" && !isMergeFile(file)
    && (file.pendingPermission || file.pendingQuestion || file.waitingInput || (file.lastTurn?.startedAt ?? 0) > end));
  const mergeAssignment = (assignment: BoardTask["assignments"][number]) => attached.some(l => mergeIds.has(l.id) && (l.runs ?? []).some(r => r.attempts.some(a => a.conversationId && a.conversationId === assignment.conversationId || a.agentPath && a.agentPath === assignment.path)))
    || assignmentRole(assignment) === "merger" || files.some(f => f.durableLineage?.role === "merger" && (f.conversationId && f.conversationId === assignment.conversationId || f.path === assignment.path));
  const implementationPending = reportPending || activeImplementation || attached.length > 0 && (resumedImplementation || task.assignments.some(a => a.state !== "failed" && ms(a.at) > end && !mergeAssignment(a)));
  const knownAutomaticDone = task.status === "done" && !manualDone && (task.statusBy?.actor.kind === "agent"
    || attached.some(l => l.taskFinishes?.some(f => f.taskId === task.id && f.outcome === "moved"
      && ms(task.doneAt) >= laneEnd(l) && ms(task.doneAt) <= ms(f.at))));
  const resumed = knownAutomaticDone && (outstanding.length > 0 || implementationPending);
  const status = corrected || resumed ? (task.hold ? "blocked" : "assigned") : task.status;
  const base: TaskCompletion = { status, column: status === "done" ? "done" : status === "inbox" ? "inbox" : "assigned", completionBasis: "unfinished", mergeProgress: null, outstanding, implementationPending, corrected: corrected || resumed };
  if (status === "done") return { ...base, completionBasis: deliveries.length && !outstanding.length && (!manualDone || !implementationPending) ? "merged" : manualDone ? "operator" : attached.some(l => l.state === "completed" && noCodeDelivery(l,p)) ? "no-code" : "legacy" };
  const review = currentPrototypeSummary(task.prototypeReview ?? prototypeReviewSummary(task.prototypeReviews ?? []) ?? task.prototypeReviewReplica?.summary);
  const retiredForm = !!review?.waitingReviewId && task.completionRecovery?.retiredReviewIds?.includes(review.waitingReviewId)
    && recoveredAt >= ms(review.createdAt);
  const taskForm = prototypeWaitsOnOperator(review, task) && !retiredForm;
  const formSource = task.prototypeReviews?.find(round => round.id === task.prototypeReview?.waitingReviewId)?.source.pipelineId;
  const formIsMerge = formSource && attached.some(l => l.id === formSource && mergerLane(l));
  if (taskForm && !formIsMerge) return { ...base, status: attached.length && attached.every(l => l.state === "completed" || l.state === "closed") ? "inbox" : status, column: "assigned" };
  if (implementationPending) return base;
  if (!outstanding.length) {
    if (deliveries.length && !active.length && !task.hold && !operatorAfter && !finishedBeforeDecision) return { ...base, status: "done", column: "done", completionBasis: "merged" };
    if (!active.length && !task.hold && !operatorAfter && !finishedBeforeDecision && attached.some(l => l.state === "completed"
      && finishesTask(l, task.id) && noCodeDelivery(l, p) && verifiedReportDelivery(l)
      && reportDeliveryReviewed(l) && completeReportDelivery(l))) return { ...base, status: "done", column: "done", completionBasis: "no-code" };
    if (!active.length && attached.length && !task.hold && !operatorAfter && attached.every(l => l.state === "completed" || l.state === "closed" || l.state === "draft")) return { ...base, status: "inbox", column: "inbox" };
    return base;
  }

  if (activeImplementation || operatorAfter && !corrected || task.assignments.some(a => a.state !== "failed" && ms(a.at) > end && !mergeAssignment(a))) return base;
  const ownedFiles = resumedFiles;
  const working = (file: FileEntry) => file.proc !== "killed" && file.proc !== "done" && turnIsRunning(file, (ports.now ?? Date.now()) / 1000) && fileAgentActivity(file, ports.now ?? Date.now()).state !== "idle";
  const genericWork = ownedFiles.some(f => working(f) && !isMergeFile(f));
  if (genericWork) return base;
  const candidates: { state: MergeProgress["state"]; reason: string | null }[] = [];
  const add = (state: MergeProgress["state"], reason: string | null = null) => candidates.push({ state, reason });
  // Membership retains failed reservations. A later merger reservation owns the retry,
  // even before its transcript or first running attempt exists. Equal times retain
  // the refusal: there is no evidence that one superseded the other.
  const mergeAssignments = task.assignments.filter(mergeAssignment);
  const latestReservation = Math.max(-Infinity, ...mergeAssignments.map(a => ms(a.at)).filter(Number.isFinite));
  for (const assignment of mergeAssignments) if (assignment.state === "failed" && !(ms(assignment.at) < latestReservation)) add("stopped", assignment.error);
  if (formIsMerge || ownedFiles.some(f => isMergeFile(f) && (f.pendingPermission || f.pendingQuestion))) add("decision");
  for (const lane of merges) {
    const attempt = lane.runs.find(r => r.stageId === lane.cursor?.stageId)?.attempts.at(-1);
    const worker = files.find(f => !!attempt?.conversationId && f.conversationId === attempt.conversationId || !!attempt?.agentPath && f.path === attempt.agentPath);
    if (lane.state === "needs_decision" || lane.state === "needs_review") add("decision");
    else if (attempt?.state === "failed") add("stopped", attempt.error ?? null);
    else if (lane.state === "paused") add("paused");
    else if (attempt?.providerWait) add("waiting");
    else if (lane.state === "running" && attempt?.state === "running" && (!worker || working(worker))) add("merging");
    else add("waiting");
  }
  if (ownedFiles.some(f => isMergeFile(f) && working(f))) add("merging");
  for (const lane of outstanding) {
    const auto = lane.merge;
    if (auto?.effectUncertain) add("unverified");
    else if (auto?.state === "merging") add("merging");
    else if (auto?.state === "updating" || auto?.state === "refreshing" && merges.some(l => l.state === "running")) add("preparing");
    else if (laneNoChecksReady(lane, ports.now ?? Date.now())) add("ready");
    else if (auto?.state === "blocked" || ports.prState?.(lane) === "closed") add("stopped", auto?.reason ?? null);
    else if (auto?.state === "cancelled") add("paused");
    else if (ports.ready?.(lane)) add("ready");
    else if (auto && ["queued", "checking", "waiting-checks"].includes(auto.state)) add("checks");
    else if (auto?.state === "merged" || ports.prState?.(lane) === "merged") add("unverified");
    else add("waiting");
  }
  const priority: Record<MergeProgress["state"], number> = { decision: 0, stopped: 1, unverified: 2, preparing: 3, merging: 4, checks: 5, paused: 5, ready: 6, waiting: 7 };
  const progress = candidates.sort((a,b) => priority[a.state] - priority[b.state])[0]!;
  return { ...base, column: "ready", mergeProgress: { ...progress, pipelineIds: [...new Set([...outstanding.map(l=>l.id), ...merges.map(l=>l.id)])] } };

}

/** Fence only the server facts that can change completion, including parent targets. */
export function taskCompletionFence(taskId:string, lanes:readonly Pipeline[]):string {
  const linked = new Map(lanes.filter(l=>l.taskIds?.includes(taskId)).map(l=>[l.id,l]));
  for(const lane of linked.values()) for(const parent of lanes) if(parent.repoDir===lane.repoDir && completionBranch(parent.branch)===completionBranch(lane.baseBranch) && !linked.has(parent.id)) linked.set(parent.id,parent);
  return JSON.stringify([...linked.values()].sort((a,b)=>a.id.localeCompare(b.id)).map(l=>({
    id:l.id,state:l.state,head:l.lastPassedCommit,base:l.baseBranch,baseRef:l.baseRef,branch:l.branch,repo:l.repoDir,proof:l.taskLanding,report:l.reportDelivery,delivery:l.delivery?.target,merge:l.merge,finishes:l.taskFinishes,marks:l.finishesTaskIds,continuation:continuationFence(l),
    stages:(l.stages ?? []).map(s=>({id:s.id,kind:s.kind,role:s.role,next:s.next})),
    runs:(l.runs ?? []).map(r=>({stageId:r.stageId,attempts:r.attempts.map(a=>({state:a.state,access:a.effectiveRole?.access,role:a.effectiveRole?.roleId,historical:a.historical,completedAt:a.completedAt,outputBaseHead:a.outputBaseHead,provenance:a.report?.provenance}))})),
  })));
}
