import { afterAll, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { GATE_PASS_TTL_MS, MERGE_GATE_BUDGET_MS, MergeGateJobs, gateRefusalDetail, runRepositoryGate, type MergeGateRequest, type MergeGateVerdict } from "./mergeGate";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "merge-gate-tests-"));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const HEAD = "a".repeat(40);
const request = (repoDir: string): MergeGateRequest => ({ laneId: "lane-1", repoDir, repository: "acme/widgets", prNumber: 11, head: HEAD });
const settle = () => new Promise<void>(resolve => setTimeout(resolve, 0));
function deferred() {
  let resolve!: (verdict: MergeGateVerdict) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<MergeGateVerdict>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}
function repo(scripts: boolean): string {
  const dir = fs.mkdtempSync(path.join(root, "repo-"));
  if (scripts) {
    fs.mkdirSync(path.join(dir, "scripts"));
    fs.writeFileSync(path.join(dir, "scripts/merge-pr.ts"), "");
    fs.writeFileSync(path.join(dir, "scripts/local-gate.ts"), "");
  }
  return dir;
}

test("a gate job runs once per key, reads as running until it answers, then as passed until the pass expires", async () => {
  const jobs = new MergeGateJobs();
  const run = deferred();
  let runs = 0;
  let woken = 0;
  expect(jobs.standing("k", 0)).toBeNull();
  jobs.start("k", () => { runs += 1; return run.promise; }, () => 0, () => { woken += 1; });
  jobs.start("k", () => { runs += 1; return run.promise; }, () => 0, () => { woken += 1; });
  expect(runs).toBe(1);
  expect(jobs.standing("k", 1)).toEqual({ kind: "running" });
  run.resolve({ ok: true });
  await settle();
  expect(woken).toBe(1);
  expect(jobs.standing("k", 1000)).toEqual({ kind: "passed" });
  // An old pass is never trusted: the same key starts a fresh gate.
  expect(jobs.standing("k", GATE_PASS_TTL_MS + 1)).toBeNull();
});

test("a pass ages from its verdict, so a slow gate's pass is merged on and an aged pass reruns the gate exactly once", async () => {
  let clock = 0;
  const jobs = new MergeGateJobs();
  const run = deferred();
  let runs = 0;
  jobs.start("k", () => { runs += 1; return run.promise; }, () => clock, () => {});
  // The gate takes longer than the pass lifetime itself (a slow gate or a long CPU queue).
  clock = GATE_PASS_TTL_MS + 60_000;
  expect(jobs.standing("k", clock)).toEqual({ kind: "running" });
  run.resolve({ ok: true });
  await settle();
  // The next sweep, a poll later, sees a fresh pass and nothing starts a second gate.
  clock += 5_000;
  expect(jobs.standing("k", clock)).toEqual({ kind: "passed" });
  jobs.start("k", () => { runs += 1; return deferred().promise; }, () => clock, () => {});
  expect(runs).toBe(1);
  // A pass that waited out its own lifetime is dropped; the gate then starts once and stays running.
  clock += GATE_PASS_TTL_MS;
  expect(jobs.standing("k", clock)).toBeNull();
  const second = deferred();
  jobs.start("k", () => { runs += 1; return second.promise; }, () => clock, () => {});
  jobs.start("k", () => { runs += 1; return second.promise; }, () => clock, () => {});
  expect(runs).toBe(2);
  expect(jobs.standing("k", clock + 1)).toEqual({ kind: "running" });
});

test("a refusal stays refused for its key, so nothing retries it by itself", async () => {
  const jobs = new MergeGateJobs();
  jobs.start("k", async () => ({ ok: false, reason: "pre-merge: lint failed" }), () => 0, () => {});
  await settle();
  expect(jobs.standing("k", GATE_PASS_TTL_MS * 10)).toEqual({ kind: "refused", reason: "pre-merge: lint failed" });
  expect(jobs.standing("k2", 0)).toBeNull();
});

test("a gate that throws is a refusal naming the error code, never a pass", async () => {
  const jobs = new MergeGateJobs();
  jobs.start("a", () => Promise.reject(Object.assign(new Error("spawn failed at /srv/fixture/x"), { code: "ENOENT" })), () => 0, () => {});
  jobs.start("b", () => { throw new Error("sync failure with /srv/fixture/y"); }, () => 0, () => {});
  await settle();
  expect(jobs.standing("a", 1)).toEqual({ kind: "refused", reason: "the merge gate could not run (ENOENT)" });
  expect(jobs.standing("b", 1)).toEqual({ kind: "refused", reason: "the merge gate could not run (error)" });
});

