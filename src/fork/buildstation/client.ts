/**
 * BuildStation API client.
 *
 * Thin wrapper over the BuildStation REST API. All methods throw on
 * HTTP errors; the caller decides how to surface them.
 *
 * The API key is stored in localStorage and never committed to code.
 */

import type { BSBuild, BSPreset, BSProject } from "./types";

const API_KEY_STORAGE = "fork-buildstation-api-key";
const BASE_URL = "https://raccoons-builds.fly.dev";

/* ── API key storage ─────────────────────────────────────────── */

export function loadApiKey(): string | null {
  try { return localStorage.getItem(API_KEY_STORAGE); } catch { return null; }
}

export const API_KEY_EVENT = "fork-buildstation-key";

function announceKeyChange(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(API_KEY_EVENT));
}

export function saveApiKey(key: string): void {
  localStorage.setItem(API_KEY_STORAGE, key);
  announceKeyChange();
}

export function clearApiKey(): void {
  localStorage.removeItem(API_KEY_STORAGE);
  announceKeyChange();
}

/** Calls back when the key is saved or cleared here, or changed in another tab. Returns the unsubscribe. */
export function onApiKeyChange(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => { if (event.key === null || event.key === API_KEY_STORAGE) listener(); };
  window.addEventListener(API_KEY_EVENT, listener);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(API_KEY_EVENT, listener);
    window.removeEventListener("storage", onStorage);
  };
}

/* ── HTTP helpers ────────────────────────────────────────────── */

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const key = loadApiKey();
  if (!key) throw new Error("BuildStation API key not configured");
  const response = await fetch(`${BASE_URL}${path}`, {
    ...options,
    headers: {
      "X-API-Key": key,
      "Content-Type": "application/json",
      ...options.headers,
    },
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    const message = (body as { error?: string })?.error ?? `HTTP ${response.status}`;
    throw new Error(message);
  }
  const json = await response.json();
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
  const key = loadApiKey();
  if (!key) throw new Error("BuildStation API key not configured");
  const response = await fetch(`${BASE_URL}/api/projects/${encodeURIComponent(projectId)}/builds/${encodeURIComponent(buildId)}/cancel`, {
    method: "POST",
    headers: { "X-API-Key": key, "Content-Type": "application/json" },
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error((body as { error?: string })?.error ?? `HTTP ${response.status}`);
  }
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

/** Verify the API key is valid by fetching the project list. */
export async function verifyApiKey(key: string): Promise<boolean> {
  try {
    const response = await fetch(`${BASE_URL}/api/projects`, {
      headers: { "X-API-Key": key, "Content-Type": "application/json" },
    });
    return response.ok;
  } catch {
    return false;
  }
}
