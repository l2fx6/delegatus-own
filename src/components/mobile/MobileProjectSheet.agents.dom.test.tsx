import { afterEach, beforeEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

import { setLocale, translate } from "@/lib/i18n";
import type { FileEntry } from "@/lib/types";
import { installActEnv } from "@/test-helpers/actEnv";
import { submitForm, typeInto } from "@/test-helpers/domForm";
import type { FixtureSeed } from "../agents/agentsEvidence.fixture";

/*
 * The phone's switcher with agents (docs/design/agents-entity.md §9.3): a
 * Projects | Agents switch, the Agents rows, the Archived fold, creating an
 * agent by name, and the row's actions in the list's place.
 */

const dom = new Window({ url: "http://localhost/", width: 390, height: 844 });
installActEnv();
const matchMediaStub = (query: string) => ({
  matches: query.includes("max-width") || query.includes("reduce"), media: String(query), onchange: null,
  addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
  dispatchEvent() { return false; },
});
(dom as unknown as { matchMedia: typeof matchMediaStub }).matchMedia = matchMediaStub;
Object.assign(globalThis, {
  window: dom, document: dom.document, navigator: dom.navigator, Node: dom.Node, HTMLElement: dom.HTMLElement,
  HTMLInputElement: dom.HTMLInputElement, Event: dom.Event, MouseEvent: dom.MouseEvent, PointerEvent: dom.Event, KeyboardEvent: dom.KeyboardEvent,
  sessionStorage: dom.sessionStorage, localStorage: dom.localStorage, matchMedia: matchMediaStub,
  requestAnimationFrame: (cb: (t: number) => void) => setTimeout(() => cb(0), 0) as unknown as number,
  cancelAnimationFrame: (id: number) => clearTimeout(id),
});

const { MobileProjectSheet } = await import("./MobileProjectSheet");
const { agentsFixture, fixtureFetch, WORKED_SEEDS } = await import("../agents/agentsEvidence.fixture");
const { resetAgentsClientForTests } = await import("../agents/agentsClient");

const realFetch = globalThis.fetch;
let fixture: ReturnType<typeof agentsFixture>;
let root: Root | null = null;
beforeEach(() => { resetAgentsClientForTests(); dom.localStorage.clear(); dom.localStorage.setItem("llv:project-menu-hint:v1", "seen"); });
afterEach(async () => {
  if (root) await act(async () => { root?.unmount(); });
  root = null;
  globalThis.fetch = realFetch;
  dom.document.body.replaceChildren();
  setLocale("en");
});

const t = (key: string, values?: Record<string, string | number>) => translate("en", key as never, values);
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const click = async (element: Element | null) => {
  expect(element).not.toBeNull();
  await act(async () => { element!.dispatchEvent(new dom.MouseEvent("click", { bubbles: true }) as unknown as Event); });
  await settle();
};
const base = {
  root: "claude-projects", engine: "claude", kind: "session", fmt: "claude", parent: null, mtime: 1_000, size: 1,
  proc: null, pid: null, model: null, waitingInput: null, activity: "idle", pendingQuestion: null,
} as unknown as FileEntry;
const projectFiles = ["shop-app", "voice-lab"].map((project, index) => ({ ...base, project, path: `/sessions/${project}.jsonl`, name: `${project}.jsonl`, title: project, mtime: 1_000 - index })) as FileEntry[];

async function renderSheet(options: { seeds?: FixtureSeed[]; selected?: string; onSelect?: (key: string) => void; crowned?: string[]; files?: FileEntry[] } = {}): Promise<HTMLElement> {
  fixture = agentsFixture({ seeds: options.seeds ?? WORKED_SEEDS });
  globalThis.fetch = fixtureFetch(fixture);
  const host = dom.document.createElement("div");
  dom.document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host as unknown as Element);
    root.render(
      <MobileProjectSheet
        files={options.files ?? projectFiles} projectCatalog={[]} pipelines={[]} workflows={[]} archivedProjects={new Set()}
        crownedProjects={new Set(options.crowned ?? [])} selected={options.selected ?? "shop-app"} now={2_000} loaded
        onSelect={options.onSelect ?? (() => {})} onClose={() => {}} onToggleCrown={() => {}}
      />,
    );
  });
  await settle();
  return dom.document.body as unknown as HTMLElement;
}
const idOf = (name: string) => fixture.agents().find((agent) => agent.definition.name === name)!.id;
const agentRows = (host: HTMLElement) => [...host.querySelectorAll("[data-mobile2-agent]")].map((row) => row.getAttribute("data-mobile2-agent"));

