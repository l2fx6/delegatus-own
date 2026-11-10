import { createHash } from "node:crypto";
import { privateClasses, type PublicDenyList } from "@/lib/bridge/publicSafe";
import { pipelineReviewSummary } from "@/lib/pipelines/failEdgeBudget";
import { latestAttempt } from "@/lib/pipelines/stageChip";
import { pipelineRevision } from "@/lib/pipelines/store";
import type { PatchPipelineRequest, Pipeline } from "@/lib/pipelines/types";
import { canonicalProject } from "@/lib/projects/aliases";
import { translate, type Locale } from "@/lib/i18n/core";
import type { TFunction } from "@/lib/i18n";
import { workspaceDirectiveChatAllowed } from "@/lib/telegram/bot/reportReplies";
import type { CardButton, CardResult } from "@/lib/telegram/bot/service";
import type { TelegramBotStore, TgCallbackQuery, TgUpdate } from "@/lib/telegram/bot/store";
import { answerLabel, parkedStage, pipelineAnswers, pipelineReason } from "@/components/pipelines/pipelineBlockModel";
import { stageNames } from "@/components/pipelines/pipelineModel";
import { pipelineActionOptions } from "@/components/kanban/stagesModel";
import { mappedProject, safeTitle, type CommandDestination } from "./commands";
import type { LaneCardRow, LaneCardStore } from "./laneCardStore";

/*
 * Decision cards: one Telegram message per parked lane state, with the buttons
 * the web phone view offers for that state. A press runs the pipeline engine's
 * own action (`patchPipeline`, the call behind PATCH /api/pipelines/:id) with
 * the same guards the board sends. Merge is never offered here.
 */

export type LaneActionCode = "rt" | "sk" | "ah" | "pa" | "re" | "cl";
const ACTION_OF: Record<LaneActionCode, PatchPipelineRequest["action"]> = {
  rt: "retry-stage", sk: "skip-stage", ah: "accept-head", pa: "pause", re: "resume", cl: "close",
};
const CODE_OF: Partial<Record<string, LaneActionCode>> = { "retry-stage": "rt", "skip-stage": "sk", "accept-head": "ah" };
const NEW_CARDS_PER_SYNC = 5;

export interface LaneCardRuntime {
  now(): Date;
  open(): LaneCardStore;
  lanes(): Promise<readonly Pipeline[]>;
  read(id: string): Pipeline | null;
  act(id: string, body: PatchPipelineRequest): Promise<{ ok: true } | { ok: false; error: string; code?: string }>;
}
export interface CardService {
  sendCard(input: { chat: string; topicId: number; text: string; buttons: readonly (readonly CardButton[])[] }, authorize: () => void): Promise<CardResult<{ messageId: number }>>;
  editCard(input: { chat: string; messageId: number; text: string; buttons: readonly (readonly CardButton[])[] }, authorize: () => void): Promise<CardResult<Record<string, never>>>;
  answerCallback(id: string, text: string): Promise<boolean>;
}
export interface CardContext {
  service: CardService;
  store: TelegramBotStore;
  operatorId: () => string | null;
}
export interface CardCommands {
  destinations(resolveChat: (chat: string) => string | null): readonly CommandDestination[];
  deny(): PublicDenyList;
  locale(): Locale;
}

