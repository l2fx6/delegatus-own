/**
 * Fork: persisted custom pipeline templates.
 *
 * Stores user-defined pipeline templates in localStorage so they appear
 * alongside the built-in ones in the template picker. Templates are
 * per-browser, not per-project — the operator picks the same repository
 * in the picker.
 */

import type { PipelineRoleId, PipelineStageKind } from "@/lib/pipelines/types";

export interface CustomTemplateStage {
  kind: PipelineStageKind;
  roleId: PipelineRoleId | "";
  access: "read-only" | "read-write";
  prompt: string;
}

export interface CustomTemplate {
  id: string;
  name: string;
  stages: CustomTemplateStage[];
  createdAt: string;
}

const STORAGE_KEY = "fork-custom-pipeline-templates";

export function loadCustomTemplates(): CustomTemplate[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (t: unknown): t is CustomTemplate =>
        typeof t === "object" && t !== null && "id" in t && "name" in t && "stages" in t,
    );
  } catch {
    return [];
  }
}

export function saveCustomTemplate(template: CustomTemplate): void {
  const existing = loadCustomTemplates();
  const index = existing.findIndex((t) => t.id === template.id);
  if (index >= 0) existing[index] = template;
  else existing.push(template);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(existing));
}

export function deleteCustomTemplate(id: string): void {
  const existing = loadCustomTemplates().filter((t) => t.id !== id);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(existing));
}

let counter = 0;
export function generateTemplateId(): string {
  return `custom-${Date.now()}-${++counter}`;
}

/** Extract template stages from a live pipeline's stages. */
export function stagesFromPipeline(stages: ReadonlyArray<{ kind: PipelineStageKind; role?: { roleId: PipelineRoleId } | null; access?: string; prompt: string }>): CustomTemplateStage[] {
  return stages.map((s) => ({
    kind: s.kind,
    roleId: (s.role?.roleId ?? "") as PipelineRoleId | "",
    access: (s.access === "read-write" ? "read-write" : "read-only") as "read-only" | "read-write",
    prompt: s.prompt,
  }));
}
