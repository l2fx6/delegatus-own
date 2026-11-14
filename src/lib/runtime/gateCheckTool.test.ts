import { afterEach, expect, spyOn, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { bindGateCheckRoot, runGateCheckTool } from "./gateCheckTool";
import * as gateWait from "./gateWait";
import { cpuOwnerIdentity } from "./signalSandboxContext";
import { custodyClock, physical } from "../recordedChecks/wire";
import * as completionIdentity from "./gateCompletionIdentity";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
function fixture(bootSession = false, temporaryRoot = os.tmpdir(), logName = "check.log") {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(temporaryRoot), "gate-tool-")); roots.push(root);
  const log = path.join(root, logName), dir = `${log}.gate`;
  fs.mkdirSync(dir); fs.writeFileSync(log, "working\n");
  const recorder = cpuOwnerIdentity(process.pid);
  fs.writeFileSync(path.join(dir, "owner.json"), JSON.stringify(recorder));
  fs.writeFileSync(path.join(dir, "completion.json"), JSON.stringify({ recorder, directoryIdentity: physical(dir), deadlineUptimeMs: custodyClock() + 60_000,
    ...(bootSession ? { clockBootEpoch: completionIdentity.gateCompletionBootEpoch() } : {}) }));
  const binding = bindGateCheckRoot(root);
  const call = (signal = new AbortController().signal) => runGateCheckTool({ log, reason: "fixture check" }, binding, signal);
  return { root, binding, log, dir, call };
}
function finish(dir: string, exit: number) {
  fs.writeFileSync(path.join(dir, "exit.tmp"), `${exit}\n`);
  fs.renameSync(path.join(dir, "exit.tmp"), path.join(dir, "exit"));
}

test.each(["outside", "literal-variable", "absolute-variable", "missing-log", "missing-parent"])("mistyped %s path can be corrected without losing the recorded result", async kind => {
  const f = fixture(), foreign = fixture();
  const before = fs.readFileSync(path.join(f.dir, "completion.json"));
  const log = kind === "outside" ? foreign.log : kind === "literal-variable" ? "${TMPDIR}/check.log"
    : path.join(f.root, kind === "absolute-variable" ? "${TMPDIR}/check.log" : kind === "missing-parent" ? "absent/check.log" : "absent.log");
  const answer = await runGateCheckTool({ log, reason: "mistyped path" }, f.binding, new AbortController().signal);
  expect(answer.success).toBe(false);
  expect(answer.contentItems[0].text).not.toContain("Check result unknown");
  expect(JSON.parse(answer.contentItems[0].text)).toMatchObject({ status: "invalid_log", retryable: true, validLogs: [f.log] });
  expect(fs.readFileSync(path.join(f.dir, "completion.json"))).toEqual(before);
  expect(fs.existsSync(path.join(f.dir, "exit"))).toBe(false);
  const waiting = f.call();
  finish(f.dir, 37);
  expect(JSON.parse((await waiting).contentItems[0].text)).toMatchObject({ terminal: true, code: 37 });
});

test("path correction lists owned nested recordings without selecting an ambiguous result", async () => {
  const f = fixture(), nested = fixture(false, f.root), foreign = fixture();
  finish(f.dir, 0); finish(nested.dir, 37); finish(foreign.dir, 99);
  fs.symlinkSync(foreign.root, path.join(f.root, "foreign"), "dir");
  fs.symlinkSync(foreign.dir, path.join(f.root, "foreign.log.gate"), "dir");
  const wait = spyOn(gateWait, "waitForGateCompletion");
  try {
    const answer = await runGateCheckTool({ log: "${TMPDIR}/check.log", reason: "ambiguous typo" }, f.binding, new AbortController().signal);
    const payload = JSON.parse(answer.contentItems[0].text);
    expect(payload).toMatchObject({ status: "invalid_log", retryable: true, validLogs: [f.log, nested.log].sort(), truncated: false });
    expect(payload.terminal).toBeUndefined();
    expect(payload.code).toBeUndefined();
    expect(wait).not.toHaveBeenCalled();
    for (const [log, code] of [[f.log, 0], [nested.log, 37]] as const) {
      const result = await runGateCheckTool({ log, reason: "selected recording" }, f.binding, new AbortController().signal);
      expect(JSON.parse(result.contentItems[0].text)).toMatchObject({ terminal: true, code });
    }
  } finally { wait.mockRestore(); }
});

