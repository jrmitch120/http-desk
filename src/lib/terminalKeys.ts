// Who gets a key pressed while a Terminal has focus (ADR-0005's amendment): the
// Terminal, for the program running in it (Claude Code needs Ctrl+C, Esc,
// Shift+Tab, Ctrl+R, the arrows), or the app's command registry. Both the
// emulator's key handler and the page's (`Terminals.handleKey`,
// src/lib/terminals.svelte.ts) ask here, so they can't disagree.
import { matchesShortcut, type KeyPress, type OS } from "./platform";

export type KeyRoute = "terminal" | "app";

/**
 * Where a key pressed in a focused Terminal goes on `os`.
 * - Esc: always the Terminal.
 * - Ctrl+` and Ctrl+Shift+`: always the app (the Terminal panel's own keys).
 * - macOS: ⌘ combinations are the app's, everything else the Terminal's, every Ctrl key included.
 * - Windows and Linux: Ctrl+Shift combinations are the app's, everything else
 *   the Terminal's, plain Ctrl keys included (Ctrl+C, Ctrl+W, Ctrl+S).
 */
export function terminalKeyRoute(e: KeyPress, os: OS): KeyRoute {
  if (e.key === "Escape") return "terminal";
  if (matchesShortcut(e, { ctrl: true, key: "`" }, os) || matchesShortcut(e, { ctrl: true, shift: true, key: "`" }, os)) return "app";
  if (os === "mac") return e.metaKey ? "app" : "terminal";
  // Not with Alt: Ctrl+Alt is AltGr, which types a character.
  return e.ctrlKey && e.shiftKey && !e.altKey ? "app" : "terminal";
}

export type TerminalEdit = "copy" | "paste" | "select-all";

/**
 * The Terminal's own action for one of the app's keys, if it has one: ⌘C, ⌘V and
 * ⌘A on macOS; Ctrl+Shift+C and Ctrl+Shift+V on Windows and Linux, where Ctrl+C
 * and Ctrl+V are the shell's.
 */
export function terminalEditKey(e: KeyPress, os: OS): TerminalEdit | null {
  const keys: [string, TerminalEdit][] = os === "mac" ? [["c", "copy"], ["v", "paste"], ["a", "select-all"]] : [["c", "copy"], ["v", "paste"]];
  return keys.find(([key]) => matchesShortcut(e, { mod: true, shift: os !== "mac", key }, os))?.[1] ?? null;
}
