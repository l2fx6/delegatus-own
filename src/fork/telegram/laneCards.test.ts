import { afterAll, beforeEach, expect, test } from "bun:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { EMPTY_DENY_LIST } from "@/lib/bridge/publicSafe";
import { translate, type TFunction } from "@/lib/i18n";
import type { PatchPipelineRequest, Pipeline } from "@/lib/pipelines/types";
import { pipelineRevision } from "@/lib/pipelines/store";
import { resetProjectSettingsForTests } from "@/lib/projects/settings";
import { TelegramBotService, productionTelegramBotDependencies } from "@/lib/telegram/bot/service";
import { TelegramBotStore, type TgUpdate } from "@/lib/telegram/bot/store";
import { FakeBotTransport, fakeBotToken, ok, refused } from "@/lib/telegram/bot/fakeTransport";
import { mobilePipelineActions } from "@/components/mobile/MobilePipelineScreen";
import type { PipelineActionKind } from "@/components/kanban/stagesModel";
import { interceptBotUpdates, type CommandRuntime } from "./commandHook";
import { cardKey, handleCardPress, laneEpisode, laneOffers, mergeCardKey, MERGE_CONFIRM_TTL_MS, syncLaneCards, type CardCommands, type CardContext, type LaneCardRuntime } from "./laneCards";
import { laneMergeOffer } from "./mergeOffer";
import { LaneCardStore } from "./laneCardStore";

const root = await fs.mkdtemp(path.join(os.tmpdir(), "telegram-lane-card-tests-"));
const previousState = process.env.LLV_STATE_DIR;
const previousSwitch = process.env.LLV_TELEGRAM_COMMANDS;
let caseRoot: string;
beforeEach(async () => {
  caseRoot = await fs.mkdtemp(path.join(root, "case-"));
  process.env.LLV_STATE_DIR = path.join(caseRoot, "state");
  delete process.env.LLV_TELEGRAM_COMMANDS;
  resetProjectSettingsForTests();
});
afterAll(async () => {
  if (previousState === undefined) delete process.env.LLV_STATE_DIR; else process.env.LLV_STATE_DIR = previousState;
  if (previousSwitch === undefined) delete process.env.LLV_TELEGRAM_COMMANDS; else process.env.LLV_TELEGRAM_COMMANDS = previousSwitch;
  await fs.rm(root, { recursive: true, force: true });
});

const OWNER = "700000505";
const CHAT = "-1000000000101";
const TOPIC = 2;
const chatObject = { id: Number(CHAT), type: "supergroup", is_forum: true, title: "Reports" };
const t: TFunction = (key, params) => translate("en", key, params);
const stage = (id: string, next: string | null = null) => ({ id, kind: "run", role: { roleId: "builder" }, prompt: "", next, onFail: null });

function parked(overrides: Partial<Pipeline> = {}): Pipeline {
  return {
    id: "lane-aaaa1111", project: "fixture", task: "Stop repeated downloads", state: "needs_decision",
    stages: [stage("implement", "review"), stage("review")],
    runs: [{ stageId: "implement", attempts: [{ n: 2, state: "failed", verdict: { status: "fail", findings: ["P1 — one"], rankedFindings: [{ severity: "P1", text: "one" }] } }] }],
    cursor: { stageId: "implement", state: "running", input: null, activatedBy: null },
    ...overrides,
  } as unknown as Pipeline;
}
function inReview(overrides: Partial<Pipeline> = {}): Pipeline {
  return parked({
    state: "needs_review", cursor: null,
    reviewPending: { stageId: "review", attempt: 1, fixStageId: "implement", fixAttempt: 2, reviewedHead: "4f1c2a9d00", currentHead: "9b2e7d4c11", verdict: "fail", findings: 1, at: "" },
    ...overrides,
  } as Partial<Pipeline>);
}

const HEAD_A = "a".repeat(40);
const HEAD_B = "b".repeat(40);
const BUILDER = { engine: "claude", model: null, effort: null, roleId: null, access: "read-write", promptScaffold: null };
const REVIEWER = { ...BUILDER, access: "read-only" };

/** A completed lane whose review passed on HEAD_A and whose pull request is #11. */
function mergeable(overrides: Partial<Pipeline> = {}): Pipeline {
  return {
    id: "lane-bbbb2222", project: "fixture", task: "Stop repeated downloads", taskIds: [], state: "completed", closedAt: "2026-11-10T11:00:00Z", hiddenAt: null,
    createdAt: "2026-11-10T09:00:00Z", lastPassedCommit: HEAD_A, cursor: null,
    delivery: { target: { remote: "https://github.com/acme/widgets.git", pr: 11 } },
    stages: [
      { id: "build", kind: "run", prompt: "build", next: "review", onFail: null, effectiveRole: BUILDER },
      { id: "review", kind: "run", prompt: "review", next: null, onFail: { to: "build", maxRounds: 2 }, effectiveRole: REVIEWER },
    ],
    runs: [
      { stageId: "build", attempts: [{ n: 1, state: "passed", effectiveRole: BUILDER }] },
      { stageId: "review", attempts: [{ n: 1, state: "passed", effectiveRole: REVIEWER }] },
    ],
    reviewAcceptances: [],
    ...overrides,
  } as unknown as Pipeline;
}
const mergeRecord = (overrides: Record<string, unknown> = {}) => ({
  state: "queued", by: null, repository: "acme/widgets", prNumber: 11, policyChangedAt: "", reviewedHead: HEAD_A, chain: [HEAD_A], updates: [], seenChecks: [],
  head: null, headSeenAt: null, lastChecks: null, readAt: null, nextReadAt: null, requestedAt: "", mergedHead: null, mergeCommit: null, method: null,
  mergedAt: null, attempts: 0, reason: null, blockedAt: null, updatedAt: "", requestedBy: "operator", ...overrides,
}) as unknown as Pipeline["merge"];

interface Harness {
  clock: { at: Date };
  forge: Map<string, { state: "open" | "draft" | "merged" | "closed"; headRefOid?: string }>;
  service: TelegramBotService;
  store: TelegramBotStore;
  transport: FakeBotTransport;
  lanes: Map<string, Pipeline>;
  acts: Array<{ id: string; body: PatchPipelineRequest }>;
  actResult: { value: Awaited<ReturnType<LaneCardRuntime["act"]>> | "throw" };
  cards: LaneCardRuntime;
  commands: CardCommands & CommandRuntime;
  context: CardContext;
  file: string;
  restart(): LaneCardStore;
  press(db: LaneCardStore, input?: { id?: string; data?: string; from?: number; message?: number; thread?: number }): Promise<boolean>;
  toasts(): string[];
  sends(): Array<Record<string, unknown>>;
  edits(): Array<Record<string, unknown>>;
  buttons(call: Record<string, unknown>): Array<{ text: string; callback_data: string }>;
  close(): Promise<void>;
}