test("a path refusal does not invent a recording when no valid ticket exists", async () => {
  const f = fixture(); fs.unlinkSync(path.join(f.dir, "completion.json"));
  const answer = await runGateCheckTool({ log: "${TMPDIR}/check.log", reason: "missing ticket" }, f.binding, new AbortController().signal);
  expect(JSON.parse(answer.contentItems[0].text)).toMatchObject({ status: "invalid_log", validLogs: [] });
  expect((await f.call()).contentItems[0].text).toContain("Check result unknown");
});

test("a lost log with a remaining ticket stays unknown", async () => {
  const f = fixture(); fs.unlinkSync(f.log); finish(f.dir, 0);
  const answer = await f.call();
  expect(answer.success).toBe(false);
  expect(answer.contentItems[0].text).toContain("Check result unknown");
});

test("a lost recorder without an exit record stays unknown", async () => {
  const f = fixture();
  const ticket = JSON.parse(fs.readFileSync(path.join(f.dir, "completion.json"), "utf8"));
  ticket.recorder.pid = 2_147_483_647;
  fs.writeFileSync(path.join(f.dir, "completion.json"), JSON.stringify(ticket));
  fs.writeFileSync(path.join(f.dir, "owner.json"), JSON.stringify(ticket.recorder));
  const answer = await f.call();
  expect(answer.success).toBe(false);
  expect(answer.contentItems[0].text).toContain("Check result unknown");
  expect(fs.existsSync(path.join(f.dir, "exit"))).toBe(false);
});

test("unreadable parent evidence is not classified as a missing path", async () => {
  const f = fixture(), parent = path.join(f.root, "blocked"); fs.mkdirSync(parent);
  const realpath = fs.realpathSync;
  const read = spyOn(fs, "realpathSync").mockImplementation(((filename: fs.PathLike, ...args: unknown[]) => {
    if (filename === parent) throw Object.assign(new Error("parent read refused: EACCES"), { code: "EACCES" });
    return realpath(filename, ...args as []);
  }) as typeof realpath);
  try {
    const answer = await runGateCheckTool({ log: path.join(parent, "check.log"), reason: "unreadable path" }, f.binding, new AbortController().signal);
    expect(answer.success).toBe(false);
    expect(answer.contentItems[0].text).toContain("Check result unknown");
    expect(answer.contentItems[0].text).toContain("EACCES");
  } finally { read.mockRestore(); }
});

test("path suggestions remain bounded without observing any result", async () => {
  const f = fixture();
  for (let i = 0; i < 50; i++) fixture(false, f.root);
  const answer = await runGateCheckTool({ log: "${TMPDIR}/check.log", reason: "many recordings" }, f.binding, new AbortController().signal);
  const payload = JSON.parse(answer.contentItems[0].text);
  expect(payload).toMatchObject({ status: "invalid_log", truncated: true });
  expect(payload.validLogs).toHaveLength(50);
  expect(payload.terminal).toBeUndefined();
  expect(fs.existsSync(path.join(f.dir, "exit"))).toBe(false);
});

test("a discovery read failure cannot turn an invalid path into an unknown run", async () => {
  const f = fixture();
  const listing = spyOn(fs.promises, "readdir").mockRejectedValue(Object.assign(new Error("listing refused: EACCES"), { code: "EACCES" }));
  try {
    const answer = await runGateCheckTool({ log: "${TMPDIR}/check.log", reason: "listing failure" }, f.binding, new AbortController().signal);
    expect(JSON.parse(answer.contentItems[0].text)).toMatchObject({ status: "invalid_log", retryable: true, validLogs: [], truncated: true,
      discoveryError: "listing refused: EACCES" });
    finish(f.dir, 37);
    expect(JSON.parse((await f.call()).contentItems[0].text)).toMatchObject({ terminal: true, code: 37 });
  } finally { listing.mockRestore(); }
});

