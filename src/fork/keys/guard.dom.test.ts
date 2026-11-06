import { afterAll, afterEach, expect, test } from "bun:test";
import { Window } from "happy-dom";

const dom = new Window({ url: "http://localhost/" });
const SAVED = { document: globalThis.document, HTMLElement: globalThis.HTMLElement, HTMLInputElement: globalThis.HTMLInputElement, HTMLTextAreaElement: globalThis.HTMLTextAreaElement, Element: globalThis.Element };
Object.assign(globalThis, {
  document: dom.document, HTMLElement: dom.HTMLElement, HTMLInputElement: dom.HTMLInputElement, HTMLTextAreaElement: dom.HTMLTextAreaElement, Element: dom.Element,
});
afterAll(() => { Object.assign(globalThis, SAVED); });

const { holdsText, singleKeyBlocked } = await import("./guard");

const body = dom.document.body as unknown as HTMLElement;
afterEach(() => { body.replaceChildren(); });

function put(html: string): HTMLElement {
  body.innerHTML = html;
  return body.firstElementChild as unknown as HTMLElement;
}
function press(target: EventTarget, init: ConstructorParameters<typeof dom.KeyboardEvent>[1] = { key: "n" }): KeyboardEvent {
  let seen!: KeyboardEvent;
  target.addEventListener("keydown", (event) => { seen = event as KeyboardEvent; }, { once: true });
  target.dispatchEvent(new dom.KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }) as unknown as Event);
  return seen;
}
const blocked = (target: Element, init?: ConstructorParameters<typeof dom.KeyboardEvent>[1]) => singleKeyBlocked(press(target, init));

test("a focused button does not silence a single key", () => {
  const button = put("<button>go</button>");
  expect(blocked(button)).toBe(false);
  expect(blocked(button, { key: "N", shiftKey: true })).toBe(false);
  expect(blocked(button, { key: "?", shiftKey: true })).toBe(false);
  expect(blocked(body)).toBe(false);
});

test("text fields, selects and editable regions silence it", () => {
  for (const html of [
    "<input />", "<textarea></textarea>", "<select><option>a</option></select>",
    "<div contenteditable='true'>x</div>", "<div contenteditable>x</div>", "<div role='combobox'>x</div>", "<div role='textbox'>x</div>",
  ]) expect(blocked(put(html))).toBe(true);
  expect(blocked(put("<div contenteditable='false'>x</div>"))).toBe(false);
});

test("a dialog, a menu or a list box that holds the target silences it", () => {
  for (const role of ["dialog", "alertdialog", "menu", "listbox"]) {
    const holder = put(`<div role="${role}"><button>x</button></div>`);
    expect(blocked(holder.firstElementChild as HTMLElement)).toBe(true);
  }
  expect(blocked(put("<dialog><button>x</button></dialog>").firstElementChild as HTMLElement)).toBe(true);
});

test("an open modal or menu elsewhere silences it while the focus is on the page", () => {
  body.innerHTML = "<button id='b'>x</button><div aria-modal='true'></div>";
  expect(blocked(body)).toBe(true);
  body.innerHTML = "<button id='b'>x</button><div role='menu'></div>";
  expect(blocked(body.firstElementChild as HTMLElement)).toBe(true);
});

test("Alt, Ctrl, Meta, a handled event and an IME composition silence it", () => {
  const button = put("<button>go</button>");
  expect(blocked(button, { key: "n", altKey: true })).toBe(true);
  expect(blocked(button, { key: "n", ctrlKey: true })).toBe(true);
  expect(blocked(button, { key: "n", metaKey: true })).toBe(true);
  expect(blocked(button, { key: "n", isComposing: true })).toBe(true);
  button.addEventListener("keydown", (event) => event.preventDefault());
  expect(blocked(button)).toBe(true);
});

test("holdsText is true only for a field with something typed", () => {
  const area = put("<textarea></textarea>") as unknown as HTMLTextAreaElement;
  expect(holdsText(area)).toBe(false);
  area.value = "hello";
  expect(holdsText(area)).toBe(true);
  const input = put("<input type='text' />") as unknown as HTMLInputElement;
  expect(holdsText(input)).toBe(false);
  input.value = "x";
  expect(holdsText(input)).toBe(true);
  const check = put("<input type='checkbox' />") as unknown as HTMLInputElement;
  check.value = "on";
  expect(holdsText(check)).toBe(false);
  expect(holdsText(put("<button>x</button>"))).toBe(false);
  expect(holdsText(null)).toBe(false);
});

test("the bar's filter menu lists F itself, so an open one never silences it", () => {
  body.innerHTML = "<div role='menu' data-bar-filter-menu><button>x</button></div>";
  expect(blocked(body)).toBe(false);
  expect(blocked(body.firstElementChild!.firstElementChild as HTMLElement)).toBe(false);
});

test("popovers without a menu role silence it: the rail menu, the access QR and the token filter", () => {
  for (const marker of ["data-rail-menu-panel", "data-qr-popover", "data-token-member-menu"]) {
    const holder = put(`<div ${marker}=""><button>x</button></div>`);
    expect(blocked(holder.firstElementChild as HTMLElement)).toBe(true);
    body.innerHTML = `<button id='b'>x</button><div ${marker}=""></div>`;
    expect(blocked(body.firstElementChild as HTMLElement)).toBe(true);
  }
});