const words = {
  en: {
    lane: "Lane", stage: "Stage", waiting: "Waiting for your decision", paused: "Paused",
    settledRunning: "No longer waiting: the lane is running again.", settledCompleted: "No longer waiting: the lane is completed.",
    settledClosed: "No longer waiting: the lane is closed.", settledMoved: "No longer waiting: the lane moved on.", settledGone: "No longer waiting: the lane is gone.",
    done: (label: string) => `Done: ${label}`,
    notOwner: "Only the paired owner can use these buttons.", stale: "This card is out of date. Nothing was done.",
    moved: "The lane has moved on. Nothing was done.", refused: "The action was refused. Nothing was done; check the board.",
    unconfirmed: "Not confirmed. Check the board before pressing again.", unknown: "Unknown button. Nothing was done.",
  },
  uk: {
    lane: "Лінія", stage: "Етап", waiting: "Чекає на ваше рішення", paused: "На паузі",
    settledRunning: "Більше не чекає: лінія знову працює.", settledCompleted: "Більше не чекає: лінію завершено.",
    settledClosed: "Більше не чекає: лінію закрито.", settledMoved: "Більше не чекає: лінія пішла далі.", settledGone: "Більше не чекає: лінії вже немає.",
    done: (label: string) => `Виконано: ${label}`,
    notOwner: "Ці кнопки доступні лише підтвердженому власнику.", stale: "Картка застаріла. Нічого не зроблено.",
    moved: "Лінія пішла далі. Нічого не зроблено.", refused: "Дію відхилено. Нічого не зроблено; перевірте дошку.",
    unconfirmed: "Не підтверджено. Перевірте дошку, перш ніж натискати знову.", unknown: "Невідома кнопка. Нічого не зроблено.",
  },
} as const;

/** One journal line naming the place and the error's code or name; never its message, which can carry paths. */
export function logCardFailure(place: string, error: unknown): void {
  const code = (error as { code?: unknown } | null)?.code;
  const name = error instanceof Error ? error.name : typeof error;
  console.error(`[telegram cards] ${place} failed (${typeof code === "string" && /^[A-Za-z0-9_]{1,40}$/.test(code) ? code : name})`);
}
export const unconfirmedText = (locale: Locale): string => words[locale].unconfirmed;
export const isCardPress = (update: TgUpdate): boolean => typeof update.callback_query?.data === "string" && update.callback_query.data.startsWith("lc:");

const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const PARKED = new Set<Pipeline["state"]>(["needs_decision", "needs_review"]);

/** What the lane is parked on: the same stop gets the same key, a new stage, attempt or reviewed head a new one. */
export function laneEpisode(pipeline: Pipeline): string | null {
  if (!PARKED.has(pipeline.state)) return null;
  const stage = parkedStage(pipeline);
  const attempt = stage ? latestAttempt(pipeline, stage.id)?.n ?? 0 : 0;
  const head = pipeline.state === "needs_review" ? pipelineReviewSummary(pipeline)?.currentHead ?? "" : "";
  return digest(["lane-card", pipeline.id, pipeline.state, stage?.id ?? "", attempt, head].join("\n"));
}
export const cardKey = (episode: string): string => episode.slice(0, 16);

export interface LaneOffer { code: LaneActionCode; action: PatchPipelineRequest["action"]; label: string; stageId: string | null; attempt: number | null }

/** The phone view's actions for this lane: its stage answers (never merge), pause or resume, and close. */
export function laneOffers(pipeline: Pipeline, t: TFunction, nameOf: Parameters<typeof pipelineAnswers>[1]): LaneOffer[] {
  if (pipeline.state === "draft" || pipeline.state === "closed") return [];
  const offers: LaneOffer[] = [];
  const answers = pipelineAnswers(pipeline, nameOf);
  if (answers && answers.kind !== "merge") for (const choice of answers.choices) {
    const code = CODE_OF[choice.action];
    if (code) offers.push({ code, action: choice.action, label: answerLabel(t, answers, choice, true), stageId: choice.stageId, attempt: choice.expectedAttempt });
  }
  for (const option of pipelineActionOptions(pipeline)) {
    if (option.refusal) continue;
    if (option.action === "pause") offers.push({ code: "pa", action: "pause", label: t("mobile2.pipeline.pause"), stageId: null, attempt: null });
    if (option.action === "resume") offers.push({ code: "re", action: "resume", label: t("mobile2.pipeline.resume"), stageId: null, attempt: null });
  }
  offers.push({ code: "cl", action: "close", label: t("mobile2.pipeline.archive"), stageId: null, attempt: null });
  return offers;
}

