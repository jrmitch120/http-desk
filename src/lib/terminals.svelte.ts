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
import { useWebgl } from "./terminalRenderer";
import { cleanTitle, terminalTab, type TerminalTab } from "./terminalTab";
import type { SendOrigin } from "./types";

/** What the Terminals need from the app (the store). */
export interface TerminalsHost {
  /** The open workspace's folder: where a new Terminal starts. */
  root(): string | null;
  /** The last Terminal ended: the Terminal panel has nothing to show. */
  emptied(): void;
  /** Something a Terminal was asked to do failed (a link that couldn't be opened). */
  failed(message: string): void;
  /** A Terminal was started in the workspace. */
  started(): void;
}

/** Ask agent and Start Agent (ADR-0018): the Agent command a new Terminal's shell types, and the prompt it types it with. */
export interface AgentStart {
  /** The Agent command as the user chose it, `{prompt}` where the prompt goes. */
  command: string;
  /** Null for Start Agent: the command is typed without its prompt (`withoutPrompt`). */
  prompt: string | null;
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
/**
 * How much output is drawn before the shell side is told (`terminal_ack`). It
 * stops sending when the page is a megabyte behind (`UNDRAWN`,
 * src-tauri/src/terminals.rs), so this is well under that, and enough that a
 * Terminal at a prompt sends nothing.
 */
const ACK_BYTES = 128 * 1024;
/** How often the Terminal the panel shows is asked for its foreground program, for its tab. */
const PROGRAM_POLL_MS = 1500;
/** The other Terminals are asked every this many times, for the bottom bar's item. */
const OTHERS_EVERY = 2;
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

/** Whether a Terminal's foreground program can be seen: on macOS and Linux, not on Windows. */
const foregroundSeen = () => currentOS() !== "windows";

/** Typed text goes to the shell as UTF-8. */
const TEXT = new TextEncoder();

/** One Terminal: a shell in `cwd`, and the emulator that shows it. */
export class Terminal {
  /** The shell's name (`zsh`), once it has started. */
  shell = $state<string | null>(null);
  /**
   * The program running in the foreground (`claude`), as last asked
   * (`refreshProgram`); null while only the shell is. Always null on Windows.
   */
  program = $state<string | null>(null);
  /**
   * The Terminal name the user gave it (GLOSSARY "Terminal name"), or null. Only
   * the user sets or clears it (`rename`); it goes with the Terminal and is never
   * written anywhere.
   */
  name = $state<string | null>(null);
  /**
   * The last Terminal title a program in it set (GLOSSARY "Terminal title"),
   * cleaned (`cleanTitle`), or null. Where the foreground can be seen, it is
   * dropped once only the shell runs again, or a program other than the one that
   * set it does.
   */
  terminalTitle = $state<string | null>(null);
  /** How many times programs have set a title: a foreground question asked before the latest doesn't drop it. */
  private titleChanges = 0;
  /** The program that set the Terminal title: the first one a foreground question asked since the title found; null: not known yet. */
  private titledBy: string | null = null;
  /** Holds the emulator. The Terminal panel puts it in its body while it shows this Terminal. */
  readonly element: HTMLDivElement = document.createElement("div");
  private readonly xterm: Xterm;
  private readonly fit = new FitAddon();
  /** Output is one UTF-8 stream: a character split between two messages is put back together. */
  private readonly decoder = new TextDecoder("utf-8");
  /** The Terminal's id on the shell side (src-tauri/src/terminals.rs), while its shell runs. */
  private id: number | null = null;
  /** The Terminal's id on the shell side, while its shell runs: what a command forwarded from it names it by (ADR-0016). */
  get shellId(): number | null {
    return this.id;
  }
  private started = false;
  private disposed = false;
  /** The size the shell was last told. */
  private told = { cols: 0, rows: 0 };
  /** Typed bytes not yet sent, and whether a write is under way: writes go one at a time, in order. */
  private unsent: number[] = [];
  private writing = false;
  /** How many bytes of output the emulator has drawn since the shell side was last told. */
  private drawn = 0;
  private resizes: ResizeObserver | null = null;
  /** Whether any of the Terminal's text is selected. */
  hasSelection = $state(false);

  constructor(
    readonly cwd: string,
    /**
     * Its Terminal number: 1, 2, 3… in the order the window's Terminals started,
     * never given again while the workspace is open (`Terminals.add`). Its tab shows it
     * while it has no Terminal name, and a Terminal send names it by it then. Not the
     * shell's id for it, which counts every window's Terminals.
     */
    readonly number: number,
    private readonly ended: (terminal: Terminal) => void,
    /** Told when something asked of the Terminal failed. */
    failed: (message: string) => void,
    /** Ask agent (ADR-0018): what the shell types into it once it has started. None for an ordinary Terminal. */
    private readonly agent: AgentStart | null = null,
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
    this.xterm.onData((data) => this.type(TEXT.encode(data)));
    // What isn't text: a mouse report whose coordinates are bytes above 127. One byte a character.
    this.xterm.onBinary((data) => this.type(Uint8Array.from(data, (byte) => byte.charCodeAt(0))));
    this.xterm.onResize(() => this.tellSize());
    this.xterm.onSelectionChange(() => (this.hasSelection = this.xterm.hasSelection()));
    this.xterm.onTitleChange((title) => this.takeTitle(title));
  }

