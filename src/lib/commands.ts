// The command registry: every app command the keyboard and the native menu
// (and later the command palette) can run, in one table. Keys reach it through
// `handleCommandKey`, the page's global key handler (ADR-0005); menu clicks
// through `runCommand` (src/lib/nativeMenu.svelte.ts).
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import { app } from "./store.svelte";
import { isRequestTab } from "./tabView";
import { updates } from "./updates.svelte";
import { DOCUMENTATION_URL, openLink, RELEASE_NOTES_URL, reportIssue } from "./about";
import { modalOpen } from "./modal.svelte";
import { focusedEditActions, focusInExplorer, type EditActions } from "./editMenu";
import { showFocusMarks } from "./focusMarks";
import { currentOS, formatShortcut, matchesShortcut, type KeyPress, type OS, type Shortcut } from "./platform";
import type { AppSettings, ResponsePosition } from "./types";
import { otherResponsePosition, responsePosition } from "./responsePositions";
import { ACTUAL_SIZE, zoomIn, zoomOut } from "./zoom";

export type CommandId =
  | "open-folder"
  | "new-request"
  | "new-file"
  | "new-folder"
  | "import-openapi"
  | "add-agent-instructions"
  | "save"
  | "save-all"
  | "close-tab"
  | "reopen-tab"
  | "keep-tab"
  | "close-window"
  | "quit"
  | "settings"
  | "check-updates"
  | "send"
  | "cancel"
  | "run-file"
  | "stop-run"
  | "duplicate-request"
  | "rename-request"
  | "show-source"
  | "view-file-as-text"
  | "ask-agent"
  | "toggle-sidebar"
  | "focus-explorer"
  | "focus-history"
  | "toggle-session"
  | "toggle-runner"
  | "toggle-problems"
  | "toggle-terminal"
  | "new-terminal"
  | "start-agent"
  | "close-terminal"
  | "next-terminal"
  | "previous-terminal"
  | "clear-terminal"
  | "clear-session"
  | "zoom-in"
  | "zoom-out"
  | "zoom-reset"
  | "search"
  | "choose-environment"
  | "manage-environments"
  | "toggle-response-position"
  | "response-right"
  | "response-below"
  | "theme-system"
  | "theme-light"
  | "theme-dark"
  | "undo"
  | "redo"
  | "cut"
  | "copy"
  | "paste"
  | "select-all"
  | "keyboard-shortcuts"
  | "about"
  | "documentation"
  | "release-notes"
  | "report-issue";

export interface Command {
  id: CommandId;
  label: string;
  /** The shortcut hints and menus show. */
  shortcut?: Shortcut;
  /** More keys that run the command, never shown. */
  aliases?: Shortcut[];
  /** The OSes where the page takes the command's keys; every OS if not given. */
  keysOn?: OS[];
  /**
   * When the command's keys are its own: while this holds. Otherwise they are
   * another command's, or nobody's (⌘K clears a focused Terminal, and searches
   * from anywhere else). Always, if not given.
   */
  keysWhen?(): boolean;
  /** When `keysWhen` holds, in a few words ("Terminal focused"), for the Keyboard Shortcuts window. */
  keysNote?: string;
  /** Whether the command applies now. A disabled command's keys are still swallowed. */
  enabled(): boolean;
  /** Runs even while a modal or dialog is open, like the window's close button (Quit). */
  underModal?: boolean;
  /** For a choice or a toggle the menu shows ticked (a layout, a theme, the .http source, the sidebar). */
  checked?(): boolean;
  /** What its menu item reads now, when that changes with what it would do (Linux's Edit → Undo: "Undo Delete"); `label` otherwise. */
  menuLabel?(): string;
  run(): void;
}