async function harness(): Promise<Harness> {
  const dir = await fs.mkdtemp(path.join(caseRoot, "bot-"));
  const store = new TelegramBotStore(path.join(dir, "bot.sqlite"));
  const transport = new FakeBotTransport();
  let token: string | null = null;
  const now = new Date("2026-11-10T12:00:00Z");
  const service = new TelegramBotService({ ...productionTelegramBotDependencies(), openStore: () => store, removeStoreFiles: () => {},
    transportFor: () => transport, now: () => now, saveToken: value => { token = value; }, removeToken: () => { token = null; },
    withStoredToken: consume => token ? consume(token, "42") : null, publishMessage: () => {}, reportReplies: undefined, clones: undefined,
    publicationTarget: () => null });
  transport.script("getMe", ok({ id: 42, is_bot: true, first_name: "Fixture", username: "fixture_bot" }));
  await service.connect(fakeBotToken());
  await service.stopPoller();
  store.applyUpdates([{ update_id: 1, message: { message_id: 1, date: now.getTime() / 1000, chat: chatObject, text: "hello" } }], now);
  service.setChat(CHAT, "fixture-reports", true);
  let nextMessage = 100;
  transport.handlers.sendMessage = () => ok({ message_id: nextMessage++, date: now.getTime() / 1000, chat: chatObject });
  transport.handlers.editMessageText = () => ok(true);
  transport.handlers.answerCallbackQuery = () => ok(true);

  const lanes = new Map<string, Pipeline>();
  const acts: Harness["acts"] = [];
  const actResult: Harness["actResult"] = { value: { ok: true } };
  const file = path.join(dir, "lane-cards.sqlite");
  const opened: LaneCardStore[] = [];
  const restart = () => { const db = new LaneCardStore(file); opened.push(db); return db; };
  const clock = { at: now };
  const forge: Harness["forge"] = new Map([["acme/widgets#11", { state: "open", headRefOid: HEAD_A }]]);
  const cards: LaneCardRuntime = {
    now: () => clock.at, open: restart,
    mergeOffer: lane => laneMergeOffer(lane, (repository, number) => forge.get(`${repository}#${number}`) ?? null, clock.at.getTime()), lanes: async () => [...lanes.values()], read: id => [...lanes.values()].find(lane => lane.id === id) ?? null,
    act: async (id, body) => {
      acts.push({ id, body });
      if (actResult.value === "throw") throw new Error("connection lost");
      return actResult.value;
    },
  };
  const commands = { destinations: () => [{ project: "fixture", projectName: "Delegatus-own", chat: CHAT, topicId: TOPIC }],
    deny: () => EMPTY_DENY_LIST, locale: () => "en" as const } as unknown as CardCommands & CommandRuntime;
  const context: CardContext = { service, store, operatorId: () => OWNER };
  const press: Harness["press"] = (db, input = {}) => handleCardPress(callback(input), context, commands, cards, db);
  const callback = (input: { id?: string; data?: string; from?: number; message?: number; thread?: number }): TgUpdate => ({ update_id: 9, callback_query: {
    id: input.id ?? "cb-1", from: { id: input.from ?? Number(OWNER), is_bot: false }, data: input.data ?? "",
    message: { message_id: input.message ?? 100, date: 1, chat: chatObject, message_thread_id: input.thread ?? TOPIC, is_topic_message: true } } } as unknown as TgUpdate);
  const sends = () => transport.callsOf("sendMessage").map(call => call.params);
  const edits = () => transport.callsOf("editMessageText").map(call => call.params);
  return { clock, forge, service, store, transport, lanes, acts, actResult, cards, commands, context, file, restart, press, sends, edits,
    toasts: () => transport.callsOf("answerCallbackQuery").map(call => String(call.params.text)),
    buttons: call => ((call.reply_markup as { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> }).inline_keyboard).flat(),
    close: async () => { for (const db of opened) try { db.close(); } catch { /* already closed */ } await service.remove(); store.close(); } };
}
async function withHarness(run: (h: Harness) => Promise<void>) {
  const h = await harness();
  try { await run(h); } finally { await h.close(); }
}
const sync = (h: Harness, db: LaneCardStore) => syncLaneCards(h.context, h.commands, h.cards, db);
const data = (h: Harness, index = 0) => h.buttons(h.sends()[index]!).map(button => button.callback_data);
const find = (h: Harness, code: string, call: Record<string, unknown>) => h.buttons(call).find(button => button.callback_data.endsWith(`:${code}`))!;

test("a parked lane gets one card in its project topic with the phone view's actions and no merge", async () => {
  await withHarness(async h => {
    h.lanes.set("a", parked());
    await sync(h, h.restart());
    expect(h.sends()).toHaveLength(1);
    const call = h.sends()[0]!;
    expect(call.chat_id).toBe(Number(CHAT));
    expect(call.message_thread_id).toBe(TOPIC);
    const text = String(call.text);
    expect(text).toContain("Stop repeated downloads");
    expect(text).toContain("Implement failed");
    expect(h.buttons(call).map(button => button.callback_data.split(":")[2] + ":" + button.callback_data.split(":")[3])).toEqual(["1:sk", "1:rt", "1:pa", "1:cl"]);
    for (const button of h.buttons(call)) expect(Buffer.byteLength(button.callback_data)).toBeLessThanOrEqual(64);
    expect(h.buttons(call).map(button => button.text).join("|")).not.toMatch(/merge/i);
  });
});

test("a parked review offers accept as is, pause and close and never retry, skip or merge", async () => {
  await withHarness(async h => {
    h.lanes.set("a", inReview());
    await sync(h, h.restart());
    expect(data(h).map(entry => entry.split(":")[3])).toEqual(["ah", "pa", "cl"]);
  });
});

test("every state offers what the phone view offers for it, and a draft or closed lane offers nothing", () => {
  const nameOf = (entry: { id: string }) => entry.id;
  const cases: Pipeline[] = [parked(), inReview(), parked({ state: "paused" }), parked({ state: "running" }), parked({ state: "completed" }),
    parked({ state: "draft" }), parked({ state: "closed" })];
  for (const pipeline of cases) {
    const own: PipelineActionKind[] = laneOffers(pipeline, t, nameOf as never).map(offer => offer.action).filter(action => action === "pause" || action === "resume" || action === "close");
    const phone = mobilePipelineActions(pipeline).map(spec => spec.action);
    expect(own).toEqual(phone);
    expect(laneOffers(pipeline, t, nameOf as never).some(offer => offer.action === "retry-merge" || offer.action === "dismiss" || offer.action === "continue-review")).toBe(false);
  }
});

