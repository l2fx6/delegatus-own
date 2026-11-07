/**
 * BuildStation API client.
 *
 * Thin wrapper over the Delegatus server's BuildStation routes
 * (`/api/fork/buildstation/…`): the browser never calls BuildStation itself
 * and never holds the API key after saving it. All methods throw
 * `BuildStationError` on failure; the caller decides how to surface it.
 */

import { getLocale, translate } from "@/lib/i18n";

import type { BSBuild, BSPreset, BSProject, KeyCheck } from "./types";

const API = "/api/fork/buildstation";
/** The key an earlier build kept in the browser; read only to move it to the server. */
const LEGACY_KEY_STORAGE = "fork-buildstation-api-key";
/** Written after each key change so other tabs ask the server again; it holds no key. */
const REVISION_STORAGE = "fork-buildstation-key-revision";
export const API_KEY_EVENT = "fork-buildstation-key";

export type BuildStationErrorCode = "not_configured" | "rejected" | "unreachable" | "upstream" | "failed";

export class BuildStationError extends Error {
  constructor(readonly code: BuildStationErrorCode, message: string) {
    super(message);
    this.name = "BuildStationError";
  }
}

const text = (key: "fork.buildstation.apiKeyNotConfigured" | "fork.buildstation.callRejected" | "fork.buildstation.callUnreachable") => translate(getLocale(), key);

/* ── API key state ───────────────────────────────────────────── */

/*
 * Whether the server holds a key, as last heard. Synchronous readers (the
 * palette entry, the badge poller) use `keyConfigured()`; `generation` moves
 * on every change, a replaced key included, so they can tell "same state"
 * from "new key".
 */
let configured = false;
let generation = 0;
let asked = 0;

export function keyConfigured(): boolean { return configured; }
export function keyGeneration(): number { return generation; }

function announce(): void {
  generation++;
  if (typeof window !== "undefined") window.dispatchEvent(new Event(API_KEY_EVENT));
}

function apply(next: boolean, force = false): void {
  const changed = next !== configured;
  configured = next;
  if (changed || force) announce();
}

function tellOtherTabs(): void {
  try { localStorage.setItem(REVISION_STORAGE, `${Date.now()}-${generation}`); } catch { /* storage is optional */ }
}

/** Asks the server whether a key is saved. A failed or malformed answer changes nothing and returns null. */
export async function refreshKeyStatus(always = false): Promise<boolean | null> {
  const mine = ++asked;
  try {
    const response = await fetch(`${API}/key`);
    const body: unknown = await response.json();
    const value = (body as { configured?: unknown } | null)?.configured;
    if (!response.ok || typeof value !== "boolean") return null;
    if (mine === asked) apply(value, always);
    return value;
  } catch {
    return null;
  }
}

/**
 * Sends the key to the server, which checks it with BuildStation and saves it
 * only when BuildStation accepts it. "failed" means the server could not be
 * asked or could not save, which says nothing about the key.
 */
export async function saveApiKey(key: string): Promise<KeyCheck | "failed"> {
  try {
    const response = await fetch(`${API}/key`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key }) });
    const body = (await response.json()) as { state?: unknown; configured?: unknown };
    if (!response.ok || (body.state !== "valid" && body.state !== "rejected" && body.state !== "unreachable")) return "failed";
    if (body.state === "valid") { ++asked; apply(true, true); tellOtherTabs(); dropLegacyKey(); }
    return body.state;
  } catch {
    return "failed";
  }
}

/** Removes the saved key; false when the server could not. */
export async function clearApiKey(): Promise<boolean> {
  try {
    const response = await fetch(`${API}/key`, { method: "DELETE" });
    if (!response.ok) return false;
    ++asked;
    apply(false, true);
    tellOtherTabs();
    dropLegacyKey();
    return true;
  } catch {
    return false;
  }
}

/** Calls back when the saved key changes here or in another tab. Returns the unsubscribe. */
export function onApiKeyChange(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === REVISION_STORAGE || event.key === LEGACY_KEY_STORAGE) void refreshKeyStatus(true);
  };
  window.addEventListener(API_KEY_EVENT, listener);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(API_KEY_EVENT, listener);
    window.removeEventListener("storage", onStorage);
  };
}

/* ── One-time move of the old browser-held key ───────────────── */

function legacyKey(): string | null {
  try { return localStorage.getItem(LEGACY_KEY_STORAGE); } catch { return null; }
}

