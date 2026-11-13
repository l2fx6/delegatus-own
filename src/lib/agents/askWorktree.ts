import fs from "node:fs";
import path from "node:path";

import { repositoryCommitIdentity } from "@/lib/git/repositoryCommitIdentity";
import { readWorktreeProvenance, recordWorktreeProvenance } from "@/lib/pipelines/worktreeProvenance";
import type { ExecPort, ExecResult } from "@/lib/workflows/provision";

import { askWorktreeIdentity } from "./askWorktreePath";

export { agentNameSlug, ASK_RUN_ID, askWorktreeFromPath, askWorktreeIdentity } from "./askWorktreePath";

/**
 * The checkout of a Work ask (docs/design/agents-entity.md §6.3): a fresh git
 * worktree of the asking project's repository, in the pipelines' sibling
 * layout, `<repo>-agent-<run id>`, on its own branch `agent/<agent slug>-<run
 * id>`, started from the commit the caller's checkout is on (or the
 * repository's default branch when the caller runs outside a checkout).
 *
 * The path names its repository: strip `-agent-<run id>` from the folder's
 * name and the rest is the main checkout beside it. So the scanner groups an
 * ask's run under its project by path alone, live or after the checkout is
 * deleted (`askWorktreeFromPath`, wired into `projectInfoFromCwd`), the way
 * AGENTS.md asks of every new worktree layout. The run id's exact shape
 * (`ask_` and 24 hex digits) is what keeps an ordinary folder that happens to
 * contain `-agent-` from being read as one.
 *
 * Everything here acts only on what an ask created: a checkout is removed only
 * when its git registration carries this run's `agent-ask` provenance, or,
 * once its folder is gone, when git still registers exactly this path on this
 * ask's branch; a branch is deleted only by compare-and-swap against the tip
 * this module read.
 */

/** A run's git commands; worktree add and the settle commit can take a while on a large checkout. */
export const ASK_GIT_TIMEOUT_MS = 5 * 60_000;
/** What the answer lists of an ask's commits and changed files; the totals are always exact. */
export const ASK_ANSWER_COMMITS_MAX = 50;
export const ASK_ANSWER_FILES_MAX = 200;

export interface AskWorkPlan {
  /** The main checkout of the asking project's repository. */
  repoDir: string;
  worktreeDir: string;
  branch: string;
  baseCommit: string;
  /** Where the base came from: the caller's own checkout, or the default branch. */
  baseSource: "caller" | "default-branch";
}

export interface AskWorkSettlement {
  head: string;
  commits: string[];
  commitCount: number;
  filesChanged: string[];
  fileCount: number;
}

export interface AskWorkBasePorts {
  exec: ExecPort;
  /** The project key the scanner gives a folder, canonicalized. */
  projectForCwd(cwd: string): string | null;
  /** The repository a folder groups under when it is no checkout itself (a Claude scratchpad, say). */
  repositoryRootForCwd(cwd: string): string | null;
  canonical(project: string): string;
}

export type AskWorkBase = { ok: true; plan: AskWorkPlan } | { ok: false; reason: string };

const git = (exec: ExecPort, args: string[], cwd: string, env?: Partial<NodeJS.ProcessEnv>): Promise<ExecResult> =>
  Promise.resolve(exec("git", args, cwd, { ...env, GIT_NO_REPLACE_OBJECTS: "1" }, { timeoutMs: ASK_GIT_TIMEOUT_MS }));

/** A commit id: SHA-1, or SHA-256 in a repository using it. */
const SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const out = (result: ExecResult): string => result.stdout.trim();
const gitError = (step: string, result: ExecResult): Error => new Error(`${step}: ${(result.stderr || result.stdout).trim().slice(0, 300) || `git exited ${result.code ?? result.signal ?? "without a status"}`}`);

async function commonDirectory(exec: ExecPort, cwd: string): Promise<string | null> {
  try { if (!fs.statSync(cwd).isDirectory()) return null; } catch { return null; }
  const result = await git(exec, ["rev-parse", "--path-format=absolute", "--git-common-dir"], cwd);
  return result.code === 0 && path.isAbsolute(out(result)) ? path.resolve(out(result)) : null;
}

/**
 * Where a Work ask from this caller runs: the main checkout of the caller's
 * repository, and the commit to start from. A refusal names why the ask falls
 * back to the agent home (§6.3, "When there is no repository"): a `dir-`
 * project, a caller with no checkout, a repository with no main checkout, or
 * a checkout that is not the caller's own project.
 */
