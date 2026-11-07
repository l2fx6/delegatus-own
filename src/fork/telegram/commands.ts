import { privateClasses, type PublicDenyList } from "@/lib/bridge/publicSafe";
import type { Locale } from "@/lib/i18n/core";
import type { TgUpdate } from "@/lib/telegram/bot/store";

export type Command = "tasks" | "status" | "board" | "help";
export interface ParsedCommand { command: Command; bot?: string; arguments: boolean }
export function parseCommand(text: string | undefined): ParsedCommand | null {
  const match = text?.trim().match(/^\/(tasks|status|board|help)(?:@([a-z0-9_]{1,32}))?(?=\s|$)([\s\S]*)$/i);
  return match ? { command: match[1]!.toLowerCase() as Command, ...(match[2] ? { bot: match[2].toLowerCase() } : {}), arguments: !!match[3]?.trim() } : null;
}

/** Same strict boundary as report replies, including forwarded and edited messages. */
export function verifiedCommandOwner(update: TgUpdate, operatorId: string | null): boolean {
  const m = update.message;
  return !!operatorId && !!m && !update.edited_message && !update.edited_channel_post && m.edit_date == null
    && m.from?.is_bot === false && Number.isSafeInteger(m.from.id) && m.from.id > 0 && String(m.from.id) === operatorId
    && !m.sender_chat && !Object.keys(m).some(key => key.startsWith("forward_")) && !m.is_automatic_forward
    && m.chat.type === "supergroup" && Number.isSafeInteger(m.chat.id) && m.chat.id < 0
    && m.is_topic_message === true && Number.isSafeInteger(m.message_thread_id) && m.message_thread_id! > 0
    && Number.isSafeInteger(m.message_id) && m.message_id > 0;
}

export interface CommandBoard {
  tasks: readonly { id: string; text: string; status: "inbox" | "assigned" | "blocked" | "done" }[];
  runningLanes: number;
  waitingDecisions: number;
  agents: number | null;
}
export interface CommandDestination { project: string; projectName: string; topicId: number; chat: string }
export function mappedProject(destinations: readonly CommandDestination[], chatId: string, topicId: number | undefined): CommandDestination | null {
  const matches = destinations.filter(d => d.chat === chatId && d.topicId === topicId);
  const projects = new Set(matches.map(d => d.project));
  return projects.size === 1 ? matches[0]! : null;
}

const words = {
  en: { tasks: "Open tasks", empty: "No open tasks.", inbox: "Inbox", assigned: "Active", blocked: "Blocked", hidden: "Private task", more: "more", unavailable: "Project state is unavailable. Try again later.", fallback: "Screenshot unavailable.", status: "Project status", lanes: "Running lanes", decisions: "Waiting decisions", agents: "Live agents", unknown: "unavailable", help: "/tasks — open tasks\n/status — lanes, decisions, agents\n/board — board image\n/help — commands\nRead-only commands; no arguments." },
  uk: { tasks: "Відкриті задачі", empty: "Відкритих задач немає.", inbox: "Вхідні", assigned: "У роботі", blocked: "Заблоковано", hidden: "Приватна задача", more: "ще", unavailable: "Стан проєкту недоступний. Спробуйте пізніше.", fallback: "Знімок недоступний.", status: "Стан проєкту", lanes: "Активні лінії", decisions: "Очікують рішення", agents: "Активні агенти", unknown: "недоступно", help: "/tasks — відкриті задачі\n/status — лінії, рішення, агенти\n/board — знімок дошки\n/help — команди\nКоманди лише для читання, без аргументів." },
} as const;

export function safeTitle(text: string, locale: Locale, deny: PublicDenyList): string {
  // Inspect the complete title before truncation so a secret cannot straddle the limit.
  const title = text.split(/\r?\n/)[0]!.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, " ").trim();
  return !title || privateClasses(title, deny).length || /@[\p{L}\p{N}_]+/u.test(title)
    ? words[locale].hidden : clip(title, 110);
}
function clip(text: string, limit: number): string {
  let out = "";
  for (const point of text) { if (out.length + point.length > limit - 1) return out + "…"; out += point; }
  return out;
}
export function taskText(board: CommandBoard, locale: Locale, deny: PublicDenyList): string {
  const w = words[locale];
  const tasks = board.tasks.filter(t => t.status !== "done").slice().sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  if (!tasks.length) return w.empty;
  return [`${w.tasks}: ${tasks.length}`, ...tasks.slice(0, 12).map(t => `• ${w[t.status as "inbox" | "assigned" | "blocked"]}: ${safeTitle(t.text, locale, deny)}`),
    ...(tasks.length > 12 ? [`+${tasks.length - 12} ${w.more}`] : [])].join("\n");
}

export interface CommandPorts {
  locale: Locale;
  authorized(): boolean;
  board(project: string): Promise<CommandBoard>;
  deny(): PublicDenyList;
  screenshot(destination: CommandDestination, safeTitles: readonly string[]): Promise<boolean>;
  reply(text: string): Promise<unknown>;
}
/** Once admitted, failures remain connector replies and never become owner requests. */
export async function answerCommand(command: ParsedCommand, destination: CommandDestination, ports: CommandPorts): Promise<void> {
  const w = words[ports.locale];
  if (!ports.authorized()) return;
  let text: string;
  try {
    if (command.command === "help" || command.arguments) text = w.help;
    else {
      const board = await ports.board(destination.project);
      if (!ports.authorized()) return;
      if (command.command === "status") text = `${w.status}\n${w.lanes}: ${board.runningLanes}\n${w.decisions}: ${board.waitingDecisions}\n${w.agents}: ${board.agents ?? w.unknown}`;
      else {
        const deny = ports.deny();
        text = taskText(board, ports.locale, deny);
        if (command.command === "board") {
          try {
            const titles = board.tasks.filter(t => t.status !== "done").slice(0, 200).map(t => safeTitle(t.text, ports.locale, deny));
            if (await ports.screenshot(destination, titles)) return;
          } catch { /* A browser or media failure keeps the compact text answer. */ }
          text = `${w.fallback}\n${text}`;
        }
      }
    }
  } catch { text = w.unavailable; }
  if (ports.authorized()) await ports.reply(clip(text, 2400));
}