test("a second pass and a restart send no second card, and a lane that is not parked gets none", async () => {
  await withHarness(async h => {
    h.lanes.set("a", parked());
    h.lanes.set("b", parked({ id: "lane-bbbb2222", state: "running" }));
    await sync(h, h.restart());
    await sync(h, h.restart());
    await sync(h, h.restart());
    expect(h.sends()).toHaveLength(1);
    expect(h.edits()).toHaveLength(0);
  });
});

test("a project without a mapped topic gets no card and nothing goes to General", async () => {
  await withHarness(async h => {
    h.lanes.set("a", parked({ project: "unmapped" } as Partial<Pipeline>));
    await sync(h, h.restart());
    expect(h.sends()).toHaveLength(0);
  });
});

test("an unconfirmed send is never repeated", async () => {
  await withHarness(async h => {
    h.lanes.set("a", parked());
    h.transport.handlers.sendMessage = () => ({ ok: false, kind: "timed_out", status: null, description: null, retryAfterSeconds: null, migrateToChatId: null });
    const db = h.restart();
    await sync(h, db);
    await sync(h, h.restart());
    expect(h.sends()).toHaveLength(1);
  });
});

test("a refused send is tried again on the next pass", async () => {
  await withHarness(async h => {
    h.lanes.set("a", parked());
    let calls = 0;
    const accepted = h.transport.handlers.sendMessage!;
    h.transport.handlers.sendMessage = (params, options) => ++calls === 1 ? refused(500, "server error") : accepted(params, options);
    await sync(h, h.restart());
    await sync(h, h.restart());
    expect(h.sends()).toHaveLength(2);
    expect(h.restart().liveAll()).toHaveLength(1);
  });
});

test("a lane that stops waiting edits its card to a final state without buttons instead of posting again", async () => {
  await withHarness(async h => {
    h.lanes.set("a", parked());
    const db = h.restart();
    await sync(h, db);
    h.lanes.set("a", parked({ state: "running" }));
    await sync(h, db);
    expect(h.sends()).toHaveLength(1);
    expect(h.edits()).toHaveLength(1);
    expect(h.edits()[0]!.message_id).toBe(100);
    expect(String(h.edits()[0]!.text)).toContain("running again");
    expect(h.buttons(h.edits()[0]!)).toEqual([]);
    expect(db.liveAll()).toHaveLength(0);
    await sync(h, db);
    expect(h.edits()).toHaveLength(1);
  });
});

test("a lane that moves to a new stop gets a new card and the old one is settled", async () => {
  await withHarness(async h => {
    h.lanes.set("a", parked());
    const db = h.restart();
    await sync(h, db);
    h.lanes.set("a", inReview());
    await sync(h, db);
    expect(h.sends()).toHaveLength(2);
    expect(h.edits()).toHaveLength(1);
    expect(String(h.edits()[0]!.text)).toContain("moved on");
    expect(db.liveAll()).toHaveLength(1);
    expect(laneEpisode(parked())).not.toBe(laneEpisode(inReview()));
  });
});

test("a paused lane keeps its card with resume and close only", async () => {
  await withHarness(async h => {
    h.lanes.set("a", parked());
    const db = h.restart();
    await sync(h, db);
    h.lanes.set("a", parked({ state: "paused" }));
    await sync(h, db);
    expect(h.sends()).toHaveLength(1);
    const edited = h.edits()[0]!;
    expect(String(edited.text)).toContain("Paused");
    expect(h.buttons(edited).map(button => button.callback_data.split(":")[3])).toEqual(["re", "cl"]);
    expect(db.liveAll()).toHaveLength(1);
  });
});

test("a card whose lane is gone settles", async () => {
  await withHarness(async h => {
    h.lanes.set("a", parked());
    const db = h.restart();
    await sync(h, db);
    h.lanes.clear();
    await sync(h, db);
    expect(h.edits()).toHaveLength(1);
    expect(String(h.edits()[0]!.text)).toContain("gone");
    expect(db.liveAll()).toHaveLength(0);
  });
});

test("only the paired owner's press does anything", async () => {
  await withHarness(async h => {
    h.lanes.set("a", parked());
    const db = h.restart();
    await sync(h, db);
    const retry = find(h, "rt", h.sends()[0]!).callback_data;
    expect(await h.press(db, { id: "cb-x", data: retry, from: 111 })).toBe(true);
    expect(h.acts).toHaveLength(0);
    expect(h.toasts()).toEqual(["Only the paired owner can use these buttons."]);
    expect(db.press("cb-x")).toBeNull();
    // The card is untouched, so the owner can still press it.
    expect(await h.press(db, { id: "cb-owner", data: retry })).toBe(true);
    expect(h.acts).toHaveLength(1);
  });
});

test("a press from an unpaired install does nothing", async () => {
  await withHarness(async h => {
    h.lanes.set("a", parked());
    const db = h.restart();
    await sync(h, db);
    const retry = find(h, "rt", h.sends()[0]!).callback_data;
    h.context.operatorId = () => null;
    await h.press(db, { data: retry });
    expect(h.acts).toHaveLength(0);
  });
});

test("a press on a message outside the card's topic is stale", async () => {
  await withHarness(async h => {
    h.lanes.set("a", parked());
    const db = h.restart();
    await sync(h, db);
    const retry = find(h, "rt", h.sends()[0]!).callback_data;
    await h.press(db, { id: "cb-a", data: retry, thread: 9 });
    await h.press(db, { id: "cb-b", data: retry, message: 555 });
    expect(h.acts).toHaveLength(0);
    expect(h.toasts()).toEqual(["This card is out of date. Nothing was done.", "This card is out of date. Nothing was done."]);
  });
});

test("retry and skip run the engine's stage-guarded action once", async () => {
  for (const [code, action] of [["rt", "retry-stage"], ["sk", "skip-stage"]] as const) {
    await withHarness(async h => {
      h.lanes.set("a", parked());
      const db = h.restart();
      await sync(h, db);
      await h.press(db, { id: "cb-1", data: find(h, code, h.sends()[0]!).callback_data });
      expect(h.acts).toHaveLength(1);
      expect(h.acts[0]!.id).toBe("lane-aaaa1111");
      expect(h.acts[0]!.body.action).toBe(action);
      expect(h.acts[0]!.body.expectedStageId).toBe("implement");
      expect(h.acts[0]!.body.expectedAttempt).toBe(2);
      expect(h.toasts()).toHaveLength(1);
      expect(h.toasts()[0]).toMatch(/^Done: /);
    });
  }
});

