import { expect, test } from "bun:test";

import { laneNeed } from "@/components/attention/needReason";
import { laneRouteKey, type AttentionRouteMark } from "@/lib/attention/routeTypes";
import { translate, type TFunction } from "@/lib/i18n";
import type { Pipeline } from "@/lib/pipelines/types";
import type { TaskMotion } from "@/lib/tasks/motion";
import type { BoardTask } from "@/lib/tasks/types";

import { mergeReasonText } from "@/components/pipelines/pipelineBlockModel";
import { MERGE_REASONS } from "@/lib/forge/mergeReasons";

import { cardAnswers, cardState, cardStateText, formAnswerTarget, laneState, mergeBy } from "./cardState";
import type { KanbanCard } from "./kanbanModel";

/*
 * docs/design/calm-task-cards-build.md §5: one owner per lane and per card,
 * from the route the server stamps and the need the client reads, and the
 * state line's one sentence in the operator's words.
 */

const NOW = Date.parse("2026-10-12T12:00:00Z");
const iso = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString();
const en: TFunction = ((key: string, params?: Record<string, unknown>) => translate("en", key as never, params as never)) as TFunction;
const uk: TFunction = ((key: string, params?: Record<string, unknown>) => translate("uk", key as never, params as never)) as TFunction;
const clock = (ms: number) => new Date(ms).toISOString().slice(11, 16);

const lane = (id: string, state: Pipeline["state"], extra: Partial<Pipeline> = {}): Pipeline => ({
  id, task: `Lane ${id}`, taskIds: ["t1"], project: "project-a", state, createdAt: iso(120), closedAt: null, stateDetail: null,
  stages: [{ id: "build", kind: "run", next: null, onFail: null }], cursor: { stageId: "build" }, srcConversationId: "conversation_seat",
  runs: [{ stageId: "build", attempts: [{ n: 1, state: "failed", startedAt: iso(40), completedAt: iso(30), error: "committing the passed stage: fatal: index.lock exists" }] }],
  ...extra,
}) as unknown as Pipeline;

const routed = (pipeline: Pipeline, owner: AttentionRouteMark["owner"], extra: Partial<AttentionRouteMark> = {}): Pipeline => {
  pipeline.attentionRoute = { key: laneRouteKey(pipeline, pipeline.state === "completed" ? "lane-merge" : "lane-decision"), owner, ...(owner === "seat" ? { seat: "conversation_seat" } : {}), ...extra };
  return pipeline;
};

const motion = (key: TaskMotion["key"]): TaskMotion => ({ key, reason: null, since: null, holdStillSet: false, due: false });

function card(pipelines: Pipeline[], extra: Partial<KanbanCard> = {}): KanbanCard {
  const reasons = pipelines.flatMap((pipeline) => {
    const found = laneNeed(pipeline);
    return found && !found.cleared ? [found.need] : [];
  });
  return {
    needsYou: reasons.length > 0, reasons, members: [], task: { id: "t1" } as BoardTask, motion: motion("stopped"),
    pipelines: pipelines.map((pipeline) => ({ pipeline })),
    ...extra,
  } as unknown as KanbanCard;
}

test("a stop routed to the seat is the orchestrator's, in plain words, and offers no «Answer»", () => {
  const state = cardState(card([routed(lane("commit", "needs_decision"), "seat")]), NOW / 1000)!;
  expect(state.owner).toBe("seat");
  expect(state.subject.kind).toBe("lane");
  expect(cardStateText(en, state, clock)).toBe("The orchestrator is on it: the build commit failed");
  expect(cardStateText(uk, state, clock)).toBe("Оркестратор розбирається: коміт «build» не вдався");
  expect(cardAnswers(state)).toBe(false);
});

test("a stop no seat can take is the operator's, with «Answer»", () => {
  const state = cardState(card([lane("commit", "needs_decision")]), NOW / 1000)!;
  expect(state.owner).toBe("you");
  expect(cardStateText(en, state, clock)).toBe("Needs your answer: the build commit failed");
  expect(cardAnswers(state)).toBe(true);
});

