// Runs (GLOSSARY "Run"): sending a file's, a folder's or the explorer's selected
// requests in order, with the Session carried from each to the next, followed in the
// Runner panel. The page asks what a run needs up front (unanswered Prompt variables,
// the Production confirmation, trust), then the shell runs it (`run_requests`) and
// reports each request's progress (`run-progress`). Also Stop, Run again, Re-run
// failed, the Runner options and exporting the results.
//
// A Terminal run (`httpdesk run`, ADR-0016) is a Run like these, started with
// `runForTerminal`: the same questions (each naming the Terminal), options, panel and
// Stop, but it says how it ended or why it didn't start, and its sends are the
// Terminal's (`run_requests`' `origin`): the shell records each in History, marked
// with the Terminal, as it records a Terminal send. A user's Run records nothing.
// Up front a Terminal run also asks about each new server a value only the Session
// holds would go to (ADR-0016, #386): remembered Prompt answers again, empty, in its
// one Prompt form, and Acquired tokens in one confirmation.
import { save } from "@tauri-apps/plugin-dialog";
import { api, errorMessage, type RequestArgs, type RunExportFormat } from "./api";
import { CANCEL, type DialogAnswer, type DialogAsker, type DialogButton, type DialogField, type DialogState, type SendAsker } from "./dialog";
import { basename, displayName, fileVariables, joinAnd, promptMasked, requestNames, requestPrompts, uid, verbOf } from "./http";
import type { EndedSend, SessionStore } from "./session.svelte";
import { runAskerLine, runTitle } from "./sendOrigin";
import { toSendError } from "./sendError";
import type { Doc, RequestRef, Tab } from "./store.svelte";
import { findNode, requestFiles } from "./tree";
import type { Trust } from "./trust.svelte";
import type { AppSettings, HttpResponse, NewServer, Request, RunnerOptions, RunProgress, RunRequestReport, SendError, SendOrigin, SentRequest, TreeNode } from "./types";

/**
 * Where one request of a run is: waiting its turn, being sent, done (`passed`, or
 * `failed` per GLOSSARY "Run": a failed test, script error, blocked send or network
 * error, never an error status alone), stopped while sending (`cancelled`), or never
 * reached because the run stopped first (`notRun`).
 */
export type RunItemState = "queued" | "sending" | "passed" | "failed" | "cancelled" | "notRun";

/** One request of a run, as the Runner panel lists it. */
export interface RunItem {
  path: string;
  /** The request's key (`_key`), for its test marker and prompt answers. */
  key: string;
  name: string;
  method: string;
  /** Sent from its open tab's unsaved edits rather than the file on disk. */
  unsaved: boolean;
  state: RunItemState;
  /** Its response, kept for the viewer until the run is replaced. */
  response?: HttpResponse;
  /** The environment it is sent with: the one selected as the run started, null where its folders don't define it (ADR-0004). */
  environment: string | null;
  /** The request as sent, masked as History masks it (what `httpdesk response` echoes). */
  sentRequest?: SentRequest;
  /** Why it got no response. */
  error?: SendError;
  /** `error` masked as History masks it: what a Terminal's program is told. */
  maskedError?: SendError;
}

/**
 * What a run runs, as its title says it: files and folders by path, so that it goes by
 * their names after a rename, and anything else ("3 selected requests", a request) in words.
 */
export interface RunSubject {
  parts: (string | { path: string })[];
  /** Only the failed requests of an earlier run of it (Re-run failed). */
  failed?: boolean;
}

/** A run (GLOSSARY "Run") and its results, shown in the Runner panel. */
export interface Runner {
  runId: string;
  /** What was run (`subjectText`): the file's name. A Terminal run's names its Terminal too. */
  title: string;
  /** What the title says was run, for a Run that repeats it. */
  subject: RunSubject;
  items: RunItem[];
  running: boolean;
  /** Each request as an export shows it, from the shell once the run ends (finished or stopped). */
  results?: RunRequestReport[];
  /** The Terminal a Terminal run was started for; none for the user's own. */
  origin?: SendOrigin;
  /** Stop (or its program going away) ended it before it finished; set once it has ended. */
  stopped?: boolean;
}

