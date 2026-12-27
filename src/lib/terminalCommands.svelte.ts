// Commands programs in Terminals run in the app (ADR-0016). The `httpdesk` CLI
// asks the shell's socket (src-tauri/src/live.rs), which checks the Terminal's
// token and forwards the command here as a `terminal-command` event. The page
// does what it asks, under the rules a menu command runs under (ADR-0005: no
// app command acts while a modal or dialog is on screen), and replies to the
// shell, which hands the reply to the CLI as it is. So everything a Terminal
// does goes through the window's own code and shows in it.
//
// A command can take as long as the user does (a send waits on its dialogs). When
// the program that ran it goes away meanwhile (interrupted, or its Terminal closed),
// the shell says so with a `terminal-command-cancelled` event carrying the command's
// id, and the command stops: its dialog closes and its send is cancelled.
//
// A program can also stop waiting without cancelling (`httpdesk send --wait`, and
// `httpdesk response --wait` waiting for a send to finish): the
// shell keeps the time, and when it runs out asks what the command still waits on
// with a `terminal-command-let-go` event carrying its id. A command that waits on the
// user or a server says so (`Waited.pending`), and that pending reply is the
// program's answer. The command carries on (a Pending send); the reply it gives when
// it finishes goes to the shell as usual, which drops it: no one waits for it.
//
// The message, the reply and the error codes are the protocol's
// (crates/httpdesk-core/src/live.rs); sample messages and replies both sides'
// tests read are in crates/httpdesk-core/tests/fixtures/forwarded-commands.json.
import { listen } from "@tauri-apps/api/event";
import { api } from "./api";
import { displayName } from "./http";
import { modalOpen } from "./modal.svelte";
import { app } from "./store.svelte";
import { isRequestTab } from "./tabView";
import { addressedRequest, workspaceFile } from "./terminalAddress.svelte";
import { Refusal, StillPending, type Pending, type TerminalErrorCode } from "./terminalRefusal";
import { run, runner } from "./terminalRun.svelte";
import { response, send } from "./terminalSend.svelte";

export { Refusal, type Pending, type TerminalErrorCode };

/** A command as the shell forwards it. */
export interface ForwardedCommand {
  /** The shell's number for this command: the reply carries it back. */
  id: number;
  /** The Terminal whose program ran the command, by the shell's id for it (`Terminal.shellId`, not its Terminal number). */
  terminal: { id: number };
  /** The command's name (`status`). */
  command: string;
  args: Record<string, unknown>;
}

/** What the page answers a forwarded command with: its result, why it wasn't done, or (let go of before it finished) what it still waits on. */
export type TerminalReply = { result: unknown } | { error: { code: TerminalErrorCode; message: string; sent?: unknown } } | { pending: Pending };


/**
 * What a command under way tells its dispatcher. `pending`, once the command sets it,
 * answers what the command waits on now, or null when it waits on nothing that can
 * take long (it is about to reply): asked when the shell lets go of the command.
 */
export interface Waited {
  pending?: () => Pending | null;
}

/**
 * What a command is run with beside its arguments: the Terminal it came `from`;
 * `stopped`, which aborts when the program that ran it no longer waits for the answer
 * and it is to stop; and `waited`, where it says what it waits on, for when the
 * program stops waiting and it isn't to stop.
 */
export interface CommandRun {
  from: ForwardedCommand["terminal"];
  stopped: AbortSignal;
  waited: Waited;
}

/** Does one command and returns its result (any JSON), or throws a `Refusal`. */
type TerminalCommand = (args: Record<string, unknown>, run: CommandRun) => unknown | Promise<unknown>;

/** `httpdesk status`: what the window has open. */
function status() {
  const tab = app.activeTab;
  const request = app.requestFor(tab);
  const environment = app.envName;
  return {
    workspace: app.root,
    environment,
    production: environment !== null && app.environmentSettings(environment).production === true,
    // A file view has no request of its own.
    tab: tab && { file: tab.path, request: isRequestTab(tab) && request ? displayName(request) : null },
    trusted: app.trusted,
  };
}

/**
 * `httpdesk open`: shows the user a request (`{ file, request }`: its tab, focused if
 * open, else opened as the Preview tab), a file at a line (`{ file, line }`: the file
 * view, the same way) or the Problems panel (`{ panel: "problems" }`). Answers what it
 * showed. Never closes anything, and leaves focus where it is (in the Terminal, most
 * likely).
 */
async function open(args: Record<string, unknown>) {
  if (args.panel === "problems") {
    app.panel = "problems";
    return { panel: "problems" };
  }
  if ("line" in args) {
    const line = args.line;
    if (typeof line !== "number" || !Number.isInteger(line) || line < 1) throw new Refusal("bad-arguments", "A line is a whole number from 1.");
    const path = await workspaceFile(args);
    await app.openFileView(path, { line }, { preview: true });
    return { file: path, line };
  }
  if ("request" in args) {
    const found = await addressedRequest(args);
    await app.openRequest(found.path, { key: found.key }, { preview: true });
    return { file: found.path, request: found.name };
  }
  throw new Refusal("bad-arguments", "open shows a request, a file at a line or the Problems panel.");
}

/** One entry of `httpdesk problems`: `httpdesk check`'s shape, its file absolute (the CLI shows it from where it runs). */
export interface ListedProblem {
  file: string;
  line: number;
  column: number;
  severity: "error" | "warning" | "note";
  code: string;
  editor?: string;
  message: string;
}