const always = () => true;
const inWorkspace = () => app.root !== null;
const withTab = () => app.activeTabId !== null;
/** The active tab's request is in its file (not an Orphaned tab's). */
const withRequest = () => {
  const tab = app.activeTab;
  return !!tab && !app.isOrphaned(tab) && !!app.requestFor(tab);
};
const withSettings = () => app.settings !== null;
const withTerminal = () => app.terminals.active !== null;
/** There's another Terminal to go to. */
const withOtherTerminal = () => app.terminals.list.length > 1;
/** Focus is in the panel area (PanelArea.svelte): a panel's command hides it from there. */
const focusInPanel = () => !!globalThis.document?.activeElement?.closest("[data-panel-area]");

/** Asks for a folder and opens it as the workspace. */
async function openFolder() {
  const dir = await open({ directory: true, title: "Open workspace folder" });
  if (typeof dir === "string") await app.openWorkspace(dir);
}

/** Moves the response, which a Filled panel covers: that is restored, so the user sees it. (The setting in Settings shows its own change.) */
function moveResponse(position: ResponsePosition) {
  app.restorePanel();
  void app.setResponsePosition(position);
}

/** A View → Response Position choice. */
function responsePositionChoice(id: CommandId, position: ResponsePosition): Command {
  return {
    id,
    label: responsePosition(position).menuLabel,
    enabled: withSettings,
    checked: () => app.responsePosition === position,
    run: () => moveResponse(position),
  };
}

/** View → Zoom In or Zoom Out: one level up or down from the zoom now, disabled at the end. */
function zoomStep(id: CommandId, label: string, step: (zoom: number) => number | null, keys: Pick<Command, "shortcut" | "aliases">): Command {
  return {
    id,
    label,
    ...keys,
    enabled: () => withSettings() && step(app.zoom) !== null,
    run: () => {
      const zoom = step(app.zoom);
      if (zoom !== null) void app.updateSettings({ zoom });
    },
  };
}

/** A View → Theme choice. */
function themeChoice(id: CommandId, label: string, theme: AppSettings["theme"]): Command {
  return { id, label, enabled: withSettings, checked: () => app.themeChoice === theme, run: () => void app.updateSettings({ theme }) };
}

/**
 * An Edit item on Linux, acting on the focused text field as its context menu
 * does (ADR-0005: muda's predefined ones don't work on GTK). No shortcut: Ctrl+C
 * and the rest stay the field's own. Available under a modal, which has text
 * fields too.
 */
function editCommand(id: CommandId & keyof EditActions, label: string): Command {
  return {
    id,
    label,
    underModal: true,
    enabled: () => {
      const action = focusedEditActions()[id];
      return !!action && !action.disabled;
    },
    run: () => focusedEditActions()[id]?.run(),
  };
}

/**
 * Undo, wrapping Linux's Edit → Undo: while the Explorer has focus and there is a
 * Delete or Discard changes to take back, ⌘Z (Ctrl+Z off macOS) runs Undo, and on
 * Linux the menu item reads "Undo Delete" or "Undo Discard" and runs it too;
 * elsewhere the key and the item are the text field's or editor's own.
 */
function explorerUndo(edit: Command): Command {
  const explorer = () => focusInExplorer() && app.undoLabel !== null;
  return {
    ...edit,
    // An alias, never shown: off Linux the menu's Undo is the OS's own (ADR-0005).
    aliases: [{ mod: true, key: "z" }],
    keysWhen: explorer,
    keysNote: "Explorer focused",
    enabled: () => explorer() || edit.enabled(),
    menuLabel: () => (explorer() ? app.undoLabel! : edit.label),
    run: () => (explorer() ? void app.undo() : edit.run()),
  };
}

