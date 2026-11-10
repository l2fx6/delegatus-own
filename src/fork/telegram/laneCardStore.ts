import fs from "node:fs";
import path from "node:path";
import type { Database } from "bun:sqlite";
import { statePath } from "@/lib/configDir";
import { openCurrentDatabase } from "@/lib/state/currentDatabase";

/** One Telegram card per parked lane state, and one row per button press. */
export interface LaneCardRow {
  key: string;
  pipelineId: string;
  project: string;
  chat: string;
  topicId: number;
  messageId: number | null;
  /** `posting` is claimed and sent but unconfirmed: never sent again. */
  state: "posting" | "open" | "settled";
  /** The version a press must carry; every edit and every claimed press moves it. */
  version: number;
  /** The version the message's buttons carry; it trails `version` until the edit lands. */
  shown: number;
  /** Hash of what the message shows; an edit happens only when it changes. */
  view: string;
  note: string | null;
}
export interface PressRow { callbackId: string; cardKey: string; version: number; action: string; outcome: "done" | "refused" | null; text: string | null }
/** A first Merge press waiting for its second: bound to who asked, the PR and the head, and it expires. */
export interface ConfirmRow { cardKey: string; userId: string; prNumber: number; head: string; expiresAt: string; state: "pending" | "consumed" | "cancelled" | "expired" | "moved" }
export type ConfirmOutcome = "consumed" | "none" | "user" | "expired" | "moved";
export type PressClaim = { kind: "claimed" } | { kind: "replay"; press: PressRow } | { kind: "stale" };

const SCHEMA = `
CREATE TABLE IF NOT EXISTS cards (
  key TEXT PRIMARY KEY, pipeline_id TEXT NOT NULL, project TEXT NOT NULL, chat TEXT NOT NULL, topic_id INTEGER NOT NULL,
  message_id INTEGER, state TEXT NOT NULL, version INTEGER NOT NULL, shown INTEGER NOT NULL, view TEXT NOT NULL, note TEXT, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS cards_pipeline ON cards(pipeline_id, state);
CREATE TABLE IF NOT EXISTS presses (
  callback_id TEXT PRIMARY KEY, card_key TEXT NOT NULL, version INTEGER NOT NULL, action TEXT NOT NULL,
  outcome TEXT, text TEXT, at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS confirms (
  card_key TEXT PRIMARY KEY, user_id TEXT NOT NULL, pr_number INTEGER NOT NULL, head TEXT NOT NULL,
  expires_at TEXT NOT NULL, state TEXT NOT NULL, at TEXT NOT NULL
);`;

interface CardSql { key: string; pipeline_id: string; project: string; chat: string; topic_id: number; message_id: number | null; state: LaneCardRow["state"]; version: number; shown: number; view: string; note: string | null }
const card = (r: CardSql): LaneCardRow => ({ key: r.key, pipelineId: r.pipeline_id, project: r.project, chat: r.chat, topicId: r.topic_id,
  messageId: r.message_id, state: r.state, version: r.version, shown: r.shown, view: r.view, note: r.note });
interface PressSql { callback_id: string; card_key: string; version: number; action: string; outcome: PressRow["outcome"]; text: string | null }
const press = (r: PressSql): PressRow => ({ callbackId: r.callback_id, cardKey: r.card_key, version: r.version, action: r.action, outcome: r.outcome, text: r.text });

interface ConfirmSql { card_key: string; user_id: string; pr_number: number; head: string; expires_at: string; state: ConfirmRow["state"] }
const confirm = (r: ConfirmSql): ConfirmRow => ({ cardKey: r.card_key, userId: r.user_id, prNumber: r.pr_number, head: r.head, expiresAt: r.expires_at, state: r.state });

export class LaneCardStore {
  private readonly db: Database;
  constructor(readonly filename: string = statePath("telegram", "lane-cards.sqlite")) {
    fs.mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
    const sqlite = process.getBuiltinModule?.("bun:sqlite") as typeof import("bun:sqlite") | undefined;
    if (!sqlite) throw new Error("Telegram lane cards require the Bun runtime");
    this.db = openCurrentDatabase(filename, () => {
      const db = new sqlite.Database(filename, { create: true });
      db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
      return db;
    });
    this.db.exec(SCHEMA);
  }
  close(): void { this.db.close(); }