type Mode = "current" | "paused" | "settled";
interface Rendered { text: string; offers: LaneOffer[]; view: string }

function render(pipeline: Pipeline | null, mode: Mode, destination: { projectName: string }, note: string | null, commands: CardCommands): Rendered {
  const locale = commands.locale();
  const w = words[locale];
  const t: TFunction = (key, params) => translate(locale, key, params);
  const deny = commands.deny();
  const lines: string[] = [];
  let offers: LaneOffer[] = [];
  if (!pipeline) {
    lines.push(`<b>${escapeHtml(destination.projectName)}</b>`, w.settledGone);
  } else {
    const names = stageNames(t, pipeline);
    const nameOf = (stage: { id: string }) => safeTitle(names.get(stage.id) ?? stage.id, locale, deny);
    const stage = parkedStage(pipeline) ?? pipeline.stages.find(entry => entry.id === pipeline.cursor?.stageId) ?? null;
    lines.push(`<b>${escapeHtml(destination.projectName)}</b> · ${w.lane} ${escapeHtml(pipeline.id.slice(0, 8))}`, escapeHtml(safeTitle(pipeline.task, locale, deny)));
    if (stage) lines.push(`${w.stage}: ${escapeHtml(nameOf(stage as { id: string }))}`);
    if (mode === "current") {
      const reason = pipelineReason(t, pipeline, nameOf as Parameters<typeof pipelineReason>[2]);
      lines.push(escapeHtml(reason ?? w.waiting));
      offers = laneOffers(pipeline, t, nameOf as Parameters<typeof pipelineAnswers>[1]);
    } else if (mode === "paused") {
      lines.push(w.paused);
      offers = laneOffers(pipeline, t, nameOf as Parameters<typeof pipelineAnswers>[1]);
    } else {
      lines.push(pipeline.state === "running" || pipeline.state === "provisioning" ? w.settledRunning
        : pipeline.state === "completed" ? w.settledCompleted : pipeline.state === "closed" ? w.settledClosed : w.settledMoved);
    }
  }
  if (note) lines.push("", escapeHtml(note));
  const text = lines.join("\n");
  return { text, offers, view: digest(JSON.stringify([text, offers.map(offer => offer.code)])) };
}

function buttonsOf(row: LaneCardRow, offers: readonly LaneOffer[], version: number): CardButton[][] {
  const button = (offer: LaneOffer): CardButton => ({ text: offer.label, data: `lc:${row.key}:${version}:${offer.code}` });
  const answers = offers.filter(offer => offer.code === "rt" || offer.code === "sk" || offer.code === "ah");
  const rest = offers.filter(offer => !answers.includes(offer));
  return [answers.map(button), rest.map(button)].filter(line => line.length);
}

const resolveWith = (store: TelegramBotStore) => (chat: string) => store.resolveChat(chat)?.chatId ?? null;

/** True while this destination is still the project's mapped, allowed topic. */
function stillMapped(ctx: CardContext, commands: CardCommands, project: string, chat: string, topicId: number): boolean {
  return process.env.LLV_TELEGRAM_COMMANDS !== "0"
    && mappedProject(commands.destinations(resolveWith(ctx.store)), chat, topicId)?.project === project
    && workspaceDirectiveChatAllowed(ctx.store, project, chat);
}
const guard = (ctx: CardContext, commands: CardCommands, project: string, chat: string, topicId: number) => () => {
  if (!stillMapped(ctx, commands, project, chat, topicId)) throw new Error("Telegram card authority changed");
};