test("a wait the seat escalated to a decision form is the operator's, and names the form", () => {
  const pipeline = routed(lane("form", "needs_decision"), "form", { form: { taskId: "t1", reviewId: "r1" } });
  const task = { id: "t1", prototypeReview: { latestReviewId: "r1", waitingReviewId: "r1", title: "Keep the panel or drop it?", rounds: 1, createdAt: iso(10) } } as unknown as BoardTask;
  const state = cardState(card([pipeline], { task }), NOW / 1000)!;
  expect(state.owner).toBe("you");
  expect(state.subject).toEqual({ kind: "form", taskId: "t1", reviewId: "r1", title: "Keep the panel or drop it?" });
  expect(cardStateText(uk, state, clock)).toBe("Потрібна ваша відповідь: Keep the panel or drop it?");
  expect(cardAnswers(state)).toBe(true);
});

test("a wait escalated to the seat's own taskless decision form stays the operator's and opens the seat decision", () => {
  const pipeline = routed(lane("form", "needs_decision"), "form", { form: { taskId: null, reviewId: "seat-r1" } });
  const state = cardState(card([pipeline], { needsYou: true, reasons: [] }), NOW / 1000)!;
  expect(state.owner).toBe("you");
  expect(state.subject).toEqual({ kind: "form", taskId: null, reviewId: "seat-r1", title: null });
  expect(cardAnswers(state)).toBe(true);
  const subject = state.subject as Extract<typeof state.subject, { kind: "form" }>;
  expect(formAnswerTarget(subject, "project-a")).toEqual({ kind: "seat-decision", project: "project-a", reviewId: "seat-r1", from: "card" });
  expect(formAnswerTarget({ ...subject, taskId: "t1", reviewId: "r1" }, "project-a")).toEqual({ kind: "prototype-review", taskId: "t1", reviewId: "r1", from: "card" });
});

test("an automatic retry waits with its time; a cleared stop says who cleared it", () => {
  const resumeAt = new Date(NOW + 45 * 60_000).toISOString();
  const retry = routed(lane("retry", "needs_decision", {
    runs: [{ stageId: "build", attempts: [{ n: 1, state: "needs_decision", startedAt: iso(20), providerWait: { stageRetry: { controlGeneration: null, detail: "quota" }, resumeAt } }] }],
  } as unknown as Partial<Pipeline>), "system");
  const waiting = cardState(card([retry]), NOW / 1000)!;
  expect(waiting.owner).toBe("waiting");
  expect(cardStateText(en, waiting, clock)).toBe(`Waiting for the account limit · retry at ${clock(Date.parse(resumeAt))}`);

  const blockedAt = iso(50);
  const cleared = lane("closed-pr", "completed", {
    cursor: null,
    merge: { state: "blocked", reason: "the PR was closed", blockedAt, updatedAt: blockedAt, prNumber: 41, updates: [] } as unknown as Pipeline["merge"],
    dismissedAt: iso(20), dismissedBy: { kind: "manager", conversationId: "conversation_seat", role: null },
  });
  const state = cardState(card([cleared]), NOW / 1000)!;
  expect(state.owner).toBe("waiting");
  expect(cardStateText(en, state, clock)).toBe("Stopped · cleared (orchestrator)");
  expect(cardStateText(uk, state, clock)).toBe("Зупинилось · знято (оркестратор)");
});

test("a seat-routed merge names its PR and reason; the most urgent lane leads the card", () => {
  const blockedAt = iso(15);
  const merge = routed(lane("merge", "completed", {
    cursor: null, merge: { state: "blocked", reason: "conflict with the base branch", blockedAt, updatedAt: blockedAt, prNumber: 77, updates: [] } as unknown as Pipeline["merge"],
  }), "seat");
  const refresh = lane("refresh", "running", { runs: [{ stageId: "build", attempts: [{ n: 1, state: "running", startedAt: iso(5) }] }] } as unknown as Partial<Pipeline>);
  const state = cardState(card([refresh, merge], { motion: motion("working") }), NOW / 1000)!;
  expect(state.owner).toBe("seat");
  expect(cardStateText(en, state, clock)).toBe("The orchestrator is on it: PR #77 merge stopped: conflict with the base branch");
  expect(state.lanes.map((entry) => entry.owner)).toEqual(["working", "seat"]);
});

