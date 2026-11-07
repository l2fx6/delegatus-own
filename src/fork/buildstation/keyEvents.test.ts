import { afterEach, beforeEach, describe, expect, test } from "bun:test";

const store = new Map<string, string>();
const original = { window: Object.getOwnPropertyDescriptor(globalThis, "window"), localStorage: Object.getOwnPropertyDescriptor(globalThis, "localStorage"), fetch: globalThis.fetch };

function restore(name: "window" | "localStorage") {
  const descriptor = original[name];
  if (descriptor) Object.defineProperty(globalThis, name, descriptor);
  else delete (globalThis as Record<string, unknown>)[name];
}

let serverKey = false;
let windowTarget: EventTarget;

beforeEach(() => {
  store.clear();
  serverKey = false;
  windowTarget = new EventTarget();
  Object.defineProperty(globalThis, "window", { value: windowTarget, configurable: true, writable: true });
  Object.defineProperty(globalThis, "localStorage", {
    value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) },
    configurable: true,
  });
  globalThis.fetch = ((url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (method === "PUT") { serverKey = true; return Promise.resolve(Response.json({ state: "valid", configured: true })); }
    if (method === "DELETE") { serverKey = false; return Promise.resolve(Response.json({ configured: false })); }
    return Promise.resolve(Response.json({ configured: serverKey }));
  }) as unknown as typeof fetch;
});

afterEach(() => {
  restore("window");
  restore("localStorage");
  globalThis.fetch = original.fetch;
});

const { clearApiKey, keyConfigured, keyGeneration, onApiKeyChange, saveApiKey, API_KEY_EVENT } = await import("./client");
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 5));
const storageEvent = (key: string | null) => windowTarget.dispatchEvent(Object.assign(new Event("storage"), { key }));

describe("API key change notification", () => {
  test("saving and clearing the key tell the listener, each with a new generation", async () => {
    let heard = 0;
    const off = onApiKeyChange(() => { heard++; });
    const start = keyGeneration();
    await saveApiKey("rk_a");
    expect(keyGeneration()).toBe(start + 1);
    await saveApiKey("rk_b");
    expect(heard).toBe(2);
    expect(keyGeneration()).toBe(start + 2);
    await clearApiKey();
    expect(heard).toBe(3);
    expect(keyConfigured()).toBe(false);
    off();
    await saveApiKey("rk_c");
    expect(heard).toBe(3);
  });

  test("a rejected check changes nothing and tells no one", async () => {
    globalThis.fetch = (() => Promise.resolve(Response.json({ state: "rejected", configured: false }))) as unknown as typeof fetch;
    let heard = 0;
    const off = onApiKeyChange(() => { heard++; });
    expect(await saveApiKey("rk_a")).toBe("rejected");
    expect(heard).toBe(0);
    off();
  });

  test("another tab's change asks the server and then tells the listener; unrelated storage does not", async () => {
    let heard = 0;
    const off = onApiKeyChange(() => { heard++; });
    storageEvent("unrelated");
    await settle();
    expect(heard).toBe(0);
    serverKey = true;
    storageEvent("fork-buildstation-key-revision");
    await settle();
    expect(heard).toBe(1);
    expect(keyConfigured()).toBe(true);
    // The same key replaced elsewhere is still a change.
    storageEvent(null);
    await settle();
    expect(heard).toBe(2);
    // After this tab saves, it has written the revision other tabs listen for, and no key.
    await saveApiKey("rk_d");
    expect([...store.keys()]).toEqual(["fork-buildstation-key-revision"]);
    expect([...store.values()].join("")).not.toContain("rk_d");
    off();
  });

  test("two subscribers hearing one storage event cause one announcement each", async () => {
    let first = 0;
    let second = 0;
    const offFirst = onApiKeyChange(() => { first++; });
    const offSecond = onApiKeyChange(() => { second++; });
    serverKey = true;
    storageEvent("fork-buildstation-key-revision");
    await settle();
    expect([first, second]).toEqual([1, 1]);
    offFirst();
    offSecond();
  });

  test("the event name is the one the listener hears", () => {
    let heard = 0;
    const off = onApiKeyChange(() => { heard++; });
    windowTarget.dispatchEvent(new Event(API_KEY_EVENT));
    expect(heard).toBe(1);
    off();
  });

  test("without a window nothing is listened to and nothing throws", async () => {
    delete (globalThis as Record<string, unknown>).window;
    const off = onApiKeyChange(() => { throw new Error("must not fire"); });
    await saveApiKey("rk_c");
    expect(() => off()).not.toThrow();
  });
});
