import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { captureReportBoard, REPORT_BOT, reportTopic, sendMediaReport, type MediaReportContext, type MediaReportDependencies, type MediaSend } from "./mediaReport";
import { captureTelegramBoard } from "./captureBoard";

const repo = path.resolve(import.meta.dir, "../../..");
const sandbox = await fs.mkdtemp(path.join(os.tmpdir(), "telegram-media-tests-"));
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aH1sAAAAASUVORK5CYII=", "base64");
const base: MediaReportContext = {
  project: "fixture-project", projectName: "Delegatus-own", reportId: "fixture-report", reportClass: "status",
  sections: [{ heading: "Current", items: ["One task"] }], chat: "team-reports", topicId: 2, messageIds: [101], bot: REPORT_BOT, locale: "en",
};
let handoff: string;
let sent: MediaSend[];
let captured: string[];
let scratch: string[];
let dependencies: MediaReportDependencies;

beforeEach(async () => {
  handoff = await fs.mkdtemp(path.join(sandbox, "handoff-"));
  sent = []; captured = []; scratch = [];
  dependencies = {
    handoffDirectory: handoff,
    capture: async input => { captured.push(input.output); scratch.push(input.scratch); await fs.writeFile(input.output, png); },
    telegram_bot_send_media: async input => { sent.push(input); expect(await fs.readFile(input.images[0]!.path)).toEqual(png); return { ok: true, messageIds: [102] }; },
  };
});
afterEach(async () => { await fs.rm(handoff, { recursive: true, force: true }); });
afterAll(async () => { await fs.rm(sandbox, { recursive: true, force: true }); });

test.each([["Delegatus-own", 2], ["Rings-sand-puzzle", 4], ["Rings-sand-editor-tool", 6]] as const)("%s attaches a PNG in topic %s beside the original text", async (projectName, topicId) => {
  expect(await sendMediaReport({ ...base, projectName, topicId }, dependencies)).toEqual({ state: "sent" });
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ chat: "team-reports", topicId, replyToMessageId: 101, format: "plain", silent: true });
  expect(sent[0]!.images[0]!.caption).toBe("Project board at report time");
  expect(await fs.readdir(handoff)).toEqual([]);
  expect(await fs.access(scratch[0]!).then(() => true, () => false)).toBe(false);
});

test.each(["other-project", "constructor", "__proto__", "toString"])("unmapped or hostile project %s never captures or sends", async projectName => {
  expect(reportTopic(projectName)).toBeUndefined();
  expect(await sendMediaReport({ ...base, projectName }, dependencies)).toEqual({ state: "skipped", reason: "project_unmapped" });
  expect(captured).toEqual([]); expect(sent).toEqual([]);
});

test.each([
  [{ topicId: 4 }, "topic_mismatch"],
  [{ topicId: undefined }, "topic_mismatch"],
  [{ bot: "another_bot" }, "bot_mismatch"],
  [{ bot: undefined }, "bot_mismatch"],
] as const)("inconsistent destination %j is skipped", async (override, reason) => {
  expect(await sendMediaReport({ ...base, ...override }, dependencies)).toEqual({ state: "skipped", reason });
  expect(captured).toEqual([]); expect(sent).toEqual([]);
});

test("captions are localized and cannot include report text or paths", async () => {
  await sendMediaReport({ ...base, locale: "uk", sections: [{ heading: "Private", items: ["Never put this in the caption"] }] }, dependencies);
  expect(sent[0]!.images[0]!.caption).toBe("Дошка проєкту на час звіту");
});

test.each(["capture", "missing", "invalid", "oversize", "refusal", "uncertain", "throw"])("%s failure preserves text and removes owned files", async kind => {
  dependencies.capture = async input => {
    scratch.push(input.scratch);
    if (kind === "capture") throw new Error("Browser failed with a private path");
    if (kind === "missing") return;
    await fs.writeFile(input.output, kind === "invalid" ? "not a PNG" : kind === "oversize" ? Buffer.concat([png, Buffer.alloc(10 * 1024 * 1024)]) : png);
  };
  dependencies.telegram_bot_send_media = async input => {
    sent.push(input);
    if (kind === "throw") throw Object.assign(new Error("Refused"), { details: { code: "document_outside_roots" } });
    return { ok: false, code: kind === "uncertain" ? "send_uncertain" : "photo_invalid" };
  };
  const result = await sendMediaReport(base, dependencies);
  expect(result.state).toBe("failed");
  expect(sent).toHaveLength(["capture", "missing", "invalid", "oversize"].includes(kind) ? 0 : 1);
  if (kind === "uncertain") expect(result).toEqual({ state: "failed", code: "send_uncertain" });
  if (kind === "throw") expect(result).toEqual({ state: "failed", code: "document_outside_roots" });
  expect(await fs.readdir(handoff)).toEqual([]);
  expect(await fs.access(scratch[0]!).then(() => true, () => false)).toBe(false);
});

