// Global application state (Svelte 5 runes). Documents are parsed `.http`
// files; tabs point at a request inside a document by a frontend-only key.
import { tick, untrack } from "svelte";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api, errorMessage, type RequestArgs, type RunExportFormat } from "./api";
import { basename, counted, dirname, displayName, fileVariables, getDirective, hasScripts, joinAnd, joinPath, nameError, newRequest, promptMasked, requestNames, requestPrompts, uid, verbOf, workspaceLabel, workspaceRelativePath } from "./http";
import { envColor, type EnvColor } from "./envColors";
import { legacyPaneSizes } from "./panes";
import { zoomOf } from "./zoom";
import { toSendError } from "./sendError";
import { askerLine } from "./sendOrigin";
import { anyAuthConfigurationNames, requestAuthReferences } from "./authReference";
import { dropDocs } from "./responseDocs";
import { definesVariable, renameInEnvironments, renameInFile, renameScope, type RenamePreviewRow } from "./rename";
import { authRenamePreview, governsAuthConfiguration, renameAuthInEnvironments, renameAuthInFile } from "./authRename";
import { orderedNames } from "./envOrder";
import { environmentNames, environmentsFor, folderLabel, folderOf, nearestEnvFolder, within, writeFolder } from "./envFolders";
import { extractToEnvironments, extractToFile, targetEnvironments, type ExtractTarget } from "./extract";
import type { Definition } from "./codemirror/setup";
import type { MatrixSort } from "./envMatrix";
import type { PortabilitySettings } from "./checks";
import { SHARED } from "./vars";
import { wording } from "./platform";
import { CANCEL, type DialogAnswer, type DialogAsker, type DialogButton, type DialogState, type SendAsker, type SendDialog } from "./dialog";
import { SessionStore, type EndedSend, type SessionHost, type TestMark } from "./session.svelte";
import { HistoryStore, historyLink, historyLinkKey, type HistoryHost } from "./history.svelte";
import { Trust, type TrustHost } from "./trust.svelte";
import { RunnerStore, type Runner, type RunnerHost, type RunStart } from "./runner.svelte";
import { fileKindOf, findNode, isRequestFile, requestFiles, treePaths } from "./tree";
import { writeClipboard } from "./clipboard";
import { carryKeys, reattach, signature, type KnownRequest } from "./reattach";
import { applyOrder, handTextOn, inPlaceOf, orderWith, stepFrom, textTakers, type RequestPlace } from "./requestOrder";
import { LayoutStore, type LayoutHost } from "./layoutStore.svelte";
import { docSnapshot, fileShot, FileStamp, kept, restShot, snapshot } from "./snapshots.svelte";
import { forgetEditors } from "./editorMemory";
import { fileEdit, fileView, showsView, sourceEdit, sourceView, TextViews, type FileEdit, type SourceEdit, type TextView, type TextViewsHost, type UnparsedText } from "./textViews.svelte";
import { WorkspaceProblems, type ProblemsHost } from "./workspaceProblems.svelte";
import { Terminals, type Terminal } from "./terminals.svelte";
import { chosenAgent, DEFAULT_AGENT_COMMAND, type AskContext, type AskWindow, type ResponseContext, type SendFailedContext } from "./askAgent";
import { AgentHint, missingAgentInstructions } from "./agentHint.svelte";
import type { FileFact } from "./fileFacts";
import { sharedAuthorization, sharedHeaders } from "./sharedLines";
import { textChangedHands, undoDelete, undoDiscard, undoLabel, type DeletedRequest, type DiscardedDoc, type DiscardedRequest, type TrashedPath, type UndoHost, type UndoStep, type UnsavedDoc } from "./explorerUndo";
import { applied, planAuthorization, planHeader, setAuthorization, setHeader, type HeaderChange, type Target } from "./multiEdit";
import { isRequestTab, newFileTab, newTab, type RequestSection, type RequestTab, type Tab } from "./tabView";
import type {
  AppSettings,
  Auth,
  ResponsePosition,
  EnvironmentSet,
  EnvVar,
  ExchangeShape,
  EnvironmentSettings,
  MatrixWidths,
  RunnerOptions,
  FolderEnvironments,
  HistoryBodyKept,
  HttpFile,
  HttpResponse,
  NamedExchange,
  NewServer,
  ParsedFile,
  ParsedRequest,
  PortabilityMark,
  Problem,
  Request,
  RequestPreview,
  RunProgress,
  SearchHit,
  SendError,
  SendOrigin,
  SentRequest,
  StoredCookie,
  TestResult,
  TreeNode,
  Usage,
  UsageField,
} from "./types";

export interface Doc {
  path: string;
  file: HttpFile;
  /** JSON snapshot per request key as last loaded/saved. */
  saved: Record<string, string>;
  savedOrder: string;
  savedHeader: string;
  /** The rest of the file as last loaded/saved (`fileShot`'s `rest`): the text after its last request, its line ending and byte order mark. */
  savedRest: string;
  /** The keys of the requests a reorder since loaded or saved took the text before them from, or gave some: not the text their `saved` JSON has. */
  textHandedOn?: string[];
  externalChange: boolean;
  missing: boolean;
  /** Requests of Orphaned tabs: gone from the file on disk but still open, with
   *  their edits. Saving appends them back to the file (see `save`). */
  orphans: Request[];
  /** Per request key: the text the user typed in its Source view (textViews.svelte.ts). */
  sources: Record<string, SourceEdit>;
  /** The text the user typed in the file's file view, and the file it goes with (textViews.svelte.ts). */
  fileText: FileEdit | null;
}

/** What a change to a file came to (`changeAndSave`): what it returned, and whether the file was saved, left with the unsaved edits it had, or failed to save. */
interface Changed<T> {
  result: T;
  as: "saved" | "dirty" | "failed";
}

/** An answer to `AppStore.askWhatToKeep`. */
export type KeepChoice = "written" | "revert" | "cancel";

export type { RequestTab, Tab } from "./tabView";
export type { TextView, TypedText, UnparsedText, ViewLock } from "./textViews.svelte";

export interface RunState {
  runId: string;
  loading: boolean;
  startedAt: number;
  response?: HttpResponse;
  /** Why the last send failed (Retry is `send` again). */
  error?: SendError;
  /** `error` masked as History masks it, for `httpdesk response` (the window shows `error`). */
  maskedError?: SendError;
  /** The last send was cancelled; `response` is still the one before it. */
  cancelled?: boolean;
  /** Body bytes received on the wire so far, while loading (`send-progress` events). */
  received?: number;
  /** The identity provider's host, while the send waits for the user to sign in there (`sign-in-waiting` events). */
  signInHost?: string;
  /** For a History entry's response: how much of its body History kept. */
  bodyKept?: HistoryBodyKept;
  /** A response restored from History (not sent in this Session): when its entry was sent. */
  fromHistory?: string;
  /** The Terminal whose program made this send (a Terminal send, ADR-0016); none for the user's own. */
  origin?: SendOrigin;
  /** The environment this send went out with (`sentEnvironment` when it started), null for none;
   *  unknown (undefined) for a response restored from History. Ask agent names it. */
  environment?: string | null;
  /**
   * The request as `response` went out, masked as History masks it, whoever sent it
   * (`keepSentRequest`): what `httpdesk response` echoes.
   */
  sentRequest?: SentRequest;
}

/** Who a send is made for when it isn't the user's own: the Terminal whose program asked. */

/**
 * How `sendTab` ended, for a caller that reports it (a Terminal send does; the
 * user's own send shows it in the tab):
 * - `sent`: a response came back (whatever its status and tests), to a send made at
 *   `sentAt` (ISO 8601, UTC: its dialogs answered, any token it needs still to acquire)
 *   with `environment` (null: none);
 * - `failed`: the shell refused or couldn't send it, or no response came (`error`;
 *   `maskedError` is it masked as History masks it, null if the shell no longer held it);
 *   `sentRequest` is what went out, masked the same way, null if nothing did;
 * - `cancelled`: cancelled while it was going out, from the window or by the Terminal's
 *   program going away (which may be before it went out: no `runId` then);
 * - `declined`: the user said no to the dialog `asked` (the Prompt variables form,
 *   the production confirmation, the trust question);
 * - `alreadySending`: the tab has a send under way, or one waiting on a dialog;
 * - `invalidSource`: the tab's Source text doesn't parse;
 * - `gone`: there was no such request tab, or it closed before the send ended.
 * `runId` is the send's id in the shell, when it got that far.
 */
export type SendOutcome =
  | { kind: "sent"; runId: string; response: HttpResponse; environment: string | null; sentAt: string }
  | { kind: "failed"; runId: string; error: SendError; maskedError: SendError | null; sentRequest: SentRequest | null; environment: string | null; sentAt: string }
  | { kind: "cancelled"; runId?: string }
  | { kind: "declined"; asked: "prompts" | "server" | "production" | "trust" }
  | { kind: "alreadySending" }
  | { kind: "invalidSource" }
  | { kind: "gone"; runId?: string };

export type { Runner, RunItem, RunItemState } from "./runner.svelte";


export interface Toast {
  id: string;
  kind: "info" | "success" | "warning" | "error";
  message: string;
  /** A button on the toast that follows up on what it reports ("Show files"); clicking it dismisses the toast. */
  action?: { label: string; run: () => void };
  /** Hovered or has selected text: not auto-dismissed (see `holdToast`). */
  held?: boolean;
}

/** An error or a warning: something to act on. It shows the alert icon, stays longer, and stays when a modal opens. */
export function isAlert(kind: Toast["kind"]): boolean {
  return kind === "error" || kind === "warning";
}

/**
 * How long the Prompt form says an answer is remembered: for the request, and for the
 * servers it has gone to (ADR-0016), until the Session ends.
 */
const PROMPTS_REMEMBERED = "Asked once, then remembered for this request and server until you clear the Session, open another workspace or quit. Never saved.";

export { CANCEL, type DialogButton, type DialogField, type DialogState } from "./dialog";

/** A definition's row to open; with `add`, one with an empty value is added if there's none. */
/**
 * A definition the Environments modal is asked to show (`definitionWanted`): `add` adds
 * the variable, empty, where it is missing; `auth` shows the environment's Auth
 * configurations, and `create` opens the New Auth configuration dialog there, calling
 * it with the name of the one created.
 */
export type WantedDefinition = Definition & { add?: boolean; auth?: boolean; create?: (name: string) => void };

/** The user's answer to the Rename variable form: the new name, and the usages
 *  whose references to update (null: rename it in the environments only). */
export interface RenameChoice {
  name: string;
  usages: Usage[] | null;
}

/** A Rename variable form, for environment variable `name` of folder `dir`'s env files. */
export interface Renaming {
  name: string;
  dir: string;
}

/** What Discard changes throws the unsaved edits of: a request, a Request file, or every Request file under a folder. */
export type DiscardScope =
  | { kind: "request"; path: string; key: string }
  | { kind: "file"; path: string }
  | { kind: "folder"; path: string }
  | { kind: "selection"; rows: ExplorerRow[] };

/** Whether `p` is the path `path` or a path under it. */
const isUnder = (path: string, p: string) => p === path || p.startsWith(path + "/") || p.startsWith(path + "\\");

/** A document's state on disk as last read or saved: what Undo checks is unchanged before it gives back unsaved edits. */
const savedState = (doc: Doc) => JSON.stringify([doc.savedOrder, doc.savedHeader, doc.savedRest, doc.savedOrder.split(",").map((k) => doc.saved[k])]);

/**
 * What a Multi-request edit is aimed at: every request of a Request file, every request
 * in a folder and the folders below it (files not open included), or the requests
 * selected in the Explorer, which may span files.
 */
export type MultiEditScope = { kind: "file"; path: string } | { kind: "folder"; path: string } | { kind: "selection"; requests: RequestRef[] };

/** A Multi-request edit's form (Set authorization…, Set header…), for the requests of `scope`. */
export interface MultiEditForm {
  scope: MultiEditScope;
}

/**
 * The user's answer to the Set authorization… form: the authorization, whether it
 * replaces another one, and the warning groups ticked (by the folder of their env file):
 * the requests warned about in those get it too.
 */
export interface AuthorizationChoice {
  auth: Auth;
  replace: boolean;
  warned: string[];
}

/** The user's answer to the Set header… form: the change, and for Set whether it replaces another value (Remove has no Replace: it takes the header from every request that has it). */
export interface HeaderChoice {
  change: HeaderChange;
  replace: boolean;
}

/** A Rename Auth configuration form, for configuration `name` of folder `dir`'s env file,
 *  opened from environment `environment`'s Auth configurations. */
export interface AuthRenaming {
  name: string;
  dir: string;
  environment: string;
}

/** The user's answer to the Rename Auth configuration form: the new name, and whether to update the references to it. */
export interface AuthRenameChoice {
  name: string;
  references: boolean;
}

/** What an edit across files did (`editFiles`): how many files it changed, and the names of those left unsaved: with unsaved edits of their own, or whose save failed. */
interface FilesEdited {
  edited: number;
  /** The files edited, in order. */
  paths: string[];
  dirty: string[];
  failed: string[];
}

/** The user's answer to the Extract to variable form. */
export interface ExtractChoice {
  name: string;
  target: ExtractTarget;
}

/** An Extract to variable form: the selected text, for the request in tab `tabId`. */
export interface Extraction {
  tabId: string;
  value: string;
}

/**
 * A form on screen that the store waits on (Rename variable, Extract to variable):
 * `shown` is what it shows, null when there is none; `answer` closes it with the
 * user's choice (null: cancelled). Asking again cancels one still showing.
 */
class PendingForm<S, C> {
  shown = $state<S | null>(null);
  private resolve: ((choice: C | null) => void) | null = null;

  /** Shows the form and waits for its answer. */
  ask(shown: S): Promise<C | null> {
    this.answer(null);
    return new Promise((resolve) => {
      this.shown = shown;
      this.resolve = resolve;
    });
  }

  answer(choice: C | null) {
    const resolve = this.resolve;
    this.shown = null;
    this.resolve = null;
    resolve?.(choice);
  }
}

export type ModalKind = "env" | "openapi" | "agent-instructions" | "settings" | "about" | "shortcuts" | null;
/** A panel in the panel area below the requests (`PanelArea.svelte`). */
export type PanelId = "session" | "runner" | "problems" | "terminal";
/** What the sidebar shows (`Sidebar.svelte`): the Explorer, or the workspace's History. */
export type SidebarView = "explorer" | "history";
/** A category of the Settings modal: a tab in its rail and the page it shows (`SettingsModal.svelte`). */
export type SettingsCategory = "general" | "requests" | "tls" | "portability" | "history" | "trust";

/** Methods that don't change data, so the production guard lets them through. */
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

const keptByKey = new WeakMap<Request[], () => Map<string, Request>>();

/** A document's requests (its state) by key. */
const byKey = (requests: Request[]) => new Map(requests.map((r) => [r._key!, r]));

const keptDirty = new WeakMap<Doc, () => boolean>();
const keptRequestsDirty = new WeakMap<Doc, () => boolean>();
/** A document's requests' keys, in order, joined (as `savedOrder`). */
const keptOrders = new WeakMap<Request[], () => string>();

/** `doc` (a document's state) was edited since loaded or saved. Edits in an Orphaned tab count too: they exist nowhere on disk. */
function docDirty(doc: Doc): boolean {
  if (kept(keptOrders, doc.file.requests, (rs) => rs.map((r) => r._key).join(",")) !== doc.savedOrder) return true;
  if (JSON.stringify(doc.file.header) !== doc.savedHeader) return true;
  // The text after the last request (a file view edit there changes nothing else).
  if (fileShot(doc.file).rest !== doc.savedRest) return true;
  if (fileEdit(doc)?.parses === false) return true;
  // Kept apart, so text typed in the file view doesn't have every request checked again.
  return kept(keptRequestsDirty, doc, (d) => [...d.file.requests, ...d.orphans].some((r) => requestDirty(d, r)));
}

/** `req` (of `doc`) was edited since loaded or saved; source text that doesn't parse counts as an edit. */
function requestDirty(doc: Doc, req: Request): boolean {
  const shot = docSnapshot(req);
  return doc.saved[req._key!] !== shot || sourceEdit(doc, req, shot)?.parses === false;
}

const ensureKey = (r: Request) => {
  if (!r._key) r._key = uid();
  return r._key;
};

/** How many closed tabs Reopen Closed Tab remembers. */
const CLOSED_TABS_KEPT = 20;

/** A request in the explorer: its file and its key (`_key`). */
export interface RequestRef {
  path: string;
  key: string;
}

/** A row of the Explorer: a folder or file (its path), or a request (its file and key). */
export interface ExplorerRow {
  path: string;
  key?: string;
}

const sameRow = (a: ExplorerRow, b: ExplorerRow) => a.path === b.path && a.key === b.key;

/**
 * What an action on the Explorer selection `rows` acts on, each thing once: the folders
 * and files not inside another one picked, and the requests whose file or folder isn't
 * picked (it goes with them).
 */
export function outermostRows(rows: ExplorerRow[]): { paths: string[]; requests: RequestRef[] } {
  const picked = [...new Set(rows.filter((r) => r.key === undefined).map((r) => r.path))];
  const paths = picked.filter((p) => !picked.some((o) => o !== p && isUnder(o, p)));
  const requests: RequestRef[] = [];
  for (const r of rows)
    if (r.key !== undefined && !paths.some((p) => isUnder(p, r.path)) && !requests.some((q) => sameRow(q, r))) requests.push({ path: r.path, key: r.key });
  return { paths, requests };
}

/** What a single move did: moved, refused (and why), or nothing to do. */
type MoveOutcome = { kind: "moved" } | { kind: "refused"; reason: string } | { kind: "unchanged" };

/** One thing an action on several Explorer rows didn't do, and why. */
type Refusal = { name: string; reason: string };

/** The one toast naming each refusal of an action on several rows: "Not moved: a (why) and b (why)." */
function refusalMessage(verb: string, refusals: Refusal[]): string {
  return `Not ${verb}: ${joinAnd(refusals.map((r) => `${r.name} (${r.reason})`))}.`;
}

/** The first few of `names`, quoted, for a confirmation: "a", "b", "c" and 2 more. */
export function fewNames(names: string[]): string {
  const few = 3;
  const quoted = names.map((n) => `"${n}"`);
  return joinAnd(quoted.length > few ? [...quoted.slice(0, few), `${quoted.length - few} more`] : quoted);
}

/** How many of each kind, for a message: "2 requests, 1 file and 3 folders", leaving out the kinds there are none of. */
function countedKinds(counts: [count: number, noun: string][]): string {
  return joinAnd(counts.filter(([n]) => n).map(([n, noun]) => counted(n, noun)));
}

/** Request `key` of `doc` as last saved (it must have been). */
function savedRequest(doc: Doc, key: string): Request {
  return { ...JSON.parse(doc.saved[key]), _key: key };
}

/** A request the Explorer is acting on, loaded. */
type LoadedRequest = RequestRef & { req: Request };

/** A tab the user closed (Reopen Closed Tab): what it showed, and where it sat in the tab bar. */
type ClosedTab = ({ kind: "request" } & RequestRef & { index: number }) | { kind: "file"; path: string; index: number };

class AppStore {
  root = $state<string | null>(null);
  tree = $state<TreeNode | null>(null);
  docs = $state<Record<string, Doc>>({});
  tabs = $state<Tab[]>([]);
  activeTabId = $state<string | null>(null);
  runs = $state<Record<string, RunState>>({});
  /** The workspace root's own environments (what the Environments modal edits). */
  envSet = $state<EnvironmentSet | null>(null);
  /** The environments of each folder below the root with env files (ADR-0004); see `envSetFor`. */
  envFolders = $state<FolderEnvironments[]>([]);
  envName = $state<string | null>(null);
  settings = $state<AppSettings | null>(null);
  /** Whether the OS appearance is dark, which is what the System theme follows. */
  private systemDark = $state(true);
  private stopWatchingSystem: (() => void) | null = null;
  /** The theme chosen in settings: System for new installs, and for anything
   *  unknown in a hand-edited settings file (as theme.rs and theme-boot.js do). */
  themeChoice = $derived<AppSettings["theme"]>(
    this.settings?.theme === "light" || this.settings?.theme === "dark" ? this.settings.theme : "system",
  );
  /** The Response position: the response on the right ("horizontal", also for a
   *  missing or hand-edited value) or below ("vertical"). Stored under `layout`. */
  responsePosition = $derived<ResponsePosition>(this.settings?.layout === "vertical" ? "vertical" : "horizontal");
  /** Moves the response to `position` and keeps the choice in settings (under `layout`). */
  setResponsePosition(position: ResponsePosition): Promise<boolean> {
    return this.updateSettings({ layout: position });
  }
  /** The Preview tabs switch: on unless a saved `previewTabs: false` turns it off (as lib.rs reads it). */
  previewTabs = $derived(this.settings?.previewTabs !== false);
  /** Turns the Preview tabs switch on or off, for every workspace, and keeps the choice in settings. */
  setPreviewTabs(on: boolean): Promise<boolean> {
    return this.updateSettings({ previewTabs: on });
  }
  /** "Let programs in Terminals use HttpDesk": on unless a saved `terminalAccess: false` turns it off (as lib.rs reads it). */
  terminalAccess = $derived(this.settings?.terminalAccess !== false);
  /** Turns Terminal access on or off. The shell closes its socket at once when it is saved off,
   *  and Terminals started after it is saved on can use the app. */
  async setTerminalAccess(on: boolean): Promise<boolean> {
    const saved = await this.updateSettings({ terminalAccess: on });
    // The shell opens or closes its socket as it saves, so it knows by now.
    await this.refreshTerminalAccessProblem();
    return saved;
  }
  /** Why Terminals can't use the app though the switch is on (the shell couldn't open its
   *  socket), shown beside the switch; null while they can, or while it is off. */
  terminalAccessProblem = $state<string | null>(null);
  /** Asks the shell again why Terminal access isn't available, if it isn't. */
  async refreshTerminalAccessProblem(): Promise<void> {
    this.terminalAccessProblem = await api.terminalAccessProblem().catch(() => null);
  }
  /** The switch "New requests take the file's shared authorization and headers": on unless a
   *  saved `newRequestsTakeShared: false` turns it off (as lib.rs reads it). */
  newRequestsTakeShared = $derived(this.settings?.newRequestsTakeShared !== false);
  /** Turns that switch on or off, for every workspace, and keeps the choice in settings. */
  setNewRequestsTakeShared(on: boolean): Promise<boolean> {
    return this.updateSettings({ newRequestsTakeShared: on });
  }
  /** The Show all files switch: off unless a saved `showAllFiles: true` turns it on (as lib.rs reads it). */
  showAllFiles = $derived(this.settings?.showAllFiles === true);
  /** Turns Show all files on or off, for every workspace, keeps the choice in settings and
   *  reloads the Explorer's tree. */
  setShowAllFiles(on: boolean): Promise<boolean> {
    return this.updateSettings({ showAllFiles: on });
  }
  /** Whether the sidebar is open (else collapsed to its rail, SidebarRail.svelte). Only a
   *  saved `sidebarHidden: true` collapses it; anything else in a hand-edited settings
   *  file opens it (as lib.rs reads it). */
  sidebarShown = $derived(this.settings?.sidebarHidden !== true);
  /** The zoom of the whole interface. A missing, non-numeric or out-of-range
   *  `zoom` in a hand-edited settings file is 100% (as lib.rs reads it). */
  zoom = $derived(zoomOf(this.settings?.zoom));
  /** Which Portability notes show, and how (Settings → Portability): an editor's only when its
   *  switch is `true`, as warnings only when that setting is `true`. Missing, or anything else in a
   *  hand-edited settings file: the editor off, notes. */
  portability = $derived<PortabilitySettings>({
    editors: { vscode: this.settings?.portabilityEditors?.vscode === true, rider: this.settings?.portabilityEditors?.rider === true },
    level: this.settings?.portabilityWarnings === true ? "warning" : "note",
  });
  /** The webview zoom last asked for, to skip repeat calls. */
  private webviewZoom: number | undefined = undefined;
  /** The theme in effect, with System resolved through the OS appearance. */
  effectiveTheme = $derived<"light" | "dark">(this.themeChoice === "system" ? (this.systemDark ? "dark" : "light") : this.themeChoice);
  /** The Theme setting last sent to the shell for the native window, to skip repeat calls (`undefined`: none yet). */
  private appliedTheme: AppSettings["theme"] | undefined = undefined;
  toasts = $state<Toast[]>([]);
  expanded = $state<Record<string, boolean>>({});
  /** The Explorer selection: the rows (folders, files and requests, mixed) picked with
   *  ⌘/Ctrl- or Shift-click, Space or Shift+arrows; none means the selection is the
   *  selected path (`selectPath`), else the active request. Read it with `selectedRows`. */
  treeSelection = $state<ExplorerRow[]>([]);
  /** A row selected in the Explorer that isn't a request (an other file, with Show all
   *  files on), with the tab that was active then: it is the selection until a request is
   *  selected or another tab becomes active. Read it with `selectedPath`. */
  private pathSelection = $state<{ path: string; tab: string | null } | null>(null);
  /** Where a Shift-click range starts: the row last clicked or toggled. */
  private selectionAnchor: ExplorerRow | null = null;
  modal = $state<ModalKind>(null);
  /** Set by Update import… in the Explorer: the import folder the Import wizard opens on,
   *  in update mode, loading the spec from the recorded source. The wizard takes it. */
  openapiUpdateFolder = $state<string | null>(null);
  private shownPanel = $state<PanelId | null>(null);
  /** The panel shown below the requests, if any. */
  get panel(): PanelId | null {
    return this.shownPanel;
  }
  set panel(panel) {
    this.shownPanel = panel;
    if (!panel) this.panelFilled = false;
  }
  /** Whether the panel shown is a Filled panel (GLOSSARY). In memory only, and false
   *  while no panel shows, so the next one opens at its normal size. */
  panelFilled = $state(false);

