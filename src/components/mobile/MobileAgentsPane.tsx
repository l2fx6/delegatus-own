"use client";

import { Check, ChevronRight, Crown, MoreHorizontal, Plus, TriangleAlert } from "lucide-react";
import { useMemo, useState } from "react";

import { Badge } from "@/components/ui/Badge";
import { useLocale } from "@/lib/i18n";

import { AgentAvatar } from "../agents/AgentAvatar";
import { CreateAgentForm, orderAgents } from "../agents/AgentsRailSection";
import { runAgentAction, type AgentTarget } from "../agents/agentActions";
import { refreshAgents, type AgentRow, type AgentsState } from "../agents/agentsClient";
import type { ProjectSummary } from "../projectModel";
import { fmtAge } from "../utils";
import { LongPress } from "./LongPress";
import { MobileSheetDivider, MobileSheetRow } from "./MobileSheet";

/** The Projects | Agents switch at the top of the phone's switcher sheet: two
    44 px buttons of one radiogroup, each carrying its count. */
export function AgentsSideSwitch({ side, projects, agents, onChange }: { side: "projects" | "agents"; projects: number; agents: number; onChange: (side: "projects" | "agents") => void }) {
  const { t } = useLocale();
  const button = (value: "projects" | "agents", label: string) => (
    <button
      key={value}
      type="button"
      role="radio"
      aria-checked={side === value}
      data-mobile2-side={value}
      onClick={() => onChange(value)}
      className={`flex min-h-11 min-w-0 flex-1 items-center justify-center rounded-[8px] px-2 text-ui font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 ${side === value ? "bg-sunken text-primary" : "text-muted"}`}
    >
      <span className="min-w-0 truncate">{label}</span>
    </button>
  );
  return (
    <div role="radiogroup" aria-label={t("mobile2.agents.switchAria")} data-mobile2-agents-switch="" className="mx-4 mb-1 mt-1 flex gap-1 rounded-[10px] border border-border p-0.5">
      {button("projects", t("mobile2.agents.switchProjects", { count: projects }))}
      {button("agents", t("mobile2.agents.switchAgents", { count: agents }))}
    </div>
  );
}

/** The Agents side of the switcher: one row per agent, the Archived agents
    fold, and Create agent with its inline form. A long press, or the ⋯ on the
    current row, asks the sheet to show that agent's actions. */
