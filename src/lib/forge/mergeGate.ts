import fs from "node:fs";
import path from "node:path";
import { realExec } from "@/lib/workflows/provision";

/*
 * The pre-merge gate on the exact head the runner is about to merge. The gate
 * is the repository's own `scripts/merge-pr.ts --dry-run`, the check
 * `bun scripts/merge-pr.ts <n>` runs before a manual merge. It takes a
 * while, so the runner starts it as a background job and reads its standing
 * on each sweep instead of waiting inside a sweep.
 */

export interface MergeGateRequest { laneId: string; repoDir: string; repository: string; prNumber: number; head: string }
export type MergeGateVerdict = { ok: true; skipped?: true } | { ok: false; reason: string };
export type MergeGate = (request: MergeGateRequest) => Promise<MergeGateVerdict>;
export type GateStanding = { kind: "running" } | { kind: "passed" } | { kind: "refused"; reason: string };

export const MERGE_GATE_BUDGET_MS = 35 * 60_000;
export const GATE_PASS_TTL_MS = 30 * 60_000;
const MAX_JOBS = 32;

interface Job { verdict: MergeGateVerdict | null; finishedAt: number }

/** Jobs keyed by lane, attempt and head: a head gets one gate per explicit retry, never an automatic one. */
export class MergeGateJobs {
  private readonly jobs = new Map<string, Job>();
  standing(key: string, now: number): GateStanding | null {
    const job = this.jobs.get(key);
    if (!job) return null;
    if (!job.verdict) return { kind: "running" };
    if (job.verdict.ok && now - job.finishedAt > GATE_PASS_TTL_MS) { this.jobs.delete(key); return null; }
    return job.verdict.ok ? { kind: "passed" } : { kind: "refused", reason: job.verdict.reason };
  }
  /** `clock` stamps the verdict, so a pass ages from its answer and never from when its gate started. */
  start(key: string, run: () => Promise<MergeGateVerdict>, clock: () => number, done: () => void): void {
    if (this.jobs.has(key)) return;
    const job: Job = { verdict: null, finishedAt: 0 };
    this.jobs.set(key, job);
    for (const [name, other] of this.jobs) {
      if (this.jobs.size <= MAX_JOBS) break;
      if (other.verdict && name !== key) this.jobs.delete(name);
    }
    let started: Promise<MergeGateVerdict>;
    try { started = run(); } catch (error) { started = Promise.reject(error); }
    started.then(verdict => { job.finishedAt = clock(); job.verdict = verdict; }, (error: unknown) => {
      job.finishedAt = clock();
      const code = (error as { code?: unknown } | null)?.code;
      job.verdict = { ok: false, reason: `the merge gate could not run (${typeof code === "string" && /^[A-Za-z0-9_]{1,40}$/.test(code) ? code : "error"})` };
    }).finally(done);
  }
  /** Forgets one lane's jobs once its merge is settled. */
  forget(laneId: string): void { for (const key of this.jobs.keys()) if (key.startsWith(`${laneId}:`)) this.jobs.delete(key); }
  get size(): number { return this.jobs.size; }
}

const host = globalThis as typeof globalThis & { __llvMergeGateJobs?: MergeGateJobs };
export const mergeGateJobs: MergeGateJobs = host.__llvMergeGateJobs ??= new MergeGateJobs();

/** One line naming why the gate gave no pass; never a path from its output. */
export function gateRefusalDetail(code: number | null, output: string): string {
  if (code === null) return `it did not finish in ${MERGE_GATE_BUDGET_MS / 60_000} min, so nothing was merged`;
  if (code === 75) return "it had no verdict (CPU queue or time budget); retry when the machine is quieter";
  const lines = output.split("\n").map(line => line.trim()).filter(line => /^(?:pre-merge|merge-pr): /.test(line)).slice(-2)
    .map(line => line.replace(/(?:\/[\w.@+~-]+){2,}/g, "<path>"));
  return `${lines.length ? lines.join("; ") : `it exited ${code}`}`.slice(0, 280);
}

/** The repository's gate on `head`. A repository without the merge script has no gate to run. */
export async function runRepositoryGate(request: MergeGateRequest, exec: typeof realExec = realExec): Promise<MergeGateVerdict> {
  if (!fs.existsSync(request.repoDir)) return { ok: false, reason: "the repository checkout is missing, so its gate cannot run" };
  if (!fs.existsSync(path.join(request.repoDir, "scripts/merge-pr.ts")) || !fs.existsSync(path.join(request.repoDir, "scripts/local-gate.ts"))) return { ok: true, skipped: true };
  const { pipelinePublicationHookEnv } = await import("@/lib/pipelines/git");
  const result = await exec("bun", ["scripts/merge-pr.ts", String(request.prNumber), "--repo", request.repository, "--dry-run", "--expect-head", request.head, "--reclaim"],
    request.repoDir, pipelinePublicationHookEnv(), { timeoutMs: MERGE_GATE_BUDGET_MS });
  if (result.code === 0) return { ok: true };
  return { ok: false, reason: gateRefusalDetail(result.code, `${result.stderr}\n${result.stdout}`) };
}