test("a descendant listing error retains proved logs and leaves their result waitable", async () => {
  const f = fixture(), blocked = path.join(f.root, "z-unreadable"); fs.mkdirSync(blocked);
  const readdir = fs.promises.readdir;
  const listing = spyOn(fs.promises, "readdir").mockImplementation((async (directory: Parameters<typeof readdir>[0], ...args: unknown[]) => {
    if (directory === blocked) throw Object.assign(new Error("listing refused: EACCES"), { code: "EACCES" });
    return await readdir(directory, ...args as []) as never;
  }) as typeof readdir);
  try {
    const answer = await runGateCheckTool({ log: "${TMPDIR}/check.log", reason: "partial discovery" }, f.binding, new AbortController().signal);
    expect(JSON.parse(answer.contentItems[0].text)).toMatchObject({ status: "invalid_log", retryable: true,
      validLogs: [f.log], truncated: true, discoveryError: "listing refused: EACCES" });
    const waiting = f.call(); finish(f.dir, 37);
    expect(JSON.parse((await waiting).contentItems[0].text)).toMatchObject({ terminal: true, code: 37 });
  } finally { listing.mockRestore(); }
});

test("a descendant removed after its parent listing retains proved logs and leaves their result waitable", async () => {
  const f = fixture(), transient = path.join(f.root, "z-transient"); fs.mkdirSync(transient);
  const readdir = fs.promises.readdir;
  const listing = spyOn(fs.promises, "readdir").mockImplementation((async (directory: Parameters<typeof readdir>[0], ...args: unknown[]) => {
    const children = await readdir(directory, ...args as []);
    if (directory === f.root) fs.rmSync(transient, { recursive: true });
    return children as never;
  }) as typeof readdir);
  try {
    const answer = await runGateCheckTool({ log: "${TMPDIR}/check.log", reason: "disappearing directory" }, f.binding, new AbortController().signal);
    expect(JSON.parse(answer.contentItems[0].text)).toMatchObject({ status: "invalid_log", retryable: true,
      validLogs: [f.log], truncated: true });
    expect(JSON.parse(answer.contentItems[0].text).discoveryError).toContain("ENOENT");
    const waiting = f.call(); finish(f.dir, 37);
    expect(JSON.parse((await waiting).contentItems[0].text)).toMatchObject({ terminal: true, code: 37 });
  } finally { listing.mockRestore(); }
});

test("a suggested literal dollar-variable filename remains waitable", async () => {
  const f = fixture(false, os.tmpdir(), "check-$RESULT.log");
  const typo = await runGateCheckTool({ log: "${TMPDIR}/check.log", reason: "literal filename correction" }, f.binding, new AbortController().signal);
  expect(JSON.parse(typo.contentItems[0].text)).toMatchObject({ status: "invalid_log", retryable: true, validLogs: [f.log] });
  const waiting = runGateCheckTool({ log: f.log, reason: "literal filename" }, f.binding, new AbortController().signal);
  finish(f.dir, 37);
  expect(JSON.parse((await waiting).contentItems[0].text)).toMatchObject({ terminal: true, code: 37 });
});

test("discovery rechecks the launch root after its asynchronous listing", async () => {
  const f = fixture(), foreign = fixture(); finish(foreign.dir, 0);
  const readdir = fs.promises.readdir;
  const listing = spyOn(fs.promises, "readdir").mockImplementation((async (...args: Parameters<typeof readdir>) => {
    const result = await readdir(...args);
    fs.renameSync(f.root, `${f.root}.retained`); roots.push(`${f.root}.retained`);
    fs.renameSync(foreign.root, f.root);
    return result;
  }) as typeof readdir);
  try {
    const answer = await runGateCheckTool({ log: "${TMPDIR}/check.log", reason: "replaced root" }, f.binding, new AbortController().signal);
    expect(answer.success).toBe(false);
    expect(answer.contentItems[0].text).toContain("Check result unknown");
    expect(answer.contentItems[0].text).toContain("root identity changed");
  } finally { listing.mockRestore(); }
});

