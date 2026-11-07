"use client";

import { useLocale } from "@/lib/i18n";

export function EditNotice({ problem, reload, reapply }: { problem: "changed" | "unknown"; reload: () => void; reapply?: () => void }) {
  const { t } = useLocale();
  return <div className="flex shrink-0 flex-col gap-2 border border-warning/40 bg-warning/10 p-2 text-label text-primary" role="alert" data-pipeline-edit-conflict={problem}>
    <span>{t(problem === "changed" ? "fork.pipeline.changed" : "fork.pipeline.unknown")}</span>
    <div className="flex flex-wrap gap-2">
      <button type="button" className="btn" onClick={reload}>{t("fork.pipeline.reload")}</button>
      {problem === "changed" && reapply ? <button type="button" className="btn" onClick={reapply}>{t("fork.pipeline.reapply")}</button> : null}
    </div>
  </div>;
}