export async function resolveAskWorkBase(
  input: { callerCwd: string | null; project: string | null; agentName: string; runId: string },
  ports: AskWorkBasePorts,
): Promise<AskWorkBase> {
  const project = input.project;
  if (!project || project.startsWith("dir-")) return { ok: false, reason: "the asking project is a folder without a git repository" };
  if (project.startsWith("agent-")) return { ok: false, reason: "an agent's home is no project checkout" };
  if (!input.callerCwd) return { ok: false, reason: "Delegatus does not know the asking conversation's folder" };
  const callerCommon = await commonDirectory(ports.exec, input.callerCwd);
  let mainCheckout: string | null = null;
  if (callerCommon) mainCheckout = path.basename(callerCommon) === ".git" ? path.dirname(callerCommon) : null;
  else {
    const root = ports.repositoryRootForCwd(input.callerCwd);
    const rootCommon = root ? await commonDirectory(ports.exec, root) : null;
    mainCheckout = rootCommon && path.basename(rootCommon) === ".git" ? path.dirname(rootCommon) : null;
  }
  if (!mainCheckout) return { ok: false, reason: "the asking conversation does not run in a git checkout with a main working tree" };
  const owner = ports.projectForCwd(mainCheckout);
  if (!owner || ports.canonical(owner) !== ports.canonical(project)) {
    return { ok: false, reason: "the asking conversation's checkout belongs to another project" };
  }
  let baseCommit: string | null = null;
  let baseSource: AskWorkPlan["baseSource"] = "caller";
  if (callerCommon) {
    const head = await git(ports.exec, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], input.callerCwd);
    baseCommit = head.code === 0 && SHA.test(out(head)) ? out(head) : null;
  }
  if (!baseCommit) {
    baseSource = "default-branch";
    for (const ref of ["refs/remotes/origin/HEAD^{commit}", "HEAD^{commit}"]) {
      const resolved = await git(ports.exec, ["rev-parse", "--verify", "--quiet", ref], mainCheckout);
      if (resolved.code === 0 && SHA.test(out(resolved))) { baseCommit = out(resolved); break; }
    }
  }
  if (!baseCommit) return { ok: false, reason: "the repository has no commit to start from" };
  return { ok: true, plan: { repoDir: mainCheckout, ...askWorktreeIdentity(mainCheckout, input.agentName, input.runId), baseCommit, baseSource } };
}

function provenanceIsOurs(worktreeDir: string, runId: string): boolean {
  const record = readWorktreeProvenance(worktreeDir);
  return record?.creator === "agent-ask" && record.id === runId;
}

/** Git's registration of this exact path, with its branch; null when git registers no checkout there. */
async function registration(exec: ExecPort, plan: Pick<AskWorkPlan, "repoDir" | "worktreeDir">): Promise<{ branch: string | null } | null> {
  const listing = await git(exec, ["worktree", "list", "--porcelain", "-z"], plan.repoDir);
  if (listing.code !== 0) throw gitError("listing the repository's worktrees", listing);
  const wanted = path.resolve(plan.worktreeDir);
  let real: string | null = null;
  try { real = fs.realpathSync(wanted); } catch { /* Gone: compare the recorded path. */ }
  for (const record of listing.stdout.split("\0\0")) {
    const fields = record.split("\0");
    const at = fields.find(field => field.startsWith("worktree "))?.slice("worktree ".length);
    if (!at) continue;
    let same = path.resolve(at) === wanted;
    if (!same && real) { try { same = fs.realpathSync(at) === real; } catch { same = false; } }
    if (!same) continue;
    return { branch: fields.find(field => field.startsWith("branch "))?.slice("branch ".length) ?? null };
  }
  return null;
}

/**
 * Add the ask's checkout on its new branch at the base commit, and record
 * that this ask created it. A replay after a crash adopts the checkout it
 * made earlier (same path, same branch, this run's provenance); anything else
 * already at that path or holding that branch is refused, never reused.
 */
export async function createAskWorktree(plan: AskWorkPlan, runId: string, exec: ExecPort): Promise<void> {
  const add = await git(exec, ["worktree", "add", "-b", plan.branch, plan.worktreeDir, plan.baseCommit], plan.repoDir);
  if (add.code !== 0) {
    const held = fs.existsSync(plan.worktreeDir) ? await registration(exec, plan) : null;
    if (!held || held.branch !== `refs/heads/${plan.branch}` || !provenanceIsOurs(plan.worktreeDir, runId)) throw gitError("adding the ask's worktree", add);
    return;
  }
  const head = await git(exec, ["rev-parse", "HEAD"], plan.worktreeDir);
  if (head.code !== 0 || out(head) !== plan.baseCommit) throw new Error("the ask's worktree does not start at its base commit");
  if (!recordWorktreeProvenance(plan.worktreeDir, { creator: "agent-ask", id: runId })) throw new Error("the ask's worktree could not record that Delegatus created it");
}

