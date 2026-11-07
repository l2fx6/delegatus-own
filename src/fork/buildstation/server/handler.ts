import type { NextRequest, NextResponse } from "next/server";

import { keysJson, keysOwnerGate, readBoundedJson } from "@/lib/keys/access";

import type { KeyCheck } from "../types";
import { matchAllowed } from "./allowlist";
import { clearStoredKey, readStoredKey, validKey, writeStoredKey } from "./keyFile";
import { callUpstream, defaultUpstream, type Upstream, type UpstreamDeps } from "./upstream";

/*
 * The module's whole server side. `src/app/api/fork/buildstation/[...path]`
 * only hands the request here.
 *
 *   GET    key              { configured }      never the value
 *   PUT    key  { key }     { state, configured } checks the key with
 *                           BuildStation first; only a valid key is saved
 *   DELETE key              { configured }
 *   GET|POST proxy/<path>   the allowlisted BuildStation call, with the saved key
 *
 * Every route passes the same owner gate as the Keys page.
 */

const MAX_KEY_BODY = 2_048;
const MAX_CALL_BODY = 16_384;

/** The check a key goes through: BuildStation's own project list, as the client always used. */
const VERIFY_REQUEST = { method: "GET", path: "/api/projects", query: "", body: null } as const;

export function checkOf(result: Upstream): KeyCheck {
  if (result.kind === "ok") return "valid";
  if (result.kind === "rejected") return "rejected";
  // A refusal other than 401/403 (a rate limit, a missing route) says nothing about the key.
  return "unreachable";
}

/** Key changes run one at a time, so a slow check cannot save a key after a later remove. */
let queue: Promise<unknown> = Promise.resolve();
function exclusive<T>(run: () => Promise<T>): Promise<T> {
  const next = queue.then(run, run);
  queue = next.catch(() => undefined);
  return next;
}

const configured = () => readStoredKey() !== null;

async function setKey(req: NextRequest, deps: UpstreamDeps): Promise<NextResponse> {
  const body = await readBoundedJson(req, MAX_KEY_BODY);
  const key = typeof body?.key === "string" ? body.key.trim() : "";
  if (!body || Object.keys(body).some((name) => name !== "key") || !validKey(key)) {
    return keysJson({ error: "invalid key", code: "invalid_key" }, 400);
  }
  return exclusive(async () => {
    // Verification is the provider's HTTP acceptance decision. Its response
    // body is irrelevant; proxy responses still require valid JSON.
    const state = checkOf(await callUpstream(key, VERIFY_REQUEST, deps, false));
    if (state === "valid") {
      try { writeStoredKey(key); } catch { return keysJson({ error: "the key could not be saved", code: "write_failed" }, 500); }
    }
    return keysJson({ state, configured: configured() });
  });
}

async function removeKey(): Promise<NextResponse> {
  return exclusive(async () => {
    try { clearStoredKey(); } catch { return keysJson({ error: "the key could not be removed", code: "write_failed" }, 500); }
    return keysJson({ configured: configured() });
  });
}

async function proxy(req: NextRequest, segments: readonly string[], deps: UpstreamDeps): Promise<NextResponse> {
  const allowed = matchAllowed(req.method, segments, req.nextUrl.searchParams);
  if (!allowed) return keysJson({ error: "this BuildStation call is not available", code: "not_allowed" }, 404);

  let body: string | null = null;
  if (allowed.body) {
    const parsed = req.headers.get("content-length") === "0" ? {} : await readBoundedJson(req, MAX_CALL_BODY);
    if (!parsed) return keysJson({ error: "invalid request body", code: "invalid_body" }, 400);
    body = JSON.stringify(parsed);
  }

  const key = readStoredKey();
  if (!key) return keysJson({ error: "BuildStation API key not configured", code: "not_configured" }, 409);

  const result = await callUpstream(key, { method: allowed.method, path: allowed.path, query: allowed.query, body }, deps);
  switch (result.kind) {
    case "ok": return keysJson(result.json);
    case "rejected": return keysJson({ error: "BuildStation rejected the API key", code: "rejected" }, 424);
    case "unreachable": return keysJson({ error: "BuildStation did not answer", code: "unreachable" }, 502);
    case "refused": return keysJson({ error: result.message, code: "upstream" }, result.status);
  }
}

export async function handleBuildStation(req: NextRequest, segments: readonly string[], deps: UpstreamDeps = defaultUpstream): Promise<NextResponse> {
  const refusal = keysOwnerGate(req);
  if (refusal) return refusal;
  try {
    if (segments.length === 1 && segments[0] === "key") {
      if (req.method === "GET") return keysJson({ configured: configured() });
      if (req.method === "PUT") return await setKey(req, deps);
      if (req.method === "DELETE") return await removeKey();
    } else if (segments[0] === "proxy") {
      return await proxy(req, segments.slice(1), deps);
    }
  } catch {
    return keysJson({ error: "BuildStation request failed", code: "failed" }, 500);
  }
  return keysJson({ error: "not found", code: "not_found" }, 404);
}
