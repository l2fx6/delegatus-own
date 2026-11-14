import { afterEach } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { expect, test, harness, create, tickPipelines, patchPipeline, loadPipelines, savePipelines,
  makeStructuredAttempt, pinStageHead, cutByRestart, IDLE_TURN_QUIET_MS } from "./engine.fixture";
import { agentMemoryScopes, agentMemoryCapForPlan } from "@/lib/runtime/agentMemorySettings";
import { planAgentMemory, invalidateAgentScopeProbe } from "@/lib/runtime/agentMemory";
import type { AgentMemoryCap } from "@/lib/runtime/agentMemoryConfig";
import { setProjectAgentMemoryMax } from "@/lib/projects/settings";
import { saveRoleOverrides } from "@/lib/roles/store";
import { stageDigest } from "./stageDigest";

const GIB = 2 ** 30;
const stages = [
  { id: "build", kind: "run", role: { roleId: "builder" }, engine: "codex", access: "read-write", prompt: "Build", next: "verify" },
  { id: "verify", kind: "run", role: { roleId: "builder" }, engine: "codex", access: "read-write", prompt: "Verify", next: null,
    onFail: { to: "build", maxRounds: 1 } },
] as const;
const memoryEnv = { DELEGATUS_AGENT_MEMORY: "watchdog", DELEGATUS_AGENT_MEMORY_RESERVE: "4G" };
afterEach(() => {
  invalidateAgentScopeProbe();
  setProjectAgentMemoryMax("viewer", null);
  saveRoleOverrides({});
});
const launchPaths = ["retry-stage", "host-lost", "engine-stop", "oom", "fail-edge", "restart", "account-replacement"] as const;
type LaunchPath = typeof launchPaths[number];

function memoryHarness() {
  const h = harness();
  const caps: AgentMemoryCap[] = [];
  const spawn = h.ports.spawnAgent;
  h.ports.spawnAgent = async (input, reserve) => {
    // The actual stage-to-host profile feeds the production scoped planner.
    // Watchdog planning has no process attachment, scope mutation or signals.
    const cap = agentMemoryCapForPlan(planAgentMemory({ engine: input.role.engine,
      sessionKey: input.clientAttemptId, liveAgents: 10,
      memoryScopes: agentMemoryScopes({ cwd: input.cwd, project: input.project,
        role: input.role.roleId, profile: input.runtimeProfile }),
    }, memoryEnv, { totalBytes: 16 * GIB, probe: () => null, runner: () => { throw new Error("no systemd calls allowed"); } }));
    caps.push(cap);
    return { ...await spawn(input, reserve), memoryCap: cap };
  };
  return { h, caps };
}

async function replace(h: ReturnType<typeof harness>, launchPath: LaunchPath) {
  const lane = loadPipelines()[0]!;
  const first = lane.runs[0]!.attempts[0]!;
  if (launchPath === "retry-stage") {
    await tickPipelines([h.finish(first.agentPath!, "needs_decision")], h.ports);
    expect((await patchPipeline(lane.id, { action: "retry-stage" }, h.ports)).error).toBeUndefined();
  } else if (launchPath === "fail-edge") {
    await tickPipelines([h.finish(first.agentPath!, "pass")], h.ports);
    await tickPipelines([], h.ports);
    await tickPipelines([h.finish("/codex/stage-2.jsonl", "fail")], h.ports);
  } else if (launchPath === "oom") {
    h.setConversationActive(false);
    const at = h.ports.now();
    h.ports.conversationHostUnavailableSince = async () => at;
    h.ports.conversationOutOfMemory = async () => ({ at, limitBytes: first.memoryCap!.limitBytes!, limit: "agent", fatal: true, process: null });
    h.ports.memoryHeadroom = () => ({ availableBytes: 12 * GIB, requiredBytes: 12 * GIB });
    await tickPipelines([], h.ports);
    h.advanceWallClock(60_001);
    h.setConversationActive(true);
  } else if (launchPath === "account-replacement") {
    h.ports.accountExhausted = (_engine, accountId) => accountId === first.accountId;
    h.ports.resolveProjectSpawn = (engine, request) => ({ kind: "available", account: {
      engine, accountId: "account-b", kind: "managed", home: process.env.LLV_STATE_DIR!,
      transcriptRoot: process.env.LLV_STATE_DIR!, env: { NODE_ENV: "test" },
    } });
    await tickPipelines([], h.ports);
  } else {
    h.ports.restartRecoveryBootId = () => launchPath === "restart" ? "boot-after-restart" : "same-boot";
    h.ports.restartRecoveryBootStartedAt = () => Date.parse(first.startedAt!) - 60_000;
    if (launchPath === "restart") {
      h.advanceWallClock(60_000);
      cutByRestart(h, h.ports, first, h.ports.now(), "Work interrupted");
      h.setConversationActive(false);
      h.ports.conversationTurnInterrupted = async () => "dead";
    } else {
      h.durableTurns.set(first.agentPath!, { turn: "busy", message: null, lastRecordAt: Date.parse(first.startedAt!) + 1 });
      h.advanceWallClock(IDLE_TURN_QUIET_MS);
      h.ports.conversationTurnInterrupted = async () => launchPath === "host-lost" ? "dead" : "idle";
      if (launchPath === "engine-stop") h.setStageHost(first.conversationId!, { outcome: "stopped" });
    }
    await tickPipelines([], h.ports);
  }
  await tickPipelines([], h.ports);
  await tickPipelines([], h.ports);
}

