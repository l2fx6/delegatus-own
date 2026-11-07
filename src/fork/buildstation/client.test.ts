import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { resetLocaleForTests, setLocale } from "@/lib/i18n";

import { BuildStationError, cancelBuild, clearApiKey, keyConfigured, listBuilds, listProjects, refreshKeyStatus, saveApiKey, startKeySync, triggerBuild } from "./client";

const LEGACY = "fork-buildstation-api-key";
const OLD_KEY = ["rk", "o".repeat(30)].join("_");
const store = new Map<string, string>();
const originalFetch = globalThis.fetch;
const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

interface Call { url: string; init?: RequestInit }
let calls: Call[] = [];
/** The Delegatus server's answers; `serverKey` is whether it holds a key. */
let serverKey = false;
let putAnswer: { status?: number; body: unknown } = { body: { state: "valid", configured: true } };
let proxyAnswer: { status: number; body: unknown } = { status: 200, body: { data: [] } };
let offline = false;

beforeEach(() => {
  store.clear();
  calls = [];
  serverKey = false;
  putAnswer = { body: { state: "valid", configured: true } };
  proxyAnswer = { status: 200, body: { data: [] } };
  offline = false;
  Object.defineProperty(globalThis, "localStorage", {
    value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) },
    configurable: true,
  });
  globalThis.fetch = ((url: string, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    if (offline) return Promise.reject(new TypeError("fetch failed"));
    const method = init?.method ?? "GET";
    if (url === "/api/fork/buildstation/key") {
      if (method === "PUT") {
        if (putAnswer.body && (putAnswer.body as { state?: string }).state === "valid") serverKey = true;
        return Promise.resolve(Response.json(putAnswer.body, { status: putAnswer.status ?? 200 }));
      }
      if (method === "DELETE") { serverKey = false; return Promise.resolve(Response.json({ configured: false })); }
      return Promise.resolve(Response.json({ configured: serverKey }));
    }
    return Promise.resolve(Response.json(proxyAnswer.body, { status: proxyAnswer.status }));
  }) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (storage) Object.defineProperty(globalThis, "localStorage", storage); else delete (globalThis as Record<string, unknown>).localStorage;
  resetLocaleForTests();
});

const puts = () => calls.filter((c) => c.init?.method === "PUT");

describe("every call goes to the Delegatus server", () => {
  test("no call names BuildStation's host or carries the key header", async () => {
    await refreshKeyStatus();
    await listProjects("sand");
    await listBuilds("p1", 5);
    await triggerBuild("p1", { branch: "main", platform: "android" });
    await cancelBuild("p1", "b1");
    await saveApiKey("rk_x");
    expect(calls.length).toBeGreaterThan(5);
    for (const { url, init } of calls) {
      expect(url.startsWith("/api/fork/buildstation/")).toBe(true);
      expect(url).not.toContain("raccoons-builds");
      expect(Object.keys((init?.headers ?? {}) as Record<string, string>).map((h) => h.toLowerCase())).not.toContain("x-api-key");
    }
  });

  test("calls use the proxy paths, methods and bodies BuildStation expects", async () => {
    await listProjects();
    await listProjects("sand fall");
    await listBuilds("p1");
    await triggerBuild("p1", { branch: "main", platform: "android" });
    await cancelBuild("p 1", "b1");
    expect(calls.map((c) => `${c.init?.method ?? "GET"} ${c.url}`)).toEqual([
      "GET /api/fork/buildstation/proxy/api/projects",
      "GET /api/fork/buildstation/proxy/api/projects?q=sand%20fall",
      "GET /api/fork/buildstation/proxy/api/projects/p1/builds?limit=20",
      "POST /api/fork/buildstation/proxy/api/projects/p1/builds",
      "POST /api/fork/buildstation/proxy/api/projects/p%201/builds/b1/cancel",
    ]);
    expect(JSON.parse(calls[3]!.init?.body as string)).toEqual({ branch: "main", platform: "android" });
  });

  test("a successful call answers the data field", async () => {
    proxyAnswer = { status: 200, body: { data: [{ id: "p1", name: "Game" }] } };
    expect(await listProjects()).toEqual([{ id: "p1", name: "Game" } as never]);
  });
});

describe("failures are told apart", () => {
  const fail = async (status: number, body: unknown): Promise<BuildStationError> => {
    proxyAnswer = { status, body };
    return await listBuilds("p1").then(() => { throw new Error("should fail"); }, (error: unknown) => error as BuildStationError);
  };

  test("rejected, unreachable and not configured carry their code and a localized message", async () => {
    const rejected = await fail(424, { error: "x", code: "rejected" });
    expect(rejected).toBeInstanceOf(BuildStationError);
    expect(rejected.code).toBe("rejected");
    expect(rejected.message).toBe("BuildStation rejected the saved API key");
    expect((await fail(502, { error: "x", code: "unreachable" })).code).toBe("unreachable");
    setLocale("uk");
    expect((await fail(502, { error: "x", code: "unreachable" })).message).toBe("BuildStation не відповів");
    expect((await fail(424, { error: "x", code: "rejected" })).message).toBe("BuildStation відхилив збережений API-ключ");
  });

  test("not configured clears what the client believed", async () => {
    serverKey = true;
    await refreshKeyStatus();
    expect(keyConfigured()).toBe(true);
    expect((await fail(409, { error: "x", code: "not_configured" })).code).toBe("not_configured");
    expect(keyConfigured()).toBe(false);
  });

  test("another refusal keeps BuildStation's message, and an unreadable one says the status", async () => {
    expect((await fail(404, { error: "Not found", code: "upstream" })).message).toBe("Not found");
    expect((await fail(500, "nope")).message).toBe("HTTP 500");
  });
});