test("accept as is runs accept-head with the revision read now and a request id fixed by the card", async () => {
  await withHarness(async h => {
    h.lanes.set("a", inReview());
    const db = h.restart();
    await sync(h, db);
    const accept = find(h, "ah", h.sends()[0]!).callback_data;
    await h.press(db, { id: "cb-1", data: accept });
    expect(h.acts).toHaveLength(1);
    const body = h.acts[0]!.body;
    expect(body.action).toBe("accept-head");
    expect(body.expectedRevision).toBe(pipelineRevision(inReview()));
    expect(String(body.clientRequestId)).toMatch(/^telegram-card-[0-9a-f]{32}$/);
    const first = body.clientRequestId;
    // A fresh tap of the same card version after a lost answer carries the same request id.
    await h.press(db, { id: "cb-2", data: accept });
    expect(h.acts).toHaveLength(1);
    expect(first).toBeTruthy();
  });
});

test("pause, resume and close map to the existing actions", async () => {
  await withHarness(async h => {
    h.lanes.set("a", parked());
    const db = h.restart();
    await sync(h, db);
    await h.press(db, { id: "cb-p", data: find(h, "pa", h.sends()[0]!).callback_data });
    expect(h.acts.map(entry => entry.body)).toEqual([{ action: "pause" }]);
  });
  await withHarness(async h => {
    h.lanes.set("a", parked());
    const db = h.restart();
    await sync(h, db);
    h.lanes.set("a", parked({ state: "paused" }));
    await sync(h, db);
    const resume = find(h, "re", h.edits()[0]!).callback_data;
    await h.press(db, { id: "cb-r", data: resume, message: 100 });
    expect(h.acts.map(entry => entry.body)).toEqual([{ action: "resume" }]);
  });
  await withHarness(async h => {
    h.lanes.set("a", inReview());
    const db = h.restart();
    await sync(h, db);
    await h.press(db, { id: "cb-c", data: find(h, "cl", h.sends()[0]!).callback_data });
    expect(h.acts.map(entry => entry.body)).toEqual([{ action: "close" }]);
  });
});

test("a repeated callback id acts once and answers the same text, also after a restart", async () => {
  await withHarness(async h => {
    h.lanes.set("a", parked());
    const db = h.restart();
    await sync(h, db);
    const retry = find(h, "rt", h.sends()[0]!).callback_data;
    await h.press(db, { id: "cb-1", data: retry });
    await h.press(db, { id: "cb-1", data: retry });
    await h.press(h.restart(), { id: "cb-1", data: retry });
    expect(h.acts).toHaveLength(1);
    const toasts = h.toasts();
    expect(toasts).toHaveLength(3);
    expect(new Set(toasts).size).toBe(1);
  });
});

test("a second tap with a new callback id on the same card version is refused as stale", async () => {
  await withHarness(async h => {
    h.lanes.set("a", parked());
    const db = h.restart();
    await sync(h, db);
    const retry = find(h, "rt", h.sends()[0]!).callback_data;
    const skip = find(h, "sk", h.sends()[0]!).callback_data;
    await h.press(db, { id: "cb-1", data: retry });
    await h.press(db, { id: "cb-2", data: retry });
    await h.press(db, { id: "cb-3", data: skip });
    expect(h.acts).toHaveLength(1);
    expect(h.toasts().slice(1)).toEqual(["This card is out of date. Nothing was done.", "This card is out of date. Nothing was done."]);
    expect(db.press("cb-2")?.outcome).toBe("refused");
  });
});

test("a button of an older card version is stale", async () => {
  await withHarness(async h => {
    h.lanes.set("a", parked());
    const db = h.restart();
    await sync(h, db);
    const retry = find(h, "rt", h.sends()[0]!).callback_data;
    h.lanes.set("a", parked({ state: "paused" }));
    await sync(h, db);
    h.lanes.set("a", parked());
    await sync(h, db);
    await h.press(db, { id: "cb-1", data: retry });
    expect(h.acts).toHaveLength(0);
    expect(h.toasts()).toEqual(["This card is out of date. Nothing was done."]);
  });
});

test("a press after the lane moved on is refused without calling the engine", async () => {
  await withHarness(async h => {
    h.lanes.set("a", parked());
    const db = h.restart();
    await sync(h, db);
    const retry = find(h, "rt", h.sends()[0]!).callback_data;
    h.lanes.set("a", parked({ state: "running" }));
    await h.press(db, { id: "cb-1", data: retry });
    expect(h.acts).toHaveLength(0);
    expect(h.toasts()).toEqual(["The lane has moved on. Nothing was done."]);
    expect(db.press("cb-1")?.outcome).toBe("refused");
  });
});

test("a retry on a lane that now waits on another attempt is refused", async () => {
  await withHarness(async h => {
    h.lanes.set("a", parked());
    const db = h.restart();
    await sync(h, db);
    const retry = find(h, "rt", h.sends()[0]!).callback_data;
    h.lanes.set("a", parked({ runs: [{ stageId: "implement", attempts: [{ n: 3, state: "failed", verdict: { status: "fail", findings: [] } }] }] } as unknown as Partial<Pipeline>));
    await h.press(db, { id: "cb-1", data: retry });
    expect(h.acts).toHaveLength(0);
  });
});

test("the engine's own refusal is shown and the card is not marked done", async () => {
  await withHarness(async h => {
    h.lanes.set("a", parked());
    const db = h.restart();
    await sync(h, db);
    h.actResult.value = { ok: false, error: "stage changed", code: "STAGE_CHANGED" };
    await h.press(db, { id: "cb-1", data: find(h, "rt", h.sends()[0]!).callback_data });
    expect(h.toasts()).toEqual(["The lane has moved on. Nothing was done."]);
    h.actResult.value = { ok: false, error: "nope" };
    await h.press(db, { id: "cb-2", data: find(h, "rt", h.sends()[0]!).callback_data });
    expect(h.acts).toHaveLength(1);
    expect(db.card(h.buttons(h.sends()[0]!)[0]!.callback_data.split(":")[1]!)?.note).toBeNull();
  });
});

test("an action whose result is unknown says so, and the same callback id is never run twice", async () => {
  await withHarness(async h => {
    h.lanes.set("a", parked());
    const db = h.restart();
    await sync(h, db);
    h.actResult.value = "throw";
    const retry = find(h, "rt", h.sends()[0]!).callback_data;
    await h.press(db, { id: "cb-1", data: retry });
    expect(h.toasts()).toEqual(["Not confirmed. Check the board before pressing again."]);
    expect(db.press("cb-1")?.outcome).toBeNull();
    // The same callback id is delivered again, now with a healthy engine: nothing runs and the answer stays "not confirmed".
    h.actResult.value = { ok: true };
    await h.press(db, { id: "cb-1", data: retry });
    expect(h.acts).toHaveLength(1);
    expect(h.toasts()).toEqual(Array(2).fill("Not confirmed. Check the board before pressing again."));
    // The same id after a restart is still not run.
    await h.press(h.restart(), { id: "cb-1", data: retry });
    expect(h.acts).toHaveLength(1);
  });
});