const cases = [
  { name: "raised", initial: undefined, requested: 8 * GIB, limit: 8 * GIB, source: "stage", clamped: false },
  { name: "clamped", initial: undefined, requested: 16 * GIB, limit: 12 * GIB, source: "stage", clamped: true },
  { name: "cleared", initial: 6 * GIB, requested: null, limit: 4 * GIB, source: "automatic", clamped: false },
  { name: "default", initial: undefined, requested: undefined, limit: 4 * GIB, source: "automatic", clamped: false },
] as const;

test.each(launchPaths.flatMap(launchPath => cases.map(config => ({ launchPath, ...config }))))(
  "$launchPath records the $name cap", async ({ launchPath, initial, requested, limit, source, clamped }) => {
    const { h, caps } = memoryHarness();
    await create(h.ports, [{ ...stages[0], agentMemoryMaxBytes: initial }, stages[1]] as never);
    await tickPipelines([], h.ports);
    await tickPipelines([], h.ports);
    if (launchPath !== "retry-stage") makeStructuredAttempt();
    pinStageHead(h);
    const lane = loadPipelines()[0]!;
    const first = lane.runs[0]!.attempts[0]!;
    expect(caps[0]).toMatchObject({ requestedBytes: initial ?? null, limitBytes: initial ?? 4 * GIB });
    const bound = structuredClone(first.definition);
    if (requested !== undefined) {
      const edited = await patchPipeline(lane.id, { action: "override-stage", stageId: "build", agentMemoryMaxBytes: requested }, h.ports);
      expect(edited.error).toBeUndefined();
      expect(loadPipelines()[0]!.stages[0]!.agentMemoryMaxBytes).toBe(requested);
    }
    expect(loadPipelines()[0]!.runs[0]!.attempts[0]!.definition).toEqual(bound);

    await replace(h, launchPath);
    const current = loadPipelines()[0]!;
    const second = current.runs[0]!.attempts[1]!;
    expect(second?.state).toBe("running");
    if (launchPath === "account-replacement") expect(second.accountId).toBe("account-b");
    console.log(JSON.stringify({ launchPath, ...second.memoryCap }));
    expect(second.memoryCap).toMatchObject({ requestedBytes: requested ?? null, limitBytes: limit, source, clamped, enforced: true });
    expect(second.definition?.agentMemoryMaxBytes).toBe(requested);
    const digestStage = launchPath === "account-replacement"
      ? { ...current.stages[0]!, account: second.definition?.account }
      : current.stages[0]!;
    expect(second.definition?.stageDigest).toBe(stageDigest(digestStage));
    expect(current.runs[0]!.attempts[0]!.definition).toEqual(bound);
  });

test.each(["project", "role"] as const)("clearing a replacement's cap inherits the current %s setting", async source => {
  const { h } = memoryHarness();
  await create(h.ports, [{ ...stages[0], agentMemoryMaxBytes: 8 * GIB }, stages[1]] as never);
  await tickPipelines([], h.ports);
  await tickPipelines([], h.ports);
  makeStructuredAttempt();
  pinStageHead(h);
  const lane = loadPipelines()[0]!;
  expect(setProjectAgentMemoryMax(lane.project, 5 * GIB)).toBe(true);
  if (source === "role") saveRoleOverrides({ builder: { config: { agentMemoryMaxBytes: 6 * GIB } } });
  expect((await patchPipeline(lane.id, { action: "override-stage", stageId: "build", agentMemoryMaxBytes: null }, h.ports)).error).toBeUndefined();
  await replace(h, "host-lost");
  expect(loadPipelines()[0]!.runs[0]!.attempts[1]!.memoryCap).toMatchObject({ source,
    requestedBytes: (source === "role" ? 6 : 5) * GIB, limitBytes: (source === "role" ? 6 : 5) * GIB });
});