const COMMANDS: Command[] = [
  { id: "open-folder", label: "Open Folder…", enabled: always, run: () => void openFolder() },
  {
    id: "new-request",
    label: "New Request",
    shortcut: { mod: true, key: "t" },
    enabled: inWorkspace,
    run: () => void (app.activeTab ? app.addRequest(app.activeTab.path) : app.createFile(app.root!)),
  },
  { id: "new-file", label: "New .http File…", enabled: inWorkspace, run: () => void app.createFile(app.root!) },
  { id: "new-folder", label: "New Folder…", enabled: inWorkspace, run: () => void app.createFolder(app.root!) },
  { id: "import-openapi", label: "Import OpenAPI…", enabled: inWorkspace, run: () => (app.modal = "openapi") },
  { id: "add-agent-instructions", label: "Add Agent Instructions…", enabled: inWorkspace, run: () => (app.modal = "agent-instructions") },
  {
    id: "save",
    label: "Save",
    shortcut: { mod: true, key: "s" },
    // What the request's Save button saves: its file with edits, or an Orphaned tab's request.
    enabled: () => !!app.activeTab && (app.isDocDirty(app.activeTab.path) || app.isOrphaned(app.activeTab)),
    run: () => void app.saveActive(),
  },
  {
    id: "save-all",
    label: "Save All",
    shortcut: { mod: true, shift: true, key: "s" },
    enabled: () => app.dirtyDocs().length > 0,
    run: () => void app.saveAll(),
  },
  {
    id: "close-tab",
    label: "Close Tab",
    shortcut: { mod: true, key: "w" },
    enabled: withTab,
    run: () => app.activeTabId && void app.closeTab(app.activeTabId),
  },
  {
    id: "reopen-tab",
    label: "Reopen Closed Tab",
    shortcut: { mod: true, shift: true, key: "t" },
    enabled: () => app.canReopenTab,
    run: () => app.reopenClosedTab(),
  },
  {
    // File → Keep Open: keeps the Preview tab, as a double-click on it does (GLOSSARY "Preview tab").
    id: "keep-tab",
    label: "Keep Open",
    enabled: () => !!app.activeTab?.preview,
    run: () => app.activeTabId && app.keepTab(app.activeTabId),
  },
  {
    id: "close-window",
    label: "Close Window",
    shortcut: { mod: true, shift: true, key: "w" },
    enabled: always,
    // A close request, like the window's close button: the store's
    // close-requested handler asks about unsaved files first.
    run: () => void getCurrentWindow().close(),
  },
  {
    // Windows' File → Exit and Linux's File → Quit. macOS has its own Quit (the
    // app menu's, through the shell's quit path in quit.rs) and Windows' Alt+F4
    // is the OS's, so only Linux's Ctrl+Q is the page's.
    id: "quit",
    label: "Quit",
    shortcut: { mod: true, key: "q" },
    keysOn: ["linux"],
    enabled: always,
    underModal: true,
    // One window: quitting is closing it, through the same unsaved-changes flow.
    run: () => void getCurrentWindow().close(),
  },
  { id: "settings", label: "Settings…", shortcut: { mod: true, key: "," }, enabled: always, run: () => app.openSettings() },
  {
    id: "check-updates",
    label: "Check for Updates…",
    enabled: () => !updates.checking && updates.progress === null,
    run: () => void updates.check(true),
  },
  {
    id: "send",
    label: "Send",
    shortcut: { mod: true, key: "Enter" },
    enabled: withTab,
    run: () => app.activeTabId && void app.send(app.activeTabId),
  },
  {
    id: "cancel",
    label: "Cancel",
    enabled: () => !!app.activeTabId && !!app.runs[app.activeTabId]?.loading,
    run: () => app.activeTabId && void app.cancel(app.activeTabId),
  },
  {
    // The active request's file, every request in order (GLOSSARY "Run").
    id: "run-file",
    label: "Run File",
    enabled: () => withTab() && !app.running,
    run: () => app.activeTab && void app.runFile(app.activeTab.path),
  },
  { id: "stop-run", label: "Stop Run", enabled: () => app.running, run: () => void app.stopRun() },
  {
    id: "duplicate-request",
    label: "Duplicate",
    enabled: withRequest,
    run: () => isRequestTab(app.activeTab) && void app.duplicateRequest(app.activeTab.path, app.activeTab.key),
  },
  {
    id: "rename-request",
    label: "Rename…",
    enabled: withRequest,
    run: () => isRequestTab(app.activeTab) && void app.renameRequest(app.activeTab.path, app.activeTab.key, app.activeTab.id),
  },
  {
    id: "show-source",
    label: "Show .http Source",
    // A browser's View Source key. Not ⌘U: CodeMirror's undo selection in the source.
    shortcut: { mod: true, alt: true, key: "u" },
    // A file view is the source already: only a request has sections to show instead.
    enabled: withRequest,
    checked: () => app.activeTabId !== null && app.settings?.showSource === true,
    run: () => app.activeTabId && app.toggleSource(),
  },
  {
    // The whole file as one text, in a tab of its own (its file view).
    id: "view-file-as-text",
    label: "View File as Text",
    enabled: () => app.activeTab?.kind === "request",
    // At the request it's asked from, as the request tab's File button opens it.
    run: () => isRequestTab(app.activeTab) && void app.openFileView(app.activeTab.path, { key: app.activeTab.key }, { preview: true }),
  },
  {
    // Ask agent (ADR-0018) about what the active tab shows: its response once it has
    // one, else its request. No default shortcut (the app has no way yet for the user to
    // give it one; the Keyboard Shortcuts window lists it once a command has one).
    id: "ask-agent",
    label: "Ask Agent…",
    // With a tab active: a request's (a file view has no request to ask about).
    enabled: () => isRequestTab(app.activeTab),
    run: () => isRequestTab(app.activeTab) && app.askAgentAboutTab(app.activeTab),
  },
  {
    // Switches between open and the rail (on the view the rail marks). Collapsing never
    // changes the stored width, so opening again restores it.
    id: "toggle-sidebar",
    label: "Show Sidebar",
    shortcut: { mod: true, key: "b" },
    enabled: inWorkspace,
    checked: () => app.sidebarShown,
    run: () => void app.updateSettings({ sidebarHidden: app.sidebarShown }),
  },
  {
    // As in VS Code (Show Explorer). It, Focus History, ⌘J and ⌘⇧M move focus into a
    // list, so they turn the focus marks on (a ⌘ chord alone doesn't) and it's drawn there.
    id: "focus-explorer",
    label: "Focus Explorer",
    shortcut: { mod: true, shift: true, key: "e" },
    enabled: inWorkspace,
    run: () => {
      showFocusMarks();
      app.focusSidebar("explorer");
    },
  },
  {
    id: "focus-history",
    label: "Focus History",
    shortcut: { mod: true, shift: true, key: "h" },
    enabled: inWorkspace,
    run: () => {
      showFocusMarks();
      app.focusSidebar("history");
    },
  },
  {
    id: "toggle-session",
    label: "Show Session",
    shortcut: { mod: true, key: "j" },
    enabled: inWorkspace,
    checked: () => app.panel === "session",
    run: () => {
      showFocusMarks();
      app.togglePanel("session", focusInPanel());
    },
  },
  {
    id: "toggle-runner",
    label: "Show Runner",
    enabled: inWorkspace,
    checked: () => app.panel === "runner",
    run: () => app.togglePanel("runner", focusInPanel()),
  },
  {
    id: "toggle-problems",
    label: "Show Problems",
    // As in VS Code.
    shortcut: { mod: true, shift: true, key: "m" },
    enabled: inWorkspace,
    checked: () => app.panel === "problems",
    run: () => {
      showFocusMarks();
      app.togglePanel("problems", focusInPanel());
    },
  },
  {
    // The same key on every OS, as in VS Code: ⌘` is macOS's own (the app's next window).
    // Like the other commands that move focus, the Terminal ones turn the focus marks on:
    // nothing is drawn in a Terminal, but this one also puts focus back where it was.
    id: "toggle-terminal",
    label: "Toggle Terminal Panel",
    shortcut: { ctrl: true, key: "`" },
    enabled: inWorkspace,
    checked: () => app.panel === "terminal",
    run: () => {
      showFocusMarks();
      app.toggleTerminalPanel();
    },
  },
  {
    // As in VS Code, and Ctrl itself on macOS like the panel's own key.
    id: "new-terminal",
    label: "New Terminal",
    shortcut: { ctrl: true, shift: true, key: "`" },
    enabled: inWorkspace,
    run: () => {
      showFocusMarks();
      app.newTerminal();
    },
  },
  {
    // Start Agent (ADR-0018): the user's agent in a new Terminal, with no prompt, as if they
    // had typed its command there. ⌘⇧A / Ctrl+Shift+A ("A" for agent): a Ctrl+Shift chord, so
    // it is the app's even in a focused Terminal on Windows and Linux (terminalKeyRoute).
    id: "start-agent",
    label: "Start Agent",
    shortcut: { mod: true, shift: true, key: "a" },
    enabled: inWorkspace,
    run: () => {
      showFocusMarks();
      app.startAgentWithoutPrompt();
    },
  },
  {
    id: "close-terminal",
    label: "Close Terminal",
    enabled: withTerminal,
    run: () => app.terminals.active && app.terminals.close(app.terminals.active),
  },
  {
    id: "next-terminal",
    label: "Next Terminal",
    enabled: withOtherTerminal,
    run: () => {
      showFocusMarks();
      app.stepTerminal(1);
    },
  },
  {
    id: "previous-terminal",
    label: "Previous Terminal",
    enabled: withOtherTerminal,
    run: () => {
      showFocusMarks();
      app.stepTerminal(-1);
    },
  },
  {
    // ⌘K as in Terminal.app, on macOS only (elsewhere Ctrl+K is the shell's) and only
    // from inside a Terminal: anywhere else ⌘K searches. Listed before Search Requests,
    // which the key would otherwise find first.
    id: "clear-terminal",
    label: "Clear Terminal",
    shortcut: { mod: true, key: "k" },
    keysOn: ["mac"],
    keysWhen: () => app.terminals.focused,
    keysNote: "Terminal focused",
    enabled: withTerminal,
    run: () => app.terminals.active?.clear(),
  },
  { id: "clear-session", label: "Clear Session…", enabled: inWorkspace, run: () => void app.clearSession() },
  zoomStep("zoom-in", "Zoom In", zoomIn, {
    shortcut: { mod: true, key: "=" },
    // ⌘+ on a US keyboard is ⇧=; other layouts need Shift for = or have a + of their own, as the keypad does.
    aliases: [
      { mod: true, key: "+" },
      { mod: true, shift: true, key: "+" },
      { mod: true, shift: true, key: "=" },
    ],
  }),
  zoomStep("zoom-out", "Zoom Out", zoomOut, { shortcut: { mod: true, key: "-" } }),
  {
    id: "zoom-reset",
    label: "Actual Size",
    shortcut: { mod: true, key: "0" },
    enabled: () => withSettings() && app.zoom !== ACTUAL_SIZE,
    run: () => void app.updateSettings({ zoom: ACTUAL_SIZE }),
  },
  {
    id: "search",
    label: "Search Requests",
    shortcut: { mod: true, key: "p" },
    aliases: [{ mod: true, key: "k" }],
    enabled: inWorkspace,
    // The search box is in the sidebar.
    run: () => {
      app.showSidebar();
      app.searchFocusWanted = true;
    },
  },
  {
    id: "choose-environment",
    label: "Choose Environment",
    shortcut: { mod: true, alt: true, key: "e" },
    enabled: inWorkspace,
    run: () => app.chooseEnvironment(),
  },
  {
    id: "manage-environments",
    label: "Manage Environments…",
    shortcut: { mod: true, key: "e" },
    enabled: inWorkspace,
    run: () => (app.modal = "env"),
  },
  {
    id: "toggle-response-position",
    label: "Toggle Response Position",
    // Not Ctrl+Alt+L: that locks the screen on GNOME.
    shortcut: { mod: true, alt: true, key: "r" },
    enabled: withSettings,
    run: () => moveResponse(otherResponsePosition(app.responsePosition)),
  },
  responsePositionChoice("response-right", "horizontal"),
  responsePositionChoice("response-below", "vertical"),
  themeChoice("theme-system", "System", "system"),
  themeChoice("theme-light", "Light", "light"),
  themeChoice("theme-dark", "Dark", "dark"),
  explorerUndo(editCommand("undo", "Undo")),
  editCommand("redo", "Redo"),
  editCommand("cut", "Cut"),
  editCommand("copy", "Copy"),
  editCommand("paste", "Paste"),
  editCommand("select-all", "Select All"),
  {
    // ⌥⌘/ · Ctrl+Alt+/, one key on every OS. Not ⌘?: macOS takes ⇧⌘/ system-wide
    // for "Show Help menu" (the Help search), so it never reaches the app. ⌘/ · Ctrl+/
    // stays the editors' Toggle comment. While the window is open its own key closes
    // it (KeyboardShortcutsModal.svelte): no command runs under a modal.
    id: "keyboard-shortcuts",
    label: "Keyboard Shortcuts",
    shortcut: { mod: true, alt: true, key: "/" },
    enabled: always,
    run: () => (app.modal = "shortcuts"),
  },
  { id: "about", label: "About HttpDesk", enabled: always, run: () => (app.modal = "about") },
  { id: "documentation", label: "Documentation", enabled: always, run: () => void openLink(DOCUMENTATION_URL) },
  { id: "release-notes", label: "Release Notes", enabled: always, run: () => void openLink(RELEASE_NOTES_URL) },
  { id: "report-issue", label: "Report an Issue", enabled: always, run: () => void reportIssue() },
];

