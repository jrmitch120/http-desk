// The command registry: which command a key press is the shortcut of on each
// OS, and when a command can run (ADR-0005, #15/#74).
import { afterEach, describe, expect, it } from "vitest";
import { canRun, commandForKey } from "./commands";
import { trackModal } from "./modal.svelte";
import { forceOS, type KeyPress, type OS } from "./platform";

/** A keydown as the browser reports it: no modifiers unless given. */
function press(key: string, mods: Partial<KeyPress> = {}): KeyPress {
  const code = /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : key;
  return { key, code, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods };
}

/** The id of the command `e` runs on `os`, if any. */
function on(os: OS, e: KeyPress): string | undefined {
  forceOS(os);
  return commandForKey(e)?.id;
}

afterEach(() => forceOS(null));

describe("commandForKey", () => {
  it("finds a command by its shortcut, with ⌘ on macOS and Ctrl elsewhere", () => {
    expect(on("mac", press("s", { metaKey: true }))).toBe("save");
    expect(on("mac", press("S", { metaKey: true, shiftKey: true }))).toBe("save-all");
    expect(on("mac", press("w", { metaKey: true }))).toBe("close-tab");
    expect(on("mac", press("W", { metaKey: true, shiftKey: true }))).toBe("close-window");
    expect(on("mac", press("Enter", { metaKey: true }))).toBe("send");
    expect(on("windows", press("s", { ctrlKey: true }))).toBe("save");
    expect(on("linux", press(",", { ctrlKey: true }))).toBe("settings");
  });

  it("toggles the Terminal panel with Ctrl+` on every OS, macOS included", () => {
    const backquote = (mods: Partial<KeyPress>) => press("`", { code: "Backquote", ...mods });
    expect(on("mac", backquote({ ctrlKey: true }))).toBe("toggle-terminal");
    expect(on("windows", backquote({ ctrlKey: true }))).toBe("toggle-terminal");
    expect(on("linux", backquote({ ctrlKey: true }))).toBe("toggle-terminal");
    expect(on("mac", backquote({ metaKey: true }))).toBeUndefined();
  });

  it("starts a new Terminal with Ctrl+Shift+` on every OS, whatever character Shift makes of the key", () => {
    // A US keyboard reports "~" with Shift held; the key is still the backquote key.
    const tilde = (mods: Partial<KeyPress>) => press("~", { code: "Backquote", shiftKey: true, ...mods });
    expect(on("mac", tilde({ ctrlKey: true }))).toBe("new-terminal");
    expect(on("windows", tilde({ ctrlKey: true }))).toBe("new-terminal");
    expect(on("linux", tilde({ ctrlKey: true }))).toBe("new-terminal");
    expect(on("mac", tilde({ metaKey: true }))).toBeUndefined();
    expect(on("mac", tilde({ ctrlKey: true, altKey: true }))).toBeUndefined();
  });

  it("leaves ⌘K to Search Requests while no Terminal has focus (Clear Terminal's key is its own only in a Terminal)", () => {
    expect(on("mac", press("k", { metaKey: true }))).toBe("search");
    expect(on("windows", press("k", { ctrlKey: true }))).toBe("search");
    expect(on("linux", press("k", { ctrlKey: true }))).toBe("search");
  });

  it("leaves the other OS's modifier alone: Ctrl+S on macOS, the Windows key elsewhere", () => {
    expect(on("mac", press("s", { ctrlKey: true }))).toBeUndefined();
    expect(on("mac", press("t", { ctrlKey: true }))).toBeUndefined();
    expect(on("windows", press("s", { metaKey: true }))).toBeUndefined();
    expect(on("linux", press("s", { metaKey: true }))).toBeUndefined();
  });

  it("tells shortcuts apart by Alt and Shift", () => {
    expect(on("mac", press("e", { metaKey: true }))).toBe("manage-environments");
    expect(on("mac", press("´", { code: "KeyE", metaKey: true, altKey: true }))).toBe("choose-environment");
    expect(on("windows", press("e", { ctrlKey: true, altKey: true }))).toBe("choose-environment");
    expect(on("mac", press("s"))).toBeUndefined();
  });

  it("toggles a request's .http source with ⌥⌘U on macOS and Ctrl+Alt+U elsewhere, like a browser's View Source", () => {
    expect(on("mac", press("¨", { code: "KeyU", metaKey: true, altKey: true }))).toBe("show-source");
    expect(on("windows", press("u", { ctrlKey: true, altKey: true }))).toBe("show-source");
    expect(on("linux", press("u", { ctrlKey: true, altKey: true }))).toBe("show-source");
    // ⌘U is the source editor's own (CodeMirror's undo selection).
    expect(on("mac", press("u", { metaKey: true }))).toBeUndefined();
  });

  it("toggles the Response position with ⌥⌘R on macOS and Ctrl+Alt+R elsewhere, not Ctrl+Alt+L (the GNOME screen lock)", () => {
    expect(on("mac", press("®", { code: "KeyR", metaKey: true, altKey: true }))).toBe("toggle-response-position");
    expect(on("windows", press("r", { ctrlKey: true, altKey: true }))).toBe("toggle-response-position");
    expect(on("linux", press("r", { ctrlKey: true, altKey: true }))).toBe("toggle-response-position");
    expect(on("linux", press("l", { ctrlKey: true, altKey: true }))).toBeUndefined();
  });

  it("toggles the sidebar with ⌘B on macOS and Ctrl+B elsewhere", () => {
    expect(on("mac", press("b", { metaKey: true }))).toBe("toggle-sidebar");
    expect(on("windows", press("b", { ctrlKey: true }))).toBe("toggle-sidebar");
    expect(on("linux", press("b", { ctrlKey: true }))).toBe("toggle-sidebar");
    expect(on("mac", press("b", { ctrlKey: true }))).toBeUndefined();
  });

  it("focuses the Explorer with ⇧⌘E and History with ⇧⌘H, Ctrl+Shift elsewhere, apart from ⌘E and ⌥⌘E", () => {
    expect(on("mac", press("E", { metaKey: true, shiftKey: true }))).toBe("focus-explorer");
    expect(on("mac", press("H", { metaKey: true, shiftKey: true }))).toBe("focus-history");
    expect(on("windows", press("E", { ctrlKey: true, shiftKey: true }))).toBe("focus-explorer");
    expect(on("linux", press("H", { ctrlKey: true, shiftKey: true }))).toBe("focus-history");
    expect(on("mac", press("e", { metaKey: true }))).toBe("manage-environments");
    expect(on("mac", press("´", { code: "KeyE", metaKey: true, altKey: true }))).toBe("choose-environment");
    expect(on("mac", press("h", { metaKey: true }))).toBeUndefined();
  });

  it("shows the Session panel with ⌘J on macOS and Ctrl+J elsewhere", () => {
    expect(on("mac", press("j", { metaKey: true }))).toBe("toggle-session");
    expect(on("windows", press("j", { ctrlKey: true }))).toBe("toggle-session");
    expect(on("mac", press("j", { ctrlKey: true }))).toBeUndefined();
  });

  it("zooms with ⌘= / ⌘- / ⌘0 on macOS and Ctrl elsewhere", () => {
    expect(on("mac", press("=", { metaKey: true }))).toBe("zoom-in");
    expect(on("mac", press("-", { metaKey: true }))).toBe("zoom-out");
    expect(on("mac", press("0", { metaKey: true }))).toBe("zoom-reset");
    expect(on("windows", press("=", { ctrlKey: true }))).toBe("zoom-in");
    expect(on("windows", press("-", { ctrlKey: true }))).toBe("zoom-out");
    expect(on("linux", press("0", { ctrlKey: true }))).toBe("zoom-reset");
    expect(on("mac", press("0", { ctrlKey: true }))).toBeUndefined();
  });

  it("zooms in from Mod++ too, with or without Shift (⌘+ is ⇧= on a US keyboard; the keypad's +)", () => {
    for (const os of ["mac", "windows"] as const) {
      const mod = os === "mac" ? { metaKey: true } : { ctrlKey: true };
      expect(on(os, press("+", mod))).toBe("zoom-in");
      expect(on(os, press("+", { ...mod, shiftKey: true }))).toBe("zoom-in");
      expect(on(os, press("=", { ...mod, shiftKey: true }))).toBe("zoom-in");
    }
  });

  it("runs a command from its unshown aliases too", () => {
    expect(on("mac", press("p", { metaKey: true }))).toBe("search");
    expect(on("mac", press("k", { metaKey: true }))).toBe("search");
  });

  it("takes a command's keys only on the OSes it names: Ctrl+Q quits on Linux only", () => {
    expect(on("linux", press("q", { ctrlKey: true }))).toBe("quit");
    expect(on("windows", press("q", { ctrlKey: true }))).toBeUndefined();
    expect(on("mac", press("q", { metaKey: true }))).toBeUndefined();
  });

  it("finds nothing for the Edit items, whose keys stay the text field's (Ctrl+Z is Undo only in the Explorer)", () => {
    expect(on("linux", press("c", { ctrlKey: true }))).toBeUndefined();
    expect(on("linux", press("v", { ctrlKey: true }))).toBeUndefined();
    expect(on("linux", press("z", { ctrlKey: true }))).toBeUndefined();
  });
});

describe("canRun", () => {
  it("is a command's own rule while no modal is open", () => {
    expect(canRun("settings")).toBe(true);
    expect(canRun("about")).toBe(true);
    // No workspace and no tab in a fresh store.
    expect(canRun("new-request")).toBe(false);
    expect(canRun("close-tab")).toBe(false);
    expect(canRun("send")).toBe(false);
  });

  it("is false for app commands while a modal or dialog is open, except those that run under one", () => {
    const closed = trackModal();
    try {
      expect(canRun("settings")).toBe(false);
      expect(canRun("about")).toBe(false);
      expect(canRun("quit")).toBe(true);
    } finally {
      closed();
    }
    expect(canRun("settings")).toBe(true);
  });
});
