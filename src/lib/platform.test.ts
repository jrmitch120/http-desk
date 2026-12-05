import { describe, expect, it } from "vitest";
import { arrangeDialogButtons, detectOS, editorKey, formatShortcut, joinShortcut, keyCaps, matchesShortcut, wording, type KeyPress } from "./platform";

describe("detectOS", () => {
  it("reads the OS from the webview's navigator.platform", () => {
    expect(detectOS("MacIntel")).toBe("mac"); // WKWebView, on Intel and Apple silicon alike
    expect(detectOS("Win32")).toBe("windows"); // WebView2, 64-bit included
    expect(detectOS("Linux x86_64")).toBe("linux"); // WebKitGTK
    expect(detectOS("Linux aarch64")).toBe("linux");
    expect(detectOS("")).toBe("linux");
  });
});

/** A keydown as the browser reports it: no modifiers unless given. */
function press(key: string, mods: Partial<KeyPress> = {}): KeyPress {
  const code = /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : key;
  return { key, code, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods };
}

describe("matchesShortcut on macOS", () => {
  const save = { mod: true, key: "s" };

  it("Mod is ⌘, and Ctrl must not be held", () => {
    expect(matchesShortcut(press("s", { metaKey: true }), save, "mac")).toBe(true);
    expect(matchesShortcut(press("s", { ctrlKey: true }), save, "mac")).toBe(false);
    expect(matchesShortcut(press("s", { metaKey: true, ctrlKey: true }), save, "mac")).toBe(false);
    expect(matchesShortcut(press("s"), save, "mac")).toBe(false);
  });

  it("Shift and Alt must be held exactly when the shortcut asks for them", () => {
    expect(matchesShortcut(press("S", { metaKey: true, shiftKey: true }), save, "mac")).toBe(false);
    expect(matchesShortcut(press("S", { metaKey: true, shiftKey: true }), { ...save, shift: true }, "mac")).toBe(true);
    expect(matchesShortcut(press("s", { metaKey: true }), { ...save, shift: true }, "mac")).toBe(false);
    expect(matchesShortcut(press("w", { metaKey: true, altKey: true }), { mod: true, key: "w" }, "mac")).toBe(false);
  });

  it("matches named keys and characters", () => {
    expect(matchesShortcut(press("Enter", { metaKey: true }), { mod: true, key: "Enter" }, "mac")).toBe(true);
    expect(matchesShortcut(press(",", { metaKey: true, code: "Comma" }), { mod: true, key: "," }, "mac")).toBe(true);
  });

  it("⌥E is a dead key, so ⌘⌥E matches on the physical E key (#78)", () => {
    const pick = { mod: true, alt: true, key: "e" };
    expect(matchesShortcut(press("e", { metaKey: true, altKey: true }), pick, "mac")).toBe(true);
    expect(matchesShortcut(press("Dead", { metaKey: true, altKey: true, code: "KeyE" }), pick, "mac")).toBe(true);
    expect(matchesShortcut(press("´", { metaKey: true, altKey: true, code: "KeyE" }), pick, "mac")).toBe(true);
    expect(matchesShortcut(press("e", { ctrlKey: true, altKey: true }), pick, "mac")).toBe(false);
  });

  it("⌥/ types ÷, so ⌥⌘/ (Keyboard Shortcuts) matches on the physical / key", () => {
    const help = { mod: true, alt: true, key: "/" };
    expect(matchesShortcut(press("÷", { metaKey: true, altKey: true, code: "Slash" }), help, "mac")).toBe(true);
    expect(matchesShortcut(press("/", { metaKey: true, altKey: true, code: "Slash" }), help, "mac")).toBe(true);
    expect(matchesShortcut(press("÷", { metaKey: true, altKey: true, code: "Period" }), help, "mac")).toBe(false);
    expect(matchesShortcut(press("/", { metaKey: true, code: "Slash" }), help, "mac")).toBe(false);
  });
});