describe("saving the key", () => {
  test("a valid key is saved by the server, the client turns configured, and the browser keeps none", async () => {
    expect(await saveApiKey("rk_new")).toBe("valid");
    expect(keyConfigured()).toBe(true);
    expect(JSON.parse(puts()[0]!.init?.body as string)).toEqual({ key: "rk_new" });
    expect([...store.values()].join("\n")).not.toContain("rk_new");
    expect(store.has(LEGACY)).toBe(false);
  });

  test("a rejected key and an unreachable check each answer their own state and save nothing", async () => {
    await clearApiKey();
    putAnswer = { body: { state: "rejected", configured: false } };
    expect(await saveApiKey("rk_bad")).toBe("rejected");
    putAnswer = { body: { state: "unreachable", configured: false } };
    expect(await saveApiKey("rk_bad")).toBe("unreachable");
    expect(keyConfigured()).toBe(false);
  });

  test("a server that cannot be asked, refuses or answers nonsense is 'failed', never 'rejected'", async () => {
    putAnswer = { status: 403, body: { error: "only the owner can do this", code: "owner_required" } };
    expect(await saveApiKey("rk_k")).toBe("failed");
    putAnswer = { status: 500, body: { error: "the key could not be saved", code: "write_failed" } };
    expect(await saveApiKey("rk_k")).toBe("failed");
    putAnswer = { body: { state: "maybe" } };
    expect(await saveApiKey("rk_k")).toBe("failed");
    offline = true;
    expect(await saveApiKey("rk_k")).toBe("failed");
  });

  test("clearing removes the key on the server and turns configured off", async () => {
    await saveApiKey("rk_new");
    expect(await clearApiKey()).toBe(true);
    expect(keyConfigured()).toBe(false);
    expect(serverKey).toBe(false);
    offline = true;
    expect(await clearApiKey()).toBe(false);
  });

  test("manual save and clear retire a legacy key after an unreachable startup migration", async () => {
    store.set(LEGACY, OLD_KEY);
    offline = true;
    await startKeySync();
    expect(store.get(LEGACY)).toBe(OLD_KEY);
    expect(puts()).toHaveLength(0);

    offline = false;
    expect(await saveApiKey("rk_manual")).toBe("valid");
    expect(store.has(LEGACY)).toBe(false);
    expect(await clearApiKey()).toBe(true);
    expect(store.has(LEGACY)).toBe(false);
    calls = [];
    await startKeySync();
    expect(puts()).toHaveLength(0);
    expect(store.has(LEGACY)).toBe(false);
  });

  test("a status that cannot be read changes nothing", async () => {
    serverKey = true;
    expect(await refreshKeyStatus()).toBe(true);
    offline = true;
    expect(await refreshKeyStatus()).toBeNull();
    expect(keyConfigured()).toBe(true);
  });
});

describe("moving a key an earlier build kept in the browser", () => {
  test("a valid key is saved on the server and removed from the browser", async () => {
    store.set(LEGACY, OLD_KEY);
    await startKeySync();
    expect(puts()).toHaveLength(1);
    expect(JSON.parse(puts()[0]!.init?.body as string)).toEqual({ key: OLD_KEY });
    expect(store.has(LEGACY)).toBe(false);
    expect(keyConfigured()).toBe(true);
    expect(serverKey).toBe(true);
  });

  test("it happens once: the next start asks nothing more", async () => {
    store.set(LEGACY, OLD_KEY);
    await startKeySync();
    calls = [];
    await startKeySync();
    expect(puts()).toHaveLength(0);
    expect(calls.every((c) => (c.init?.method ?? "GET") === "GET")).toBe(true);
  });

  test("a key the server already holds wins; the old copy is removed and not sent", async () => {
    store.set(LEGACY, OLD_KEY);
    serverKey = true;
    await startKeySync();
    expect(puts()).toHaveLength(0);
    expect(store.has(LEGACY)).toBe(false);
  });

  test("a rejected old key is removed and not saved", async () => {
    store.set(LEGACY, OLD_KEY);
    putAnswer = { body: { state: "rejected", configured: false } };
    await startKeySync();
    expect(store.has(LEGACY)).toBe(false);
    expect(serverKey).toBe(false);
  });

  test("an old key that could not be checked stays for the next start", async () => {
    store.set(LEGACY, OLD_KEY);
    putAnswer = { body: { state: "unreachable", configured: false } };
    await startKeySync();
    expect(store.get(LEGACY)).toBe(OLD_KEY);
    putAnswer = { status: 500, body: { error: "x", code: "write_failed" } };
    await startKeySync();
    expect(store.get(LEGACY)).toBe(OLD_KEY);
  });

  test("with the server unreachable nothing is sent and the old key stays", async () => {
    store.set(LEGACY, OLD_KEY);
    offline = true;
    await startKeySync();
    expect(store.get(LEGACY)).toBe(OLD_KEY);
    offline = false;
    await startKeySync();
    expect(store.has(LEGACY)).toBe(false);
  });

  test("without an old key it only learns the server's state", async () => {
    serverKey = true;
    await startKeySync();
    expect(puts()).toHaveLength(0);
    expect(keyConfigured()).toBe(true);
  });

  test("an empty old value is dropped without a request", async () => {
    store.set(LEGACY, "  ");
    await startKeySync();
    expect(puts()).toHaveLength(0);
    expect(store.has(LEGACY)).toBe(false);
  });
});