  /**
   * Shows the Terminal in `container` (the Terminal panel's body), sized to it, and
   * keeps it sized as the container changes. The first time, this starts the shell,
   * at the size the emulator has there. Its foreground program is asked for now,
   * for its tab.
   */
  attach(container: HTMLElement): void {
    container.appendChild(this.element);
    if (!this.xterm.element) {
      this.xterm.open(this.element);
      useWebgl(this.xterm);
      // The emulator's own input, drawn by xterm.js: like every text field of the app's, the OS leaves it alone.
      for (const [name, value] of Object.entries(textFieldAttrs)) this.xterm.textarea?.setAttribute(name, String(value));
    }
    this.fit.fit();
    this.resizes = new ResizeObserver(() => this.fit.fit());
    this.resizes.observe(container);
    if (!this.started) void this.start();
    else void this.refreshProgram();
  }

  /** Whether the Terminal panel is showing this Terminal. */
  get showing(): boolean {
    return this.resizes !== null;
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

  /**
   * What its screen shows: its size in cells, and its text, a row a line (a row
   * the line above wrapped onto joined to it), trailing blanks left off. For the
   * browser tests (`__mock.terminalScreen`): the WebGL renderer draws no text in the DOM.
   */
  get screen(): { cols: number; rows: number; text: string } {
    const { cols, rows, buffer } = this.xterm;
    let text = "";
    for (let row = 0; row < rows; row++) {
      const line = buffer.active.getLine(buffer.active.viewportY + row);
      if (!line) break;
      text += (row > 0 && !line.isWrapped ? "\n" : "") + line.translateToString(true);
    }
    return { cols, rows, text };
  }

  /**
   * The last `count` lines of its output, blank ones at the end left off, wherever it is
   * scrolled to (a wrapped line counts once): what the Terminal panel's preview shows.
   */
  lastLines(count: number): string {
    const buffer = this.xterm.buffer.active;
    const lines: string[] = [];
    let rest = "";
    for (let row = buffer.length - 1; row >= 0 && lines.length < count; row--) {
      const line = buffer.getLine(row);
      if (!line) continue;
      const text = line.translateToString(false) + rest;
      rest = line.isWrapped ? text : "";
      if (!line.isWrapped && (lines.length || text.trimEnd())) lines.unshift(text.trimEnd());
    }
    return lines.join("\n");
  }

  /** What the Terminal's tab says, and its tooltip (`terminalTab`). */
  get tab(): TerminalTab {
    return terminalTab({ number: this.number, name: this.name, title: this.terminalTitle, program: this.program, shell: this.shell, foregroundSeen: foregroundSeen() });
  }

  /** What the Terminal's tab says: its Terminal name, else its Terminal title, else the program running in it, else its shell's name. */
  get label(): string {
    return this.tab.text;
  }

  /** Gives the Terminal the name `name`, trimmed; empty (or only spaces) clears its Terminal name. */
  rename(name: string): void {
    this.name = name.trim() || null;
  }

  /**
   * Asks the shell side which program is in the foreground now, and resolves with
   * it (null: only the shell, or no shell). `program` and `label` follow. Where
   * the foreground can be seen, the shell running again, or a program other than
   * the one that set it, drops the Terminal title, so it doesn't stay with the
   * next program.
   */
  async refreshProgram(): Promise<string | null> {
    const id = this.id;
    if (id === null) return (this.program = null);
    const titleChanges = this.titleChanges;
    const program = await api.terminalForeground(id).catch(() => null);
    // Meanwhile the shell may have gone.
    this.program = this.id === id ? program : null;
    // A title set while this was being asked is left to the question it asked itself.
    if (foregroundSeen() && this.titleChanges === titleChanges) this.keepTitleWhile(this.program);
    return this.program;
  }

  /** `program` runs now (a foreground question asked since the latest title says so): the title stays only while the program that set it does. */
  private keepTitleWhile(program: string | null): void {
    if (program !== null && (this.titledBy ?? program) === program) this.titledBy = program;
    else this.terminalTitle = null;
  }

  /**
   * A program in the Terminal set its title (`raw`, straight from the output).
   * Where the foreground can be seen it is asked for at once, so the tab follows
   * without waiting for the poll: one question at a time, and one more after it
   * if titles came meanwhile.
   */
  private takeTitle(raw: string): void {
    this.terminalTitle = cleanTitle(raw);
    this.titledBy = null;
    this.titleChanges++;
    if (!foregroundSeen()) return;
    if (this.askingAfterTitle) this.askAgainAfterTitle = true;
    else void this.askAfterTitle();
  }

  /** Whether a question asked because of a title is under way (`takeTitle`). */
  private askingAfterTitle = false;
  /** Whether titles came while it was: it is asked once more. */
  private askAgainAfterTitle = false;

  private async askAfterTitle(): Promise<void> {
    this.askingAfterTitle = true;
    do {
      this.askAgainAfterTitle = false;
      await this.refreshProgram();
    } while (this.askAgainAfterTitle);
    this.askingAfterTitle = false;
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
      const { id, shell } = this.agent
        ? await api.terminalStartAgent(this.cwd, cols, rows, this.agent.command, this.agent.prompt, output)
        : await api.terminalStart(this.cwd, cols, rows, output);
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
      const bytes = message.byteLength;
      this.xterm.write(this.decoder.decode(message, { stream: true }), () => this.drew(bytes));
    } else {
      // The shell exited by itself: the shell side has let go of it already.
      this.id = null;
      this.program = null;
      this.ended(this);
    }
  }