test("a sync reads live cards once and ignores lanes that are neither parked nor holding a card", async () => {
  await withHarness(async h => {
    for (let i = 0; i < 50; i += 1) h.lanes.set(`done-${i}`, parked({ id: `done-${i}`, state: i % 2 ? "completed" : "closed" }));
    h.lanes.set("a", parked());
    const db = h.restart();
    let live = 0, liveAll = 0;
    const origLive = db.live.bind(db), origAll = db.liveAll.bind(db);
    db.live = id => { live += 1; return origLive(id); };
    db.liveAll = () => { liveAll += 1; return origAll(); };
    await sync(h, db);
    await sync(h, db);
    expect(h.sends()).toHaveLength(1);
    expect(live).toBe(0);
    expect(liveAll).toBe(2);
    // A paused lane keeps its card current, and a lane that left the registry settles its card.
    h.lanes.set("a", parked({ state: "paused" }));
    await sync(h, db);
    expect(h.edits()).toHaveLength(1);
    expect(h.buttons(h.edits()[0]!).map(button => button.text)).toContain("Resume");
    h.lanes.delete("a");
    await sync(h, db);
    expect(db.liveAll()).toHaveLength(0);
  });
});

test("after an action the card is edited to show the result instead of reposting", async () => {
  await withHarness(async h => {
    h.lanes.set("a", parked());
    const db = h.restart();
    await sync(h, db);
    await h.press(db, { id: "cb-1", data: find(h, "rt", h.sends()[0]!).callback_data });
    h.lanes.set("a", parked({ state: "running" }));
    await sync(h, db);
    expect(h.sends()).toHaveLength(1);
    expect(h.edits()).toHaveLength(1);
    const text = String(h.edits()[0]!.text);
    expect(text).toContain("Done: ");
    expect(text).toContain("running again");
    expect(h.buttons(h.edits()[0]!)).toEqual([]);
  });
});

test("a card that is still waiting after an action is edited to carry a new version", async () => {
  await withHarness(async h => {
    h.lanes.set("a", parked());
    const db = h.restart();
    await sync(h, db);
    const retry = find(h, "rt", h.sends()[0]!).callback_data;
    await h.press(db, { id: "cb-1", data: retry });
    await sync(h, db);
    expect(h.edits()).toHaveLength(1);
    expect(String(h.edits()[0]!.text)).toContain("Done: ");
    const versions = h.buttons(h.edits()[0]!).map(button => button.callback_data.split(":")[2]);
    expect(new Set(versions).size).toBe(1);
    expect(versions[0]).not.toBe("1");
    // The old button no longer works; the new one does.
    await h.press(db, { id: "cb-old", data: retry });
    expect(h.acts).toHaveLength(1);
    await h.press(db, { id: "cb-new", data: find(h, "rt", h.edits()[0]!).callback_data });
    expect(h.acts).toHaveLength(2);
  });
});

test("a failed edit is retried on the next pass", async () => {
  await withHarness(async h => {
    h.lanes.set("a", parked());
    const db = h.restart();
    await sync(h, db);
    h.lanes.set("a", parked({ state: "running" }));
    let fail = true;
    h.transport.handlers.editMessageText = () => fail ? refused(500, "server error") : ok(true);
    await sync(h, db);
    fail = false;
    await sync(h, db);
    expect(h.edits()).toHaveLength(2);
    expect(db.liveAll()).toHaveLength(0);
  });
});

test("revoking the destination or the module blocks sending, editing and pressing", async () => {
  await withHarness(async h => {
    h.lanes.set("a", parked());
    process.env.LLV_TELEGRAM_COMMANDS = "0";
    await sync(h, h.restart());
    expect(h.sends()).toHaveLength(0);
    delete process.env.LLV_TELEGRAM_COMMANDS;
    const db = h.restart();
    await sync(h, db);
    expect(h.sends()).toHaveLength(1);
    const retry = find(h, "rt", h.sends()[0]!).callback_data;
    process.env.LLV_TELEGRAM_COMMANDS = "0";
    await h.press(db, { id: "cb-1", data: retry });
    expect(h.acts).toHaveLength(0);
    h.lanes.set("a", parked({ state: "running" }));
    await sync(h, db);
    expect(h.edits()).toHaveLength(0);
    delete process.env.LLV_TELEGRAM_COMMANDS;
    h.commands.destinations = () => [];
    await h.press(db, { id: "cb-2", data: retry });
    expect(h.acts).toHaveLength(0);
    expect(h.toasts().every(text => text === "This card is out of date. Nothing was done.")).toBe(true);
  });
});

test("destination revoked while the post is selected sends nothing", async () => {
  await withHarness(async h => {
    h.lanes.set("a", parked());
    let calls = 0;
    h.commands.destinations = () => calls++ < 2 ? [{ project: "fixture", projectName: "Delegatus-own", chat: CHAT, topicId: TOPIC }] : [];
    await sync(h, h.restart());
    expect(h.sends()).toHaveLength(0);
  });
});

test("unknown buttons and malformed data are consumed without effect, other presses are left alone", async () => {
  await withHarness(async h => {
    h.lanes.set("a", parked());
    const db = h.restart();
    await sync(h, db);
    expect(await h.press(db, { id: "cb-1", data: "lc:zz:1:rt" })).toBe(true);
    expect(await h.press(db, { id: "cb-2", data: "lc:0000000000000000:1:rt" })).toBe(true);
    expect(await h.press(db, { id: "cb-3", data: "other:1" })).toBe(false);
    expect(h.acts).toHaveLength(0);
    expect(h.toasts()).toEqual(["Unknown button. Nothing was done.", "This card is out of date. Nothing was done."]);
  });
});

test("the bot's poll hook consumes presses, runs the action and keeps other updates", async () => {
  await withHarness(async h => {
    h.lanes.set("a", parked());
    await interceptBotUpdates({ service: h.service, store: h.store, updates: [], botId: "42", operatorId: () => OWNER }, h.commands, h.cards);
    expect(h.sends()).toHaveLength(1);
    const retry = find(h, "rt", h.sends()[0]!).callback_data;
    const press = { update_id: 10, callback_query: { id: "cb-1", from: { id: Number(OWNER), is_bot: false }, data: retry,
      message: { message_id: 100, date: 1, chat: chatObject, message_thread_id: TOPIC, is_topic_message: true } } } as unknown as TgUpdate;
    const foreign = { update_id: 11, callback_query: { id: "cb-2", from: { id: Number(OWNER), is_bot: false }, data: "other:1" } } as unknown as TgUpdate;
    const remaining = await interceptBotUpdates({ service: h.service, store: h.store, updates: [press, foreign], botId: "42", operatorId: () => OWNER }, h.commands, h.cards);
    expect(h.acts).toHaveLength(1);
    expect(remaining.map(update => update.update_id)).toEqual([11]);
    expect(h.sends()).toHaveLength(1);
  });
});

