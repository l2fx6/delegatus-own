export type KeyName =
  | "a" | "b" | "c" | "d" | "e" | "f" | "g" | "h" | "i" | "j" | "k" | "l" | "m"
  | "n" | "o" | "p" | "q" | "r" | "s" | "t" | "u" | "v" | "w" | "x" | "y" | "z"
  | "/" | "?" | "[" | "]";

type KeyLike = Pick<KeyboardEvent, "key" | "code" | "shiftKey" | "altKey" | "ctrlKey" | "metaKey">;

const PUNCT: Record<"/" | "?" | "[" | "]", { code: string; shift: boolean }> = {
  "/": { code: "Slash", shift: false },
  "?": { code: "Slash", shift: true },
  "[": { code: "BracketLeft", shift: false },
  "]": { code: "BracketRight", shift: false },
};

const LATIN_LETTER = /^[a-z]$/i;

/** A bare key: no Alt/Ctrl/Meta. A Latin `key` decides alone; any other layout falls back to the physical `code`. */
export function isKey(e: KeyLike, name: KeyName): boolean {
  if (e.altKey || e.ctrlKey || e.metaKey) return false;
  if (LATIN_LETTER.test(name)) {
    if (e.key.toLowerCase() === name) return true;
    if (LATIN_LETTER.test(e.key)) return false;
    return e.code === `Key${name.toUpperCase()}`;
  }
  if (e.key === name) return true;
  if (LATIN_LETTER.test(e.key)) return false;
  const spec = PUNCT[name as "/" | "?" | "[" | "]"];
  return e.code === spec.code && e.shiftKey === spec.shift;
}

/** Cmd+Enter or Ctrl+Enter, the send chord of every composer and form. */
export function isModEnter(e: KeyLike & Pick<KeyboardEvent, "isComposing">): boolean {
  return e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && !e.isComposing;
}

export function modSymbol(): "⌘" | "Ctrl" {
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";
}