test("the switch counts both sides, opens on Projects, and Agents lists only agents", async () => {
  const host = await renderSheet();
  const radios = [...host.querySelectorAll("[data-mobile2-agents-switch] [role=radio]")];
  expect(radios.map((radio) => radio.textContent)).toEqual([t("mobile2.agents.switchProjects", { count: 2 }), t("mobile2.agents.switchAgents", { count: 3 })]);
  expect(radios[0]!.getAttribute("aria-checked")).toBe("true");
  expect(host.querySelector("[data-mobile2-project='shop-app']")).not.toBeNull();
  expect(host.querySelector("[data-mobile2-agent]")).toBeNull();
  await click(radios[1]!);
  expect(radios[1]!.getAttribute("aria-checked")).toBe("true");
  expect(host.querySelector("[data-mobile2-project]")).toBeNull();
  expect(agentRows(host)).toHaveLength(3);
  expect(host.querySelector("[data-mobile2-agent-name]")?.textContent).toBeTruthy();
  expect(host.querySelector("[data-mobile2-agents-archive]")?.getAttribute("data-mobile2-agents-archive")).toBe("closed");
});

test("an agent selection opens the sheet on the Agents side with the current row checked", async () => {
  fixture = agentsFixture({ seeds: WORKED_SEEDS });
  const id = fixture.agents()[0]!.id;
  const host = await renderSheet({ seeds: WORKED_SEEDS, selected: id });
  expect(host.querySelector("[data-mobile2-side=agents]")?.getAttribute("aria-checked")).toBe("true");
  expect(host.querySelector(`[data-mobile2-agent="${id}"]`)?.getAttribute("aria-current")).toBe("true");
});

test("an agent's chat counts under the agent, never as a project row", async () => {
  fixture = agentsFixture({ seeds: WORKED_SEEDS });
  const id = fixture.agents()[0]!.id;
  const host = await renderSheet({ seeds: WORKED_SEEDS, files: [...projectFiles, { ...base, project: id, path: "/sessions/a.jsonl", name: "a.jsonl", title: "chat", mtime: 1_900 } as FileEntry] });
  expect([...host.querySelectorAll("[data-mobile2-project]")].map((row) => row.getAttribute("data-mobile2-project")).sort()).toEqual(["__overview__", "shop-app", "voice-lab"]);
});

test("an agent whose chat needs the operator draws the project rows' warning icon and count, not a glyph", async () => {
  fixture = agentsFixture({ seeds: WORKED_SEEDS });
  const id = fixture.agents()[0]!.id;
  const asking = {
    ...base, project: id, path: "/sessions/asking.jsonl", name: "asking.jsonl", title: "chat", mtime: 1_900,
    pendingQuestion: { kind: "question", toolUseId: "tu-1", transcriptPath: "/sessions/asking.jsonl", pid: 1, paneTarget: null, askedAt: "1970-01-01T00:30:00Z" },
  } as unknown as FileEntry;
  const host = await renderSheet({ seeds: WORKED_SEEDS, selected: id, files: [...projectFiles, asking] });
  const badge = host.querySelector(`[data-mobile2-agent="${id}"] svg.lucide-triangle-alert`)?.parentElement;
  expect(badge).not.toBeNull();
  expect(badge!.textContent?.trim()).toBe("1");
  expect(host.querySelector(`[data-mobile2-agent="${id}"]`)!.textContent).not.toContain("⏸");
});

test("the Archived agents fold opens to the archived rows", async () => {
  const host = await renderSheet();
  await click(host.querySelector("[data-mobile2-side=agents]"));
  expect(host.querySelector(`[data-mobile2-agent="${idOf("Retired Helper")}"]`)).toBeNull();
  await click(host.querySelector("[data-mobile2-agents-archive]"));
  expect(host.querySelector(`[data-mobile2-agent="${idOf("Retired Helper")}"]`)?.getAttribute("data-mobile2-quiet")).toBe("1");
});

