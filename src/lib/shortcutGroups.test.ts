import { describe, expect, it, vi } from "vitest";
import { allCommands, command } from "./commands";
import { EditorState } from "@codemirror/state";
import { keymap } from "@codemirror/view";
import { extractExtension } from "./codemirror/extract";
import { editorExtensions, type VarProvider } from "./codemirror/setup";
import { underlines } from "./codemirror/underlines";
import { formatShortcut, type OS, type Shortcut } from "./platform";

// The editors' tooltips go to the page's popup layer, and these tests have no page.
vi.mock("./popup/layer", () => ({ popupLayer: () => ({}) }));
import { filterShortcutGroups, shortcutGroups, type ShortcutGroup } from "./shortcutGroups";

/** One line per row, each group headed by its title: "File", "  Save ⌘S", "  Clear Terminal ⌘K (Terminal focused)". */
function outline(groups: ShortcutGroup[], os: OS): string[] {
  return groups.flatMap((g) => [
    g.title,
    ...g.rows.map((r) => `  ${r.label} ${r.keys.map((k) => formatShortcut(k, os)).join(" or ")}${r.note ? ` (${r.note})` : ""}`),
  ]);
}

describe("the Keyboard Shortcuts window's groups", () => {
  it("on macOS: General, then the app menu, File, View, Request and Help, without Edit and Window, then In the editor", () => {
    expect(outline(shortcutGroups("mac").slice(0, -1), "mac")).toEqual([
      "General",
      "  Search Requests ⌘P",
      "  Choose Environment ⌥⌘E",
      "  Manage Environments… ⌘E",
      "HttpDesk",
      "  Settings… ⌘,",
      "File",
      "  New Request ⌘T",
      "  Save ⌘S",
      "  Save All ⇧⌘S",
      "  Close Tab ⌘W",
      "  Reopen Closed Tab ⇧⌘T",
      "  Close Window ⇧⌘W",
      "View",
      "  Show Sidebar ⌘B",
      "  Focus Explorer ⇧⌘E",
      "  Focus History ⇧⌘H",
      "  Show Session ⌘J",
      "  Show Problems ⇧⌘M",
      "  Toggle Terminal Panel ⌃`",
      "  New Terminal ⌃⇧`",
      "  Start Agent ⇧⌘A",
      "  Clear Terminal ⌘K (Terminal focused)",
      "  Zoom In ⌘=",
      "  Zoom Out ⌘-",
      "  Actual Size ⌘0",
      "  Toggle Response Position ⌥⌘R",
      "Request",
      "  Send ⌘↩",
      "  Show .http Source ⌥⌘U",
      "Help",
      "  Keyboard Shortcuts ⌥⌘/",
    ]);
  });

  it("on Windows: General, then File, View, Request and Help, leaving out keys that aren't the page's there (Exit, Clear Terminal), then In the editor", () => {
    expect(outline(shortcutGroups("windows").slice(0, -1), "windows")).toEqual([
      "General",
      "  Search Requests Ctrl+P",
      "  Choose Environment Ctrl+Alt+E",
      "  Manage Environments… Ctrl+E",
      "File",
      "  New Request Ctrl+T",
      "  Save Ctrl+S",
      "  Save All Ctrl+Shift+S",
      "  Settings… Ctrl+,",
      "  Close Tab Ctrl+W",
      "  Reopen Closed Tab Ctrl+Shift+T",
      "  Close Window Ctrl+Shift+W",
      "View",
      "  Show Sidebar Ctrl+B",
      "  Focus Explorer Ctrl+Shift+E",
      "  Focus History Ctrl+Shift+H",
      "  Show Session Ctrl+J",
      "  Show Problems Ctrl+Shift+M",
      "  Toggle Terminal Panel Ctrl+`",
      "  New Terminal Ctrl+Shift+`",
      "  Start Agent Ctrl+Shift+A",
      "  Zoom In Ctrl+=",
      "  Zoom Out Ctrl+-",
      "  Actual Size Ctrl+0",
      "  Toggle Response Position Ctrl+Alt+R",
      "Request",
      "  Send Ctrl+Enter",
      "  Show .http Source Ctrl+Alt+U",
      "Help",
      "  Keyboard Shortcuts Ctrl+Alt+/",
    ]);
  });

  it("on Linux: Windows' groups, with Quit's Ctrl+Q, which is the page's there", () => {
    const linux = outline(shortcutGroups("linux"), "linux");
    expect(linux).toEqual(outline(shortcutGroups("windows"), "windows").flatMap((line) => (line === "  Close Window Ctrl+Shift+W" ? [line, "  Quit Ctrl+Q"] : [line])));
  });

  it("on macOS, ends with In the editor: HttpDesk's editor keys, ⌘ for the primary modifier", () => {
    expect(outline(shortcutGroups("mac").slice(-1), "mac")).toEqual([
      "In the editor",
      "  Find ⌘F",
      "  Find next / previous ⌘G or F3 (Shift for previous)",
      "  Next / previous problem F8 (Shift for previous)",
      "  Extract variable ⌥⌘V",
      "  Show completions ⌃Space",
      "  Fold all ⌃⌥[",
      "  Toggle comment ⌘/",
    ]);
  });

  it.each<OS>(["windows", "linux"])("on %s, ends with In the editor, Ctrl for the primary modifier", (os) => {
    expect(outline(shortcutGroups(os).slice(-1), os)).toEqual([
      "In the editor",
      "  Find Ctrl+F",
      "  Find next / previous Ctrl+G or F3 (Shift for previous)",
      "  Next / previous problem F8 (Shift for previous)",
      "  Extract variable Ctrl+Alt+V",
      "  Show completions Ctrl+Space",
      "  Fold all Ctrl+Alt+[",
      "  Toggle comment Ctrl+/",
    ]);
  });

  it.each<OS>(["mac", "windows", "linux"])("on %s, lists each command once (Save is in File and Request) and only the ones with a shortcut", (os) => {
    const rows = shortcutGroups(os).flatMap((g) => g.rows.map((r) => r.label));
    expect(new Set(rows).size).toBe(rows.length);
    for (const unshown of ["Open Folder…", "Cancel", "Run File", "About HttpDesk", "Undo", "Copy"]) expect(rows).not.toContain(unshown);
  });

  it.each<OS>(["mac", "windows", "linux"])("on %s, shows each command's own shortcut, never its aliases (Zoom In's ⌘+, Search's ⌘K)", (os) => {
    const keys = (label: string) => shortcutGroups(os).flatMap((g) => g.rows).find((r) => r.label === label)?.keys;
    expect(keys("Zoom In")).toEqual([{ mod: true, key: "=" }]);
    expect(keys("Search Requests")).toEqual([{ mod: true, key: "p" }]);
  });

  it("drops a group with no rows (the app menu on macOS has only About and Settings)", () => {
    for (const os of ["mac", "windows", "linux"] as OS[]) for (const g of shortcutGroups(os)) expect(g.rows.length, `${os} ${g.title}`).toBeGreaterThan(0);
  });

  it("lists only keys the code editors really bind, and says Shift reverses a row only where its bindings have a Shift command", () => {
    // The editors' keymaps as an editable editor with underlines and Extract variable builds them.
    const state = EditorState.create({
      extensions: [editorExtensions({ readonly: false, wrap: false }), underlines(), extractExtension({ extract: () => null } as unknown as VarProvider)],
    });
    const bindings = state.facet(keymap).flat();
    /** A CodeMirror key name with its modifiers in one order: "Mod-Alt-v" and "Alt-Mod-v" are the same key. */
    const normal = (name: string) => {
      const parts = name.split(/-(?!$)/);
      return [...parts.slice(0, -1).sort(), parts.at(-1)!.toLowerCase()].join("-");
    };
    const binding = (k: Shortcut) =>
      bindings.find((b) => b.key && normal(b.key) === normal([k.mod && "Mod", k.ctrl && "Ctrl", k.alt && "Alt", k.shift && "Shift", k.key === " " ? "Space" : k.key].filter(Boolean).join("-")));

    const editorRows = shortcutGroups("linux").at(-1)!.rows;
    for (const r of editorRows) {
      for (const k of r.keys) {
        const b = binding(k);
        expect(b, `${r.label}: ${formatShortcut(k, "linux")}`).toBeDefined();
        expect(!!b!.shift, `${r.label}: ${formatShortcut(k, "linux")} with Shift`).toBe(!!r.shiftReverses);
      }
    }
  });

  it("lists Ask Agent… under Request once it is given a shortcut, and not before", () => {
    const requestRows = () => outline(shortcutGroups("mac"), "mac").filter((line) => line.includes("Ask Agent"));
    expect(requestRows()).toEqual([]);
    const askAgent = command("ask-agent");
    askAgent.shortcut = { mod: true, shift: true, key: "a" };
    try {
      const request = shortcutGroups("mac").find((g) => g.title === "Request")!;
      expect(outline([request], "mac")).toContain("  Ask Agent… ⇧⌘A");
    } finally {
      delete askAgent.shortcut;
    }
  });

  it("has a note for every command whose keys depend on focus", () => {
    for (const c of allCommands().filter((c) => c.keysWhen)) expect(c.keysNote, c.id).toBeTruthy();
  });
});

