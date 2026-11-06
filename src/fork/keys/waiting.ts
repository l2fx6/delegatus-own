import { type MobileAttentionEntry } from "@/components/attention/attentionQueue";
import { needsYouSections } from "@/components/attention/needsYouPanel";
import { OVERVIEW } from "@/components/projectModel";
import type { PrototypeReviewNotice } from "@/lib/prototypeReview/types";

/**
 * The order N and Shift+N walk: the panel's order (rail order, oldest wait first inside a
 * project), turned so the current project's section leads. The turn is fixed by the rail, not
 * by the project the walk lands on, so the walk crosses every project instead of bouncing
 * between two. On the overview, or for a project the rail does not list, nothing is turned.
 */
export function waitingOrder(queue: readonly MobileAttentionEntry[], project: string, railOrder: readonly string[]): MobileAttentionEntry[] {
  const sections = needsYouSections(queue, null, railOrder);
  const at = project === OVERVIEW ? -1 : railOrder.indexOf(project);
  let start = 0;
  if (at !== -1) {
    const first = sections.findIndex((section) => {
      const rank = railOrder.indexOf(section.project);
      return rank === -1 || rank >= at;
    });
    start = first === -1 ? 0 : first;
  }
  return [...sections.slice(start), ...sections.slice(0, start)].flatMap((section) => section.entries);
}

/** The prototype round the column «Рішення» holds longest: not a failed delivery, oldest first. */
export function oldestDecision(queue: readonly MobileAttentionEntry[], project: string): PrototypeReviewNotice | null {
  let best: PrototypeReviewNotice | null = null;
  let bestAt = Number.POSITIVE_INFINITY;
  for (const entry of queue) {
    if (entry.kind !== "prototype" || entry.notice.undelivered) continue;
    if (project !== OVERVIEW && entry.notice.project !== project) continue;
    const parsed = Date.parse(entry.notice.createdAt);
    const at = Number.isNaN(parsed) ? Number.POSITIVE_INFINITY : parsed;
    if (!best || at < bestAt) {
      best = entry.notice;
      bestAt = at;
    }
  }
  return best;
}