test.each(["physical", "alias"] as const)("a %s temporary root yields the same terminal answer while indirect check paths stay refused", async kind => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "gate-tool-alias-"))); roots.push(base);
  const link = path.join(base, "alias"); fs.symlinkSync(base, link);
  const f = fixture(false, kind === "alias" ? link : base);
  expect(path.resolve(f.root)).toBe(fs.realpathSync(f.root));
  finish(f.dir, 37);
  const result = await f.call();
  expect(result.success).toBe(true);
  expect(JSON.parse(result.contentItems[0].text)).toMatchObject({ terminal: true, code: 37 });
  expect(() => physical(path.join(link, path.basename(f.root), "check.log.gate"))).toThrow("indirect parent");
});

for (const bootSession of [false, true]) test.each([0, 37, 124])(`one callback spans progress and preserves terminal exit %s (boot-session ${bootSession})`, async exit => {
  const f = fixture(bootSession);
  const before = fs.readFileSync(path.join(f.dir, "completion.json"));
  let settled = false;
  const held = f.call().then(result => { settled = true; return result; });
  for (let i = 0; i < 1000; i++) fs.appendFileSync(f.log, `progress ${i}\n`);
  await Promise.resolve(); expect(settled).toBe(false);
  finish(f.dir, exit);
  const result = await held;
  expect(result.success).toBe(true);
  expect(JSON.parse(result.contentItems[0].text)).toMatchObject({ terminal: true, code: exit });
  expect(fs.readFileSync(path.join(f.dir, "completion.json"))).toEqual(before);
  expect(await f.call()).toEqual(result);
});

test.skipIf(process.platform !== "darwin")("a pinned boot session keeps a live recorder through a changed wall-clock boot estimate", async () => {
  const f = fixture(true);
  const ticket = JSON.parse(fs.readFileSync(path.join(f.dir, "completion.json"), "utf8"));
  ticket.recorder.bootEpoch = "darwin:1000000000:000001";
  fs.writeFileSync(path.join(f.dir, "owner.json"), JSON.stringify(ticket.recorder));
  fs.writeFileSync(path.join(f.dir, "completion.json"), JSON.stringify(ticket));
  let settled = false;
  const held = f.call().then(result => { settled = true; return result; });
  await Promise.resolve();
  expect(settled).toBe(false);
  finish(f.dir, 37);
  const answer = await held;
  expect(answer.success).toBe(true);
  expect(JSON.parse(answer.contentItems[0].text)).toMatchObject({ terminal: true, code: 37 });
});

for (const kind of ["foreign-session", "missing-kernel-proof", "malformed-session", "owner-pid", "owner-start", "owner-epoch", "legacy-stale-epoch"] as const)
  test(`completion identity rejects ${kind} even with an exit record`, async () => {
    const f = fixture(kind !== "legacy-stale-epoch");
    const ticket = JSON.parse(fs.readFileSync(path.join(f.dir, "completion.json"), "utf8"));
    const owner = JSON.parse(fs.readFileSync(path.join(f.dir, "owner.json"), "utf8"));
    if (kind === "foreign-session") ticket.clockBootEpoch = "foreign-boot-session";
    if (kind === "malformed-session") ticket.clockBootEpoch = null;
    if (kind === "owner-pid") owner.pid += 1;
    if (kind === "owner-start") owner.startIdentity += ":changed";
    if (kind === "owner-epoch") owner.bootEpoch += ":changed";
    if (kind === "legacy-stale-epoch") owner.bootEpoch = ticket.recorder.bootEpoch = "earlier-boot";
    fs.writeFileSync(path.join(f.dir, "owner.json"), JSON.stringify(owner));
    fs.writeFileSync(path.join(f.dir, "completion.json"), JSON.stringify(ticket));
    finish(f.dir, 0);
    const probe = kind === "missing-kernel-proof" ? spyOn(completionIdentity, "gateCompletionBootEpoch").mockReturnValue(null) : undefined;
    try { expect((await f.call()).success).toBe(false); }
    finally { probe?.mockRestore(); }
  });

