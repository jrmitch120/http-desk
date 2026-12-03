import { describe, expect, it } from "vitest";
import { allCommands } from "./commands";
import { formatShortcut, type OS } from "./platform";
import { shortcutGroups, type ShortcutGroup } from "./shortcutGroups";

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
      "  Clear Terminal ⌘K (Terminal focused)",
      "  Zoom In ⌘=",
      "  Zoom Out ⌘-",
      "  Actual Size ⌘0",
      "  Toggle Response Position ⌥⌘R",
      "Request",
      "  Send ⌘↩",
      "  Show .http Source ⌥⌘U",
      "Help",
      "  Keyboard Shortcuts ⇧⌘?",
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
      "  Zoom In Ctrl+=",
      "  Zoom Out Ctrl+-",
      "  Actual Size Ctrl+0",
      "  Toggle Response Position Ctrl+Alt+R",
      "Request",
      "  Send Ctrl+Enter",
      "  Show .http Source Ctrl+Alt+U",
      "Help",
      "  Keyboard Shortcuts Ctrl+Shift+?",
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

  it("has a note for every command whose keys depend on focus", () => {
    for (const c of allCommands().filter((c) => c.keysWhen)) expect(c.keysNote, c.id).toBeTruthy();
  });
});
