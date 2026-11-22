import type { BoardTask } from "@/lib/tasks/types";
import type { Pipeline } from "./types";

/** Explicit operator recovery of selected deliveries; never accepted by task patch. */
export type CompletionRecovery = {
  at: string;
  retiredReviewIds?: string[];
  selections: { original: string; originalFence: string; delivery: string; deliveryFence: string }[];
};

export function isCompletionRecovery(value: unknown): value is CompletionRecovery {
  if (!value || typeof value !== "object") return false;
  const r = value as CompletionRecovery;
  return typeof r.at === "string" && Number.isFinite(Date.parse(r.at))
    && (r.retiredReviewIds === undefined || Array.isArray(r.retiredReviewIds) && r.retiredReviewIds.length <= 32 && r.retiredReviewIds.every(id => typeof id === "string" && !!id)) && Array.isArray(r.selections)
    && r.selections.length > 0 && r.selections.length <= 32 && r.selections.every(s => s &&
      [s.original, s.originalFence, s.delivery, s.deliveryFence].every(v => typeof v === "string" && v.length > 0));
}

export function recoveredSelection(task: BoardTask, original: Pipeline, next: Pipeline, fence: (lane: Pipeline) => string): boolean {
  const recovery = task.completionRecovery;
  return !!recovery && isCompletionRecovery(recovery) && recovery.selections.some(s => s.original === original.id && s.delivery === next.id
    && s.originalFence === fence(original) && s.deliveryFence === fence(next));
}