test.each(["clockBootEpoch", "deadlineUptimeMs", "directoryIdentity", "recorder"])("a changed %s refuses a late boot-session result", async field => {
  const f = fixture(true), held = f.call();
  const ticket = JSON.parse(fs.readFileSync(path.join(f.dir, "completion.json"), "utf8"));
  ticket[field] = field === "deadlineUptimeMs" ? ticket[field] + 1 : "changed";
  fs.writeFileSync(path.join(f.dir, "completion.json"), JSON.stringify(ticket));
  finish(f.dir, 0);
  expect((await held).success).toBe(false);
});

test("a boot-session ticket still refuses a replaced directory", async () => {
  const f = fixture(true), held = f.call();
  fs.renameSync(f.dir, `${f.dir}.retained`);
  fs.mkdirSync(f.dir);
  for (const name of ["owner.json", "completion.json"]) fs.copyFileSync(path.join(`${f.dir}.retained`, name), path.join(f.dir, name));
  // The watcher retains the original inode; validation must reject the
  // replacement even if both directories contain a terminal result.
  finish(`${f.dir}.retained`, 0); finish(f.dir, 0);
  expect((await held).success).toBe(false);
});

test.each([94, 360])("the original %s-minute deadline expires once and stays nonterminal", async minutes => {
  const f = fixture(); let expire!: () => void, timers = 0, scheduled = 0;
  const ticket = JSON.parse(fs.readFileSync(path.join(f.dir, "completion.json"), "utf8"));
  fs.writeFileSync(path.join(f.dir, "completion.json"), JSON.stringify({ ...ticket, deadlineUptimeMs: custodyClock() + minutes * 60_000 }));
  const schedule = globalThis.setTimeout;
  let ownedTimer: ReturnType<typeof setTimeout> | undefined;
  const timer = spyOn(globalThis, "setTimeout").mockImplementation(((callback: () => void, ms: number) => {
    timers++; scheduled = ms; expire = callback; ownedTimer = schedule(() => {}, ms); return ownedTimer;
  }) as typeof setTimeout);
  try {
    const held = f.call();
    expect(timers).toBe(1);
    expect(scheduled).toBeGreaterThan((minutes - 1) * 60_000);
    expire();
    const result = await held;
    expect(result.success).toBe(true);
    expect(JSON.parse(result.contentItems[0].text)).toMatchObject({ terminal: false, code: 124 });
    expect(fs.existsSync(path.join(f.dir, "exit"))).toBe(false);
  } finally { clearTimeout(ownedTimer); timer.mockRestore(); }
});

test("cancellation closes the wait and leaves the original recording intact", async () => {
  const f = fixture(), abort = new AbortController();
  const held = f.call(abort.signal); abort.abort();
  expect(await held).toMatchObject({ success: false });
  expect(fs.readFileSync(f.log, "utf8")).toBe("working\n");
  finish(f.dir, 0); expect((await f.call()).success).toBe(true);
});

test.each(["missing", "malformed", "owner", "directory"])("unusable %s proof remains unknown", async kind => {
  const f = fixture();
  if (kind === "missing") fs.unlinkSync(path.join(f.dir, "completion.json"));
  if (kind === "malformed") fs.writeFileSync(path.join(f.dir, "completion.json"), "{}");
  if (kind === "owner") fs.writeFileSync(path.join(f.dir, "owner.json"), "{}");
  if (kind === "directory") {
    const ticket = JSON.parse(fs.readFileSync(path.join(f.dir, "completion.json"), "utf8"));
    fs.writeFileSync(path.join(f.dir, "completion.json"), JSON.stringify({ ...ticket, directoryIdentity: "0:0" }));
  }
  finish(f.dir, 0);
  const result = await f.call();
  expect(result.success).toBe(false);
  expect(result.contentItems[0].text).toContain("Check result unknown");
});

test.each(["owner.json", "completion.json"])("proof %s replaced during the wait refuses its late result", async file => {
  const f = fixture(), held = f.call();
  fs.writeFileSync(path.join(f.dir, file), "{}"); finish(f.dir, 0);
  expect((await held).success).toBe(false);
});

test("foreign and indirect logs refuse before reading a result", async () => {
  const f = fixture(), other = fixture(); finish(other.dir, 0);
  const args = { log: other.log, reason: "foreign check" };
  expect((await runGateCheckTool(args, f.binding, new AbortController().signal)).success).toBe(false);
  fs.symlinkSync(other.root, path.join(f.root, "indirect"), "dir");
  expect((await runGateCheckTool({ ...args, log: path.join(f.root, "indirect/check.log") }, f.binding, new AbortController().signal)).success).toBe(false);
  expect((await runGateCheckTool({ log: f.log }, f.binding, new AbortController().signal)).success).toBe(false);
});

