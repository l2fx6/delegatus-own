import { afterEach, expect, spyOn, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { procBackend } from "../proc";
import { sandboxGateSurvivors } from "./sandboxGateRunner";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gate-survivors-")); roots.push(root);
  const group = (leaf: string, members: string) => {
    const directory = path.join(root, leaf);
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, "cgroup.procs"), members);
    return directory;
  };
  group("", "");
  return { root, group };
}

test("an empty workload has no survivor evidence", () => {
  const f = fixture(); f.group("work", "");
  expect(sandboxGateSurvivors(f.root)).toEqual([]);
});

test("survivor evidence includes nested leaves, sorted local PIDs and start identities", () => {
  const f = fixture();
  f.group("work", "22\n21\n"); f.group("gate-child", ""); f.group("gate-child/work", "31\n");
  const identity = spyOn(procBackend, "processIdentity").mockImplementation(pid => pid === 31 ? null : `${pid}:7`);
  try { expect(sandboxGateSurvivors(f.root)).toEqual(["21 (21:7)", "22 (22:7)", "31 (null)"]); }
  finally { identity.mockRestore(); }
});

test("a nested empty leaf disappearing during discovery preserves prior evidence", () => {
  const f = fixture(); f.group("", "21\n");
  const removed = f.group("gate-child", "");
  const read = fs.readFileSync;
  const identity = spyOn(procBackend, "processIdentity").mockReturnValue("21:7");
  const race = spyOn(fs, "readFileSync").mockImplementation(((...args: Parameters<typeof fs.readFileSync>) => {
    const [file] = args;
    if (String(file) === path.join(removed, "cgroup.procs")) fs.rmSync(removed, { recursive: true });
    return read(...args);
  }) as typeof fs.readFileSync);
  try { expect(sandboxGateSurvivors(f.root)).toEqual(["21 (21:7)"]); }
  finally { race.mockRestore(); identity.mockRestore(); }
});

test("unreadable survivor evidence retains the underlying error instead of claiming an empty workload", () => {
  const f = fixture(); const child = f.group("gate-child", "21\n");
  const read = fs.readFileSync;
  const refused = Object.assign(new Error("fixture read refused"), { code: "EACCES" });
  const fault = spyOn(fs, "readFileSync").mockImplementation(((...args: Parameters<typeof fs.readFileSync>) => {
    const [file] = args;
    if (String(file) === path.join(child, "cgroup.procs")) throw refused;
    return read(...args);
  }) as typeof fs.readFileSync);
  try { expect(() => sandboxGateSurvivors(f.root)).toThrow(refused); }
  finally { fault.mockRestore(); }
});
