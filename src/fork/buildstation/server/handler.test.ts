import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { NextRequest } from "next/server";

import { spawnCapabilityDigest } from "@/lib/agent/callerClaims";
import { setCallerConversationResolverForTests } from "@/lib/agent/operatorAuthority";
import { soloBrowserSession } from "@/lib/agent/operatorSession";
import { internalServiceHeaders } from "@/lib/agent/callerClaims";

import { handleBuildStation } from "./handler";
import { readStoredKey } from "./keyFile";
import type { UpstreamDeps } from "./upstream";

/*
 * The server side of BuildStation: the key's file, its three-way check, the
 * proxy and the owner gate. BuildStation is a stub; every case runs under a
 * throw-away state directory. Keys are built at run time from runs of one
 * character so no line here is shaped like a secret.
 */

const ORIGIN = "http://127.0.0.1:8898";
const PAGE = { host: "127.0.0.1:8898", origin: ORIGIN, "sec-fetch-site": "same-origin" };
const KEY_A = ["rk", "a".repeat(40)].join("_");
const KEY_B = ["rk", "b".repeat(40)].join("_");

const SAVED = ["LLV_STATE_DIR", "XDG_CONFIG_HOME", "LLV_STAGING"] as const;
const saved: Record<string, string | undefined> = {};
let root = "";

interface Call { url: string; method: string; key: string | null; body: string | null; contentType: string | null }
let calls: Call[] = [];
/** What the stub BuildStation answers; a key not named here is rejected. */
let behaviour: (call: Call, signal: AbortSignal | null | undefined) => Promise<Response> | Response = () => Response.json({ data: [] });

const deps = (timeoutMs = 5_000): UpstreamDeps => ({
  baseUrl: "https://buildstation.test",
  timeoutMs,
  fetchImpl: ((input: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const call: Call = { url: String(input), method: init?.method ?? "GET", key: headers.get("x-api-key"), body: typeof init?.body === "string" ? init.body : null, contentType: headers.get("content-type") };
    calls.push(call);
    return Promise.resolve(behaviour(call, init?.signal));
  }) as UpstreamDeps["fetchImpl"],
});

/** Accepts only KEY_A, as the stub BuildStation. */
const acceptsA = (call: Call): Response => (call.key === KEY_A ? Response.json({ data: [{ id: "p1", name: "Game" }] }) : Response.json({ error: "Invalid key" }, { status: 401 }));

beforeEach(() => {
  for (const name of SAVED) saved[name] = process.env[name];
  root = fs.mkdtempSync(path.join(os.tmpdir(), "llv-buildstation-"));
  process.env.XDG_CONFIG_HOME = path.join(root, "config");
  process.env.LLV_STATE_DIR = path.join(root, "state");
  delete process.env.LLV_STAGING;
  calls = [];
  behaviour = acceptsA;
});

afterEach(() => {
  setCallerConversationResolverForTests(null);
  for (const name of SAVED) { if (saved[name] === undefined) delete process.env[name]; else process.env[name] = saved[name]; }
  fs.rmSync(root, { recursive: true, force: true });
});

function request(method: string, pathname: string, init: { headers?: Record<string, string>; body?: unknown } = {}): NextRequest {
  const operator: Record<string, string> = !init.headers ? { cookie: `llv_operator=${soloBrowserSession()}` } : {};
  return new NextRequest(`${ORIGIN}${pathname}`, {
    method,
    headers: { "content-type": "application/json", ...operator, ...(init.headers ?? PAGE) },
    body: init.body === undefined ? undefined : typeof init.body === "string" ? init.body : JSON.stringify(init.body),
  });
}

const segments = (pathname: string) => pathname.split("?")[0]!.split("/").filter(Boolean);
async function call(method: string, pathname: string, init: { headers?: Record<string, string>; body?: unknown } = {}, upstream = deps()) {
  const url = `/api/fork/buildstation/${pathname}`;
  const response = await handleBuildStation(request(method, url, init), segments(pathname), upstream);
  const text = await response.text();
  return { status: response.status, text, json: text ? JSON.parse(text) as Record<string, unknown> : null, headers: response.headers };
}
const setKey = (key: string, upstream?: UpstreamDeps) => call("PUT", "key", { body: { key } }, upstream);
const status = () => call("GET", "key");
const keyFile = () => path.join(root, "state", "buildstation", "api-key");

