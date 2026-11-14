import { expect, test } from "bun:test";

import { MCP_TOOL_NAMES, MUTATING_MCP_TOOL_NAMES } from "./server";
import { mcpToolsVisibleToRole } from "./toolVisibility";

const STAGE_ROLES = ["builder", "cleaner", "architect", "reviewer", "verifier", "visual-critic", "prod-auditor", "merger"];

test("every stage role lists a duplicate-free subset of the catalog that can report", () => {
  for (const role of STAGE_ROLES) {
    const tools = mcpToolsVisibleToRole(role)!;
    expect(tools, role).toBeDefined();
    expect(new Set(tools).size, role).toBe(tools.length);
    for (const tool of tools) expect(MCP_TOOL_NAMES, `${role}: ${tool}`).toContain(tool);
    expect(tools, role).toContain("stage_report");
    expect(tools.length, role).toBeLessThan(MCP_TOOL_NAMES.length / 3);
  }
});

test("the builder and reviewer sets keep their working tools", () => {
  expect(mcpToolsVisibleToRole("builder")).toEqual(expect.arrayContaining(["stage_report", "get_task", "search_memory", "leave_lesson", "recorded_check"]));
  expect(mcpToolsVisibleToRole("reviewer")).toEqual(expect.arrayContaining(["stage_report", "get_task", "leave_lesson"]));
});

test("the orchestrator, roles with their own tools, unknown and unrecorded roles list the full catalog", () => {
  for (const role of ["orchestrator", "deployer", "maintainer", "curator", "issue-reporter", "made-up-role", "", "constructor", "__proto__", null, undefined]) {
    expect(mcpToolsVisibleToRole(role), String(role)).toBeUndefined();
  }
});

test("the architect lists the read-only pipeline reads and gains no write tool", () => {
  const architect = mcpToolsVisibleToRole("architect")!;
  expect(architect).toEqual(expect.arrayContaining(["list_pipelines", "get_pipeline"]));
  expect(MUTATING_MCP_TOOL_NAMES.has("list_pipelines")).toBe(false);
  expect(MUTATING_MCP_TOOL_NAMES.has("get_pipeline")).toBe(false);
  /* Writes the architect already had: its report, lessons and task notes. */
  expect(architect.filter(tool => MUTATING_MCP_TOOL_NAMES.has(tool)).sort()).toEqual(["leave_lesson", "stage_report", "update_task"]);
});

test("roles that never listed list_pipelines still do not", () => {
  for (const role of ["builder", "cleaner", "reviewer", "verifier", "visual-critic", "merger"]) {
    expect(mcpToolsVisibleToRole(role), role).not.toContain("list_pipelines");
  }
});
