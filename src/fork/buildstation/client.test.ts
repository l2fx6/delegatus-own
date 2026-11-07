import { describe, expect, test, beforeEach } from "bun:test";
import { loadApiKey, saveApiKey, clearApiKey, verifyApiKey, listProjects, listBuilds, triggerBuild, cancelBuild } from "./client";

// Minimal localStorage stub
const store = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  value: {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
    removeItem: (key: string) => store.delete(key),
    clear: () => store.clear(),
  },
  configurable: true,
});

let fetchCalls: Array<{ url: string; init?: RequestInit }> = [];
function stubFetch(status: number, body: unknown) {
  fetchCalls = [];
  globalThis.fetch = ((url: string, init?: RequestInit) => {
    fetchCalls.push({ url, init });
    return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
  }) as unknown as typeof fetch;
}

beforeEach(() => { store.clear(); fetchCalls = []; });

describe("API key storage", () => {
  test("loads null when no key stored", () => {
    expect(loadApiKey()).toBeNull();
  });

  test("saves and loads a key", () => {
    saveApiKey("rk_test123");
    expect(loadApiKey()).toBe("rk_test123");
  });

  test("clears the key", () => {
    saveApiKey("rk_test123");
    clearApiKey();
    expect(loadApiKey()).toBeNull();
  });
});

describe("API calls", () => {
  test("listProjects throws without an API key", async () => {
    await expect(listProjects()).rejects.toThrow("API key not configured");
  });

  test("listProjects calls the right endpoint", async () => {
    saveApiKey("rk_test");
    stubFetch(200, { data: [{ id: "p1", name: "Game" }] });
    const projects = await listProjects();
    expect(projects).toHaveLength(1);
    expect(projects[0]!.id).toBe("p1");
    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0]!.url).toBe("https://raccoons-builds.fly.dev/api/projects");
    expect((fetchCalls[0]!.init?.headers as Record<string, string>)["X-API-Key"]).toBe("rk_test");
  });

  test("listProjects with query appends ?q=", async () => {
    saveApiKey("rk_test");
    stubFetch(200, { data: [] });
    await listProjects("sand");
    expect(fetchCalls[0]!.url).toBe("https://raccoons-builds.fly.dev/api/projects?q=sand");
  });

  test("triggerBuild sends POST with body", async () => {
    saveApiKey("rk_test");
    stubFetch(200, { data: { id: "b1", status: "queued" } });
    const build = await triggerBuild("p1", { branch: "main", platform: "android" });
    expect(build.id).toBe("b1");
    expect(fetchCalls[0]!.init?.method).toBe("POST");
    expect(JSON.parse(fetchCalls[0]!.init?.body as string)).toEqual({ branch: "main", platform: "android" });
  });

  test("cancelBuild sends POST", async () => {
    saveApiKey("rk_test");
    stubFetch(200, { ok: true });
    await cancelBuild("p1", "b1");
    expect(fetchCalls[0]!.url).toBe("https://raccoons-builds.fly.dev/api/projects/p1/builds/b1/cancel");
  });

  test("HTTP error throws with server message", async () => {
    saveApiKey("rk_test");
    stubFetch(404, { error: "Not found" });
    await expect(listBuilds("p1")).rejects.toThrow("Not found");
  });

  test("verifyApiKey returns true on success", async () => {
    stubFetch(200, {});
    expect(await verifyApiKey("rk_test")).toBe(true);
  });

  test("verifyApiKey returns false on failure", async () => {
    stubFetch(401, {});
    expect(await verifyApiKey("rk_bad")).toBe(false);
  });
});
