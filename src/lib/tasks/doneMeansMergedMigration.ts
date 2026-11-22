import type { AutoMergePorts } from "@/lib/forge/autoMerge";
import { completionBranch, laneHasPr, taskCompletion } from "@/lib/pipelines/taskFinish";
import type { Pipeline } from "@/lib/pipelines/types";
import type { BoardTask } from "./types";
import { patchTask } from "./commands";
import { loadTaskIdsAfter, loadTaskMigration, loadTasksForList, mutateTasksFile } from "./store";

export const DONE_MEANS_MERGED = "done-means-merged-v2";
export const DONE_MEANS_MERGED_CURSOR = `${DONE_MEANS_MERGED}-cursor`;
export const COMPLETION_REPAIR_BATCH = 32;

/** One owner, bounded by the current snapshots. Reconcile references cooperatively;
 * unchanged records never rebuild memberships or enqueue historical owners. */
class SnapshotIndex<T extends { id: string }> {
  readonly rows = new Map<string, T>();
  private current?: readonly T[];
  private scan?: { input: readonly T[]; offset: number; seen: Set<string>; removals?: MapIterator<string> };
  step(input: readonly T[], changed: (before: T | undefined, after: T | undefined) => void): boolean {
    if (!this.scan && this.current === input) return true;
    const scan = this.scan ??= { input, offset: 0, seen: new Set() };
    let remaining = COMPLETION_REPAIR_BATCH;
    while (remaining && scan.offset < scan.input.length) {
      remaining--;
      const row = scan.input[scan.offset++]!;
      scan.seen.add(row.id);
      const before = this.rows.get(row.id);
      if (before !== row) { changed(before, row); this.rows.set(row.id, row); }
    }
    if (scan.offset === scan.input.length) {
      scan.removals ??= this.rows.keys();
      while (remaining--) {
        const next = scan.removals.next();
        if (next.done) { this.current = scan.input; this.scan = undefined; return this.current === input; }
        if (!scan.seen.has(next.value)) { changed(this.rows.get(next.value), undefined); this.rows.delete(next.value); }
      }
    }
    return false;
  }
}

const tasks = new SnapshotIndex<BoardTask>();
const lanes = new SnapshotIndex<Pipeline>();
const attached = new Map<string, Set<string>>();
const branches = new Map<string, Set<string>>();
const children = new Map<string, Set<string>>();
const dirty = new Set<string>();
let checkpoint: { cursor: string; complete: boolean } | undefined;
let bootstrapping = true;

const branchKey = (lane: Pipeline, branch = lane.branch) => JSON.stringify([lane.repoDir, completionBranch(branch)]);
function link(map: Map<string, Set<string>>, key: string, id: string, remove: boolean) {
  const ids = map.get(key) ?? new Set<string>();
  if (remove) ids.delete(id); else ids.add(id);
  if (ids.size) map.set(key, ids); else map.delete(key);
}
function affect(lane: Pipeline, seen = new Set<string>()) {
  if (seen.has(lane.id)) return;
  seen.add(lane.id);
  for (const id of lane.taskIds ?? []) dirty.add(id);
  for (const id of children.get(branchKey(lane)) ?? []) {
    const child = lanes.rows.get(id);
    if (child) affect(child, seen);
  }
}
function putLane(before: Pipeline | undefined, after: Pipeline | undefined) {
  for (const [row, remove] of [[before, true], [after, false]] as const) {
    if (!row) continue;
    if (!bootstrapping) affect(row);
    for (const id of row.taskIds ?? []) link(attached, id, row.id, remove);
    link(branches, branchKey(row), row.id, remove);
    link(children, branchKey(row, row.baseBranch), row.id, remove);
  }
}
function context(id: string) {
  const owned = [...(attached.get(id) ?? [])].flatMap(key => lanes.rows.get(key) ?? []);
  const all = new Map(owned.map(row => [row.id, row]));
  for (const row of all.values()) for (const key of branches.get(branchKey(row, row.baseBranch)) ?? []) {
    const parent = lanes.rows.get(key)!;
    if (!all.has(key)) all.set(key, parent);
  }
  return { owned, all: [...all.values()] };
}

/** Indexing and owner evaluation each have a 32-record allowance per cycle.
 * The durable initial cursor advances only after task-first receipt replay settles.
 * A restart rebuilds indexes cooperatively, then resumes beyond that cursor. Once
 * complete, only changed tasks, changed lanes and their branch dependents enqueue.
 * No lock or queue head survives a failed receipt write. */
