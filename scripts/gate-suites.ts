import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * The fixed test lists the merge gate runs beside touched tests, read from the
 * checked tree's `scripts/gate-suites.json` (they used to live in the GitHub
 * workflows, which the fork no longer has):
 * - runtimeTests: run when the runtime host, `bin/` or the Dockerfile changes;
 * - platformTests: on Linux, run when a change reaches anything they execute;
 * - codexVersions: native Codex versions the runtime gate checks the engine against.
 */
export interface GateSuites { runtimeTests: string[]; platformTests: string[]; codexVersions: string[] }

export const GATE_SUITES_FILE = "scripts/gate-suites.json";

export function gateSuites(root: string): GateSuites {
  const value = JSON.parse(readFileSync(path.join(root, GATE_SUITES_FILE), "utf8")) as Partial<GateSuites>;
  const list = (name: keyof GateSuites) => {
    const entries = value[name];
    if (!Array.isArray(entries) || !entries.every(entry => typeof entry === "string" && entry.length > 0)) throw new Error(`${GATE_SUITES_FILE}: ${name} must be a list of strings`);
    return entries;
  };
  return { runtimeTests: list("runtimeTests"), platformTests: list("platformTests"), codexVersions: list("codexVersions") };
}
