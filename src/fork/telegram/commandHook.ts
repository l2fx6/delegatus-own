import fs from "node:fs";
import os from "node:os";
import { createHash } from "node:crypto";
import { claudeAccountsForPrivacy } from "@/lib/accounts/claude";
import { codexAccountsForPrivacy } from "@/lib/accounts/codex";
import { copilotAccountsForPrivacy } from "@/lib/accounts/copilot";
import { existingInternalServiceHeaders } from "@/lib/agent/callerClaims";
import { EMPTY_DENY_LIST, type PublicDenyList } from "@/lib/bridge/publicSafe";
import { statePath } from "@/lib/configDir";
import { ownerTierFor } from "@/lib/externalRelay/profile";
import { ownerDeliverySchema, type ExternalRelayAnswer, type ExternalRelayRequest } from "@/lib/externalRelay/protocol";
import { externalRelayFile, type PairedRelay, type RelayStore, type RelayTargetSettings } from "@/lib/externalRelay/store";
import { agentLivenessSnapshot, livenessRecordIsLive, productionLivenessSources } from "@/lib/lifecycle/liveness";
import { viewerControlOrigin, viewerControlToken } from "@/lib/mcp/controlEndpoint";
import { operatorLocale } from "@/lib/operator/settings";
import { activeOrchestratorSeats } from "@/lib/orchestrator/seats";
import { loadPipelinesForListAsync } from "@/lib/pipelines/store";
import { canonicalProject, projectAliasSnapshot } from "@/lib/projects/aliases";
import { effectiveReportTelegram, projectReportDestinations } from "@/lib/projects/settings";
import { openCurrentDatabase } from "@/lib/state/currentDatabase";
import { loadTasksForListAsync } from "@/lib/tasks/store";
import { existingTeamStore } from "@/lib/team/store";
import { workspaceDefaultsForProject } from "@/lib/team/workspaceDefaultsRead";
import { reportReplyOperatorId, workspaceDirectiveChatAllowed } from "@/lib/telegram/bot/reportReplies";
import { telegramBotService, type TelegramBotService } from "@/lib/telegram/bot/service";
import type { TelegramBotStore, TgUpdate } from "@/lib/telegram/bot/store";
import { answerCommand, mappedProject, parseCommand, verifiedCommandOwner, type CommandBoard, type CommandDestination, type CommandPorts } from "./commands";
import { prepareDestination, projectName } from "./index";
import { captureReportBoard, sendMediaReport } from "./mediaReport";

export interface CommandRuntime {
  destinations(resolveChat: (chat: string) => string | null): readonly CommandDestination[];
  board(project: string): Promise<CommandBoard>;
  deny(): PublicDenyList;
  locale(): CommandPorts["locale"];
  screenshot(destination: CommandDestination, titles: readonly string[], key: string, messageId: number, authorized: () => boolean,
    service: Pick<TelegramBotService, "sendMedia">, bot: string | null): Promise<boolean>;
}

/** Read-only bot lookup; never opens a writable bot store in a relay worker. */
function botRead<T>(read: (db: import("bun:sqlite").Database) => T, absent: T): T {
  const file = statePath("telegram/bot.sqlite");
  if (!fs.existsSync(file)) return absent;
  const sqlite = process.getBuiltinModule?.("bun:sqlite") as typeof import("bun:sqlite") | undefined;
  if (!sqlite) throw new Error("Telegram commands require the Bun runtime");
  const db = openCurrentDatabase(file, () => new sqlite.Database(file, { readonly: true }));
  try { return read(db); } finally { db.close(); }
}
function recordedChat(chat: string): string | null {
  return botRead(db => db.query<{ chat_id: string }, [string, string]>("SELECT chat_id FROM chats WHERE lower(alias) = ? OR chat_id = ?")
    .get(chat.toLowerCase(), chat)?.chat_id ?? null, null);
}

export function commandDestinations(resolveChat: (chat: string) => string | null): CommandDestination[] {
  const aliases = projectAliasSnapshot();
  const projects = new Set([...projectReportDestinations().map(d => canonicalProject(d.project)),
    ...Object.keys(aliases.displayNames).map(canonicalProject), ...activeOrchestratorSeats().map(s => canonicalProject(s.project))]);
  return [...projects].flatMap(project => {
    const destination = prepareDestination(project, effectiveReportTelegram(project));
    const chat = destination && resolveChat(destination.chat);
    const allowed = workspaceDefaultsForProject(project)?.directiveChats;
    return destination?.topicId && chat && (!allowed?.length || allowed.some(alias => resolveChat(alias) === chat))
      ? [{ project, projectName: projectName(project), topicId: destination.topicId, chat }] : [];
  });
}

