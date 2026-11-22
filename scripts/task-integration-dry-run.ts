/** Read-only calibration over a copied state directory. Never imports a state writer. */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { Database } from "bun:sqlite";
import type { AutoMergePorts } from "../src/lib/forge/autoMerge";
import type { Pipeline } from "../src/lib/pipelines/types";
import type { BoardTask } from "../src/lib/tasks/types";

const arg = (name: string) => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const state = process.env.LLV_STATE_DIR;
if (!state || process.env.LLV_STATE_OWNER || !arg("baseline") || !arg("repositories") || !arg("output")) throw Error("Use isolated state without an owner, a baseline export, repository map and output");
const scratch = fs.realpathSync(path.dirname(process.env.TMPDIR!));
const inScratch = (directory: string) => fs.realpathSync(directory).startsWith(scratch + path.sep);
if (![state, process.env.HOME!, process.env.XDG_CONFIG_HOME!].every(inScratch)) throw Error("State, HOME and config must be separate copies inside the parent of TMPDIR");
const { taskCompletion } = await import("../src/lib/pipelines/taskFinish");
const { observeTaskLandings } = await import("../src/lib/forge/taskLanding");
const { lanePullRequest } = await import("../src/lib/forge/resolve");
const baseline = await import(path.join(arg("baseline")!, "src/lib/pipelines/taskFinish.ts"));
const db = new Database(path.join(state, "state.sqlite"), { readonly: true });
db.exec("PRAGMA query_only=ON");
const raw = db.query<{ collection: string; value_json: string }, []>("SELECT collection,value_json FROM state_rows WHERE collection IN ('tasks','pipelines','pipelines_archive') ORDER BY collection,row_key").all();
db.close();
const inputSha256 = createHash("sha256").update(JSON.stringify(raw)).digest("hex");
const tasks = raw.filter(r => r.collection === "tasks").map(r => JSON.parse(r.value_json) as BoardTask).filter(t => !!t.id && !!t.project);
const repositories = JSON.parse(fs.readFileSync(arg("repositories")!, "utf8")) as Record<string, string>;
if (!Object.values(repositories).every(inScratch)) throw Error("Git repositories must be scratch copies");
let rows = raw.filter(r => r.collection !== "tasks").map(r => JSON.parse(r.value_json) as Pipeline).filter(l => !!l.id);
for (const lane of rows) {
  const mapped = repositories[lane.repoDir];
  if (!mapped) throw Error("Every recorded repository must have a scratch copy");
  lane.repoDir = mapped;
  if (lane.taskLanding) lane.taskLanding.repository = mapped;
}
const project = tasks.find(t => t.key === "DLG-50")!.project;
const selected = tasks.filter(t => t.project === project).sort((a,b) => (a.key ?? a.id).localeCompare(b.key ?? b.id, "en", { numeric: true }));
const capturedAt = new Date().toISOString();
let now = Date.parse(capturedAt), reads = 0, writes = 0;
const responses = new Map<string, string>();
const unavailable = new Set<string>();
const run: AutoMergePorts["run"] = async args => {
  const key = JSON.stringify(args);
  if (unavailable.has(key)) throw Error("Forge observation unavailable");
  if (!responses.has(key)) {
    reads++;
    try { responses.set(key, execFileSync("gh", args, { cwd: process.cwd(), encoding: "utf8", timeout: 30000, stdio: ["ignore", "pipe", "pipe"] })); }
    catch { unavailable.add(key); throw Error("Forge observation unavailable"); }
  }
  return responses.get(key)!;
};
const projection = (task: BoardTask, lanes: Pipeline[], evaluate: typeof taskCompletion) => {
  const value = evaluate(task, lanes, { now, prState: l => l.merge?.state === "merged" || l.taskLanding?.source === "pr" ? "merged" : lanePullRequest(l) ? "unknown" : null });
  return { completionBasis: value.completionBasis, column: value.column, status: value.status, outstanding: value.outstanding.map(l => l.id).sort() };
};
const excluded = arg("exclude-lane");
// The active repair lane is linked to the historical examples as context. Show
// both the actual snapshot and calibration without that newly started work.
const history = () => rows.filter(l => l.id !== excluded);
const repairAttempts = rows.find(l => l.id === excluded)?.runs.flatMap(r => r.attempts) ?? [];
const calibrationTask = (task: BoardTask): BoardTask => ({ ...task, assignments: task.assignments.filter(a => !repairAttempts.some(attempt => a.launchId && a.launchId === attempt.launchId || a.conversationId && a.conversationId === attempt.conversationId)) });
const before = new Map(selected.map(t => [t.id, projection(calibrationTask(t), history(), baseline.taskCompletion)]));
const snapshotBefore = new Map(selected.map(t => [t.id, projection(t, rows, baseline.taskCompletion)]));
const ports: Pick<AutoMergePorts, "loadPipelines" | "now" | "pullRequestOf" | "run" | "mutate" | "cachedState"> = {
  loadPipelines: () => rows, now: () => now, pullRequestOf: lanePullRequest, run,
  cachedState: (repo, number) => rows.some(l => { const pr = lanePullRequest(l); return pr?.repository === repo && pr.number === number && l.merge?.state === "merged"; }) ? "merged" : null,
  mutate: async (id, change) => { const copy = structuredClone(rows.find(l => l.id === id)!); if (!change(copy)) return false; rows = rows.map(l => l.id === id ? copy : l); writes++; return true; },
};
const initialRows = structuredClone(rows);
const sand = tasks.find(t => t.key === "SND-18");
const taskScope = new Set([...selected.map(t => t.id), ...(sand ? [sand.id] : [])]);
const included = new Set(rows.filter(l => l.taskIds.some(id => taskScope.has(id))).map(l => l.id));
// Retain off-task branch parents needed to resolve the recorded integration base.
for (let expanded = true; expanded;) {
  expanded = false;
  for (const child of rows.filter(l => included.has(l.id))) for (const parent of rows) {
    if (!included.has(parent.id) && parent.repoDir === child.repoDir && parent.branch === child.baseBranch) { included.add(parent.id); expanded = true; }
  }
}
let observationRows = rows.filter(l => included.has(l.id));
ports.loadPipelines = () => observationRows;
const mutate = ports.mutate;
ports.mutate = async (id, change) => { const saved = await mutate(id, change); if (saved) observationRows = rows.filter(l => included.has(l.id)); return saved; };
let passes = 0;
// Two observation epochs allow original obligations to see successors certified
// later in the first epoch. A failed observation is retried once, not 100 times.
for (let epoch = 0; epoch < 2; epoch++) {
  for (let i = 0; i < Math.ceil(observationRows.length / 2) + 3; i++) {
    await observeTaskLandings(ports as AutoMergePorts, id => tasks.find(t => t.id === id)); passes++;
  }
  now += 31000;
}
const finalDb = new Database(path.join(state, "state.sqlite"), { readonly: true });
finalDb.exec("PRAGMA query_only=ON");
const unchanged = createHash("sha256").update(JSON.stringify(finalDb.query("SELECT collection,value_json FROM state_rows WHERE collection IN ('tasks','pipelines','pipelines_archive') ORDER BY collection,row_key").all())).digest("hex") === inputSha256;
finalDb.close();
const result = selected.map(t => ({ task: t.key, before: before.get(t.id), after: projection(calibrationTask(t), history(), taskCompletion),
  currentSnapshot: { before: snapshotBefore.get(t.id), after: projection(t, rows, taskCompletion) } }));
