import { translate, type MessageKey, type TFunction } from "@/lib/i18n/core";
import type { PaletteItem } from "../palette/items";
import type { BSBuild, BSBuildStatus, BSPreset, BSProject } from "./types";

/** What a request has answered so far. */
export type Loadable<T> =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; data: T };

export type BuildStationView =
  | { level: "projects"; projects: Loadable<BSProject[]> }
  | { level: "project"; project: Pick<BSProject, "id" | "name">; builds: Loadable<BSBuild[]>; presets: Loadable<BSPreset[]> };

export interface BuildStationNotice {
  key: string;
  role: "alert" | "status";
  text: string;
}

const both = (key: MessageKey, params?: Record<string, string | number>) => [translate("en", key, params), translate("uk", key, params)];

const KNOWN_STATUS: ReadonlySet<string> = new Set<BSBuildStatus>(["scheduled", "pending", "queued", "running", "success", "failed", "cancelled"]);

const statusKey = (status: string): MessageKey | null => (KNOWN_STATUS.has(status) ? (`fork.buildstation.status.${status}` as MessageKey) : null);

/** «5m ago»; empty when the time cannot be read. A time ahead of the clock counts as now. */
export function agoText(iso: string, nowMs: number, t: TFunction): string {
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return "";
  const seconds = Math.max(0, Math.floor((nowMs - then) / 1000));
  if (seconds < 60) return t("time.agoSec", { n: seconds });
  if (seconds < 3600) return t("time.agoMin", { n: Math.floor(seconds / 60) });
  if (seconds < 86_400) return t("time.agoHour", { n: Math.floor(seconds / 3600) });
  return t("time.agoDay", { n: Math.floor(seconds / 86_400) });
}

function projectRows(projects: readonly BSProject[]): PaletteItem[] {
  return projects.map((project) => ({
    id: `bs:project:${project.id}`,
    kind: "buildstation",
    label: project.name,
    detail: project.repoName ?? project.slug,
    haystacks: [project.name, project.slug, project.repoName ?? ""].filter(Boolean),
    run: { type: "buildstationProject", id: project.id, name: project.name },
  }));
}

function presetRows(projectId: string, presets: readonly BSPreset[], t: TFunction): PaletteItem[] {
  return presets.map((preset) => ({
    id: `bs:preset:${preset.id}`,
    kind: "buildstation",
    label: `${t("fork.buildstation.trigger")}: ${preset.name}`,
    detail: [preset.settings.platform, preset.settings.branch].filter(Boolean).join(" · "),
    haystacks: [preset.name, preset.settings.platform, preset.settings.branch, ...both("fork.buildstation.trigger"), ...both("fork.buildstation.presets")],
    run: { type: "buildstationTrigger", projectId, presetId: preset.id, presetName: preset.name },
  }));
}

function buildRows(builds: readonly BSBuild[], nowMs: number, t: TFunction): PaletteItem[] {
  return builds.map((build) => {
    const key = statusKey(build.status);
    const status = key ? t(key) : build.status;
    return {
      id: `bs:build:${build.id}`,
      kind: "buildstation",
      label: `#${build.buildNumber} ${status}`,
      detail: [build.platform, build.branch, agoText(build.createdAt, nowMs, t)].filter(Boolean).join(" · "),
      haystacks: [`#${build.buildNumber}`, build.platform, build.branch, build.status, ...(key ? both(key) : []), ...both("fork.buildstation.builds")],
      run: { type: "buildstationBuild" },
    };
  });
}

/**
 * The rows of the BuildStation page: the projects, or one project's presets
 * (each starts a build) above its recent builds. Presets come first because the
 * builds are the longer list and a query can cut it.
 */
export function buildStationItems(view: BuildStationView, t: TFunction, nowMs: number): PaletteItem[] {
  if (view.level === "projects") return view.projects.status === "ready" ? projectRows(view.projects.data) : [];
  return [
    ...(view.presets.status === "ready" ? presetRows(view.project.id, view.presets.data, t) : []),
    ...(view.builds.status === "ready" ? buildRows(view.builds.data, nowMs, t) : []),
  ];
}

function loadNotice(key: string, state: Loadable<unknown[]>, empty: MessageKey | null, t: TFunction): BuildStationNotice[] {
  if (state.status === "loading") return [{ key: `${key}-loading`, role: "status", text: t("fork.palette.loading") }];
  if (state.status === "error") return [{ key: `${key}-error`, role: "alert", text: t("fork.buildstation.loadFailed", { error: state.message }) }];
  if (empty && !state.data.length) return [{ key: `${key}-empty`, role: "status", text: t(empty) }];
  return [];
}

/** What the list says above its rows: still loading, failed, or nothing there. */
export function buildStationNotices(view: BuildStationView, t: TFunction): BuildStationNotice[] {
  if (view.level === "projects") return loadNotice("projects", view.projects, "fork.buildstation.noProjects", t);
  return [
    ...loadNotice("presets", view.presets, null, t),
    ...loadNotice("builds", view.builds, "fork.buildstation.noBuilds", t),
  ];
}