describe("the key's file", () => {
  test("a valid key is saved in the state directory, readable only by the server process", async () => {
    const answer = await setKey(KEY_A);
    expect(answer.json).toEqual({ state: "valid", configured: true });
    expect(readStoredKey()).toBe(KEY_A);
    expect(fs.statSync(keyFile()).mode & 0o777).toBe(0o600);
    expect(fs.statSync(path.dirname(keyFile())).mode & 0o777).toBe(0o700);
    expect(fs.readdirSync(path.dirname(keyFile()))).toEqual(["api-key"]);
  });

  test("replacing writes the new key and clearing removes the file", async () => {
    await setKey(KEY_A);
    behaviour = (c) => Response.json({ data: [] });
    expect((await setKey(KEY_B)).json).toEqual({ state: "valid", configured: true });
    expect(readStoredKey()).toBe(KEY_B);
    const cleared = await call("DELETE", "key");
    expect(cleared.json).toEqual({ configured: false });
    expect(fs.existsSync(keyFile())).toBe(false);
    expect((await status()).json).toEqual({ configured: false });
    expect((await call("DELETE", "key")).json).toEqual({ configured: false });
  });

  test("the status answers configured true or false and nothing else, no-store", async () => {
    const before = await status();
    expect(before.json).toEqual({ configured: false });
    expect(before.headers.get("cache-control")).toBe("no-store");
    await setKey(KEY_A);
    expect((await status()).json).toEqual({ configured: true });
  });

  test("a damaged key file reads as not configured", async () => {
    fs.mkdirSync(path.dirname(keyFile()), { recursive: true });
    fs.writeFileSync(keyFile(), "has a space\n");
    expect((await status()).json).toEqual({ configured: false });
    expect((await call("GET", "proxy/api/projects")).status).toBe(409);
  });

  test("a key that is malformed, oversized or sent with other fields is refused without asking BuildStation", async () => {
    for (const body of [{}, { key: "" }, { key: "   " }, { key: 12 }, { key: "has space" }, { key: "line\nbreak" }, { key: "é".repeat(5) }, { key: "x".repeat(513) }, { key: KEY_A, extra: 1 }, [KEY_A], "not json", { key: "x".repeat(5000) }]) {
      const answer = await call("PUT", "key", { body });
      expect(answer.status).toBe(400);
      expect(answer.json).toMatchObject({ code: "invalid_key" });
    }
    expect(calls).toHaveLength(0);
    expect(fs.existsSync(keyFile())).toBe(false);
  });

  test("a key with stray whitespace around it is trimmed", async () => {
    expect((await setKey(`  ${KEY_A}\n`)).json).toEqual({ state: "valid", configured: true });
    expect(readStoredKey()).toBe(KEY_A);
    expect(calls[0]!.key).toBe(KEY_A);
  });
});

