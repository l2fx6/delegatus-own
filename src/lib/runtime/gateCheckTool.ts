import fs from "node:fs";
import path from "node:path";
import { physical, readEnvelope, writeEnvelope } from "../recordedChecks/wire";
import { procBackend } from "@/lib/proc";
import { codexSocketPath, verifiedCodexSocketOwner, type CodexSocketOwner } from "./codexSocketTransport";
import { gateCompletionProof, waitForGateCompletion } from "./gateWait";

export const gateCheckTool = {
  type: "function", name: "wait_for_check",
  description: "Wait once for an existing recorded gate check through admission, execution and cleanup. Call after gate-slot.sh --record LOG reports recording started. Supply its absolute log path and the check reason. The recorder pins the deadline. This foreground wait works without recorded-check custody; keep the stage alive. An invalid_log refusal permits retry with a listed valid log path. A nonterminal result or other refusal is unknown: retain evidence and stop, without polling or restarting the command.",
  inputSchema: { type: "object", properties: { log: { type: "string" }, reason: { type: "string" } }, required: ["log", "reason"], additionalProperties: false },
} as const;

export type GateCheckRoot = Readonly<{ root: string; physicalRoot: string; rootDirectoryIdentity: string }>;
type SavedGateCheckRoot = { identity?: unknown; root?: unknown; physicalRoot?: unknown; rootDirectoryIdentity?: unknown };
export const GATE_CHECK_ROOT_IDENTITY_ENV = "LLV_GATE_CHECK_ROOT_DIRECTORY_IDENTITY";

/** Capture once at launch/adoption; callbacks must retain this physical binding. */
export function bindGateCheckRoot(root: string): GateCheckRoot | null {
  try {
    if (!path.isAbsolute(root)) return null;
    const physicalRoot = fs.realpathSync(root);
    const stat = fs.statSync(physicalRoot);
    return stat.isDirectory() ? Object.freeze({ root, physicalRoot, rootDirectoryIdentity: `${stat.dev}:${stat.ino}` }) : null;
  } catch { return null; }
}

function validateGateCheckRoot(binding: GateCheckRoot): void {
  const current = bindGateCheckRoot(binding.root);
  if (!current || current.physicalRoot !== binding.physicalRoot || current.rootDirectoryIdentity !== binding.rootDirectoryIdentity)
    throw new Error(`stage temporary root identity changed (root=${JSON.stringify(binding.root)})`);
}

/** The listener keeps its launch environment when a different Viewer connects.
 * The stage can edit the saved record, so recovery also needs the verified
 * listener's original TMPDIR. Refuse recovery when that evidence is unavailable. */
