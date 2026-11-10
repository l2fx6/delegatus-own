import { afterAll, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { mergePullRequest, parseArgs, systemPorts, type Ports, type PullRequest } from "./merge-pr";

const HEAD = "a".repeat(40);
const OTHER = "b".repeat(40);
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "merge-pr-tests-"));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

function ports(pr: Partial<PullRequest>, options: { checkoutHead?: string; dirty?: boolean; gate?: number } = {}) {
  const calls: string[] = [];
  const view: PullRequest = { number: 7, state: "OPEN", isDraft: false, baseRefName: "main", headRefOid: HEAD, ...pr };
  const value: Ports = {
    gh(args) {
      calls.push(`gh ${args.join(" ")}`);
      return args[1] === "view" ? JSON.stringify(view) : "";
    },
    git(_cwd, args) {
      if (args[0] === "rev-parse") return { ok: true, out: options.checkoutHead ?? OTHER };
      if (args[0] === "status") return { ok: true, out: options.dirty ? "?? scratch.txt" : "" };
      return { ok: true, out: "" };
    },
    gate(cwd, head) { calls.push(`gate ${cwd} ${head}`); return options.gate ?? 0; },
    checkout(_root, head, number) { calls.push(`checkout ${head} ${number}`); return "/merge-7"; },
    release(_root, dir) { calls.push(`release ${dir}`); },
    say: () => {},
  };
  return { value, calls };
}

test("the gate runs on the forge's head and the merge names that head", () => {
  const { value, calls } = ports({});
  expect(mergePullRequest("/repo", parseArgs(["7"]), value)).toBe(0);
  expect(calls).toEqual([
    "gh pr view 7 --json number,state,isDraft,baseRefName,headRefOid,url",
    `checkout ${HEAD} 7`,
    `gate /merge-7 ${HEAD}`,
    "release /merge-7",
    `gh pr merge 7 --squash --match-head-commit ${HEAD}`,
  ]);
});

test("a clean checkout already at the head is checked in place", () => {
  const { value, calls } = ports({}, { checkoutHead: HEAD });
  expect(mergePullRequest("/repo", parseArgs(["#7", "--repo", "owner/name"]), value)).toBe(0);
  expect(calls.filter(call => call.startsWith("checkout") || call.startsWith("release"))).toEqual([]);
  expect(calls).toContain(`gate /repo ${HEAD}`);
  expect(calls.at(-1)).toBe(`gh pr merge 7 --repo owner/name --squash --match-head-commit ${HEAD}`);
});

test("a dirty checkout at the head is not mistaken for the head", () => {
  const { value, calls } = ports({}, { checkoutHead: HEAD, dirty: true });
  mergePullRequest("/repo", parseArgs(["7"]), value);
  expect(calls).toContain(`gate /merge-7 ${HEAD}`);
});

test("a refused or verdictless gate merges nothing and keeps its exit code", () => {
  for (const code of [1, 75]) {
    const { value, calls } = ports({}, { gate: code });
    expect(mergePullRequest("/repo", parseArgs(["7"]), value)).toBe(code);
    expect(calls.some(call => call.startsWith("gh pr merge"))).toBeFalse();
    expect(calls).toContain("release /merge-7");
  }
});

test("a dry run checks and does not merge", () => {
  const { value, calls } = ports({});
  expect(mergePullRequest("/repo", parseArgs(["7", "--dry-run"]), value)).toBe(0);
  expect(calls).toContain(`gate /merge-7 ${HEAD}`);
  expect(calls.some(call => call.startsWith("gh pr merge"))).toBeFalse();
});

test("closed, draft and non-main pull requests are refused before any check", () => {
  for (const pr of [{ state: "MERGED" }, { state: "CLOSED" }, { isDraft: true }, { baseRefName: "develop" }, { headRefOid: "" }]) {
    const { value, calls } = ports(pr);
    expect(mergePullRequest("/repo", parseArgs(["7"]), value)).toBe(1);
    expect(calls).toEqual(["gh pr view 7 --json number,state,isDraft,baseRefName,headRefOid,url"]);
  }
});