const byId = new Map(COMMANDS.map((c) => [c.id, c]));

/** The command with this id. */
export function command(id: CommandId): Command {
  return byId.get(id)!;
}

/** Every registered command, in table order. */
export function allCommands(): readonly Command[] {
  return COMMANDS;
}

/** Whether `id` names a registered command (a menu event carries any string). */
export function isCommandId(id: string): id is CommandId {
  return byId.has(id as CommandId);
}

/**
 * Whether a command can run now. Under a modal or dialog no app command runs
 * (only Escape acts there, and Modal.svelte handles it), except the few that
 * act on the window like its close button does. Reactive: the native menu's
 * greyed-out state follows it.
 */
export function canRun(id: CommandId): boolean {
  const cmd = command(id);
  return (!!cmd.underModal || !modalOpen()) && cmd.enabled();
}

/** Runs a command if it can run now. True if it ran. */
export function runCommand(id: CommandId): boolean {
  if (!canRun(id)) return false;
  command(id).run();
  return true;
}

/**
 * How a command's shortcut reads on the current OS ("⌘S", "Ctrl+S"), for
 * hints. Taken from the registry, so a hint can't disagree with the key that
 * runs the command.
 */
export function shortcutHint(id: CommandId): string {
  const s = command(id).shortcut;
  return s ? formatShortcut(s) : "";
}

/** The command a key press is the shortcut of, on the current OS. */
export function commandForKey(e: KeyPress): Command | undefined {
  const os = currentOS();
  return COMMANDS.find(
    (c) => (!c.keysOn || c.keysOn.includes(os)) && [c.shortcut, ...(c.aliases ?? [])].some((s) => s && matchesShortcut(e, s, os)) && (!c.keysWhen || c.keysWhen()),
  );
}

/**
 * The global shortcut handler. A key that is some command's shortcut is
 * always swallowed, so the macOS menu never runs it a second time
 * (ADR-0005), and runs the command only if it can run now.
 */
export function handleCommandKey(e: KeyboardEvent): void {
  const cmd = commandForKey(e);
  if (!cmd) return;
  e.preventDefault();
  runCommand(cmd.id);
}
