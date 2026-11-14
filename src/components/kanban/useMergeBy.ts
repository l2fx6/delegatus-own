"use client";

import { useEffect, useState } from "react";

import { readSetting } from "@/components/MergeOnReviewRow";
import { laneHasNoChecks } from "@/components/pipelines/pipelineBlockModel";
import type { Pipeline } from "@/lib/pipelines/types";

import { mergeBy, type MergeBy } from "./cardState";
import { useSeatSignal } from "./kanbanSeatStore";

/*
 * Who merges a PR that has no checks to wait for: the orchestrator when the
 * project's "Merge when the review passes" setting is off and a live seat
 * holds the project, otherwise the operator. The setting is read when a card
 * first stands at zero checks and is not kept, so a flipped switch shows on
 * the next read; until it answers, the operator is the safe word.
 */

export function useMergeBy(project: string | null, needed: boolean, seatHeld = false): MergeBy {
  const seat = (useSeatSignal(project)?.live ?? false) || seatHeld;
  const [enabled, setEnabled] = useState<boolean | null>(null);
  useEffect(() => {
    if (!project || !needed) return;
    let live = true;
    void readSetting(project).then((answer) => { if (live) setEnabled(answer?.enabled ?? null); });
    return () => { live = false; };
  }, [project, needed]);
  return mergeBy({ mergeOnReview: enabled ?? true, seat });
}

/** Whether any of a card's lanes stands at zero checks past the settle window. */
export const cardHasNoChecks = (pipelines: ReadonlyArray<{ pipeline: Pipeline }>, nowMs: number): boolean =>
  pipelines.some((summary) => laneHasNoChecks(summary.pipeline, nowMs));
