// Typed wrappers around Tauri commands (src-tauri/src/lib.rs).
import { invoke, type Channel } from "@tauri-apps/api/core";
import type {
  AuthConfigurationRef,
  TokenRequestRecord,
  HeldToken,
  TokenStatus,
  TokenTest,
  AppInfo,
  AppSettings,
  BodyKind,
  FileProblems,
  FilterResult,
  FormatMode,
  ExchangeShape,
  JsonShape,
  EnvironmentSet,
  FolderEnvironments,
  GenerateOptions,
  GenerateReport,
  ImportMode,
  ImportStatus,
  UpdateChoices,
  AgentInstructionsPlan,
  HistoryEntry,
  HistoryQuery,
  HistorySummary,
  HttpFile,
  PortabilityMark,
  Usage,
  HttpResponse,
  NamedExchange,
  OpenText,
  ParsedFile,
  ParsedRequest,
  Request,
  RequestProblems,
  RequestPreview,
  NewServer,
  RequestVariableReading,
  RunRequestReport,
  SearchHit,
  SendError,
  SendOrigin,
  SentRequest,
  SpecSummary,
  StoredCookie,
  GlobalVariable,
  TreeNode,
  Variable,
  WorkspaceInfo,
} from "./types";
import type { MenuItemChange, NativeMenu } from "./menuLayout";
import type { Layout } from "./layout";

/** A request with the scope it's sent in, as `send_request` and `preview_request` take it. */
export type RequestArgs = {
  request: Request;
  filePath: string | null;
  fileVariables: Variable[];
  environment: string | null;
  /** The request's key (`_key`): its Prompt variables take the answers the Session holds for it. */
  requestKey: string;
  /** The `# @name`s of the file's requests (`requestNames`): its Request variables read their latest exchanges in the Session. */
  requestNames: string[];
};

/** What a run sends (`RunSelection` in src-tauri/src/lib.rs): its requests in order,
 *  each as `send_request` takes it, and the environment they're all sent with. Run
 *  file, folder and selection differ only in which requests are listed. */
export type RunSelection = {
  requests: Omit<RequestArgs, "environment">[];
  environment: string | null;
};

/** How a run goes (`RunOptions`): `skipScripts` runs it without scripts ("Run without scripts"),
 *  with `delayMs` between requests, ending at its first failure with `stopOnFailure`. */
export type RunOptions = { skipScripts?: boolean; delayMs?: number; stopOnFailure?: boolean };

/** What `run_requests` resolves with (`RunSummary`): whether it was stopped, and each
 *  request as an export shows it, those it never reached included. */
export type RunSummary = { cancelled: boolean; requests: RunRequestReport[] };

/** The formats a run's results export as. */
export type RunExportFormat = "junit" | "json";

/** What a Terminal's output channel carries (`terminal_start`): the bytes its shell
 *  wrote, then its exit code (null if unknown) if the shell exits by itself. */
export type TerminalOutput = ArrayBuffer | { exit: number | null };

/** Which form of a stored response body `api.responseBody` fetches. `compare`: the text
 *  Compare diffs (JSON laid out with its keys sorted, XML as Pretty, else Raw). */
export type BodyFetchView = "raw" | "pretty" | "bytes" | "compare";