export function MobileAgentsPane({ state, rows, summaries, crownedProjects, selected, onSelect, onMenu }: {
  state: AgentsState;
  rows: readonly AgentRow[];
  summaries: ReadonlyMap<string, ProjectSummary>;
  crownedProjects: ReadonlySet<string>;
  selected: string;
  onSelect: (id: string) => void;
  onMenu: (id: string) => void;
}) {
  const { t } = useLocale();
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const active = useMemo(() => orderAgents(rows.filter((row) => row.state === "active"), summaries, crownedProjects), [rows, summaries, crownedProjects]);
  const archived = useMemo(() => orderAgents(rows.filter((row) => row.state === "archived"), summaries, crownedProjects), [rows, summaries, crownedProjects]);

  const row = (agent: AgentRow, quiet = false) => {
    const summary = summaries.get(agent.id);
    const current = agent.id === selected;
    const pinned = crownedProjects.has(agent.id);
    const label = t("agent.actions", { name: agent.name });
    const sheetRow = (
      <MobileSheetRow
        key={agent.id}
        icon={<AgentAvatar name={agent.name} avatar={agent.avatar} colour={agent.colour} size={28} />}
        label={<span data-mobile2-agent-name="" className="line-clamp-2 break-words whitespace-normal">{pinned ? <Crown className="mr-1 inline h-3 w-3 -translate-y-px fill-crown text-crown" aria-hidden /> : null}{agent.name}</span>}
        selected={current}
        ariaLabel={t("mobile2.agents.select", { name: agent.name })}
        attrs={{ "data-mobile2-agent": agent.id, "data-mobile2-quiet": quiet ? "1" : undefined }}
        trailing={
          <>
            {summary?.liveCount ? (
              <span data-mobile2-working="" className="inline-flex items-center gap-1 font-bold tabular-nums text-success">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-success motion-reduce:animate-none" aria-hidden />
                {t("mobile2.projects.live", { count: summary.liveCount })}
              </span>
            ) : summary?.smt ? (
              <span className={quiet ? "text-muted" : ""}>{t("mobile2.projects.quietSince", { age: fmtAge(summary.smt) })}</span>
            ) : null}
            {summary?.attentionCount ? (
              <Badge tone="warning">
                <TriangleAlert className="h-[11px] w-[11px]" aria-hidden /> {summary.attentionCount}
              </Badge>
            ) : null}
            {current ? <span className="w-[26px] shrink-0" aria-hidden /> : null}
          </>
        }
        onSelect={() => onSelect(agent.id)}
      />
    );
    return (
      <div key={agent.id} data-mobile2-agent-row={agent.id} className="relative">
        <LongPress project={agent.id} onLong={() => onMenu(agent.id)}>{sheetRow}</LongPress>
        {current ? (
          <button
            type="button"
            data-mobile2-agent-menu={agent.id}
            aria-haspopup="menu"
            aria-label={label}
            title={label}
            onClick={() => onMenu(agent.id)}
            className="absolute right-[3px] top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-[8px] text-accent active:bg-sunken focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
          >
            <MoreHorizontal className="h-5 w-5" aria-hidden />
          </button>
        ) : null}
      </div>
    );
  };

  return (
    <>
      {state.error === "unavailable" ? (
        <div data-mobile2-agents-unavailable="" className="flex items-center gap-2 px-4 py-2 text-ui text-muted">
          <span className="min-w-0 flex-1">{t("rail.agentsUnavailable")}</span>
          <button type="button" onClick={() => void refreshAgents()} className="min-h-11 shrink-0 rounded-[8px] px-2 font-semibold text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40">{t("agent.retry")}</button>
        </div>
      ) : null}
      {!rows.length && state.loaded && state.error === null ? <div data-mobile2-agents-empty="" className="px-4 py-3 text-ui text-muted">{t("mobile2.agents.empty")}</div> : null}
      {active.map((agent) => row(agent))}
      <MobileSheetDivider />
      {archived.length ? (
        <MobileSheetRow
          label={t("rail.archivedAgents")}
          attrs={{ "data-mobile2-agents-archive": archiveOpen ? "open" : "closed" }}
          trailing={
            <>
              <span className="tabular-nums">{archived.length}</span>
              <ChevronRight className={`h-4 w-4 transition-transform motion-reduce:transition-none ${archiveOpen ? "rotate-90" : ""}`} aria-hidden />
            </>
          }
          onSelect={() => setArchiveOpen((value) => !value)}
        />
      ) : null}
      {archiveOpen ? archived.map((agent) => row(agent, true)) : null}
      <MobileSheetRow
        icon={<Plus className="h-[18px] w-[18px]" aria-hidden />}
        label={t("rail.createAgent")}
        attrs={{ "data-mobile2-agent-create": createOpen ? "open" : "closed" }}
        onSelect={() => setCreateOpen((value) => !value)}
      />
      {createOpen ? <div className="px-2 pb-2"><CreateAgentForm onCancel={() => setCreateOpen(false)} onCreated={(id) => { setCreateOpen(false); onSelect(id); }} /></div> : null}
    </>
  );
}

/** One agent's actions in the sheet's list place: Pin or Unpin, Duplicate,
    Archive; or Restore and Delete permanently. */
export function AgentActionsSheetBody({ target, crowned, onToggleCrown, onDelete, onDone, onOpen }: {
  target: AgentTarget;
  crowned: boolean;
  onToggleCrown?: (id: string, crowned: boolean) => void;
  onDelete: () => void;
  /** The action finished or was refused (the text), and the sheet goes back to its list. */
  onDone: (error?: string) => void;
  /** The agent to open afterwards (a duplicate). */
  onOpen: (id: string) => void;
}) {
  const { t } = useLocale();
  const [busy, setBusy] = useState(false);
  const run = async (kind: "archive" | "restore" | "duplicate") => {
    if (busy) return;
    setBusy(true);
    const result = await runAgentAction(t, kind, target);
    setBusy(false);
    if (!result.ok) { onDone(result.text); return; }
    if (kind === "duplicate") onOpen(result.agent.id);
    else onDone();
  };
  if (target.state === "archived") {
    return (
      <>
        <MobileSheetRow label={t("agent.restore")} disabled={busy} attrs={{ "data-mobile2-agent-action": "restore" }} onSelect={() => void run("restore")} />
        <MobileSheetRow label={t("agent.deletePermanently")} danger disabled={busy} attrs={{ "data-mobile2-agent-action": "delete" }} onSelect={onDelete} />
      </>
    );
  }
  return (
    <>
      {onToggleCrown ? (
        <MobileSheetRow
          icon={crowned ? <Check className="h-[18px] w-[18px] text-accent" aria-hidden /> : undefined}
          label={crowned ? t("rail.uncrown") : t("rail.crown")}
          attrs={{ "data-mobile2-agent-action": "crown" }}
          onSelect={() => { onToggleCrown(target.id, !crowned); onDone(); }}
        />
      ) : null}
      <MobileSheetRow label={t("agent.duplicate")} disabled={busy} attrs={{ "data-mobile2-agent-action": "duplicate" }} onSelect={() => void run("duplicate")} />
      <MobileSheetRow label={t("agent.archive")} disabled={busy} attrs={{ "data-mobile2-agent-action": "archive" }} onSelect={() => void run("archive")} />
    </>
  );
}