describe("the check of a key has three answers", () => {
  test("valid: any 2xx status accepts the key, including empty and non-JSON replies", async () => {
    for (const response of [Response.json({ data: [] }), new Response(null, { status: 204 }), new Response(null, { status: 205 }), new Response("accepted", { status: 200 })]) {
      behaviour = () => response;
      const answer = await setKey(KEY_A);
      expect(answer.json).toMatchObject({ state: "valid", configured: true });
      expect(readStoredKey()).toBe(KEY_A);
      await call("DELETE", "key");
    }
    expect(calls.map((call) => call.url)).toEqual(Array(4).fill("https://buildstation.test/api/projects"));
  });

  for (const code of [401, 403]) {
    test(`rejected: BuildStation answers ${code}; the key is not saved and an earlier key stays`, async () => {
      expect((await setKey(KEY_A)).json).toMatchObject({ state: "valid" });
      behaviour = () => Response.json({ error: "no" }, { status: code });
      const answer = await setKey(KEY_B);
      expect(answer.status).toBe(200);
      expect(answer.json).toEqual({ state: "rejected", configured: true });
      expect(readStoredKey()).toBe(KEY_A);
    });
  }

  test("rejected with no earlier key leaves nothing saved", async () => {
    const answer = await setKey(KEY_B);
    expect(answer.json).toEqual({ state: "rejected", configured: false });
    expect(fs.existsSync(path.dirname(keyFile()))).toBe(false);
  });

  const unreachable: Array<[string, () => Promise<Response> | Response]> = [
    ["a network error", () => Promise.reject(new TypeError("fetch failed"))],
    ["a server error", () => new Response("down", { status: 500 })],
    ["a gateway error", () => new Response("bad gateway", { status: 502 })],
    ["a redirect", () => new Response(null, { status: 302, headers: { location: "https://elsewhere.example/" } })],
    ["a rate limit", () => Response.json({ error: "slow down" }, { status: 429 })],
  ];
  for (const [what, answer] of unreachable) {
    test(`unreachable: ${what}; the key is not saved and not called wrong`, async () => {
      behaviour = answer;
      const result = await setKey(KEY_A);
      expect(result.status).toBe(200);
      expect(result.json).toEqual({ state: "unreachable", configured: false });
      expect(fs.existsSync(keyFile())).toBe(false);
    });
  }

  test("unreachable: no answer within the timeout", async () => {
    behaviour = (_call, signal) => new Promise<Response>((_resolve, reject) => { signal?.addEventListener("abort", () => reject(signal.reason), { once: true }); });
    const result = await setKey(KEY_A, deps(30));
    expect(result.json).toEqual({ state: "unreachable", configured: false });
    expect(fs.existsSync(keyFile())).toBe(false);
  });

  test("a key change waits for the one before it, so a slow check never saves a key after a later remove", async () => {
    let release: () => void = () => {};
    behaviour = (c) => new Promise<Response>((resolve) => { release = () => resolve(acceptsA(c)); });
    const saving = setKey(KEY_A);
    while (calls.length === 0) await new Promise((resolve) => setTimeout(resolve, 1));
    const removing = call("DELETE", "key");
    await new Promise((resolve) => setTimeout(resolve, 10));
    release();
    expect((await saving).json).toEqual({ state: "valid", configured: true });
    expect((await removing).json).toEqual({ configured: false });
    expect(fs.existsSync(keyFile())).toBe(false);
  });
});

