import { createHash } from "node:crypto";
import { privateClasses, type PublicDenyList } from "@/lib/bridge/publicSafe";
import { pipelineReviewSummary } from "@/lib/pipelines/failEdgeBudget";
import { latestAttempt } from "@/lib/pipelines/stageChip";
import { pipelineRevision } from "@/lib/pipelines/store";
import type { PatchPipelineRequest, Pipeline } from "@/lib/pipelines/types";
import { canonicalProject } from "@/lib/projects/aliases";
import { PIPELINE_MERGE_LIVE_STATES } from "@/lib/pipelines/types";
import { translate, type Locale } from "@/lib/i18n/core";
import type { TFunction } from "@/lib/i18n";
import { workspaceDirectiveChatAllowed } from "@/lib/telegram/bot/reportReplies";
import type { CardButton, CardResult } from "@/lib/telegram/bot/service";
import type { TelegramBotStore, TgCallbackQuery, TgUpdate } from "@/lib/telegram/bot/store";
import { answerLabel, mergeReasonText, parkedStage, pipelineAnswers, pipelineReason } from "@/components/pipelines/pipelineBlockModel";
import { stageNames } from "@/components/pipelines/pipelineModel";
import { pipelineActionOptions } from "@/components/kanban/stagesModel";
import { mappedProject, safeTitle, type CommandDestination } from "./commands";
import type { ConfirmRow, LaneCardRow, LaneCardStore } from "./laneCardStore";
import type { MergeOffer } from "./mergeOffer";

/*
 * Decision cards: one Telegram message per parked lane state, with the buttons
 * the web phone view offers for that state. A press runs the pipeline engine's
 * own action (`patchPipeline`, the call behind PATCH /api/pipelines/:id) with
 * the same guards the board sends.
 *
 * A completed, reviewed lane whose pull request is open gets a merge card.
 * Merge is two presses by the verified owner: the first asks, the card then
 * names the PR and head and offers Confirm or Cancel for a short time, and only
 * Confirm on the card version it carries, by the same user, with the PR and head
 * unchanged, asks the engine to merge, once. The engine's gated merge path
 * runs the pre-merge gate on that head; the card shows the gate running, the
 * merged commit or the gate's refusal as the merge record changes.
 */