export async function repairAutomaticDone(ports: AutoMergePorts): Promise<void> {
  checkpoint ??= (() => {
    return { cursor: loadTaskMigration(DONE_MEANS_MERGED_CURSOR) ?? "", complete: !!loadTaskMigration(DONE_MEANS_MERGED) };
  })();
  const laneRows = ports.loadPipelines(), taskRows = loadTasksForList();
  const lanesReady = lanes.step(laneRows, putLane);
  const tasksReady = tasks.step(taskRows, (before, after) => {
    if (after && (!bootstrapping || after.statusBy?.actor.kind === "agent" && after.statusBy.actor.role === "completion-correction")) dirty.add(after.id);
    if (before && !after) dirty.delete(before.id);
  });
  if (!lanesReady || !tasksReady) return;
  bootstrapping = false;
  const initial = checkpoint.complete ? [] : loadTaskIdsAfter(checkpoint.cursor, COMPLETION_REPAIR_BATCH);
  const batch = new Set(initial);
  for (const id of dirty) { if (batch.size >= COMPLETION_REPAIR_BATCH) break; batch.add(id); }
  if (!batch.size && checkpoint.complete) return;
  const completionPorts = { prState: (lane: Pipeline) => { const pr = ports.pullRequestOf(lane); return pr ? ports.cachedState?.(pr.repository, pr.number) ?? "unknown" : null; }, publishedPrototype: ports.hasPublishedPrototype };
  // Projection may show Ready immediately; durable correction must wait until
  // known PR obligations have a settled open/closed observation. Unknown and
  // already-merged PRs are verification work, never obsolete-completion proof.
  const settledCorrection = (task: BoardTask, all: Pipeline[], owned: Pipeline[]) => {
    const completion = taskCompletion(task, all, completionPorts, [], owned);
    return completion.corrected && !completion.implementationPending && completion.outstanding.every(lane => {
      const state = completionPorts.prState(lane);
      return lane.merge?.state !== "merged" && (!laneHasPr(lane) && !state || state === "open" || state === "closed");
    });
  };
  const candidates = new Set<string>();
  const replays = new Map<string, string>();
  for (const id of batch) {
    const task = tasks.rows.get(id);
    if (!task) continue;
    if (task.status !== "done" && task.statusBy?.actor.kind === "agent" && task.statusBy.actor.role === "completion-correction") replays.set(id, task.statusBy.at);
    else if (task.status === "done" && task.statusBy?.actor.kind !== "operator") {
      const { owned, all } = context(id);
      if (settledCorrection(task, all, owned)) candidates.add(id);
    }
  }
  // Task writes revalidate inside the lock against the exact indexed snapshot.
  // If a caller supplies a newer snapshot, catch up on the next cycle.
  if (ports.loadPipelines() !== laneRows) { for (const id of batch) dirty.add(id); return; }
  const corrected = candidates.size ? mutateTasksFile(state => {
    const positions = new Map(state.tasks.map((task, i) => [task.id, i]));
    const next = state.tasks.slice(), result = new Map<string, string>();
    for (const id of candidates) {
      const index = positions.get(id), task = index === undefined ? undefined : next[index];
      if (!task) continue;
      const { owned, all } = context(id);
      if (!settledCorrection(task, all, owned)) continue;
      const at = new Date(ports.now()).toISOString();
      const change = patchTask(next, id, { status: task.hold ? "blocked" : "assigned" }, at,
        { actor: "agent", statusActor: { kind: "agent", role: "completion-correction", conversationId: null } });
      if (change.ok) { next[index!] = change.task; result.set(id, at); }
    }
    return { state: result.size ? { ...state, tasks: next } : undefined, result };
  }) : new Map<string, string>();
  for (const [id, at] of corrected) replays.set(id, at);
  // Retain the batch on exceptions and false acknowledgements, including in this
  // process. On restart the unadvanced cursor and correction actor replay it.
  for (const id of batch) dirty.add(id);
  for (const [id, at] of replays) for (const laneId of attached.get(id) ?? []) {
    const lane = lanes.rows.get(laneId)!;
    if (!lane.taskFinishes?.some(f => f.taskId === id && f.outcome === "moved" && !f.reclassifiedAt)) continue;
    const changed = await ports.mutate(laneId, live => {
      const receipt = live.taskFinishes?.find(f => f.taskId === id && f.outcome === "moved" && !f.reclassifiedAt);
      if (!receipt) return true;
      receipt.reclassifiedAt = at;
      return true;
    });
    if (!changed) return;
  }
  const complete = checkpoint.complete || initial.length < COMPLETION_REPAIR_BATCH;
  const cursor = initial.at(-1) ?? checkpoint.cursor;
  if (cursor !== checkpoint.cursor || complete !== checkpoint.complete) {
    mutateTasksFile(state => ({ state: { ...state, migrations: { ...state.migrations, [DONE_MEANS_MERGED_CURSOR]: cursor,
      ...(complete ? { [DONE_MEANS_MERGED]: new Date(ports.now()).toISOString() } : {}) } }, result: undefined }));
    checkpoint = { cursor, complete };
  }
  for (const id of batch) dirty.delete(id);
  ports.log?.(`[task completion] visited ${batch.size}; corrected ${corrected.size}; initial ${complete ? "complete" : "pending"}; changed ${dirty.size}`);
}