export function commandDenyList(): PublicDenyList {
  const accounts = [...claudeAccountsForPrivacy(), ...codexAccountsForPrivacy(), ...copilotAccountsForPrivacy()];
  const members = existingTeamStore()?.members() ?? [];
  const people = botRead(db => db.query<{ from_name: string | null; from_username: string | null }, []>(
    "SELECT DISTINCT from_name, from_username FROM messages WHERE direction = 'in'").all()
    .flatMap(m => [m.from_name, m.from_username].filter((s): s is string => !!s)), []);
  return { ...EMPTY_DENY_LIST, accounts: accounts.flatMap(a => [a.id, a.label]),
    people: [...people, ...members.flatMap(m => [m.name, m.telegram?.username ?? "", m.telegram?.firstName ?? ""])],
    local: [os.userInfo().username, os.hostname().split(".")[0]!, os.homedir().split(/[\\/]/).at(-1)!] };
}

export async function commandBoard(project: string): Promise<CommandBoard> {
  const key = canonicalProject(project);
  const tasks = (await loadTasksForListAsync()).filter(t => canonicalProject(t.project) === key);
  const lanes = (await loadPipelinesForListAsync()).filter(p => canonicalProject(p.project) === key);
  // Read the existing bounded liveness catalog. Degraded coverage is unknown, never a false zero.
  let agents: number | null = null;
  try {
    const live = await agentLivenessSnapshot({ project: key, liveOnly: true, limit: 200, answerBudgetMs: 800 }, productionLivenessSources());
    if (live.selection.cacheStatus !== "pending" && live.selection.cacheStatus !== "stale" && !live.selection.recoveryPending
      && !live.selection.recoveryTruncated && !live.selection.projected && !live.selection.unreadable
      && live.selection.matched === live.selection.selected && live.selection.budget === "complete") {
      agents = live.conversations.filter(r => canonicalProject(r.project) === key && livenessRecordIsLive(r)).length;
    }
  } catch { /* Counts of lanes and tasks remain usable without a live catalog. */ }
  return { tasks, runningLanes: lanes.filter(p => p.state === "running" || p.state === "provisioning").length,
    waitingDecisions: lanes.filter(p => p.state === "needs_decision" || p.state === "needs_review").length, agents };
}

export const productionCommandRuntime: CommandRuntime = {
  destinations: commandDestinations, board: commandBoard, deny: commandDenyList, locale: () => operatorLocale() ?? "en",
  screenshot: async (destination, titles, key, messageId, authorized, service, bot) => {
    const origin = viewerControlOrigin();
    const token = viewerControlToken(process.env, origin);
    const headers = { ...existingInternalServiceHeaders("mcp"), ...(token ? { authorization: `Bearer ${token}` } : {}) };
    const expectedBot = process.env.LLV_TELEGRAM_REPORT_BOT;
    const sent = await sendMediaReport({ ...destination, reportId: key, reportClass: "status", sections: [], messageIds: [messageId],
      locale: operatorLocale() ?? "en", bot: bot ?? expectedBot }, {
      expectedBot, maySend: authorized,
      capture: input => captureReportBoard({ ...input, safeTitles: titles }, { origin, headers }),
      telegram_bot_send_media: input => service.sendMedia({ ...input, conversationId: null }, () => {
        if (!authorized()) throw new Error("Telegram command authority changed");
      }),
    });
    return sent.state === "sent";
  },
};