  /**
   * The emulator has drawn `bytes` more of the output. The shell side is told in
   * steps: it holds a program back that writes faster than this draws, so output
   * never piles up here.
   */
  private drew(bytes: number): void {
    this.drawn += bytes;
    if (this.drawn < ACK_BYTES || this.id === null) return;
    void api.terminalAck(this.id, this.drawn).catch(() => {});
    this.drawn = 0;
  }

  private type(data: Uint8Array): void {
    for (const byte of data) this.unsent.push(byte);
    this.send();
  }

  /** Sends what was typed since the last write, once that one is done. */
  private send(): void {
    if (this.writing || this.id === null || !this.unsent.length) return;
    const data = this.unsent;
    this.unsent = [];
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
  /** Asks the Terminals which programs they run, while there is a Terminal (`watch`). */
  private poll: ReturnType<typeof setInterval> | null = null;
  private polls = 0;
  /** How many Terminals the workspace has started: the last Terminal number given. */
  private numbered = 0;

  constructor(private readonly host: TerminalsHost) {}

  /** The Terminal whose shell has id `id` on the shell side, if it's still open. */
  withShellId(id: number): Terminal | undefined {
    return this.list.find((t) => t.shellId === id);
  }

  /**
   * What a Terminal send from the Terminal whose shell has id `shellId` is marked
   * with (ADR-0016): its Terminal number and its Terminal name now. Neither when the
   * window no longer has it (it closed while the command was on its way).
   */
  origin(shellId: number): SendOrigin {
    const terminal = this.withShellId(shellId);
    return { number: terminal?.number ?? null, name: terminal?.name ?? null };
  }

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
   * With `agent` (Ask agent, ADR-0018), the shell then types that Agent command into
   * it; the Terminal is like any other otherwise. Null with no workspace open.
   */
  add(cwd: string | null = this.host.root(), agent: AgentStart | null = null): Terminal | null {
    if (!cwd) return null;
    // A shell that exits by itself closes its Terminal, whatever its exit code.
    const terminal = new Terminal(cwd, ++this.numbered, (ended) => this.close(ended), (message) => this.host.failed(message), agent);
    terminal.element.addEventListener("focusin", (e) => {
      const from = e.relatedTarget;
      if (from instanceof HTMLElement && !from.closest("[data-panel-area]")) this.focusBefore = from;
    });
    this.list = [...this.list, terminal];
    this.active = terminal;
    this.watch();
    this.host.started();
    return terminal;
  }

  /**
   * The one place the Terminals are asked, now and then, which program each runs
   * (`Terminal.program`: its tab's name, and the bottom bar's Terminal slot). The
   * Terminal the panel shows is asked every 1.5 s; the others, and all of them
   * while the panel is hidden, half as often: the bottom bar's item tells of every
   * Terminal, hidden ones too. Only while there is a Terminal. (A Terminal is also
   * asked when the panel shows it, and all of them before leaving the workspace:
   * `attach`, `running`.)
   */
  private watch(): void {
    if (!this.list.length) {
      if (this.poll !== null) clearInterval(this.poll);
      this.poll = null;
    } else if (this.poll === null) {
      this.poll = setInterval(() => {
        const all = ++this.polls % OTHERS_EVERY === 0;
        for (const terminal of this.list) if (all || terminal.showing) void terminal.refreshProgram();
      }, PROGRAM_POLL_MS);
    }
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
    this.watch();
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
    this.numbered = 0;
    this.watch();
  }
}