test("replacement refreshes only resources while keeping the interrupted work definition and relay", async () => {
  const { h } = memoryHarness();
  await create(h.ports, stages as never);
  await tickPipelines([], h.ports);
  await tickPipelines([], h.ports);
  makeStructuredAttempt();
  pinStageHead(h);
  const lane = loadPipelines()[0]!;
  const first = lane.runs[0]!.attempts[0]!;
  const original = structuredClone(first.definition!);
  expect((await patchPipeline(lane.id, { action: "override-stage", stageId: "build", agentMemoryMaxBytes: 8 * GIB, prompt: "Different work" }, h.ports)).error).toBeUndefined();
  await replace(h, "host-lost");
  const current = loadPipelines()[0]!;
  const second = current.runs[0]!.attempts[1]!;
  expect(second.definition).toEqual({ ...original, agentMemoryMaxBytes: 8 * GIB,
    boundAt: second.definition!.boundAt,
    stageDigest: stageDigest({ ...current.stages[0]!, prompt: original.prompt }) });
  expect(Date.parse(second.definition!.boundAt)).toBeGreaterThan(Date.parse(original.boundAt));
  expect(second.input).toBe(first.input);
  expect(second.activatedBy).toEqual(first.activatedBy);
  expect(second.effectiveRole).toEqual(first.effectiveRole);
});

test("a legacy interrupted attempt without a bound definition binds the stage cap normally", async () => {
  const { h } = memoryHarness();
  await create(h.ports, [{ ...stages[0], agentMemoryMaxBytes: 8 * GIB }, stages[1]] as never);
  await tickPipelines([], h.ports);
  await tickPipelines([], h.ports);
  makeStructuredAttempt();
  pinStageHead(h);
  const lane = loadPipelines()[0]!;
  delete lane.runs[0]!.attempts[0]!.definition;
  savePipelines([lane]);
  await replace(h, "host-lost");
  expect(loadPipelines()[0]!.runs[0]!.attempts[1]!.memoryCap).toMatchObject({ requestedBytes: 8 * GIB, limitBytes: 8 * GIB, source: "stage" });
});

// Re-enter the real controller module in another process with the saved state.
// The worker never creates a host; only the ports that touch an engine are fake.
test.skipIf(!process.env.LLV_MEMORY_RESTART_WORKER)("memory cap restart worker", async () => {
  const previousState = process.env.LLV_STATE_DIR!;
  const { h } = memoryHarness();
  try {
    process.env.LLV_STATE_DIR = process.env.LLV_MEMORY_RESTART_STATE!;
    h.advanceWallClock(120_000);
    pinStageHead(h);
    // Give this process's fake launches identities distinct from the old host.
    const spawn = h.ports.spawnAgent;
    h.ports.spawnAgent = async (input, reserve) => {
      const result = await spawn(input, async value => reserve({ ...value,
        launchId: "launch-restarted", conversationId: "conversation_restarted" }));
      return { ...result, launchId: "launch-restarted", conversationId: "conversation_restarted", transcript: "/codex/restarted.jsonl" };
    };
    await replace(h, "restart");
    const attempt = loadPipelines()[0]!.runs[0]!.attempts[1]!;
    expect(attempt.state).toBe("running");
    expect(attempt.restartContext?.cause).toBe("restart");
    expect(attempt.memoryCap).toMatchObject({ requestedBytes: 8 * GIB, limitBytes: 8 * GIB, source: "stage" });
    fs.writeFileSync(process.env.LLV_MEMORY_RESTART_RESULT!, JSON.stringify(attempt));
  } finally { process.env.LLV_STATE_DIR = previousState; }
});

test("a new controller process recovers the persisted stage memory override", async () => {
  const { h } = memoryHarness();
  await create(h.ports, stages as never);
  await tickPipelines([], h.ports);
  await tickPipelines([], h.ports);
  makeStructuredAttempt();
  const lane = loadPipelines()[0]!;
  expect((await patchPipeline(lane.id, { action: "override-stage", stageId: "build", agentMemoryMaxBytes: 8 * GIB }, h.ports)).error).toBeUndefined();
  const resultFile = path.join(process.env.LLV_STATE_DIR!, "restart-result.json");
  const child = Bun.spawn([process.execPath, "test", "--timeout=60000", import.meta.filename, "-t", "^memory cap restart worker$"], {
    env: { ...process.env, LLV_MEMORY_RESTART_WORKER: "1", LLV_MEMORY_RESTART_STATE: process.env.LLV_STATE_DIR,
      LLV_MEMORY_RESTART_RESULT: resultFile }, stdout: "pipe", stderr: "pipe",
  });
  try {
    const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    expect({ stdout, stderr, exit }).toMatchObject({ exit: 0 });
    expect(JSON.parse(fs.readFileSync(resultFile, "utf8"))).toMatchObject({ n: 2,
      memoryCap: { requestedBytes: 8 * GIB, limitBytes: 8 * GIB, source: "stage" } });
  } finally {
    if (child.exitCode === null) child.kill();
    await child.exited;
  }
});