  /** Gives a Filled panel its normal size back: the user turned to something it covers. */
  restorePanel() {
    this.panelFilled = false;
  }
  /** Set to ask the panel area to put focus in the shown panel's list; it clears this. */
  panelFocusWanted = $state(false);
  /** What the sidebar shows, and while collapsed the view its rail marks (what ⌘B
   *  reopens). Not part of the Layout: each start shows the Explorer. */
  sidebarView = $state<SidebarView>("explorer");
  dialog =$state<DialogState | null>(null);
  private extractForm = new PendingForm<Extraction, ExtractChoice>();
  /** The Extract to variable form on screen (`ExtractVariable.svelte`), if any. */
  get extraction(): Extraction | null {
    return this.extractForm.shown;
  }
  /** True until `init` has finished reopening the last workspace, so the
   *  Welcome screen doesn't flash first. */
  starting = $state(true);
  /** Set to ask the sidebar search box to take focus; it clears this once it has.
   *  Like `panelFocusWanted`, and the next two. */
  searchFocusWanted = $state(false);
  /** Set to ask the sidebar's Explorer, or its History list, to take focus (Focus
   *  Explorer, Focus History): on the row last focused, else the list's current row.
   *  Each clears its own once it has, which may be only once it has loaded. */
  explorerFocusWanted = $state(false);
  /** Set to ask the Explorer to move its focus to this row (after a Delete took the
   *  focused one); it clears this once it has. */
  explorerRowWanted = $state<ExplorerRow | null>(null);
  historyFocusWanted = $state(false);
  /** The category the Settings modal shows (`openSettings` selects it). It outlives
   *  the modal, so Settings reopens where it was left, but only for this run: it is
   *  never saved in app settings or on disk. */
  settingsCategory = $state<SettingsCategory>("general");
  /** Set to ask Settings → General to put focus on the Agent command (Ask agent's "Starts: …"); it clears this. */
  agentCommandWanted = $state(false);
  /** Fix-it requests from the error panel, each cleared by the component that
   *  acts on it: the tab whose request editor should show its Settings, and the
   *  environment picker. */
  requestSettingsFor = $state<string | null>(null);
  /** A variable definition whose row a hover card's Edit asked for: the request's
   *  Settings or the Environments modal focuses it and clears this. With `add`
   *  (an Undefined variable's quick fix), an empty row is added first if there's none. */
  definitionWanted = $state<WantedDefinition | null>(null);
  envPickerWanted = $state(false);
  /** How the Environments matrix sorts its rows (its Variable header): for this app session only, never saved. */
  envMatrixSort = $state<MatrixSort>("asc");
  /** Find usages results shown in the sidebar (`usages` null while searching); null when closed. */
  usages = $state<{ name: string; usages: Usage[] | null } | null>(null);
  private usagesSeq = 0;
  /** A Find usages result asked to show this field of the tab's request: its
   *  request editor switches to it and clears this. */
  fieldWanted = $state<{ tabId: string; field: UsageField } | null>(null);
  /** A tab whose request editor takes focus, where its editing starts (the URL, or the .http
   *  source while that is shown), as the OpenAPI import leaves the request it opened: its
   *  request editor focuses and clears this. */
  editorFocusWanted = $state<string | null>(null);
  private renameForm = new PendingForm<Renaming, RenameChoice>();
  /** The Rename variable form on screen (`RenameVariable.svelte`), if any. */
  get renaming(): Renaming | null {
    return this.renameForm.shown;
  }
  private authRenameForm = new PendingForm<AuthRenaming, AuthRenameChoice>();
  /** The Rename Auth configuration form on screen (`RenameAuthConfiguration.svelte`), if any. */
  get authRenaming(): AuthRenaming | null {
    return this.authRenameForm.shown;
  }

  private setAuthorizationForm = new PendingForm<MultiEditForm, AuthorizationChoice>();
  /** The Set authorization… form on screen (`SetAuthorization.svelte`), if any. */
  get settingAuthorization(): MultiEditForm | null {
    return this.setAuthorizationForm.shown;
  }

  private setHeaderForm = new PendingForm<MultiEditForm, HeaderChoice>();
  /** The Set header… form on screen (`SetHeader.svelte`), if any. */
  get settingHeader(): MultiEditForm | null {
    return this.setHeaderForm.shown;
  }

  activeTab = $derived(this.tabs.find((t) => t.id === this.activeTabId) ?? null);

  /** "Get users — my-api — staging": the active request (as its tab names it), the
   *  workspace and the active environment, dropping what doesn't apply; "HttpDesk"
   *  with no workspace. The request leads because the Dock, taskbar and window
   *  switcher cut long titles off at the end. App.svelte applies it. */
  windowTitle = $derived.by(() => {
    if (!this.root) return "HttpDesk";
    const req = this.requestFor(this.activeTab);
    const shown = this.activeTab?.kind === "file" ? basename(this.activeTab.path) : req && displayName(req);
    return [shown, basename(this.root), this.envName].filter(Boolean).join(" — ");
  });

  /** Every environment name in the workspace (the picker lists them all). */
  envNames = $derived(orderedNames(environmentNames(this.envSet, this.envFolders), this.environmentOrder()));

  /** The environments a request in the file at `path` is sent with: its nearest folder's (ADR-0004). */
  envSetFor(path: string): EnvironmentSet | null {
    return environmentsFor(this.envSet, this.envFolders, this.folderOf(path));
  }

  /** The folder holding the file at `path`, relative to the workspace root ("" at the root, or with no workspace). */
  folderOf(path: string): string {
    return this.root ? folderOf(this.root, path) : "";
  }

  // ---------------------------------------------------------------- lifecycle

  async init() {
    try {
      await this.start();
    } finally {
      this.starting = false;
    }
  }

  private async start() {
    try {
      this.settings = await api.getSettings();
    } catch (e) {
      this.toast("error", errorMessage(e));
    }
    this.watchSystemTheme();
    this.appliedTheme = undefined;
    this.applyTheme();
    // The shell already applied the saved zoom before the first paint (theme.rs); this agrees with it.
    this.webviewZoom = undefined;
    this.applyZoom();
    await this.migratePaneSizes();
    await listen<{ paths: string[] }>("workspace-changed", (e) => this.onExternalChange(e.payload.paths));
    await listen<{ root: string }>("workspace-missing", (e) => this.onWorkspaceMissing(e.payload.root));
    await listen<{ message: string }>("workspace-watch-error", (e) => this.onWatchError(e.payload.message));
    await listen<{ runId: string; received: number }>("send-progress", (e) =>
      this.onSendProgress(e.payload.runId, e.payload.received),
    );
    await listen<{ runId: string; host: string | null }>("sign-in-waiting", (e) =>
      this.onSignInWaiting(e.payload.runId, e.payload.host),
    );
    await listen<RunProgress>("run-progress", (e) => this.onRunProgress(e.payload));
    // The window's close button, and on macOS ⌘Q / Dock Quit (the shell always
    // turns those into a close request; see quit.rs). With nothing unsaved and
    // no program running in a Terminal the window closes at once, which quits the app.
    await getCurrentWindow().onCloseRequested(async (e) => {
      if (!(await this.confirmQuit())) e.preventDefault();
    });
    // Tells the shell whether a logout or shutdown needs to ask first.
    let unsaved = false;
    $effect.root(() => {
      $effect(() => {
        const now = this.dirtyDocs().length > 0;
        if (now !== unsaved) api.setUnsaved((unsaved = now)).catch(() => {});
      });
      // Saves the open workspace's Layout once its changes settle.
      $effect(() => this.layout.track());
      // The Problems panel reads an open document again once its edits pause.
      $effect(() => this.problems.track());
      // The Problems count follows the list once it stops changing.
      $effect(() => this.problems.settle());
      // A restored tab loads its last response from History the first time it shows.
      $effect(() => {
        const id = this.activeTabId;
        if (id && this.unshown.delete(id)) untrack(() => void this.showLastResponse(id));
      });
    });
    // Forget recent workspaces whose folders are gone, then reopen the last one.
    const recent = this.settings?.recentWorkspaces ?? [];
    const exists = await Promise.all(recent.map((p) => api.pathExists(p).catch(() => true)));
    if (exists.includes(false)) await this.updateSettings({ recentWorkspaces: recent.filter((_, i) => exists[i]) });
    if (recent.length && exists[0]) await this.openWorkspace(recent[0]);
  }

  /** Moves pane sizes older versions kept in localStorage into settings, once. */
  private async migratePaneSizes() {
    const legacy = legacyPaneSizes();
    if (!legacy || !this.settings) return;
    // Kept until the settings are saved, so a failed save can try again next start.
    if (!Object.keys(legacy.patch).length || (await this.updateSettings(legacy.patch))) legacy.remove();
  }

  /** Tracks the OS appearance, re-applying the theme when it changes while System is chosen. */
  private watchSystemTheme() {
    this.stopWatchingSystem?.();
    const query = globalThis.matchMedia?.("(prefers-color-scheme: dark)");
    if (!query) return;
    this.systemDark = query.matches;
    const onChange = (e: { matches: boolean }) => {
      this.systemDark = e.matches;
      if (this.themeChoice === "system") this.applyTheme();
    };
    query.addEventListener("change", onChange);
    this.stopWatchingSystem = () => query.removeEventListener("change", onChange);
  }

  /** Applies the theme to the page and to the native window (title bar, scrollbars). */
  applyTheme() {
    const root = document.documentElement;
    if (root.dataset.theme !== this.effectiveTheme) {
      root.dataset.theme = this.effectiveTheme;
      // Open Terminals hold the colours they were given: they read the new ones, now that the page has them.
      this.terminals.recolor();
    }
    // The shell pins the window for a fixed theme; System lets it (and so prefers-color-scheme)
    // follow the OS, so an OS change while on System needs no call.
    const theme = this.themeChoice;
    if (theme === this.appliedTheme) return;
    this.appliedTheme = theme;
    api.setWindowTheme(theme).catch(() => {});
  }

  /** Applies the zoom to the whole webview: the sidebar, editors, previews and modals together. */
  applyZoom() {
    if (this.zoom === this.webviewZoom) return;
    this.webviewZoom = this.zoom;
    getCurrentWebview()
      .setZoom(this.zoom)
      .catch(() => {});
  }

  /** Opens the sidebar if it's collapsed, on `view`, for what puts its results or focus
   *  there (Search Requests and Find usages, in the Explorer; Focus Explorer, Focus History
   *  and the rail's buttons). */
  showSidebar(view: SidebarView = "explorer") {
    this.sidebarView = view;
    if (!this.sidebarShown) void this.updateSettings({ sidebarHidden: false });
  }

  /** Opens the sidebar on `view` and asks that view's list to take focus (Focus Explorer,
   *  Focus History, the rail's buttons). */
  focusSidebar(view: SidebarView) {
    this.showSidebar(view);
    if (view === "explorer") this.explorerFocusWanted = true;
    else this.historyFocusWanted = true;
  }

  /** Applies and saves settings; a failed save shows an error toast and returns false. */
  async updateSettings(patch: Partial<AppSettings>): Promise<boolean> {
    if (!this.settings) return false;
    const hadPreviewTabs = this.previewTabs;
    const hadAllFiles = this.showAllFiles;
    Object.assign(this.settings, patch);
    // Turning the Preview tabs switch off (here or in the Settings window) keeps the open Preview tab.
    if (hadPreviewTabs && !this.previewTabs && this.previewTab) this.keepTab(this.previewTab.id);
    this.applyTheme();
    this.applyZoom();
    const saved = this.saveSettings();
    if (hadAllFiles && !this.showAllFiles) this.leaveShownFile();
    // The shell lists the tree by the saved switch, so the tree reloads once it has it.
    if (hadAllFiles !== this.showAllFiles) {
      await saved;
      await this.refreshTree();
    }
    return saved;
  }

  private settingsSave: Promise<boolean> | null = null;
  private nextSettingsSave: Promise<boolean> | null = null;

  /**
   * Saves the whole settings object. Only one save runs at a time: changes made
   * while one runs share a single follow-up save, which snapshots the settings
   * when it starts, so an older snapshot can never be written last.
   */
  private saveSettings(): Promise<boolean> {
    if (this.nextSettingsSave) return this.nextSettingsSave;
    if (!this.settingsSave) return this.startSettingsSave();
    this.nextSettingsSave = this.settingsSave.then(() => {
      this.nextSettingsSave = null;
      return this.startSettingsSave();
    });
    return this.nextSettingsSave;
  }

  private startSettingsSave(): Promise<boolean> {
    const save = this.writeSettings().finally(() => {
      if (this.settingsSave === save) this.settingsSave = null;
    });
    this.settingsSave = save;
    return save;
  }

  private async writeSettings(): Promise<boolean> {
    try {
      await api.saveSettings($state.snapshot(this.settings) as AppSettings);
      return true;
    } catch (e) {
      this.toast("error", `Could not save settings: ${errorMessage(e)}`);
      return false;
    }
  }

  /**
   * The one question asked before leaving the open workspace behind (closing the
   * window, which quits, or opening another workspace): about files with unsaved
   * changes, and about programs still running in Terminals, which leaving ends.
   * A Terminal at its shell's prompt is ended without asking. True to go ahead:
   * there was nothing to ask about, or the user said to (and Save all saved
   * every file).
   */
  private async confirmLeaving(to: "quit" | "workspace"): Promise<boolean> {
    // Text typed a moment ago counts: it's read before the documents are asked about.
    const typing = Object.keys(this.docs).filter((p) => this.texts.waiting(p));
    const [programs] = await Promise.all([this.terminals.running(), ...typing.map((p) => this.texts.readNow(p))]);
    const dirty = this.dirtyDocs();
    if (!dirty.length && !programs.length) return true;
    const names = [...new Set(programs)];
    const running = programs.length
      ? `${joinAnd(names)} ${names.length > 1 ? "are" : "is"} still running in ${programs.length > 1 ? "Terminals" : "a Terminal"}. ` +
        `${to === "quit" ? "Quitting" : "Opening another workspace"} ends ${names.length > 1 ? "them" : "it"}.`
      : "";
    if (!dirty.length) {
      // Nothing can bring a program back: a stray Enter ends none.
      const r = await this.choose(`Program${names.length > 1 ? "s" : ""} still running`, running, [
        { ...CANCEL, focus: true },
        { label: to === "quit" ? "Quit" : "Open workspace", value: "go", role: "primary", danger: true },
      ]);
      return r.button === "go";
    }
    const summary = `${dirty.length} file${dirty.length > 1 ? "s have" : " has"} unsaved changes.`;
    const question = to === "workspace" ? "Save them before opening another workspace?" : "";
    const r = await this.choose("Unsaved changes", [summary, running, question].filter(Boolean).join(" "), [
      CANCEL,
      { label: "Don't save", value: "discard", role: "destructive", danger: true },
      { label: "Save all", value: "save", role: "primary" },
    ]);
    if (r.button === "cancel") return false;
    if (r.button === "save") {
      await this.saveAll();
      if (this.dirtyDocs().length) return false; // a save failed; it was reported
    }
    return true;
  }

  private quitting = false;

  /** Whether the window may close (and the app quit). Asks about unsaved files
   *  and programs running in Terminals; a request made while one is already
   *  asking is turned down. */
  async confirmQuit(): Promise<boolean> {
    if (this.quitting) return false;
    this.quitting = true;
    try {
      if (!(await this.confirmLeaving("quit"))) return false;
      await this.layout.flush();
      return true;
    } finally {
      this.quitting = false;
    }
  }

  /** The recent workspaces other than the open one, as many as the workspace menus list (the top bar's, Open Recent). */
  get otherRecentWorkspaces(): string[] {
    return (this.settings?.recentWorkspaces ?? []).filter((w) => w !== this.root).slice(0, 8);
  }

  async openWorkspace(path: string) {
    if (!(await this.confirmLeaving("workspace"))) return;
    await this.layout.flush();
    try {
      const info = await api.openWorkspace(path);
      // The last workspace's Layout was saved; this one's is saved once it's restored.
      this.layout.reset();
      // The shell started a new Session for it, so nothing from the last one shows.
      this.session.reset();
      this.missingRoot = null;
      if (info.gitignoreUpdated) this.gitignoreUpdated("");
      this.problems.reset();
      this.root = info.root;
      // In the background: the shell reads every file off the main thread.
      void this.problems.scan();
      this.trust.reset();
      this.tree = info.tree;
      // Reads still under way are the last workspace's: none is shared or kept.
      this.opens++;
      this.loading.clear();
      this.docs = {};
      this.tabs = [];
      this.unshown.clear();
      this.closed = [];
      this.history.reset();
      for (const run of Object.values(this.runs)) this.releaseResponse(run.response);
      this.runs = {};
      this.runnerStore.reset();
      if (this.panel === "runner") this.panel = null;
      // The shell ended the last workspace's Terminals (ADR-0012). This one starts none
      // until the user shows the Terminal panel.
      this.terminals.reset();
      this.askingAgent = null;
      this.agentHint.reset();
      if (this.panel === "terminal") this.panel = null;
      this.restorePanel();
      this.activeTabId = null;
      this.expanded = { [info.root]: true };
      this.clearTreeSelection();
      this.undoStep = null;
      let restored!: () => void;
      this.restored = new Promise((r) => (restored = r));
      try {
        await this.layout.restore(info.root, info.tree);
      } finally {
        restored();
      }
      this.settings = await api.getSettings();
      await this.loadEnvironments();
      const saved = this.settings?.environments[info.root] ?? null;
      this.envName = saved && this.envNames.includes(saved) ? saved : null;
    } catch (e) {
      this.toast("error", errorMessage(e));
    }
  }

  /** A workspace folder that was deleted or moved while open; the user has been told. */
  private missingRoot: string | null = null;

  async refreshTree() {
    if (!this.root || this.root === this.missingRoot) return;
    try {
      this.tree = await api.getTree();
    } catch (e) {
      this.toast("error", errorMessage(e));
    }
  }

  // ---------------------------------------------------------------- documents

  /** `orphans` keep their snapshot from `prevSaved`, so their edits still show as unsaved. */
  private makeDoc(path: string, file: HttpFile, orphans: Request[] = [], prevSaved: Record<string, string> = {}): Doc {
    file.requests.forEach(ensureKey);
    const orphanSaved = orphans.filter((r) => r._key! in prevSaved).map((r) => [r._key!, prevSaved[r._key!]]);
    return {
      path,
      file,
      saved: Object.fromEntries([...orphanSaved, ...file.requests.map((r) => [r._key!, snapshot(r)])]),
      savedOrder: file.requests.map((r) => r._key).join(","),
      savedHeader: JSON.stringify(file.header),
      savedRest: restShot(file),
      externalChange: false,
      missing: false,
      orphans,
      sources: {},
      fileText: null,
    };
  }

  /** The reads of the open workspace's files under way, which a load of the same file shares. */
  private loading = new Map<string, Promise<Doc | null>>();
  /** Goes up as each workspace opens, so a read the last one started knows it's stale. */
  private opens = 0;
  /** Settles once the opening workspace's Layout has started reading its tabs' files. */
  private restored: Promise<void> = Promise.resolve();

  /** Loads (once) and caches a document. Concurrent callers share one read so
   *  request keys stay stable; a second parse would orphan open tabs. While a
   *  workspace opens, it waits for the Layout's reads to start, so a file the
   *  Layout re-attaches tabs to is read by it first. Null if another workspace
   *  opened meanwhile. */
  async loadDoc(path: string): Promise<Doc | null> {
    const open = this.opens;
    await this.restored;
    if (this.opens !== open) return null;
    return this.readDoc(path, { report: true });
  }

  /**
   * `loadDoc`, and a failed read reported only with `report`. With `prepare` (the
   * Layout's restore re-attaching tabs), the file is read afresh, never an earlier
   * read's, and `prepare` sees its requests before they get keys. Null if another
   * workspace opened meanwhile.
   */
  private readDoc(path: string, how: { prepare?: (requests: Request[]) => void; report?: boolean }): Promise<Doc | null> {
    if (!how.prepare) {
      if (this.docs[path]) return Promise.resolve(this.docs[path]);
      const reading = this.loading.get(path);
      if (reading) return reading;
    }
    const open = this.opens;
    const read = async () => {
      try {
        const file = await api.readHttpFile(path);
        if (this.opens !== open) return null;
        how.prepare?.(file.requests);
        this.docs[path] ??= this.makeDoc(path, file);
        return this.docs[path];
      } catch (e) {
        if (how.report && this.opens === open) this.toast("error", errorMessage(e));
        return null;
      }
    };
    // Another workspace's read of the same path may have taken its place meanwhile.
    const pending = read().finally(() => this.loading.get(path) === pending && this.loading.delete(path));
    this.loading.set(path, pending);
    return pending;
  }

  /** Re-reads documents that are already open after the app itself rewrote
   *  them (e.g. OpenAPI regeneration); our own writes produce no watcher event. */
  async reloadOpen(paths: string[]) {
    const written = new Set(paths);
    const open = Object.keys(this.docs);
    // The paths a command names are resolved (symlinked folders); the documents', as the tree has them.
    const resolved = open.length ? await api.resolvePaths(open).catch(() => open) : [];
    for (const [i, p] of open.entries()) if (written.has(p) || written.has(resolved[i] ?? "")) await this.reload(p);
  }

  /** A request tab's request (a file view has none). */
  requestFor(tab: Tab | null): Request | undefined {
    if (!isRequestTab(tab)) return undefined;
    return this.findRequest(tab.path, tab.key);
  }

  /** A request of the document: in the file, or held by an Orphaned tab. */
  private findRequest(path: string, key: string): Request | undefined {
    const doc = this.docs[path];
    return doc && (kept(keptByKey, doc.file.requests, byKey).get(key) ?? doc.orphans.find((r) => r._key === key));
  }

  /** True for an Orphaned tab: its request is no longer in the file on disk. */
  isOrphaned(tab: Tab): boolean {
    const doc = this.docs[tab.path];
    return !!doc && (doc.missing || (tab.kind === "request" && doc.orphans.some((r) => r._key === tab.key)));
  }

  /** Edited since loaded or saved; source text that doesn't parse counts as an edit too. */
  isRequestDirty(path: string, key: string): boolean {
    const doc = this.docs[path];
    const req = this.findRequest(path, key);
    return !!doc && !!req && requestDirty(doc, req);
  }

  /** Edits in an Orphaned tab count too: they exist nowhere on disk. */
  isDocDirty(path: string): boolean {
    const doc = this.docs[path];
    return !!doc && kept(keptDirty, doc, docDirty);
  }

  dirtyDocs(): string[] {
    return Object.keys(this.docs).filter((p) => this.isDocDirty(p));
  }

  /** Saves the file. Orphaned requests with edits, or listed in `revive`, are
   *  appended to it; unedited ones stay orphaned so a request another editor
   *  removed isn't silently restored. */
  async save(path: string, revive: string[] = []): Promise<boolean> {
    return this.inTurn(path, async () => {
      if (!(await this.settleUnparsed([path]))) return false;
      const doc = this.docs[path];
      return !!doc && this.write(path, doc, $state.snapshot(doc.file) as HttpFile, { revive });
    });
  }

  /** Per file, the last of its saves and changes from outside its views under way. Each
   *  starts from what the one before it left: overlapping, one would write the file
   *  without the other's change. */
  private turns = new Map<string, Promise<unknown>>();

  /** Runs `task`, which saves or changes the file at `path`, once those under way there end. It mustn't wait for another turn there. */
  private inTurn<T>(path: string, task: () => Promise<T>): Promise<T> {
    const before = this.turns.get(path);
    const done = before ? before.then(task) : task();
    const settled = done.then(() => {}, () => {});
    this.turns.set(path, settled);
    void settled.then(() => {
      if (this.turns.get(path) === settled) this.turns.delete(path);
    });
    return done;
  }