test("the module's kill switch leaves every update to ordinary routing", async () => {
  await withHarness(async h => {
    h.lanes.set("a", parked());
    process.env.LLV_TELEGRAM_COMMANDS = "0";
    const update = { update_id: 10, callback_query: { id: "cb-1", from: { id: Number(OWNER), is_bot: false }, data: "lc:0000000000000000:1:rt" } } as unknown as TgUpdate;
    const remaining = await interceptBotUpdates({ service: h.service, store: h.store, updates: [update], botId: "42", operatorId: () => OWNER }, h.commands, h.cards);
    expect(remaining).toEqual([update]);
    expect(h.sends()).toHaveLength(0);
  });
});

test("the card key is the stable prefix of the episode", () => {
  const episode = laneEpisode(parked())!;
  expect(cardKey(episode)).toBe(episode.slice(0, 16));
  expect(laneEpisode(parked())).toBe(episode);
  expect(laneEpisode(parked({ state: "running" }))).toBeNull();
});

async function withJournal(run: (lines: string[]) => Promise<void>) {
  const lines: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => { lines.push(args.map(String).join(" ")); };
  try { await run(lines); } finally { console.error = original; }
}

test("a card store that cannot open absorbs the owner's press, answers it, runs nothing and journals the place", async () => {
  await withHarness(async h => {
    h.lanes.set("a", parked());
    const db = h.restart();
    await sync(h, db);
    const data = find(h, "rt", h.sends()[0]!).callback_data;
    const press = { update_id: 10, callback_query: { id: "cb-1", from: { id: Number(OWNER), is_bot: false }, data,
      message: { message_id: 100, date: 1, chat: chatObject, message_thread_id: TOPIC, is_topic_message: true } } } as unknown as TgUpdate;
    const other = { update_id: 11, callback_query: { id: "cb-2", from: { id: Number(OWNER), is_bot: false }, data: "other:1" } } as unknown as TgUpdate;
    const broken: LaneCardRuntime = { ...h.cards, open: () => { throw Object.assign(new Error("disk I/O error at /private/path"), { code: "SQLITE_IOERR" }); } };
    await withJournal(async lines => {
      const remaining = await interceptBotUpdates({ service: h.service, store: h.store, updates: [press, other], botId: "42", operatorId: () => OWNER }, h.commands, broken);
      expect(remaining.map(update => update.update_id)).toEqual([11]);
      expect(h.acts).toHaveLength(0);
      expect(h.toasts()).toEqual(["Not confirmed. Check the board before pressing again."]);
      expect(lines).toEqual(["[telegram cards] open failed (SQLITE_IOERR)"]);
    });
  });
});

test("a lane read that throws during sync is journaled with its place and the poll carries on", async () => {
  await withHarness(async h => {
    h.lanes.set("a", parked());
    const failing: LaneCardRuntime = { ...h.cards, lanes: async () => { throw new Error("registry unreadable"); } };
    await withJournal(async lines => {
      const remaining = await interceptBotUpdates({ service: h.service, store: h.store, updates: [], botId: "42", operatorId: () => OWNER }, h.commands, failing);
      expect(remaining).toEqual([]);
      expect(lines).toEqual(["[telegram cards] sync failed (Error)"]);
      expect(h.sends()).toHaveLength(0);
    });
    await interceptBotUpdates({ service: h.service, store: h.store, updates: [], botId: "42", operatorId: () => OWNER }, h.commands, h.cards);
    expect(h.sends()).toHaveLength(1);
  });
});

test("a failure inside one lane's sync is journaled and the other lanes still get their cards", async () => {
  await withHarness(async h => {
    h.lanes.set("a", parked());
    h.lanes.set("b", parked({ id: "lane-bbbb2222" }));
    const db = h.restart();
    const realClaim = db.claim.bind(db);
    let first = true;
    db.claim = ((...args: Parameters<typeof db.claim>) => { if (first) { first = false; throw Object.assign(new Error("locked"), { code: "SQLITE_BUSY" }); } return realClaim(...args); }) as typeof db.claim;
    await withJournal(async lines => {
      await sync(h, db);
      expect(lines).toEqual(["[telegram cards] lane sync failed (SQLITE_BUSY)"]);
      expect(h.sends()).toHaveLength(1);
    });
  });
});

test("a press whose handling throws is consumed, answered as not confirmed and journaled", async () => {
  await withHarness(async h => {
    h.lanes.set("a", parked());
    await interceptBotUpdates({ service: h.service, store: h.store, updates: [], botId: "42", operatorId: () => OWNER }, h.commands, h.cards);
    const data = find(h, "rt", h.sends()[0]!).callback_data;
    const press = { update_id: 10, callback_query: { id: "cb-1", from: { id: Number(OWNER), is_bot: false }, data,
      message: { message_id: 100, date: 1, chat: chatObject, message_thread_id: TOPIC, is_topic_message: true } } } as unknown as TgUpdate;
    const throwing: LaneCardRuntime = { ...h.cards, read: () => { throw Object.assign(new Error("boom"), { code: "SQLITE_CORRUPT" }); } };
    await withJournal(async lines => {
      const remaining = await interceptBotUpdates({ service: h.service, store: h.store, updates: [press], botId: "42", operatorId: () => OWNER }, h.commands, throwing);
      expect(remaining).toEqual([]);
      expect(h.acts).toHaveLength(0);
      expect(h.toasts()).toEqual(["Not confirmed. Check the board before pressing again."]);
      expect(lines).toEqual(["[telegram cards] press failed (SQLITE_CORRUPT)"]);
    });
  });
});

const last = (h: Harness) => h.edits().at(-1)!;
const textOf = (call: Record<string, unknown>) => String(call.text);
const codes = (h: Harness, call: Record<string, unknown>) => h.buttons(call).map(button => button.callback_data.split(":")[3]);
async function mergeCardHarness(h: Harness, lane: Pipeline = mergeable()) {
  h.lanes.set("m", lane);
  const db = h.restart();
  await sync(h, db);
  return db;
}