/**
 * `httpdesk problems`: what the Problems panel lists, in its order, once the edits made
 * so far are read (open documents as the app has them, unsaved edits included). A
 * Portability note has the severity the panel gives it (Settings → Portability) and, as
 * it has no column, column 1, as `check` gives it.
 */
async function problems(): Promise<ListedProblem[]> {
  const files = await app.problems.current();
  return files.flatMap((f) =>
    f.entries.map(({ line, column, tone, code, editor, message }) => ({ file: f.path, line, column: column ?? 1, severity: tone, code, ...(editor ? { editor } : {}), message })),
  );
}

/** Every command a Terminal can run, by the name the CLI sends. */
const COMMANDS = new Map<string, TerminalCommand>([
  ["status", status],
  ["open", open],
  ["problems", problems],
  ["send", send],
  ["response", response],
  ["run", run],
  ["runner", runner],
]);

/**
 * The commands that only read what the window has. They are answered while the window
 * shows a dialog a Terminal send waits on, which isn't a modal of the window's own;
 * the others would change the window under the question the user is reading.
 */
const READS = new Set(["status", "problems", "response", "runner"]);

/**
 * The commands about the Run (`run`, `runner`). While a Run is going or asking its
 * questions, whoever started it, they are answered behind any modal: `runner` reports
 * it and `run` is refused as a Run in progress, both at once and changing nothing.
 */
const ABOUT_THE_RUN = new Set(["run", "runner"]);

/**
 * Why command `name` can't run now, or null when it can: the window is still
 * starting, has no workspace, or shows a modal or dialog (as `canRun` has it for
 * menu commands), but for the exceptions `READS` and `ABOUT_THE_RUN` make. Asked when
 * a command arrives, never while it runs: its own dialogs don't stop it.
 */
function notReady(name: string): string | null {
  if (app.starting || !app.root) return "HttpDesk isn't ready: its window is still loading. Try again.";
  if (!modalOpen()) return null;
  if (ABOUT_THE_RUN.has(name) && app.runnerStore.busy) return null;
  if (!app.dialogAskedByTerminal) return "HttpDesk isn't ready: its window is showing a dialog. Try again once it's closed.";
  if (READS.has(name)) return null;
  if (app.dialog?.run) return "HttpDesk isn't ready: its window is asking the user about a Run a Terminal asked for. Try again once that is answered.";
  return "HttpDesk isn't ready: its window is asking the user about a request a Terminal is sending. Try again once that is answered.";
}

/** The commands under way, by id: what stops each when the shell says its program has gone, and what each says it waits on. */
const running = new Map<number, { stop: AbortController; waited: Waited }>();

/** The shell says the program that ran command `id` no longer waits for it: the command stops, if it is still under way. */
export function cancelTerminalCommand(id: number): void {
  running.get(id)?.stop.abort();
}

/**
 * The shell says the wait of command `id` ran out: what the command still waits on,
 * for the pending reply. Null when it is over, or about to reply (the reply itself
 * is the answer then). The command isn't stopped.
 */
export function letGoOfTerminalCommand(id: number): Pending | null {
  return running.get(id)?.waited.pending?.() ?? null;
}

/** Does the forwarded command `message` if it can run now, and returns the reply for the shell. */
export async function runTerminalCommand(message: ForwardedCommand): Promise<TerminalReply> {
  const refuse = (code: TerminalErrorCode, text: string): TerminalReply => ({ error: { code, message: text } });
  const busy = notReady(message.command);
  if (busy) return refuse("not-ready", busy);
  const command = COMMANDS.get(message.command);
  if (!command) return refuse("unknown-command", `HttpDesk has no command ${message.command}.`);
  const stop = new AbortController();
  const waited: Waited = {};
  running.set(message.id, { stop, waited });
  try {
    return { result: await command(message.args ?? {}, { from: message.terminal, stopped: stop.signal, waited }) };
  } catch (e) {
    if (e instanceof Refusal) return e.sent === undefined ? refuse(e.code, e.message) : { error: { code: e.code, message: e.message, sent: e.sent } };
    if (e instanceof StillPending) return { pending: e.pending };
    throw e;
  } finally {
    running.delete(message.id);
  }
}

/** Starts taking the commands the shell forwards, for the life of the page. */
export async function startTerminalCommands(): Promise<void> {
  await listen<ForwardedCommand>("terminal-command", ({ payload: message }) => {
    // Said first: the shell then waits for the reply however long the command takes
    // (it gives up on a page that says nothing).
    api.terminalCommandAccepted(message.id).catch(() => {});
    runTerminalCommand(message)
      .catch((e): TerminalReply => {
        console.warn(`Terminal command ${message.command} failed`, e);
        // The command is this build's and it broke: nothing the caller can fix by retrying at once.
        return { error: { code: "blocked", message: `HttpDesk couldn't do that: ${e instanceof Error ? e.message : String(e)}` } };
      })
      .then((reply) => api.terminalCommandReply(message.id, reply))
      .catch((e) => console.warn("terminal_command_reply failed", e));
  });
  await listen<{ id: number }>("terminal-command-cancelled", ({ payload }) => cancelTerminalCommand(payload.id));
  await listen<{ id: number }>("terminal-command-let-go", ({ payload }) => {
    const pending = letGoOfTerminalCommand(payload.id);
    if (pending) api.terminalCommandReply(payload.id, { pending } satisfies TerminalReply).catch((e) => console.warn("terminal_command_reply failed", e));
  });
}