  /**
   * Writes `file` (`doc`'s, or a copy of it that `change` was made to) to `path`, then puts
   * it in the document's place, saved. What was edited there meanwhile stays, as unsaved
   * edits (`savedAs`). False, saying why, when it can't be written. `revive` as for `save`.
   */
  private async write(path: string, doc: Doc, file: HttpFile, { revive = [], change }: { revive?: string[]; change?: (file: HttpFile) => void } = {}): Promise<boolean> {
    try {
      const was = FileStamp.of(doc.file);
      const wasOrphans = doc.orphans.map(snapshot).join();
      const wasSources = { ...doc.sources };
      const wasText = doc.fileText;
      const back = doc.orphans.filter((r) => revive.includes(r._key!) || doc.saved[r._key!] !== snapshot(r)).map((r) => r._key!);
      // Text that preceded the request in the old file may still be there.
      const putBack = (to: HttpFile) => to.requests.push(...doc.orphans.filter((r) => back.includes(r._key!)).map((r) => ({ ...($state.snapshot(r) as Request), leading: "" })));
      putBack(file);
      const sent = { ...fileShot(file), requests: new Map(file.requests.map((r) => [r._key!, { shot: snapshot(r), leading: r.leading }])) };
      const keys = file.requests.map((r) => r._key!);
      const fresh = await api.saveHttpFile(path, file);
      // Same order and count as what we sent: carry keys over by index.
      fresh.requests.forEach((r, i) => (r._key = keys[i] ?? uid()));
      // Text typed during the save, and not read yet, was typed over the file as it was.
      if (this.texts.waiting(path)) await this.texts.readNow(path);
      const edited =
        this.docs[path] === doc &&
        (!was.matches(doc.file) || doc.orphans.map(snapshot).join() !== wasOrphans || doc.fileText !== wasText || Object.entries(doc.sources).some(([key, edit]) => wasSources[key] !== edit));
      this.fromElsewhere(() => {
        const orphans = doc.orphans.filter((r) => !back.includes(r._key!));
        const next = this.makeDoc(path, fresh, orphans, doc.saved);
        if (!edited) {
          this.docs[path] = next;
          return;
        }
        change?.(doc.file);
        putBack(doc.file);
        this.savedAs(doc, next, sent);
      });
      for (const t of this.tabs) if (t.path === path) delete this.prefills[t.id];
      return true;
    } catch (e) {
      this.toast("error", `Save failed: ${errorMessage(e)}`);
      return false;
    }
  }

  /**
   * `doc`, edited while its file was written, is saved as `next`: only what differs from
   * what was `sent` stays an unsaved edit. The rest becomes as it reads from the file.
   */
  private savedAs(doc: Doc, next: Doc, sent: { header: string; rest: string; requests: Map<string, { shot: string; leading: string }> }) {
    const fresh = new Map(next.file.requests.map((r) => [r._key!, r]));
    const now = { header: JSON.stringify(doc.file.header), rest: restShot(doc.file) };
    // Text that doesn't parse goes with the file, or the request, just as it is.
    if (fileEdit(doc)?.parses !== false) {
      doc.file.requests = doc.file.requests.map((r) => {
        const [was, saved] = [sent.requests.get(r._key!), fresh.get(r._key!)];
        if (!was || !saved || sourceEdit(doc, r)?.parses === false) return r;
        if (was.shot === snapshot(r)) return saved;
        return was.leading === r.leading ? { ...r, leading: saved.leading, blankBefore: undefined } : r;
      });
      if (now.header === sent.header) doc.file.header = next.file.header;
      if (now.rest === sent.rest) {
        doc.file.trailing = next.file.trailing;
        doc.file.blankBeforeTrailing = undefined;
      }
    }
    const { saved, savedOrder, savedHeader, savedRest, orphans } = next;
    Object.assign(doc, { saved, savedOrder, savedHeader, savedRest, orphans, textHandedOn: undefined, externalChange: false, missing: false });
  }

  /**
   * Makes `change` to the file at `path` from outside its views (the Explorer's actions,
   * edits across files), saving it straight away if it was clean. A clean file is written
   * changed before the document shows it, so it never reads as unsaved meanwhile; if that
   * fails, the change stays as an unsaved edit. `change` may run twice, on a copy then on
   * the document's file, edited meanwhile perhaps, so it touches only the file it's given
   * and takes requests by key, any of them gone. What it returns, or null when the
   * document went meanwhile, or a view holds text that doesn't parse that the change to
   * requests `touched` would stop standing for (`refused`).
   */
  private async changeFile<T>(path: string, change: (file: HttpFile) => T, touched: string[] = []): Promise<T | null> {
    return (await this.changeAndSave(path, change, touched))?.result ?? null;
  }

  /** `changeFile`, saying too whether the file was `saved`, left with the unsaved edits it had (`dirty`), or `failed` to save. */
  private changeAndSave<T>(path: string, change: (file: HttpFile) => T, touched: string[] = []): Promise<Changed<T> | null> {
    return this.inTurn(path, () => this.changeInTurn(path, change, touched));
  }

  /** `changeAndSave`, for a caller whose turn it is (`inTurn`). */
  private async changeInTurn<T>(path: string, change: (file: HttpFile) => T, touched: string[] = []): Promise<Changed<T> | null> {
    // Text typed a moment before is an unsaved edit once it's read.
    await this.texts.readNow(path);
    const doc = this.docs[path];
    if (!doc || this.refused(path, touched)) return null;
    let result!: T;
    const make = (file: HttpFile) => void (result = change(file));
    const wasClean = !this.isDocDirty(path);
    if (wasClean) {
      // Cloned too: outside a browser, Svelte's snapshot is the document's own file.
      const file = structuredClone($state.snapshot(doc.file) as HttpFile);
      make(file);
      if (await this.write(path, doc, file, { change: make })) return { result, as: "saved" };
      if (this.docs[path] !== doc) return null;
    }
    this.fromElsewhere(() => make(doc.file));
    return { result, as: wasClean ? "failed" : "dirty" };
  }

  /** Saves a tab's file; an Orphaned tab's request is written back into it. */
  async saveTab(tab: Tab): Promise<boolean> {
    return this.save(tab.path, tab.kind === "request" ? [tab.key] : []);
  }

  async saveActive() {
    const tab = this.activeTab;
    if (tab) await this.saveTab(tab);
  }

  /** Saves every unsaved file, after asking about all their text that doesn't parse
   *  (Cancel saves none of them). */
  async saveAll() {
    if (!(await this.settleUnparsed(Object.keys(this.docs)))) return;
    for (const p of this.dirtyDocs()) await this.save(p);
  }

  /** The unsaved Request files Explorer rows `rows` cover, each once: a file covers itself,
   *  a request its file, a folder every Request file under it at any depth. */
  private unsavedFilesOf(rows: ExplorerRow[]): string[] {
    const dirty = this.dirtyDocs();
    // A file row covers itself: isUnder counts a path as under itself.
    return dirty.filter((p) => rows.some((r) => (r.key === undefined ? isUnder(r.path, p) : r.path === p)));
  }

  /** Whether Save on Explorer rows `rows` (`saveRows`) has anything to save. */
  canSaveRows(rows: ExplorerRow[]): boolean {
    return this.unsavedFilesOf(rows).length > 0;
  }

  /**
   * Save on Explorer rows `rows` (GLOSSARY "Explorer selection"): saves every unsaved
   * Request file they cover, each once, after asking about all their text that doesn't
   * parse (Cancel saves none of them). False on Cancel or a failed save.
   */
  async saveRows(rows: ExplorerRow[]): Promise<boolean> {
    const paths = this.unsavedFilesOf(rows);
    if (!(await this.settleUnparsed(paths))) return false;
    let ok = true;
    for (const p of paths) if (this.isDocDirty(p)) ok = (await this.save(p)) && ok;
    return ok;
  }

  /**
   * Before `paths` are saved: asks, in turn, what to keep of each text that doesn't
   * parse in their views (`askWhatToKeep`), then applies every answer. False on
   * Cancel, and then nothing changes. Text typed but not yet read is read first.
   */
  async settleUnparsed(paths: string[]): Promise<boolean> {
    await Promise.all(paths.map((p) => this.texts.readNow(p)));
    const answers: [UnparsedText, KeepChoice][] = [];
    for (const text of paths.flatMap((p) => this.texts.unparsed(p))) {
      const choice = await this.askWhatToKeep(text);
      if (choice === "cancel") return false;
      answers.push([text, choice]);
    }
    for (const [text, choice] of answers) {
      if (choice === "written") text.saveAsWritten();
      else text.revert();
    }
    return true;
  }

  /** The Save as written / Revert to last valid dialog for one text that doesn't parse. */
  async askWhatToKeep(text: UnparsedText): Promise<KeepChoice> {
    const revert = { label: "Revert to last valid", value: "revert" };
    if (!text.canSaveAsWritten) {
      const r = await this.choose(
        `Revert "${text.name}" to the last valid ${text.noun}?`,
        `Nothing could be read from its text, so it can't be saved as written. The text you typed is discarded and the last valid ${text.noun} is saved instead. Undo in its editor brings the text back.`,
        [{ ...CANCEL, focus: true }, { ...revert, role: "primary", danger: true }],
      );
      return r.button === "revert" ? "revert" : "cancel";
    }
    if (text.asText) {
      const r = await this.choose(
        `Save "${text.name}" as written?`,
        `Its text has no request line. Save it as written and it stays in the file as text, not a request, and its tab closes. Or revert: the text you typed is discarded and the last valid ${text.noun} is saved. Undo in its editor brings the text back.`,
        [CANCEL, { ...revert, role: "destructive", danger: true }, { label: "Save as written", value: "written", role: "primary" }],
      );
      return r.button === "written" || r.button === "revert" ? r.button : "cancel";
    }
    const r = await this.choose(
      `Save "${text.name}" as written?`,
      `${text.problem ? `${text.problem} ` : "Its text doesn't parse. "}Save it as written, with the lines that don't parse kept as they are, or revert: the text you typed is discarded and the last valid ${text.noun} is saved. Undo in its editor brings the text back.`,
      [CANCEL, { ...revert, role: "destructive", danger: true }, { label: "Save as written", value: "written", role: "primary" }],
    );
    return r.button === "written" || r.button === "revert" ? r.button : "cancel";
  }

  /** Reloads from disk, keeping tabs attached to the same requests where possible.
   *  Tabs whose request can't be found any more become Orphaned tabs, except the
   *  Preview tab, which closes (see `dropVanishedPreview`). */
  async reload(path: string) {
    const old = this.docs[path];
    let file: HttpFile;
    try {
      file = await api.readHttpFile(path);
    } catch {
      if (old) this.markMissing(path);
      return;
    }
    let orphans: Request[] = [];
    if (old) {
      // Earlier orphans can re-attach too, e.g. when the other editor undoes its change.
      const known = (r: Request, position: number | null): KnownRequest => ({ key: r._key!, name: r.name, method: r.method, url: r.url, position });
      const unused = reattach([...old.file.requests.map((r, i) => known(r, i)), ...old.orphans.map((r) => known(r, null))], file.requests);
      this.dropVanishedPreview((t) => t.path === path && t.kind === "request" && unused.has(t.key));
      const held = new Set(this.tabs.flatMap((t) => (t.kind === "request" && t.path === path ? [t.key] : [])));
      orphans = [...old.file.requests, ...old.orphans].filter((r) => unused.has(r._key!) && held.has(r._key!));
    }
    this.fromElsewhere(() => (this.docs[path] = this.makeDoc(path, file, orphans, old?.saved)));
  }

  /** The file at `path` is gone from disk: its kept tabs become Orphaned tabs, and its Preview tab closes. */
  private markMissing(path: string) {
    this.docs[path].missing = true;
    this.dropVanishedPreview((t) => t.path === path);
  }

  /**
   * Closes the Preview tab if `vanished` (its request or file is gone from disk), rather
   * than leave it an Orphaned tab: it holds no edits or response of its own, so nothing
   * is lost. Quietly, like a replaced Preview tab: no question, no toast, and not on the
   * Reopen Closed Tab list.
   */
  private dropVanishedPreview(vanished: (tab: Tab) => boolean) {
    const tab = this.previewTab;
    if (tab && vanished(tab)) this.removeTab(tab.id);
  }

  private reloadTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * Whether `file`, fresh from disk, is still what the document was last loaded or saved
   * as: every part of the model, which holds the text whole (a byte order mark included).
   */
  private matchesSaved(doc: Doc, file: HttpFile): boolean {
    const keys = doc.savedOrder ? doc.savedOrder.split(",") : [];
    return (
      JSON.stringify(file.header) === doc.savedHeader &&
      restShot(file) === doc.savedRest &&
      file.requests.length === keys.length &&
      file.requests.every((r, i) => snapshot(r) === doc.saved[keys[i]])
    );
  }

  /** Asks before OpenAPI generation overwrites `conflicts` (existing files),
   *  naming the open ones with unsaved edits, which the overwrite discards. */
  async confirmOverwrite(conflicts: string[]): Promise<boolean> {
    const names = conflicts.map(basename);
    const list = names.length > 6 ? `${names.slice(0, 6).join(", ")} and ${names.length - 6} more` : names.join(", ");
    const one = conflicts.length === 1;
    let message = `${conflicts.length} file${one ? "" : "s"} already exist${one ? "s" : ""}: ${list}. Overwriting replaces their contents.`;
    const unsaved = conflicts.filter((p) => this.isDocDirty(p)).map(basename);
    if (unsaved.length) {
      message += ` ${unsaved.join(", ")} ${unsaved.length === 1 ? "is" : "are"} open with unsaved edits, which will be lost.`;
    }
    const r = await this.choose("Overwrite existing files?", message, [
      { ...CANCEL, focus: true },
      { label: "Overwrite", value: "overwrite", role: "primary", danger: true },
    ]);
    return r.button === "overwrite";
  }

  /**
   * Brings the window's copy of Request file `path` up to date with the disk before a
   * Terminal command looks a request up in it (ADR-0016), so a file an agent changed or
   * created a moment ago is used as it is on disk, before the watcher says so. Reads the
   * file: a document without unsaved edits whose text differs is reloaded as the
   * watcher's reload would; one with unsaved edits (text typed a moment ago included) is
   * left alone, and isn't asked about. False when the file can't be read from disk (a
   * document without unsaved edits is then marked missing).
   */
  async catchUpWithDisk(path: string): Promise<boolean> {
    if (this.texts.waiting(path)) await this.texts.readNow(path);
    const disk = await api.readHttpFile(path).catch(() => null);
    const doc = this.docs[path];
    if (doc && !this.isDocDirty(path)) {
      // As the watcher would: a file gone from disk is marked so, one changed is reloaded.
      if (!disk) this.markMissing(path);
      else if (doc.missing || !this.matchesSaved(doc, disk)) await this.reload(path);
    }
    return !!disk;
  }

  /** Handles a `workspace-changed` event from the watcher. */
  async onExternalChange(paths: string[]) {
    if (this.reloadTimer) clearTimeout(this.reloadTimer);
    this.reloadTimer = setTimeout(() => this.refreshTree(), 150);
    this.problems.changed(paths);
    // An env file anywhere, or a folder (which may hold env files: moved in, renamed, deleted).
    if (paths.some((p) => /http-client(\.private)?\.env\.json$/.test(p) || !/\.(http|rest)$/i.test(p))) await this.loadEnvironments();
    for (const p of paths) {
      const doc = this.docs[p];
      if (!doc) continue;
      const exists = await api.pathExists(p).catch(() => true);
      if (!exists) {
        this.markMissing(p);
      } else if (this.isDocDirty(p)) {
        doc.missing = false;
        // Our own rename or move (or a touch) leaves the content as loaded: nothing to warn about.
        const disk = await api.readHttpFile(p).catch(() => null);
        if (!disk || !this.matchesSaved(doc, disk)) doc.externalChange = true;
      } else {
        await this.reload(p);
      }
    }
  }

  /** Handles a `workspace-missing` event: the open workspace folder was deleted or moved. */
  onWorkspaceMissing(root: string) {
    if (root !== this.root || root === this.missingRoot) return;
    this.missingRoot = root;
    this.toast("error", `The workspace folder "${basename(root)}" was deleted or moved. Open it again from where it is now.`);
  }

  /** Handles a `workspace-watch-error` event. */
  onWatchError(message: string) {
    this.toast("error", `Watching the workspace for changes failed: ${message}. Changes made outside HttpDesk may not show up.`);
  }

  // ---------------------------------------------------------------- search

  /** Case-insensitive search over request names, methods, URLs and file names.
   *  Open documents are searched as they are on screen (unsaved edits
   *  included); every other file is searched on disk by the backend. */
  async searchRequests(query: string): Promise<SearchHit[]> {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return [];
    const onDisk = await api.searchRequests(query);
    const open = Object.values(this.docs).filter((d) => !d.missing);
    const hits = onDisk.filter((h) => !open.some((d) => d.path === h.path));
    for (const doc of open) {
      const file = basename(doc.path).toLowerCase();
      doc.file.requests.forEach((r, index) => {
        const name = displayName(r);
        if (terms.every((t) => `${name} ${r.method} ${r.url} ${file}`.toLowerCase().includes(t))) {
          hits.push({ path: doc.path, index, name, method: r.method, url: r.url });
        }
      });
    }
    // Explorer order, as the backend returns them; files not in the tree go last.
    const order = new Map((this.tree ? requestFiles(this.tree) : []).map((path, i) => [path, i]));
    const rank = (h: SearchHit) => order.get(h.path) ?? order.size;
    return hits.sort((a, b) => rank(a) - rank(b) || (a.path === b.path ? a.index - b.index : 0));
  }

  /** Opens the request a search result points at. It is found by name + method
   *  + URL, since unsaved edits may have moved it since the search; `index`
   *  only breaks ties and is the fallback when nothing matches. A navigation: it
   *  opens the Preview tab. */
  async openSearchHit(hit: SearchHit) {
    const doc = await this.loadDoc(hit.path);
    if (!doc) return;
    const want = signature(hit);
    const reqs = doc.file.requests;
    const same = (r: Request | undefined) => !!r && signature({ name: displayName(r), method: r.method, url: r.url }) === want;
    const req = same(reqs[hit.index]) ? reqs[hit.index] : (reqs.find(same) ?? reqs[hit.index]);
    if (req) await this.openRequest(hit.path, { key: req._key }, { preview: true });
  }

  /** Find usages of `{{name}}` across the workspace, shown in the sidebar (shown
   *  first if it's hidden). Open documents are searched as they are on screen
   *  (unsaved edits included); the backend reads every other file, and the env
   *  files, from disk. */
  async findUsages(name: string) {
    this.showSidebar();
    const seq = ++this.usagesSeq;
    this.usages = { name, usages: null };
    try {
      const usages = await this.searchUsages(name);
      if (seq === this.usagesSeq) this.usages = { name, usages };
    } catch (e) {
      if (seq === this.usagesSeq) this.usages = null;
      this.toast("error", errorMessage(e));
    }
  }

  /** Usages of `{{name}}`: open documents as they are on screen, everything else from disk. */
  searchUsages(name: string): Promise<Usage[]> {
    const open = Object.values(this.docs)
      .filter((d) => !d.missing)
      .map((d) => ({ path: d.path, file: $state.snapshot(d.file) as HttpFile }));
    return api.findUsages(name, open);
  }

  closeUsages() {
    this.usagesSeq++;
    this.usages = null;
  }

  /** Shows where a Find usages result is: the request on the field holding it
   *  (found as `openSearchHit` finds it), a File variable's row in its file's
   *  request Settings, or an environment value's row in the Environments modal (on
   *  the folder of the env file holding it). A request opens in the Preview tab. */
  async openUsage(usage: Usage) {
    if (usage.kind === "environment") {
      this.definitionWanted = { kind: "env", env: usage.env, name: usage.name, dir: this.folderOf(usage.path) };
      this.modal = "env";
      return;
    }
    if (usage.kind === "fileVariable") {
      const open = this.tabs.find((t) => t.path === usage.path && t.id === this.activeTabId) ?? this.tabs.find((t) => t.path === usage.path);
      if (open) this.showTab(open.id);
      else await this.openRequest(usage.path, { index: 0 }, { preview: true });
      if (this.activeTab?.path === usage.path) this.editDefinition(this.activeTab.id, { kind: "file", name: usage.name });
      return;
    }
    await this.openSearchHit(usage);
    if (this.activeTab?.path === usage.path) this.fieldWanted = { tabId: this.activeTab.id, field: usage.field };
  }

  // ---------------------------------------------------------------- tabs

  /**
   * Opens request `which` of the file at `path` in a tab, made active: the tab already
   * on it if there is one (kept, unless `preview`), else a new one. With `preview` (a
   * navigation: the sidebar's click, Enter or Open), the new tab is the workspace's
   * Preview tab, which replaces the one there is in place. Kept otherwise. It restores a
   * Filled panel, unless `behindPanel` (a Terminal send, which the user didn't make).
   */
  async openRequest(path: string, which: { key?: string; index?: number }, how: { preview?: boolean; behindPanel?: boolean } = {}) {
    const doc = await this.loadDoc(path);
    if (!doc) return;
    const req = which.key ? doc.file.requests.find((r) => r._key === which.key) : doc.file.requests[which.index ?? 0];
    if (!req) return;
    this.showView(path, sourceView(req._key!), how);
  }

  /**
   * Makes the tab on `view` of `path` active (kept, unless `preview`), or opens one there
   * (`placeTab`). What `openRequest` and `openFileView` share.
   */
  private showView(path: string, view: TextView, how: { preview?: boolean; behindPanel?: boolean }): Tab {
    let tab = this.tabs.find((t) => showsView(t, path, view));
    if (tab && !how.preview) this.keepTab(tab.id);
    if (!tab) {
      tab = view.kind === "file" ? newFileTab(path) : newTab(path, view.key);
      this.placeTab(tab, !!how.preview);
    }
    if (how.behindPanel) this.activeTabId = tab.id;
    else this.showTab(tab.id);
    return tab;
  }

  /** Makes tab `id` active for the user, who chose it or asked for what it shows: a Filled panel is restored, even if the tab was active. */
  showTab(id: string) {
    this.activeTabId = id;
    this.restorePanel();
  }

  /**
   * Puts new tab `tab` in the tab bar. As the Preview tab, it takes the place of the one
   * there is, which goes without a question (its edits, made elsewhere, stay in the
   * document) and without joining the Reopen Closed Tab list. Otherwise, or with no
   * Preview tab, it goes just after the active tab. While the Preview tabs switch is off,
   * every tab is kept: `preview` is ignored.
   */
  private placeTab(tab: Tab, preview: boolean) {
    preview &&= this.previewTabs;
    const old = preview ? this.previewTab : undefined;
    if (preview) tab.preview = true;
    if (old) {
      const at = this.tabs.indexOf(old);
      this.removeTab(old.id);
      this.tabs.splice(at, 0, tab);
    } else {
      const at = this.tabs.findIndex((t) => t.id === this.activeTabId);
      this.tabs.splice(at < 0 ? this.tabs.length : at + 1, 0, tab);
    }
    if (preview) this.notePreviewShown();
  }

  /** The workspace's Preview tab, if it has one. */
  private get previewTab(): Tab | undefined {
    return this.tabs.find((t) => t.preview);
  }

  /** Makes tab `id` a kept tab, if it's the Preview tab: no navigation replaces it, and only the user closes it. */
  keepTab(id: string) {
    const tab = this.tabs.find((t) => t.id === id);
    if (tab?.preview) delete tab.preview;
  }

  /**
   * The Preview tab's request as it opened, or as last changed from outside the tab
   * (`docSnapshot`). Every change made elsewhere goes through `fromElsewhere`, which
   * moves this along, so any other change since was made in the tab's own editor (the
   * URL bar, a section, a rename there): it keeps the tab (`noteTabEdits`).
   */
  private previewShot: string | null = null;

  private previewRequest(): { tab: Tab; req: Request } | null {
    const tab = this.previewTab;
    const req = tab && this.requestFor(tab);
    return tab && req ? { tab, req } : null;
  }

  /**
   * Tab `tabId`'s editor shows its request as it is now (it calls this whenever the
   * request changes). If that's the Preview tab, and its request changed since it opened
   * other than from elsewhere, the change was made in it: it becomes a kept tab.
   */
  noteTabEdits(tabId: string) {
    const prefill = this.prefills[tabId];
    const req = prefill && this.requestFor(this.tabs.find((t) => t.id === tabId) ?? null);
    if (prefill && (!req || docSnapshot(req) !== prefill.shot)) delete this.prefills[tabId];
    const shown = this.previewRequest();
    if (shown?.tab.id === tabId && docSnapshot(shown.req) !== this.previewShot) this.keepTab(tabId);
  }

  /**
   * Makes `change`, which changes requests from outside their tabs (the file view, Rename
   * variable, a rename in the explorer, a reload or save), leave the Preview tab a
   * Preview tab. A change made in the tab before it, not noted yet, still keeps it.
   */
  private fromElsewhere<T>(change: () => T): T {
    const shown = this.previewRequest();
    if (shown) this.noteTabEdits(shown.tab.id);
    try {
      return change();
    } finally {
      this.notePreviewShown();
    }
  }

  /** The Preview tab's request is as the tab found it: what changes it from here on was done in the tab. */
  private notePreviewShown() {
    const shown = this.previewRequest();
    this.previewShot = shown ? docSnapshot(shown.req) : null;
  }

  /** Shows one of a tab's request sections (Params, Headers, …). */
  showSection(tabId: string, section: RequestSection) {
    const tab = this.tabs.find((t) => t.id === tabId);
    if (isRequestTab(tab)) tab.section = section;
  }