function dropLegacyKey(): void {
  try { localStorage.removeItem(LEGACY_KEY_STORAGE); } catch { /* nothing to drop */ }
}

let starting: Promise<void> | null = null;

/**
 * Learns whether the server has a key and, when an earlier build left one in
 * localStorage, moves it: a server key already there wins, a valid key is
 * saved, a rejected one is dropped, and one that could not be checked (or
 * saved) stays for the next start. The browser copy is removed only then.
 */
export function startKeySync(): Promise<void> {
  starting ??= (async () => {
    const known = await refreshKeyStatus();
    const old = legacyKey();
    if (old === null || known === null) return;
    if (known) return dropLegacyKey();
    const outcome = old.trim() ? await saveApiKey(old.trim()) : "rejected";
    if (outcome === "valid" || outcome === "rejected") dropLegacyKey();
  })().finally(() => { starting = null; });
  return starting;
}

/* ── HTTP helpers ────────────────────────────────────────────── */

async function failure(response: Response): Promise<BuildStationError> {
  const body = (await response.json().catch(() => null)) as { error?: string; code?: string } | null;
  if (body?.code === "not_configured") { apply(false); return new BuildStationError("not_configured", text("fork.buildstation.apiKeyNotConfigured")); }
  if (body?.code === "rejected") return new BuildStationError("rejected", text("fork.buildstation.callRejected"));
  if (body?.code === "unreachable") return new BuildStationError("unreachable", text("fork.buildstation.callUnreachable"));
  return new BuildStationError(body?.code === "upstream" ? "upstream" : "failed", body?.error ?? `HTTP ${response.status}`);
}

async function send(path: string, options: RequestInit = {}): Promise<Response> {
  const response = await fetch(`${API}/proxy${path}`, { ...options, headers: { "Content-Type": "application/json", ...options.headers } });
  if (!response.ok) throw await failure(response);
  return response;
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const json = await (await send(path, options)).json();
  return (json as { data: T }).data;
}

/* ── Projects ────────────────────────────────────────────────── */

export async function listProjects(query?: string): Promise<BSProject[]> {
  const params = query ? `?q=${encodeURIComponent(query)}` : "";
  return request<BSProject[]>(`/api/projects${params}`);
}

export async function getProject(projectId: string): Promise<BSProject> {
  return request<BSProject>(`/api/projects/${encodeURIComponent(projectId)}`);
}

/* ── Presets ──────────────────────────────────────────────────── */

export async function listPresets(projectId: string): Promise<BSPreset[]> {
  return request<BSPreset[]>(`/api/projects/${encodeURIComponent(projectId)}/presets`);
}

/* ── Builds ──────────────────────────────────────────────────── */

export async function listBuilds(projectId: string, limit = 20): Promise<BSBuild[]> {
  return request<BSBuild[]>(`/api/projects/${encodeURIComponent(projectId)}/builds?limit=${limit}`);
}

export async function getBuild(projectId: string, buildId: string): Promise<BSBuild> {
  return request<BSBuild>(`/api/projects/${encodeURIComponent(projectId)}/builds/${encodeURIComponent(buildId)}`);
}

export async function triggerBuild(projectId: string, body: { branch: string; platform: string; buildType?: string; notes?: string; presetId?: string }): Promise<BSBuild> {
  return request<BSBuild>(`/api/projects/${encodeURIComponent(projectId)}/builds`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export async function triggerPreset(projectId: string, presetId: string, body?: { notes?: string; appVersion?: string; bundleVersionCode?: number }): Promise<BSBuild> {
  return request<BSBuild>(`/api/projects/${encodeURIComponent(projectId)}/presets/${encodeURIComponent(presetId)}/trigger`, {
    method: "POST",
    body: JSON.stringify(body ?? {}),
  });
}

export async function cancelBuild(projectId: string, buildId: string): Promise<void> {
  await send(`/api/projects/${encodeURIComponent(projectId)}/builds/${encodeURIComponent(buildId)}/cancel`, { method: "POST" });
}

export async function retryBuild(projectId: string, buildId: string): Promise<BSBuild> {
  return request<BSBuild>(`/api/projects/${encodeURIComponent(projectId)}/builds/${encodeURIComponent(buildId)}/retry`, {
    method: "POST",
  });
}

/** Active builds across all projects the key can see. */
export async function activeBuilds(): Promise<BSBuild[]> {
  return request<BSBuild[]>("/api/builds");
}
