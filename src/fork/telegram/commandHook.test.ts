import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { EMPTY_DENY_LIST } from "@/lib/bridge/publicSafe";
import { contextRequest } from "@/lib/externalRelay/request.fixture";
import { requestSchema } from "@/lib/externalRelay/protocol";
import { updateRelayStore, type PairedRelay, type RelayTargetSettings } from "@/lib/externalRelay/store";
import { persistProjectAliases } from "@/lib/projects/aliases";
import { resetProjectSettingsForTests, setReportTelegram } from "@/lib/projects/settings";
import { answerRelayCommand, commandDestinations, commandBoard, productionCommandRuntime, type CommandRuntime } from "./commandHook";

const root = await fs.mkdtemp(path.join(os.tmpdir(), "telegram-command-tests-"));
const previousState = process.env.LLV_STATE_DIR;
const previousSwitch = process.env.LLV_TELEGRAM_COMMANDS;
let caseRoot: string;
beforeEach(async () => {
  caseRoot = await fs.mkdtemp(path.join(root, "case-")); process.env.LLV_STATE_DIR = path.join(caseRoot, "state");
  delete process.env.LLV_TELEGRAM_COMMANDS; resetProjectSettingsForTests();
});
afterEach(() => { resetProjectSettingsForTests(); });
afterAll(async () => {
  if (previousState === undefined) delete process.env.LLV_STATE_DIR; else process.env.LLV_STATE_DIR = previousState;
  if (previousSwitch === undefined) delete process.env.LLV_TELEGRAM_COMMANDS; else process.env.LLV_TELEGRAM_COMMANDS = previousSwitch;
  await fs.rm(root, { recursive: true, force: true });
});

test("production destinations reuse report topic names, aliases, chat custody and log-only refusal", () => {
  const project = "repo-" + "a".repeat(32);
  persistProjectAliases([{ source: "fixture-layout", target: project, displayName: "Delegatus-own" }]);
  setReportTelegram(project, { chat: "fixture-reports", name: "Reports" }, "operator", "2026-11-07T12:00:00Z");
  const rows = commandDestinations(chat => chat === "fixture-reports" ? "-1000000000101" : null);
  expect(rows).toEqual([{ project, projectName: "Delegatus-own", chat: "-1000000000101", topicId: 2 }]);
  expect(commandDestinations(() => null)).toEqual([]);
  setReportTelegram(project, null, "operator", "2026-11-07T12:00:00Z");
  expect(commandDestinations(() => "-1000000000101")).toEqual([]);
});

const target: RelayTargetSettings = { id: "target_1", name: "Fixture", answered_by: "install", fallback: "none", enabled: true,
  engine: "codex", model: "fixture", effort: null, project: null, ownerTier: true, concurrency: 1, hardCapMinutes: 1 };
const relay: PairedRelay = { id: "fixture-relay", origin: "https://fixture.invalid", api_base: "https://fixture.invalid/v1", name: "Fixture", description: "", credential: "fixture credential",
  owner: { namespace: "telegram", id: "700000505", display_name: "Fixture owner", handle: null }, paused: false, pairedAt: "2026-11-07T12:00:00Z",
  limits: { max_response_bytes: 16000, max_wait_s: 5, max_answer_chars: 4000 }, targets: [target] };
