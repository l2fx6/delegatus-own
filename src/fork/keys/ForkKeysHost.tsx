"use client";

import { Keyboard } from "lucide-react";
import { useEffect, useState } from "react";
import { useLocale } from "@/lib/i18n";
import { singleKeyBlocked } from "./guard";
import { KeysHelp } from "./KeysHelp";
import { isKey } from "./match";
import { FORK_KEYS, type KeyEntry } from "./registry";

const HELP_EVENT = "delegatus:fork-keys-help";
export const openForkKeysHelp = () => window.dispatchEvent(new Event(HELP_EVENT));
export const FORK_HELP_ROW_COUNT = 1;

/* The fork's key registry, dispatched from one window listener. Each entry's
   condition lives here; the overlay is the entry "help.toggle". */
export function ForkKeysHost() {
  const [help, setHelp] = useState(false);

  useEffect(() => {
    const runs = new Map<string, (e: KeyboardEvent) => void>([
      ["help.toggle", (e) => { e.preventDefault(); setHelp(true); }],
    ]);
    const entries: KeyEntry[] = FORK_KEYS.map((entry) => ({ ...entry, run: runs.get(entry.id) }));
    const onDown = (event: KeyboardEvent) => {
      if (singleKeyBlocked(event)) return;
      for (const entry of entries) {
        if (!entry.run || (entry.when && !entry.when())) continue;
        if (entry.keys.some((chord) => chord.key.length === 1 && isKey(event, chord.key as Parameters<typeof isKey>[1]))) {
          entry.run(event);
          return;
        }
      }
    };
    const show = () => setHelp(true);
    window.addEventListener("keydown", onDown);
    window.addEventListener(HELP_EVENT, show);
    return () => {
      window.removeEventListener("keydown", onDown);
      window.removeEventListener(HELP_EVENT, show);
    };
  }, []);

  return help ? <KeysHelp onClose={() => setHelp(false)} /> : null;
}

export function ForkKeysHelpRow({ className, onOpen }: { className: string; onOpen: () => void }) {
  const { t } = useLocale();
  return (
    <button type="button" data-rail-menu-fork-keys="" className={className} onClick={onOpen}>
      <Keyboard className="h-4 w-4 shrink-0 text-secondary" aria-hidden />
      <span className="min-w-0 flex-1 truncate">{t("fork.keys.menu")}</span>
      <kbd className="shrink-0 text-[11px] font-normal text-muted">?</kbd>
    </button>
  );
}
