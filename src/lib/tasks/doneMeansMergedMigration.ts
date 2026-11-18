import type { AutoMergePorts } from "@/lib/forge/autoMerge";
import { taskCompletion } from "@/lib/pipelines/taskFinish";
import type { Pipeline } from "@/lib/pipelines/types";
import type { BoardTask } from "./types";
import { patchTask } from "./commands";
import { loadTasksForList, mutateTasksFile } from "./store";

export const DONE_MEANS_MERGED = "done-means-merged-v1";

let lastInputs: { tasks: readonly BoardTask[]; lanes: readonly Pipeline[] } | undefined;
const taskIndexes = new WeakMap<readonly BoardTask[], Map<string, BoardTask>>();
function taskIndex(tasks: readonly BoardTask[]) {
  let index = taskIndexes.get(tasks);
  if (!index) { index = new Map(tasks.map(task => [task.id, task])); taskIndexes.set(tasks, index); }
  return index;
}

/** Task first, receipt second: interrupted receipt writes replay after restart.
 * Inspect receipt owners outside the lock; at most 32 corrections per cycle.
 * Unchanged/protected owners never acquire the task store's write lock. */
export async function repairAutomaticDone(ports: AutoMergePorts): Promise<void> {
  const lanes = ports.loadPipelines();
  const taskRows = loadTasksForList();
  if (lastInputs?.tasks === taskRows && lastInputs.lanes === lanes) return;
  const owners = new Map<string, string[]>();
  for (const lane of lanes) for (const finish of lane.taskFinishes ?? []) {
    if (finish.outcome !== "moved" || finish.reclassifiedAt) continue;
    const ids = owners.get(finish.taskId) ?? [];
    ids.push(lane.id); owners.set(finish.taskId, ids);
  }
  const byId = taskIndex(taskRows);
  const completionPorts = { prState: (lane: Pipeline) => ports.pullRequestOf(lane) ? "unknown" : null, publishedPrototype: ports.hasPublishedPrototype };
  const candidates: string[] = [];
  let skipped = 0, unverifiable = 0;
  const replays = new Map<string, string>();
  for (const id of owners.keys()) {
    const task = byId.get(id);
    if (!task) continue;
    if (task.status !== "done" && task.statusBy?.actor.kind === "agent" && task.statusBy.actor.role === "completion-correction") replays.set(id, task.statusBy.at);
    else if (taskCompletion(task, lanes, completionPorts).corrected) candidates.push(id);
    else if (task.status === "done") {
      skipped++;
      if (!task.statusBy && !task.operatorStatusAt) unverifiable++;
    }
  }
  if (!candidates.length && !replays.size) {
    lastInputs = { tasks: taskRows, lanes };
    return;
  }
  const selected = candidates.slice(0, 32);
  const result = mutateTasksFile(state => {
    const tasks = state.tasks.slice();
    const corrected = new Map<string, string>();
    const currentLanes = ports.loadPipelines();
    for (const id of selected) {
      const index = tasks.findIndex(task => task.id === id);
      const task = tasks[index];
      if (!task || !taskCompletion(task, currentLanes, completionPorts).corrected) continue;
      const at = new Date(ports.now()).toISOString();
      const changed = patchTask(tasks, id, { status: task.hold ? "blocked" : "assigned" }, at,
        { actor: "agent", statusActor: { kind: "agent", role: "completion-correction", conversationId: null } });
      if (!changed.ok) continue;
      tasks[index] = changed.task;
      corrected.set(id, at);
    }
    const receipts: { laneId: string; taskId: string; at: string }[] = [];
    for (const [id, at] of new Map([...replays, ...corrected])) {
      const current = tasks.find(task => task.id === id);
      if (current?.status === "done" || current?.statusBy?.actor.kind !== "agent" || current.statusBy.actor.role !== "completion-correction") continue;
      for (const laneId of owners.get(id) ?? []) receipts.push({ laneId, taskId: id, at });
    }
    const pending = candidates.length - corrected.size;
    const migrations = { ...state.migrations };
    if (!pending) migrations[DONE_MEANS_MERGED] ??= new Date(ports.now()).toISOString();
    return {
      state: corrected.size || !pending && !state.migrations?.[DONE_MEANS_MERGED] ? { ...state, tasks, migrations } : undefined,
      result: { receipts, corrected: corrected.size, pending },
    };
  });
  let receiptsSettled = true;
  for (const entry of result.receipts) {
    const changed = await ports.mutate(entry.laneId, live => {
      const receipt = live.taskFinishes?.find(f => f.taskId === entry.taskId && f.outcome === "moved" && !f.reclassifiedAt);
      if (!receipt) return false;
      receipt.reclassifiedAt = entry.at;
      return true;
    });
    if (!changed) receiptsSettled = false;
  }
  if (!result.pending && receiptsSettled) lastInputs = { tasks: taskRows, lanes };
  ports.log?.(`[task completion] corrected ${result.corrected}; pending ${result.pending}; protected ${skipped}; unverifiable ${unverifiable}`);
}
