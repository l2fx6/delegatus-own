import { expect, test, fs, os, path, harness, boardTask, createPipelineFromRequest, loadPipelines, savePipelines, loadTasks, saveTasks, tickPipelines, patchPipeline, realExec } from "./engine.fixture";
import { preparePipelineRepository } from "./initializeRepository";
import { projectInfoFromCwd } from "@/lib/scanner/describe";
import { admitReservedLaunch, productionLaunchMembershipPorts } from "@/lib/tasks/launchMembership";
import { ensureTaskMembership } from "@/lib/tasks/membership";
import { mutateTasks } from "@/lib/tasks/store";

test.each([
  { creatorTasks: "foreign", autoStart: true },
  { creatorTasks: "foreign", autoStart: false },
  { creatorTasks: "none", autoStart: true },
  { creatorTasks: "local", autoStart: true },
  { creatorTasks: "mixed", autoStart: true },
])("an empty-folder lane binds local work before dispatch: %s", async ({ creatorTasks, autoStart }) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pipeline-membership-"));
  const repo = path.join(root, "new-project");
  fs.mkdirSync(repo);
  const h = harness();
  savePipelines([]);
  const foreign = boardTask("creator-other-project", "other-project");
  foreign.assignments = [{ conversationId: "conversation_creator", path: "/codex/creator.jsonl", panePid: null,
    state: "linked", error: null, at: foreign.createdAt }];
  const hasForeign = creatorTasks === "foreign" || creatorTasks === "mixed";
  const hasLocal = creatorTasks === "local" || creatorTasks === "mixed";
  const expectedTask = hasLocal ? "local-inherited" : "local-placeholder";
  saveTasks(hasForeign ? [foreign] : []);
  h.ports.preflightRepo = preparePipelineRepository;
  h.ports.exec = realExec;
  h.ports.projectForCwd = cwd => projectInfoFromCwd(cwd)?.project ?? null;
  const spawn = h.ports.spawnAgent;
  let atDispatch: { taskIds: string[]; tasks: ReturnType<typeof loadTasks> } | undefined;
  h.ports.spawnAgent = async (input, reserved) => {
    // Exercise the production reservation prerequisite, then the controller's
    // onReserved checkpoint, without actuating a host process.
    admitReservedLaunch({ engine: input.role.engine, cwd: input.cwd,
      parentConversationId: input.creatorConversationId, parentArtifactPath: input.parentPath,
      clientAttemptId: input.clientAttemptId, launchProfile: { title: input.title },
      origin: { kind: "container", container: "pipeline", containerId: input.membership.containerId } },
    { launchId: "launch-1", conversationId: "conversation_stage_1" }, reason => { throw new Error(reason); }, {
      ...productionLaunchMembershipPorts,
      commit: membership => mutateTasks(tasks => {
        const result = ensureTaskMembership(tasks, membership, { now: () => foreign.createdAt, id: () => "local-placeholder" });
        return { tasks: result.ok ? result.tasks : undefined, result };
      }),
    });
    return spawn(input, async reservation => {
      await reserved(reservation);
      const lane = loadPipelines().find(item => item.id === input.membership.containerId)!;
      atDispatch = { taskIds: lane.taskIds, tasks: loadTasks() };
    });
  };
  try {
    const created = await createPipelineFromRequest({ task: "Build a new project", repoDir: repo, autoStart,
      stages: [{ id: "build", kind: "run", role: { roleId: "builder" }, prompt: "Build", next: null }] }, h.ports);
    expect(created.error).toBeUndefined();
    expect(created.repositoryInitialization?.project).toBe(created.pipeline?.project);
    expect(fs.existsSync(path.join(repo, ".git"))).toBe(true);
    expect(loadTasks().filter(task => task.project === created.pipeline!.project)).toEqual([]);
    if (hasLocal) saveTasks([...loadTasks(), { ...foreign, id: expectedTask, project: created.pipeline!.project }]);
    if (!autoStart) expect((await patchPipeline(created.pipeline!.id, { action: "start" }, h.ports)).error).toBeUndefined();
    await tickPipelines([], h.ports);
    await tickPipelines([], h.ports);
    expect(atDispatch, loadPipelines()[0]?.stateDetail ?? "no dispatch").toBeDefined();
    expect(atDispatch!.taskIds).toEqual([expectedTask]);
    const localTasks = atDispatch!.tasks.filter(task => task.project === created.pipeline!.project);
    expect(localTasks.map(task => task.id)).toEqual([expectedTask]);
    expect(localTasks[0]!.status).toBe("assigned");
    if (!hasLocal) expect(localTasks[0]!.text.split("\n")[0]).toBe(created.pipeline!.task);
    if (hasForeign) expect(atDispatch!.tasks.find(task => task.id === foreign.id)).toEqual(foreign);
    expect(loadPipelines()[0]).toMatchObject({ taskIds: [expectedTask], state: "running" });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