export function socketGateCheckRoot(owner: CodexSocketOwner, launchBinding?: GateCheckRoot | null): GateCheckRoot | null {
  if (!verifiedCodexSocketOwner(owner)) return null;
  const filename = path.join(path.dirname(codexSocketPath(owner.endpoint)!), "gate-root.json");
  const identity = JSON.stringify([owner.process.pid, owner.process.startIdentity, owner.process.bootEpoch]);
  try {
    // A new socket launch already captured this physical binding before spawn.
    // Some platforms cannot read another process's environment, so keep that
    // proof instead of trying to rediscover it from the listener.
    if (launchBinding !== undefined) {
      if (!launchBinding) return null;
      validateGateCheckRoot(launchBinding);
      if (!verifiedCodexSocketOwner(owner)) return null;
      writeEnvelope(filename, { identity, ...launchBinding });
      return verifiedCodexSocketOwner(owner) ? launchBinding : null;
    }

    let root: string | undefined;
    let saved: SavedGateCheckRoot | null = null;
    try {
      saved = readEnvelope(filename) as SavedGateCheckRoot | null;
      if (!saved || saved.identity !== identity || typeof saved.root !== "string" || !path.isAbsolute(saved.root)
        || typeof saved.physicalRoot !== "string" || !path.isAbsolute(saved.physicalRoot)
        || typeof saved.rootDirectoryIdentity !== "string") return null;
      const liveRoot = procBackend.readEnvVar(owner.process.pid, "TMPDIR");
      if (!liveRoot || path.resolve(liveRoot) !== path.resolve(saved.root)) return null;
      root = saved.root;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return null;
    }
    // The current Viewer's environment says nothing about the retained CLI.
    if (root === undefined) root = procBackend.readEnvVar(owner.process.pid, "TMPDIR") ?? undefined;
    if (!root || !verifiedCodexSocketOwner(owner)) return null;
    // This listener-owned launch proof is required for both saved and missing
    // records. TMPDIR locates the root; only its launch-time device/inode
    // distinguishes the original directory from a replacement at that path.
    const launchDirectoryIdentity = procBackend.readEnvVar(owner.process.pid, GATE_CHECK_ROOT_IDENTITY_ENV);
    if (!launchDirectoryIdentity) return null;
    const binding = bindGateCheckRoot(root);
    if (!binding || binding.rootDirectoryIdentity !== launchDirectoryIdentity
      || (saved && (binding.physicalRoot !== saved.physicalRoot || binding.rootDirectoryIdentity !== saved.rootDirectoryIdentity))) return null;
    if (!saved) writeEnvelope(filename, { identity, ...binding });
    return verifiedCodexSocketOwner(owner) ? binding : null;
  } catch { return null; }
}

class InvalidGateLog extends Error {}

function insideRoot(root: string, filename: string): boolean {
  const relative = path.relative(root, filename);
  return !!relative && relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
}

/** Discover only physically owned recording tickets, never following links.
 * This runs only for a rejected path, asynchronously and with bounded work. */
async function recordedLogs(binding: GateCheckRoot, signal: AbortSignal) {
  const pending = [binding.physicalRoot], logs: string[] = [], discoveryErrors: string[] = [];
  let entries = 0;
  while (pending.length) {
    signal.throwIfAborted();
    validateGateCheckRoot(binding);
    const directory = pending.pop()!;
    let children: fs.Dirent[];
    try {
      // A descendant may have been replaced or removed since its parent's
      // listing. Treat that directory like a failed listing so earlier proofs
      // survive, while still refusing a changed launch root below.
      const identity = physical(directory);
      children = await fs.promises.readdir(directory, { withFileTypes: true });
      validateGateCheckRoot(binding);
      signal.throwIfAborted();
      // The listing is usable only for the same direct, owned directory.
      if (physical(directory) !== identity) throw new Error("gate log discovery directory changed");
    } catch (error) {
      // A failed descendant listing must not discard proofs found in earlier
      // directories. Revalidate after the await so replacement and
      // cancellation still take the unknown-result path.
      validateGateCheckRoot(binding);
      signal.throwIfAborted();
      discoveryErrors.push(error instanceof Error ? error.message : String(error));
      continue;
    }
    for (const child of children.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      if (++entries > 100_000 || logs.length >= 50) return { validLogs: logs.sort(), truncated: true };
      if (!child.isDirectory()) continue;
      const filename = path.join(directory, child.name);
      pending.push(filename);
      if (!child.name.endsWith(".gate")) continue;
      const log = filename.slice(0, -".gate".length);
      // The completion reader rejects indirect parents and replaced tickets.
      // A suggestion identifies a run; it never supplies that run's result.
      try {
        const canonicalLog = path.join(fs.realpathSync(directory), child.name.slice(0, -".gate".length));
        if (canonicalLog !== log || !insideRoot(binding.physicalRoot, canonicalLog))
          throw new Error("gate log discovery path is outside its canonical root");
        gateCompletionProof(log);
        const stat = fs.lstatSync(log);
        if (stat.isFile() && stat.nlink === 1 && (!process.getuid || stat.uid === process.getuid())) logs.push(log);
      } catch { /* Unproved recordings are not valid suggestions. */ }
    }
  }
  return { validLogs: logs.sort(), truncated: discoveryErrors.length > 0, ...(discoveryErrors.length ? { discoveryError: discoveryErrors.join("; ") } : {}) };
}