/** How one user's Run starts. */
export interface RunStart {
  /** Leaves the Runner panel as it is, for a Run started where it can be followed already (the Runner's Panel preview). Otherwise a Run shows the panel. */
  inPlace?: boolean;
}

/** A request a run sends: where it's from, and what `run_requests` gets for it. */
interface RunEntry {
  path: string;
  key: string;
  unsaved: boolean;
  args: Omit<RequestArgs, "environment">;
}

/**
 * A request of a Terminal run that would take a value only the Session holds to a
 * server that value hasn't gone to (ADR-0016): asked about before the run starts.
 */
interface RequestToNewServer {
  entry: RunEntry;
  server: NewServer;
}

/** Who asked for a Terminal run (ADR-0016), and what tells it its program went away. */
export interface TerminalRunAsk {
  origin: SendOrigin;
  /** Aborts when the program no longer waits (interrupted, its Terminal closed): an open question closes as Cancel, a started Run stops as Stop stops it. */
  stopped: AbortSignal;
}

/** Part of what a Terminal run sends: every request of a Request file, one of its requests (by key), or every request under a folder. */
export type RunPart = { file: string; key?: string } | { folder: string };

/**
 * How a Terminal run ended, or why it didn't start: another Run is in progress or
 * asking (`busy`), it has no requests, some have unsaved edits (by name), the user
 * said no to a question (`asked`; `server`: the token confirmation), its program went away before it started
 * (`cancelled`), or it ran (`stopped` when Stop or the program going away ended it).
 */
export type RunOutcome =
  | { kind: "busy" }
  | { kind: "empty" }
  | { kind: "unsaved"; names: string[] }
  | { kind: "declined"; asked: "prompts" | "server" | "production" | "trust" }
  | { kind: "cancelled" }
  | { kind: "ran"; runner: Runner; stopped: boolean };

/** A workspace's Runner options until they're changed: no delay, and failures don't stop a run. */
const DEFAULT_RUNNER_OPTIONS: RunnerOptions = { delayMs: 0, stopOnFailure: false };

/** `subject` in words, each part once: "pets.http", "api, pets.http", "pets.http (failed)". */
function subjectText({ parts, failed }: RunSubject): string {
  const names = [...new Set(parts.map((p) => (typeof p === "string" ? p : basename(p.path))))];
  return names.join(", ") + (failed ? " (failed)" : "");
}

/** The title of a run of `subject`, naming the Terminal that asked for a Terminal run. */
function titleOf(subject: RunSubject, origin?: SendOrigin): string {
  const what = subjectText(subject);
  return origin ? runTitle(what, origin) : what;
}

/** What runs need from the rest of the store. */
export interface RunnerHost {
  readonly root: string | null;
  readonly settings: AppSettings | null;
  readonly envName: string | null;
  readonly tree: TreeNode | null;
  readonly tabs: Tab[];
  readonly docs: Record<string, Doc>;
  /** The requests the Explorer selection stands for, in Explorer order, each once (loading their files). */
  selectionRequests(): Promise<RequestRef[]>;
  readonly session: SessionStore;
  readonly trust: Trust;
  /** Shows the Runner panel. */
  showRunner(): void;
  loadDoc(path: string): Promise<Doc | null>;
  isRequestDirty(path: string, key: string): boolean;
  updateSettings(patch: Partial<AppSettings>): Promise<boolean>;
  /** The environment a request in the file at `path` is sent with, null for none. */
  sentEnvironment(path: string): string | null;
  /** The Protected environment a send of `method` from the file at `path` needs confirming for, if any. */
  guardedEnvironment(path: string, method: string): string | null;
  releaseResponse(response: HttpResponse | undefined): void;
  /** A send of a Terminal run finished: the shell may have recorded it in History. */
  recorded(): void;
  toast(kind: "info" | "success" | "error", message: string): void;
  /** Shows a dialog; `asker` says which of the Run's dialogs it is and, for a Terminal run's, names the Terminal and closes as Cancel when its signal aborts. */
  openDialog(d: Omit<DialogState, "resolve" | "asker">, asker?: DialogAsker): Promise<DialogAnswer>;
  choose(title: string, message: string, buttons: DialogButton[], asker?: DialogAsker): Promise<{ button: string }>;
}