  /** Per document, where the tab of each request typed out of its file view sat: it comes back there with the request. */
  private typedOutTabs = new WeakMap<Doc, Map<string, number>>();

  private removeTab(id: string) {
    const idx = this.tabs.findIndex((t) => t.id === id);
    if (idx < 0) return;
    const [tab] = this.tabs.splice(idx, 1);
    forgetEditors(id);
    this.unshown.delete(id);
    delete this.fileCursors[id];
    delete this.fileCarets[id];
    delete this.prefills[id];
    this.releaseResponse(this.runs[id]?.response);
    delete this.runs[id];
    this.history.forget(id);
    if (this.activeTabId === id) this.activeTabId = this.tabs[Math.min(idx, this.tabs.length - 1)]?.id ?? null;
    // A file view's text lives only in its tab. An orphaned request lives only in its
    // tabs, and so does the text typed in its Source view.
    const doc = this.docs[tab.path];
    if (!doc) return;
    if (tab.kind === "file") this.texts.drop(tab.path, fileView);
    else if (!this.tabs.some((t) => t.kind === "request" && t.path === tab.path && t.key === tab.key)) {
      doc.orphans = doc.orphans.filter((r) => r._key !== tab.key);
      this.texts.drop(tab.path, sourceView(tab.key));
    }
  }

  /** `removeTab` for what the user did (Close, Delete, Discard changes): the active tab going shows another, which restores a Filled panel. */
  private removeTabForUser(id: string) {
    if (this.activeTabId === id) this.restorePanel();
    this.removeTab(id);
  }

  /** Closes a tab, asking first if it has unsaved edits. Returns false if it stays open
   *  (the user cancelled or the save failed). */
  async closeTab(id: string): Promise<boolean> {
    const tab = this.tabs.find((t) => t.id === id);
    if (!tab) return true;
    // Text typed a moment ago counts as an edit: it's read before the tab is asked about.
    if (this.texts.waiting(tab.path)) {
      await this.texts.readNow(tab.path);
      if (!this.tabs.some((t) => t.id === id)) return true;
    }
    const req = this.requestFor(tab);
    if (tab.kind === "file") {
      if (!(await this.closingFileView(tab))) return false;
    } else if (req && this.isRequestDirty(tab.path, tab.key) && !this.texts.blocked(tab.path)) {
      // (While the file view holds text that doesn't parse, the tab just closes: its
      // request's edits stay in the document, which the file view still shows, and
      // reverting them would drop that text unseen, #174.)
      const r = await this.choose(`Save changes to "${displayName(req)}"?`, "Your changes will be lost if you don't save them.", [
        CANCEL,
        { label: "Don't save", value: "discard", role: "destructive", danger: true },
        { label: "Save", value: "save", role: "primary" },
      ]);
      if (r.button === "cancel") return false;
      if (r.button === "save" && !(await this.saveTab(tab))) return false;
      if (r.button === "discard") this.revertRequest(tab.path, tab.key);
    }
    const index = this.tabs.indexOf(tab);
    const was: ClosedTab = tab.kind === "file" ? { kind: "file", path: tab.path, index } : { kind: "request", path: tab.path, key: tab.key, index };
    if (index >= 0) this.closed = [was, ...this.closed].slice(0, CLOSED_TABS_KEPT);
    this.removeTabForUser(id);
    return true;
  }

  /**
   * Before file view `tab` closes: asks what to do with edits that would show nowhere
   * else, the file's when no other tab shows it, or its text that doesn't parse. Don't
   * save reads the file from disk again (or, with other tabs open, drops the text).
   * False if it stays open.
   */
  private async closingFileView(tab: Tab): Promise<boolean> {
    const others = this.tabs.some((t) => t !== tab && t.path === tab.path);
    if (!this.texts.isInvalid(tab.path, fileView) && (others || !this.isDocDirty(tab.path))) return true;
    // With other tabs open only the text here that doesn't parse goes: their edits stay in the document.
    const lost = others ? "The text typed here doesn't parse, and is discarded if you don't save it. Edits made in the file's request tabs stay." : "Your changes will be lost if you don't save them.";
    const r = await this.choose(`Save changes to ${basename(tab.path)}?`, lost, [
      CANCEL,
      { label: "Don't save", value: "discard", role: "destructive", danger: true },
      { label: "Save", value: "save", role: "primary" },
    ]);
    if (r.button === "cancel") return false;
    if (r.button === "save") return this.save(tab.path);
    this.texts.drop(tab.path, fileView);
    if (!others) await this.reload(tab.path);
    return true;
  }

  /** Closes tabs one after another (Close all / Close others), asking about each
   *  unsaved one in turn. Stops at the first tab that stays open; the rest stay too. */
  async closeTabs(ids: string[]): Promise<boolean> {
    for (const id of ids) if (!(await this.closeTab(id))) return false;
    return true;
  }

  /** The tabs the user closed in this workspace, the last closed first: each one's
   *  request (or file, for a file view) and where it sat in the tab bar. In memory only. */
  private closed = $state<ClosedTab[]>([]);

  /** Whether Reopen Closed Tab has a tab to reopen. */
  get canReopenTab(): boolean {
    return this.closed.length > 0;
  }

  /**
   * Reopens the last closed tab where it sat, at the request it was on, made
   * active. One whose request is gone from its file is skipped, and the one
   * closed before it reopens instead. Closing released its response (ADR-0006),
   * so it shows its last response from History instead.
   */
  reopenClosedTab() {
    while (this.closed.length) {
      const [was, ...rest] = this.closed;
      const { path, index } = was;
      this.closed = rest;
      const doc = this.docs[path];
      if (!doc || doc.missing || (was.kind === "request" && !doc.file.requests.some((r) => r._key === was.key))) continue;
      let tab = this.tabs.find((t) => t.path === path && (t.kind === "file" ? was.kind === "file" : was.kind === "request" && t.key === was.key));
      if (!tab && was.kind === "file") {
        tab = newFileTab(path);
        this.tabs.splice(Math.min(index, this.tabs.length), 0, tab);
      } else if (!tab && was.kind === "request") {
        tab = newTab(path, was.key);
        this.tabs.splice(Math.min(index, this.tabs.length), 0, tab);
        void this.showLastResponse(tab.id);
      }
      if (!tab) continue;
      this.showTab(tab.id);
      return;
    }
  }

  /** Restored tabs (Layout restore) not shown yet: each loads its last response when it first shows. */
  private unshown = new Set<string>();
  /** By tab id, what settles once a restored tab has re-attached to its request (or been dropped). */
  private reattaching = new Map<string, Promise<void>>();

  /**
   * Shows tab `tabId`'s last response from History (a restored or reopened tab),
   * unless it has closed or sent meanwhile. It goes into `runs`, so closing the tab
   * releases it (ADR-0006), but not into the Session (ADR-0009).
   */
  private async showLastResponse(tabId: string) {
    await this.reattaching.get(tabId);
    const tab = this.tabs.find((t) => t.id === tabId);
    const req = this.requestFor(tab ?? null);
    if (!tab || !req) return;
    const last = await this.history.lastResponse(tab.path, req);
    if (!last) return;
    if (this.runs[tabId] || !this.tabs.some((t) => t.id === tabId)) {
      this.releaseResponse(last.response);
      return;
    }
    this.runs[tabId] = { runId: uid(), ...last };
  }

  /**
   * Puts request `key` of `path` (in the file, or held by an Orphaned tab) back as last
   * saved (drops it, if it never was). "Don't save" on closing its own tab calls it, so
   * changes no request another tab shows; Discard changes calls it from elsewhere.
   */
  private revertRequest(path: string, key: string) {
    const doc = this.docs[path];
    if (!doc || this.refused(path)) return;
    this.texts.drop(path, sourceView(key));
    const saved = doc.saved[key] ? savedRequest(doc, key) : null;
    const idx = doc.file.requests.findIndex((r) => r._key === key);
    if (idx >= 0) {
      const now = doc.file.requests[idx];
      // Text a reorder handed on is another request's now: putting it back would write it twice.
      if (saved) doc.file.requests[idx] = inPlaceOf(now, doc.textHandedOn?.includes(key) ? { ...saved, leading: now.leading } : saved);
      else doc.file.requests.splice(idx, 1); // never saved
      return;
    }
    // An Orphaned tab's request.
    const orphan = doc.orphans.findIndex((r) => r._key === key);
    if (orphan >= 0 && saved) doc.orphans[orphan] = saved;
    else if (orphan >= 0) doc.orphans.splice(orphan, 1);
  }

  /**
   * Whether Discard changes has anything to throw away at `path`: request `key` of it, the
   * Request file, or (for a folder) any Request file under it with unsaved edits. Not a
   * request while a view's text that doesn't parse refuses it (`refused`): Discard on its
   * file is the way out then.
   */
  hasUnsavedEdits(path: string, key?: string): boolean {
    if (key !== undefined) return this.isRequestDirty(path, key) && !this.texts.blocked(path);
    return this.dirtyDocs().some((p) => isUnder(path, p));
  }

  /** Whether Discard changes on the Explorer selection `rows` has anything to throw away. */
  hasUnsavedEditsIn(rows: ExplorerRow[]): boolean {
    return rows.some((r) => this.hasUnsavedEdits(r.path, r.key));
  }

  /**
   * Discard changes (GLOSSARY): throws away the unsaved edits of a request, a Request file,
   * every Request file under a folder, or all of these in the Explorer selection, so each
   * reads again as it is on disk. A request never saved goes, and its tabs close; the other
   * tabs stay open. Asks first only when several files are affected.
   */
  async discardChanges(scope: DiscardScope) {
    let files: string[] = [];
    let requests: RequestRef[] = [];
    switch (scope.kind) {
      case "request":
        requests = [{ path: scope.path, key: scope.key }];
        break;
      case "file":
        files = [scope.path];
        break;
      case "folder":
        files = this.dirtyDocs().filter((p) => isUnder(scope.path, p));
        if (files.length > 1 && !(await this.confirmDiscard(`Discard the unsaved changes in ${counted(files.length, "file")} in ${basename(scope.path)}?`))) return;
        break;
      case "selection": {
        const dirty = this.dirtyDocs();
        files = [...new Set(scope.rows.flatMap((r) => (r.key === undefined ? dirty.filter((p) => isUnder(r.path, p)) : [])))];
        // As offered alone (`hasUnsavedEdits`): not a request whose file's text doesn't parse.
        requests = scope.rows.filter((r): r is RequestRef => r.key !== undefined && !files.includes(r.path) && this.hasUnsavedEdits(r.path, r.key));
        const affected = new Set([...files, ...requests.map((r) => r.path)]);
        if (affected.size > 1 && !(await this.confirmDiscard(`Discard the unsaved changes in ${counted(affected.size, "file")}?`))) return;
        break;
      }
    }
    const docs: DiscardedDoc[] = [];
    for (const p of files) {
      const done = await this.discardFile(p);
      if (done) docs.push(done);
    }
    const reverted: DiscardedRequest[] = [];
    for (const r of requests) {
      const done = this.discardRequest(r.path, r.key);
      if (done) reverted.push(done);
    }
    if (!docs.length && !reverted.length) return;
    // No toast says it happened: Undo is ⌘Z (Ctrl+Z off macOS) in the Explorer, and Edit → Undo.
    this.undoStep = { action: "discard", docs, requests: reverted };
  }

  private async confirmDiscard(message: string): Promise<boolean> {
    const r = await this.choose("Discard changes", message, [CANCEL, { label: "Discard changes", value: "discard", role: "destructive", danger: true }]);
    return r.button === "discard";
  }

  /**
   * Discard changes on the Request file at `path`: drops the text typed in its views
   * (whether it parses or not) and reads it from disk again. Each request is found again
   * as last saved, so its tabs stay on it however it was edited; an Orphaned tab's request
   * goes back to its last saved state; a request never saved goes, and its tabs close.
   */
  private async discardFile(path: string): Promise<DiscardedDoc | null> {
    if (!this.docs[path]) return null;
    // Text typed but not yet read is among what's discarded, and what Undo brings back.
    await this.texts.readNow(path);
    const old = this.docs[path];
    if (!old) return null;
    let file: HttpFile;
    try {
      file = await api.readHttpFile(path);
    } catch (e) {
      this.toast("error", errorMessage(e));
      return null;
    }
    if (this.docs[path] !== old) return null; // another workspace, or a reload meanwhile
    const before = this.unsavedState(old);
    this.texts.drop(path, fileView);
    for (const r of [...old.file.requests, ...old.orphans]) this.texts.drop(path, sourceView(r._key!));
    const asSaved = (key: string) => savedRequest(old, key);
    const savedKeys = old.savedOrder ? old.savedOrder.split(",") : [];
    const known = (r: Request, position: number | null): KnownRequest => ({ key: r._key!, name: r.name, method: r.method, url: r.url, position });
    const savedOrphans = old.orphans.filter((r) => old.saved[r._key!]).map((r) => asSaved(r._key!));
    const unused = reattach([...savedKeys.map((k, i) => known(asSaved(k), i)), ...savedOrphans.map((r) => known(r, null))], file.requests);
    const held = new Set(this.tabs.flatMap((t) => (t.kind === "request" && t.path === path ? [t.key] : [])));
    // Requests last saved but gone from disk now: their tabs stay Orphaned tabs, unedited.
    const orphans = [...savedKeys.map(asSaved), ...savedOrphans].filter((r) => unused.has(r._key!) && held.has(r._key!));
    this.fromElsewhere(() => (this.docs[path] = this.makeDoc(path, file, orphans, old.saved)));
    for (const t of this.tabs.filter((t) => t.kind === "request" && t.path === path && !this.findRequest(path, t.key))) this.removeTabForUser(t.id);
    return { before, savedAfter: savedState(this.docs[path]) };
  }

  /** Discard changes on request `key` of `path`: what it threw away, null if nothing. */
  private discardRequest(path: string, key: string): DiscardedRequest | null {
    const doc = this.docs[path];
    const req = this.findRequest(path, key);
    if (!doc || !req || this.refused(path)) return null;
    const at = doc.file.requests.indexOf(req);
    const discarded: DiscardedRequest = {
      path,
      request: $state.snapshot(req) as Request,
      orphan: at < 0,
      after: at > 0 ? doc.file.requests[at - 1]._key! : null,
      source: doc.sources[key] ?? null,
    };
    this.fromElsewhere(() => this.revertRequest(path, key));
    if (!this.findRequest(path, key)) this.closeRequestTabs(path, key);
    return discarded;
  }

  /** What `doc` holds that isn't on disk, kept apart from it (`UnsavedDoc`). */
  private unsavedState(doc: Doc): UnsavedDoc {
    return {
      path: doc.path,
      file: $state.snapshot(doc.file) as HttpFile,
      orphans: $state.snapshot(doc.orphans) as Request[],
      saved: { ...doc.saved },
      sources: { ...doc.sources },
      fileText: doc.fileText,
      textHandedOn: doc.textHandedOn,
    };
  }

  // ---------------------------------------------------------------- undo

  /** The latest Explorer Delete or Discard changes, while it can be undone. In memory only: gone with the workspace. */
  private undoStep = $state.raw<UndoStep | null>(null);

  /** "Undo Delete" or "Undo Discard" while the latest Explorer Delete or Discard changes can be undone, else null. */
  get undoLabel(): string | null {
    return undoLabel(this.undoStep);
  }

  /**
   * Undo: takes back the latest Explorer Delete or Discard changes, once. Puts back all
   * it can without overwriting anything or opening tabs, and names the rest in one toast.
   */
  async undo() {
    const step = this.undoStep;
    if (!step) return;
    this.undoStep = null;
    const host = this.undoHost();
    const failed = step.action === "delete" ? await undoDelete(host, step) : undoDiscard(host, step);
    if (failed.length) this.toast("warning", `Not restored: ${joinAnd(failed)}.`);
  }

  /**
   * Restore request: a History entry's source text (the request as written at send
   * time, `{{variables}}` and all) replaces request `key` of `path` as unsaved edits,
   * and its tab shows. With no `key` (from the sidebar's History), it replaces the
   * request of the file the entry links to (`historyLinkKey`: by `# @name`, else method
   * and URL as written). A request no longer in the file comes back as a new unsaved
   * request at its end. Nothing is written until the file is saved.
   */
  async restoreRequest(path: string, key: string | null, source: string) {
    let restored: Request | null;
    try {
      restored = (await api.parseRequest(source)).request;
    } catch (e) {
      this.toast("error", errorMessage(e));
      return;
    }
    if (!restored) return this.toast("error", "This History entry has no request to restore");
    const doc = await this.loadDoc(path);
    if (!doc) return;
    // An entry sent from a file with mixed line endings keeps its text's `\r\n`s. Put
    // into a file that has one ending, they'd be written beside the file's own: read
    // with `\n`, the request takes the file's ending like the rest of it.
    if (!doc.file.mixedEndings && source.includes("\r\n")) {
      restored = (await api.parseRequest(source.replaceAll("\r\n", "\n")).catch(() => null))?.request ?? restored;
    }
    const linked = historyLinkKey(path, historyLink(path, restored));
    const at = doc.file.requests.findIndex((r) => (key === null ? historyLinkKey(path, historyLink(path, r)) === linked : r._key === key));
    if (this.refused(path, at >= 0 ? [doc.file.requests[at]._key!] : [])) return;
    const req: Request = { ...restored, leading: "", _key: at >= 0 ? doc.file.requests[at]._key! : uid() };
    if (at >= 0) {
      // Text that preceded the request in its file stays as it is.
      doc.file.requests[at] = inPlaceOf(doc.file.requests[at], { ...req, leading: doc.file.requests[at].leading });
    } else {
      doc.file.requests.push(req);
    }
    await this.openRequest(path, { key: req._key });
  }

  // ---------------------------------------------------------------- file view

  /** A file view asked to show a line (`openFileView`), until it has. */
  fileLineWanted = $state<{ tabId: string; line: number; column?: number } | null>(null);
  /** A file view asked to show a request (`openFileView`), until it has. */
  fileRequestWanted = $state<{ tabId: string; key: string } | null>(null);

  /**
   * Opens the file at `path` as one text (its file view, a tab of its own; the one
   * already open, if there is one), made active. With `line` (1-based), the view
   * scrolls that line into view with the caret on it (at character `column`, or its
   * start); with `key`, it shows that request. As `openRequest`: kept, unless
   * `preview` (a navigation) asks for the Preview tab.
   */
  async openFileView(path: string, at: { line?: number; column?: number; key?: string } = {}, how: { preview?: boolean } = {}) {
    const doc = await this.loadDoc(path);
    if (!doc) return;
    const tab = this.showView(path, fileView, how);
    if (at.line) this.fileLineWanted = { tabId: tab.id, line: at.line, column: at.column };
    if (at.key) this.fileRequestWanted = { tabId: tab.id, key: at.key };
  }

  /** The request under each file view's cursor (by tab id): its place among the requests of the text shown, null outside one. */
  private fileCursors = $state<Record<string, number | null>>({});

  /**
   * The file view `tabId` has its cursor in the `index`th request of its text (0-based),
   * or in none. That request is the explorer's selection while the view is active, and
   * the one Send sends from it.
   */
  setFileCursor(tabId: string, index: number | null) {
    this.fileCursors[tabId] = index;
  }

  /** Where each file view's caret is (by tab id), as the bottom bar shows it: "Ln l, Col c". */
  private fileCarets = $state<Record<string, FileFact>>({});

  /** File view `tabId`'s caret is now at `caret` (`caretFact`). */
  setFileCaret(tabId: string, caret: FileFact) {
    if (this.fileCarets[tabId]?.label !== caret.label) this.fileCarets[tabId] = caret;
  }

  /** Where file view `tabId`'s caret is, once its editor has shown its text. */
  fileCaret(tabId: string): FileFact | undefined {
    return this.fileCarets[tabId];
  }

  /**
   * The key of the request under file view `tab`'s cursor: none outside a request, or
   * while the text doesn't parse (the file's requests are then as they last read, not
   * those of the text shown).
   */
  private requestUnderCursor(tab: Tab): string | null {
    const index = this.fileCursors[tab.id];
    if (tab.kind !== "file" || index === null || index === undefined || this.texts.isInvalid(tab.path, fileView)) return null;
    return this.docs[tab.path]?.file.requests[index]?._key ?? null;
  }

  /**
   * Sends the request under file view `tab`'s cursor the way its own tab sends it
   * (opened, made active, and its response shown there), once the text typed in the
   * view is read.
   */
  private async sendUnderCursor(tab: Tab) {
    if (this.texts.waiting(tab.path, fileView)) await this.texts.readNow(tab.path, fileView);
    if (this.texts.isInvalid(tab.path, fileView)) {
      this.toast("error", `The text in ${basename(tab.path)}'s file view doesn't parse. Fix the text to send a request from it.`);
      return;
    }
    const key = this.requestUnderCursor(tab);
    if (!key) {
      this.toast("info", "Put the cursor in a request to send it.");
      return;
    }
    await this.openRequest(tab.path, { key });
    if (isRequestTab(this.activeTab) && this.activeTab.key === key) await this.send(this.activeTab.id);
  }

  // ---------------------------------------------------------------- request ops

  /**
   * Whether an action from outside the views (the explorer, History, Rename variable, a
   * quick fix) is refused from changing the file at `path` (or requests `keys` of it): a
   * view holds text that doesn't parse that the change would stop standing for, which
   * would drop it unseen (`TextViews.blocked`, #174). Says why when it is.
   */
  private refused(path: string, keys: string[] = []): boolean {
    const why = this.texts.blocked(path, keys);
    if (why) this.toast("error", `${why}. Fix the text, or save the file and choose what to keep.`);
    return !!why;
  }

  /**
   * Per request tab (by id), in memory only: the sections its new request took from the
   * other requests of its file, and the request as it was then. Each section says so
   * (`prefilledSections`) until the request is first edited (`noteTabEdits`) or saved.
   */
  private prefills = $state<Record<string, { sections: RequestSection[]; shot: string }>>({});

  /** The sections of tab `tab`'s request that were taken from the other requests of its file, while not yet edited or saved. */
  prefilledSections(tab: Tab): RequestSection[] {
    const prefill = this.prefills[tab.id];
    const req = prefill && this.requestFor(tab);
    return req && docSnapshot(req) === prefill.shot ? prefill.sections : [];
  }

  /**
   * Adds a request to a file and opens it. Saves immediately if the file was clean. A
   * blank one (no `given`) starts with the file's Shared authorization and Shared headers,
   * written into it (ADR 0015), unless Settings turns that off.
   */
  async addRequest(path: string, given?: Request) {
    const doc = await this.loadDoc(path);
    if (!doc || this.refused(path)) return;
    const req = given ?? newRequest();
    const sections: RequestSection[] = [];
    if (!given && this.newRequestsTakeShared) {
      const auth = sharedAuthorization(doc.file.requests);
      const headers = sharedHeaders(doc.file.requests);
      if (auth) {
        req.auth = auth;
        sections.push("auth");
      }
      if (headers.length) {
        req.headers.items = headers;
        sections.push("headers");
      }
    }
    ensureKey(req);
    if ((await this.changeFile(path, (file) => file.requests.push(req))) === null) return;
    await this.openRequest(path, { key: req._key });
    this.expanded[path] = true;
    const tab = this.activeTab;
    const added = isRequestTab(tab) && tab.key === req._key ? this.requestFor(tab) : undefined;
    if (sections.length && tab && added) this.prefills[tab.id] = { sections, shot: docSnapshot(added) };
  }

  async duplicateRequest(path: string, key: string) {
    const doc = await this.loadDoc(path);
    const src = doc?.file.requests.find((r) => r._key === key);
    if (!doc || !src || this.refused(path)) return;
    const [copyKey] = await this.addCopies(path, [key]);
    if (copyKey) await this.openRequest(path, { key: copyKey });
  }

  /** Puts a copy of each of requests `keys` of the file at `path` right after its
   *  original, named "… copy", saving the file straight away if it was clean. The copies' keys. */
  private async addCopies(path: string, keys: string[]): Promise<string[]> {
    const copyKeys = keys.map(uid);
    const copies = await this.changeFile(path, ({ requests }) =>
      keys.flatMap((key, i) => {
        const at = requests.findIndex((r) => r._key === key);
        if (at < 0) return [];
        const src = requests[at];
        requests.splice(at + 1, 0, { ...JSON.parse(snapshot(src)), name: `${displayName(src)} copy`, raw: null, leading: "", _key: copyKeys[i] });
        return [copyKeys[i]];
      }),
    );
    return copies ?? [];
  }

