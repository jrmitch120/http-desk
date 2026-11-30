import { describe, expect, it } from "vitest";
import type { KeyPress, OS } from "./platform";
import { terminalEditKey, terminalKeyRoute } from "./terminalKeys";

type Mods = Partial<Pick<KeyPress, "metaKey" | "ctrlKey" | "altKey" | "shiftKey">>;
const CODES: Record<string, string> = { "`": "Backquote", "~": "Backquote", Escape: "Escape", Enter: "Enter", Tab: "Tab" };
const press = (key: string, mods: Mods = {}): KeyPress => ({
  key,
  code: CODES[key] ?? (/^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : key),
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...mods,
});
const ctrl: Mods = { ctrlKey: true };
const cmd: Mods = { metaKey: true };
const ctrlShift: Mods = { ctrlKey: true, shiftKey: true };

describe("a key pressed in a focused Terminal", () => {
  describe("on macOS", () => {
    it.each(["s", "t", "w", "c", "v", "a", "k", "p", ","])("⌘%s goes to the app", (key) => {
      expect(terminalKeyRoute(press(key, cmd), "mac")).toBe("app");
    });

    it("⇧⌘ and ⌥⌘ combinations go to the app", () => {
      expect(terminalKeyRoute(press("S", { metaKey: true, shiftKey: true }), "mac")).toBe("app");
      expect(terminalKeyRoute(press("u", { metaKey: true, altKey: true }), "mac")).toBe("app");
    });

    it.each(["c", "w", "r", "t", "s", "p", "d", "a", "k"])("Ctrl+%s goes to the Terminal", (key) => {
      expect(terminalKeyRoute(press(key, ctrl), "mac")).toBe("terminal");
    });

    it("Ctrl+Shift combinations go to the Terminal", () => {
      expect(terminalKeyRoute(press("C", ctrlShift), "mac")).toBe("terminal");
      expect(terminalKeyRoute(press("E", ctrlShift), "mac")).toBe("terminal");
    });
  });

  describe.each<OS>(["windows", "linux"])("on %s", (os) => {
    it.each(["c", "w", "r", "t", "s", "p", "d", "a", "k", ",", "=", "Enter"])("Ctrl+%s goes to the Terminal", (key) => {
      expect(terminalKeyRoute(press(key, ctrl), os)).toBe("terminal");
    });

    it.each(["C", "V", "S", "E", "H", "M", "T", "W"])("Ctrl+Shift+%s goes to the app", (key) => {
      expect(terminalKeyRoute(press(key, ctrlShift), os)).toBe("app");
    });

    it("Ctrl+Alt combinations go to the Terminal (AltGr is Ctrl+Alt)", () => {
      expect(terminalKeyRoute(press("e", { ctrlKey: true, altKey: true }), os)).toBe("terminal");
    });

    it("the Windows key doesn't make a key the app's", () => {
      expect(terminalKeyRoute(press("s", cmd), os)).toBe("terminal");
    });
  });

  describe.each<OS>(["mac", "windows", "linux"])("on %s", (os) => {
    it("Ctrl+` and Ctrl+Shift+` go to the app", () => {
      expect(terminalKeyRoute(press("`", ctrl), os)).toBe("app");
      expect(terminalKeyRoute(press("~", ctrlShift), os)).toBe("app");
    });

    it("Ctrl+` is the physical backquote key, whatever character Ctrl makes of it", () => {
      expect(terminalKeyRoute({ ...press("\u0000", ctrl), code: "Backquote" }, os)).toBe("app");
    });

    it("a backquote typed without Ctrl goes to the Terminal", () => {
      expect(terminalKeyRoute(press("`"), os)).toBe("terminal");
      expect(terminalKeyRoute(press("~", { shiftKey: true }), os)).toBe("terminal");
    });

    it("Esc goes to the Terminal, whatever is held with it", () => {
      expect(terminalKeyRoute(press("Escape"), os)).toBe("terminal");
      expect(terminalKeyRoute(press("Escape", { shiftKey: true }), os)).toBe("terminal");
      expect(terminalKeyRoute(press("Escape", cmd), os)).toBe("terminal");
      expect(terminalKeyRoute(press("Escape", ctrlShift), os)).toBe("terminal");
    });

    it.each(["a", "Z", "Enter", "Tab", "ArrowUp", "ArrowLeft", "Backspace", "F2", "F10", "ContextMenu", " "])("%s alone goes to the Terminal", (key) => {
      expect(terminalKeyRoute(press(key), os)).toBe("terminal");
    });

    it("Shift+Tab, Shift+F10 and Alt keys go to the Terminal", () => {
      expect(terminalKeyRoute(press("Tab", { shiftKey: true }), os)).toBe("terminal");
      expect(terminalKeyRoute(press("F10", { shiftKey: true }), os)).toBe("terminal");
      expect(terminalKeyRoute(press("b", { altKey: true }), os)).toBe("terminal");
    });
  });
});

describe("the Terminal's own clipboard keys, among the app's", () => {
  it("on macOS are ⌘C, ⌘V and ⌘A", () => {
    expect(terminalEditKey(press("c", cmd), "mac")).toBe("copy");
    expect(terminalEditKey(press("v", cmd), "mac")).toBe("paste");
    expect(terminalEditKey(press("a", cmd), "mac")).toBe("select-all");
  });

  it("on macOS aren't the Ctrl or Shift versions, nor other ⌘ keys", () => {
    expect(terminalEditKey(press("c", ctrl), "mac")).toBeNull();
    expect(terminalEditKey(press("C", { metaKey: true, shiftKey: true }), "mac")).toBeNull();
    expect(terminalEditKey(press("s", cmd), "mac")).toBeNull();
  });

  it.each<OS>(["windows", "linux"])("on %s are Ctrl+Shift+C and Ctrl+Shift+V", (os) => {
    expect(terminalEditKey(press("C", ctrlShift), os)).toBe("copy");
    expect(terminalEditKey(press("V", ctrlShift), os)).toBe("paste");
    expect(terminalEditKey(press("c", ctrl), os)).toBeNull();
    expect(terminalEditKey(press("v", ctrl), os)).toBeNull();
    expect(terminalEditKey(press("A", ctrlShift), os)).toBeNull();
    expect(terminalEditKey(press("c", cmd), os)).toBeNull();
  });
});