test("a merge card is offered only for a completed, reviewed lane whose open pull request sits at the reviewed head", async () => {
  const cases: Array<[string, (h: Harness) => Pipeline]> = [
    ["merge-ready", () => mergeable()],
    ["review failed", () => mergeable({ runs: [{ stageId: "build", attempts: [{ n: 1, state: "passed", effectiveRole: BUILDER }] },
      { stageId: "review", attempts: [{ n: 1, state: "failed", effectiveRole: REVIEWER }] }] } as Partial<Pipeline>)],
    ["hidden", () => mergeable({ hiddenAt: "2026-11-10T11:30:00Z" })],
    ["no pull request", () => mergeable({ delivery: undefined })],
    ["merge already queued", () => mergeable({ merge: mergeRecord({ state: "queued" }) })],
    ["merge running", () => mergeable({ merge: mergeRecord({ state: "checking" }) })],
    ["merged", () => mergeable({ merge: mergeRecord({ state: "merged" }) })],
    ["finished long ago", () => mergeable({ closedAt: "2026-10-01T11:00:00Z" })],
    ["no reviewed commit", () => mergeable({ lastPassedCommit: undefined })],
    ["still running", () => mergeable({ state: "running" })],
  ];
  const offered: string[] = [];
  for (const [name, build] of cases) {
    await withHarness(async h => {
      await mergeCardHarness(h, build(h));
      if (h.sends().length) offered.push(name);
    });
  }
  expect(offered).toEqual(["merge-ready"]);
  const forgeCases: Array<[string, { state: "open" | "draft" | "merged" | "closed"; headRefOid?: string } | null]> = [
    ["closed", { state: "closed", headRefOid: HEAD_A }], ["merged", { state: "merged", headRefOid: HEAD_A }], ["draft", { state: "draft", headRefOid: HEAD_A }],
    ["head moved", { state: "open", headRefOid: HEAD_B }], ["head unknown", { state: "open" }], ["unknown", null],
  ];
  for (const [name, entry] of forgeCases) {
    await withHarness(async h => {
      if (entry) h.forge.set("acme/widgets#11", entry); else h.forge.delete("acme/widgets#11");
      await mergeCardHarness(h);
      expect([name, h.sends().length]).toEqual([name, 0]);
    });
  }
});

test("the merge card names the PR and head, offers only Merge, and a second pass posts nothing more", async () => {
  await withHarness(async h => {
    const db = await mergeCardHarness(h);
    await sync(h, h.restart());
    expect(h.sends()).toHaveLength(1);
    const call = h.sends()[0]!;
    expect(call.chat_id).toBe(Number(CHAT));
    expect(textOf(call)).toContain("PR #11 · head " + HEAD_A.slice(0, 12));
    expect(textOf(call)).toContain("Ready to merge");
    expect(codes(h, call)).toEqual(["mg"]);
    expect(h.acts).toHaveLength(0);
    expect(db.card(mergeCardKey("lane-bbbb2222", { pr: 11, head: HEAD_A }))?.state).toBe("open");
  });
});

test("the first press only asks; the second press on Confirm merges once through the engine's retry-merge", async () => {
  await withHarness(async h => {
    const db = await mergeCardHarness(h);
    await h.press(db, { id: "ask", data: find(h, "mg", h.sends()[0]!).callback_data });
    expect(h.acts).toHaveLength(0);
    expect(h.toasts().at(-1)).toContain("Confirm within 2 minutes");
    const asked = last(h);
    expect(textOf(asked)).toContain(`Merge PR #11 at head ${HEAD_A.slice(0, 12)}?`);
    expect(codes(h, asked)).toEqual(["mc", "mx"]);
    await h.press(db, { id: "confirm", data: find(h, "mc", asked).callback_data });
    expect(h.acts).toHaveLength(1);
    expect(h.acts[0]).toEqual({ id: "lane-bbbb2222", body: expect.objectContaining({ action: "retry-merge", operatorRequest: true }) });
    expect(h.toasts().at(-1)).toContain("pre-merge gate runs first");
    // The engine queued the merge: the card reports it and offers nothing.
    h.lanes.set("m", mergeable({ merge: mergeRecord({ state: "checking", reason: "running the pre-merge gate on head " + HEAD_A.slice(0, 12) }) }));
    await sync(h, db);
    expect(textOf(last(h))).toContain("Merging: running the pre-merge gate on head " + HEAD_A.slice(0, 12));
    expect(h.buttons(last(h))).toEqual([]);
  });
});

test("a press from anyone but the paired owner never asks or confirms", async () => {
  await withHarness(async h => {
    const db = await mergeCardHarness(h);
    const merge = find(h, "mg", h.sends()[0]!).callback_data;
    await h.press(db, { id: "x1", data: merge, from: 111 });
    expect(db.confirm(mergeCardKey("lane-bbbb2222", { pr: 11, head: HEAD_A }))).toBeNull();
    await h.press(db, { id: "ask", data: merge });
    const confirm = find(h, "mc", last(h)).callback_data;
    await h.press(db, { id: "x2", data: confirm, from: 111 });
    expect(h.acts).toHaveLength(0);
    expect(h.toasts().filter(text => text === "Only the paired owner can use these buttons.")).toHaveLength(2);
  });
});

test("a confirmation asked by one account is not spent by another account that is now the owner", async () => {
  await withHarness(async h => {
    const db = await mergeCardHarness(h);
    await h.press(db, { id: "ask", data: find(h, "mg", h.sends()[0]!).callback_data });
    const confirm = find(h, "mc", last(h)).callback_data;
    h.context.operatorId = () => "700000999";
    await h.press(db, { id: "other", data: confirm, from: 700000999 });
    expect(h.acts).toHaveLength(0);
    expect(h.toasts().at(-1)).toContain("asked by another account");
  });
});

test("an expired confirmation merges nothing and the card offers Merge again", async () => {
  await withHarness(async h => {
    const db = await mergeCardHarness(h);
    await h.press(db, { id: "ask", data: find(h, "mg", h.sends()[0]!).callback_data });
    const confirm = find(h, "mc", last(h)).callback_data;
    h.clock.at = new Date(h.clock.at.getTime() + MERGE_CONFIRM_TTL_MS + 1000);
    await h.press(db, { id: "late", data: confirm });
    expect(h.acts).toHaveLength(0);
    expect(h.toasts().at(-1)).toContain("expired");
    expect(codes(h, last(h))).toEqual(["mg"]);
    // Before a press, the next pass already takes the stale confirmation off an unanswered card.
  });
});

test("an unanswered confirmation expires on the card by itself", async () => {
  await withHarness(async h => {
    const db = await mergeCardHarness(h);
    await h.press(db, { id: "ask", data: find(h, "mg", h.sends()[0]!).callback_data });
    expect(codes(h, last(h))).toEqual(["mc", "mx"]);
    h.clock.at = new Date(h.clock.at.getTime() + MERGE_CONFIRM_TTL_MS + 1000);
    await sync(h, db);
    expect(codes(h, last(h))).toEqual(["mg"]);
    expect(h.acts).toHaveLength(0);
  });
});

test("a cancelled confirmation does nothing and its old Confirm button cannot merge", async () => {
  await withHarness(async h => {
    const db = await mergeCardHarness(h);
    await h.press(db, { id: "ask", data: find(h, "mg", h.sends()[0]!).callback_data });
    const asked = last(h);
    await h.press(db, { id: "cancel", data: find(h, "mx", asked).callback_data });
    expect(h.toasts().at(-1)).toContain("Cancelled");
    expect(codes(h, last(h))).toEqual(["mg"]);
    await h.press(db, { id: "again", data: find(h, "mc", asked).callback_data });
    expect(h.acts).toHaveLength(0);
    expect(h.toasts().at(-1)).toContain("out of date");
  });
});