export class RunnerStore {
  constructor(private readonly host: RunnerHost) {}

  /** The last run and its results (the Runner panel), until the next run or workspace. */
  current = $state<Runner | null>(null);

  /** A run is asking its questions, before it starts. */
  private asking = false;

  /** The run asking or under way, settling once it has ended (or not started). */
  private inProgress: Promise<unknown> | null = null;

  /**
   * How to record the way each request of the current run that has started sending
   * ended, as its latest send in the Session (`SessionStore.startSend`), by its index.
   */
  private latestSendEnds = new Map<number, { sentAt: string; end: (ended: EndedSend) => void }>();

  /**
   * The request with key `key` in file `path` of the current run, with the response it
   * got, if that send (run `runId`) is the current run's: what `httpdesk response`
   * reports for a latest send made by a run, until the next run replaces it.
   */
  heldResponse(runId: string, path: string, key: string): (RunItem & { response: HttpResponse }) | undefined {
    const runner = this.current;
    if (runner?.runId !== runId) return undefined;
    return runner.items.find((i): i is RunItem & { response: HttpResponse } => i.path === path && i.key === key && !!i.response);
  }

  /** Whether the current run is sending the request with key `key` in file `path` now. */
  isSending(path: string, key: string): boolean {
    return !!this.current?.items.some((i) => i.path === path && i.key === key && i.state === "sending");
  }

  /** Whether a run is under way. */
  get running(): boolean {
    return !!this.current?.running;
  }

  /** Whether a run is under way or asking its questions before it starts: another can't start (a Terminal run is refused). */
  get busy(): boolean {
    return this.running || this.asking;
  }

  /** Resolves once the run asking or under way, if any, has ended or been declined (`busy` is false again). */
  async settled(): Promise<void> {
    while (this.inProgress) await this.inProgress.catch(() => {});
  }

  /**
   * Runs every request of the file at `path` in order (GLOSSARY "Run"), following it
   * in the Runner panel. Asks first, once each: unanswered Prompt variables, the
   * Production confirmation, and whether to run scripts in an untrusted workspace.
   */
  async runFile(path: string, start?: RunStart) {
    const doc = await this.host.loadDoc(path);
    if (!doc) return;
    await this.run({ parts: [{ path }] }, this.entries(path, doc), { start });
  }

  /**
   * Runs every request of every `.http` file under the folder at `path`, subfolders
   * included, in the order the explorer shows them; each file's requests in file
   * order. Global variables and cookies carry from file to file; Request variables
   * don't, since they belong to their file. Asks first as `runFile` does.
   */
  async runFolder(path: string) {
    const { tree } = this.host;
    const folder = tree && findNode(tree, path);
    if (!folder) return;
    await this.run({ parts: [{ path }] }, await this.entriesOf(requestFiles(folder)));
  }