async function listed(exec: ExecPort, plan: AskWorkPlan, tip: string): Promise<Pick<AskWorkSettlement, "commits" | "commitCount" | "filesChanged" | "fileCount">> {
  const revs = await git(exec, ["rev-list", "--reverse", `${plan.baseCommit}..${tip}`], plan.repoDir);
  if (revs.code !== 0) throw gitError("listing the ask's commits", revs);
  const files = await git(exec, ["diff", "--name-only", "--no-renames", "-z", plan.baseCommit, tip, "--"], plan.repoDir);
  if (files.code !== 0) throw gitError("listing the ask's changed files", files);
  const commits = out(revs).split("\n").filter(Boolean);
  const changed = files.stdout.split("\0").filter(Boolean);
  return { commits: commits.slice(0, ASK_ANSWER_COMMITS_MAX), commitCount: commits.length, filesChanged: changed.slice(0, ASK_ANSWER_FILES_MAX), fileCount: changed.length };
}

/**
 * The ask's receipt at settle (§6.3, enforcement 4): commit whatever the run
 * left pending in its checkout to its branch, then read the branch's commits
 * and changed files since the base. The commit is made with plumbing
 * (write-tree, commit-tree, a compare-and-swap ref update) under the
 * repository's own commit identity, so no hook of the run's can rewrite it
 * and a branch moved meanwhile is never overwritten. A checkout already gone
 * contributes only what its branch holds.
 */
export async function settleAskWorktree(plan: AskWorkPlan, message: string, exec: ExecPort): Promise<AskWorkSettlement> {
  const ref = `refs/heads/${plan.branch}`;
  if (fs.existsSync(plan.worktreeDir)) {
    const current = await git(exec, ["symbolic-ref", "--quiet", "HEAD"], plan.worktreeDir);
    if (current.code !== 0 || out(current) !== ref) throw new Error(`the ask's checkout is no longer on ${plan.branch}; its pending work was left where it is`);
    const staged = await git(exec, ["add", "--all", "--", "."], plan.worktreeDir);
    if (staged.code !== 0) throw gitError("staging the ask's pending work", staged);
    const tree = await git(exec, ["write-tree"], plan.worktreeDir);
    const head = await git(exec, ["rev-parse", "--verify", `${ref}^{commit}`], plan.worktreeDir);
    const headTree = await git(exec, ["rev-parse", "--verify", `${ref}^{tree}`], plan.worktreeDir);
    if (tree.code !== 0 || head.code !== 0 || headTree.code !== 0) throw gitError("reading the ask's checkout", [tree, head, headTree].find(result => result.code !== 0)!);
    if (out(tree) !== out(headTree)) {
      const identity = await repositoryCommitIdentity(plan.worktreeDir, exec);
      const messages = [message, ...(identity.coauthor ? [identity.coauthor] : [])];
      const made = await git(exec, ["commit-tree", out(tree), "-p", out(head), ...messages.flatMap(text => ["-m", text])], plan.worktreeDir, identity.env);
      if (made.code !== 0 || !SHA.test(out(made))) throw gitError("committing the ask's pending work", made);
      const moved = await git(exec, ["update-ref", "-m", "agent ask settle", ref, out(made), out(head)], plan.worktreeDir);
      if (moved.code !== 0) throw gitError("moving the ask's branch to its settle commit", moved);
    }
  }
  const tip = await git(exec, ["rev-parse", "--verify", `${ref}^{commit}`], plan.repoDir);
  if (tip.code !== 0 || !SHA.test(out(tip))) throw gitError("reading the ask's branch", tip);
  return { head: out(tip), ...await listed(exec, plan, out(tip)) };
}

/**
 * Remove the ask's checkout: only one this run created (its provenance), or,
 * once the folder is gone, git's registration of exactly this path on this
 * ask's branch. Answers false when there was nothing of the ask's to remove.
 */
export async function removeAskWorktree(plan: AskWorkPlan, runId: string, exec: ExecPort): Promise<boolean> {
  const held = await registration(exec, plan);
  if (!held) return false;
  if (held.branch !== `refs/heads/${plan.branch}`) throw new Error("the path of the ask's worktree is registered on another branch; it was left in place");
  if (fs.existsSync(plan.worktreeDir) && !provenanceIsOurs(plan.worktreeDir, runId)) throw new Error("the ask's worktree carries no record that this ask created it; it was left in place");
  const removed = await git(exec, ["worktree", "remove", "--force", plan.worktreeDir], plan.repoDir);
  if (removed.code !== 0) throw gitError("removing the ask's worktree", removed);
  return true;
}

/** Delete the ask's branch if it still points at `expected`; answers whether a branch was deleted. */
export async function deleteAskBranch(plan: AskWorkPlan, expected: string | null, exec: ExecPort): Promise<boolean> {
  const ref = `refs/heads/${plan.branch}`;
  const tip = await git(exec, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], plan.repoDir);
  if (tip.code !== 0) return false;
  if (expected && out(tip) !== expected) throw new Error(`the ask's branch ${plan.branch} moved since Delegatus read it; it was left in place`);
  const deleted = await git(exec, ["update-ref", "-d", ref, out(tip)], plan.repoDir);
  if (deleted.code !== 0) throw gitError("deleting the ask's branch", deleted);
  return true;
}