export const api = {
  openWorkspace: (path: string) => invoke<WorkspaceInfo>("open_workspace", { path }),
  /** Starts a shell in `cwd`, `cols` by `rows`, and resolves with the Terminal's id and its
   *  shell's name (`zsh`). Its output arrives on `onOutput`. */
  terminalStart: (cwd: string, cols: number, rows: number, onOutput: Channel<TerminalOutput>) =>
    invoke<{ id: number; shell: string }>("terminal_start", { cwd, cols, rows, onOutput }),
  /** Ask agent (ADR-0018): starts a Terminal as `terminalStart` does, and has the shell type the Agent
   *  command `command` into it with `prompt` (quoted for that shell, in place of `{prompt}` or at the
   *  end; with a null prompt, Start Agent's, without it: `withoutPrompt`), once the shell has settled and
   *  unless something was typed there first. */
  terminalStartAgent: (cwd: string, cols: number, rows: number, command: string, prompt: string | null, onOutput: Channel<TerminalOutput>) =>
    invoke<{ id: number; shell: string }>("terminal_start_agent", { cwd, cols, rows, command, prompt, onOutput }),
  /** Sends the bytes `data` to Terminal `id`, as typed. */
  terminalWrite: (id: number, data: number[]) => invoke<void>("terminal_write", { id, data }),
  /** The page has drawn `bytes` more of Terminal `id`'s output: the shell sends no more than it can keep up with. */
  terminalAck: (id: number, bytes: number) => invoke<void>("terminal_ack", { id, bytes }),
  terminalResize: (id: number, cols: number, rows: number) => invoke<void>("terminal_resize", { id, cols, rows }),
  /** Ends Terminal `id`: its shell is killed. */
  terminalClose: (id: number) => invoke<void>("terminal_close", { id }),
  /** The program running in Terminal `id`'s foreground (`claude`), or null while only its shell is. Always null on Windows. */
  terminalForeground: (id: number) => invoke<string | null>("terminal_foreground", { id }),
  /** Tells the shell the page has taken the forwarded Terminal command `id` (ADR-0016) and will reply to it. */
  terminalCommandAccepted: (id: number) => invoke<void>("terminal_command_accepted", { id }),
  /** The page's reply to the forwarded Terminal command `id`: `{ result }`, `{ error: { code, message } }`, or, asked what it still waits on, `{ pending: { reason, … } }`. */
  terminalCommandReply: (id: number, reply: unknown) => invoke<void>("terminal_command_reply", { id, reply }),
  /** Why Terminals can't use the app though "Let programs in Terminals use HttpDesk" is on
   *  (its socket couldn't be opened); null while they can, or while it is off. */
  terminalAccessProblem: () => invoke<string | null>("terminal_access_problem"),
  /** Opens a link from a Terminal's output in the browser. The shell opens only http and https URLs. */
  openTerminalLink: (url: string) => invoke<void>("open_terminal_link", { url }),
  getTree: () => invoke<TreeNode>("get_tree"),
  searchRequests: (query: string) => invoke<SearchHit[]>("search_requests", { query }),
  /** Find usages of `{{name}}`; `open` documents are searched as given (unsaved edits included). */
  findUsages: (name: string, open: { path: string; file: HttpFile }[]) => invoke<Usage[]>("find_usages", { name, open }),
  /** Every `.http` file with problems or lines that behave differently in VS Code or Rider; `open` documents are read as given. */
  workspaceProblems: (open: OpenText[]) => invoke<FileProblems[]>("workspace_problems", { open }),
  /** One file's `workspaceProblems`: as the app has it (`text` or `file`), or from disk (neither). Null if it isn't there. */
  fileProblems: (path: string, has: { text?: string; file?: HttpFile } = {}) => invoke<FileProblems | null>("file_problems", { path, ...has }),

  readHttpFile: (path: string) => invoke<HttpFile>("read_http_file", { path }),
  saveHttpFile: (path: string, file: HttpFile) => invoke<HttpFile>("save_http_file", { path, file }),
  /** A request's Source view text: the text before it and its block, as written where the request still matches it. */
  requestSource: (request: Request) => invoke<string>("request_source", { request }),
  /** The constructs in `request`'s source (as `requestSource` gives it) and how VS Code and Rider treat each. */
  requestPortability: (request: Request) => invoke<PortabilityMark[]>("request_portability", { request }),
  /** The constructs in `text` (a Source view's typed text) and how VS Code and Rider treat each. */
  portabilityText: (text: string) => invoke<PortabilityMark[]>("portability_text", { text }),
  /** The first request in `text` (a Source view's, a History entry's source text) and the problems found reading it. */
  parseRequest: (text: string) => invoke<ParsedRequest>("parse_request", { text }),
  /** A file view's text read as a whole file, with the problems found reading it. `fileText` writes it back byte for byte. */
  parseFileText: (text: string) => invoke<ParsedFile>("parse_file_text", { text }),
  /** A whole file's text, as saving would write it (untouched requests as written). */
  fileText: (file: HttpFile) => invoke<string>("file_text", { file }),
  /** What reading `request`'s source (as the Source view shows it) finds: its problems, and the files its body reads. */
  requestProblems: (request: Request) => invoke<RequestProblems>("request_problems", { request }),
  /** Whether body file `path` (as written after `<`, variables resolved) exists, relative to `.http` file `file`'s folder. */
  bodyFileExists: (file: string, path: string) => invoke<boolean>("body_file_exists", { file, path }),
  createFile: (path: string, content: string) => invoke<void>("create_file", { path, content }),
  createDir: (path: string) => invoke<void>("create_dir", { path }),
  renamePath: (from: string, to: string) => invoke<void>("rename_path", { from, to }),
  /**
   * Moves to the OS trash; never unlinks. "trashUnavailable" leaves the entry in place.
   * A trashed entry's `item` names it for `restoreFromTrash`; null where the backend can't find it again.
   */
  deletePath: (path: string) => invoke<{ kind: "trashed"; item: string | null } | { kind: "trashUnavailable" }>("delete_path", { path }),
  /** Moves trash item `item` (from `deletePath`) back to `path`, where it was; never over anything there. */
  restoreFromTrash: (item: string, path: string) => invoke<"restored" | "pathTaken" | "notInTrash">("restore_from_trash", { item, path }),
  /** Unlinks for good. Only call after the user confirmed it. */
  deletePermanently: (path: string) => invoke<void>("delete_permanently", { path }),
  pathExists: (path: string) => invoke<boolean>("path_exists", { path }),
  /** What Add Agent Instructions… would write in the workspace folder (ADR-0017). */
  agentInstructionsPlan: () => invoke<AgentInstructionsPlan>("agent_instructions_plan"),
  /** Writes `plan`, refused if the files no longer give that plan; nothing is written then, or when a file fails. */
  addAgentInstructions: (plan: AgentInstructionsPlan) => invoke<void>("add_agent_instructions", { plan }),

  /** Folder `dir`'s own pair of env files (relative to the root, `/`-separated; the root's by default). */
  loadEnvironments: (dir = "") => invoke<EnvironmentSet>("load_environments", { dir }),
  /** Each folder below the root with env files, with the environments its requests get (ADR-0004). */
  loadFolderEnvironments: () => invoke<FolderEnvironments[]>("load_folder_environments"),
  /** Saves `set` as folder `dir`'s own pair of env files (the root's by default). */
  saveEnvironments: (set: EnvironmentSet, dir = "") => invoke<{ gitignoreUpdated: boolean }>("save_environments", { set, dir }),

  /** Sends the request, then runs its response handler unless `skipScripts`. A request
   *  with a script in a workspace that isn't trusted fails `untrustedWorkspace`, unsent. */
  sendRequest: (args: RequestArgs & { runId: string; skipScripts?: boolean; origin?: SendOrigin; allowedServer?: string }) => invoke<HttpResponse>("send_request", args),
  /**
   * The request send `runId` (a `sendRequest`, the user's or a Terminal's) put on the wire,
   * masked as History masks it: credential headers, Secret values and prompt answers.
   * Handed over once; null if nothing went out.
   */
  maskedSentRequest: (runId: string) => invoke<SentRequest | null>("masked_sent_request", { runId }),
  /**
   * Why send `runId` from a tab failed, masked as History masks it (Secret values and
   * prompt answers, wherever the error quotes them): what a Terminal's program is told.
   * Handed over once; null if it didn't fail, or was cancelled.
   */
  maskedSendError: (runId: string) => invoke<SendError | null>("masked_send_error", { runId }),
  /**
   * Acquires a token for an Auth configuration: "Acquire or refresh" leaves a valid
   * Acquired token alone (the Get token of a send that "Acquire Automatically": false
   * blocked), "Force acquire" (`force`) always obtains a new one, replacing the one held
   * (the Auth editor's Get token). Answers
   * with the status of the token then held; rejects like `sendRequest`, with a
   * classified send error. `cancelRequest(runId)` stops the token request.
   */
  acquireAuthToken: (args: AuthConfigurationRef & { runId: string; force: boolean }) => invoke<TokenStatus>("acquire_auth_token", { ...args }),
  /**
   * Test, in the Environments window: a new token for Auth configuration `name` of
   * `environment` as `set` has it (the window's edits, not saved), `filePath` being the
   * folder's shared env file. The token is kept in the Session as acquiring keeps it.
   * A failure is in the answer; only a cancel (`cancelRequest(runId)`) rejects.
   */
  testAuthConfiguration: (args: { runId: string; filePath: string | null; set: EnvironmentSet; environment: string; name: string }) =>
    invoke<TokenTest>("test_auth_configuration", { ...args }),
  /**
   * Whether the Session holds an Acquired token the next send would use for the Auth
   * configuration, and when it expires. With `set` (the Environments window's edits,
   * `filePath` being the folder's env file): whether it holds one for the configuration
   * as `set` has it, which a send uses once it is saved.
   */
  authTokenStatus: (configuration: AuthConfigurationRef & { set?: EnvironmentSet }) => invoke<TokenStatus>("auth_token_status", { ...configuration }),
  /** The Auth configuration's latest token request in this Session, its secrets masked; null when there was none. */
  lastTokenRequest: (configuration: AuthConfigurationRef) => invoke<TokenRequestRecord | null>("last_token_request", { ...configuration }),
  /** What `sendRequest` with the same arguments would send, without sending it. */
  previewRequest: (args: RequestArgs) => invoke<RequestPreview>("preview_request", args),
  /**
   * Whether a Terminal send of the request would take a value only the Session holds
   * (its remembered Prompt answers, an Acquired token) to a server that value hasn't
   * gone to (ADR-0016): the server and what would go there, else null. Asked before the
   * send; the send checks again, on the URL as sent.
   */
  newServer: (args: RequestArgs) => invoke<NewServer | null>("new_server", args),
  /**
   * Notes in the Session that the values only it holds which a send of `args` uses
   * (its remembered Prompt answers, its Acquired tokens) may go to server `origin`,
   * as the user allowed before a Terminal run (ADR-0016): the run's sends there then
   * aren't stopped. Nothing when the request no longer goes to `origin`.
   */
  allowServer: (args: RequestArgs, origin: string) => invoke<void>("allow_server", { ...args, origin }),
  /** Cancels a send, or stops a run (its request in flight included), by its run id. */
  cancelRequest: (runId: string) => invoke<void>("cancel_request", { runId }),
  /** Rejects with why a script file reference (`path`, written in the file at `filePath`) can't run: missing, or outside the workspace. */
  checkScriptFile: (filePath: string | null, path: string) => invoke<void>("check_script_file", { filePath, path }),
  /** Opens a script file reference in the default editor (a `.js` file inside the workspace only). */
  openScriptFile: (filePath: string | null, path: string) => invoke<void>("open_script_file", { filePath, path }),
  /** Open in default app: opens a file inside the workspace in the app the OS opens it
   *  with. Rejects for a file the OS would run (`TreeNode.runsAsProgram`). */
  openInDefaultApp: (path: string) => invoke<void>("open_in_default_app", { path }),
  /** Sends the selection's requests in order, the way `sendRequest` sends each, reporting
   *  them as `run-progress` events (`RunProgress`). Resolves when the run ends. With
   *  `origin` it is a Terminal run (ADR-0016): its sends are that Terminal's, so one that
   *  would take a value only the Session holds to a new server is a blocked send. */
  runRequests: (args: { runId: string; selection: RunSelection; options: RunOptions; origin?: SendOrigin }) =>
    invoke<RunSummary>("run_requests", args),
  /** Writes a run's results (`RunSummary.requests`) to `path`, picked in the save dialog, as JUnit XML or JSON. */
  exportRun: (requests: RunRequestReport[], format: RunExportFormat, path: string) => invoke<void>("export_run", { requests, format, path }),
  /** Every Acquired token the Session holds, expired ones included: each configuration's together, the one a send uses first. Never a token. */
  sessionAcquiredTokens: () => invoke<HeldToken[]>("session_acquired_tokens"),
  /** Discards one Acquired token, by the id `sessionAcquiredTokens` gave it. False if it was no longer held. */
  discardAcquiredToken: (id: number) => invoke<boolean>("discard_acquired_token", { id }),
  /** Discards every Acquired token and every token request kept; a sign-in under way keeps nothing of what it obtains. */
  clearAcquiredTokens: () => invoke<void>("clear_acquired_tokens"),
  /** The answers the workspace's Session holds for a request's Prompt variables, by name. */
  promptAnswers: (requestKey: string) => invoke<Record<string, string>>("prompt_answers", { requestKey }),
  /** Has the Session remember answers to a request's Prompt variables (in memory only). */
  answerPrompts: (requestKey: string, answers: Record<string, string>) => invoke<void>("answer_prompts", { requestKey, answers }),
  /** Forgets a request's Prompt variable answers, so its next send asks again. */
  forgetPromptAnswers: (requestKey: string) => invoke<void>("forget_prompt_answers", { requestKey }),
  /** The shape of the latest exchange of the request named `name` in `filePath`, in the Session; null if it hasn't been sent. */
  exchangeShape: (filePath: string, name: string) => invoke<ExchangeShape | null>("exchange_shape", { filePath, name }),
  /** The cookies in the Session's jar: unexpired ones, by domain, then path, then name. */
  sessionCookies: () => invoke<StoredCookie[]>("session_cookies"),
  /** Deletes one cookie from the Session's jar. False if there was none. */
  deleteCookie: (domain: string, path: string, name: string) => invoke<boolean>("delete_cookie", { domain, path, name }),
  /** Deletes every cookie in the Session's jar. */
  clearCookies: () => invoke<void>("clear_cookies"),
  /** The Session's Global variables, by name. */
  sessionGlobals: () => invoke<GlobalVariable[]>("session_globals"),
  /** Deletes one Global variable. False if it wasn't set. */
  deleteGlobal: (name: string) => invoke<boolean>("delete_global", { name }),
  /** Deletes every Global variable. */
  clearGlobals: () => invoke<void>("clear_globals"),
  /** Empties the whole Session: cookies, Global variables, prompt answers and every other section. */
  clearSession: () => invoke<void>("clear_session"),
  /** Each named request with a latest exchange in the Session, by file, then name. */
  namedExchanges: () => invoke<NamedExchange[]>("named_exchanges"),
  /** Forgets one named request's latest exchange, so its Request variables read as unsent. False if there was none. */
  removeNamedExchange: (filePath: string, name: string) => invoke<boolean>("remove_named_exchange", { filePath, name }),
  /** Forgets every named request's latest exchange. */
  clearNamedExchanges: () => invoke<void>("clear_named_exchanges"),
  /**
   * A named request's latest exchange as a response to show again: a new id whose
   * body is kept until released, like any response's. Rejects when there is none.
   */
  openExchange: (filePath: string, name: string) => invoke<HttpResponse>("open_exchange", { filePath, name }),
  /** The open workspace's History entries that `query` asks for, newest first. */
  listHistory: (query: HistoryQuery) => invoke<HistorySummary[]>("list_history", { query }),
  /**
   * History entry `id`, whole, to show read-only. Its response has an id of its own,
   * whose body is kept until released, like any response's.
   */
  openHistoryEntry: (id: number) => invoke<HistoryEntry>("open_history_entry", { id }),
  /** Deletes every workspace's History (entries open in a viewer stay until released). */
  clearAllHistory: () => invoke<void>("clear_all_history"),
  /** Deletes History entry `id` of the open workspace (opened, it stays until released). */
  deleteHistoryEntry: (id: number) => invoke<void>("delete_history_entry", { id }),
  /** Deletes the open workspace's History (entries open in a viewer stay until released). */
  clearWorkspaceHistory: () => invoke<void>("clear_workspace_history"),
  /** Where History is kept on disk; null when the app has no config folder. */
  historyLocation: () => invoke<string | null>("history_location"),
  /** What a Request variable (`login.response.body.$.token`) of a request in `filePath` reads now; null if it isn't one. */
  requestVariable: (filePath: string, reference: string) => invoke<RequestVariableReading | null>("request_variable", { filePath, reference }),
  saveResponseBody: (responseId: string, path: string) => invoke<void>("save_response_body", { responseId, path }),
  /**
   * Lets the shell drop a response's body and everything cached from it, once no
   * tab shows it. Until then it's kept, however many other responses arrive.
   */
  releaseResponse: (responseId: string) => invoke<void>("release_response", { responseId }),
  /**
   * Copy body: the shell puts a stored body on the clipboard, text as text and
   * binary as base64, so the webview never holds it. Rejects when the body has
   * been released or the clipboard can't be written.
   */
  copyResponseBody: (responseId: string) => invoke<void>("copy_response_body", { responseId }),
  /**
   * Re-lays out a body in the core without changing any token (numbers and
   * strings stay exactly as written). Rejects with a message for invalid input.
   */
  formatBody: (text: string, kind: BodyKind, mode: FormatMode) => invoke<string>("format_body", { text, kind, mode }),
  /**
   * The Hex view of a binary response: a dump of the first 64 KB of the body
   * the shell stored for it. Rejects once the body has been released.
   */
  hexdump: (responseId: string) => invoke<string>("hexdump", { responseId }),
  /**
   * Runs an RFC 9535 JSONPath expression against a stored response body in the
   * core. Rejects with a message for an invalid expression or a non-JSON body.
   */
  filterResponse: (responseId: string, expression: string) => invoke<FilterResult>("filter_response", { responseId, expression }),
  /**
   * A stored response body as raw bytes: its text (`raw`, decoded from the
   * declared charset) or Pretty text (`pretty`, lossless JSON or XML) as UTF-8,
   * or the body's own `bytes`. Rejects when the body has been released, isn't
   * text (its kind is binary), or has no Pretty text (not JSON or XML, or it doesn't parse).
   */
  responseBody: (responseId: string, view: BodyFetchView) => invoke<ArrayBuffer>("response_body", { responseId, view }),
  /** The keys reachable at each place in a stored JSON response body, for filter key completion. */
  responseShape: (responseId: string) => invoke<JsonShape>("response_shape", { responseId }),

  getSettings: () => invoke<AppSettings>("get_settings"),
  /** Saves the settings; `trustedWorkspaces` is the shell's and stays as it is. */
  saveSettings: (settings: AppSettings) => invoke<void>("save_settings", { settings }),
  /** Makes the open workspace a Trusted workspace; returns every Trusted workspace. */
  trustWorkspace: () => invoke<string[]>("trust_workspace"),
  /** Stops trusting the workspace at `path`; returns the Trusted workspaces left. */
  revokeWorkspaceTrust: (path: string) => invoke<string[]>("revoke_workspace_trust", { path }),
  /** The Layout saved for the workspace at `root`, or null (see src/lib/layout.ts; checked there). */
  loadLayout: (root: string) => invoke<unknown>("load_layout", { root }),
  /** Saves the Layout of the workspace at `root`, in the app's config folder. */
  saveLayout: (root: string, layout: Layout) => invoke<void>("save_layout", { root, layout }),
  /** Whether any open file has unsaved edits (macOS asks before a logout then). */
  setUnsaved: (unsaved: boolean) => invoke<void>("set_unsaved", { unsaved }),
  /** Sets the native window theme for the Theme setting: pinned for light and dark, following the OS for system (theme.rs). */
  setWindowTheme: (theme: AppSettings["theme"]) => invoke<void>("set_window_theme", { theme }),

  /** The app's version, OS and architecture (About HttpDesk, Report an Issue). */
  appInfo: () => invoke<AppInfo>("app_info"),

  /** Builds the native menu bar from `layout` (src-tauri/src/menu.rs), replacing the one before. */
  setMenu: (layout: NativeMenu) => invoke<void>("set_menu", { layout }),
  /** Greys out, enables, ticks or unticks the native menu's items by id. */
  setMenuState: (changes: MenuItemChange[]) => invoke<void>("set_menu_state", { changes }),

  openapiLoad: (source: string) => invoke<SpecSummary>("openapi_load", { source }),
  openapiGenerate: (args: {
    source: string;
    options: GenerateOptions;
    outputDir: string;
    /** "update" is Update import; left out, it generates (Replace, with `overwrite`). */
    mode?: ImportMode;
    choices?: UpdateChoices;
    overwrite: boolean;
    dryRun: boolean;
  }) => invoke<GenerateReport>("openapi_generate", args),
  /** The OpenAPI import `outputDir` holds, read against the loaded specification; null when it holds none. */
  openapiImportStatus: (source: string, outputDir: string) => invoke<ImportStatus | null>("openapi_import_status", { source, outputDir }),
  /** The spec source recorded for the import `dir` holds, as a path or URL to load; null when it holds no import record. */
  openapiImportSource: (dir: string) => invoke<string | null>("openapi_import_source", { dir }),
  /** Each path as the commands that write resolve it (relative to the workspace, through symlinked folders), or null outside it. */
  resolvePaths: (paths: string[]) => invoke<(string | null)[]>("resolve_paths", { paths }),
};

export function errorMessage(e: unknown): string {
  if (typeof e === "string") return e;
  if (e instanceof Error) return e.message;
  return JSON.stringify(e);
}