  /**
   * A Terminal run (ADR-0016): runs the requests of `parts` in their order, each
   * request once, at its first place, as a Run the user starts runs (the same
   * questions, Runner options, panel and Stop), titled `subject` and the Terminal that
   * asked. Each question names that Terminal. Unlike the user's Run, it neither sends
   * unsaved edits nor waits its turn: it says why it didn't start (`RunOutcome`), or
   * how it ended. `ask.stopped` aborting closes its question or stops it.
   */
  async runForTerminal(subject: RunSubject, parts: RunPart[], ask: TerminalRunAsk): Promise<RunOutcome> {
    if (this.busy) return { kind: "busy" };
    const entries: RunEntry[] = [];
    const { tree } = this.host;
    for (const part of parts) {
      const folder = "folder" in part && tree ? findNode(tree, part.folder) : undefined;
      const found =
        "folder" in part
          ? await this.entriesOf(folder ? requestFiles(folder) : [])
          : await this.entriesOf([part.file], (_, key) => part.key === undefined || key === part.key);
      for (const entry of found) if (!entries.some((e) => e.path === entry.path && e.key === entry.key)) entries.push(entry);
    }
    const unsaved = entries.filter((e) => this.host.isRequestDirty(e.path, e.key));
    if (unsaved.length) return { kind: "unsaved", names: unsaved.map((e) => displayName(e.args.request)) };
    return this.run(subject, entries, { ask });
  }

  /**
   * Runs the requests the Explorer selection stands for (`selectionRequests`: picked
   * requests, and every request in picked files and folders), across files if need be,
   * in the order the explorer shows them, each once. Asks first as `runFile` does.
   */
  async runSelection() {
    const picked = await this.host.selectionRequests();
    const paths = [...new Set(picked.map((r) => r.path))];
    const entries = await this.entriesOf(paths, (path, key) => picked.some((r) => r.path === path && r.key === key));
    await this.run({ parts: [`${entries.length} selected ${entries.length === 1 ? "request" : "requests"}`] }, entries);
  }

  /** Stops the run, its request in flight included. */
  async stop() {
    if (this.current?.running) await api.cancelRequest(this.current.runId);
  }

  /** The open workspace's Runner options (the delay, stop on first failure). */
  get options(): RunnerOptions {
    const { root, settings } = this.host;
    return { ...DEFAULT_RUNNER_OPTIONS, ...(root ? settings?.runnerOptions?.[root] : undefined) };
  }

  /** Changes the open workspace's Runner options, remembered for its next runs. */
  async setOptions(patch: Partial<RunnerOptions>): Promise<boolean> {
    const { root, settings } = this.host;
    if (!root || !settings) return false;
    return this.host.updateSettings({ runnerOptions: { ...settings.runnerOptions, [root]: { ...this.options, ...patch } } });
  }

  /** Whether the last run has finished with failed requests to re-run. */
  get canRerunFailed(): boolean {
    const runner = this.current;
    return !!runner && !runner.running && runner.items.some((i) => i.state === "failed");
  }

  /**
   * Re-runs the last run's failed requests, in order, as a new run with the Session as
   * it is now (nothing is rolled back). Each is read again, from its open tab or its
   * file, as any run reads it, so a fix made since is what's sent.
   */
  async rerunFailed(start?: RunStart) {
    const runner = this.current;
    if (!runner || !this.canRerunFailed) return;
    const failed = runner.items.filter((i) => i.state === "failed");
    await this.run({ ...$state.snapshot(runner.subject), failed: true }, await this.entriesAgain(failed), { start });
  }

  /**
   * Repeats the last run, whoever started it, as a new run of the user's: its own
   * requests, whatever they were picked by (a file, a folder, a selection, its
   * failures), in the same order, each read again as `rerunFailed` reads it.
   */
  async runAgain(start?: RunStart) {
    const runner = this.current;
    if (!runner || runner.running) return;
    await this.run($state.snapshot(runner.subject), await this.entriesAgain(runner.items), { start });
  }

  /** The requests of `items` as they are now, in order; one that is gone is left out. */
  private async entriesAgain(items: RunItem[]): Promise<RunEntry[]> {
    const now = await this.entriesOf([...new Set(items.map((i) => i.path))]);
    const byKey = new Map(now.map((e) => [e.key, e]));
    return items.flatMap((i) => byKey.get(i.key) ?? []);
  }