  /**
   * Duplicate on Explorer rows `rows` (GLOSSARY "Explorer selection"). One request row
   * is single Duplicate (`duplicateRequest`). Of several rows, each request row is copied
   * (folders and files are ignored) with single Duplicate's rules, no tab opens, and the
   * copies become the Explorer selection. A file a view holds text that doesn't parse in
   * is skipped, the others copied, with one toast naming each skipped file and why.
   */
  async duplicateRows(rows: ExplorerRow[]) {
    if (rows.length === 1) {
      if (rows[0].key !== undefined) await this.duplicateRequest(rows[0].path, rows[0].key);
      return;
    }
    const picked = new Map<string, Set<string>>();
    for (const row of rows) if (row.key !== undefined) picked.set(row.path, (picked.get(row.path) ?? new Set()).add(row.key));
    const copies: ExplorerRow[] = [];
    const refusals: Refusal[] = [];
    for (const [path, keys] of picked) {
      const doc = await this.loadDoc(path);
      const srcs = doc?.file.requests.filter((r) => keys.has(r._key!)) ?? [];
      if (!doc || !srcs.length) continue;
      const why = this.texts.blocked(path);
      if (why) {
        refusals.push({ name: basename(path), reason: `${why[0].toLowerCase()}${why.slice(1)}` });
        continue;
      }
      for (const key of await this.addCopies(path, srcs.map((r) => r._key!))) copies.push({ path, key });
      this.expanded[path] = true;
    }
    if (refusals.length) this.toast("error", `${refusalMessage("duplicated", refusals)} Fix the text, or save the file and choose what to keep.`);
    if (copies.length) {
      this.treeSelection = copies;
      this.selectionAnchor = copies[0];
    }
  }

  /** The keys of the requests a drag or Alt+↑ / Alt+↓ on request row `row` moves: those of
   *  its file among the rows it acts on (`actingRows`). Nothing else selected moves. */
  private movingRequests(row: RequestRef): Set<string> {
    return new Set(this.actingRows(row).flatMap((r) => (r.path === row.path && r.key !== undefined ? [r.key] : [])));
  }

  /** Whether dropping request row `row` at `to` in its file would move anything (`moveRequests`). */
  wouldMoveRequests(row: RequestRef, to: RequestPlace): boolean {
    const requests = this.docs[row.path]?.file.requests;
    return !!requests && orderWith(requests, this.movingRequests(row), to) !== null;
  }

  /**
   * Moves request row `row`, with the selected requests of its file when it's in the
   * Explorer selection, to `to` in that file. Saved straight away if the file was clean;
   * where nothing would move, nothing changes. Refused as a whole while a view holds text
   * that doesn't parse that the move would stop standing for (`refused`).
   */
  moveRequests(row: RequestRef, to: RequestPlace): Promise<void> {
    const keys = this.movingRequests(row);
    return this.inTurn(row.path, () => this.reorderFile(row.path, keys, () => to));
  }

  /** Alt+↑ (-1) / Alt+↓ (1) on request row `row`: what a drag from it would move goes past
   *  the nearest other request that way, if there is one. The Explorer's focus stays on it. */
  stepRequests(row: RequestRef, step: -1 | 1): Promise<void> {
    const keys = this.movingRequests(row);
    return this.inTurn(row.path, () => this.reorderFile(row.path, keys, (requests) => stepFrom(requests, keys, step), row));
  }

  /** Moves requests `keys` of the file at `path` where `place` says, then focuses Explorer row `focus`. Its turn there comes first (`inTurn`). */
  private async reorderFile(path: string, keys: Set<string>, place: (requests: Request[]) => RequestPlace | null, focus?: ExplorerRow) {
    // Text typed a moment before stands for the file as it was: it's read in first.
    await this.texts.readNow(path);
    const doc = this.docs[path];
    const to = doc && place(doc.file.requests);
    if (!to || !orderWith(doc.file.requests, keys, to)) return;
    const move = (file: HttpFile) => {
      const order = orderWith(file.requests, keys, to);
      return order ? applyOrder(file, keys, order) : [];
    };
    const done = await this.changeInTurn(path, move, [...keys, ...textTakers(doc.file.requests, keys)]);
    if (!done) return;
    const changed = done.result;
    // Once saved, the `saved` JSON has the text as it is now.
    if (done.as !== "saved") doc.textHandedOn = [...(doc.textHandedOn ?? []), ...changed];
    if (this.undoStep?.action === "discard") this.undoStep = textChangedHands(this.undoStep, path, changed);
    if (focus) this.explorerRowWanted = focus;
  }

  /** Renames a request, asking for the name. From tab `fromTab` (its Rename command), that tab is kept, as any change made in it. */
  async renameRequest(path: string, key: string, fromTab?: string) {
    const doc = await this.loadDoc(path);
    const req = doc?.file.requests.find((r) => r._key === key);
    if (!req || this.refused(path, [key])) return;
    const r = await this.prompt("Rename request", displayName(req));
    if (r === null || !r.trim()) return;
    if (fromTab) this.keepTab(fromTab);
    await this.changeFile(path, (file) => {
      const named = file.requests.find((q) => q._key === key);
      if (named) named.name = r.trim();
    }, [key]);
  }

  // ---------------------------------------------------------------- files

  async createFile(dir: string) {
    const name = await this.prompt("New .http file", "requests.http", "requests.http", true);
    if (!name || !this.validName(name)) return;
    const file = name.match(/\.(http|rest)$/i) ? name : `${name}.http`;
    const path = joinPath(dir, file);
    const content = "### New request\nGET https://httpbin.org/get\nAccept: application/json\n";
    try {
      await api.createFile(path, content);
      this.expanded[dir] = true;
      this.expanded[path] = true;
      await this.refreshTree();
      await this.openRequest(path, { index: 0 });
    } catch (e) {
      this.toast("error", errorMessage(e));
    }
  }

  async createFolder(dir: string) {
    const name = await this.prompt("New folder", "", "folder name");
    if (!name || !this.validName(name)) return;
    try {
      await api.createDir(joinPath(dir, name));
      this.expanded[dir] = true;
      await this.refreshTree();
    } catch (e) {
      this.toast("error", errorMessage(e));
    }
  }

  async renamePath(path: string) {
    const old = basename(path);
    const typed = await this.prompt("Rename", old, undefined, true);
    if (!typed || !this.validName(typed)) return;
    // A request file keeps its extension when the new name leaves it out.
    const ext = old.match(/\.(http|rest)$/i)?.[0];
    const name = ext && !/\.(http|rest)$/i.test(typed) ? typed + ext : typed;
    if (name === old) return;
    await this.movePath(path, joinPath(dirname(path), name));
  }

  /** Shows why a typed file/folder name is invalid; true if it's fine. */
  private validName(name: string): boolean {
    const error = nameError(name);
    if (error) this.toast("error", error);
    return !error;
  }

  async movePath(from: string, to: string) {
    const outcome = await this.moveOne(from, to);
    if (outcome.kind === "refused") this.toast("error", outcome.reason);
    if (outcome.kind === "moved") await this.afterMoves([from]);
  }

  /**
   * Moves `from` to `to` without looking at the tree again: `moved`, `refused` with the
   * reason (it never overwrites), or `unchanged` when there's nothing to do (the same
   * place, or into itself). Open documents, tabs, the last Run and the Explorer selection
   * follow it.
   */
  private async moveOne(from: string, to: string): Promise<MoveOutcome> {
    if (from === to || isUnder(from, to)) return { kind: "unchanged" };
    try {
      await api.renamePath(from, to);
    } catch (e) {
      return { kind: "refused", reason: errorMessage(e) };
    }
    // Re-point open documents and tabs (file or anything below a folder).
    const remap = (p: string) => (p === from ? to : isUnder(from, p) ? to + p.slice(from.length) : p);
    const docs: Record<string, Doc> = {};
    for (const [p, d] of Object.entries(this.docs)) {
      d.path = remap(p);
      docs[d.path] = d;
    }
    this.docs = docs;
    for (const t of [...this.tabs, ...this.closed]) t.path = remap(t.path);
    if (this.treeSelection.some((r) => remap(r.path) !== r.path)) this.treeSelection = this.treeSelection.map((r) => ({ ...r, path: remap(r.path) }));
    this.runnerStore.moved(remap);
    if (this.expanded[from]) this.expanded[to] = true;
    // No watcher event follows the app's own change: the Problems panel is told here.
    this.problems.moved(from, to);
    this.problems.changed(this.fileLineTargets(from, to));
    return { kind: "moved" };
  }

  /** What follows the moves of `moved` (paths before they moved), single or several: the
   *  tree is read again, and environments too if a moved folder may have held env files. */
  private async afterMoves(moved: string[]) {
    await this.refreshTree();
    await this.reloadFolderEnvironments(...moved);
  }

  /**
   * Moves Explorer rows `rows` (GLOSSARY "Explorer selection") into folder `folder`: only
   * folders and files move, requests stay in their files, and a row inside another one
   * goes with it. Each move is a single move: one that would overwrite is refused while
   * the others go ahead, and one toast names each refusal and why.
   */
  async moveRows(rows: ExplorerRow[], folder: string) {
    const { paths } = outermostRows(rows.filter((r) => r.key === undefined));
    if (paths.length === 1) return this.movePath(paths[0], joinPath(folder, basename(paths[0])));
    const refusals: Refusal[] = [];
    const moved: string[] = [];
    for (const from of paths) {
      const outcome = await this.moveOne(from, joinPath(folder, basename(from)));
      if (outcome.kind === "refused") refusals.push({ name: basename(from), reason: outcome.reason });
      if (outcome.kind === "moved") moved.push(from);
    }
    if (refusals.length) this.toast("error", refusalMessage("moved", refusals));
    if (moved.length) await this.afterMoves(moved);
  }

  /** Of the paths the app moved or deleted, those a File line may read: anything but a
   *  Request file (an other file, or a folder holding some). Problems looks again for them. */
  private fileLineTargets(...paths: string[]): string[] {
    return paths.some(isRequestFile) ? [] : paths;
  }

  /** After the app moved or deleted `paths` (no watcher event follows): a folder may have held env files. */
  private async reloadFolderEnvironments(...paths: string[]) {
    if (!paths.every(isRequestFile)) await this.loadEnvironments();
  }

  /** The Explorer selection when row `row` is in it along with other rows (a selection of
   *  several rows), else null. Actions from such a row act on the whole selection. */
  selectionOfSeveral(row: ExplorerRow): ExplorerRow[] | null {
    return this.isTreeSelected(row.path, row.key) && this.selectedRows.length > 1 ? [...this.selectedRows] : null;
  }

  /** The rows an action from row `row` (its menu, its keys, a drag starting on it) acts
   *  on: the selection of several rows it's in (`selectionOfSeveral`), else the row alone. */
  actingRows(row: ExplorerRow): ExplorerRow[] {
    return this.selectionOfSeveral(row) ?? [row];
  }

  /** The paths of Explorer rows `rows`, absolute or (`relative`) relative to the workspace
   *  folder: in Explorer order, a request standing for its file, each path once. */
  rowPaths(rows: ExplorerRow[], relative: boolean): string[] {
    const order = new Map((this.tree ? treePaths(this.tree) : []).map((path, i) => [path, i]));
    const rank = (path: string) => order.get(path) ?? order.size;
    const paths = [...new Set(rows.map((r) => r.path))].sort((a, b) => rank(a) - rank(b));
    const root = this.root;
    return relative && root ? paths.map((path) => workspaceRelativePath(root, path)) : paths;
  }

  /**
   * Copy path / Copy relative path on Explorer rows `rows`: their paths (`rowPaths`), one
   * per line, with no toast (only a failure says so). Through the clipboard plugin: a
   * native menu click doesn't reach the page as a click, so the webview's clipboard may
   * refuse it.
   */
  async copyRowPaths(rows: ExplorerRow[], relative: boolean) {
    const paths = this.rowPaths(rows, relative);
    try {
      await writeClipboard(paths.join("\n"));
    } catch (e) {
      this.toast("error", `Couldn't copy the path: ${errorMessage(e)}`);
    }
  }

  /**
   * Delete on Explorer rows `rows` (GLOSSARY "Explorer selection"), after one
   * confirmation: requests are removed from their files (saved out at once from a file
   * that was clean, else left as its unsaved edits), folders and files go to the trash,
   * each with what it holds. Refused as a whole, deleting nothing, while a view of a
   * request's file holds text that doesn't parse. Their tabs close, the selection clears
   * and the Explorer's focus goes to a neighbouring row (`explorerRowWanted`).
   */
  async deleteRows(rows: ExplorerRow[]) {
    const { paths, requests: refs } = outermostRows(rows);
    const requests: LoadedRequest[] = [];
    for (const ref of refs) {
      const req = (await this.loadDoc(ref.path))?.file.requests.find((r) => r._key === ref.key);
      if (req) requests.push({ ...ref, req });
    }
    if (!paths.length && !requests.length) return;
    if (this.deleteRefused(requests, paths.length + requests.length === 1)) return;
    if (!(await this.confirmDelete(paths, requests))) return;
    const neighbour = this.rowLeftAfter(paths, requests);
    const removed: DeletedRequest[] = [];
    for (const path of new Set(requests.map((r) => r.path))) removed.push(...(await this.removeRequests(path, requests.filter((r) => r.path === path).map((r) => r.key))));
    const { trashed, permanent } = await this.trashPaths(paths);
    this.clearTreeSelection();
    this.explorerRowWanted = neighbour;
    // No toast says it happened: Undo is ⌘Z (Ctrl+Z off macOS) in the Explorer, and Edit → Undo.
    // A permanent delete, confirmed as such, leaves nothing to undo.
    if (removed.length || trashed.length) this.undoStep = { action: "delete", requests: removed, trashed };
    else if (permanent.length) this.undoStep = null;
  }

  /** Whether a view holds text that doesn't parse in a file `requests` would be deleted
   *  from (the request, or the one after it, which takes its leading text), saying why. */
  private deleteRefused(requests: LoadedRequest[], alone: boolean): boolean {
    for (const path of new Set(requests.map((r) => r.path))) {
      const all = this.docs[path]?.file.requests ?? [];
      const deleted = new Set(requests.filter((r) => r.path === path).map((r) => r.key));
      const keys = [...deleted, ...textTakers(all, deleted)];
      if (alone) return this.refused(path, keys);
      const why = this.texts.blocked(path, keys);
      if (!why) continue;
      this.toast("error", `Nothing was deleted: in ${basename(path)}, ${why[0].toLowerCase()}${why.slice(1)}. Fix the text, or save the file and choose what to keep.`);
      return true;
    }
    return false;
  }

  /** The one confirmation of a Delete: what goes, where, and the unsaved edits it loses. */
  private async confirmDelete(paths: string[], requests: LoadedRequest[]): Promise<boolean> {
    const words = wording();
    const lost = this.dirtyDocs().filter((p) => paths.some((t) => isUnder(t, p))).length;
    const warning = lost ? ` ${counted(lost, "file")} ${lost === 1 ? "has" : "have"} unsaved edits that will be lost.` : "";
    let title: string;
    let message: string;
    if (!paths.length && requests.length === 1) {
      title = "Delete request";
      message = `Delete "${displayName(requests[0].req)}" from ${basename(requests[0].path)}?`;
    } else if (!requests.length && paths.length === 1) {
      title = words.moveToTrash;
      message = words.trashQuestion(basename(paths[0])) + warning;
    } else {
      const dirs = paths.filter((p) => this.isDir(p)).length;
      const items: [number, string][] = [
        [paths.length - dirs, "file"],
        [dirs, "folder"],
      ];
      const what = countedKinds([[requests.length, "request"], ...items]);
      const names = fewNames([...requests.map((r) => displayName(r.req)), ...paths.map(basename)]);
      const removed = !requests.length ? "" : requests.length === 1 ? " The request is removed from its file." : " The requests are removed from their files.";
      const trashed = !paths.length ? "" : ` The ${joinAnd(items.filter(([n]) => n).map(([n, noun]) => (n === 1 ? noun : noun + "s")))} go${paths.length === 1 ? "es" : ""} to ${words.trash}.`;
      title = requests.length ? "Delete" : words.moveToTrash;
      message = `Delete ${what} (${names})?${removed}${trashed}${warning}`;
    }
    const button = paths.length && !requests.length ? words.moveToTrash : "Delete";
    const r = await this.choose(title, message, [CANCEL, { label: button, value: "delete", role: "primary", danger: true }]);
    return r.button === "delete";
  }

  /** The row the Explorer shows after the rows that `paths` and `requests` delete, else before them. */
  private rowLeftAfter(paths: string[], requests: RequestRef[]): ExplorerRow | null {
    const shown = this.shownRows();
    const gone = (r: ExplorerRow) => paths.some((p) => isUnder(p, r.path)) || requests.some((q) => sameRow(q, r));
    const first = shown.findIndex(gone);
    if (first < 0) return null;
    return shown.slice(first).find((r) => !gone(r)) ?? shown.slice(0, first).reverse().find((r) => !gone(r)) ?? null;
  }

  /** Removes requests `keys` from the file at `path`, closing their tabs; saves it at once if it was clean. Returns what Undo puts back. */
  private removeRequests(path: string, keys: string[]): Promise<DeletedRequest[]> {
    return this.inTurn(path, async () => {
      await this.texts.readNow(path);
      const requests = this.docs[path]?.file.requests;
      const touched = requests ? [...keys, ...textTakers(requests, new Set(keys))] : [];
      if (!requests || this.refused(path, touched)) return [];
      const closeTabs = () => keys.forEach((key) => this.closeRequestTabs(path, key));
      closeTabs();
      const done = await this.changeInTurn(path, (file) => {
        const removed: Omit<DeletedRequest, "saved">[] = [];
        for (const key of keys) {
          const idx = file.requests.findIndex((r) => r._key === key);
          if (idx < 0) continue;
          const req = file.requests[idx];
          const next = file.requests[idx + 1];
          removed.push({ path, request: $state.snapshot(req) as Request, after: idx > 0 ? file.requests[idx - 1]._key! : null, next: next?._key ?? null });
          // Keep verbatim text that preceded the request (section dividers, notes).
          handTextOn(file, req.leading, next);
          file.requests.splice(idx, 1);
        }
        return removed;
      }, touched);
      if (!done) return [];
      // Its row was there until the file was saved: a tab may have opened from it.
      closeTabs();
      return done.result.map((r) => ({ ...r, saved: done.as !== "dirty" }));
    });
  }

  /** Closes the tabs of request `key` of `path`, gone from its file. */
  private closeRequestTabs(path: string, key: string) {
    for (const t of this.tabs.filter((t) => t.kind === "request" && t.path === path && t.key === key)) this.removeTabForUser(t.id);
  }

  /** Whether `path` is a folder in the Explorer's tree. */
  private isDir(path: string): boolean {
    return this.tree ? findNode(this.tree, path)?.kind === "dir" : false;
  }

  /**
   * Moves folders and files `paths` to the trash. Those the trash can't take are deleted
   * permanently only if one question says so; Cancel keeps them, the rest staying deleted.
   */
  private async trashPaths(paths: string[]): Promise<{ trashed: TrashedPath[]; permanent: string[] }> {
    const words = wording();
    const gone: string[] = [];
    const untrashable: string[] = [];
    const trashed: TrashedPath[] = [];
    const permanent: string[] = [];
    for (const path of paths) {
      try {
        const outcome = await api.deletePath(path);
        if (outcome.kind === "trashUnavailable") untrashable.push(path);
        else {
          gone.push(path);
          const unsaved = this.dirtyDocs().filter((p) => isUnder(path, p)).map((p) => $state.snapshot(this.docs[p]) as Doc);
          trashed.push({ path, unsaved, item: outcome.item });
        }
      } catch (e) {
        this.toast("error", errorMessage(e));
      }
    }
    if (untrashable.length) {
      const message =
        untrashable.length === 1
          ? `Delete "${basename(untrashable[0])}" permanently? This can't be undone.`
          : `${counted(untrashable.length, "item")} (${fewNames(untrashable.map(basename))}) can't go to ${words.trash}. Delete them permanently? This can't be undone.`;
      const ok = await this.choose(words.trashUnavailable, message, [
        { ...CANCEL, focus: true },
        { label: "Delete permanently", value: "delete", role: "primary", danger: true },
      ]);
      if (ok.button === "delete") {
        for (const path of untrashable) {
          try {
            await api.deletePermanently(path);
            gone.push(path);
            permanent.push(path);
          } catch (e) {
            this.toast("error", errorMessage(e));
          }
        }
      }
    }
    if (!gone.length) return { trashed, permanent };
    const under = (p: string) => gone.some((g) => isUnder(g, p));
    for (const t of this.tabs.filter((t) => under(t.path))) this.removeTabForUser(t.id);
    // Before the docs go: an expanded file node still in the tree would read its file again.
    for (const p of Object.keys(this.expanded).filter(under)) delete this.expanded[p];
    for (const p of Object.keys(this.docs).filter(under)) delete this.docs[p];
    for (const path of gone) {
      this.problems.removed(path);
      this.problems.changed(this.fileLineTargets(path));
    }
    await this.refreshTree();
    if (!gone.every(isRequestFile)) await this.loadEnvironments();
    return { trashed, permanent };
  }

  // ---------------------------------------------------------------- execution

  /** The request with the scope it's sent in. Send and the resolved preview both use this, so they agree. */
  private requestArgs(tab: RequestTab, req: Request, doc: Doc): RequestArgs {
    return {
      request: $state.snapshot(req) as Request,
      filePath: tab.path,
      fileVariables: $state.snapshot(fileVariables(doc.file)),
      environment: this.envName,
      requestKey: tab.key,
      requestNames: requestNames(doc.file),
    };
  }

  /** The variables the selected environment gives the requests of the file at `path`: its folder's shared ones and the environment's own. */
  private environmentVariablesFor(path: string): EnvVar[] {
    const set = this.envSetFor(path);
    return [...(set?.shared ?? []), ...(set?.environments.find((e) => e.name === this.envName)?.variables ?? [])];
  }

  /**
   * The values the Session remembers for the tab's request's Prompt variables, by
   * name. The Session (in the shell) holds them, never the webview.
   */
  promptAnswers(tab: RequestTab): Promise<Record<string, string>> {
    return api.promptAnswers(tab.key);
  }

  /**
   * A panel's command (⌘J, ⌘⇧M, Show Runner): shows `panel` below the requests and
   * puts focus in its list, or, with focus in it already (`focusInPanel`), hides it.
   */
  togglePanel(panel: PanelId, focusInPanel: boolean) {
    if (this.panel === panel && focusInPanel) {
      this.panel = null;
      return;
    }
    this.panel = panel;
    this.panelFocusWanted = true;
  }

  /**
   * Toggle Terminal Panel (Ctrl+`): shows the Terminal panel and puts focus in its
   * Terminal; with the panel showing and focus elsewhere, only focuses the Terminal;
   * from inside the Terminal, hides the panel and puts focus back where it was.
   */
  toggleTerminalPanel() {
    if (this.panel === "terminal" && this.terminals.focused) {
      const before = this.terminals.focusBefore;
      this.panel = null;
      // After the panel area has gone (App.svelte hands focus to the active tab then).
      void tick().then(() => before?.isConnected && before.focus());
      return;
    }
    this.panel = "terminal";
    this.panelFocusWanted = true;
  }

  /**
   * New Terminal (Ctrl+Shift+`): starts another Terminal in `cwd` (the workspace
   * folder if not given), shows it in the Terminal panel and puts focus in it.
   */
  newTerminal(cwd?: string) {
    if (this.terminals.add(cwd)) this.showTerminal();
  }

  /**
   * Ask agent (ADR-0018): what the user picked Ask agent about, while its popover
   * (AskAgent.svelte) is open. Every place Ask agent is offered opens it with
   * `askAgentAbout`; nothing starts until the user confirms there.
   */
  askingAgent = $state.raw<AskContext | null>(null);

  /** Opens the Ask agent popover about `context`. */
  askAgentAbout(context: AskContext) {
    this.askingAgent = context;
  }

  /** What Ask agent is told about the response `tab` shows, or about its send that failed; null while it has neither. */
  responseAskContext(tab: RequestTab): ResponseContext | SendFailedContext | null {
    const request = this.requestFor(tab);
    const run = this.runs[tab.id];
    if (!request || !run) return null;
    const file = workspaceLabel(this.root, tab.path);
    // The environment the send went out with; for a response from History, which doesn't
    // record it, the one a send from the tab would go out with now.
    const environment = run.environment !== undefined ? run.environment : this.sentEnvironment(tab.path);
    // The response view shows a failed send's error over an earlier response.
    if (run.error) return { place: "send-failed", file, request: displayName(request), environment };
    const response = run.response;
    if (!response) return null;
    const tests = response.tests ?? [];
    const failed = tests.filter((t) => !t.passed).length;
    return {
      place: "response",
      file,
      request: displayName(request),
      environment,
      status: response.status,
      statusText: response.statusText,
      ...(failed ? { failedTests: { failed, total: tests.length } } : {}),
    };
  }

  /** Ask agent about the response `tab` shows (the response view's Ask agent button). Nothing to ask about while it has none. */
  askAgentAboutResponse(tab: RequestTab) {
    const context = this.responseAskContext(tab);
    if (context) this.askAgentAbout(context);
  }

  /** Ask agent about the request `key` of the Request file `path` (its menu in the Explorer and on its tab). */
  askAgentAboutRequest(path: string, key: string) {
    const request = this.findRequest(path, key);
    if (!request) return;
    this.askAgentAbout({
      place: "request",
      file: workspaceLabel(this.root, path),
      request: displayName(request),
      environment: this.sentEnvironment(path),
      unsaved: this.isDocDirty(path),
    });
  }