test("an empty Agents side says so and offers Create agent; creating selects the new agent", async () => {
  const selected: string[] = [];
  const host = await renderSheet({ seeds: [], onSelect: (key) => selected.push(key) });
  await click(host.querySelector("[data-mobile2-side=agents]"));
  expect(host.querySelector("[data-mobile2-agents-empty]")?.textContent).toBe(t("mobile2.agents.empty"));
  await click(host.querySelector("[data-mobile2-agent-create]"));
  await act(async () => { typeInto(dom, host.querySelector("[data-agent-create-input]"), "Game Designer"); });
  await act(async () => { submitForm(dom, host.querySelector("[data-agent-create-form]")); });
  await settle();
  expect(fixture.requests.filter((request) => request.method === "POST" && request.url === "/api/agents")).toHaveLength(1);
  expect(selected).toEqual([idOf("Game Designer")]);
});

test("a taken name stays in the form with its error", async () => {
  const host = await renderSheet();
  await click(host.querySelector("[data-mobile2-side=agents]"));
  await click(host.querySelector("[data-mobile2-agent-create]"));
  await act(async () => { typeInto(dom, host.querySelector("[data-agent-create-input]"), "Copy Editor"); });
  await act(async () => { submitForm(dom, host.querySelector("[data-agent-create-form]")); });
  await settle();
  expect(host.querySelector("[data-agent-create-error]")?.textContent).toBe(t("agent.error.nameTaken"));
});

test("a long press shows the row's actions in the list's place, and Archive posts the revision it read", async () => {
  const host = await renderSheet();
  await click(host.querySelector("[data-mobile2-side=agents]"));
  const id = idOf("Market Analyst");
  const revision = fixture.agents().find((agent) => agent.id === id)!.revision;
  await act(async () => { host.querySelector(`[data-mobile2-longpress='${id}']`)!.dispatchEvent(new dom.MouseEvent("contextmenu", { bubbles: true, cancelable: true }) as unknown as Event); });
  expect([...host.querySelectorAll("[data-mobile2-agent-action]")].map((row) => row.getAttribute("data-mobile2-agent-action"))).toEqual(["crown", "duplicate", "archive"]);
  expect(host.querySelector("[data-mobile2-agents-switch]")).toBeNull();
  await click(host.querySelector("[data-mobile2-agent-action=archive]"));
  const sent = fixture.requests.find((request) => request.url.endsWith("/archive"))!;
  expect(sent.body).toEqual({ expectedRevision: revision });
  expect(host.querySelector("[data-mobile2-agent-action]")).toBeNull();
});

test("an archived agent's actions are Restore and Delete permanently; Delete opens the typed-name dialog", async () => {
  const host = await renderSheet();
  await click(host.querySelector("[data-mobile2-side=agents]"));
  await click(host.querySelector("[data-mobile2-agents-archive]"));
  const id = idOf("Retired Helper");
  await act(async () => { host.querySelector(`[data-mobile2-longpress='${id}']`)!.dispatchEvent(new dom.MouseEvent("contextmenu", { bubbles: true, cancelable: true }) as unknown as Event); });
  expect([...host.querySelectorAll("[data-mobile2-agent-action]")].map((row) => row.getAttribute("data-mobile2-agent-action"))).toEqual(["restore", "delete"]);
  await click(host.querySelector("[data-mobile2-agent-action=delete]"));
  expect((dom.document.querySelector("[data-agent-delete-confirm]") as unknown as HTMLButtonElement).disabled).toBe(true);
});

test("a 403 from the agents list leaves the sheet without the switch", async () => {
  globalThis.fetch = (async (url: unknown) => (String(url).startsWith("/api/agents") ? { ok: false, status: 403, json: async () => ({}) } : { ok: false, status: 503, json: async () => ({}) })) as unknown as typeof fetch;
  const host = dom.document.createElement("div");
  dom.document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host as unknown as Element);
    root.render(<MobileProjectSheet files={projectFiles} projectCatalog={[]} pipelines={[]} workflows={[]} archivedProjects={new Set()} selected="shop-app" now={2_000} loaded onSelect={() => {}} onClose={() => {}} />);
  });
  await settle();
  expect(dom.document.querySelector("[data-mobile2-agents-switch]")).toBeNull();
  expect(dom.document.querySelector("[data-mobile2-project='shop-app']")).not.toBeNull();
});