function relayRequest(text = "/tasks") {
  return requestSchema.parse({ ...contextRequest, answer: { max_chars: 4000, progress: "none" },
    owner_delivery: { chat_id: -1000000000101, reply_to_message_id: 20, message_thread_id: 2 }, input: { ...contextRequest.input,
      requester: { ...contextRequest.input.requester, is_owner: true }, conversation: [{ ...contextRequest.input.conversation[0], text }] } });
}
function runtime(): CommandRuntime {
  return { destinations: () => [{ project: "fixture", projectName: "Delegatus-own", chat: "-1000000000101", topicId: 2 }],
    board: async () => ({ tasks: [{ id: "a", text: "Implement commands", status: "inbox" }], runningLanes: 1, waitingDecisions: 0, agents: 2 }),
    deny: () => EMPTY_DENY_LIST, locale: () => "en", screenshot: async () => false };
}
test.each(["/tasks", "/status", "/board", "/help"])("paired relay %s answers without an agent", async command => {
  updateRelayStore(s => ({ ...s, relays: [relay] }));
  const answer = await answerRelayCommand(relay, target, relayRequest(command), runtime());
  expect(answer?.action).toBe("reply"); expect(answer?.reply_to).toBe("m1"); expect(answer!.text.length).toBeLessThan(2401);
});
test.each(["member", "anonymous", "other-author", "assistant", "no-delivery", "bad-delivery", "other-topic", "other-chat", "disabled-tier", "paused", "revoked", "unmapped", "other-bot"])("paired relay ignores %s without reading the board", async threat => {
  updateRelayStore(s => ({ ...s, relays: [relay] }));
  const request = relayRequest(), ports = runtime();
  let selected = target, reads = 0;
  ports.board = async () => { reads++; throw new Error("unexpected read"); };
  if (threat === "member") request.input.requester!.is_owner = false;
  if (threat === "anonymous") request.input.requester!.is_anonymous_admin = true;
  if (threat === "other-author") request.input.conversation[0]!.author.key = "other";
  if (threat === "assistant") request.input.conversation[0]!.author.self = true;
  if (threat === "no-delivery") delete request.owner_delivery;
  if (threat === "bad-delivery") request.owner_delivery!.message_thread_id = 0;
  if (threat === "other-topic") request.owner_delivery!.message_thread_id = 4;
  if (threat === "other-chat") request.owner_delivery!.chat_id = -1000000000202;
  if (threat === "disabled-tier") selected = { ...target, ownerTier: false };
  if (threat === "paused") updateRelayStore(s => ({ ...s, relays: [{ ...relay, paused: true }] }));
  if (threat === "revoked") updateRelayStore(s => ({ ...s, relays: [] }));
  if (threat === "unmapped") ports.destinations = () => [];
  if (threat === "other-bot") request.input.conversation[0]!.text = "/tasks@other_fixture_bot";
  expect(await answerRelayCommand(relay, selected, request, ports)).toEqual({ action: "ignore", text: "", reply_to: null });
  expect(reads).toBe(0);
});
test.each(["read", "capture"])("relay revocation during %s prevents output", async phase => {
  updateRelayStore(s => ({ ...s, relays: [relay] }));
  const ports = runtime();
  if (phase === "read") {
    const read = ports.board; ports.board = async project => { const data = await read(project); updateRelayStore(s => ({ ...s, relays: [] })); return data; };
  } else ports.screenshot = async () => { updateRelayStore(s => ({ ...s, relays: [] })); return false; };
  expect(await answerRelayCommand(relay, target, relayRequest("/board"), ports)).toEqual({ action: "ignore", text: "", reply_to: null });
});
test("disabled module and ordinary relay messages retain existing handling", async () => {
  expect(await answerRelayCommand(relay, target, relayRequest("Please proceed"), runtime())).toBeNull();
  process.env.LLV_TELEGRAM_COMMANDS = "0";
  expect(await answerRelayCommand(relay, target, relayRequest(), runtime())).toBeNull();
});