  /**
   * Exports the ended run's results as JUnit XML or JSON to a file the user picks.
   * The shell writes them as it reported them: no response body, no Secret value.
   */
  async export(format: RunExportFormat) {
    const runner = this.current;
    if (!runner?.results || runner.running) return;
    const [name, extension] = format === "junit" ? ["JUnit XML", "xml"] : ["JSON", "json"];
    const path = await save({ defaultPath: `${runner.title} results.${extension}`, filters: [{ name, extensions: [extension] }] });
    if (!path) return;
    try {
      await api.exportRun($state.snapshot(runner.results), format, path);
      this.host.toast("success", `Run results exported to ${path}`);
    } catch (e) {
      this.host.toast("error", errorMessage(e));
    }
  }

  /** Applies a `run-progress` event to the run it belongs to; one for a replaced run only lets go of its response. */
  onProgress(p: RunProgress) {
    const { session } = this.host;
    const item = this.current?.runId === p.runId ? this.current.items[p.index] : undefined;
    if (!item) {
      if (p.state === "sent") this.host.releaseResponse(p.response);
      return;
    }
    const runId = p.runId;
    // The shell recorded a Terminal run's send in History if anything went out.
    if (p.state !== "sending" && this.current?.origin) this.host.recorded();
    switch (p.state) {
      case "sending":
        item.state = "sending";
        // From here it is the request's latest send (`httpdesk response` reports it).
        this.latestSendEnds.set(p.index, { sentAt: new Date().toISOString(), end: session.startSend(item.path, item.key) });
        break;
      case "sent":
        item.state = p.failed ? "failed" : "passed";
        item.response = p.response;
        if (p.sentRequest) item.sentRequest = p.sentRequest;
        this.endLatestSend(p.index, (sentAt) => ({ kind: "sent", runId, response: p.response, environment: item.environment, sentAt }));
        session.markTests(item.key, p.response.tests);
        // Its exchange, Global variables and cookies are now the Session's latest.
        session.version++;
        session.noteExchange(item.path, item.key, this.host.docs[item.path]?.file.requests.find((r) => r._key === item.key));
        break;
      case "failed": {
        item.state = "failed";
        const error = (item.error = toSendError(p.error));
        if (p.maskedError) item.maskedError = p.maskedError;
        this.endLatestSend(p.index, (sentAt) => ({ kind: "failed", runId, error, maskedError: p.maskedError ?? null, sentRequest: p.sentRequest ?? null, environment: item.environment, sentAt }));
        session.clearTestMark(item.key);
        // A pre-request script that failed may have set Global variables first.
        session.version++;
        break;
      }
      case "cancelled":
        item.state = "cancelled";
        this.endLatestSend(p.index, () => ({ kind: "cancelled", runId }));
        break;
    }
  }

  /** Records how the current run's request at `index`, sent at `sentAt`, ended, as its latest send. */
  private endLatestSend(index: number, ended: (sentAt: string) => EndedSend) {
    const sending = this.latestSendEnds.get(index);
    sending?.end(ended(sending.sentAt));
    this.latestSendEnds.delete(index);
  }

  /** After the app renamed or moved a file or folder: the run's requests, and what its title names, are where `remap` says. */
  moved(remap: (path: string) => string) {
    const runner = this.current;
    if (!runner) return;
    for (const item of runner.items) item.path = remap(item.path);
    const { parts, ...rest } = runner.subject;
    const subject = { ...rest, parts: parts.map((p) => (typeof p === "string" ? p : { path: remap(p.path) })) };
    this.current = { ...runner, subject, title: titleOf(subject, runner.origin) };
  }

  /** Lets go of the last run and its responses, for another workspace. */
  reset() {
    this.release();
    this.current = null;
  }