  /** Ask agent about what `tab` shows (Request → Ask Agent…): its response or failed send once it has one, else its request. */
  askAgentAboutTab(tab: RequestTab) {
    const context = this.responseAskContext(tab);
    if (context) this.askAgentAbout(context);
    else this.askAgentAboutRequest(tab.path, tab.key);
  }

  /** Ask agent about the problem at `line` of the file at `path`, whose code is `code` (a Problems panel entry's menu). */
  askAgentAboutProblem(path: string, line: number, code: string) {
    this.askAgentAbout({ place: "problem", file: workspaceLabel(this.root, path), line, code, unsaved: this.isDocDirty(path) });
  }

  /** What of the window the Ask agent prompt depends on, as it is now: whether Terminal access
   *  works (asking the shell again) and the Agent instructions text while the workspace lacks them. */
  async askWindow(): Promise<AskWindow> {
    const [, agentInstructions] = await Promise.all([
      this.refreshTerminalAccessProblem(),
      api.agentInstructionsPlan().then(missingAgentInstructions, () => null),
    ]);
    return { terminalAccess: this.terminalAccess && !this.terminalAccessProblem, agentInstructions };
  }

  /** The agent Ask agent starts: the Agent command chosen in Settings → General, or at first use in the popover; null until one is. */
  agent = $derived(chosenAgent(this.settings?.agentCommand));

  /** Chooses the Agent command, for every workspace, and keeps it in settings. */
  setAgentCommand(command: string): Promise<boolean> {
    return this.updateSettings({ agentCommand: command });
  }

  /**
   * Starts the user's agent: closes the Ask agent popover if it shows, starts a new Terminal
   * in the workspace folder whose shell types the Agent command `command` with `prompt` (the
   * popover's, confirmed; null for Start Agent), and shows it in the Terminal panel with focus
   * in it. A Terminal like any other: it has no Terminal name, and isn't gated by Trusted
   * workspaces (what the agent sends is).
   */
  startAgent(command: string, prompt: string | null) {
    this.askingAgent = null;
    const terminal = this.terminals.add(this.root, { command, prompt });
    // After the popover has gone and given focus back to where it was opened from.
    if (terminal) void tick().then(() => this.showTerminal(terminal));
  }

  /**
   * Start Agent: the user's agent in a new Terminal with no prompt, its command typed alone
   * (`claude`). With none chosen yet, it starts Claude Code, the agent the Ask agent popover
   * starts on too, and keeps it as the Agent command; Settings → General changes it.
   */
  startAgentWithoutPrompt() {
    const command = this.agent?.command ?? DEFAULT_AGENT_COMMAND;
    if (!this.agent) void this.setAgentCommand(command);
    this.startAgent(command, null);
  }

  /** Opens Settings → General with focus on the Agent command (closing the Ask agent popover if it shows). */
  openAgentCommandSetting() {
    this.askingAgent = null;
    this.openSettings("general");
    this.agentCommandWanted = true;
  }

  /** Shows `terminal` (the active one if not given) in the Terminal panel and puts focus in it. */
  showTerminal(terminal: Terminal | null = this.terminals.active) {
    if (!terminal) return;
    this.terminals.active = terminal;
    this.panel = "terminal";
    this.panelFocusWanted = true;
  }

  /** Next Terminal (1) and Previous Terminal (-1): shows that one, going round at the ends, and puts focus in it. */
  stepTerminal(by: 1 | -1) {
    this.terminals.step(by);
    this.showTerminal();
  }

  /** Hides `panel` if it's the one showing, wherever focus is (a click on its pressed slot in the bottom bar). */
  hidePanel(panel: PanelId) {
    if (this.panel === panel) this.panel = null;
  }

  /**
   * Asks for the request's Prompt variables that the Session has no value for, all in
   * one form, and has the Session remember the answers. False if the user cancelled.
   */
  private async askPrompts(tab: RequestTab, req: Request, asker?: SendAsker): Promise<boolean> {
    const remembered = await this.promptAnswers(tab);
    const asked = requestPrompts(req).filter((p) => !Object.hasOwn(remembered, p.name));
    if (!asked.length) return true;
    const r = await this.openDialog({
      title: asked.length === 1 ? `Value for "${asked[0].name}"` : "Values for this request",
      message: PROMPTS_REMEMBERED,
      fields: asked.map((p) => ({ label: p.name, help: p.description, masked: promptMasked(p.name), value: "" })),
      buttons: [
        CANCEL,
        { label: "Send", value: "send", role: "primary" },
      ],
    }, asker?.("prompt-form"));
    if (r.button !== "send") return false;
    await api.answerPrompts(tab.key, Object.fromEntries(asked.map((p, i) => [p.name, r.values[i] ?? ""])));
    this.sessionVersion++;
    return true;
  }

  /**
   * Before a Terminal send (ADR-0016, #346): if it would take a value only the Session
   * holds to a server that value hasn't gone to, asks the user, naming the Terminal and
   * the host. The remembered Prompt answers are asked for again, typed anew; a token
   * is confirmed. Resolves with the server's origin the user allowed, null when there
   * was nothing to ask, or false if they cancelled.
   */
  private async askNewServer(tab: RequestTab, req: Request, doc: Doc, asker?: SendAsker): Promise<string | null | false> {
    const server = await api.newServer(this.requestArgs(tab, req, doc)).catch(() => null);
    if (!server) return null;
    if (server.prompts && !(await this.askPromptsAgain(tab, req, server.host, asker))) return false;
    if (server.tokens.length && !(await this.confirmTokenServer(server, asker))) return false;
    return server.origin;
  }

  /** The Prompt form again, for the request's remembered answers, as they would go to new server `host`. False if the user cancelled. */
  private async askPromptsAgain(tab: RequestTab, req: Request, host: string, asker?: SendAsker): Promise<boolean> {
    const remembered = await this.promptAnswers(tab);
    const asked = requestPrompts(req).filter((p) => Object.hasOwn(remembered, p.name));
    if (!asked.length) return true;
    const r = await this.openDialog({
      title: asked.length === 1 ? `Value for "${asked[0].name}"` : "Values for this request",
      message: `This request now goes to ${host}, which ${asked.length === 1 ? "this answer hasn't" : "these answers haven't"} been sent to, so ${asked.length === 1 ? "it's" : "they're"} asked again. ${PROMPTS_REMEMBERED}`,
      fields: asked.map((p) => ({ label: p.name, help: p.description, masked: promptMasked(p.name), value: "" })),
      buttons: [
        CANCEL,
        { label: "Send", value: "send", role: "primary" },
      ],
    }, asker?.("prompt-form"));
    if (r.button !== "send") return false;
    await api.answerPrompts(tab.key, Object.fromEntries(asked.map((p, i) => [p.name, r.values[i] ?? ""])));
    this.sessionVersion++;
    return true;
  }

  /** Asks before an Acquired token goes to new server `server.host`. True to go ahead. */
  private async confirmTokenServer(server: NewServer, asker?: SendAsker): Promise<boolean> {
    const names = server.tokens.map((n) => `"${n}"`);
    const which = names.length === 1 ? `the token of Auth configuration ${names[0]}` : `the tokens of Auth configurations ${joinAnd(names)}`;
    const r = await this.choose(
      names.length === 1 ? "Send token to a new server?" : "Send tokens to a new server?",
      `This request would send ${which} to ${server.host}, which ${names.length === 1 ? "it hasn't" : "they haven't"} been sent to in this Session.`,
      [
        { ...CANCEL, focus: true },
        { label: "Send", value: "send", role: "primary", danger: true },
      ],
      asker?.("new-server-confirmation"),
    );
    return r.button === "send";
  }

  /** What sending the tab's request would send, without sending it (see `api.previewRequest`). */
  async preview(tab: RequestTab): Promise<RequestPreview | null> {
    const req = this.requestFor(tab);
    const doc = this.docs[tab.path];
    if (!req || !doc) return null;
    return api.previewRequest(this.requestArgs(tab, req, doc));
  }

  /** The user's own send of tab `tabId` (the Send button, ⌘↵, Retry): it keeps the Preview tab, and restores a Filled panel, which covers the response. */
  async send(tabId: string) {
    this.restorePanel();
    const typing = this.tabs.find((t) => t.id === tabId);
    this.keepTab(tabId);
    if (typing?.kind === "file") return this.sendUnderCursor(typing);
    await this.sendTab(tabId);
  }

  /**
   * Sends the request of request tab `tabId` and shows how it goes in the tab: the one
   * send flow (the Prompt variables form, the production confirmation, the trust
   * question, History, the response view). `send` is the user's own; with `origin` it
   * is a Terminal send (ADR-0016), which leaves the Preview tab a Preview tab, and whose
   * dialogs say which Terminal asked. Aborting `signal` (the Terminal's program no
   * longer waits) closes the dialog the send waits on, or cancels it if it is going
   * out. Resolves with how it ended, once it has.
   */
  async sendTab(tabId: string, origin?: SendOrigin, signal?: AbortSignal): Promise<SendOutcome> {
    const typing = this.tabs.find((t) => t.id === tabId);
    // Text typed in the Source view a moment ago is sent too (and only then awaited).
    if (typing?.kind === "request" && this.texts.waiting(typing.path, sourceView(typing.key))) await this.texts.readNow(typing.path, sourceView(typing.key));
    const tab = this.tabs.find((t): t is RequestTab => t.id === tabId && t.kind === "request");
    const req = this.requestFor(tab ?? null);
    const doc = tab && this.docs[tab.path];
    if (!tab || !req || !doc) return { kind: "gone" };
    if (this.runs[tabId]?.loading || this.confirmingSend.has(tabId)) return { kind: "alreadySending" };
    // What would be sent is the request as it last read, not the text shown: say so instead.
    if (this.texts.isInvalid(tab.path, sourceView(tab.key))) {
      this.toast("error", `The source of "${displayName(req)}" doesn't parse. Fix the text to send it.`);
      return { kind: "invalidSource" };
    }
    // From here it is the request's latest send, the user's or a Terminal's (`httpdesk response` reports it).
    const ended = this.session.startSend(tab.path, tab.key);
    const outcome = await this.sendStarted(tabId, tab, req, doc, origin, signal);
    // The request as sent, masked, which the shell keeps until it is taken (taken however
    // the send ended): kept with its response before the send counts as ended, so
    // `httpdesk response` echoes it, whoever sent it, as `httpdesk send` would.
    if ("runId" in outcome && outcome.runId) {
      const sent = await api.maskedSentRequest(outcome.runId).catch(() => null);
      if (sent && outcome.kind === "sent") this.keepSentRequest(outcome.runId, sent);
      if (outcome.kind === "failed") outcome.sentRequest = sent;
    }
    ended(outcome);
    return outcome;
  }

  /** `sendTab` once the send has started: its dialogs, then sending it. */
  private async sendStarted(tabId: string, tab: RequestTab, req: Request, doc: Doc, origin?: SendOrigin, signal?: AbortSignal): Promise<EndedSend> {
    // Only awaited for a request with prompts, so an ordinary send starts loading at once.
    // Each dialog says which Terminal asked, and which of the send's dialogs it is.
    const asker: SendAsker | undefined = origin && ((dialog) => ({ line: askerLine(origin), signal, send: { tab: tabId, dialog } }));
    if (requestPrompts(req).length && !(await this.confirming(tabId, () => this.askPrompts(tab, req, asker)))) return { kind: "declined", asked: "prompts" };
    // A Terminal send takes the Session's values only to servers they have gone to (ADR-0016).
    let allowedServer: string | undefined;
    if (origin) {
      const allowed = await this.confirming(tabId, () => this.askNewServer(tab, req, doc, asker));
      if (allowed === false) return { kind: "declined", asked: "server" };
      allowedServer = allowed ?? undefined;
    }
    const env = this.guardedEnvironment(tab.path, req.method);
    if (env && !(await this.confirming(tabId, () => this.confirmProductionSend(env, req.method, asker)))) return { kind: "declined", asked: "production" };
    // A send blocked as unsent runs no script, so it needs no trust: the shell reports the
    // block. Only awaited for a request with scripts, like the prompts.
    const runsScripts = hasScripts(req) && (await this.trust.sendRunsScripts(tab.path, req, requestNames(doc.file)));
    const scripts = runsScripts ? await this.confirming(tabId, () => this.trust.scriptsAllowed("send", asker)) : "none";
    if (scripts === "cancel") return { kind: "declined", asked: "trust" };
    if (signal?.aborted) return { kind: "cancelled" };
    const runId = uid();
    const previous = this.runs[tabId]?.response;
    // A response from History stays marked until a live one replaces it.
    const fromHistory = this.runs[tabId]?.fromHistory;
    const bodyKept = fromHistory && this.runs[tabId]?.bodyKept;
    const previousSent = this.runs[tabId]?.sentRequest;
    const previousEnvironment = this.runs[tabId]?.environment;
    const environment = this.sentEnvironment(tab.path);
    const sentAt = new Date().toISOString();
    // While it loads the tab still shows the previous response, sent with its own environment.
    this.runs[tabId] = { runId, loading: true, startedAt: performance.now(), response: previous, origin, environment: previous ? previousEnvironment : environment };
    // Whether the send may acquire a token: a reference the request writes, or one held in
    // the value of a variable it can use, its environment's included.
    const usesAuth = requestAuthReferences(req, [...fileVariables(doc.file), ...this.environmentVariablesFor(tab.path)]).length > 0;
    // Only this send: one the user starts in the tab later isn't the program's to cancel.
    const stop = () => void (this.runs[tabId]?.runId === runId && this.cancel(tabId));
    signal?.addEventListener("abort", stop);
    try {
      const response = await api.sendRequest({ runId, ...this.requestArgs(tab, req, doc), skipScripts: scripts === "skip", origin, allowedServer });
      // The Session changed if the jar kept cookies the response set, if the request is
      // named (its exchange is now the latest, which Request variables read), if its
      // scripts ran (they may have set Global variables), or if it uses an Auth
      // configuration (the send may have acquired its token): views showing the Session
      // read it again, even if the tab has closed.
      const named = getDirective(req, "name")?.trim();
      if (response.cookies?.length || named || scripts === "run" || usesAuth) this.sessionVersion++;
      this.session.noteExchange(tab.path, tab.key, req);
      // A tab that closed (or a workspace that changed) meanwhile never shows it.
      if (this.runs[tabId]?.runId !== runId) {
        this.releaseResponse(response);
        return { kind: "gone", runId };
      }
      this.runs[tabId] = { runId, loading: false, startedAt: 0, response, origin, environment };
      if (previous?.id !== response.id) this.releaseResponse(previous);
      this.markTests(tab.key, response.tests);
      return { kind: "sent", runId, response, environment, sentAt };
    } catch (e) {
      // Why it failed, masked, for a Terminal's program: taken however the send ended.
      const masked = api.maskedSendError(runId).catch(() => null);
      // A pre-request script that failed may have set Global variables first, and a send
      // that uses an Auth configuration leaves a token request behind when the identity
      // provider refuses it, or a token when only the API then couldn't be reached.
      if (scripts === "run" || usesAuth) this.sessionVersion++;
      if (this.runs[tabId]?.runId !== runId) return { kind: "gone", runId };
      if (this.cancelled.delete(runId)) {
        this.runs[tabId] = {
          runId,
          loading: false,
          startedAt: 0,
          cancelled: true,
          response: previous,
          fromHistory: previous && fromHistory,
          bodyKept: (previous && bodyKept) || undefined,
          sentRequest: (previous && previousSent) || undefined,
          environment: previous ? previousEnvironment : undefined,
        };
        return { kind: "cancelled", runId };
      }
      const error = toSendError(e);
      this.runs[tabId] = { runId, loading: false, startedAt: 0, error, origin, environment };
      this.releaseResponse(previous);
      this.clearTestMark(tab.key);
      // The shell knows best: trust revoked elsewhere asks again on the next send.
      if (error.kind === "untrustedWorkspace") this.trust.refusedByShell();
      const maskedError = await masked;
      const run = this.runs[tabId];
      if (maskedError && run?.runId === runId) run.maskedError = maskedError;
      // (`sendTab` takes what went out.)
      return { kind: "failed", runId, error, maskedError, sentRequest: null, environment, sentAt };
    } finally {
      signal?.removeEventListener("abort", stop);
      this.cancelled.delete(runId);
      // The shell recorded it in History if anything went out.
      this.history.sent();
    }
  }

  /**
   * "Send `name` first": opens the request named `name` (`# @name`) in the file of tab
   * `tabId`, whose Request variables read its latest exchange, and sends it the
   * normal way (prompts, the production confirmation and the trust question included). Never resends
   * the request that asked: the user does that.
   */
  async sendFirst(tabId: string, name: string) {
    const tab = this.tabs.find((t) => t.id === tabId);
    const doc = tab && this.docs[tab.path];
    const req = doc?.file.requests.find((r) => getDirective(r, "name")?.trim() === name);
    if (!tab || !req) return;
    await this.openRequest(tab.path, { key: req._key });
    if (this.activeTabId) await this.send(this.activeTabId);
  }

  /** Whether the dialog on screen is one a Terminal send waits on (it says which Terminal asked). */
  get dialogAskedByTerminal(): boolean {
    return this.dialog?.asker !== undefined;
  }

  /**
   * The dialog the Terminal send of tab `tabId` waits on the user in (on screen, or
   * behind the one that is), or null when it waits on none: what a Pending send says
   * it is waiting on.
   */
  sendWaitsOn(tabId: string): SendDialog | null {
    const asked = [this.dialog, ...this.dialogQueue].find((d) => d?.send?.tab === tabId);
    return asked?.send?.dialog ?? null;
  }

  /**
   * The up-front dialog a Terminal run waits on the user in (on screen, or behind the
   * one that is), or null when it waits on none: what a Pending run says it is waiting on.
   */
  runWaitsOn(): SendDialog | null {
    return [this.dialog, ...this.dialogQueue].find((d) => d?.run)?.run ?? null;
  }

  /** Tabs whose send is waiting on the prompt form, the production confirmation or the trust question. */
  private confirmingSend = new Set<string>();

  /** Asks `ask` for the send of tab `tabId`, which doesn't start again meanwhile. */
  private async confirming<T>(tabId: string, ask: () => Promise<T>): Promise<T> {
    this.confirmingSend.add(tabId);
    try {
      return await ask();
    } finally {
      this.confirmingSend.delete(tabId);
    }
  }

  /** The environment a request in the file at `path` is sent with: the selected one if
   *  the request's folders define it, else none (ADR-0004; the send warns about it). */
  sentEnvironment(path: string): string | null {
    const name = this.envName;
    return name && this.envSetFor(path)?.environments.some((e) => e.name === name) ? name : null;
  }

  /** The environment a send of `method` from the file at `path` needs confirming for:
   *  the one it's sent with, if that's a Protected environment and the method isn't
   *  GET, HEAD or OPTIONS. */
  private guardedEnvironment(path: string, method: string): string | null {
    const env = this.sentEnvironment(path);
    return env && this.environmentSettings(env).production && !SAFE_METHODS.has(verbOf(method)) ? env : null;
  }

  /** Asks before sending with Protected environment `env`. True to go ahead. */
  private async confirmProductionSend(env: string, method: string, asker?: SendAsker): Promise<boolean> {
    const verb = verbOf(method);
    const r = await this.choose(
      `Send ${verb} to "${env}"?`,
      `"${env}" is protected, so HttpDesk asks before sending anything but GET, HEAD or OPTIONS.`,
      [
        { ...CANCEL, focus: true },
        { label: `Send ${verb}`, value: "send", role: "primary", danger: true },
      ],
      asker?.("production-confirmation"),
    );
    return r.button === "send";
  }

  /** Keeps the request as sent (masked) with the response of send `runId`, while its tab still shows that response. */
  keepSentRequest(runId: string, request: SentRequest) {
    const run = Object.values(this.runs).find((r) => r.runId === runId);
    if (run?.response && !run.loading) run.sentRequest = request;
  }

  /** Records the bytes received so far for a send that is still loading; a
   *  late event for a finished or replaced run is ignored. */
  onSendProgress(runId: string, received: number) {
    const run = Object.values(this.runs).find((r) => r.runId === runId);
    if (run?.loading) run.received = received;
  }

  /** Records that a send that is still loading waits for the user to sign in at
   *  `host` in their browser (#273), or with `null` that it no longer does; a late
   *  event for a finished or replaced run is ignored. */
  onSignInWaiting(runId: string, host: string | null) {
    const run = Object.values(this.runs).find((r) => r.runId === runId);
    if (run?.loading) run.signInHost = host ?? undefined;
  }

  /** Lets the shell drop a response no tab shows any more (closed, replaced or
   *  gone with the workspace); until then it keeps the body for Save, Hex,
   *  Pretty and the filter. A failure only means it was already gone. The
   *  editor documents and the preview made from it go too. */
  private releaseResponse(response: HttpResponse | undefined) {
    if (!response) return;
    dropDocs(response.id);
    api.releaseResponse(response.id).catch(() => {});
  }

  /**
   * "Acquire token" on a send blocked because Auth configuration `name` has
   * `"Acquire Automatically": false` (#269): what the Auth editor's "Acquire or refresh"
   * does, for the request of tab `tabId`. The tab shows it like a send under way (a
   * sign-in's wait and Cancel included). With the token held, the blocked send's error
   * goes and the user sends again; a failure is explained in its place.
   */
  async acquireTokenFor(tabId: string, name: string) {
    const tab = this.tabs.find((t): t is RequestTab => t.id === tabId && t.kind === "request");
    const blocked = this.runs[tabId];
    if (!tab || blocked?.loading) return;
    const runId = uid();
    this.runs[tabId] = { runId, loading: true, startedAt: performance.now() };
    try {
      await api.acquireAuthToken({ filePath: tab.path, environment: this.envName, name, runId, force: false });
      if (this.runs[tabId]?.runId === runId) delete this.runs[tabId];
      this.toast("info", `Acquired a token for Auth configuration \`${name}\`. Send the request again.`);
    } catch (e) {
      if (this.runs[tabId]?.runId !== runId) return;
      // Cancelled: the send is as blocked as it was.
      if (this.cancelled.delete(runId)) this.runs[tabId] = { runId, loading: false, startedAt: 0, error: blocked?.error };
      else this.runs[tabId] = { runId, loading: false, startedAt: 0, error: toSendError(e) };
    } finally {
      this.cancelled.delete(runId);
      // The Session has a new token or a new last token request either way.
      this.sessionVersion++;
    }
  }

  /** Runs the user cancelled; their failure is shown as Cancelled, not as an error. */
  private cancelled = new Set<string>();

  async cancel(tabId: string) {
    const run = this.runs[tabId];
    if (!run?.loading) return;
    this.cancelled.add(run.runId);
    await api.cancelRequest(run.runId);
  }

  // ---------------------------------------------------------------- explorer selection

  /** The Explorer row selected that isn't a request (see `selectPath`), if any. */
  get selectedPath(): string | null {
    const s = this.pathSelection;
    return s && s.tab === this.activeTabId ? s.path : null;
  }

  /** Selects a row that isn't a request (an other file): the Explorer's selection is then
   *  that row alone, until a request is selected or another tab becomes active. */
  selectPath(path: string) {
    this.treeSelection = [];
    this.selectionAnchor = { path };
    this.pathSelection = { path, tab: this.activeTabId };
  }

  /**
   * Show all files turned off: the folder whose row takes the place of the row at `path`,
   * if that row is a file shown only under Show all files (an environment file or other
   * file), or null when it sits at the workspace's root. Undefined when the row stays.
   * Both the selection (here) and keyboard focus (the Explorer) follow it.
   */
  folderReplacingShownFile(path: string): string | null | undefined {
    const node = this.tree ? findNode(this.tree, path) : undefined;
    if (!node || node.kind !== "file" || fileKindOf(node) === "request") return undefined;
    const dir = dirname(node.path);
    return dir === this.root ? null : dir;
  }

  /** Show all files turned off: a selected file that's shown only under it gives the
   *  selection to its folder, or to nothing at the workspace's root. */
  private leaveShownFile() {
    const path = this.selectedPath;
    const folder = path === null ? undefined : this.folderReplacingShownFile(path);
    if (folder === null) this.clearTreeSelection();
    else if (folder !== undefined) this.selectPath(folder);
  }

  /** The Explorer selection: the rows picked, else the selected path, else the active
   *  request (in a file view, the one under its cursor). */
  get selectedRows(): ExplorerRow[] {
    if (this.treeSelection.length) return this.treeSelection;
    if (this.selectedPath !== null) return [{ path: this.selectedPath }];
    const tab = this.activeTab;
    if (tab?.kind === "file") {
      const key = this.requestUnderCursor(tab);
      return key ? [{ path: tab.path, key }] : [];
    }
    return tab ? [{ path: tab.path, key: tab.key }] : [];
  }