interface BotCommandContext {
  service: Pick<TelegramBotService, "send" | "sendMedia">;
  store: TelegramBotStore;
  updates: readonly TgUpdate[];
  botId: string | null;
  operatorId?: () => string | null;
}
export async function interceptBotUpdates(context: BotCommandContext, runtime = productionCommandRuntime): Promise<readonly TgUpdate[]> {
  if (process.env.LLV_TELEGRAM_COMMANDS === "0") return context.updates;
  const { store, service } = context;
  const remaining: TgUpdate[] = [];
  for (const update of context.updates) {
    const command = parseCommand(update.message?.text ?? update.message?.caption);
    if (!command) { remaining.push(update); continue; }
    // Consume even refused commands, including commands sent as replies to bridge reports.
    const message = update.message!;
    const operatorId = context.operatorId ?? reportReplyOperatorId;
    const bot = store.bot()?.username ?? null;
    const current = () => mappedProject(runtime.destinations(chat => store.resolveChat(chat)?.chatId ?? null), String(message.chat.id), message.message_thread_id);
    let destination: CommandDestination | null = null;
    const authorized = () => process.env.LLV_TELEGRAM_COMMANDS !== "0" && verifiedCommandOwner(update, operatorId())
      && (!command.bot || command.bot === bot?.toLowerCase()) && !!destination && current()?.project === destination.project
      && workspaceDirectiveChatAllowed(store, destination.project, destination.chat);
    try {
      destination = current();
      if (!authorized() || !destination) continue;
      const key = `telegram-command:${createHash("sha256").update(`${context.botId}:${message.chat.id}:${message.message_id}`).digest("hex")}`;
      await answerCommand(command, destination, { locale: runtime.locale(), authorized, board: runtime.board, deny: runtime.deny,
        screenshot: (d, titles) => runtime.screenshot(d, titles, key, message.message_id, authorized, service, bot),
        reply: text => service.send({ conversationId: null, clientRequestId: key, chat: destination!.chat,
          topicId: destination!.topicId, replyToMessageId: message.message_id, text, format: "plain", silent: true }, () => {
          if (!authorized()) throw new Error("Telegram command authority changed");
        }),
      });
    } catch { /* Intake remains consumed if a read or send fails. */ }
  }
  return remaining;
}

/** Runs after strict wire parsing and before account selection or any agent spawn. */
export async function answerRelayCommand(relay: PairedRelay, target: RelayTargetSettings, request: ExternalRelayRequest,
  runtime = productionCommandRuntime): Promise<ExternalRelayAnswer | null> {
  if (process.env.LLV_TELEGRAM_COMMANDS === "0") return null;
  const trigger = request.input.conversation.find(m => m.id === request.input.respond_to);
  const command = parseCommand(trigger?.text);
  if (!command) return null;
  const ignored: ExternalRelayAnswer = { action: "ignore", text: "", reply_to: null };
  const owner = ownerTierFor(target, request);
  const delivery = ownerDeliverySchema.safeParse(request.owner_delivery);
  if (!owner || relay.owner.namespace !== "telegram" || !delivery.success || !delivery.data.message_thread_id || delivery.data.chat_id >= 0
    || command.bot && command.bot !== process.env.LLV_TELEGRAM_REPORT_BOT?.replace(/^@/, "").toLowerCase()) return ignored;
  const current = () => mappedProject(runtime.destinations(recordedChat), String(delivery.data.chat_id), delivery.data.message_thread_id!);
  let destination: CommandDestination | null = null;
  const authorized = () => {
    // Authority reads must not initialize settings or prune pending pairings.
    const saved = JSON.parse(fs.readFileSync(externalRelayFile("relays"), "utf8")) as RelayStore;
    if (saved.v !== 1 || !Array.isArray(saved.relays)) return false;
    const latest = saved.relays.find(r => r.id === relay.id && r.credential === relay.credential && !r.paused
      && r.owner.namespace === relay.owner.namespace && r.owner.id === relay.owner.id);
    const selected = latest?.targets.find(t => t.id === target.id && t.enabled && t.answered_by === "install" && t.ownerTier);
    return process.env.LLV_TELEGRAM_COMMANDS !== "0" && !!selected && !!ownerTierFor(selected, request)
      && !!destination && current()?.project === destination.project;
  };
  let answer: ExternalRelayAnswer = ignored;
  try {
    destination = current();
    if (!destination || !authorized()) return ignored;
    await answerCommand(command, destination, { locale: runtime.locale(), authorized, board: runtime.board, deny: runtime.deny,
      screenshot: (d, titles) => runtime.screenshot(d, titles, `relay-command:${relay.id}:${request.request_id}`, delivery.data.reply_to_message_id,
        authorized, telegramBotService(), null),
      reply: async text => { answer = { action: "reply", text: [...text].slice(0, Math.min(2400, request.answer.max_chars)).join(""), reply_to: owner.messageId }; },
    });
  } catch { /* Never hand a recognized command to an owner agent on failure. */ }
  return answer;
}