/** A read-only tool bound to the native stage's own temporary root. */
export async function runGateCheckTool(args: unknown, binding: GateCheckRoot | null, signal: AbortSignal) {
  try {
    const input = args as { log?: unknown; reason?: unknown } | null;
    if (!input || typeof input.log !== "string"
      || typeof input.reason !== "string" || !input.reason.trim() || input.reason.length > 500)
      throw new Error("log and a bounded check reason are required");
    if (!binding) throw new Error(`stage temporary root is unavailable: the verified listener's launch TMPDIR or directory identity proof is unavailable or does not match (root=null, log=${JSON.stringify(input.log)})`);
    const { root, physicalRoot: ownerRoot } = binding;
    validateGateCheckRoot(binding);
    if (!path.isAbsolute(input.log))
      throw new InvalidGateLog(`gate log requires an expanded absolute path (root=${JSON.stringify(root)}, log=${JSON.stringify(input.log)})`);
    let parent: string;
    try {
      parent = fs.realpathSync(path.dirname(input.log));
    } catch (error) {
      if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? ""))
        throw new InvalidGateLog(`gate log parent does not exist (root=${JSON.stringify(root)}, log=${JSON.stringify(input.log)})`);
      throw new Error(`gate paths cannot be resolved (root=${JSON.stringify(root)}, log=${JSON.stringify(input.log)}): ${error instanceof Error ? error.message : String(error)}`);
    }
    const log = path.join(parent, path.basename(input.log));
    if (!insideRoot(ownerRoot, log))
      throw new InvalidGateLog(`gate log is outside this stage's temporary root (root=${JSON.stringify(root)}, log=${JSON.stringify(input.log)}, resolvedRoot=${JSON.stringify(ownerRoot)}, resolvedLog=${JSON.stringify(log)})`);
    validateGateCheckRoot(binding);
    // A remaining log or ticket could be a damaged/lost run. Keep those on
    // the unknown-result path rather than treating lost evidence as a typo.
    if (!fs.lstatSync(log, { throwIfNoEntry: false }) && !fs.lstatSync(`${log}.gate`, { throwIfNoEntry: false }))
      throw new InvalidGateLog(`gate log does not exist (root=${JSON.stringify(root)}, log=${JSON.stringify(input.log)})`);
    const result = await waitForGateCompletion(log, signal);
    validateGateCheckRoot(binding);
    return { success: true, contentItems: [{ type: "inputText" as const, text: JSON.stringify({ reason: input.reason, ...result,
      terminal: result.state.startsWith("finished"),
      ...(!result.state.startsWith("finished") ? { instruction: "No terminal result. Preserve this run and its evidence; do not poll or restart it." } : {}),
    }) }] };
  } catch (error) {
    if (error instanceof InvalidGateLog && binding) {
      try {
        let suggestions: { validLogs: string[]; truncated: boolean; discoveryError?: string };
        try { suggestions = await recordedLogs(binding, signal); }
        catch (discoveryError) {
          suggestions = { validLogs: [], truncated: true, discoveryError: discoveryError instanceof Error ? discoveryError.message : String(discoveryError) };
        }
        validateGateCheckRoot(binding);
        signal.throwIfAborted();
        return { success: false, contentItems: [{ type: "inputText" as const, text: JSON.stringify({ status: "invalid_log", retryable: true,
          error: error.message, ...suggestions,
          instruction: "No run was observed or changed. Retry wait_for_check with the intended valid log path; do not restart the command.",
        }) }] };
      } catch (discoveryError) { error = discoveryError; }
    }
    return { success: false, contentItems: [{ type: "inputText" as const, text: `Check result unknown: ${error instanceof Error ? error.message : String(error)}. Preserve the original run and evidence.` }] };
  }
}