const named = ["DLG-47", "DLG-48", "DLG-21", "DLG-24", "DLG-28", "DLG-1"];
const checks = {
  copiedTaskAndLaneRowsUnchanged: unchanged,
  namedDeliveriesMerged: named.every(key => result.find(r => r.task === key)?.after.completionBasis === "merged"),
  closedImplementationIsCode: result.find(r => r.task === "DLG-19")?.after.completionBasis === "merged",
  codeDoneHasProof: selected.every(t => { const p = taskCompletion(calibrationTask(t), history()); return p.column !== "done" || ["operator", "no-code", "legacy"].includes(p.completionBasis) || p.outstanding.length === 0; }),
};
const implementationFiles = ["scripts/task-integration-dry-run.ts", "src/lib/forge/taskLanding.ts", "src/lib/forge/autoMerge.ts", "src/lib/forge/workLinks.ts", "src/lib/links/taskWire.ts", "src/lib/mcp/bindings.ts", "src/lib/mcp/taskCompletionSelection.ts", "src/lib/pipelines/approvedContinuation.ts", "src/lib/pipelines/taskFinish.ts", "src/lib/pipelines/types.ts", "src/lib/pipelines/store.ts", "src/lib/tasks/commands.ts", "src/lib/tasks/doneMeansMergedMigration.ts"];
const implementation = Object.fromEntries(implementationFiles.map(file => [file, createHash("sha256").update(fs.readFileSync(file)).digest("hex")]));
const evidence = { implementation, schemaVersion: 1, capturedAt, baseline: "c63761a2d30feaa2497582b39adf19051c5d6a67", sourceTree: createHash("sha256").update(JSON.stringify(implementation)).digest("hex"), inputSha256,
  procedure: "SQLite read-only backup of machine state; isolated HOME, XDG_CONFIG_HOME, TMPDIR, LLV_STATE_DIR; no LLV_STATE_OWNER. Evaluate baseline and changed code on the same copied rows. Reconcile only in memory, with read-only forge observations and scratch Git repositories. No task writes or manual verifier.",
  exclusions: { stateCopy: ["scratch", "evidence", "backups", "runtime-images", "sockets"], calibrationLane: excluded, reason: "The active repair lane links the historical examples as context; currentSnapshot retains it and its implementation hold. Historical calibration excludes only that lane and its own attempt assignments." },
  reconciliation: { passes, observationEpochs: 2, retryClockStepMs: 31000, forgeReads: reads, inMemoryReceipts: writes, performanceClaim: false },
  checks, tasks: result, additionalBoard: sand ? { task: "SND-18", before: projection(sand, initialRows, baseline.taskCompletion), after: projection(sand, rows, taskCompletion) } : null,
};
fs.writeFileSync(arg("output")!, JSON.stringify(evidence, null, 2) + "\n");
process.stdout.write(JSON.stringify({ checks, tasks: result.map(r => ({ task: r.task, before: r.before, after: r.after })), additionalBoard: evidence.additionalBoard }) + "\n");
if (arg("debug")) fs.writeFileSync(arg("debug")!, JSON.stringify(rows));
if (Object.values(checks).some(v => !v)) process.exitCode = 1;