  /**
   * The requests the Explorer selection (`rows`, the selection now by default) stands for,
   * what Run selection and the Multi-request edits act on: a request row itself, a file
   * row every request in it, a folder row every request in every Request file under it.
   * In Explorer order, each file's in file order, each request once. Loads the files it
   * needs.
   */
  async selectionRequests(rows: ExplorerRow[] = this.selectedRows): Promise<RequestRef[]> {
    const whole = new Set<string>();
    const picked = new Map<string, Set<string>>();
    for (const row of rows) {
      if (row.key !== undefined) picked.set(row.path, (picked.get(row.path) ?? new Set()).add(row.key));
      else {
        const node = this.tree && findNode(this.tree, row.path);
        for (const path of node ? requestFiles(node) : []) whole.add(path);
      }
    }
    const order = new Map((this.tree ? requestFiles(this.tree) : []).map((path, i) => [path, i]));
    const rank = (path: string) => order.get(path) ?? order.size;
    const paths = [...new Set([...whole, ...picked.keys()])].sort((a, b) => rank(a) - rank(b));
    const docs = await Promise.all(paths.map((path) => this.loadDoc(path)));
    return paths.flatMap((path, i) =>
      (docs[i]?.file.requests ?? []).filter((r) => whole.has(path) || picked.get(path)?.has(r._key!)).map((r) => ({ path, key: r._key! })),
    );
  }

  /** Whether the explorer shows the row (a folder or file, or with `key` a request) as selected. */
  isTreeSelected(path: string, key?: string): boolean {
    return this.selectedRows.some((r) => sameRow(r, { path, key }));
  }

  /**
   * Selects a row in the explorer, whatever its kind. `only`: a plain click, which drops
   * the picked rows, going back to the active request (a click on a request opens it).
   * `toggle` (⌘/Ctrl-click, Space): adds or removes the row, keeping what's picked (for a
   * request row with nothing picked, the active request). `range` (Shift-click, Shift+arrows): selects the rows the
   * explorer shows from the last one clicked or toggled (else `start`, else the first
   * selected) to this one.
   */
  selectRow(row: ExplorerRow, how: "only" | "toggle" | "range", start?: ExplorerRow) {
    row = row.key === undefined ? { path: row.path } : { path: row.path, key: row.key };
    const shown = this.selectedRows;
    this.pathSelection = null;
    if (how === "only") {
      this.treeSelection = [];
    } else if (how === "range") {
      const anchor = this.selectionAnchor ?? start ?? this.selectedRows[0] ?? row;
      const rows = this.shownRows();
      const at = (r: ExplorerRow) => rows.findIndex((x) => sameRow(x, r));
      const [from, to] = [at(anchor), at(row)];
      this.treeSelection = from < 0 || to < 0 ? [row] : rows.slice(Math.min(from, to), Math.max(from, to) + 1);
      this.selectionAnchor = from < 0 ? row : anchor;
      return;
    } else {
      // Toggled into the selection as shown: the picked rows, else the selected path (an
      // other file a plain click selected), else, for a request only, the active request.
      const picked = this.treeSelection.length || shown.every((r) => r.key === undefined) || row.key !== undefined ? shown : [];
      this.treeSelection = picked.some((r) => sameRow(r, row)) ? picked.filter((r) => !sameRow(r, row)) : [...picked, row];
    }
    this.selectionAnchor = row;
  }

  /** The rows the explorer shows, top to bottom: folders and files, then, under an
   *  expanded folder its children, under an expanded Request file its requests. */
  private shownRows(): ExplorerRow[] {
    const walk = (n: TreeNode): ExplorerRow[] => {
      const row = { path: n.path };
      if (!this.expanded[n.path]) return [row];
      if (n.kind === "dir") return [row, ...(n.children ?? []).flatMap(walk)];
      if (fileKindOf(n) !== "request") return [row];
      return [row, ...(this.docs[n.path]?.file.requests ?? []).map((r) => ({ path: n.path, key: r._key! }))];
    };
    return (this.tree?.children ?? []).flatMap(walk);
  }

  /** Collapses a folder or Request file in the Explorer, deselecting the rows it now
   *  hides (the row itself stays selected if it was). */
  collapse(path: string) {
    this.expanded[path] = false;
    this.deselectHidden((r) => isUnder(path, r.path) && (r.path !== path || r.key !== undefined));
  }

  /** Collapse All: every folder and file collapsed but the workspace's root, deselecting
   *  the rows that hides. */
  collapseAll() {
    const root = this.root!;
    this.expanded = { [root]: true };
    this.deselectHidden((r) => r.key !== undefined || dirname(r.path) !== root);
  }

  private deselectHidden(hidden: (r: ExplorerRow) => boolean) {
    if (this.treeSelection.some(hidden)) this.treeSelection = this.treeSelection.filter((r) => !hidden(r));
    if (this.pathSelection && hidden({ path: this.pathSelection.path })) this.pathSelection = null;
  }

  /** Goes back to the explorer selecting just the active request. */
  clearTreeSelection() {
    this.treeSelection = [];
    this.selectionAnchor = null;
    this.pathSelection = null;
  }

  // ---------------------------------------------------------------- Session, trust and runs

  /** The workspace's Session as the page sees it: its version, exchange shapes, test markers (session.svelte.ts). */
  readonly session: SessionStore = new SessionStore(this.sessionHost());
  /** Whether the workspace's scripts may run (trust.svelte.ts). */
  readonly trust: Trust = new Trust(this.trustHost());
  /** Runs and the Runner panel (runner.svelte.ts). */
  readonly runnerStore: RunnerStore = new RunnerStore(this.runnerHost());
  /** History as the page sees it: each tab's History view and the entry it opened (history.svelte.ts). */
  readonly history: HistoryStore = new HistoryStore(this.historyHost());
  /** The open workspace's Layout: saved as it changes, restored when it opens (layoutStore.svelte.ts). */
  readonly layout: LayoutStore = new LayoutStore(this.layoutHost());
  /** The Problems panel's list: every file's problems and portability notes (workspaceProblems.svelte.ts). */
  readonly problems: WorkspaceProblems = new WorkspaceProblems(this.problemsHost());
  /** The workspace's Terminals (terminals.svelte.ts). */
  readonly terminals: Terminals = new Terminals({
    root: () => this.root,
    emptied: () => this.hidePanel("terminal"),
    failed: (message) => this.toast("error", message),
    started: () => void this.agentHint.terminalStarted(),
  });
  /** The Terminal panel's hint about Agent instructions (agentHint.svelte.ts). */
  readonly agentHint: AgentHint = new AgentHint({
    root: () => this.root,
    dismissed: () => this.settings?.agentHintDismissed ?? [],
    saveDismissed: (roots) => this.updateSettings({ agentHintDismissed: roots }),
    plan: () => api.agentInstructionsPlan(),
  });
  /** Text typed in each document's views, its Source views and file view (textViews.svelte.ts). */
  readonly texts: TextViews = new TextViews(this.textViewsHost());

  private problemsHost(): ProblemsHost {
    const store = this;
    return {
      get root() {
        return store.root;
      },
      get openPaths() {
        return Object.keys(store.docs);
      },
      openText: (path) => store.texts.openText(path),
      openVersion: (path) => store.texts.openVersion(path),
      get portability() {
        return store.portability;
      },
      environmentsOf: (path) => store.envSetFor(path),
      get envName() {
        return store.envName;
      },
      get sessionVersion() {
        return store.sessionVersion;
      },
    };
  }

  private textViewsHost(): TextViewsHost {
    const store = this;
    return {
      get docs() {
        return store.docs;
      },
      findRequest: (path, key) => store.findRequest(path, key),
      requestsGone: (path, keys) => {
        const doc = store.docs[path];
        for (const t of store.tabs.filter((t): t is RequestTab => t.kind === "request" && t.path === path && keys.has(t.key))) {
          // Where it sat, for when the request is typed back in (`requestsBack`).
          if (doc) store.typedOutTabs.set(doc, new Map(store.typedOutTabs.get(doc) ?? []).set(t.key, store.tabs.indexOf(t)));
          store.removeTab(t.id);
        }
      },
      requestsBack: (path, keys) => {
        const doc = store.docs[path];
        const sat = doc && store.typedOutTabs.get(doc);
        if (!sat) return;
        for (const key of keys) {
          const index = sat.get(key);
          sat.delete(key);
          if (index === undefined || store.tabs.some((t) => t.kind === "request" && t.path === path && t.key === key)) continue;
          // Where it sat, not made active: the user is typing in the file view.
          const tab = newTab(path, key);
          store.tabs.splice(Math.min(index, store.tabs.length), 0, tab);
          void store.showLastResponse(tab.id);
        }
      },
      toast: (kind, message) => store.toast(kind, message),
      typed: (path, view) => {
        const tab = store.tabs.find((t) => showsView(t, path, view));
        if (tab) store.keepTab(tab.id);
      },
      fromFileView: (change) => store.fromElsewhere(change),
    };
  }

  private layoutHost(): LayoutHost {
    const store = this;
    return {
      get tabs() {
        return store.tabs;
      },
      set tabs(tabs) {
        store.tabs = tabs;
      },
      get activeTabId() {
        return store.activeTabId;
      },
      set activeTabId(id) {
        store.activeTabId = id;
      },
      get expanded() {
        return store.expanded;
      },
      set expanded(expanded) {
        store.expanded = expanded;
      },
      get previewTabs() {
        return store.previewTabs;
      },
      get docs() {
        return store.docs;
      },
      readDoc: (path, prepare) => store.readDoc(path, { prepare }),
      removeTab: (id) => store.removeTab(id),
      restoring: (ready) => {
        store.unshown = new Set(ready.keys());
        store.reattaching = ready;
      },
      // A restored Preview tab's request is as the tab finds it: only changes from here on keep it.
      restored: (id) => {
        if (store.tabs.find((t) => t.id === id)?.preview) store.notePreviewShown();
      },
      toast: (kind, message) => store.toast(kind, message),
    };
  }

  private historyHost(): HistoryHost {
    const store = this;
    return {
      get runs() {
        return store.runs;
      },
      releaseResponse: (response) => store.releaseResponse(response),
      toast: (kind, message) => store.toast(kind, message),
      choose: (title, message, buttons) => store.choose(title, message, buttons),
      get settings() {
        return store.settings?.history ?? null;
      },
      updateSettings: (history) => store.updateSettings({ history }),
    };
  }

  private sessionHost(): SessionHost {
    const store = this;
    return {
      get runs() {
        return store.runs;
      },
      releaseResponse: (response) => store.releaseResponse(response),
      toast: (kind, message) => store.toast(kind, message),
      choose: (title, message, buttons) => store.choose(title, message, buttons),
    };
  }

  private trustHost(): TrustHost {
    const store = this;
    return {
      get root() {
        return store.root;
      },
      get settings() {
        return store.settings;
      },
      toast: (kind, message) => store.toast(kind, message),
      choose: (title, message, buttons, asker) => store.choose(title, message, buttons, asker),
      exchangeShape: (path, name) => store.session.exchangeShape(path, name),
    };
  }

  private undoHost(): UndoHost {
    const store = this;
    return {
      get docs() {
        return store.docs;
      },
      readDoc: (path) => store.readDoc(path, {}),
      blocked: async (path) => (await store.texts.readNow(path), !!store.texts.blocked(path, [])),
      isDocDirty: (path) => store.isDocDirty(path),
      isRequestDirty: (path, key) => store.isRequestDirty(path, key),
      findRequest: (path, key) => store.findRequest(path, key),
      fromElsewhere: (change) => store.fromElsewhere(change),
      changeFile: (path, change) => store.changeFile(path, change),
      refreshTree: () => store.refreshTree(),
      loadEnvironments: () => store.loadEnvironments(),
      problemsChanged: (path) => store.problems.changed(store.fileLineTargets(path)),
      matchesSaved: (doc, file) => store.matchesSaved(doc, file),
      savedState,
    };
  }

  private runnerHost(): RunnerHost {
    const store = this;
    return {
      get root() {
        return store.root;
      },
      get settings() {
        return store.settings;
      },
      get envName() {
        return store.envName;
      },
      get tree() {
        return store.tree;
      },
      get tabs() {
        return store.tabs;
      },
      get docs() {
        return store.docs;
      },
      selectionRequests: () => store.selectionRequests(),
      get session() {
        return store.session;
      },
      get trust() {
        return store.trust;
      },
      showRunner: () => (store.panel = "runner"),
      loadDoc: (path) => store.loadDoc(path),
      isRequestDirty: (path, key) => store.isRequestDirty(path, key),
      updateSettings: (patch) => store.updateSettings(patch),
      sentEnvironment: (path) => store.sentEnvironment(path),
      guardedEnvironment: (path, method) => store.guardedEnvironment(path, method),
      releaseResponse: (response) => store.releaseResponse(response),
      recorded: () => store.history.sent(),
      toast: (kind, message) => store.toast(kind, message),
      openDialog: (d, asker) => store.openDialog(d, asker),
      choose: (title, message, buttons, asker) => store.choose(title, message, buttons, asker),
    };
  }

  // The members below hand over to those modules, so `app.*` keeps working where it's used.

  get sessionVersion(): number {
    return this.session.version;
  }
  set sessionVersion(version: number) {
    this.session.version = version;
  }
  exchangeShape(path: string, name: string): Promise<ExchangeShape | null> {
    return this.session.exchangeShape(path, name);
  }
  forgetPrompts(tab: RequestTab): Promise<void> {
    return this.session.forgetPrompts(tab.key);
  }
  deleteGlobal(name: string): Promise<void> {
    return this.session.deleteGlobal(name);
  }
  clearGlobals(): Promise<void> {
    return this.session.clearGlobals();
  }
  discardAcquiredToken(id: number): Promise<void> {
    return this.session.discardAcquiredToken(id);
  }
  clearAcquiredTokens(): Promise<void> {
    return this.session.clearAcquiredTokens();
  }
  deleteCookie(c: Pick<StoredCookie, "domain" | "path" | "name">): Promise<void> {
    return this.session.deleteCookie(c);
  }
  clearCookies(): Promise<void> {
    return this.session.clearCookies();
  }
  removeNamedExchange(entry: Pick<NamedExchange, "file" | "name">): Promise<void> {
    return this.session.removeNamedExchange(entry);
  }
  clearNamedExchanges(): Promise<void> {
    return this.session.clearNamedExchanges();
  }
  get shownExchange() {
    return this.session.shownExchange;
  }
  openExchange(entry: NamedExchange): Promise<void> {
    return this.session.openExchange(entry);
  }
  closeExchange() {
    this.session.closeExchange();
  }
  clearSession(): Promise<void> {
    return this.session.clear();
  }
  testMark(key: string): TestMark | undefined {
    return this.session.testMark(key);
  }
  markTests(key: string, tests: TestResult[] | undefined) {
    this.session.markTests(key, tests);
  }
  clearTestMark(key: string) {
    this.session.clearTestMark(key);
  }
  clearTestMarks() {
    this.session.clearTestMarks();
  }

  get trusted(): boolean {
    return this.trust.trusted;
  }
  revokeTrust(path: string): Promise<void> {
    return this.trust.revoke(path);
  }

  get runner(): Runner | null {
    return this.runnerStore.current;
  }
  set runner(runner: Runner | null) {
    this.runnerStore.current = runner;
  }
  get running(): boolean {
    return this.runnerStore.running;
  }
  runFile(path: string, start?: RunStart): Promise<void> {
    return this.runnerStore.runFile(path, start);
  }
  runFolder(path: string): Promise<void> {
    return this.runnerStore.runFolder(path);
  }
  runSelection(): Promise<void> {
    return this.runnerStore.runSelection();
  }
  stopRun(): Promise<void> {
    return this.runnerStore.stop();
  }
  /** Lets go of the ended Run: the Runner panel and the bottom bar's Runner slot go back
   *  to how they are before any Run. Nothing to clear while a Run is going. */
  clearRun(): void {
    if (!this.runnerStore.running) this.runnerStore.reset();
  }
  get runnerOptions(): RunnerOptions {
    return this.runnerStore.options;
  }
  setRunnerOptions(patch: Partial<RunnerOptions>): Promise<boolean> {
    return this.runnerStore.setOptions(patch);
  }
  get canRerunFailed(): boolean {
    return this.runnerStore.canRerunFailed;
  }
  rerunFailed(start?: RunStart): Promise<void> {
    return this.runnerStore.rerunFailed(start);
  }
  runAgain(start?: RunStart): Promise<void> {
    return this.runnerStore.runAgain(start);
  }
  exportRun(format: RunExportFormat): Promise<void> {
    return this.runnerStore.export(format);
  }
  onRunProgress(p: RunProgress) {
    this.runnerStore.onProgress(p);
  }

  // ---------------------------------------------------------------- environments

  async loadEnvironments() {
    if (!this.root) return;
    try {
      this.envSet = await api.loadEnvironments();
    } catch (e) {
      this.envSet = { shared: [], environments: [], privateFileIgnored: null };
      this.toast("error", errorMessage(e));
    }
    try {
      this.envFolders = await api.loadFolderEnvironments();
    } catch (e) {
      this.envFolders = [];
      this.toast("error", errorMessage(e));
    }
    if (this.envName && !this.envNames.includes(this.envName)) this.envName = null;
  }

  async selectEnvironment(name: string | null) {
    this.envName = name;
    if (this.root && this.settings) {
      const envs = { ...this.settings.environments };
      if (name) envs[this.root] = name;
      else delete envs[this.root];
      await this.updateSettings({ environments: envs });
    }
  }

  /** The settings of an environment of the open workspace (production, colour). */
  environmentSettings(name: string): EnvironmentSettings {
    return (this.root && this.settings?.environmentSettings?.[this.root]?.[name]) || {};
  }

  /** The open workspace's Environment order as saved: it may name environments missing from
   *  the files, and may leave out ones not ordered yet (`orderedNames` puts those last). */
  environmentOrder(): string[] {
    return (this.root && this.settings?.envOrder?.[this.root]) || [];
  }

  /** Replaces the open workspace's Environment order, leaving other workspaces' alone.
   *  False if the save failed (it was reported). */
  async saveEnvironmentOrder(order: string[]): Promise<boolean> {
    if (!this.root || !this.settings) return false;
    return this.updateSettings({ envOrder: { ...this.settings.envOrder, [this.root]: [...order] } });
  }

  /** The open workspace's Environments matrix column widths (empty: every column at its default). */
  matrixWidths(): MatrixWidths {
    return (this.root && this.settings?.envMatrixWidths?.[this.root]) || { columns: {} };
  }

  /** Remembers a matrix column's width for the open workspace: `column` is `$shared` or an environment's name, null for the Variable column. */
  async saveMatrixWidth(column: string | null, width: number): Promise<boolean> {
    if (!this.root || !this.settings) return false;
    const current = this.matrixWidths();
    const next: MatrixWidths = column === null ? { ...current, variable: width } : { ...current, columns: { ...current.columns, [column]: width } };
    return this.updateSettings({ envMatrixWidths: { ...this.settings.envMatrixWidths, [this.root]: next } });
  }

  /** A renamed environment's matrix column keeps its width: environment `to` gets `from`'s.
   *  `from` keeps it too, as another folder may still have an environment of that name;
   *  `keepMatrixWidths` drops it when saved if none does. */
  async carryMatrixWidth(from: string, to: string): Promise<boolean> {
    const width = this.matrixWidths().columns[from];
    return width === undefined || this.saveMatrixWidth(to, width);
  }

  /** Drops the open workspace's matrix widths of environments not in `names` (as production
   *  and colour are dropped when saved); Shared's and the Variable column's stay. */
  async keepMatrixWidths(names: string[]): Promise<boolean> {
    if (!this.root || !this.settings) return false;
    const current = this.matrixWidths();
    const keep = new Set([SHARED, ...names]);
    const columns = Object.fromEntries(Object.entries(current.columns).filter(([column]) => keep.has(column)));
    if (Object.keys(columns).length === Object.keys(current.columns).length) return true;
    return this.updateSettings({ envMatrixWidths: { ...this.settings.envMatrixWidths, [this.root]: { ...current, columns } } });
  }

  /** The selected environment's colour, if it has one. */
  envColor = $derived<EnvColor | null>(this.envName ? envColor(this.environmentSettings(this.envName).color) : null);

  /** Replaces the open workspace's environment settings, leaving out
   *  environments with nothing set. False if the save failed (it was reported). */
  async saveEnvironmentSettings(byName: Record<string, EnvironmentSettings>): Promise<boolean> {
    if (!this.root || !this.settings) return false;
    const kept: Record<string, EnvironmentSettings> = {};
    for (const [name, s] of Object.entries(byName)) {
      const color = envColor(s.color);
      if (s.production || color) kept[name] = { ...(s.production ? { production: true } : {}), ...(color ? { color } : {}) };
    }
    const all = { ...this.settings.environmentSettings };
    if (Object.keys(kept).length) all[this.root] = kept;
    else delete all[this.root];
    return this.updateSettings({ environmentSettings: all });
  }

  /** Opens the Settings modal on `category`, which becomes the remembered category;
   *  without one, on the category last shown during this run (General at first). */
  openSettings(category: SettingsCategory | null = null) {
    if (category) this.settingsCategory = category;
    this.modal = "settings";
  }

  /** Opens the row of a variable's definition (a hover card's Edit): a File
   *  variable at the top of the file in the tab's Settings section, one declared in a
   *  request at its line in that request's `.http` source (`showDeclaration`), or an
   *  environment's variable in the Environments modal, on that environment. With `add`
   *  (the Undefined-variable strip's "Add …" fixes), an empty one is added there first. */
  async editDefinition(tabId: string, definition: WantedDefinition) {
    if (definition.kind === "request") return this.showDeclaration(tabId, definition.name);
    // Adding a File variable changes the file.
    const tab = this.tabs.find((t) => t.id === tabId);
    if (definition.kind === "file" && definition.add && tab && this.refused(tab.path)) return;
    this.definitionWanted = definition;
    if (definition.kind === "file") this.showRequestSettings(tabId);
    else this.modal = "env";
  }

  /** Shows the `@name` line in use for the tab's request in its request's `.http` source:
   *  the request's own (the last, if repeated), else the last request in the file declaring it. */
  private async showDeclaration(tabId: string, name: string) {
    const tab = this.tabs.find((t) => t.id === tabId);
    const doc = tab && this.docs[tab.path];
    const own = this.requestFor(tab ?? null);
    if (!tab || !doc || !own) return;
    const declares = (r: Request) => r.variables.some((v) => v.name === name);
    const req = declares(own) ? own : doc.file.requests.filter(declares).at(-1);
    if (!req) return;
    if (req !== own) await this.openRequest(tab.path, { key: req._key });
    const index = req.variables.map((v) => v.name).lastIndexOf(name);
    if (this.activeTab) this.fieldWanted = { tabId: this.activeTab.id, field: { kind: "variable", index, name } };
  }

  /** Shows or hides the `.http` source in place of the request editor's sections; an
   *  app setting, so it lasts across tabs and restarts. A Filled panel, which covers it, is restored. */
  toggleSource() {
    this.restorePanel();
    void this.updateSettings({ showSource: this.settings?.showSource !== true });
  }

  /** Switches the tab's request editor to its Settings section, leaving the `.http` source
   *  view if it's on: a timeout error's "Open request Settings", or a File variable's Edit or Add. */
  showRequestSettings(tabId: string) {
    this.requestSettingsFor = tabId;
  }

  /** Opens the Environments modal on environment `env`'s Auth configurations, in the
   *  pair of env files of folder `dir` (without it, the folder the modal would open on):
   *  where to add the one a `{{$auth.…}}` reference names in vain. With `create`, the New
   *  Auth configuration dialog opens there, and `create` gets the name of the one made. */
  openAuthConfigurations(env: string, dir?: string, create?: (name: string) => void) {
    this.definitionWanted = { kind: "env", env, name: "", ...(dir !== undefined ? { dir } : {}), auth: true, ...(create ? { create } : {}) };
    this.modal = "env";
  }

  /** Opens the Environments modal on the pair of env files of the folder holding the
   *  environment file at `path` (an Explorer row's double-click or Enter). */
  openEnvironmentFile(path: string) {
    this.definitionWanted = { kind: "env", env: "", name: "", dir: this.folderOf(path) };
    this.modal = "env";
  }

  /** `openAuthConfigurations` for the request of tab `tabId`: in the folder whose
   *  shared env file supplies `env` to it (a send error's "Open Environments"). */
  openAuthConfigurationsFor(tabId: string, env: string) {
    const tab = this.tabs.find((t) => t.id === tabId);
    const set = tab ? this.envSetFor(tab.path) : null;
    this.openAuthConfigurations(env, set?.environments.find((e) => e.name === env)?.source?.public ?? undefined);
  }

  /** Opens the environment picker in the top bar. */
  chooseEnvironment() {
    this.envPickerWanted = true;
  }

  /** Tells the user that folder `dir`'s private env file was added to `.gitignore` (a save or an import did it). */
  gitignoreUpdated(dir: string) {
    this.toast("info", `Added ${dir ? `${dir}/` : ""}http-client.private.env.json to .gitignore`);
  }

