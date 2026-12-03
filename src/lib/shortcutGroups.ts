// What the Keyboard Shortcuts window lists (GLOSSARY "Keyboard Shortcuts"):
// every command with a shortcut, grouped the way the menu bar groups commands.
// Pure: built from the command registry and `menuLayout(os)`, so the window
// can't disagree with the menus about a command's keys.
import { allCommands, command, type Command, type CommandId } from "./commands";
import { menuLayout, type MenuEntry, type TopMenu } from "./menuLayout";
import { formatShortcut, joinShortcut, type OS, type Shortcut } from "./platform";

/** One line in the window: a command (or an editor key) and its keys. */
export interface ShortcutRow {
  label: string;
  /** Each a way to press it, shown joined by "or". */
  keys: Shortcut[];
  /** When the keys do this, if only sometimes ("Terminal focused"), or how Shift changes it. */
  note?: string;
  /** Each key with Shift added does the reverse ("Shift for previous"), so the filter finds that form too. */
  shiftReverses?: boolean;
}

export interface ShortcutGroup {
  title: string;
  rows: ShortcutRow[];
}

/** Menus whose keys are the OS's own (Edit's copy and paste, Window's), not HttpDesk's. */
const isOwnedByOS = (m: TopMenu) => m.label === "Edit" || m.role === "window";

/**
 * HttpDesk's own editor keys, kept by hand: each must be a binding the code
 * editors really have (src/lib/codemirror/: CodeMirror's search, fold, comment
 * and completion keymaps, and extract.ts, underlines.ts). Not cursor movement,
 * selection, undo, indent or list keys. ⌘/ · Ctrl+/ is CodeMirror's toggle
 * comment, so no command may take it.
 */
/** A row whose keys with Shift go the other way: Find previous, Previous problem. */
const SHIFT_FOR_PREVIOUS = { note: "Shift for previous", shiftReverses: true } as const;

const EDITOR_ROWS: ShortcutRow[] = [
  { label: "Find", keys: [{ mod: true, key: "f" }] },
  { label: "Find next / previous", keys: [{ mod: true, key: "g" }, { key: "F3" }], ...SHIFT_FOR_PREVIOUS },
  { label: "Next / previous problem", keys: [{ key: "F8" }], ...SHIFT_FOR_PREVIOUS },
  { label: "Extract variable", keys: [{ mod: true, alt: true, key: "v" }] },
  // CodeMirror's Ctrl-Space is Ctrl on every OS, macOS included.
  { label: "Show completions", keys: [{ ctrl: true, key: " " }] },
  { label: "Fold all", keys: [{ ctrl: true, alt: true, key: "[" }] },
  { label: "Toggle comment", keys: [{ mod: true, key: "/" }] },
];

/** The commands in `items`, submenus included, in menu order. */
function commandIds(items: MenuEntry[]): CommandId[] {
  return items.flatMap((e) => (e.kind === "command" ? [e.id] : e.kind === "submenu" ? commandIds(e.items) : []));
}

/** A command's row on `os`, if it has keys there: its own shortcut only, never its aliases. */
function row(c: Command, os: OS): ShortcutRow | null {
  if (!c.shortcut || (c.keysOn && !c.keysOn.includes(os))) return null;
  return { label: c.label, keys: [c.shortcut], ...(c.keysNote ? { note: c.keysNote } : {}) };
}

/**
 * The window's groups on `os`, in order: General (commands in no menu), then
 * each menu in menu-bar order without Edit and Window, each command under the
 * first menu it's in, and last, In the editor (HttpDesk's own editor keys).
 * Groups with no rows are left out.
 */
export function shortcutGroups(os: OS): ShortcutGroup[] {
  const menus = menuLayout(os);
  const inMenus = new Set(menus.flatMap((m) => commandIds(m.items)));
  const listed = new Set<CommandId>();
  const group = (title: string, ids: CommandId[]): ShortcutGroup => ({
    title,
    rows: ids.flatMap((id) => {
      if (listed.has(id)) return [];
      listed.add(id);
      const r = row(command(id), os);
      return r ? [r] : [];
    }),
  });
  const groups = [
    group(
      "General",
      allCommands()
        .map((c) => c.id)
        .filter((id) => !inMenus.has(id)),
    ),
    ...menus.filter((m) => !isOwnedByOS(m)).map((m) => group(m.label, commandIds(m.items))),
    { title: "In the editor", rows: EDITOR_ROWS },
  ];
  return withRows(groups);
}

/** `groups` without the ones that have no rows. */
function withRows(groups: ShortcutGroup[]): ShortcutGroup[] {
  return groups.filter((g) => g.rows.length > 0);
}

/** A character Shift makes on a US keyboard ("?" is Shift+/), named as such in a key: Ctrl+Shift+?. */
const isShiftedCharacter = (key: string) => key.length === 1 && '~!@#$%^&*()_+{}|:"<>?'.includes(key);

/**
 * The ways a row's keys can be pressed, for the filter: each key; with Shift
 * too, if Shift reverses the row; and, for a shifted character, without the
 * Shift the character already implies ("Ctrl+?" for Ctrl+Shift+?).
 */
function keyForms(r: ShortcutRow): Shortcut[] {
  return r.keys.flatMap((k) => [
    k,
    ...(r.shiftReverses && !k.shift ? [{ ...k, shift: true }] : []),
    ...(k.shift && isShiftedCharacter(k.key) ? [{ ...k, shift: false }] : []),
  ]);
}

/**
 * `groups` narrowed to the rows that `query` finds, a case-insensitive
 * substring of the row's label or of a key's text: as `os` writes it ("⌘S",
 * "Ctrl+S") or as joined words with either primary modifier ("Cmd+S",
 * "Ctrl+S"), so "Ctrl+S" finds Save on macOS too. A row whose keys Shift
 * reverses is found by their Shift forms too ("Shift+F8", "⇧⌘G"), and a
 * shifted character without its Shift ("Ctrl+?" for Ctrl+Shift+?). Groups with
 * no rows left are left out.
 */
export function filterShortcutGroups(groups: ShortcutGroup[], query: string, os: OS): ShortcutGroup[] {
  const q = query.trim().toLowerCase();
  if (!q) return groups;
  const texts = (k: Shortcut) => [formatShortcut(k, os), joinShortcut(k, "Cmd"), joinShortcut(k, "Ctrl")];
  const matches = (r: ShortcutRow) => [r.label, ...keyForms(r).flatMap(texts)].some((t) => t.toLowerCase().includes(q));
  return withRows(groups.map((g) => ({ ...g, rows: g.rows.filter(matches) })));
}