test("work in flight says the card's motion; a merged lane says its PR; a card that has not started draws nothing", () => {
  const running = lane("run", "running", { runs: [{ stageId: "build", attempts: [{ n: 1, state: "running", startedAt: iso(5) }] }] } as unknown as Partial<Pipeline>);
  const working = cardState(card([running], { motion: motion("working") }), NOW / 1000)!;
  expect(working.owner).toBe("working");
  expect(working.subject.kind).toBe("motion");
  expect(cardStateText(en, working, clock)).toBeNull();

  const merged = lane("done", "completed", { cursor: null, merge: { state: "merged", by: "auto-merge", mergedAt: iso(3), prNumber: 12, updates: [] } as unknown as Pipeline["merge"] });
  const done = cardState(card([merged], { motion: motion("done") }), NOW / 1000)!;
  expect(done.owner).toBe("done");
  expect(cardStateText(en, done, clock)).toBe("PR #12 merged");

  expect(cardState(card([], { motion: motion("not-started") }), NOW / 1000)).toBeNull();
});

test("a lane's owner follows §5.1's table", () => {
  expect(laneState(lane("paused", "paused")).owner).toBe("waiting");
  expect(laneState(lane("prov", "provisioning")).owner).toBe("working");
  expect(laneState(lane("disk", "provisioning", { stateDetail: "waiting for disk space: 2 GB free" })).owner).toBe("waiting");
  expect(laneState(lane("closed", "closed", { closedAt: iso(1) })).owner).toBe("done");
  const checks = lane("checks", "completed", { cursor: null, merge: { state: "waiting-checks", requestedAt: iso(9), prNumber: 5, updates: [] } as unknown as Pipeline["merge"] });
  expect(laneState(checks).owner).toBe("waiting");
  expect(laneState(lane("open", "needs_decision")).owner).toBe("you");
});

/* A PR whose head reports no checks (a repository with no hosted CI): the merge record reads "waiting-checks" with an empty check list. */
const noCheckLane = (seenMinutesAgo: number, merge: Record<string, unknown> = {}) => lane("nochecks", "completed", {
  cursor: null,
  merge: { state: "waiting-checks", requestedAt: iso(9), prNumber: 74, updates: [], seenChecks: [], head: "a".repeat(40), headSeenAt: iso(seenMinutesAgo), lastChecks: [], reason: "waiting for checks to settle", ...merge } as unknown as Pipeline["merge"],
});
const stateOf = (pipeline: Pipeline, by: "seat" | "you" = "you") => cardState(card([pipeline], { motion: motion("waiting") }), NOW / 1000, by)!;

test("zero checks past the settle window say the PR is ready to merge, and who merges it", () => {
  const operator = stateOf(noCheckLane(5), "you");
  expect(operator.owner).toBe("waiting");
  expect(cardStateText(en, operator, clock)).toBe("PR #74 is ready to merge: you merge it");
  expect(cardStateText(en, operator, clock, false)).toBe("Ready to merge: you merge it");
  expect(cardStateText(uk, operator, clock)).toBe("PR #74 готовий до мерджу: мерджите ви");
  const seat = stateOf(noCheckLane(5), "seat");
  expect(cardStateText(en, seat, clock)).toBe("PR #74 is ready to merge: the orchestrator merges it");
  expect(cardStateText(uk, seat, clock, false)).toBe("Готово до мерджу: мерджить оркестратор");
  expect(seat.lanes[0]!.mergeReady).toBe("seat");
});

test("who merges follows the project's setting and its seat: the orchestrator only when the setting is off and a seat exists", () => {
  expect(mergeBy({ mergeOnReview: false, seat: true })).toBe("seat");
  expect(mergeBy({ mergeOnReview: false, seat: false })).toBe("you");
  expect(mergeBy({ mergeOnReview: true, seat: true })).toBe("you");
  expect(mergeBy({ mergeOnReview: true, seat: false })).toBe("you");
  const line = (setting: Parameters<typeof mergeBy>[0]) => cardStateText(en, stateOf(noCheckLane(5), mergeBy(setting)), clock);
  expect(line({ mergeOnReview: false, seat: true })).toContain("the orchestrator merges it");
  expect(line({ mergeOnReview: true, seat: true })).toContain("you merge it");
});

test("zero checks inside the settle window still wait for checks", () => {
  const inside = stateOf(noCheckLane(2));
  expect(inside.lanes[0]!.mergeReady).toBeNull();
  expect(cardStateText(en, inside, clock)).toBe("Waiting for PR #74 checks");
  /* The window is the runner's: exactly at it, the card turns. */
  expect(stateOf(noCheckLane(3)).lanes[0]!.mergeReady).toBe("you");
  expect(stateOf(noCheckLane(2.9)).lanes[0]!.mergeReady).toBeNull();
});