test("a head that moved between the presses refuses with a clear message and merges nothing", async () => {
  await withHarness(async h => {
    const db = await mergeCardHarness(h);
    await h.press(db, { id: "ask", data: find(h, "mg", h.sends()[0]!).callback_data });
    const confirm = find(h, "mc", last(h)).callback_data;
    // The branch got a new commit on the forge before the second press.
    h.forge.set("acme/widgets#11", { state: "open", headRefOid: HEAD_B });
    await h.press(db, { id: "late", data: confirm });
    expect(h.acts).toHaveLength(0);
    expect(h.toasts().at(-1)).toContain("no longer ready to merge");
    // The lane re-reviewed on the new head: that head gets its own card and the old one settles.
    h.lanes.set("m", mergeable({ lastPassedCommit: HEAD_B }));
    await sync(h, db);
    expect(h.sends()).toHaveLength(2);
    expect(textOf(h.sends()[1]!)).toContain(HEAD_B.slice(0, 12));
    expect(h.buttons(last(h))).toEqual([]);
    expect(textOf(last(h))).toContain("No longer waiting");
  });
});

test("a confirmation bound to another PR or head is refused by the store itself", async () => {
  await withHarness(async h => {
    const db = h.restart();
    const now = h.clock.at;
    const ask = (head: string) => db.ask({ cardKey: "k", userId: OWNER, prNumber: 11, head, expiresAt: new Date(now.getTime() + 60_000) }, now);
    ask(HEAD_A);
    expect(db.consume("k", { userId: OWNER, prNumber: 12, head: HEAD_A }, now)).toBe("moved");
    ask(HEAD_A);
    expect(db.consume("k", { userId: OWNER, prNumber: 11, head: HEAD_B }, now)).toBe("moved");
    ask(HEAD_A);
    expect(db.consume("k", { userId: "other", prNumber: 11, head: HEAD_A }, now)).toBe("user");
    expect(db.consume("k", { userId: OWNER, prNumber: 11, head: HEAD_A }, now)).toBe("consumed");
    expect(db.consume("k", { userId: OWNER, prNumber: 11, head: HEAD_A }, now)).toBe("none");
  });
});

test("a repeated Confirm callback id merges once, also after a restart, and a second tap with a new id is stale", async () => {
  await withHarness(async h => {
    const db = await mergeCardHarness(h);
    await h.press(db, { id: "ask", data: find(h, "mg", h.sends()[0]!).callback_data });
    const confirm = find(h, "mc", last(h)).callback_data;
    await h.press(db, { id: "confirm", data: confirm });
    await h.press(db, { id: "confirm", data: confirm });
    await h.press(h.restart(), { id: "confirm", data: confirm });
    await h.press(db, { id: "confirm-2", data: confirm });
    expect(h.acts).toHaveLength(1);
    const toasts = h.toasts();
    expect(toasts.slice(-4, -1).every(text => text === toasts.at(-4))).toBe(true);
    expect(toasts.at(-1)).toContain("out of date");
  });
});

test("a merge request whose result is unknown says so and is never run twice", async () => {
  await withHarness(async h => {
    const db = await mergeCardHarness(h);
    await h.press(db, { id: "ask", data: find(h, "mg", h.sends()[0]!).callback_data });
    const confirm = find(h, "mc", last(h)).callback_data;
    h.actResult.value = "throw";
    await h.press(db, { id: "confirm", data: confirm });
    expect(h.toasts().at(-1)).toContain("Not confirmed");
    h.actResult.value = { ok: true };
    await h.press(db, { id: "confirm", data: confirm });
    await h.press(db, { id: "confirm-2", data: confirm });
    expect(h.acts).toHaveLength(1);
    expect(h.toasts().at(-1)).toContain("out of date");
  });
});

test("the engine's refusal of the merge is shown on the card and the merge can be asked for again", async () => {
  await withHarness(async h => {
    const db = await mergeCardHarness(h);
    await h.press(db, { id: "ask", data: find(h, "mg", h.sends()[0]!).callback_data });
    h.actResult.value = { ok: false, error: "the merge is checking; only a stopped merge can be tried again" };
    await h.press(db, { id: "confirm", data: find(h, "mc", last(h)).callback_data });
    expect(h.toasts().at(-1)).toContain("refused");
    expect(textOf(last(h))).toContain("The action was refused");
    expect(codes(h, last(h))).toEqual(["mg"]);
    await h.press(db, { id: "ask-2", data: find(h, "mg", last(h)).callback_data });
    expect(codes(h, last(h))).toEqual(["mc", "mx"]);
    expect(textOf(last(h))).not.toContain("The action was refused");
  });
});

test("the card reports the gate running, the gate's refusal with a retry offer, and the merged commit", async () => {
  await withHarness(async h => {
    const db = await mergeCardHarness(h);
    h.lanes.set("m", mergeable({ merge: mergeRecord({ state: "checking", reason: "running the pre-merge gate on head " + HEAD_A.slice(0, 12) }) }));
    await sync(h, db);
    expect(textOf(last(h))).toContain("Merging: running the pre-merge gate");
    expect(h.buttons(last(h))).toEqual([]);

    h.lanes.set("m", mergeable({ merge: mergeRecord({ state: "blocked", reason: "the pre-merge gate refused this head: pre-merge: lint failed in <path>", attempts: 1 }) }));
    await sync(h, db);
    expect(textOf(last(h))).toContain("Merge stopped: The pre-merge gate refused this head: pre-merge: lint failed in &lt;path&gt;");
    expect(codes(h, last(h))).toEqual(["mg"]);

    h.lanes.set("m", mergeable({ merge: mergeRecord({ state: "merged", method: "squash", mergeCommit: "c0ffee1234567890".padEnd(40, "0"), attempts: 1 }) }));
    await sync(h, db);
    expect(textOf(last(h))).toContain("Merged (squash): c0ffee123456");
    expect(h.buttons(last(h))).toEqual([]);
    expect(db.card(mergeCardKey("lane-bbbb2222", { pr: 11, head: HEAD_A }))?.state).toBe("settled");
    expect(h.sends()).toHaveLength(1);
  });
});

test("the destination being revoked blocks the merge press", async () => {
  await withHarness(async h => {
    const db = await mergeCardHarness(h);
    await h.press(db, { id: "ask", data: find(h, "mg", h.sends()[0]!).callback_data });
    const confirm = find(h, "mc", last(h)).callback_data;
    process.env.LLV_TELEGRAM_COMMANDS = "0";
    try { await h.press(db, { id: "confirm", data: confirm }); } finally { delete process.env.LLV_TELEGRAM_COMMANDS; }
    expect(h.acts).toHaveLength(0);
  });
});