describe("the proxy", () => {
  beforeEach(async () => { await setKey(KEY_A); calls = []; });

  test("sends the saved key to BuildStation, never one from the browser, and answers its JSON", async () => {
    behaviour = (c) => Response.json({ data: [{ id: "p1" }], seenKey: c.key === KEY_A });
    const answer = await call("GET", "proxy/api/projects?q=sand", { headers: { ...PAGE, cookie: `llv_operator=${soloBrowserSession()}`, "x-api-key": KEY_B, authorization: `Bearer ${KEY_B}` } });
    expect(answer.status).toBe(200);
    expect(answer.json).toEqual({ data: [{ id: "p1" }], seenKey: true });
    expect(calls).toEqual([{ url: "https://buildstation.test/api/projects?q=sand", method: "GET", key: KEY_A, body: null, contentType: null }]);
  });

  test("decoded JSON values and property names are redacted for both success and error bodies", async () => {
    const escapedKey = [...KEY_A].map((char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`).join("");
    behaviour = () => new Response(`{"echo":"${escapedKey}","${escapedKey}":"literal ${KEY_A}"}`, { status: 200, headers: { "content-type": "application/json" } });
    const success = await call("GET", "proxy/api/projects");
    expect(success.status).toBe(200);
    expect(success.text).not.toContain(KEY_A);
    expect(success.json).toEqual({ echo: "[redacted]", "[redacted]": `literal [redacted]` });

    behaviour = () => new Response(`{"error":"rejected ${escapedKey}"}`, { status: 400, headers: { "content-type": "application/json" } });
    const failure = await call("GET", "proxy/api/projects");
    expect(failure.status).toBe(400);
    expect(failure.text).not.toContain(KEY_A);
    expect(failure.json).toEqual({ error: `rejected [redacted]`, code: "upstream" });
  });

  test("proxy JSON remains required even when a successful status has an empty body", async () => {
    behaviour = () => new Response(null, { status: 204 });
    const answer = await call("GET", "proxy/api/projects");
    expect(answer.status).toBe(502);
    expect(answer.json).toMatchObject({ code: "unreachable" });
  });

  test("forwards a POST body as JSON and nothing but the allowed query", async () => {
    behaviour = () => Response.json({ data: { id: "b3" } });
    const answer = await call("POST", "proxy/api/projects/p1/presets/s1/trigger?x=1", { body: { notes: "hi" } });
    expect(answer.json).toEqual({ data: { id: "b3" } });
    expect(calls).toEqual([{ url: "https://buildstation.test/api/projects/p1/presets/s1/trigger", method: "POST", key: KEY_A, body: JSON.stringify({ notes: "hi" }), contentType: "application/json" }]);
    calls = [];
    await call("POST", "proxy/api/projects/p1/builds", { body: { branch: "main", platform: "android" } });
    await call("POST", "proxy/api/projects/p1/builds/b1/cancel", { body: {} });
    await call("POST", "proxy/api/projects/p1/builds/b1/retry");
    expect(calls.map((c) => [c.method, c.url.replace("https://buildstation.test", ""), c.body])).toEqual([
      ["POST", "/api/projects/p1/builds", JSON.stringify({ branch: "main", platform: "android" })],
      ["POST", "/api/projects/p1/builds/b1/cancel", null],
      ["POST", "/api/projects/p1/builds/b1/retry", null],
    ]);
  });

  test("a body that is not a JSON object, or is too large, is refused before BuildStation is asked", async () => {
    for (const body of ["not json", "[1]", "null", JSON.stringify({ notes: "x".repeat(17_000) })]) {
      const answer = await call("POST", "proxy/api/projects/p1/builds", { body });
      expect(answer.status).toBe(400);
    }
    expect(calls).toHaveLength(0);
  });

  test("a call outside the allowlist is refused without reading the key or asking BuildStation", async () => {
    const refused: Array<[string, string]> = [
      ["GET", "proxy/api/users"], ["GET", "proxy/api/projects/p1/members"], ["POST", "proxy/api/projects"],
      ["DELETE", "proxy/api/projects/p1"], ["PUT", "proxy/api/projects/p1"], ["GET", "proxy"], ["GET", "proxy/admin"],
      ["GET", "proxy/api/projects/../users"], ["GET", "nothing"], ["POST", "key/extra"],
    ];
    for (const [method, pathname] of refused) {
      const answer = await call(method, pathname, method === "POST" ? { body: {} } : {});
      expect([404, 400]).toContain(answer.status);
      expect(answer.status).not.toBe(200);
    }
    expect(calls).toHaveLength(0);
  });

  test("a segment that decodes to a slash cannot widen the path", async () => {
    const answer = await handleBuildStation(request("GET", "/api/fork/buildstation/proxy/api/projects/a%2F..%2Fusers"), ["proxy", "api", "projects", "a/../users"], deps());
    expect(answer.status).toBe(404);
    expect(calls).toHaveLength(0);
  });

  test("without a saved key it answers not_configured and does not ask BuildStation", async () => {
    await call("DELETE", "key");
    const answer = await call("GET", "proxy/api/builds");
    expect(answer.status).toBe(409);
    expect(answer.json).toMatchObject({ code: "not_configured" });
    expect(calls).toHaveLength(0);
  });

  test("BuildStation rejecting the key is told apart from it not answering", async () => {
    for (const code of [401, 403]) {
      behaviour = () => Response.json({ error: "denied" }, { status: code });
      const answer = await call("GET", "proxy/api/builds");
      expect(answer.status).toBe(424);
      expect(answer.json).toMatchObject({ code: "rejected" });
    }
    for (const failing of [() => Promise.reject(new TypeError("fetch failed")), () => new Response("x", { status: 503 })]) {
      behaviour = failing;
      const answer = await call("GET", "proxy/api/builds");
      expect(answer.status).toBe(502);
      expect(answer.json).toMatchObject({ code: "unreachable" });
    }
    expect(readStoredKey()).toBe(KEY_A);
  });

  test("another BuildStation refusal passes on its status and message", async () => {
    behaviour = () => Response.json({ error: "Project not found" }, { status: 404 });
    const answer = await call("GET", "proxy/api/projects/p9");
    expect(answer.status).toBe(404);
    expect(answer.json).toEqual({ error: "Project not found", code: "upstream" });
    behaviour = () => new Response("plain", { status: 404 });
    expect((await call("GET", "proxy/api/projects/p9")).json).toEqual({ error: "HTTP 404", code: "upstream" });
  });

  test("it times out instead of waiting for BuildStation", async () => {
    behaviour = (_call, signal) => new Promise<Response>((_resolve, reject) => { signal?.addEventListener("abort", () => reject(signal.reason), { once: true }); });
    const answer = await call("GET", "proxy/api/builds", {}, deps(30));
    expect(answer.status).toBe(502);
    expect(answer.json).toMatchObject({ code: "unreachable" });
  });
});

describe("no response, log or error carries the key", () => {
  test("not the status, the check, the proxy, even when BuildStation echoes the key back", async () => {
    const info = spyOn(console, "info");
    const log = spyOn(console, "log");
    const error = spyOn(console, "error");
    const warn = spyOn(console, "warn");
    try {
      const outputs: string[] = [];
      outputs.push((await setKey(KEY_A)).text, (await status()).text);
      behaviour = (c) => Response.json({ data: [{ id: "p1", note: `token ${c.key}` }], echo: c.key });
      outputs.push((await call("GET", "proxy/api/projects")).text);
      behaviour = (c) => Response.json({ error: `bad key ${c.key}` }, { status: 400 });
      outputs.push((await call("GET", "proxy/api/projects")).text);
      behaviour = () => Promise.reject(new TypeError(`fetch failed for ${KEY_A}`));
      outputs.push((await call("GET", "proxy/api/projects")).text, (await setKey(KEY_B)).text);
      behaviour = (c) => Response.json({ error: `bad key ${c.key}` }, { status: 401 });
      outputs.push((await setKey(KEY_B)).text, (await call("GET", "proxy/api/projects")).text, (await call("DELETE", "key")).text);
      for (const text of outputs) { expect(text).not.toContain(KEY_A); expect(text).not.toContain(KEY_B); }
      const logged = [info, log, error, warn].flatMap((spy) => spy.mock.calls).flat().map(String).join("\n");
      expect(logged).not.toContain(KEY_A);
      expect(logged).not.toContain(KEY_B);
    } finally {
      info.mockRestore(); log.mockRestore(); error.mockRestore(); warn.mockRestore();
    }
  });
});

describe("who may call it", () => {
  const AGENT_CAPABILITY = "a".repeat(43);
  const asAgent = (): Record<string, string> => {
    setCallerConversationResolverForTests((digest) => (digest === spawnCapabilityDigest(AGENT_CAPABILITY) ? "conversation_agent" : null));
    return { ...PAGE, "x-llv-spawn-capability": AGENT_CAPABILITY };
  };
  const REFUSED: [string, () => Record<string, string>][] = [
    ["an agent presenting its capability", asAgent],
    ["a caller presenting a capability no conversation owns", () => ({ ...PAGE, "x-llv-spawn-capability": "b".repeat(43) })],
    ["a spawned process's plain request, with no browser stamp", () => ({ host: "127.0.0.1:8898" })],
    ["a page on another site", () => ({ host: "127.0.0.1:8898", origin: "https://elsewhere.example", "sec-fetch-site": "cross-site" })],
    ["a Viewer service's own request", () => ({ ...PAGE, ...internalServiceHeaders("mcp") })],
  ];
  for (const [who, headers] of REFUSED) {
    test(`${who} can neither read, set, clear nor use the key`, async () => {
      await setKey(KEY_A);
      calls = [];
      const answers = [
        await call("GET", "key", { headers: headers() }),
        await call("PUT", "key", { headers: headers(), body: { key: KEY_B } }),
        await call("DELETE", "key", { headers: headers() }),
        await call("GET", "proxy/api/projects", { headers: headers() }),
        await call("POST", "proxy/api/projects/p1/builds", { headers: headers(), body: { branch: "main", platform: "android" } }),
      ];
      for (const answer of answers) {
        expect(answer.status).toBe(403);
        expect(answer.text).not.toContain(KEY_A);
      }
      expect(calls).toHaveLength(0);
      expect(readStoredKey()).toBe(KEY_A);
    });
  }
});
