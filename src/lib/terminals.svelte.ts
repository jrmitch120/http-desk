// The open workspace's Terminals (ADR-0012): shells the user started, each drawn
// by an xterm.js emulator. A Terminal's emulator and its DOM live here, not in the
// Terminal panel (TerminalPanel.svelte), which only shows the active one: hiding
// the panel or switching to another leaves the shell running and its scrollback
// in place. Nothing here is saved: not in the Layout, not in settings.
import { tick } from "svelte";
import { Channel } from "@tauri-apps/api/core";
import { Terminal as Xterm, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { api, errorMessage, type TerminalOutput } from "./api";
import { readClipboard, writeClipboard } from "./clipboard";
import type { EditActions } from "./editMenu";
import { currentOS } from "./platform";
import { terminalEditKey, terminalKeyRoute } from "./terminalKeys";
import { textFieldAttrs } from "./textField";
import { terminalLinks } from "./terminalLinks";

/** What the Terminals need from the app (the store). */
export interface TerminalsHost {
  /** The open workspace's folder: where a new Terminal starts. */
  root(): string | null;
  /** The last Terminal ended: the Terminal panel has nothing to show. */
  emptied(): void;
  /** Something a Terminal was asked to do failed (a link that couldn't be opened). */
  failed(message: string): void;
}

/** Emulators' Terminals, by the element that holds each: which Terminal an element is in. */
const terminalsByElement = new WeakMap<Element, Terminal>();

/** The Terminal `el` is in (its emulator's input, when it has keyboard focus), if any. */
export function terminalAt(el: EventTarget | null): Terminal | null {
  const holder = el instanceof Element ? el.closest(".terminal-emulator") : null;
  return (holder && terminalsByElement.get(holder)) ?? null;
}

/**
 * Whether a key the Terminal takes may keep its default: the ones that type. A
 * character reaches the emulator through the events that follow its keydown, so
 * preventing that would lose it (Ctrl+Alt is AltGr; "Dead" and "Process" are
 * a character being composed).
 */
function types(e: KeyboardEvent): boolean {
  return e.isComposing || (!(e.ctrlKey || e.metaKey) && e.key !== "Escape") || (e.ctrlKey && e.altKey);
}

const SCROLLBACK = 10_000;
/** The editors' size (src/lib/codemirror/setup.ts). App zoom scales the webview, so this with it. */
const FONT_SIZE = 12.5;

const ANSI = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"] as const;

/** The Terminal colours of the theme now in effect (the `--term-*` variables, src/app.css). */
function themeColors(): ITheme {
  const style = getComputedStyle(document.documentElement);
  const color = (name: string) => style.getPropertyValue(`--term-${name}`).trim() || undefined;
  const theme: Record<string, string | undefined> = {
    background: color("bg"),
    foreground: color("fg"),
    cursor: color("cursor"),
    cursorAccent: color("bg"),
    selectionBackground: color("selection"),
  };
  for (const name of ANSI) {
    theme[name] = color(name);
    theme[`bright${name[0].toUpperCase()}${name.slice(1)}`] = color(`bright-${name}`);
  }
  return theme;
}

/** What a Terminal's tab says before its shell has started, or when it couldn't. */
const UNNAMED = "Terminal";

/** One Terminal: a shell in `cwd`, and the emulator that shows it. */
export class Terminal {
  /** The shell's name (`zsh`), once it has started. */
  shell = $state<string | null>(null);
  /**
   * The program running in the foreground (`claude`), as last asked
   * (`refreshProgram`); null while only the shell is. Always null on Windows.
   */
  program = $state<string | null>(null);
  /** Holds the emulator. The Terminal panel puts it in its body while it shows this Terminal. */
  readonly element: HTMLDivElement = document.createElement("div");
  private readonly xterm: Xterm;
  private readonly fit = new FitAddon();
  /** Output is one UTF-8 stream: a character split between two messages is put back together. */
  private readonly decoder = new TextDecoder("utf-8");
  /** The shell's id in the app's shell (src-tauri/src/terminals.rs), while it runs. */
  private id: number | null = null;
  private started = false;
  private disposed = false;
  /** The size the shell was last told. */
  private told = { cols: 0, rows: 0 };
  /** Typed text not yet sent, and whether a write is under way: writes go one at a time, in order. */
  private unsent = "";
  private writing = false;
  private resizes: ResizeObserver | null = null;
  /** Whether any of the Terminal's text is selected. */
  hasSelection = $state(false);

  constructor(
    readonly cwd: string,
    private readonly ended: (terminal: Terminal) => void,
    /** Told when something asked of the Terminal failed. */
    failed: (message: string) => void,
  ) {
    this.element.className = "terminal-emulator";
    terminalsByElement.set(this.element, this);
    this.xterm = new Xterm({
      fontFamily: getComputedStyle(document.documentElement).getPropertyValue("--mono").trim(),
      fontSize: FONT_SIZE,
      cursorStyle: "bar",
      cursorBlink: true,
      scrollback: SCROLLBACK,
      theme: themeColors(),
    });
    this.xterm.loadAddon(this.fit);
    this.xterm.loadAddon(terminalLinks(failed));
    // False: the emulator leaves the app's keys alone, and they reach the page's key handler (`handleKey`).
    this.xterm.attachCustomKeyEventHandler((e) => terminalKeyRoute(e, currentOS()) === "terminal");
    this.xterm.onData((data) => this.type(data));
    this.xterm.onResize(() => this.tellSize());
    this.xterm.onSelectionChange(() => (this.hasSelection = this.xterm.hasSelection()));
  }

  /**
   * Shows the Terminal in `container` (the Terminal panel's body), sized to it, and
   * keeps it sized as the container changes. The first time, this starts the shell,
   * at the size the emulator has there.
   */
  attach(container: HTMLElement): void {
    container.appendChild(this.element);
    if (!this.xterm.element) {
      this.xterm.open(this.element);
      // The emulator's own input, drawn by xterm.js: like every text field of the app's, the OS leaves it alone.
      for (const [name, value] of Object.entries(textFieldAttrs)) this.xterm.textarea?.setAttribute(name, String(value));
    }
    this.fit.fit();
    this.resizes = new ResizeObserver(() => this.fit.fit());
    this.resizes.observe(container);
    if (!this.started) void this.start();
  }

  /** Takes the Terminal out of the panel. Its shell keeps running and its output keeps arriving. */
  detach(): void {
    this.resizes?.disconnect();
    this.resizes = null;
    this.element.remove();
  }

  focus(): void {
    this.xterm.focus();
  }

  /** What the Terminal's tab says: the program running in it, else its shell's name. */
  get label(): string {
    return this.program ?? this.shell ?? UNNAMED;
  }

  /**
   * Asks the shell side which program is in the foreground now, and resolves with
   * it (null: only the shell, or no shell). `program` and `label` follow.
   */
  async refreshProgram(): Promise<string | null> {
    const id = this.id;
    if (id === null) return (this.program = null);
    const program = await api.terminalForeground(id).catch(() => null);
    // Meanwhile the shell may have gone.
    return (this.program = this.id === id ? program : null);
  }

  /** Repaints in the colours of the theme now in effect. On screen or not: a hidden Terminal is right when shown. */
  recolor(): void {
    this.xterm.options.theme = themeColors();
  }

  /** Whether keyboard focus is in this Terminal. */
  get focused(): boolean {
    return this.element.contains(document.activeElement);
  }

  /**
   * A key pressed with focus in this Terminal, as the page's key handler gets it
   * (ADR-0005's amendment). True if it was the Terminal's: the app's commands
   * don't get it. A key the Terminal takes has its default prevented even when
   * the emulator did nothing with it, so the macOS menu doesn't run it either;
   * so do Copy, Paste and Select All, which are the Terminal's own here.
   */
  handleKey(e: KeyboardEvent): boolean {
    const os = currentOS();
    if (terminalKeyRoute(e, os) === "terminal") {
      if (!types(e)) e.preventDefault();
      return true;
    }
    const edit = terminalEditKey(e, os);
    if (!edit) return false;
    e.preventDefault();
    if (edit === "copy") this.copy();
    else if (edit === "paste") void this.paste();
    else this.selectAll();
    return true;
  }

  /**
   * Copy, Paste and Select All on this Terminal, as its context menu and Linux's
   * Edit menu offer them (src/lib/editMenu.ts). Its text isn't edited in place,
   * so there's no Undo, Redo or Cut.
   */
  get editActions(): EditActions {
    return {
      copy: { disabled: !this.hasSelection, run: () => this.copy() },
      paste: { disabled: false, run: () => void this.paste() },
      "select-all": { disabled: false, run: () => this.selectAll() },
    };
  }

  /** Copies the selected text, if there is any. */
  copy(): void {
    const text = this.xterm.getSelection();
    if (text) void writeClipboard(text).catch(() => {});
  }

  /** Pastes the clipboard's text as the program expects it (bracketed, if it asked for that). */
  async paste(): Promise<void> {
    const text = await readClipboard().catch(() => "");
    if (text && !this.disposed) this.xterm.paste(text);
  }

  selectAll(): void {
    this.xterm.selectAll();
  }

  /** Clears the screen and the scrollback, keeping the line the cursor is on (the prompt). */
  clear(): void {
    this.xterm.clear();
  }

  /** Ends the Terminal: its shell is killed, and its emulator and scrollback are gone. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.detach();
    this.xterm.dispose();
    if (this.id !== null) void api.terminalClose(this.id).catch(() => {});
    this.id = null;
  }

  private async start(): Promise<void> {
    this.started = true;
    const { cols, rows } = this.xterm;
    this.told = { cols, rows };
    const output = new Channel<TerminalOutput>((message) => this.receive(message));
    try {
      const { id, shell } = await api.terminalStart(this.cwd, cols, rows, output);
      // Ended while its shell was starting.
      if (this.disposed) return void api.terminalClose(id).catch(() => {});
      this.id = id;
      this.shell = shell;
      this.tellSize();
      this.send();
    } catch (e) {
      // The Terminal stays, saying why it has no shell.
      if (!this.disposed) this.xterm.write(`\x1b[31m${errorMessage(e)}\x1b[0m\r\n`);
    }
  }

  private receive(message: TerminalOutput): void {
    if (this.disposed) return;
    if (message instanceof ArrayBuffer) {
      this.xterm.write(this.decoder.decode(message, { stream: true }));
    } else {
      // The shell exited by itself: the shell side has let go of it already.
      this.id = null;
      this.program = null;
      this.ended(this);
    }
  }

  private type(data: string): void {
    this.unsent += data;
    this.send();
  }

  /** Sends what was typed since the last write, once that one is done. */
  private send(): void {
    if (this.writing || this.id === null || !this.unsent) return;
    const data = this.unsent;
    this.unsent = "";
    this.writing = true;
    api
      .terminalWrite(this.id, data)
      .catch(() => {})
      .finally(() => {
        this.writing = false;
        this.send();
      });
  }

  /** Tells the shell the emulator's size, if it changed. */
  private tellSize(): void {
    const { cols, rows } = this.xterm;
    if (this.id === null || (cols === this.told.cols && rows === this.told.rows)) return;
    this.told = { cols, rows };
    void api.terminalResize(this.id, cols, rows).catch(() => {});
  }
}

/** The open workspace's Terminals. */
export class Terminals {
  /** In the order they were started: the order of their tabs. */
  list = $state.raw<Terminal[]>([]);
  /** The one the Terminal panel shows. */
  active = $state.raw<Terminal | null>(null);
  /**
   * Where keyboard focus was before it went into a Terminal, for the panel's
   * command to put it back (never something in the panel area itself).
   */
  focusBefore: HTMLElement | null = null;

  constructor(private readonly host: TerminalsHost) {}

  /**
   * The Terminal panel is showing: starts a Terminal in the workspace folder if
   * there is none. A shell starts only by the user's doing (ADR-0012): this, or `add`.
   */
  ensure(): void {
    if (!this.list.length) this.add();
  }

  /**
   * A new Terminal in `cwd` (the workspace folder if not given), after the others
   * and the active one. Its shell starts when the Terminal panel first shows it.
   * Null with no workspace open.
   */
  add(cwd: string | null = this.host.root()): Terminal | null {
    if (!cwd) return null;
    // A shell that exits by itself closes its Terminal, whatever its exit code.
    const terminal = new Terminal(cwd, (ended) => this.close(ended), (message) => this.host.failed(message));
    terminal.element.addEventListener("focusin", (e) => {
      const from = e.relatedTarget;
      if (from instanceof HTMLElement && !from.closest("[data-panel-area]")) this.focusBefore = from;
    });
    this.list = [...this.list, terminal];
    this.active = terminal;
    return terminal;
  }

  /** Makes the Terminal `by` places after the active one the active one (-1: the one before), going round at the ends. */
  step(by: number): void {
    const at = this.active ? this.list.indexOf(this.active) : -1;
    if (at < 0) return;
    const count = this.list.length;
    this.active = this.list[(((at + by) % count) + count) % count];
  }

  /** Whether keyboard focus is in a Terminal. */
  get focused(): boolean {
    return this.list.some((t) => t.focused);
  }

  /**
   * The page's key handler asks first: a key pressed with focus in a Terminal is
   * the Terminal's unless the Terminal's key rules leave it to the app. True if
   * it was the Terminal's.
   */
  handleKey(e: KeyboardEvent): boolean {
    return terminalAt(e.target)?.handleKey(e) ?? false;
  }

  /** Puts keyboard focus in the active Terminal. */
  focus(): void {
    this.active?.focus();
  }

  /** The effective theme changed (and the page has it): every Terminal takes its colours. */
  recolor(): void {
    for (const terminal of this.list) terminal.recolor();
  }

  /**
   * Ends `terminal`. If it was the active one, the next (else the one before)
   * takes its place, and takes keyboard focus if the panel had it. With none
   * left, the panel has nothing to show.
   */
  close(terminal: Terminal): void {
    const at = this.list.indexOf(terminal);
    if (at < 0) return;
    const focusHere = this.active === terminal && !!document.activeElement?.closest("[data-panel-area]");
    terminal.dispose();
    this.list = this.list.filter((t) => t !== terminal);
    if (this.active === terminal) this.active = this.list[at] ?? this.list.at(-1) ?? null;
    if (!this.list.length) this.host.emptied();
    // Once the panel shows the one that took its place.
    else if (focusHere) void tick().then(() => this.focus());
  }

  /**
   * The programs running in the Terminals now, one for each Terminal that runs
   * one: every Terminal is asked, not only the one showing. Terminals at their
   * shell's prompt aren't in it; on Windows, where a Terminal's program can't be
   * seen, none is.
   */
  async running(): Promise<string[]> {
    const programs = await Promise.all(this.list.map((terminal) => terminal.refreshProgram()));
    return programs.filter((program) => program !== null);
  }

  /** Ends every Terminal: another workspace opened, and they belonged to the last one. */
  reset(): void {
    for (const terminal of this.list) terminal.dispose();
    this.list = [];
    this.active = null;
    this.focusBefore = null;
  }
}