  /** The run entries of each file of `paths` in turn, loading the ones not loaded yet;
   *  `keep` picks which requests of a file go in. A file that won't load is left out. */
  private async entriesOf(paths: string[], keep: (path: string, key: string) => boolean = () => true): Promise<RunEntry[]> {
    const docs = await Promise.all(paths.map((p) => this.host.loadDoc(p)));
    return paths.flatMap((p, i) => {
      const doc = docs[i];
      return doc ? this.entries(p, doc).filter((e) => keep(p, e.key)) : [];
    });
  }

  /**
   * The requests of `doc` a run sends, in order: from the open tab's edits when the
   * request is open, otherwise as in the file on disk (its saved snapshot). A request
   * that isn't open and was never saved isn't in the file, so it isn't sent.
   */
  private entries(path: string, doc: Doc): RunEntry[] {
    const args = { filePath: path, fileVariables: $state.snapshot(fileVariables(doc.file)), requestNames: requestNames(doc.file) };
    return doc.file.requests.flatMap((req) => {
      const key = req._key!;
      const open = this.host.tabs.some((t) => t.kind === "request" && t.path === path && t.key === key);
      const saved = doc.saved[key];
      if (!open && saved === undefined) return [];
      const request = open ? ($state.snapshot(req) as Request) : (JSON.parse(saved) as Request);
      return [{ path, key, unsaved: open && this.host.isRequestDirty(path, key), args: { ...args, request, requestKey: key } }];
    });
  }

  /**
   * Asks what a run needs to know up front, then runs `entries` (see `runFile`). For a
   * Terminal run, `ask` says which Terminal asked (each question names it) and stops it.
   * A user's run started while another is going is ignored, as before; `start` says how it starts.
   */
  private run(subject: RunSubject, entries: RunEntry[], how: { ask?: TerminalRunAsk; start?: RunStart } = {}): Promise<RunOutcome> {
    if (this.busy) return Promise.resolve({ kind: "busy" });
    const started = this.runNow(subject, entries, how);
    this.inProgress = started;
    return started.finally(() => {
      if (this.inProgress === started) this.inProgress = null;
    });
  }

  private async runNow(subject: RunSubject, entries: RunEntry[], { ask, start }: { ask?: TerminalRunAsk; start?: RunStart }): Promise<RunOutcome> {
    if (!entries.length) {
      if (!ask) this.host.toast("info", `${subjectText(subject)} has no requests to run`);
      return { kind: "empty" };
    }
    // Each dialog says which it is (what `httpdesk runner` reports the Run waits on); a Terminal run's names its Terminal too.
    const asker: SendAsker = (dialog) => (ask ? { line: runAskerLine(ask.origin), signal: ask.stopped, run: dialog } : { run: dialog });
    let scripts: "run" | "skip" | "cancel" | "none";
    let toNewServers: RequestToNewServer[];
    this.asking = true;
    try {
      // A Terminal run's sends are a Terminal's: a new server its Session-only values would go to is asked about now.
      toNewServers = ask ? await this.newServers(entries) : [];
      if (!(await this.askPrompts(entries, asker("prompt-form"), toNewServers))) return { kind: "declined", asked: "prompts" };
      if (!(await this.confirmTokenServers(toNewServers, asker("new-server-confirmation")))) return { kind: "declined", asked: "server" };
      if (!(await this.confirmProduction(entries, asker("production-confirmation")))) return { kind: "declined", asked: "production" };
      scripts = (await this.host.trust.runRunsScripts(entries)) ? await this.host.trust.scriptsAllowed("run", asker) : "none";
      if (scripts === "cancel") return { kind: "declined", asked: "trust" };
    } finally {
      this.asking = false;
    }
    // Its program went away as the last question was answered.
    if (ask?.stopped.aborted) return { kind: "cancelled" };
    // The user allowed them: the Session's list of servers its values have gone to has them now.
    for (const { entry, server } of toNewServers) await api.allowServer(this.requestArgs(entry), server.origin).catch(() => {});

    this.release();
    this.latestSendEnds.clear();
    const runId = uid();
    this.current = {
      runId,
      title: titleOf(subject, ask?.origin),
      subject,
      running: true,
      ...(ask ? { origin: ask.origin } : {}),
      items: entries.map((e) => ({
        path: e.path,
        key: e.key,
        name: displayName(e.args.request),
        method: verbOf(e.args.request.method),
        unsaved: e.unsaved,
        environment: this.host.sentEnvironment(e.path),
        state: "queued",
      })),
    };
    if (!start?.inPlace) this.host.showRunner();
    let stopped = false;
    // The program of a Terminal run going away stops it, as Stop does.
    const stop = () => void this.stop();
    ask?.stopped.addEventListener("abort", stop, { once: true });
    try {
      const summary = await api.runRequests({
        runId,
        selection: { requests: entries.map((e) => e.args), environment: this.host.envName },
        options: { skipScripts: scripts === "skip", ...this.options },
        ...(ask ? { origin: ask.origin } : {}),
      });
      stopped = summary.cancelled;
      if (this.current?.runId === runId) this.current.results = summary.requests;
    } catch (e) {
      this.host.toast("error", errorMessage(e));
    } finally {
      ask?.stopped.removeEventListener("abort", stop);
      const runner = this.current;
      if (runner?.runId === runId) {
        runner.running = false;
        runner.stopped = stopped;
        runner.items.forEach((item, index) => {
          if (item.state === "queued") item.state = "notRun";
          else if (item.state === "sending") {
            item.state = "cancelled";
            this.endLatestSend(index, () => ({ kind: "cancelled", runId }));
          }
        });
      }
    }
    // (Gone already only when the workspace closed meanwhile.)
    return this.current?.runId === runId ? { kind: "ran", runner: this.current, stopped } : { kind: "cancelled" };
  }