/** Posts, edits and settles cards so each project topic shows one card per parked lane state. General is never a destination. */
export async function syncLaneCards(ctx: CardContext, commands: CardCommands, cards: LaneCardRuntime, db: LaneCardStore): Promise<void> {
  const lanes = await cards.lanes();
  const byId = new Map(lanes.map(lane => [lane.id, lane]));
  const destinations = commands.destinations(resolveWith(ctx.store));
  let posted = 0;
  const projectName = (project: string) => destinations.find(d => d.project === project)?.projectName ?? project;
  // One query for every live card; lanes without a card matter only while parked. Cards of a lane the registry no longer holds settle too.
  const liveByLane = new Map<string, LaneCardRow[]>();
  for (const card of db.liveAll()) liveByLane.set(card.pipelineId, [...(liveByLane.get(card.pipelineId) ?? []), card]);
  const ids = new Set([...lanes.filter(lane => PARKED.has(lane.state)).map(lane => lane.id), ...liveByLane.keys()]);
  for (const id of ids) {
    const lane = byId.get(id) ?? null;
    const episode = lane ? laneEpisode(lane) : null;
    const key = episode ? cardKey(episode) : null;
    try {
      for (const card of liveByLane.get(id) ?? []) {
        if (card.state !== "open" || card.messageId === null) continue;
        const mode: Mode = !lane ? "settled" : card.key === key ? "current" : lane.state === "paused" ? "paused" : "settled";
        const next = render(lane, mode, { projectName: projectName(card.project) }, card.note, commands);
        if (next.view === card.view && card.shown === card.version) continue;
        const version = db.edit(card.key, card.version, { view: next.view, note: card.note }, cards.now());
        if (version === null) continue;
        const result = await ctx.service.editCard({ chat: card.chat, messageId: card.messageId, text: next.text, buttons: buttonsOf(card, next.offers, version) },
          guard(ctx, commands, card.project, card.chat, card.topicId)).catch((): CardResult<Record<string, never>> => ({ ok: false, definite: false, code: "authority" }));
        if (result.ok) {
          db.shownAt(card.key, version);
          if (mode === "settled") db.drop(card.key, cards.now());
        } else if (result.definite && result.code === "http_400") db.drop(card.key, cards.now());
      }
      if (!lane || !episode || !key || posted >= NEW_CARDS_PER_SYNC) continue;
      const destination = destinations.find(d => d.project === canonicalProject(lane.project));
      if (!destination || db.card(key)) continue;
      const next = render(lane, "current", destination, null, commands);
      const claim = { key, pipelineId: lane.id, project: destination.project, chat: destination.chat, topicId: destination.topicId, view: next.view, note: null };
      if (!db.claim(claim, cards.now())) continue;
      posted += 1;
      const row = db.card(key)!;
      const result = await ctx.service.sendCard({ chat: destination.chat, topicId: destination.topicId, text: next.text, buttons: buttonsOf(row, next.offers, 1) },
        guard(ctx, commands, destination.project, destination.chat, destination.topicId)).catch((): CardResult<{ messageId: number }> => ({ ok: false, definite: true, code: "authority" }));
      if (result.ok) db.posted(key, result.messageId, cards.now());
      else if (result.definite) db.release(key);
    } catch (error) { logCardFailure("lane sync", error); /* One lane's failure never stops the others or the poll. */ }
  }
}

function callbackOwner(query: TgCallbackQuery, operatorId: string | null): boolean {
  const m = query.message;
  return !!operatorId && query.from?.is_bot === false && Number.isSafeInteger(query.from.id) && query.from.id > 0 && String(query.from.id) === operatorId
    && !query.inline_message_id && !!m && m.chat.type === "supergroup" && Number.isSafeInteger(m.chat.id) && m.chat.id < 0
    && m.is_topic_message === true && Number.isSafeInteger(m.message_thread_id) && m.message_thread_id! > 0
    && Number.isSafeInteger(m.message_id) && m.message_id > 0;
}
const PRESS_DATA = /^lc:([0-9a-f]{16}):(\d{1,9}):(rt|sk|ah|pa|re|cl)$/;

