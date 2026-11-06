export const FIELD =
  "input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='textbox'], [role='combobox'], [role='searchbox'], [role='spinbutton'], [role='slider']";
/* The bar's filter menu lists the global key F as its own row, so it never silences it. */
const MENU = "[role='menu']:not([data-bar-filter-menu])";
/* Popovers that hold buttons but carry no role of their own: the rail's ⋯ menu, the access QR and the token member filter. */
const PLAIN_POPOVER = "[data-rail-menu-panel], [data-qr-popover], [data-token-member-menu]";
export const HOLDS_KEYS = `[role='dialog'], [role='alertdialog'], ${MENU}, [role='listbox'], dialog, ${PLAIN_POPOVER}`;
/* Like useColumnDwell.ts: something open anywhere, portalled menus included. */
export const OPEN_OVERLAY = `dialog[open], [aria-modal="true"], ${MENU}, [role="listbox"], [data-runtime-popover], ${PLAIN_POPOVER}`;

const TEXT_INPUT_TYPES = new Set(["", "text", "search", "url", "email", "tel", "password"]);

function closest(target: EventTarget | null, selector: string): boolean {
  const el = target as Element | null;
  return typeof el?.closest === "function" && el.closest(selector) !== null;
}

/**
 * Must a single-key shortcut stay silent for this event? A focused BUTTON does
 * not block it: Space and Enter belong to the button, the letters do not.
 */
export function singleKeyBlocked(e: KeyboardEvent): boolean {
  if (e.defaultPrevented) return true;
  if (e.isComposing || e.keyCode === 229) return true;
  if (e.altKey || e.ctrlKey || e.metaKey) return true;
  const target = e.target;
  if (closest(target, FIELD)) return true;
  if ((target as HTMLElement | null)?.isContentEditable) return true;
  if (closest(target, HOLDS_KEYS)) return true;
  return typeof document !== "undefined" && document.querySelector(OPEN_OVERLAY) !== null;
}

/** Is this a text field with something typed in it (where the platform's own caret keys apply)? */
export function holdsText(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName;
  if (tag === "TEXTAREA") return ((el as HTMLTextAreaElement).value ?? "").length > 0;
  if (tag === "INPUT") {
    const input = el as HTMLInputElement;
    return TEXT_INPUT_TYPES.has(input.type ?? "") && (input.value ?? "").length > 0;
  }
  if ((el as HTMLElement).isContentEditable) return (el.textContent ?? "").length > 0;
  return false;
}
