import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { statePath } from "@/lib/configDir";

/*
 * The BuildStation API key lives in one file under the Viewer's state
 * directory (`statePath`, so `LLV_STATE_DIR` and the sandboxes apply), mode
 * 0600 in a 0700 directory. Only the server process reads it; no route hands
 * its value to a browser, a log line or an error message.
 */

/** Printable ASCII with no space, so the value is safe as a header and as one line. */
const KEY_SHAPE = /^[\x21-\x7e]{1,512}$/;

export function validKey(value: string): boolean {
  return KEY_SHAPE.test(value);
}

function keyFile(): string {
  return statePath("buildstation", "api-key");
}

/** The saved key, or null when none is saved or the file does not hold a valid one. */
export function readStoredKey(): string | null {
  try {
    const value = fs.readFileSync(keyFile(), "utf8").trim();
    return validKey(value) ? value : null;
  } catch {
    return null;
  }
}

/** Replaces the saved key atomically: a reader sees the old key or the new one, never half of one. */
export function writeStoredKey(value: string): void {
  if (!validKey(value)) throw new Error("invalid_key");
  const file = keyFile();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, `${value}\n`, { flag: "wx", mode: 0o600 });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

export function clearStoredKey(): void {
  fs.rmSync(keyFile(), { force: true });
}
