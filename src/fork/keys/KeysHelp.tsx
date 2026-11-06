"use client";

import { useId, useRef } from "react";
import { createPortal } from "react-dom";
import { Z } from "@/components/layers";
import { useModalLayer } from "@/components/modalLayer";
import { useLocale } from "@/lib/i18n";
import { EnterNewlineRow } from "../prefs/EnterNewlineRow";
import { useEnterInsertsNewline } from "../prefs/enterNewline";
import { chordText, KEY_SCOPES, listedKeys } from "./registry";

export function KeysHelp({ onClose }: { onClose: () => void }) {
  const { t } = useLocale();
  const titleId = useId();
  const ref = useRef<HTMLElement>(null);
  const enterNewline = useEnterInsertsNewline();
  useModalLayer({ containerRef: ref, onClose });
  if (typeof document === "undefined") return null;
  const entries = listedKeys(enterNewline);
  return createPortal(
    <div className={`fixed inset-0 ${Z.overlay} flex items-center justify-center bg-black/40 p-4`} onClick={onClose}>
      <section
        ref={ref}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-fork-keys-help=""
        className="flex max-h-[calc(100dvh-48px)] w-[calc(100vw-48px)] max-w-[880px] flex-col rounded-xl border border-border bg-canvas text-primary shadow-xl focus:outline-none"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === "?" && !event.altKey && !event.ctrlKey && !event.metaKey) {
            event.preventDefault();
            onClose();
          }
        }}
      >
        <header className="flex shrink-0 items-start justify-between gap-4 border-b border-border px-5 py-4">
          <div className="min-w-0">
            <h2 id={titleId} className="text-lg font-semibold">{t("fork.keys.title")}</h2>
            <p className="mt-1 text-[13px] leading-relaxed text-secondary">{t("fork.keys.lead")}</p>
          </div>
          <button type="button" className="min-h-11 shrink-0 px-2 text-sm font-semibold" onClick={onClose}>{t("fork.keys.close")}</button>
        </header>
        <div className="grid min-h-0 grid-cols-[repeat(auto-fit,minmax(380px,1fr))] gap-x-8 gap-y-5 overflow-y-auto px-5 py-4" data-fork-keys-body="">
          {KEY_SCOPES.map((scope) => {
            const rows = entries.filter((entry) => entry.scope === scope);
            if (!rows.length) return null;
            return (
              <section key={scope} data-fork-keys-scope={scope} aria-label={t(`fork.keys.scope.${scope}`)} className="min-w-0">
                <h3 className="mb-1 text-[12px] font-bold uppercase tracking-wide text-muted">{t(`fork.keys.scope.${scope}`)}</h3>
                <ul>
                  {rows.map((entry) => (
                    <li key={entry.id} data-fork-key-id={entry.id} className="flex min-h-7 items-baseline justify-between gap-3 py-0.5 text-[13px]">
                      <span className="min-w-0 flex-1">{t(entry.label)}</span>
                      <span className="flex shrink-0 flex-wrap justify-end gap-1">
                        {entry.keys.map((chord, index) => (
                          <kbd key={index} className="rounded border border-border bg-sunken px-1.5 text-[12px] font-medium text-secondary">{chordText(chord)}</kbd>
                        ))}
                      </span>
                    </li>
                  ))}
                </ul>
                {scope === "composer" ? <div className="mt-2"><EnterNewlineRow variant="inline" /></div> : null}
              </section>
            );
          })}
        </div>
      </section>
    </div>,
    document.body,
  );
}