test("media key is stable across captures, while distinct reports have distinct keys", async () => {
  await sendMediaReport(base, dependencies);
  await sendMediaReport(base, dependencies);
  await sendMediaReport({ ...base, reportId: "another-report" }, dependencies);
  expect(sent[0]!.clientRequestId).toBe(sent[1]!.clientRequestId);
  expect(sent[2]!.clientRequestId).not.toBe(sent[0]!.clientRequestId);
});

test.each([undefined, {}, { messageIds: [] }, { messageIds: ["102"] }, { messageIds: [0] }])("an invalid media receipt %j is uncertain and never retried", async receipt => {
  dependencies.telegram_bot_send_media = async input => { sent.push(input); return receipt; };
  expect(await sendMediaReport(base, dependencies)).toEqual({ state: "failed", code: "send_uncertain" });
  expect(sent).toHaveLength(1);
});

test.each(["before", "during"])("a destination changed %s capture cannot receive the photo", async when => {
  let allowed = when !== "before";
  dependencies.maySend = () => allowed;
  const capture = dependencies.capture;
  dependencies.capture = async input => { await capture(input); allowed = false; };
  expect(await sendMediaReport(base, dependencies)).toEqual({ state: "skipped", reason: "destination_changed" });
  expect(captured).toHaveLength(when === "before" ? 0 : 1);
  expect(sent).toEqual([]);
  expect(await fs.readdir(handoff)).toEqual([]);
});

test.each(["https://example.invalid", "http://127.0.0.1:1234/other", "http://localhost:1234/?query=1"])("capture refuses non-Viewer origin %s before launching a browser", async origin => {
  await expect(captureTelegramBoard({ BOARD_REPORT_ORIGIN: origin, BOARD_REPORT_PROJECT: "fixture-project", BOARD_REPORT_OUTPUT: "board.png" })).rejects.toThrow("loopback Viewer origin");
});

async function fixture(root: string, mode: string, origin: string) {
  for (const dir of ["home", "config", "tmp", "state"]) await fs.mkdir(path.join(root, dir), { recursive: true });
  const child = Bun.spawn([process.execPath, path.join(import.meta.dir, "mediaReport.fixture.ts")], {
    cwd: repo, stdout: "pipe", stderr: "pipe",
    env: { ...process.env, HOME: path.join(root, "home"), XDG_CONFIG_HOME: path.join(root, "config"), TMPDIR: path.join(root, "tmp"), LLV_STATE_DIR: path.join(root, "state"), LLV_STATE_OWNER: "", LLV_VIEWER_CONTROL_URL: origin, LLV_VIEWER_DEPLOY_TARGET: "", LLV_VIEWER_PORT: "", MEDIA_FIXTURE_ROOT: root, MEDIA_FIXTURE_MODE: mode },
  });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  expect(code, stderr).toBe(0);
  return JSON.parse(stdout.trim().split("\n").at(-1)!) as { recorded: boolean; alreadyRecorded?: boolean; destinations?: { telegram?: { state: string } } };
}

async function sendsAt(root: string): Promise<Record<string, unknown>[]> {
  return fs.readFile(path.join(root, "sends.jsonl"), "utf8").then(text => text.trim().split("\n").map(line => JSON.parse(line)), () => []);
}