/** True when the update was a card press and is consumed here, whatever the outcome. */
export async function handleCardPress(update: TgUpdate, ctx: CardContext, commands: CardCommands, cards: LaneCardRuntime, db: LaneCardStore): Promise<boolean> {
  const query = update.callback_query;
  if (!query || typeof query.data !== "string" || !query.data.startsWith("lc:")) return false;
  const w = words[commands.locale()];
  const answer = (text: string) => ctx.service.answerCallback(query.id, text).catch(() => false);
  if (typeof query.id !== "string" || !query.id) return true;
  if (!callbackOwner(query, ctx.operatorId())) { await answer(w.notOwner); return true; }
  const match = PRESS_DATA.exec(query.data);
  if (!match) { await answer(w.unknown); return true; }
  const [, key, versionText, code] = match as unknown as [string, string, string, LaneActionCode];
  const version = Number(versionText);
  const prior = db.press(query.id);
  // A press whose action may have run is never run again; only the card's own refresh reopens it.
  if (prior) { await answer(prior.outcome ? prior.text ?? w.stale : w.unconfirmed); return true; }
  const card = db.card(key);
  const message = query.message!;
  if (!card || card.state !== "open" || card.messageId !== message.message_id || card.chat !== String(message.chat.id) || card.topicId !== message.message_thread_id
    || !stillMapped(ctx, commands, card.project, card.chat, card.topicId)) {
    await answer(w.stale);
    return true;
  }
  const claim = db.claimPress({ callbackId: query.id, cardKey: key, version, action: code }, cards.now());
  if (claim.kind === "replay") { await answer(claim.press.outcome ? claim.press.text ?? w.stale : w.unconfirmed); return true; }
  if (claim.kind === "stale") { db.finishPress(query.id, "refused", w.stale); await answer(w.stale); return true; }
  const refuse = async (text: string) => { db.finishPress(query.id, "refused", text); await answer(text); return true; };
  const lane = cards.read(card.pipelineId);
  const locale = commands.locale();
  const t: TFunction = (k, p) => translate(locale, k, p);
  const deny = commands.deny();
  if (!lane) return refuse(w.moved);
  const names = stageNames(t, lane);
  const nameOf = (stage: { id: string }) => safeTitle(names.get(stage.id) ?? stage.id, locale, deny);
  const offer = laneOffers(lane, t, nameOf as Parameters<typeof pipelineAnswers>[1]).find(candidate => candidate.code === code);
  const episode = laneEpisode(lane);
  const current = episode ? cardKey(episode) === card.key : lane.state === "paused";
  if (!offer || !current || (lane.state === "paused" && code !== "re" && code !== "cl")) return refuse(w.moved);
  if (!stillMapped(ctx, commands, card.project, card.chat, card.topicId)) return refuse(w.stale);
  const requestId = `telegram-card-${digest(`${card.key}:${version}:${code}`).slice(0, 32)}`;
  const body: PatchPipelineRequest = code === "rt" || code === "sk"
    ? { action: ACTION_OF[code], expectedStageId: offer.stageId ?? "", ...(offer.attempt !== null ? { expectedAttempt: offer.attempt } : {}) }
    : code === "ah" ? { action: "accept-head", expectedRevision: pipelineRevision(lane), clientRequestId: requestId }
      : { action: ACTION_OF[code] };
  let result: Awaited<ReturnType<LaneCardRuntime["act"]>>;
  try { result = await cards.act(card.pipelineId, body); } catch {
    // The write may or may not have run: the press stays unresolved and a repeat of this callback id answers the same.
    await answer(w.unconfirmed);
    return true;
  }
  if (!result.ok) return refuse(result.code === "STAGE_CHANGED" ? w.moved : w.refused);
  const text = w.done(offer.label);
  db.finishPress(query.id, "done", text);
  db.note(card.key, text);
  await answer(text);
  return true;
}