test("pending checks, a named required check, and a head not read yet keep the wait", () => {
  const pending = stateOf(noCheckLane(30, { lastChecks: ["build"], seenChecks: ["build"], reason: "waiting for build" }));
  expect(cardStateText(en, pending, clock)).toBe("Waiting for PR #74 checks");
  const named = stateOf(noCheckLane(30, { reason: "waiting for build" }));
  expect(named.lanes[0]!.mergeReady).toBeNull();
  const unread = stateOf(noCheckLane(30, { lastChecks: null, headSeenAt: null }));
  expect(cardStateText(en, unread, clock)).toBe("Waiting for PR #74 checks");
  /* A settled or queued record is not this state. */
  expect(stateOf(noCheckLane(30, { state: "queued", reason: null })).lanes[0]!.mergeReady).toBeNull();
});

test("a lane with no PR number says it without the number", () => {
  const state = stateOf(noCheckLane(5, { prNumber: null }));
  expect(cardStateText(en, state, clock)).toBe("Ready to merge: you merge it");
});

test("the zero-checks stop reads as a plain instruction in both languages, and an older stored sentence still does", () => {
  expect(mergeReasonText(en, MERGE_REASONS.noChecks)).toBe("no checks configured; merge through the project's merge gate");
  expect(mergeReasonText(uk, MERGE_REASONS.noChecks)).toBe("перевірок не налаштовано; мерджте через merge gate проєкту");
  expect(mergeReasonText(en, "no checks reported on this head")).toBe(mergeReasonText(en, MERGE_REASONS.noChecks));
});

/* The runner's next read after the settle window stops the merge with the zero-checks reason; that record stands until someone merges. */
const stoppedNoChecks = (reason: string, extra: Record<string, unknown> = {}, over: Partial<Pipeline> = {}, routeTo: "seat" | "you" = "seat") => {
  const pipeline = noCheckLane(8, { state: "blocked", reason, blockedAt: iso(4), ...extra });
  Object.assign(pipeline, over);
  return routeTo === "seat" ? routed(pipeline, "seat") : pipeline;
};

test("the zero-checks stop reads as ready to merge in both wordings, whoever the stop is routed to, and names who merges", () => {
  for (const reason of [MERGE_REASONS.noChecks, "no checks reported on this head"]) {
    for (const route of ["seat", "you"] as const) {
      for (const by of ["you", "seat"] as const) {
        const state = stateOf(stoppedNoChecks(reason, {}, {}, route), by);
        expect(state.owner).toBe("waiting");
        expect(state.lanes[0]!.mergeReady).toBe(by);
        expect(cardStateText(en, state, clock)).toBe(by === "seat" ? "PR #74 is ready to merge: the orchestrator merges it" : "PR #74 is ready to merge: you merge it");
        expect(cardAnswers(state)).toBe(false);
      }
    }
  }
  expect(cardStateText(uk, stateOf(stoppedNoChecks(MERGE_REASONS.noChecks), "seat"), clock, false)).toBe("Готово до мерджу: мерджить оркестратор");
});

test("another merge stop, or one the operator already cleared, is not the ready state", () => {
  const checkFailed = stateOf(stoppedNoChecks('check "build" failed'));
  expect(checkFailed.lanes[0]!.mergeReady).toBeNull();
  expect(checkFailed.owner).toBe("seat");
  expect(cardStateText(en, checkFailed, clock)).toContain("merge stopped");
  const cleared = stateOf(stoppedNoChecks(MERGE_REASONS.noChecks, {}, { dismissedAt: iso(1), dismissedBy: "operator" } as unknown as Partial<Pipeline>));
  expect(cleared.lanes[0]!.mergeReady).toBeNull();
});

test("another question on the card still asks the operator while the PR is ready to merge", () => {
  const ready = stoppedNoChecks(MERGE_REASONS.noChecks, {}, {}, "you");
  const asking = lane("asks", "needs_decision");
  const state = cardState(card([ready, asking]), NOW / 1000, "seat")!;
  expect(state.owner).toBe("you");
  expect(state.subject.kind === "lane" && state.subject.lane.pipeline.id).toBe("asks");
});