describe.each(["windows", "linux"] as const)("matchesShortcut on %s", (os) => {
  const save = { mod: true, key: "s" };

  it("Mod is Ctrl, and the Windows/Super key must not be held", () => {
    expect(matchesShortcut(press("s", { ctrlKey: true }), save, os)).toBe(true);
    expect(matchesShortcut(press("s", { metaKey: true }), save, os)).toBe(false);
    expect(matchesShortcut(press("s", { metaKey: true, ctrlKey: true }), save, os)).toBe(false);
    expect(matchesShortcut(press("t", { metaKey: true }), { mod: true, key: "t" }, os)).toBe(false);
  });

  it("Shift and Alt must be held exactly when the shortcut asks for them", () => {
    expect(matchesShortcut(press("S", { ctrlKey: true, shiftKey: true }), { ...save, shift: true }, os)).toBe(true);
    expect(matchesShortcut(press("S", { ctrlKey: true, shiftKey: true }), save, os)).toBe(false);
    expect(matchesShortcut(press("W", { ctrlKey: true, shiftKey: true }), { mod: true, shift: true, key: "w" }, os)).toBe(true);
  });

  it("Ctrl+Alt+E matches only a real \"e\": AltGr+E (reported as Ctrl+Alt) types € (#78)", () => {
    const pick = { mod: true, alt: true, key: "e" };
    expect(matchesShortcut(press("e", { ctrlKey: true, altKey: true }), pick, os)).toBe(true);
    expect(matchesShortcut(press("€", { ctrlKey: true, altKey: true, code: "KeyE" }), pick, os)).toBe(false);
    expect(matchesShortcut(press("e", { metaKey: true, altKey: true }), pick, os)).toBe(false);
  });

  it("a shortcut without Mod matches only without Ctrl", () => {
    expect(matchesShortcut(press("F4", { altKey: true }), { alt: true, key: "F4" }, os)).toBe(true);
    expect(matchesShortcut(press("F4", { altKey: true, ctrlKey: true }), { alt: true, key: "F4" }, os)).toBe(false);
  });
});

describe("formatShortcut", () => {
  it("on macOS: glyphs in the order ⌃⌥⇧⌘, then the key, no separators", () => {
    expect(formatShortcut({ mod: true, key: "s" }, "mac")).toBe("⌘S");
    expect(formatShortcut({ mod: true, shift: true, key: "s" }, "mac")).toBe("⇧⌘S");
    expect(formatShortcut({ mod: true, alt: true, key: "e" }, "mac")).toBe("⌥⌘E");
    expect(formatShortcut({ mod: true, alt: true, shift: true, key: "w" }, "mac")).toBe("⌥⇧⌘W");
    expect(formatShortcut({ mod: true, key: "Enter" }, "mac")).toBe("⌘↩");
    expect(formatShortcut({ mod: true, key: "," }, "mac")).toBe("⌘,");
  });

  it.each(["windows", "linux"] as const)("on %s: Ctrl+Alt+Shift+Key text", (os) => {
    expect(formatShortcut({ mod: true, key: "s" }, os)).toBe("Ctrl+S");
    expect(formatShortcut({ mod: true, shift: true, key: "s" }, os)).toBe("Ctrl+Shift+S");
    expect(formatShortcut({ mod: true, alt: true, key: "e" }, os)).toBe("Ctrl+Alt+E");
    expect(formatShortcut({ mod: true, alt: true, shift: true, key: "w" }, os)).toBe("Ctrl+Alt+Shift+W");
    expect(formatShortcut({ mod: true, key: "Enter" }, os)).toBe("Ctrl+Enter");
    expect(formatShortcut({ mod: true, key: "," }, os)).toBe("Ctrl+,");
    expect(formatShortcut({ alt: true, key: "F4" }, os)).toBe("Alt+F4");
  });
});