// The real capture case is exercised through the bridge sender in a fresh MCP
// process, against this private HTTP board. No operator server is contacted.
test("bridge sends text then a real headless PNG, and a restarted process does not send again", async () => {
  const root = await fs.mkdtemp(path.join(sandbox, "bridge-"));
  const requests: string[] = [];
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: req => {
    requests.push(req.method);
    return new Response('<!doctype html><html><head><meta charset="utf-8"><title>Project board</title></head><body style="background:#151a25;color:#eee;font:22px sans-serif"><main data-kanban-board><h1>Engineering board</h1><p>Current · Implement board media</p><p>Review · Verify topic delivery</p></main></body></html>', { headers: { "content-type": "text/html; charset=utf-8" } });
  } });
  try {
    expect(await fixture(root, "send", server.url.origin)).toMatchObject({ recorded: true, destinations: { telegram: { state: "sent" } } });
    const sends = await sendsAt(root);
    expect(sends.map(send => send.op)).toEqual(["send", "send_media"]);
    expect(sends.map(send => send.topicId)).toEqual([2, 2]);
    expect(sends[1]).toMatchObject({ replyToMessageId: 101, silent: true });
    const image = await fs.readFile(path.join(root, "board.png"));
    expect(image.subarray(0, 8)).toEqual(png.subarray(0, 8));
    expect(image.readUInt32BE(16)).toBe(1440); expect(image.readUInt32BE(20)).toBe(900);
    expect(await fixture(root, "send", server.url.origin)).toMatchObject({ recorded: false, alreadyRecorded: true });
    expect(await sendsAt(root)).toEqual(sends);
    expect(requests.every(method => method === "GET")).toBe(true);
    expect(await fs.readdir(path.join(root, "home", "handoff"))).toEqual([]);
    if (process.env.LLV_EVIDENCE_DIR) await fs.copyFile(path.join(root, "board.png"), path.join(process.env.LLV_EVIDENCE_DIR, "telegram-board.png"));

    const failedRoot = await fs.mkdtemp(path.join(sandbox, "media-refused-"));
    expect(await fixture(failedRoot, "media-failure", server.url.origin)).toMatchObject({ destinations: { telegram: { state: "sent" } } });
    expect((await sendsAt(failedRoot)).map(send => send.op)).toEqual(["send", "send_media"]);
    await fixture(failedRoot, "send", server.url.origin);
    expect((await sendsAt(failedRoot)).map(send => send.op)).toEqual(["send", "send_media"]);

    const retryRoot = await fs.mkdtemp(path.join(sandbox, "text-retry-"));
    await fixture(retryRoot, "text-failure", server.url.origin);
    expect(await fixture(retryRoot, "send", server.url.origin)).toMatchObject({ destinations: { telegram: { state: "sent" } } });
    expect((await sendsAt(retryRoot)).map(send => send.op)).toEqual(["send", "send", "send_media"]);
    expect((await sendsAt(retryRoot)).map(send => send.topicId)).toEqual([2, 2, 2]);
  } finally { await server.stop(true); }
}, 60_000);

test.each(["missing-module", "text-failure", "log-only", "disabled", "worker", "destination-change"])("bridge %s does not launch a capture or send media", async mode => {
  const root = await fs.mkdtemp(path.join(sandbox, "bridge-"));
  const result = await fixture(root, mode, "http://127.0.0.1:1");
  const sends = await sendsAt(root);
  expect(sends.map(send => send.op)).toEqual(["log-only", "disabled", "worker"].includes(mode) ? [] : ["send"]);
  if (mode === "text-failure") expect(result.destinations?.telegram?.state).toBe("failed");
  if (mode === "missing-module") expect(sends[0]!.topicId).toBeUndefined();
  expect(await fs.access(path.join(root, "home", "handoff")).then(() => true, () => false)).toBe(false);
});

test("browser credentials stay on the Viewer origin and capture cannot write through HTTP", async () => {
  const scratch = await fs.mkdtemp(path.join(sandbox, "browser-"));
  let outsideRequests = 0;
  const outside = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => { outsideRequests++; return new Response("outside"); } });
  const seen: { method: string; header: string | null }[] = [];
  const viewer = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: req => {
    seen.push({ method: req.method, header: req.headers.get("x-capture-fixture") });
    return new Response(`<main data-kanban-board>Fixture board<img src="${outside.url.origin}/image.png"></main><script>fetch('/write',{method:'POST'}).catch(()=>{});</script>`, { headers: { "content-type": "text/html" } });
  } });
  try {
    await captureReportBoard({ project: "fixture-project", output: path.join(scratch, "board.png"), scratch, locale: "en" }, { origin: viewer.url.origin, headers: { "x-capture-fixture": "private" } });
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every(request => request.method === "GET" && request.header === "private")).toBe(true);
    expect(outsideRequests).toBe(0);
  } finally { await viewer.stop(true); await outside.stop(true); }
}, 30_000);

test("failed capture cannot change the already-sent text receipt or cause a replay send", async () => {
  const root = await fs.mkdtemp(path.join(sandbox, "bridge-"));
  expect(await fixture(root, "send", "http://127.0.0.1:1")).toMatchObject({ recorded: true, destinations: { telegram: { state: "sent" } } });
  expect((await sendsAt(root)).map(send => send.op)).toEqual(["send"]);
  expect(await fixture(root, "send", "http://127.0.0.1:1")).toMatchObject({ alreadyRecorded: true });
  expect((await sendsAt(root)).map(send => send.op)).toEqual(["send"]);
}, 60_000);

test("capture subprocess failures reject without producing a photo", async () => {
  const scratch = await fs.mkdtemp(path.join(sandbox, "capture-"));
  await expect(captureReportBoard({ project: "fixture-project", output: path.join(scratch, "board.png"), scratch, locale: "en" }, { origin: "http://127.0.0.1:1", headers: {}, repoRoot: scratch })).rejects.toThrow();
  expect(await fs.access(path.join(scratch, "board.png")).then(() => true, () => false)).toBe(false);
});