export type MergeCode = "mg" | "mc" | "mx";
export type LaneActionCode = "rt" | "sk" | "ah" | "pa" | "re" | "cl" | MergeCode;
export const MERGE_CONFIRM_TTL_MS = 2 * 60_000;
const ACTION_OF: Record<Exclude<LaneActionCode, MergeCode>, PatchPipelineRequest["action"]> = {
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
  /** What Merge may name for this lane right now, or null when it is not ready to merge. */
  mergeOffer(lane: Pipeline): MergeOffer | null;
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
    ready: "Ready to merge", merging: "Merging", mergeStopped: (reason: string) => `Merge stopped: ${reason}`,
    target: (pr: number, head: string) => `PR #${pr} · head ${head}`,
    confirmAsk: (pr: number, head: string) => `Merge PR #${pr} at head ${head}? Press Confirm within 2 minutes. The pre-merge gate runs on that head first, then it is merged.`,
    merged: (method: string, sha: string | null) => sha ? `Merged (${method}): ${sha}` : "Merged.",
    mergeLabel: "Merge", confirmLabel: "Confirm merge", cancelLabel: "Cancel",
    askToast: "Press Confirm within 2 minutes to merge.", cancelled: "Cancelled. Nothing was merged.",
    expired: "The confirmation expired. Nothing was merged; press Merge again.",
    headMoved: "The pull request or its head changed since you asked. Nothing was merged; press Merge again.",
    noConfirm: "Nothing to confirm. Press Merge first.", otherUser: "This confirmation was asked by another account. Nothing was merged.",
    started: "Confirmed. The pre-merge gate runs first, then the merge.", notReady: "This lane is no longer ready to merge. Nothing was done.",
  },
  uk: {
    lane: "Лінія", stage: "Етап", waiting: "Чекає на ваше рішення", paused: "На паузі",
    settledRunning: "Більше не чекає: лінія знову працює.", settledCompleted: "Більше не чекає: лінію завершено.",
    settledClosed: "Більше не чекає: лінію закрито.", settledMoved: "Більше не чекає: лінія пішла далі.", settledGone: "Більше не чекає: лінії вже немає.",
    done: (label: string) => `Виконано: ${label}`,
    notOwner: "Ці кнопки доступні лише підтвердженому власнику.", stale: "Картка застаріла. Нічого не зроблено.",
    moved: "Лінія пішла далі. Нічого не зроблено.", refused: "Дію відхилено. Нічого не зроблено; перевірте дошку.",
    unconfirmed: "Не підтверджено. Перевірте дошку, перш ніж натискати знову.", unknown: "Невідома кнопка. Нічого не зроблено.",
    ready: "Готово до мерджу", merging: "Мердж іде", mergeStopped: (reason: string) => `Мердж зупинено: ${reason}`,
    target: (pr: number, head: string) => `PR #${pr} · head ${head}`,
    confirmAsk: (pr: number, head: string) => `Змерджити PR #${pr} на head ${head}? Натисніть «Підтвердити» протягом 2 хвилин. Спершу на цьому head піде перевірка перед мерджем, потім мердж.`,
    merged: (method: string, sha: string | null) => sha ? `Змерджено (${method}): ${sha}` : "Змерджено.",
    mergeLabel: "Мердж", confirmLabel: "Підтвердити мердж", cancelLabel: "Скасувати",
    askToast: "Натисніть «Підтвердити» протягом 2 хвилин, щоб змерджити.", cancelled: "Скасовано. Нічого не змерджено.",
    expired: "Підтвердження прострочене. Нічого не змерджено; натисніть «Мердж» знову.",
    headMoved: "PR або його head змінилися після вашого запиту. Нічого не змерджено; натисніть «Мердж» знову.",
    noConfirm: "Нічого підтверджувати. Спершу натисніть «Мердж».", otherUser: "Це підтвердження запитав інший акаунт. Нічого не змерджено.",
    started: "Підтверджено. Спершу перевірка перед мерджем, потім мердж.", notReady: "Лінія вже не готова до мерджу. Нічого не зроблено.",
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

type Mode = "current" | "paused" | "settled" | "merge";
/** `final`: the card shows its last text and needs no more edits. */
interface Rendered { text: string; offers: LaneOffer[]; view: string; final?: boolean }
interface MergeTarget { pr: number; head: string }

const mergeLiveOrDone = (lane: Pipeline): boolean => !!lane.merge && (lane.merge.state === "merged" || PIPELINE_MERGE_LIVE_STATES.has(lane.merge.state));
/** What the merge card names: the offer now, else the PR and head the merge record carries. */
function mergeTargetOf(lane: Pipeline, offer: MergeOffer | null): MergeTarget | null {
  if (offer) return { pr: offer.prNumber, head: offer.head };
  const merge = lane.merge;
  return merge?.prNumber ? { pr: merge.prNumber, head: merge.reviewedHead } : null;
}
export const mergeCardKey = (laneId: string, target: MergeTarget): string => cardKey(digest(["lane-card", "merge", laneId, target.pr, target.head].join("\n")));

function safeReason(text: string, locale: Locale, deny: PublicDenyList): string {
  const line = text.replace(/\s+/g, " ").trim();
  if (privateClasses(line, deny).length) return safeTitle(line, locale, deny);
  return line.length > 300 ? `${line.slice(0, 299)}…` : line;
}

function renderMerge(lane: Pipeline, target: MergeTarget, offer: MergeOffer | null, confirm: ConfirmRow | null, now: Date,
  destination: { projectName: string }, note: string | null, commands: CardCommands): Rendered {
  const locale = commands.locale();
  const w = words[locale];
  const t: TFunction = (key, params) => translate(locale, key, params);
  const deny = commands.deny();
  const head = target.head.slice(0, 12);
  const lines = [`<b>${escapeHtml(destination.projectName)}</b> · ${w.lane} ${escapeHtml(lane.id.slice(0, 8))}`, escapeHtml(safeTitle(lane.task, locale, deny)), w.target(target.pr, head)];
  const merge = lane.merge;
  const offers: LaneOffer[] = [];
  const button = (code: MergeCode, label: string): LaneOffer => ({ code, action: "retry-merge", label, stageId: null, attempt: null });
  let final = false;
  if (merge?.state === "merged") {
    lines.push(escapeHtml(w.merged(merge.method ?? "squash", merge.mergeCommit?.slice(0, 12) ?? null)));
    final = true;
  } else if (merge && PIPELINE_MERGE_LIVE_STATES.has(merge.state)) {
    lines.push(escapeHtml(merge.reason ? `${w.merging}: ${safeReason(mergeReasonText(t, merge.reason), locale, deny)}` : w.merging));
  } else {
    lines.push(escapeHtml(merge?.reason ? w.mergeStopped(safeReason(mergeReasonText(t, merge.reason), locale, deny)) : w.ready));
    if (offer) {
      const asked = confirm?.state === "pending" && Date.parse(confirm.expiresAt) > now.getTime() && confirm.prNumber === offer.prNumber && confirm.head === offer.head;
      if (asked) {
        lines.push(w.confirmAsk(offer.prNumber, head));
        offers.push(button("mc", w.confirmLabel), button("mx", w.cancelLabel));
      } else offers.push(button("mg", w.mergeLabel));
    }
  }
  if (note) lines.push("", escapeHtml(note));
  const text = lines.join("\n");
  return { text, offers, final, view: digest(JSON.stringify([text, offers.map(entry => entry.code)])) };
}

/** What a live card shows now: its mode and text, from the lane, the merge offer and a pending confirmation. */
function cardView(card: LaneCardRow, lane: Pipeline | null, offer: MergeOffer | null, db: LaneCardStore, commands: CardCommands, now: Date, projectName: string): { mode: Mode; next: Rendered } {
  const episode = lane ? laneEpisode(lane) : null;
  const target = lane?.state === "completed" ? mergeTargetOf(lane, offer) : null;
  let mode: Mode;
  if (!lane) mode = "settled";
  else if (episode && card.key === cardKey(episode)) mode = "current";
  else if (target && card.key === mergeCardKey(lane.id, target) && (offer || mergeLiveOrDone(lane))) mode = "merge";
  else mode = lane.state === "paused" ? "paused" : "settled";
  if (mode === "merge") return { mode, next: renderMerge(lane!, target!, offer, db.confirm(card.key), now, { projectName }, card.note, commands) };
  return { mode, next: render(lane, mode, { projectName }, card.note, commands) };
}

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

const resolveName = (ctx: CardContext, commands: CardCommands, project: string): string =>
  commands.destinations(resolveWith(ctx.store)).find(d => d.project === project)?.projectName ?? project;

/** Edits one open card to what it shows now; nothing is sent when text, buttons and version are already current. */
async function refreshCard(ctx: CardContext, commands: CardCommands, cards: LaneCardRuntime, db: LaneCardStore, card: LaneCardRow,
  lane: Pipeline | null, offer: MergeOffer | null, projectName: string): Promise<void> {
  if (card.state !== "open" || card.messageId === null) return;
  const { mode, next } = cardView(card, lane, offer, db, commands, cards.now(), projectName);
  if (next.view === card.view && card.shown === card.version) return;
  const version = db.edit(card.key, card.version, { view: next.view, note: card.note }, cards.now());
  if (version === null) return;
  const result = await ctx.service.editCard({ chat: card.chat, messageId: card.messageId, text: next.text, buttons: buttonsOf(card, next.offers, version) },
    guard(ctx, commands, card.project, card.chat, card.topicId)).catch((error: unknown): CardResult<Record<string, never>> => { logCardFailure("merge card edit", error); return { ok: false, definite: false, code: "authority" }; });
  if (result.ok) {
    db.shownAt(card.key, version);
    if (mode === "settled" || next.final) db.drop(card.key, cards.now());
  } else if (result.definite && result.code === "http_400") db.drop(card.key, cards.now());
}

/** Posts, edits and settles cards so each project topic shows one card per parked lane state and per merge-ready lane. General is never a destination. */
export async function syncLaneCards(ctx: CardContext, commands: CardCommands, cards: LaneCardRuntime, db: LaneCardStore): Promise<void> {
  const lanes = await cards.lanes();
  const byId = new Map(lanes.map(lane => [lane.id, lane]));
  const destinations = commands.destinations(resolveWith(ctx.store));
  let posted = 0;
  // One query for every live card; lanes without a card matter only while parked or ready to merge. Cards of a lane the registry no longer holds settle too.
  const liveByLane = new Map<string, LaneCardRow[]>();
  for (const card of db.liveAll()) liveByLane.set(card.pipelineId, [...(liveByLane.get(card.pipelineId) ?? []), card]);
  const offers = new Map<string, MergeOffer>();
  for (const lane of lanes) {
    if (lane.state !== "completed") continue;
    try { const offer = cards.mergeOffer(lane); if (offer) offers.set(lane.id, offer); } catch (error) { logCardFailure("merge offer", error); }
  }
  const ids = new Set([...lanes.filter(lane => PARKED.has(lane.state)).map(lane => lane.id), ...offers.keys(), ...liveByLane.keys()]);
  for (const id of ids) {
    const lane = byId.get(id) ?? null;
    const offer = offers.get(id) ?? null;
    const episode = lane ? laneEpisode(lane) : null;
    try {
      for (const card of liveByLane.get(id) ?? []) await refreshCard(ctx, commands, cards, db, card, lane, offer, resolveName(ctx, commands, card.project));
      if (!lane || posted >= NEW_CARDS_PER_SYNC) continue;
      const destination = destinations.find(d => d.project === canonicalProject(lane.project));
      if (!destination) continue;
      const target = offer ? mergeTargetOf(lane, offer) : null;
      const key = episode ? cardKey(episode) : target ? mergeCardKey(lane.id, target) : null;
      if (!key || db.card(key)) continue;
      const next = episode ? render(lane, "current", destination, null, commands)
        : renderMerge(lane, target!, offer, null, cards.now(), destination, null, commands);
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
const PRESS_DATA = /^lc:([0-9a-f]{16}):(\d{1,9}):(rt|sk|ah|pa|re|cl|mg|mc|mx)$/;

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
  if (code === "mg" || code === "mc" || code === "mx") {
    return handleMergePress({ code, query, card: db.card(key)!, lane, version, ctx, commands, cards, db, answer, refuse });
  }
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

interface MergePress {
  code: MergeCode; query: TgCallbackQuery; card: LaneCardRow; lane: Pipeline; version: number;
  ctx: CardContext; commands: CardCommands; cards: LaneCardRuntime; db: LaneCardStore;
  answer: (text: string) => Promise<boolean>; refuse: (text: string) => Promise<boolean>;
}

/** The merge card's three buttons. The card version was claimed by this press already, so a press on an older card never reaches here. */
async function handleMergePress(input: MergePress): Promise<boolean> {
  const { code, query, card, lane, version, ctx, commands, cards, db, answer, refuse } = input;
  const w = words[commands.locale()];
  const now = cards.now();
  const done = async (text: string) => { db.finishPress(query.id, "done", text); await answer(text); };
  const showCard = async () => {
    try {
      const fresh = db.card(card.key);
      const live = cards.read(card.pipelineId);
      if (fresh && live) await refreshCard(ctx, commands, cards, db, fresh, live, cards.mergeOffer(live), resolveName(ctx, commands, fresh.project));
    } catch (error) { logCardFailure("merge card refresh", error); /* The next sync edits it. */ }
  };
  if (code === "mx") {
    db.cancelConfirm(card.key);
    db.note(card.key, "");
    await done(w.cancelled);
    await showCard();
    return true;
  }
  const offer = cards.mergeOffer(lane);
  const target = offer ? mergeTargetOf(lane, offer) : null;
  if (!offer || !target || mergeCardKey(lane.id, target) !== card.key) { db.cancelConfirm(card.key); return refuse(w.notReady); }
  const userId = String(query.from!.id);
  if (code === "mg") {
    db.note(card.key, "");
    db.ask({ cardKey: card.key, userId, prNumber: offer.prNumber, head: offer.head, expiresAt: new Date(now.getTime() + MERGE_CONFIRM_TTL_MS) }, now);
    await done(w.askToast);
    await showCard();
    return true;
  }
  const spent = db.consume(card.key, { userId, prNumber: offer.prNumber, head: offer.head }, now);
  if (spent !== "consumed") {
    const text = spent === "user" ? w.otherUser : spent === "expired" ? w.expired : spent === "moved" ? w.headMoved : w.noConfirm;
    db.finishPress(query.id, "refused", text);
    await answer(text);
    if (spent !== "user") await showCard();
    return true;
  }
  const requestId = `telegram-merge-${digest(`${card.key}:${version}:${offer.head}`).slice(0, 32)}`;
  let result: Awaited<ReturnType<LaneCardRuntime["act"]>>;
  try { result = await cards.act(card.pipelineId, { action: "retry-merge", operatorRequest: true, clientRequestId: requestId }); } catch (error) {
    logCardFailure("merge confirm", error);
    // The merge may or may not have been queued: the confirmation is spent and a repeat of this callback id answers the same.
    await answer(w.unconfirmed);
    return true;
  }
  if (!result.ok) {
    db.note(card.key, w.refused);
    await refuse(w.refused);
    await showCard();
    return true;
  }
  await done(w.started);
  await showCard();
  return true;
}