  /** What `api` calls about `entry` take: its request as the run sends it, with the selected environment. */
  private requestArgs(entry: RunEntry): RequestArgs {
    return { ...entry.args, environment: this.host.envName };
  }

  /** The requests of `entries` whose Session-only values would go to a new server, as far as can be told before anything runs (`api.newServer`). */
  private async newServers(entries: RunEntry[]): Promise<RequestToNewServer[]> {
    const found = await Promise.all(entries.map((e) => api.newServer(this.requestArgs(e)).catch(() => null)));
    return found.flatMap((server, i) => (server ? [{ entry: entries[i], server }] : []));
  }

  /**
   * Asks, in one form, for every Prompt variable of the run's requests that the Session
   * has no answer for, each name once, and has the Session remember the answers for
   * each request that asks for it. False if the user cancelled. In the same form, empty,
   * the remembered answers of `toNewServers` requests whose answers would go to a new server
   * (a Terminal run's, ADR-0016): one field per name and server, naming the host.
   */
  private async askPrompts(entries: RunEntry[], asker?: DialogAsker, toNewServers: RequestToNewServer[] = []): Promise<boolean> {
    // Each field by name, or name and server for one asked again; the requests each answer is for.
    const fields = new Map<string, { field: DialogField; name: string; host?: string; requests: { entry: RunEntry; name: string }[] }>();
    const add = (id: string, entry: RunEntry, prompt: { name: string; description: string }, host?: string) => {
      let f = fields.get(id);
      if (!f) {
        f = { field: { label: host ? `${prompt.name} (to ${host})` : prompt.name, help: prompt.description, masked: promptMasked(prompt.name), value: "" }, name: prompt.name, host, requests: [] };
        fields.set(id, f);
      } else if (!f.field.help) f.field.help = prompt.description;
      f.requests.push({ entry, name: prompt.name });
    };
    for (const entry of entries) {
      const prompts = requestPrompts(entry.args.request);
      if (!prompts.length) continue;
      const remembered = await api.promptAnswers(entry.key);
      const server = toNewServers.find((r) => r.entry === entry && r.server.prompts)?.server;
      for (const p of prompts) {
        if (!Object.hasOwn(remembered, p.name)) add(p.name, entry, p);
        else if (server) add(`${p.name}\0${server.origin}`, entry, p, server.host);
      }
    }
    if (!fields.size) return true;
    const asked = [...fields.values()];
    for (const f of asked.filter((f) => f.host)) {
      const names = [...new Set(f.requests.map((r) => displayName(r.entry.args.request)))];
      const one = names.length === 1;
      const why = `${joinAnd(names)} now ${one ? "goes" : "go"} to ${f.host}, which ${one ? "this answer hasn't" : "these answers haven't"} been sent to, so ${one ? "it's" : "they're"} asked again.`;
      f.field.help = f.field.help ? `${f.field.help} ${why}` : why;
    }
    const r = await this.host.openDialog({
      title: asked.length === 1 ? `Value for "${asked[0].name}"` : "Values for this run",
      message: "Asked once for the whole run, then remembered for each request that asks for it until you clear the Session, open another workspace or quit. Never saved.",
      fields: asked.map((f) => f.field),
      buttons: [CANCEL, { label: "Run", value: "run", role: "primary" }],
    }, asker);
    if (r.button !== "run") return false;
    const answers = new Map<RunEntry, Record<string, string>>();
    asked.forEach((f, i) => {
      for (const { entry, name } of f.requests) answers.set(entry, { ...answers.get(entry), [name]: r.values[i] ?? "" });
    });
    for (const [entry, values] of answers) await api.answerPrompts(entry.key, values);
    this.host.session.version++;
    return true;
  }

