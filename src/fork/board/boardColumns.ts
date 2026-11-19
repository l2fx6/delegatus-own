import { mergerLane, taskCompletion } from "@/lib/pipelines/taskFinish";
import type { PullRequestState, ResolvedWorkLinks, WorkLink } from "@/lib/forge/workLinks";
import type { TFunction } from "@/lib/i18n";
import type { Pipeline } from "@/lib/pipelines/types";
import { prototypeWaitsOnOperator } from "@/lib/prototypeReview/model";
import type { BoardTask, TaskStatus } from "@/lib/tasks/types";

/*
 * The desktop board's four columns (docs/design/board-columns.md §3). Stored
 * status stays as it is: Inbox and In Progress follow it, Done follows it plus
 * merged work (derived on read in finishedWork), and Ready To Merge is derived
 * from the newest completed lane and its PR. Pure: the model, the board and a
 * test read it without React.
 */

export type BoardColumnKey = "inbox" | "assigned" | "ready" | "done";

export const BOARD_COLUMNS: readonly BoardColumnKey[] = ["inbox", "assigned", "ready", "done"];

/** The columns a write can target; Ready is derived and takes no drop. */
export const WRITABLE_COLUMNS: readonly Exclude<BoardColumnKey, "ready">[] = ["inbox", "assigned", "done"];

/** One lane's pull request as the board's work links resolve it. */
export interface LanePullRequest {
  number: number;
  url: string;
  state: PullRequestState;
}

export type LanePullRequestLookup = (pipelineId: string) => LanePullRequest | null;

/** The lane's one PR: its delivery PR when the links name one, else the only PR they carry. */
export function lanePullRequestOf(resolved: ResolvedWorkLinks | null | undefined): WorkLink | null {
  const prs = resolved?.links.filter((link) => link.kind === "pr") ?? [];
  return prs.find((link) => link.via.includes("delivery-pr")) ?? (prs.length === 1 ? prs[0]! : null);
}

/** The column a written status lands in. A write never targets Ready. */
export function columnOfStatus(status: TaskStatus): Exclude<BoardColumnKey, "ready"> {
  if (status === "done") return "done";
  if (status === "inbox") return "inbox";
  return "assigned";
}

/** The status a drop or a menu choice on a writable column writes. */
export function statusOfColumn(column: Exclude<BoardColumnKey, "ready">): TaskStatus {
  return column;
}

/** Where the keyboard's previous/next column goes from `column`; null at an end. */
export function shiftTarget(column: BoardColumnKey, delta: -1 | 1): Exclude<BoardColumnKey, "ready"> | null {
  if (column === "ready") return delta < 0 ? "assigned" : "done";
  return WRITABLE_COLUMNS[WRITABLE_COLUMNS.indexOf(column) + delta] ?? null;
}

export function columnLabel(t: TFunction, column: BoardColumnKey): string {
  return t(`fork.board.column.${column}`);
}

export interface ReadySubject {
  /** The lane the review screen opens: the newest completed lane of the card. */
  pipelineId: string;
  /** Its PR, from the work links or the merge record; null for a blocked record that has none yet. */
  pr: LanePullRequest | null;
  /** Other completed lanes of the card that qualify too, newest first. */
  others: string[];
  mergeProgress?: import("@/lib/pipelines/taskFinish").MergeProgress;
}

/** What `readySubject` reads of a card. */
export interface ReadyInput {
  task: BoardTask | null;
  /** The derived status: overrides first, else `finished.taskStatus`. */
  status: TaskStatus;
  pipelines: readonly { pipeline: Pipeline }[];
  working: number;
  members?: readonly { file: import("@/lib/types").FileEntry }[];
  reasons: readonly { subject: string; key: string; file?: import("@/lib/types").FileEntry }[];
}

/** The newest outstanding delivery, including an internal lane without a PR. */
export function readySubject(card: ReadyInput, pullRequest?: LanePullRequestLookup): ReadySubject | null {
  const task = card.task;
  if (!task) return null;
  const projection = taskCompletion(task, card.pipelines.map(s => s.pipeline), { prState: lane => pullRequest?.(lane.id)?.state, ready: lane => { const progress=(task as Partial<import("@/lib/pipelines/taskBinding").TaskPipelineReadModel>).mergeProgress;return progress?.state === "ready" && progress.pipelineIds.includes(lane.id); } }, card.members?.map(m => m.file) ?? []);
  if (projection.column !== "ready" || !projection.mergeProgress) return null;
  if (card.working > 0 && !card.members?.length && !card.pipelines.some(s => mergerLane(s.pipeline))) return null;
  if (task.hold && !card.pipelines.some(s => mergerLane(s.pipeline)) && task.hold.kind !== "pr") return null;
  const subject = projection.outstanding[0]!;
  const knownMergeIds = new Set(projection.mergeProgress.pipelineIds);
  if (card.reasons.some(reason => {
    if (reason.subject === "pipeline") return ![...knownMergeIds].some(id => reason.key === `pipeline:${id}` || reason.key.startsWith(`pipeline:${id}:`));
    const file = reason.file;
    return !file || !(file.durableLineage?.role === "merger" || card.pipelines.some(({pipeline: lane}) => knownMergeIds.has(lane.id) && (mergerLane(lane) || lane.refreshOf) && lane.runs.some(run => run.attempts.some(a => !!a.conversationId && a.conversationId === file.conversationId || !!a.agentPath && a.agentPath === file.path))));
  })) return null;
  return { pipelineId: subject.id, pr: pullRequest?.(subject.id) ?? null, others: projection.outstanding.slice(1).map(l => l.id), mergeProgress: projection.mergeProgress };
}

export interface BoardPlacement {
  column: BoardColumnKey;
  ready: ReadySubject | null;
}

/** §3.2: the first rule that matches decides. */
export function boardColumnOf(card: ReadyInput & { drafts?: readonly string[] }, facts: { override?: TaskStatus; pullRequest?: LanePullRequestLookup } = {}): BoardPlacement {
  if (facts.override) return { column: columnOfStatus(facts.override), ready: null };
  if (!card.task) return { column: card.status === "assigned" ? "assigned" : "inbox", ready: null };
  const projection = taskCompletion(card.task, card.pipelines.map(s => s.pipeline), { prState: lane => facts.pullRequest?.(lane.id)?.state }, card.members?.map(m => m.file) ?? []);
  if (projection.column === "done") return { column: "done", ready: null };
  if (prototypeWaitsOnOperator(card.task.prototypeReview, card.task) && projection.column !== "ready") return { column:"assigned",ready:null };
  const ready = readySubject(card, facts.pullRequest);
  if (ready) return { column: "ready", ready };
  if (card.task.hold) return {column:"assigned",ready:null};
  return { column: card.status === "inbox" ? "inbox" : "assigned", ready: null };
}