test("a temporary-root alias retains its physical ownership", async () => {
  const f = fixture(), alias = fixture(); finish(f.dir, 0);
  const link = path.join(alias.root, "temporary-root"); fs.symlinkSync(f.root, link, "dir");
  expect((await runGateCheckTool({ log: path.join(link, "check.log"), reason: "aliased root" }, bindGateCheckRoot(link), new AbortController().signal)).success).toBe(true);
});

for (const shape of ["internal-link", "physical-root", "normalized-child"] as const) test(`owned log waits through ${shape}`, async () => {
  const f = fixture(), alias = fixture(); finish(f.dir, 0);
  let root = f.root, log = f.log;
  if (shape === "internal-link") {
    fs.symlinkSync(f.root, path.join(f.root, "nested"), "dir");
    log = path.join(f.root, "nested", "check.log");
  } else if (shape === "physical-root") {
    root = path.join(alias.root, "alias"); fs.symlinkSync(f.root, root, "dir");
  } else {
    fs.mkdirSync(path.join(f.root, "child"));
    log = `${f.root}/child/../check.log`;
  }
  const result = await runGateCheckTool({ log, reason: "owned check" }, bindGateCheckRoot(root), new AbortController().signal);
  expect(result.success).toBe(true);
  expect(JSON.parse(result.contentItems[0].text)).toMatchObject({ terminal: true, code: 0 });
});

for (const shape of ["absolute", "parent", "symlink", "prefix"] as const) test(`foreign ${shape} log names both paths and stays refused`, async () => {
  const f = fixture(), other = fixture(); finish(other.dir, 0);
  const root = f.root; let log = other.log;
  if (shape === "parent") log = `${f.root}/../${path.basename(other.root)}/check.log`;
  if (shape === "symlink") {
    fs.symlinkSync(other.root, path.join(f.root, "foreign"), "dir");
    log = path.join(f.root, "foreign", "check.log");
  }
  if (shape === "prefix") {
    const sibling = `${f.root}-sibling`; fs.renameSync(other.root, sibling); roots.push(sibling);
    log = path.join(sibling, "check.log");
  }
  const result = await runGateCheckTool({ log, reason: "foreign check" }, bindGateCheckRoot(root), new AbortController().signal);
  expect(result.success).toBe(false);
  const refusal = JSON.parse(result.contentItems[0].text);
  expect(refusal).toMatchObject({ status: "invalid_log", validLogs: [f.log] });
  expect(refusal.error).toContain(`root=${JSON.stringify(root)}`);
  expect(refusal.error).toContain(`log=${JSON.stringify(log)}`);
  const owned = shape === "prefix" ? log : other.log;
  expect((await runGateCheckTool({ log: owned, reason: "owner control" }, bindGateCheckRoot(path.dirname(owned)), new AbortController().signal)).success).toBe(true);
});

test("unknown stage root never adopts a caller-supplied log", async () => {
  const f = fixture(); finish(f.dir, 0);
  const result = await runGateCheckTool({ log: f.log, reason: "unknown owner" }, null, new AbortController().signal);
  expect(result.success).toBe(false);
  expect(result.contentItems[0].text).toContain("root=null");
  expect(result.contentItems[0].text).toContain(JSON.stringify(f.log));
});

test.each(["root", "parent"])("a missing %s diagnoses both paths without waiting", async missing => {
  const f = fixture();
  const root = missing === "root" ? path.join(f.root, "absent") : f.root;
  const log = missing === "parent" ? path.join(f.root, "absent/check.log") : f.log;
  const result = await runGateCheckTool({ log, reason: "missing path" }, bindGateCheckRoot(root), new AbortController().signal);
  expect(result.success).toBe(false);
  const diagnostic = missing === "parent" ? JSON.parse(result.contentItems[0].text).error : result.contentItems[0].text;
  expect(diagnostic).toContain(`root=${missing === "root" ? "null" : JSON.stringify(root)}`);
  expect(diagnostic).toContain(`log=${JSON.stringify(log)}`);
});