  card(key: string): LaneCardRow | null {
    const row = this.db.query<CardSql, [string]>("SELECT * FROM cards WHERE key = ?").get(key);
    return row ? card(row) : null;
  }
  /** Cards of a lane that still show buttons or wait for their first post. */
  live(pipelineId: string): LaneCardRow[] {
    return this.db.query<CardSql, [string]>("SELECT * FROM cards WHERE pipeline_id = ? AND state != 'settled' ORDER BY rowid").all(pipelineId).map(card);
  }
  liveAll(): LaneCardRow[] {
    return this.db.query<CardSql, []>("SELECT * FROM cards WHERE state != 'settled' ORDER BY rowid").all().map(card);
  }
  /** True for the one caller that inserted the row; it alone sends the card. */
  claim(row: Pick<LaneCardRow, "key" | "pipelineId" | "project" | "chat" | "topicId" | "view" | "note">, now: Date): boolean {
    return this.db.query(`INSERT OR IGNORE INTO cards(key, pipeline_id, project, chat, topic_id, message_id, state, version, shown, view, note, updated_at)
      VALUES (?, ?, ?, ?, ?, NULL, 'posting', 1, 0, ?, ?, ?)`).run(row.key, row.pipelineId, row.project, row.chat, row.topicId, row.view, row.note, now.toISOString()).changes === 1;
  }
  posted(key: string, messageId: number, now: Date): void {
    this.db.query("UPDATE cards SET message_id = ?, state = 'open', shown = version, updated_at = ? WHERE key = ? AND state = 'posting'").run(messageId, now.toISOString(), key);
  }
  /** Telegram refused the post outright, so a later pass may post it. */
  release(key: string): void { this.db.query("DELETE FROM cards WHERE key = ? AND state = 'posting'").run(key); }
  /** Moves an open card to the next version from the one the caller read; null when it moved meanwhile. The message is edited afterwards. */
  edit(key: string, from: number, next: { view: string; note: string | null }, now: Date): number | null {
    return this.db.query(`UPDATE cards SET version = version + 1, view = ?, note = ?, updated_at = ?
      WHERE key = ? AND version = ? AND state = 'open'`).run(next.view, next.note, now.toISOString(), key, from).changes === 1 ? from + 1 : null;
  }
  /** The message now carries the buttons of this version. */
  shownAt(key: string, version: number): void { this.db.query("UPDATE cards SET shown = MAX(shown, ?) WHERE key = ?").run(version, key); }
  /** The card shows its final text without buttons, or Telegram can no longer edit it. */
  drop(key: string, now: Date): void { this.db.query("UPDATE cards SET state = 'settled', updated_at = ? WHERE key = ?").run(now.toISOString(), key); }
  /** The result line the next edit shows. */
  note(key: string, note: string): void { this.db.query("UPDATE cards SET note = ? WHERE key = ?").run(note, key); }

  press(callbackId: string): PressRow | null {
    const row = this.db.query<PressSql, [string]>("SELECT * FROM presses WHERE callback_id = ?").get(callbackId);
    return row ? press(row) : null;
  }
  /** One transaction: a known callback id replays, a card that moved on is stale, otherwise the press takes the card's version. */
  claimPress(input: { callbackId: string; cardKey: string; version: number; action: string }, now: Date): PressClaim {
    return this.db.transaction((): PressClaim => {
      const prior = this.press(input.callbackId);
      if (prior) return { kind: "replay", press: prior };
      const taken = this.db.query("UPDATE cards SET version = version + 1, updated_at = ? WHERE key = ? AND version = ? AND state = 'open'")
        .run(now.toISOString(), input.cardKey, input.version).changes === 1;
      this.db.query("INSERT INTO presses(callback_id, card_key, version, action, outcome, text, at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(input.callbackId, input.cardKey, input.version, input.action, taken ? null : "refused", null, now.toISOString());
      return taken ? { kind: "claimed" } : { kind: "stale" };
    })();
  }
  finishPress(callbackId: string, outcome: "done" | "refused", text: string): void {
    this.db.query("UPDATE presses SET outcome = ?, text = ? WHERE callback_id = ?").run(outcome, text, callbackId);
  }

  confirm(cardKey: string): ConfirmRow | null {
    const row = this.db.query<ConfirmSql, [string]>("SELECT * FROM confirms WHERE card_key = ?").get(cardKey);
    return row ? confirm(row) : null;
  }
  /** The first press: one pending confirmation per card, replacing any earlier, spent one. */
  ask(input: { cardKey: string; userId: string; prNumber: number; head: string; expiresAt: Date }, now: Date): void {
    this.db.query(`INSERT OR REPLACE INTO confirms(card_key, user_id, pr_number, head, expires_at, state, at) VALUES (?, ?, ?, ?, ?, 'pending', ?)`)
      .run(input.cardKey, input.userId, input.prNumber, input.head, input.expiresAt.toISOString(), now.toISOString());
  }
  cancelConfirm(cardKey: string): void { this.db.query("UPDATE confirms SET state = 'cancelled' WHERE card_key = ? AND state = 'pending'").run(cardKey); }
  /** The second press, in one transaction: only the asker, on the same PR and head, before the expiry, spends the confirmation, and only once. */
  consume(cardKey: string, input: { userId: string; prNumber: number; head: string }, now: Date): ConfirmOutcome {
    return this.db.transaction((): ConfirmOutcome => {
      const row = this.confirm(cardKey);
      if (!row || row.state !== "pending") return "none";
      if (row.userId !== input.userId) return "user";
      const settle = (state: ConfirmRow["state"]) => { this.db.query("UPDATE confirms SET state = ? WHERE card_key = ?").run(state, cardKey); };
      if (Date.parse(row.expiresAt) <= now.getTime()) { settle("expired"); return "expired"; }
      if (row.prNumber !== input.prNumber || row.head !== input.head) { settle("moved"); return "moved"; }
      settle("consumed");
      return "consumed";
    })();
  }
}