  /**
   * One confirmation, for a Terminal run (ADR-0016), listing each Auth configuration of
   * `toNewServers` whose held token would go to a new server, and that host. True to go ahead.
   */
  private async confirmTokenServers(toNewServers: RequestToNewServer[], asker?: DialogAsker): Promise<boolean> {
    const lines = [...new Set(toNewServers.flatMap(({ server }) => server.tokens.map((n) => `• Auth configuration "${n}" to ${server.host}`)))];
    if (!lines.length) return true;
    const one = lines.length === 1;
    const r = await this.host.choose(
      one ? "Send token to a new server?" : "Send tokens to new servers?",
      `This run would send ${one ? "the token" : "the tokens"} of:\n${lines.join("\n")}\n${one ? "It hasn't" : "They haven't"} been sent there in this Session.`,
      [
        { ...CANCEL, focus: true },
        { label: "Run", value: "run", role: "primary", danger: true },
      ],
      asker,
    );
    return r.button === "run";
  }

  /**
   * With a Production environment selected, asks once before a run that sends anything
   * but GET, HEAD or OPTIONS with it, listing those requests. True to go ahead.
   */
  private async confirmProduction(entries: RunEntry[], asker?: DialogAsker): Promise<boolean> {
    const guarded = entries.flatMap((e) => {
      const env = this.host.guardedEnvironment(e.path, e.args.request.method);
      return env ? [{ env, line: `${verbOf(e.args.request.method)} ${displayName(e.args.request)}` }] : [];
    });
    if (!guarded.length) return true;
    const names = [...new Set(guarded.map((g) => `"${g.env}"`))];
    const r = await this.host.choose(
      names.length > 1 ? "Run against protected environments?" : `Run against ${names[0]}?`,
      `${joinAnd(names)} ${names.length > 1 ? "are" : "is"} protected. This run sends:\n${guarded.map((g) => `• ${g.line}`).join("\n")}`,
      [
        { ...CANCEL, focus: true },
        { label: "Run", value: "run", role: "primary", danger: true },
      ],
      asker,
    );
    return r.button === "run";
  }

  /** Lets the shell drop the last run's responses (a new run, or another workspace). */
  private release() {
    for (const item of this.current?.items ?? []) this.host.releaseResponse(item.response);
  }
}