describe("keyCaps", () => {
  it("on macOS: one cap per glyph in the order ⌃⌥⇧⌘, then the key", () => {
    expect(keyCaps({ mod: true, alt: true, key: "/" }, "mac")).toEqual(["⌥", "⌘", "/"]);
    expect(keyCaps({ mod: true, alt: true, key: "e" }, "mac")).toEqual(["⌥", "⌘", "E"]);
    expect(keyCaps({ ctrl: true, shift: true, key: "`" }, "mac")).toEqual(["⌃", "⇧", "`"]);
    expect(keyCaps({ mod: true, key: "Enter" }, "mac")).toEqual(["⌘", "↩"]);
    expect(keyCaps({ ctrl: true, key: " " }, "mac")).toEqual(["⌃", "Space"]);
  });

  it.each(["windows", "linux"] as const)("on %s: Ctrl, Alt, Shift, then the key, as words", (os) => {
    expect(keyCaps({ mod: true, alt: true, key: "/" }, os)).toEqual(["Ctrl", "Alt", "/"]);
    expect(keyCaps({ mod: true, alt: true, shift: true, key: "w" }, os)).toEqual(["Ctrl", "Alt", "Shift", "W"]);
    expect(keyCaps({ mod: true, key: "Enter" }, os)).toEqual(["Ctrl", "Enter"]);
    expect(keyCaps({ ctrl: true, key: " " }, os)).toEqual(["Ctrl", "Space"]);
  });
});

describe("joinShortcut", () => {
  it("names the primary modifier as asked, then Alt and Shift, then the key, as the caps off macOS name it", () => {
    expect(joinShortcut({ mod: true, shift: true, key: "s" }, "Cmd")).toBe("Cmd+Shift+S");
    expect(joinShortcut({ mod: true, alt: true, key: "e" }, "Ctrl")).toBe("Ctrl+Alt+E");
    expect(joinShortcut({ mod: true, key: "Enter" }, "Cmd")).toBe("Cmd+Enter");
    expect(joinShortcut({ ctrl: true, shift: true, key: "`" }, "Cmd")).toBe("Ctrl+Shift+`");
    expect(joinShortcut({ ctrl: true, key: " " }, "Cmd")).toBe("Ctrl+Space");
  });
});

describe("editorKey", () => {
  it("names ⌘ as Meta on macOS and Ctrl elsewhere, whatever machine CodeMirror runs on", () => {
    expect(editorKey({ mod: true, key: "Enter" }, "mac")).toBe("Meta-Enter");
    expect(editorKey({ mod: true, key: "Enter" }, "linux")).toBe("Ctrl-Enter");
    expect(editorKey({ mod: true, key: "Enter" }, "windows")).toBe("Ctrl-Enter");
    expect(editorKey({ mod: true, alt: true, shift: true, key: "u" }, "mac")).toBe("Meta-Alt-Shift-u");
    expect(editorKey({ alt: true, key: "F4" }, "linux")).toBe("Alt-F4");
  });
});

describe("arrangeDialogButtons", () => {
  const unsaved = [
    { label: "Cancel", role: "cancel" as const },
    { label: "Don't save", role: "destructive" as const },
    { label: "Save all", role: "primary" as const },
  ];
  const confirm = [
    { label: "Cancel", role: "cancel" as const },
    { label: "Move to Trash", role: "primary" as const },
  ];
  const labels = ({ start, end }: { start: { label: string }[]; end: { label: string }[] }) => ({
    start: start.map((b) => b.label),
    end: end.map((b) => b.label),
  });

  it.each(["mac", "linux"] as const)("on %s: primary rightmost, a destructive alternative apart at the far left", (os) => {
    expect(labels(arrangeDialogButtons(unsaved, os))).toEqual({ start: ["Don't save"], end: ["Cancel", "Save all"] });
    expect(labels(arrangeDialogButtons([...unsaved].reverse(), os))).toEqual({ start: ["Don't save"], end: ["Cancel", "Save all"] });
    expect(labels(arrangeDialogButtons(confirm, os))).toEqual({ start: [], end: ["Cancel", "Move to Trash"] });
  });

  it("on Windows: primary first, Cancel last, all together", () => {
    expect(labels(arrangeDialogButtons(unsaved, "windows"))).toEqual({ start: [], end: ["Save all", "Don't save", "Cancel"] });
    expect(labels(arrangeDialogButtons([...unsaved].reverse(), "windows"))).toEqual({ start: [], end: ["Save all", "Don't save", "Cancel"] });
    expect(labels(arrangeDialogButtons(confirm, "windows"))).toEqual({ start: [], end: ["Move to Trash", "Cancel"] });
  });

  it.each(["mac", "windows", "linux"] as const)("on %s: buttons without a role keep their order, between the alternatives and Cancel", (os) => {
    const buttons = [{ label: "Cancel", role: "cancel" as const }, { label: "A" }, { label: "B" }, { label: "OK", role: "primary" as const }];
    const { start, end } = labels(arrangeDialogButtons(buttons, os));
    expect([...start, ...end]).toEqual(os === "windows" ? ["OK", "A", "B", "Cancel"] : ["A", "B", "Cancel", "OK"]);
  });
});