for (const shape of ["symlink", "directory", "alias", "moved-root-link"] as const) test(`a bound root replaced by ${shape} refuses before reading a recording`, async () => {
  const f = fixture(), foreign = fixture(); finish(f.dir, 0); finish(foreign.dir, 0);
  let root = f.root;
  if (shape === "alias") {
    root = path.join(foreign.root, "stage-alias");
    fs.symlinkSync(f.root, root, "dir");
  }
  const binding = bindGateCheckRoot(root);
  const args = { log: path.join(root, "check.log"), reason: "bound check" };
  const wait = spyOn(gateWait, "waitForGateCompletion");
  try {
    expect((await runGateCheckTool(args, binding, new AbortController().signal)).success).toBe(true);
    expect(wait).toHaveBeenCalledTimes(1);
    wait.mockClear();
    if (shape === "alias") fs.unlinkSync(root);
    else { fs.renameSync(root, `${root}.retained`); roots.push(`${root}.retained`); }
    if (shape === "directory") fs.renameSync(foreign.root, root);
    else fs.symlinkSync(shape === "moved-root-link" ? `${root}.retained` : foreign.root, root, "dir");
    const answer = await runGateCheckTool(args, binding, new AbortController().signal);
    expect(answer.success).toBe(false);
    expect(answer.contentItems[0].text).toContain("root identity changed");
    expect(wait).not.toHaveBeenCalled();
  } finally { wait.mockRestore(); }
});

test("a root replaced after the asynchronous wait refuses the result", async () => {
  const f = fixture(); finish(f.dir, 0);
  const original = gateWait.waitForGateCompletion;
  const wait = spyOn(gateWait, "waitForGateCompletion").mockImplementation(async (...args) => {
    const result = await original(...args);
    fs.renameSync(f.root, `${f.root}.retained`); roots.push(`${f.root}.retained`);
    fs.mkdirSync(f.root);
    return result;
  });
  try {
    const answer = await f.call();
    expect(answer.success).toBe(false);
    expect(answer.contentItems[0].text).toContain("root identity changed");
  } finally { wait.mockRestore(); }
});

for (const timing of ["before-listing", "after-listing"] as const) test.each(["symlink", "directory"] as const)(`review regression: descendant swapped by %s ${timing} never suggests a foreign log`, async kind => {
  const f = fixture(), foreign = fixture();
  const child = path.join(f.root, "z-child"); fs.mkdirSync(child);
  const readdir = fs.promises.readdir;
  const listing = spyOn(fs.promises, "readdir").mockImplementation((async (directory: Parameters<typeof readdir>[0], ...args: unknown[]) => {
    const swap = () => {
      fs.renameSync(child, `${child}.retained`);
      if (kind === "symlink") fs.symlinkSync(foreign.root, child, "dir");
      else fs.renameSync(foreign.root, child);
    };
    if (directory === child && timing === "before-listing") swap();
    const children = await readdir(directory, ...args as []);
    if (directory === child && timing === "after-listing") swap();
    return children as never;
  }) as typeof readdir);
  const parseAnswer = (text: string) => text.startsWith("{") ? JSON.parse(text) : { status: "unknown", validLogs: [] };
  let answer;
  try {
    answer = await runGateCheckTool({ log: "${TMPDIR}/check.log", reason: "descendant replacement" }, f.binding, new AbortController().signal);
  } finally { listing.mockRestore(); }
  const payload = parseAnswer(answer.contentItems[0].text);
  const foreignAlias = path.join(child, "check.log");
  const retryPayload = kind === "symlink"
    ? parseAnswer((await runGateCheckTool({ log: foreignAlias, reason: "suggested recording" }, f.binding, new AbortController().signal)).contentItems[0].text)
    : undefined;
  const waiting = f.call(); finish(f.dir, 37);
  const ownedResult = JSON.parse((await waiting).contentItems[0].text);
  expect(ownedResult).toMatchObject({ terminal: true, code: 37 });
  expect(payload).toMatchObject({ status: "invalid_log", retryable: true, validLogs: [f.log], truncated: true });
  expect(payload.discoveryError).toContain(kind === "symlink" ? "indirect parent" : "directory changed");
  expect(payload.validLogs).not.toContain(foreignAlias);
  if (kind === "symlink") expect(retryPayload).toMatchObject({ status: "invalid_log", validLogs: [f.log] });
});