async function fixture(directory: string, text = "/tasks", mode = "", release?: string) {
  for (const name of ["home", "config", "tmp", "state"]) await fs.mkdir(path.join(directory, name), { recursive: true });
  const child = Bun.spawn([process.execPath, release ? path.join(release, "commands.fixture.mjs") : path.join(import.meta.dir, "commands.fixture.ts")], {
    cwd: release ?? path.resolve(import.meta.dir, "../../.."), stdout: "pipe", stderr: "pipe", env: { ...process.env,
      HOME: path.join(directory, "home"), XDG_CONFIG_HOME: path.join(directory, "config"), TMPDIR: path.join(directory, "tmp"), LLV_STATE_DIR: path.join(directory, "state"), LLV_STATE_OWNER: "",
      LLV_TELEGRAM_COMMANDS: mode === "disabled" ? "0" : "1", COMMAND_FIXTURE_ROOT: directory, COMMAND_FIXTURE_TEXT: text, COMMAND_FIXTURE_MODE: mode },
  });
  const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  expect(exit, stderr).toBe(0);
  return JSON.parse(stdout.trim().split("\n").at(-1)!) as { hook: boolean; deliveries: number; pending: number; reportReplies?: string; selectionChecks?: number; refusal?: string; mediaCalls?: number; replies: Array<{ text: string; message_thread_id: number; parse_mode?: string; chat_id: number }> };
}
for (const command of ["/tasks", "/status", "/board", "/help"]) {
  test.each(["solo-paired", "solo-empty-team", "team-owner"])(`${command} uses the production owner resolver for %s`, async mode => {
    const result = await fixture(caseRoot, command, mode);
    expect(result).toMatchObject({ hook: true, deliveries: 0, pending: 0, reportReplies: "receiving_unavailable" });
    expect(result.replies).toHaveLength(1);
    expect(result.replies[0]).toMatchObject({ chat_id: -1000000000101, message_thread_id: 2 });
  });
  test.each(["solo-unpaired", "solo-username-only", "solo-other-member", "team-relay-sender", "team-unlinked", "team-revoked"])(`${command} consumes unauthorized %s messages`, async mode => {
    const result = await fixture(caseRoot, command, mode);
    expect(result).toMatchObject({ hook: true, deliveries: 0, pending: 0 });
    expect(result.replies).toHaveLength(0);
    expect(result.reportReplies).toBe(["solo-other-member", "team-relay-sender"].includes(mode) ? "receiving_unavailable" : "operator_unlinked");
  });
}
test.each(["solo-revoke-read", "solo-revoke-capture", "solo-revoke-select", "solo-replace-select"])("production pairing change during %s prevents output", async mode => {
  const result = await fixture(caseRoot, "/board", mode);
  expect(result).toMatchObject({ deliveries: 0, pending: 0 });
  expect(result.replies).toHaveLength(0);
});
test.each(["/tasks", "/status", "/board", "/help", "/help@Fixture_bot", "/help invalid"])("real poller consumes %s before report-reply admission", async command => {
  const result = await fixture(caseRoot, command);
  expect(result.hook).toBe(true); expect(result.deliveries).toBe(0); expect(result.pending).toBe(0); expect(result.replies).toHaveLength(1);
  expect(result.replies[0]).toMatchObject({ chat_id: -1000000000101, message_thread_id: 2 });
  expect(result.replies[0]!.parse_mode).toBeUndefined();
});
test.each(["other-member", "forward", "other-topic", "other-chat", "revoke-read"])("real poller consumes %s silently", async mode => {
  const result = await fixture(caseRoot, "/tasks", mode);
  expect(result.deliveries).toBe(0); expect(result.pending).toBe(0); expect(result.replies).toHaveLength(0);
});
for (const command of ["/tasks", "/status", "/board", "/help"]) {
  test.each(["owner", "disabled", "project", "chat", "topic", "posting", "unchanged"])(`${command} rechecks %s authority after bot selection`, async change => {
    const result = await fixture(caseRoot, command, `select-${change}`);
    expect(result.hook).toBe(true); expect(result.selectionChecks).toBeGreaterThan(0);
    expect(result.deliveries).toBe(0); expect(result.pending).toBe(0);
    expect(result.replies).toHaveLength(change === "unchanged" ? 1 : 0);
    if (change === "unchanged") expect(result.replies[0]).toMatchObject({ chat_id: -1000000000101, message_thread_id: 2 });
  });
}
test.each(["read-failure", "capture-failure", "send-failure"])("real poller %s never falls through to seat delivery", async mode => {
  const result = await fixture(caseRoot, "/board", mode);
  expect(result.deliveries).toBe(0); expect(result.pending).toBe(0); expect(result.replies).toHaveLength(1);
  expect(result.replies[0]!.text).not.toContain("private diagnostic");
});
test("real process restart preserves the text receipt and suppresses duplicate replies", async () => {
  expect((await fixture(caseRoot)).replies).toHaveLength(1);
  expect((await fixture(caseRoot)).replies).toHaveLength(0);
});
test("media authority is checked again after asynchronous store preparation", async () => {
  expect(await fixture(caseRoot, "/board", "media-revoke")).toMatchObject({ refusal: "authority changed", mediaCalls: 0 });
});
test("ordinary replies and disabled commands keep the existing report reply path", async () => {
  expect((await fixture(caseRoot, "Please proceed")).deliveries).toBe(1);
  const disabled = await fs.mkdtemp(path.join(root, "disabled-"));
  const result = await fixture(disabled, "/tasks", "disabled");
  expect(result.hook).toBe(false); expect(result.deliveries).toBe(1); expect(result.replies).toHaveLength(0);
});
test("source-free artifact works and its removal preserves ordinary bot handling", async () => {
  const repo = path.resolve(import.meta.dir, "../../..");
  const release = await fs.mkdtemp(path.join(root, "release-"));
  for (const [entry, naming, outdir] of [["src/fork/telegram/commandHook.ts", "commands.mjs", "dist/telegram"], ["src/fork/telegram/commands.fixture.ts", "commands.fixture.mjs", "."]]) {
    const build = await Bun.build({ entrypoints: [path.join(repo, entry!)], outdir: path.join(release, outdir!), naming, target: "node", format: "esm", packages: "external" });
    expect(build.success, build.logs.map(String).join("\n")).toBe(true);
  }
  await fs.symlink(path.join(repo, "node_modules"), path.join(release, "node_modules"));
  expect((await fixture(caseRoot, "/tasks", "", release)).replies).toHaveLength(1);
  await fs.rm(path.join(release, "dist/telegram/commands.mjs"));
  const absent = await fs.mkdtemp(path.join(root, "absent-"));
  const result = await fixture(absent, "/tasks", "", release);
  expect(result.hook).toBe(false); expect(result.deliveries).toBe(1);
});