describe("filtering the Keyboard Shortcuts window", () => {
  const filtered = (query: string, os: OS) => outline(filterShortcutGroups(shortcutGroups(os), query, os), os);

  it("by name, case-insensitively, keeping only the matching rows and the groups that still have one", () => {
    expect(filtered("terminal", "mac")).toEqual(["View", "  Toggle Terminal Panel ⌃`", "  New Terminal ⌃⇧`", "  Clear Terminal ⌘K (Terminal focused)"]);
    expect(filtered("TERMINAL", "windows")).toEqual(["View", "  Toggle Terminal Panel Ctrl+`", "  New Terminal Ctrl+Shift+`"]);
  });

  it("by key text, as the OS writes it and as joined words, case-insensitively (⌘S, Ctrl+S and cmd+s all find Save on macOS)", () => {
    expect(filtered("⌘S", "mac")).toEqual(["File", "  Save ⌘S", "  Save All ⇧⌘S"]);
    // A substring: "Ctrl+S" is also the start of every Ctrl+Shift+… key.
    for (const query of ["Ctrl+S", "ctrl+s", "cmd+s"]) {
      expect(filtered(query, "mac"), query).toContain("  Save ⌘S");
      expect(filtered(query, "mac"), query).toContain("  Reopen Closed Tab ⇧⌘T");
      expect(filtered(query, "mac"), query).not.toContain("  Show Sidebar ⌘B");
    }
    expect(filtered("ctrl+shift+s", "windows")).toEqual(["File", "  Save All Ctrl+Shift+S"]);
    expect(filtered("ctrl+enter", "linux")).toEqual(["Request", "  Send Ctrl+Enter"]);
    expect(filtered("⌘↩", "mac")).toEqual(["Request", "  Send ⌘↩"]);
  });

  it("finds a row whose note says Shift does the reverse by its Shift form too (Shift+F8, ⇧⌘G)", () => {
    const problem = ["In the editor", "  Next / previous problem F8 (Shift for previous)"];
    const findNextMac = ["In the editor", "  Find next / previous ⌘G or F3 (Shift for previous)"];
    const findNextOther = ["In the editor", "  Find next / previous Ctrl+G or F3 (Shift for previous)"];
    expect(filtered("Shift+F8", "windows")).toEqual(problem);
    expect(filtered("⇧F8", "mac")).toEqual(problem);
    expect(filtered("shift+f8", "mac")).toEqual(problem);
    expect(filtered("⇧⌘G", "mac")).toEqual(findNextMac);
    expect(filtered("Shift+F3", "mac")).toEqual(findNextMac);
    expect(filtered("Ctrl+Shift+G", "linux")).toEqual(findNextOther);
    expect(filtered("Cmd+Shift+G", "mac")).toEqual(findNextMac);
  });

  it("finds Keyboard Shortcuts by its key (⌥⌘/, Ctrl+Alt+/)", () => {
    expect(filtered("⌥⌘/", "mac")).toEqual(["Help", "  Keyboard Shortcuts ⌥⌘/"]);
    expect(filtered("Cmd+Alt+/", "mac")).toEqual(["Help", "  Keyboard Shortcuts ⌥⌘/"]);
    expect(filtered("ctrl+alt+/", "linux")).toEqual(["Help", "  Keyboard Shortcuts Ctrl+Alt+/"]);
  });

  it.each<OS>(["mac", "windows", "linux"])("on %s, Ctrl+Space finds Show completions (Ctrl on every OS)", (os) => {
    expect(filtered("ctrl+space", os)).toEqual(["In the editor", `  Show completions ${os === "mac" ? "⌃Space" : "Ctrl+Space"}`]);
  });

  it("finds nothing for text in no label or key, and everything for an empty or blank filter", () => {
    expect(filtered("zzz", "mac")).toEqual([]);
    for (const os of ["mac", "windows", "linux"] as OS[]) {
      expect(filtered("", os)).toEqual(outline(shortcutGroups(os), os));
      expect(filtered("  ", os)).toEqual(outline(shortcutGroups(os), os));
    }
  });
});