test("finished jobs are bounded and a lane's jobs can be forgotten", async () => {
  const jobs = new MergeGateJobs();
  for (let index = 0; index < 100; index++) jobs.start(`lane-${index}:0:h`, async () => ({ ok: true }), () => 0, () => {});
  await settle();
  jobs.start("lane-x:0:h", async () => ({ ok: true }), () => 0, () => {});
  expect(jobs.size).toBeLessThanOrEqual(33);
  jobs.forget("lane-x");
  expect(jobs.standing("lane-x:0:h", 0)).toBeNull();
});

test("refusal detail names the failing step without paths, the budget or the missing verdict", () => {
  expect(gateRefusalDetail(null, "")).toContain(`${MERGE_GATE_BUDGET_MS / 60_000} min`);
  expect(gateRefusalDetail(75, "")).toContain("no verdict");
  const detail = gateRefusalDetail(1, "noise\npre-merge: lint failed\nmerge-pr: refusing to merge #11 (see /srv/fixture/work/repo/log.txt)\n");
  expect(detail).toBe("pre-merge: lint failed; merge-pr: refusing to merge #11 (see <path>)");
  expect(gateRefusalDetail(2, "nothing useful")).toBe("it exited 2");
});

test("the repository's gate runs as a dry run on the exact head and passes on exit 0", async () => {
  const dir = repo(true);
  const calls: Array<{ command: string; args: string[]; cwd: string | undefined; timeoutMs: number | undefined }> = [];
  const verdict = await runRepositoryGate(request(dir), async (command, args, cwd, _env, options) => {
    calls.push({ command, args, cwd, timeoutMs: options?.timeoutMs });
    return { code: 0, stdout: "", stderr: "" };
  });
  expect(verdict).toEqual({ ok: true });
  expect(calls).toEqual([{ command: "bun", args: ["scripts/merge-pr.ts", "11", "--repo", "acme/widgets", "--dry-run", "--expect-head", HEAD, "--reclaim"], cwd: dir, timeoutMs: MERGE_GATE_BUDGET_MS }]);
});

test.each([0, 1, 75])("the built-in dry run reaches local-gate pre-merge and preserves exit %s without merging", async code => {
  const dir = repo(true);
  // Use the real merge script and its real gate subprocess with offline forge
  // and git ports. Only the repository's expensive local gate is a fixture.
  const script = path.resolve(import.meta.dir, "../../../scripts/merge-pr.ts");
  fs.writeFileSync(path.join(dir, "scripts/merge-pr.ts"), `
    import { mergePullRequest, parseArgs, systemPorts } from ${JSON.stringify(script)};
    const head = ${JSON.stringify(HEAD)};
    process.exit(mergePullRequest(process.cwd(), parseArgs(process.argv.slice(2)), {
      ...systemPorts,
      gh(args) {
        if (args[1] !== "view") throw new Error("dry run attempted a forge write");
        return JSON.stringify({ number: 11, state: "OPEN", isDraft: false, baseRefName: "main", headRefOid: head });
      },
      git(_cwd, args) { return { ok: true, out: args[0] === "rev-parse" ? head : "" }; },
    }));
  `);
  fs.writeFileSync(path.join(dir, "scripts/local-gate.ts"), `
    import fs from "node:fs";
    fs.writeFileSync("gate-receipt.json", JSON.stringify({ args: process.argv.slice(2), head: process.env.LLV_GATE_PUSH_HEAD }));
    process.exit(${code});
  `);
  const verdict = await runRepositoryGate(request(dir));
  expect(JSON.parse(fs.readFileSync(path.join(dir, "gate-receipt.json"), "utf8"))).toEqual({ args: ["pre-merge"], head: HEAD });
  expect(verdict.ok).toBe(code === 0);
  if (code === 75) expect(verdict).toMatchObject({ reason: expect.stringContaining("no verdict") });
});

test("a failing, timed out or unavailable gate refuses; a repository with no gate scripts has none to run", async () => {
  const dir = repo(true);
  expect(await runRepositoryGate(request(dir), async () => ({ code: 1, stdout: "", stderr: "pre-merge: tests failed" }))).toEqual({ ok: false, reason: "pre-merge: tests failed" });
  const timedOut = await runRepositoryGate(request(dir), async () => ({ code: null, stdout: "", stderr: "" }));
  expect(timedOut.ok).toBe(false);
  expect(await runRepositoryGate(request(dir), async () => ({ code: 75, stdout: "", stderr: "" }))).toMatchObject({ ok: false });
  expect(await runRepositoryGate(request(path.join(root, "gone")), async () => { throw new Error("must not run"); })).toMatchObject({ ok: false });
  expect(await runRepositoryGate(request(repo(false)), async () => { throw new Error("must not run"); })).toEqual({ ok: true, skipped: true });
});