test("board reader keeps task and lane records scoped to the requested project", async () => {
  const { saveTasks } = await import("@/lib/tasks/store");
  const { buildPipeline, savePipelines } = await import("@/lib/pipelines/store");
  const at = "2026-11-07T12:00:00Z";
  saveTasks(["fixture", "other"].map((project, n) => ({ id: `fixture-task-${n}`, project, text: "Implement commands", status: "inbox" as const,
    placement: "unplaced" as const, assignments: [], createdAt: at, updatedAt: at })));
  savePipelines(["running", "needs_decision", "needs_review", "completed"].flatMap((state, n) => ["fixture", "other"].map(project => {
    const lane = buildPipeline({ id: `fixture-lane-${project}-${n}`, task: "Implement commands", project, repoDir: "fixture-repo", stages: [
      { id: "build", kind: "run", prompt: "Implement commands", next: null,
        effectiveRole: { roleId: null, engine: "codex", model: null, effort: null, access: "read-write", promptScaffold: null } },
    ], srcPath: null, srcConversationId: null, now: at, state: "draft" });
    lane.state = state as typeof lane.state;
    if (state === "completed") lane.cursor = null;
    return lane;
  })));
  const snapshot = await commandBoard("fixture");
  expect(snapshot.tasks.map(t => t.id)).toEqual(["fixture-task-0"]); expect(snapshot.runningLanes).toBe(1); expect(snapshot.waitingDecisions).toBe(2);
});

test.each([false, true])("the real relay runner consumes commands before account selection and owner launch (lease worker: %s)", async leaseWorker => {
  const { startTestRelay } = await import("@/lib/externalRelay/testRelay");
  const { runClaimedRequest } = await import("@/lib/externalRelay/runner");
  const { accountManager } = await import("@/lib/accounts/manager");
  const { spyOn } = await import("bun:test");
  const original = { ...productionCommandRuntime };
  Object.assign(productionCommandRuntime, runtime());
  const calls: unknown[] = [];
  const server = await startTestRelay((req, body) => {
    if (req.url?.endsWith("/complete")) { calls.push(body); return { body: { accepted: true } }; }
    return { body: {} };
  });
  const select = spyOn(accountManager, "resolveHeadlessSpawn").mockImplementation(() => { throw new Error("command must not select an account"); });
  const clock = spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-07T12:00:00Z"));
  const cwd = process.cwd(); process.chdir(path.resolve(import.meta.dir, "../../.."));
  try {
    const paired = { ...relay, origin: server.origin, api_base: `${server.origin}/v1` };
    updateRelayStore(s => ({ ...s, relays: [paired] }));
    const request = relayRequest("/tasks"); request.claimed_at = "2026-11-07T12:00:00Z";
    const result = await runClaimedRequest(paired, request, undefined, { leaseWorker });
    expect(result?.outcome).toBe("answered");
    expect(result && "answer" in result ? result.answer.text : "").toContain("Implement commands");
    expect(select).not.toHaveBeenCalled(); expect(calls).toHaveLength(1);
  } finally { process.chdir(cwd); clock.mockRestore(); select.mockRestore(); Object.assign(productionCommandRuntime, original); await server.close(); }
});