test("arguments are validated", () => {
  expect(parseArgs(["12", "--method", "rebase"]).method).toBe("rebase");
  expect(() => parseArgs([])).toThrow("usage");
  expect(() => parseArgs(["1", "--method", "fast"])).toThrow("--method");
  expect(() => parseArgs(["1", "--repo", "not a repo"])).toThrow("--repo");
  expect(() => parseArgs(["1", "2"])).toThrow("unknown argument 2");
});

test("an expected head that is not the forge's head checks and merges nothing", () => {
  const { value, calls } = ports({});
  expect(mergePullRequest("/repo", parseArgs(["7", "--expect-head", OTHER]), value)).toBe(1);
  expect(calls).toEqual(["gh pr view 7 --json number,state,isDraft,baseRefName,headRefOid,url"]);
});

test("an expected head equal to the forge's head runs the gate on it", () => {
  const { value, calls } = ports({});
  expect(mergePullRequest("/repo", parseArgs(["7", "--dry-run", "--expect-head", HEAD]), value)).toBe(0);
  expect(calls).toContain(`gate /merge-7 ${HEAD}`);
  expect(() => parseArgs(["7", "--expect-head", "abc"])).toThrow("--expect-head");
});

test("--reclaim is an opt-in flag, off by default", () => {
  expect(parseArgs(["7"]).reclaim).toBeUndefined();
  expect(parseArgs(["7", "--reclaim"]).reclaim).toBe(true);
});

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" } });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

/** A checkout whose origin carries a pull request head, as the forge publishes it. */
function fixtureRepo(): { root: string; head: string } {
  const base = fs.mkdtempSync(path.join(scratch, "case-"));
  const origin = path.join(base, "origin.git");
  const root = path.join(base, "repo");
  git(base, "init", "--bare", "--quiet", origin);
  fs.mkdirSync(root);
  git(root, "init", "--quiet", "-b", "main");
  fs.writeFileSync(path.join(root, "file.txt"), "one\n");
  git(root, "add", "file.txt");
  git(root, "commit", "--quiet", "-m", "one");
  git(root, "remote", "add", "origin", origin);
  const head = git(root, "rev-parse", "HEAD");
  git(root, "push", "--quiet", "origin", `${head}:refs/pull/7/head`);
  fs.mkdirSync(path.join(root, "node_modules"));
  return { root, head };
}

const SCRIPT = path.join(import.meta.dir, "merge-pr.ts");

/** A real merge-pr process that made the gate's checkout and holds it until killed. */
async function startGatingRun(root: string, head: string): Promise<{ pid: number; dir: string; kill(): Promise<void> }> {
  const code = `import { systemPorts } from ${JSON.stringify(SCRIPT)}; console.log(systemPorts.checkout(process.argv[1], process.argv[2], 7)); setInterval(() => {}, 1000);`;
  const child = spawn("bun", ["-e", code, root, head], { stdio: ["ignore", "pipe", "inherit"] });
  const dir = await new Promise<string>((resolve, reject) => {
    child.stdout.once("data", data => resolve(String(data).trim()));
    child.once("exit", status => reject(new Error(`gating run exited ${status} before it made its checkout`)));
  });
  child.stdout.destroy();
  const exited = new Promise<void>(resolve => child.once("exit", () => resolve()));
  return { pid: child.pid!, dir, async kill() { child.kill("SIGKILL"); await exited; } };
}

