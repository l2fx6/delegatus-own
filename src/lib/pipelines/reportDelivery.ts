import type { Pipeline } from "./types";
import { continuationFence } from "./approvedContinuation";

export type ReportDelivery = {
  head: string;
  base: string;
  repository: string;
  fence: string;
  verifiedAt: string;
  requiredFiles: string[];
  /** Exact delivered regular-file Git blob identities, observed by the server. */
  delivered: { path: string; blob: string }[];
};

const reportHtmlPath = (p: unknown): p is string => typeof p === "string" && p.startsWith("reports/")
  && /\/(?:report|index)\.html$/.test(p) && !p.includes("\0") && p.split("/").every(s => s !== "." && s !== ".." && s !== "");

export function isReportDelivery(value: unknown): value is ReportDelivery {
  if (!value || typeof value !== "object") return false;
  const r = value as ReportDelivery;
  return [r.head, r.base].every(s => typeof s === "string" && /^[a-f0-9]{40}$/i.test(s))
    && typeof r.repository === "string" && !!r.repository && typeof r.fence === "string"
    && typeof r.verifiedAt === "string" && Number.isFinite(Date.parse(r.verifiedAt))
    && Array.isArray(r.requiredFiles) && r.requiredFiles.length <= 256 && new Set(r.requiredFiles).size === r.requiredFiles.length
    && r.requiredFiles.every(reportHtmlPath)
    && Array.isArray(r.delivered) && r.delivered.length <= 256 && new Set(r.delivered.map(f => f?.path)).size === r.delivered.length
    && r.delivered.every(f => f && typeof f.path === "string" && r.requiredFiles.includes(f.path) && /^[a-f0-9]{40}$/i.test(f.blob));
}

/** Report-only is observed from Git, never inferred from publication or prose. */
export function verifiedReportDelivery(lane: Pipeline): boolean {
  const r = lane.reportDelivery;
  return !!r && isReportDelivery(r) && r.head === lane.lastPassedCommit && r.base === lane.baseRef
    && r.repository === lane.repoDir && r.fence === continuationFence(lane);
}

export function completeReportDelivery(lane: Pipeline): boolean {
  return verifiedReportDelivery(lane) && !!lane.reportDelivery!.requiredFiles.length
    && lane.reportDelivery!.delivered.length === lane.reportDelivery!.requiredFiles.length;
}

/** A passed review at the delivered revision covers the report artifact. */
export function reportDeliveryReviewed(lane: Pipeline): boolean {
  let passed = false;
  for (const stage of lane.stages ?? []) {
    const role = stage.role?.roleId ?? stage.effectiveRole?.roleId;
    if (role !== "reviewer" && role !== "visual-critic") continue;
    const a = lane.runs.find(r => r.stageId === stage.id)?.attempts.filter(a => !a.historical).at(-1);
    if (a?.report?.provenance.head !== lane.lastPassedCommit) continue;
    if (a.state !== "passed" || a.report.provenance.state !== "complete" || a.report.provenance.uncommitted?.length !== 0) return false;
    passed = true;
  }
  return passed;
}
