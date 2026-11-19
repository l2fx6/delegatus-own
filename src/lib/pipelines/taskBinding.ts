import { taskCompletion, type CompletionBasis, type MergeProgress, type CompletionParent, type CompletionWorker, completionBranch, type CompletionPorts } from "./taskFinish";
import type { RuntimeEngine as FlowEngine } from "@/lib/agent/runtimeConfig";
import { firstLineTitle } from "@/lib/tasks/helpers";
import type { BoardTask } from "@/lib/tasks/types";
import { BEARER_TOKEN, hardenedRedact } from "@/lib/view/compactText";

import { MAX_TASK_LENGTH } from "./limits";
import type { CreatePipelineRequest, Pipeline } from "./types";

type TaskPipelineRuntimeParams = {
  repoDir: string;
  engine: FlowEngine;
  model: string | null;
  effort: string | null;
};

export type TaskSpawnPipelineParams = TaskPipelineRuntimeParams & {
  launchId: string;
  conversationId: string;
  /** Conversation receiving the first assignment. */
  srcPath: string | null;
  /** Failed task launch explicitly replaced by this launch. */
  retryOfLaunchId?: string | null;
};

export type TaskPipelineSpawnParams = TaskSpawnPipelineParams | (TaskPipelineRuntimeParams & {
  srcPath: string;
  launchId?: never;
  conversationId?: never;
  retryOfLaunchId?: never;
});

export function isTaskSpawnPipelineParams(params: TaskPipelineSpawnParams): params is TaskSpawnPipelineParams {
  return typeof params.launchId === "string" && typeof params.conversationId === "string";
}

export type TaskPipelineReadModel = BoardTask & { pipelineIds: string[]; completionParents?: CompletionParent[]; completionWorkers?: CompletionWorker[]; column: "inbox" | "assigned" | "ready" | "done"; completionBasis: CompletionBasis; mergeProgress: MergeProgress | null };

export function projectTaskPipelineIds(
  tasks: readonly BoardTask[],
  pipelines: readonly Pipeline[],
  ports: CompletionPorts = {},
): TaskPipelineReadModel[] {
  if (!tasks.length) return [];
  const requested = new Set(tasks.map(task => task.id));
  const byTask = new Map<string, string[]>();
  const lanesByTask = new Map<string, Pipeline[]>();
  const byBranch = new Map<string, Pipeline[]>();
  for (const pipeline of pipelines) {
    const key = `${pipeline.repoDir}:${completionBranch(pipeline.branch)}`;
    byBranch.set(key, [...(byBranch.get(key) ?? []), pipeline]);
    for (const id of new Set(pipeline.taskIds)) {
      if (!requested.has(id)) continue;
      lanesByTask.set(id, [...(lanesByTask.get(id) ?? []), pipeline]);
      const linked = byTask.get(id);
      if (linked) linked.push(pipeline.id);
      else byTask.set(id, [pipeline.id]);
    }
  }
  return tasks.map(task => {
    const attached = lanesByTask.get(task.id) ?? [];
    const context = new Map(attached.map(lane => [lane.id, lane]));
    for (const lane of context.values()) for (const parent of byBranch.get(`${lane.repoDir}:${completionBranch(lane.baseBranch)}`) ?? []) if (!context.has(parent.id)) context.set(parent.id, parent);
    const completion = taskCompletion(task, [...context.values()], ports, ports.files ?? [], attached);
    const { status, column, completionBasis, mergeProgress } = completion;
    const parents = [...context.values()].filter(l => !attached.includes(l)).map(({id,repoDir,branch,baseBranch}) => ({id,repoDir,branch,baseBranch}));
    const workers: CompletionWorker[] = task.assignments.flatMap(assignment => {
      const role = ports.assignmentRole?.(assignment) ?? ports.files?.find(file => assignment.conversationId ? file.conversationId === assignment.conversationId : file.path === assignment.path)?.durableLineage?.role;
      return role ? [{conversationId:assignment.conversationId,path:assignment.path,role}] : [];
    });
    const row: TaskPipelineReadModel = { ...task, status, column, completionBasis, mergeProgress, ...(parents.length ? {completionParents: parents} : {}), ...(workers.length ? {completionWorkers: workers} : {}), pipelineIds: [...(byTask.get(task.id) ?? [])] };
    if (status !== "done") { delete row.doneAt; delete row.doneAdmissions; }
    if (completionBasis === "merged" && !row.doneAt) row.doneAt = (lanesByTask.get(task.id) ?? []).map(l => l.taskLanding?.verifiedAt).filter(Boolean).sort().at(-1);
    return row;
  });
}

/** Assignment-time decision. Persistence repeats it under the store lock. */
export function ensurePipelineForTask(
  task: BoardTask,
  pipelines: readonly Pipeline[],
  spawnParams: TaskPipelineSpawnParams,
): CreatePipelineRequest | null {
  const linked = pipelines.some((pipeline) =>
    pipeline.taskIds.includes(task.id) && pipeline.state !== "closed" && !pipeline.hiddenAt);
  if (linked) return null;

  return {
    task: firstLineTitle(task.text).slice(0, MAX_TASK_LENGTH),
    spec: task.text,
    taskIds: [task.id],
    repoDir: spawnParams.repoDir,
    ...(spawnParams.srcPath ? { src: spawnParams.srcPath } : {}),
    inputContext: {
      handoffDigest: hardenedRedact(
        [task.text, task.details].filter(Boolean).join("\n\n").replace(BEARER_TOKEN, "[redacted]"),
      ),
    },
    autoStart: false,
    stages: [{
      id: "run",
      kind: "run",
      role: { roleId: "builder" },
      engine: spawnParams.engine,
      model: spawnParams.model,
      effort: spawnParams.effort,
      access: "read-write",
      "prompt": "{{task}}",
      next: null,
    }],
  };
}