test("after a gate killed mid-run left its checkout behind, a manual retry still refuses but an unattended one reclaims it and reaches the gate again", async () => {
  const { root, head } = fixtureRepo();
  const run = await startGatingRun(root, head);
  const first = run.dir;
  fs.writeFileSync(path.join(first, "gate-scratch.txt"), "left by the killed gate");
  await run.kill();
  // The killed run never reached `release`, so the checkout and its worktree record remain.
  expect(() => systemPorts.checkout(root, head, 7)).toThrow("already exists");
  const second = systemPorts.checkout(root, head, 7, true);
  expect(second).toBe(first);
  expect(fs.existsSync(path.join(second, "gate-scratch.txt"))).toBe(false);
  expect(git(second, "rev-parse", "HEAD")).toBe(head);
  systemPorts.release(root, second);
  const dead = await startGatingRun(root, head);
  await dead.kill();
  const gates: string[] = [];
  const view: PullRequest = { number: 7, state: "OPEN", isDraft: false, baseRefName: "main", headRefOid: head };
  const live: Ports = { ...systemPorts, gh: () => JSON.stringify(view), git: (cwd, args) => systemPorts.git(cwd, args), gate: dir => { gates.push(dir); return 0; }, say: () => {} };
  fs.writeFileSync(path.join(root, "dirty.txt"), "keeps the retry out of the in-place shortcut");
  expect(mergePullRequest(root, parseArgs(["7", "--dry-run", "--reclaim"]), live)).toBe(0);
  expect(gates).toEqual([first]);
  expect(fs.existsSync(first)).toBe(false);
  // Released cleanly: another unattended retry has nothing to reclaim and still works.
  expect(systemPorts.checkout(root, head, 7, true)).toBe(first);
  systemPorts.release(root, first);
});

test("a reclaim never removes the checkout of a merge-pr run that is still alive, and neither run is broken", async () => {
  const { root, head } = fixtureRepo();
  const run = await startGatingRun(root, head);
  try {
    fs.writeFileSync(path.join(run.dir, "gate-scratch.txt"), "the live gate's work");
    expect(() => systemPorts.checkout(root, head, 7, true)).toThrow("another merge-pr run is gating #7");
    expect(fs.readFileSync(path.join(run.dir, "gate-scratch.txt"), "utf8")).toBe("the live gate's work");
    const gates: string[] = [];
    const view: PullRequest = { number: 7, state: "OPEN", isDraft: false, baseRefName: "main", headRefOid: head };
    const live: Ports = { ...systemPorts, gh: () => JSON.stringify(view), gate: dir => { gates.push(dir); return 0; }, say: () => {} };
    fs.writeFileSync(path.join(root, "dirty.txt"), "keeps the retry out of the in-place shortcut");
    expect(() => mergePullRequest(root, parseArgs(["7", "--dry-run", "--expect-head", head, "--reclaim"]), live)).toThrow("another merge-pr run is gating #7");
    expect(gates).toEqual([]);
    expect(fs.existsSync(path.join(run.dir, "gate-scratch.txt"))).toBe(true);
    expect(git(root, "worktree", "list")).toContain("merge-7");
  } finally {
    await run.kill();
  }
  // Once its owner is gone the same call reclaims it.
  expect(systemPorts.checkout(root, head, 7, true)).toBe(run.dir);
  systemPorts.release(root, run.dir);
});

test("a dead owner's checkout directory deleted by hand does not block the next unattended run", async () => {
  const { root, head } = fixtureRepo();
  const run = await startGatingRun(root, head);
  await run.kill();
  fs.rmSync(run.dir, { recursive: true, force: true });
  expect(systemPorts.checkout(root, head, 7, true)).toBe(run.dir);
  systemPorts.release(root, run.dir);
});

test("a checkout with no recorded merge-pr owner is not reclaimed", () => {
  const { root, head } = fixtureRepo();
  const dir = path.join(path.dirname(root), `${path.basename(root)}-merge-7`);
  git(root, "worktree", "add", "--detach", dir, head);
  fs.writeFileSync(path.join(dir, "mine.txt"), "an operator's checkout");
  expect(() => systemPorts.checkout(root, head, 7, true)).toThrow("no recorded merge-pr owner");
  expect(fs.readFileSync(path.join(dir, "mine.txt"), "utf8")).toBe("an operator's checkout");
});

test("a reclaim never removes a directory that is not a worktree of this repository", () => {
  const { root, head } = fixtureRepo();
  const dir = path.join(path.dirname(root), `${path.basename(root)}-merge-7`);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "mine.txt"), "someone else's data");
  expect(() => systemPorts.checkout(root, head, 7, true)).toThrow();
  expect(fs.readFileSync(path.join(dir, "mine.txt"), "utf8")).toBe("someone else's data");
});