describe("wording", () => {
  it("on macOS: Finder and the Trash", () => {
    const w = wording("mac");
    expect(w.reveal).toBe("Reveal in Finder");
    expect(w.moveToTrash).toBe("Move to Trash");
    expect(w.trashQuestion("x.http")).toBe('Move "x.http" to the Trash?');
    expect(w.trashUnavailable).toBe("Couldn't Move to the Trash");
  });

  it("on Windows: File Explorer and the Recycle Bin", () => {
    const w = wording("windows");
    expect(w.reveal).toBe("Show in File Explorer");
    expect(w.moveToTrash).toBe("Delete");
    expect(w.trashQuestion("x.http")).toBe('Move "x.http" to the Recycle Bin?');
    expect(w.trashUnavailable).toBe("Couldn't Move to the Recycle Bin");
  });

  it("on Linux: the containing folder and the Trash", () => {
    const w = wording("linux");
    expect(w.reveal).toBe("Open Containing Folder");
    expect(w.moveToTrash).toBe("Move to Trash");
    expect(w.trashQuestion("x.http")).toBe('Move "x.http" to the Trash?');
    expect(w.trashUnavailable).toBe("Couldn't Move to the Trash");
  });
});

describe("a shortcut on Ctrl itself (Ctrl+`, the same key on every OS)", () => {
  const toggle = { ctrl: true, key: "`" };
  const backquote = (mods: Partial<KeyPress>) => press("`", { code: "Backquote", ...mods });

  it("is Ctrl on macOS too, where Mod is ⌘", () => {
    expect(matchesShortcut(backquote({ ctrlKey: true }), toggle, "mac")).toBe(true);
    expect(matchesShortcut(backquote({ metaKey: true }), toggle, "mac")).toBe(false);
    expect(matchesShortcut(backquote({ ctrlKey: true, metaKey: true }), toggle, "mac")).toBe(false);
    expect(matchesShortcut(backquote({}), toggle, "mac")).toBe(false);
  });

  it.each(["windows", "linux"] as const)("is Ctrl on %s", (os) => {
    expect(matchesShortcut(backquote({ ctrlKey: true }), toggle, os)).toBe(true);
    expect(matchesShortcut(backquote({ ctrlKey: true, metaKey: true }), toggle, os)).toBe(false);
    expect(matchesShortcut(backquote({ ctrlKey: true, shiftKey: true }), toggle, os)).toBe(false);
    expect(matchesShortcut(backquote({}), toggle, os)).toBe(false);
  });

  it("matches the physical key, whatever character Ctrl makes of it", () => {
    expect(matchesShortcut(press("Dead", { code: "Backquote", ctrlKey: true }), toggle, "mac")).toBe(true);
    expect(matchesShortcut(press("\u0000", { code: "Backquote", ctrlKey: true }), toggle, "linux")).toBe(true);
    expect(matchesShortcut(press("1", { code: "Digit1", ctrlKey: true }), toggle, "linux")).toBe(false);
  });

  it("reads ⌃` on macOS and Ctrl+` elsewhere", () => {
    expect(formatShortcut(toggle, "mac")).toBe("⌃`");
    expect(formatShortcut(toggle, "windows")).toBe("Ctrl+`");
    expect(formatShortcut(toggle, "linux")).toBe("Ctrl+`");
    expect(formatShortcut({ ctrl: true, shift: true, key: "`" }, "mac")).toBe("⌃⇧`");
  });

  it("leaves a Mod shortcut alone", () => {
    expect(matchesShortcut(press("s", { ctrlKey: true }), { mod: true, key: "s" }, "mac")).toBe(false);
    expect(matchesShortcut(press("s", { ctrlKey: true }), { mod: true, key: "s" }, "windows")).toBe(true);
  });
});