  /** Saves an environment set as folder `dir`'s own pair (the Environments modal's Save, and
   *  the store's own changes: env files have no unsaved state of their own) and reloads the
   *  environments. False if the save failed (it was reported). */
  async writeEnvironments(set: EnvironmentSet, dir = ""): Promise<boolean> {
    try {
      const report = await api.saveEnvironments(set, dir);
      if (report.gitignoreUpdated) this.gitignoreUpdated(dir);
    } catch (e) {
      this.toast("error", `Could not save environments: ${errorMessage(e)}`);
      return false;
    }
    await this.loadEnvironments();
    return true;
  }

  /** A copy of folder `dir`'s own pair of env files to change (the root's as loaded, a
   *  nested folder's read from disk). Null if it can't be read (that's reported). */
  private async folderPair(dir: string): Promise<EnvironmentSet | null> {
    if (!dir && this.envSet) return $state.snapshot(this.envSet) as EnvironmentSet;
    try {
      return await api.loadEnvironments(dir);
    } catch (e) {
      this.toast("error", `Could not read the environments of ${folderLabel(dir)}: ${errorMessage(e)}`);
      return null;
    }
  }

  // ---------------------------------------------------------------- rename variable

  /**
   * Rename variable on environment variable `name` of folder `dir`'s env files (the
   * Environments modal's folder; the root's by default): asks for the new name and
   * whether to update references (`RenameVariable.svelte`), then renames it in
   * every environment of that folder's pair through the normal environment save,
   * and rewrites the references the rename covers (`renameTargets`): values in that
   * pair, and `.http` files in or below `dir` that don't get the name from a nearer
   * folder's env files (ADR-0004). A file with no unsaved edits is saved at once; one
   * with unsaved edits gets the rename in memory only and stays unsaved, so the
   * user's pending work isn't saved without them. The env files are saved first; if
   * that fails, nothing else changes. False if cancelled or the env files couldn't be saved.
   */
  async renameVariable(name: string, dir = ""): Promise<boolean> {
    const choice = await this.renameForm.ask({ name, dir });
    if (!choice) return false;
    const { name: next } = choice;
    const usages = choice.usages ? await this.renameTargets(name, dir, choice.usages) : [];
    const byFile = new Map<string, Usage[]>();
    for (const u of usages) if (u.kind !== "environment") byFile.set(u.path, [...(byFile.get(u.path) ?? []), u]);
    // Nothing changes if a file it would rewrite can't be (an open one's view holds text that doesn't parse).
    const changed: RequestRef[] = [];
    for (const [path, list] of byFile) {
      await this.texts.readNow(path);
      const requests = this.docs[path]?.file.requests ?? [];
      const keys = list.flatMap((u) => (u.kind === "request" && requests[u.index] ? [requests[u.index]._key!] : []));
      if (this.refused(path, keys)) return false;
      changed.push(...keys.map((key) => ({ path, key })));
    }
    const set = await this.folderPair(dir);
    if (!set) return false;
    renameInEnvironments(set, usages, name, next);
    if (!(await this.writeEnvironments(set, dir))) return false;

    const result = await this.editFiles([...byFile].map(([path, list]) => [path, (file) => renameInFile(file, list, name, next)]));
    if (this.usages?.name === name) this.closeUsages();
    this.closingToast(`Renamed ${name} to ${next} in every environment${dir ? ` of ${dir}/` : ""}${result.edited ? ` and ${counted(result.edited, "file")}` : ""}.`, result, changed);
    return true;
  }

  /** What the Rename variable form shows for `name` in folder `dir`'s env files: that pair
   *  (for the name check) and the usages renaming it would rewrite (`renameTargets`). */
  async renamePlan(name: string, dir: string): Promise<{ pair: EnvironmentSet; usages: Usage[] }> {
    const [pair, usages] = await Promise.all([this.folderPair(dir), this.searchUsages(name)]);
    if (!pair) throw new Error(`Could not read the environments of ${folderLabel(dir)}`);
    return { pair, usages: await this.renameTargets(name, dir, usages) };
  }

  /** The usages of `name` a rename in folder `dir`'s env files rewrites (`renameScope`):
   *  folders below `dir` whose own env files define `name` too keep theirs. */
  private async renameTargets(name: string, dir: string, usages: Usage[]): Promise<Usage[]> {
    const shadowing: string[] = [];
    for (const { dir: below } of this.envFolders) {
      if (below === dir || !within(below, dir)) continue;
      const pair = await this.folderPair(below);
      if (pair && definesVariable(pair, name)) shadowing.push(below);
    }
    return renameScope(usages, { root: this.root ?? "", dir, shadowing });
  }

  /** Answers the Rename variable form on screen (null: cancelled). */
  closeRenaming(choice: RenameChoice | null) {
    this.renameForm.answer(choice);
  }

  // ---------------------------------------------------------------- multi-request edits

  /** The Request files of a Multi-request edit's `scope`, in Explorer order. */
  multiEditFiles(scope: MultiEditScope): string[] {
    if (scope.kind === "file") return [scope.path];
    if (scope.kind === "folder") {
      const folder = this.tree && findNode(this.tree, scope.path);
      return folder ? requestFiles(folder) : [];
    }
    const order = new Map((this.tree ? requestFiles(this.tree) : []).map((path, i) => [path, i]));
    const rank = (path: string) => order.get(path) ?? order.size;
    return [...new Set(scope.requests.map((r) => r.path))].sort((a, b) => rank(a) - rank(b));
  }

  /**
   * The requests a Multi-request edit on `scope` is aimed at, as loaded (`multiEditLoad`),
   * each with where its Auth configurations come from: the nearest env file's folder and
   * the configurations any of its environments has. Requests in files only: an Orphaned
   * tab's request is in none, so it is never a target.
   */
  multiEditTargets(scope: MultiEditScope): Target[] {
    return this.multiEditFiles(scope).flatMap((path) => {
      const doc = this.docs[path];
      if (!doc || doc.missing) return [];
      const picked = scope.kind === "selection" ? new Set(scope.requests.filter((r) => r.path === path).map((r) => r.key)) : null;
      const env = { folder: this.envFolderFor(path), configurations: anyAuthConfigurationNames(this.envSetFor(path)) };
      return doc.file.requests.filter((r) => !picked || picked.has(r._key!)).map((request) => ({ path, request, env }));
    });
  }

  /** Loads the Request files of `scope` that aren't yet, so their requests can be planned and changed. */
  private async multiEditLoad(scope: MultiEditScope) {
    for (const path of this.multiEditFiles(scope)) await this.loadDoc(path);
  }

  /** Whether a Multi-request edit on `scope` is refused: a view of one of its files holds text that doesn't parse (`refused`); nothing changes then. */
  private async multiEditRefused(scope: MultiEditScope): Promise<boolean> {
    for (const path of this.multiEditFiles(scope)) await this.texts.readNow(path);
    const keys = new Map<string, string[]>();
    for (const t of this.multiEditTargets(scope)) keys.set(t.path, [...(keys.get(t.path) ?? []), t.request._key!]);
    return [...keys].some(([path, k]) => this.refused(path, k));
  }

  /**
   * Set authorization… on `scope` (GLOSSARY "Multi-request edit"): loads its files, asks
   * for the authorization, whether to replace other ones and whether to write to requests warned about (`SetAuthorization.svelte`, which
   * shows the plan), then writes it into each request the plan applies to
   * (`planAuthorization`), as a change made elsewhere: a Preview tab stays one. As Rename
   * variable: refused with nothing changed while a view of any of its files holds text
   * that doesn't parse; file by file, one without unsaved edits is saved at once, one with
   * unsaved edits is changed and left unsaved. False if refused, cancelled or nothing changed.
   */
  async setAuthorization(scope: MultiEditScope): Promise<boolean> {
    if (!(await this.multiEditReady(scope))) return false;
    const choice = await this.setAuthorizationForm.ask({ scope });
    if (!choice || (await this.multiEditRefused(scope))) return false;
    const chosen = applied(planAuthorization(this.multiEditTargets(scope), choice.auth), choice.replace, choice.warned);
    return this.multiEditApply(chosen, (req) => setAuthorization(req, choice.auth), choice.auth.kind === "none" ? "Removed authorization from" : "Set authorization on");
  }

  /**
   * Why an Update import of the OpenAPI import in `dir` is refused, or null: the Request
   * files in it with unsaved edits (ADR-0019), listed, as a Terminal run is refused.
   * Text typed a moment ago counts.
   */
  async updateImportRefusal(dir: string): Promise<string | null> {
    const unsaved = await this.unsavedInImport(dir);
    return unsaved.length ? unsavedEdits(unsaved) : null;
  }

  /** The names of the Request files directly in `dir` that are open with unsaved edits, sorted: what refuses an Update import there. */
  async unsavedInImport(dir: string): Promise<string[]> {
    return (await this.unsavedImportFiles(dir)).map(basename).sort();
  }

  /** The paths of the Request files directly in `dir` that are open with unsaved edits. */
  private async unsavedImportFiles(dir: string): Promise<string[]> {
    const open = Object.keys(this.docs);
    // The folder as the update resolves it: relative to the workspace, through symlinks,
    // however it is typed. An open document is in it when it is the file of its name there.
    const resolved = open.length ? await api.resolvePaths([...open, ...open.map((p) => joinPath(dir, basename(p)))]) : [];
    const inFolder = open.filter((p, i) => resolved[i] !== null && resolved[i] === resolved[open.length + i]);
    for (const path of inFolder) if (this.texts.waiting(path)) await this.texts.readNow(path);
    return inFolder.filter((p) => this.isDocDirty(p));
  }

  /** Update import… on an import folder in the Explorer: the Import wizard in update mode,
   *  unless the folder's Request files have unsaved edits. */
  async updateImport(dir: string): Promise<void> {
    const unsaved = await this.unsavedImportFiles(dir);
    if (unsaved.length) {
      const names = unsaved.map(basename).sort();
      // The action saves the files it names, not every unsaved file in the workspace.
      const label = `Save ${names.length === 1 ? names[0] : counted(names.length, "file")}`;
      this.toast("error", unsavedEdits(names), { label, run: () => void Promise.all(unsaved.map((p) => this.save(p))) });
      return;
    }
    this.openapiUpdateFolder = dir;
    this.modal = "openapi";
  }

  /**
   * Set header… on `scope` (GLOSSARY "Multi-request edit"): as Set authorization…, for one
   * header. Asks for Set or Remove, the name and, for Set, the value and whether to replace
   * another value (`SetHeader.svelte`, which shows the plan), then makes the change in each
   * request the plan applies to (`planHeader`, `setHeader`), with Set authorization…'s
   * refusal, save rules and closing message. False if refused, cancelled or nothing changed.
   */
  async setHeader(scope: MultiEditScope): Promise<boolean> {
    if (!(await this.multiEditReady(scope))) return false;
    const choice = await this.setHeaderForm.ask({ scope });
    if (!choice || (await this.multiEditRefused(scope))) return false;
    const { change } = choice;
    const chosen = applied(planHeader(this.multiEditTargets(scope), change), choice.replace);
    return this.multiEditApply(chosen, (req) => setHeader(req, change), change.op === "remove" ? `Removed ${change.name.trim()} from` : `Set ${change.name.trim()} on`);
  }

  /** Answers the Set header… form on screen (null: cancelled). */
  closeSettingHeader(choice: HeaderChoice | null) {
    this.setHeaderForm.answer(choice);
  }

  /** Loads `scope`'s files and says whether a Multi-request edit can start: it has requests (else a folder says so) and isn't refused. */
  private async multiEditReady(scope: MultiEditScope): Promise<boolean> {
    await this.multiEditLoad(scope);
    if (!this.multiEditTargets(scope).length) {
      if (scope.kind === "folder") this.toast("info", `There are no requests in ${basename(scope.path)}.`);
      return false;
    }
    return !(await this.multiEditRefused(scope));
  }

  /**
   * Writes `edit` into each of `chosen` (`editFiles`) and says so: "`done` 3 requests in
   * 2 files.", with the files left unsaved. False when nothing was chosen.
   */
  private async multiEditApply(chosen: Target[], edit: (req: Request) => void, done: string): Promise<boolean> {
    if (!chosen.length) return false;
    const byFile = new Map<string, Set<string>>();
    for (const t of chosen) byFile.set(t.path, (byFile.get(t.path) ?? new Set()).add(t.request._key!));
    const result = await this.editFiles([...byFile].map(([path, keys]) => [path, (file) => file.requests.filter((r) => keys.has(r._key!)).forEach(edit)]));
    const where = byFile.size === 1 ? basename([...byFile.keys()][0]) : counted(byFile.size, "file");
    this.closingToast(`${done} ${counted(chosen.length, "request")} in ${where}.`, result, chosen.flatMap((t) => (t.request._key ? [{ path: t.path, key: t.request._key }] : [])));
    return true;
  }

  /**
   * An edit across files, by Rename variable's contract: file by file (loaded if need
   * be; a missing one is skipped), `edit` is made as a change from elsewhere (a Preview
   * tab stays one, `changeFile`); a file without unsaved edits is saved at once, one with unsaved
   * edits is changed and left unsaved, and one whose save fails is left unsaved too (the
   * failure is reported).
   */
  private async editFiles(edits: [path: string, edit: (file: HttpFile) => void][]): Promise<FilesEdited> {
    const result: FilesEdited = { edited: 0, paths: [], dirty: [], failed: [] };
    for (const [path, edit] of edits) {
      const doc = await this.loadDoc(path);
      if (!doc || doc.missing) continue;
      const changed = await this.changeAndSave(path, edit);
      if (!changed) continue;
      result.edited++;
      result.paths.push(path);
      if (changed.as !== "saved") result[changed.as].push(basename(path));
    }
    return result;
  }

  /**
   * The closing message of an edit across files: `message`, then the files left unsaved.
   * An error when a save failed. Where files were edited, its Show files reveals them,
   * with `requests` (the requests changed) selected.
   */
  private closingToast(message: string, { paths, dirty, failed }: FilesEdited, requests: RequestRef[] = []) {
    const left = (files: string[], why: string) => (files.length ? ` ${joinAnd(files)} ${why}, so ${files.length === 1 ? "it was" : "they were"} left unsaved.` : "");
    const action = paths.length ? { label: "Show files", run: () => this.showChanged(paths, requests) } : undefined;
    this.toast(failed.length ? "error" : "success", message + left(dirty, "had unsaved edits") + left(failed, "couldn't be saved"), action);
  }

  /**
   * Show files, on the closing message of an edit across files: the Explorer, with `paths`
   * and the folders down to them expanded, and `requests` (the requests changed) selected.
   */
  showChanged(paths: readonly string[], requests: readonly RequestRef[]) {
    this.focusSidebar("explorer");
    for (const path of paths) {
      for (let dir = dirname(path); this.root && dir.length > this.root.length && dir.startsWith(this.root); dir = dirname(dir)) this.expanded[dir] = true;
      this.expanded[path] = true;
    }
    this.pathSelection = null;
    this.selectionAnchor = null;
    this.treeSelection = requests.filter((r) => this.docs[r.path]?.file.requests.some((q) => q._key === r.key));
  }

  /** Answers the Set authorization… form on screen (null: cancelled). */
  closeSettingAuthorization(choice: AuthorizationChoice | null) {
    this.setAuthorizationForm.answer(choice);
  }

  // ---------------------------------------------------------------- rename Auth configuration

  /**
   * Rename on Auth configuration `name` of folder `dir`'s env file, from environment
   * `environment`'s Auth configurations in the Environments modal: asks for the new name
   * and whether to update references (`RenameAuthConfiguration.svelte`), then renames it
   * in every environment of that folder's pair that has it, and rewrites each
   * `$auth.token` / `$auth.idToken` reference to it in the Request files that get it from
   * that env file (`authRenameTargets`). As Rename variable: nothing changes if a file
   * it would rewrite is blocked by text that doesn't parse; the env files are saved
   * first, and if that fails nothing else changes; a file with no unsaved edits is saved
   * at once, one with unsaved edits gets the rename in memory only. The new name, or null
   * if cancelled or refused.
   */
  async renameAuthConfiguration(name: string, dir: string, environment: string): Promise<string | null> {
    const choice = await this.authRenameForm.ask({ name, dir, environment });
    if (!choice) return null;
    const next = choice.name;
    const targets = choice.references ? await this.authRenameTargets(name, dir) : [];
    const changed: RequestRef[] = [];
    for (const { path, file } of targets) {
      await this.texts.readNow(path);
      const requests = this.docs[path]?.file.requests ?? [];
      const keys = renameAuthInFile(structuredClone(file), name, next).requests.flatMap((i) => (requests[i] ? [requests[i]._key!] : []));
      if (this.refused(path, keys)) return null;
      changed.push(...keys.map((key) => ({ path, key })));
    }
    const set = await this.folderPair(dir);
    if (!set) return null;
    renameAuthInEnvironments(set, name, next);
    if (!(await this.writeEnvironments(set, dir))) return null;

    const result = await this.editFiles(targets.map(({ path }) => [path, (file) => void renameAuthInFile(file, name, next)]));
    this.closingToast(`Renamed Auth configuration ${name} to ${next} in ${folderLabel(dir)}${result.edited ? ` and ${counted(result.edited, "file")}` : ""}.`, result, changed);
    return next;
  }

  /** What the Rename Auth configuration form shows for `name` in folder `dir`'s env file: that
   *  pair (for the name check), and the files renaming it would rewrite, with what in each. */
  async authRenamePlan(name: string, dir: string): Promise<{ pair: EnvironmentSet; files: RenamePreviewRow[] }> {
    const [pair, targets] = await Promise.all([this.folderPair(dir), this.authRenameTargets(name, dir)]);
    if (!pair) throw new Error(`Could not read the environments of ${folderLabel(dir)}`);
    return { pair, files: authRenamePreview(targets, name) };
  }

  /**
   * The Request files that refer to Auth configuration `name` of folder `dir`'s env file,
   * in Explorer order, each as the app has it (an open one with its unsaved edits) or as
   * read from disk: those whose requests get that configuration from `dir`'s env file in
   * some environment (`governsAuthConfiguration`). A same-named one of a nearer folder's
   * env file is another configuration, and so are the references to it.
   */
  private async authRenameTargets(name: string, dir: string): Promise<{ path: string; file: HttpFile }[]> {
    const paths = [...new Set([...(this.tree ? requestFiles(this.tree) : []), ...Object.keys(this.docs)])];
    const targets: { path: string; file: HttpFile }[] = [];
    for (const path of paths) {
      if (!governsAuthConfiguration(this.envSetFor(path), dir, name)) continue;
      const doc = this.docs[path];
      if (doc?.missing) continue;
      let file: HttpFile;
      try {
        file = doc ? ($state.snapshot(doc.file) as HttpFile) : await api.readHttpFile(path);
      } catch {
        continue; // gone since the tree was read
      }
      if (authRenamePreview([{ path, file }], name).length) targets.push({ path, file });
    }
    return targets;
  }

  /** Answers the Rename Auth configuration form on screen (null: cancelled). */
  closeAuthRenaming(choice: AuthRenameChoice | null) {
    this.authRenameForm.answer(choice);
  }

  // ---------------------------------------------------------------- extract to variable

  /**
   * Extract to variable on `value`, text selected in a field of the tab's
   * request: asks for a name and where it goes, and defines it there. Returns the
   * name for the field to put `{{name}}` in place of its selection, or null if
   * the user cancelled or the definition couldn't be written.
   */
  async extractVariable(tabId: string, value: string): Promise<string | null> {
    const choice = await this.extractForm.ask({ tabId, value });
    if (!choice) return null;
    const { name, target } = choice;
    const tab = this.tabs.find((t) => t.id === tabId);
    // The field gets `{{name}}`, and a File variable goes in the file.
    if (tab && this.refused(tab.path, isRequestTab(tab) ? [tab.key] : [])) return null;
    if (target.kind !== "file") return tab && (await this.extractToEnvironments(tab.path, target, name, value)) ? name : null;
    const doc = tab && this.docs[tab.path];
    if (!tab || !doc) return null;
    extractToFile(doc.file, this.requestFor(tab), name, value);
    return name;
  }

  /** Writes an extracted variable to the env files right away (they have no unsaved state):
   *  for each target environment of the request in the file at `path`, the pair of
   *  files of the folder that supplies it to that request (`writeFolder`). */
  private async extractToEnvironments(path: string, target: ExtractTarget, name: string, value: string): Promise<boolean> {
    const effective = this.envSetFor(path);
    if (!effective) return false;
    const envs = targetEnvironments(target, effective);
    const byFolder = new Map<string, string[]>();
    for (const env of envs) {
      const dir = this.envWriteFolder(path, env, name);
      byFolder.set(dir, [...(byFolder.get(dir) ?? []), env]);
    }
    for (const [dir, names] of byFolder) {
      const set = await this.folderPair(dir);
      if (!set) return false;
      // An environment the folder's own files don't have yet is added there.
      for (const env of names) if (!set.environments.some((e) => e.name === env)) set.environments.push({ name: env, variables: [] });
      extractToEnvironments(set, names, name, value);
      if (!(await this.writeEnvironments(set, dir))) return false;
    }
    this.toast("success", target.kind === "all" ? `Added ${name} to every environment` : `Added ${name} to ${envs[0]}`);
    return true;
  }

  /** The folder whose own env files a value of `name` in `env` goes to, for the request in
   *  the file at `path`: where its environments say (`writeFolder`), else the nearest folder
   *  with env files at or above the request's (where the Environments modal opens for it). */
  envWriteFolder(path: string, env: string, name: string): string {
    return writeFolder(this.envSetFor(path), env, name) ?? this.envFolderFor(path);
  }

  /** The nearest folder with env files at or above the file at `path`'s ("" for the root). */
  envFolderFor(path: string): string {
    return nearestEnvFolder(this.envFolders, this.folderOf(path));
  }

  /** Answers the Extract to variable form on screen (null: cancelled). */
  closeExtraction(choice: ExtractChoice | null) {
    this.extractForm.answer(choice);
  }

  // ---------------------------------------------------------------- feedback

  toast(kind: Toast["kind"], message: string, action?: Toast["action"]) {
    const id = uid();
    this.toasts.push({ id, kind, message, action });
    const expire = () => {
      // Held toasts (hovered, or with text selected) wait until released.
      if (this.toasts.find((t) => t.id === id)?.held) setTimeout(expire, 1000);
      else this.toasts = this.toasts.filter((t) => t.id !== id);
    };
    // Longer with something to do on it.
    setTimeout(expire, isAlert(kind) || action ? 7000 : 3500);
  }

  /** Keeps a toast on screen while the user hovers it or selects its text. */
  holdToast(id: string, held: boolean) {
    const t = this.toasts.find((t) => t.id === id);
    if (t) t.held = held;
  }

  /** Dialogs waiting for the one on screen (`dialog`) to be answered, oldest first. */
  private dialogQueue: DialogState[] = [];

  /**
   * Shows the dialog, or queues it behind the one on screen. With `asker` it says who
   * asked, and closes as cancelled when the asker stops waiting.
   */
  private openDialog(d: Omit<DialogState, "resolve" | "asker">, asker?: DialogAsker): Promise<DialogAnswer> {
    return new Promise((resolve) => {
      const cancel = d.buttons.find((b) => b.role === "cancel")?.value ?? "cancel";
      if (asker?.signal?.aborted) return resolve({ button: cancel, value: "", values: [] });
      const next: DialogState = { ...d, asker: asker?.line, send: asker?.send, run: asker?.run, resolve };
      asker?.signal?.addEventListener("abort", () => this.dismissDialog(resolve, cancel), { once: true });
      if (this.dialog) this.dialogQueue.push(next);
      else this.dialog = next;
    });
  }

  /** Closes the dialog that answers through `resolve`, on screen or queued, as answered with `button`. Nothing to do once it has been answered. */
  private dismissDialog(resolve: DialogState["resolve"], button: string) {
    if (this.dialog?.resolve === resolve) return this.closeDialog(button);
    const queued = this.dialogQueue.findIndex((d) => d.resolve === resolve);
    if (queued >= 0) this.dialogQueue.splice(queued, 1)[0].resolve({ button, value: "", values: [] });
  }

  async choose(title: string, message: string, buttons: DialogButton[], asker?: DialogAsker): Promise<{ button: string; value: string }> {
    const { button, value } = await this.openDialog({ title, message, buttons }, asker);
    return { button, value };
  }

  async prompt(title: string, value: string, placeholder?: string, selectStem = false): Promise<string | null> {
    const r = await this.openDialog({
      title,
      input: { value, placeholder, selectStem },
      buttons: [
        CANCEL,
        { label: "OK", value: "ok", role: "primary" },
      ],
    });
    return r.button === "ok" ? r.value : null;
  }

  /** Answers the dialog on screen (`values`: its form fields, in order) and shows the next queued one, if any. */
  closeDialog(button: string, value = "", values: string[] = []) {
    const d = this.dialog;
    this.dialog = this.dialogQueue.shift() ?? null;
    d?.resolve({ button, value, values });
  }
}

export const app = new AppStore();

/** Why Update import waits on `names`, files with unsaved edits: "pet.http has unsaved edits. Save or revert it first." */
export function unsavedEdits(names: string[]): string {
  const one = names.length === 1;
  return `${joinAnd(names)} ${one ? "has" : "have"} unsaved edits. Save or revert ${one ? "it" : "them"} first.`;
}