test.each(["outside", "literal-variable"])("review incident: %s path refusal preserves the real run", async kind => {
  const f = fixture(), foreign = fixture();
  const log = kind === "outside" ? foreign.log : "${TMPDIR}/check.log";
  const answer = await runGateCheckTool({ log, reason: "incident reproduction" }, f.binding, new AbortController().signal);
  const text = answer.contentItems[0].text;
  const payload = text.startsWith("{") ? JSON.parse(text) : { status: "unknown", validLogs: [] };
  const waiting = f.call(); finish(f.dir, 37);
  const actual = JSON.parse((await waiting).contentItems[0].text);
  expect(payload).toMatchObject({ status: "invalid_log", retryable: true, validLogs: [f.log] });
  expect(answer.success).toBe(false);
  expect(payload.code).toBeUndefined();
  expect(payload.terminal).toBeUndefined();
  expect(actual).toMatchObject({ terminal: true, code: 37 });
});

test("review regression: completion proof cannot retarget a selected owned log through a second parent resolution", async () => {
  const f = fixture(), selected = fixture(false, f.root), foreign = fixture();
  finish(foreign.dir, 99);
  const realpath = fs.realpathSync;
  let parentResolutions = 0, swapped = false;
  const resolve = spyOn(fs, "realpathSync").mockImplementation(((filename: fs.PathLike, ...args: unknown[]) => {
    const result = realpath(filename, ...args as []);
    if (filename === selected.root && ++parentResolutions === 2) {
      fs.renameSync(selected.root, `${selected.root}.retained`);
      fs.symlinkSync(foreign.root, selected.root, "dir");
      swapped = true;
    }
    return result;
  }) as typeof realpath);
  let answer;
  try {
    answer = await runGateCheckTool({ log: selected.log, reason: "selected owned recording" }, f.binding, new AbortController().signal);
  } finally { resolve.mockRestore(); }
  expect(swapped).toBe(true);
  const text = answer.contentItems[0].text;
  const payload = text.startsWith("{") ? JSON.parse(text) : {};
  expect(answer.success).toBe(false);
  expect(text).toContain("Check result unknown");
  expect(payload.terminal).toBeUndefined();
  expect(payload.code).toBeUndefined();
  fs.unlinkSync(selected.root);
  fs.renameSync(`${selected.root}.retained`, selected.root);
  expect(fs.existsSync(path.join(selected.dir, "exit"))).toBe(false);
  const waiting = runGateCheckTool({ log: selected.log, reason: "restored owned recording" }, f.binding, new AbortController().signal);
  finish(selected.dir, 37);
  expect(JSON.parse((await waiting).contentItems[0].text)).toMatchObject({ terminal: true, code: 37 });
});

test("completion observation refuses a selected parent replaced during the wait", async () => {
  const f = fixture(), selected = fixture(false, f.root), foreign = fixture();
  finish(foreign.dir, 99);
  const waiting = runGateCheckTool({ log: selected.log, reason: "selected owned recording" }, f.binding, new AbortController().signal);
  fs.renameSync(selected.root, `${selected.root}.retained`);
  fs.symlinkSync(foreign.root, selected.root, "dir");
  // Wake the watcher on the original directory while its pathname is foreign.
  finish(path.join(`${selected.root}.retained`, "check.log.gate"), 37);
  const answer = await waiting;
  expect(answer.success).toBe(false);
  expect(answer.contentItems[0].text).toContain("Check result unknown");
  fs.unlinkSync(selected.root);
  fs.renameSync(`${selected.root}.retained`, selected.root);
  const restored = await runGateCheckTool({ log: selected.log, reason: "restored owned recording" }, f.binding, new AbortController().signal);
  expect(JSON.parse(restored.contentItems[0].text)).toMatchObject({ terminal: true, code: 37 });
});
