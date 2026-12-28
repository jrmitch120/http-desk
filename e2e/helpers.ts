// Shared helpers for browser tests. The app runs against the mocked backend in
// src/dev/mock.ts, which auto-opens the `/demo` workspace:
//   api/pets.http           List pets, Create pet, Get pet image
//   samples/jetbrains.http  JetBrains syntax samples
// Mock state lives in the page, so every test (fresh page) starts clean.
import { expect, type Locator, type Page } from "@playwright/test";
import type { BodyFetchView } from "../src/lib/api";
import type { HistoryEntry, RunRequestReport } from "../src/lib/types";
import type { ForwardedCommand } from "../src/lib/terminalCommands.svelte";
import type { SendResult } from "../src/lib/terminalSend.svelte";

/**
 * Loads the app and waits for the mocked workspace tree to appear.
 *
 * The app runs as on macOS (`?platform=mac`) unless `query` names another
 * platform, whatever machine runs the test. So app shortcuts are pressed as
 * `Meta+…`, never `ControlOrMeta+…`, which follows the test machine. Editor
 * keys CodeMirror handles itself (select all, find) still follow the machine.
 */
export async function openApp(page: Page, query = ""): Promise<void> {
  if (!/[?&]platform=/.test(query)) query = `${query ? `${query}&` : "?"}platform=mac`;
  await page.goto(`/${query}`);
  await expect(treeItem(page, "api")).toBeVisible();
}

/** The Explorer's New button: the `+` beside its search box, whose menu has New .http file, New folder and Import OpenAPI…. */
export function newButton(page: Page): Locator {
  return page.locator("aside").getByRole("button", { name: "New", exact: true });
}

/** Picks `item` from the Explorer's New menu. */
export async function newMenuItem(page: Page, item: "New .http file" | "New folder" | "Import OpenAPI…"): Promise<void> {
  await newButton(page).click();
  await page.getByRole("menu", { name: "New" }).getByRole("menuitem", { name: item, exact: true }).click();
}

/** Opens the OpenAPI import from the Explorer's New menu (the topbar has none). */
export function openImportOpenApi(page: Page): Promise<void> {
  return newMenuItem(page, "Import OpenAPI…");
}

/** A row in the sidebar tree (folder, file or request), by its visible label. */
export function treeItem(page: Page, label: string): Locator {
  return page.getByRole("treeitem").filter({ has: page.locator(".label", { hasText: new RegExp(`^${escape(label)}$`) }) });
}

/**
 * Expands each folder/file in `path` (relative to the workspace root), then
 * opens the request named `request` in a kept tab (a double-click: a single click
 * opens the Preview tab, which the next one replaces).
 * Example: `openRequest(page, ["api", "pets.http"], "List pets")`.
 */
export async function openRequest(page: Page, path: string[], request: string): Promise<void> {
  for (const segment of path) {
    const row = treeItem(page, segment);
    if ((await row.getAttribute("aria-expanded")) !== "true") await row.click();
  }
  await treeItem(page, request).dblclick();
  await expect(urlBar(page)).toBeVisible();
}

/** The URL bar of the active request tab (a CodeMirror editor). */
export function urlBar(page: Page): Locator {
  return page.locator(".url-input .cm-content");
}

/** The sidebar search box (⌘P / Ctrl+P focuses it). */
export function searchBox(page: Page): Locator {
  return page.getByPlaceholder("Search requests");
}

/** The rows of the sidebar search results, in order. */
export function searchResults(page: Page): Locator {
  return page.getByRole("listbox", { name: "Search results" }).getByRole("option");
}

/** The active request's tab in the tab strip. It contains a `.dot` while unsaved. */
export function activeTab(page: Page): Locator {
  return page.getByRole("tablist", { name: "Open requests" }).getByRole("tab", { selected: true });
}

/**
 * Whether `el` (or its descendant `part`) draws a focus ring, as computed: an outline,
 * or an inset box-shadow (a row with an accent left edge draws its ring that way, so
 * the ring runs beside the edge instead of over it).
 */
export function hasRing(el: Locator, part?: string): Promise<boolean> {
  return el.evaluate((node, part) => {
    const s = getComputedStyle(part ? node.querySelector(part)! : node);
    return s.outlineStyle !== "none" || s.boxShadow.includes("inset");
  }, part);
}

/** Presses Tab until `target` has keyboard focus (as a keyboard user would reach it), at most `presses` times. */
export async function tabTo(page: Page, target: Locator, presses = 40): Promise<void> {
  for (let i = 0; i < presses && !(await target.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press("Tab");
  await expect(target).toBeFocused();
}

/** The active request's body editor (a CodeMirror editor; open the Body section first). */
export function bodyEditor(page: Page): Locator {
  return page.locator(".panel .cm-content");
}

/** The requests the mocked `send_request` has received so far, in order. */
export function sentRequests(page: Page): Promise<{ method: string; url: string }[]> {
  return mockState(page, "sent");
}

/** A `.http` file model as the mock last saved it (it keeps models, not text). */
export type SavedFile = { requests: { name: string; body: { text: string } }[] };
type EnvFile = Record<string, Record<string, unknown>>;

/**
 * What the shared env file has for the mocked `local` environment besides its variables:
 * its Auth configuration `api`. A save that edits variables writes it back as it was.
 */
export const LOCAL_SECURITY = {
  Security: {
    Auth: {
      api: { Type: "OAuth2", "Grant Type": "Client Credentials", "Token URL": "http://127.0.0.1:8765/token", "Client ID": "demo-client", "Client Secret": "{{token}}", Scope: "pets:read" },
    },
  },
};

/** What the mocked backend exposes to tests as `window.__mock` (see src/dev/mock.ts). */
export interface MockState {
  /** How many times the shell was asked whether a send goes to a new server (`new_server`). */
  newServerAsked: number;
  /** The id of each forwarded Terminal command the page said it took, in order. */
  terminalCommandsAccepted: number[];
  sent: { method: string; url: string }[];
  /** The Prompt variable values each send got, in order. */
  sentPrompts: Record<string, string>[];
  /** Each send's `skipScripts` ("Send without scripts"). */
  sentSkipScripts: boolean[];
  /** The Cookie header the Session's jar gave each send, in order ("" for none). */
  sentCookies: string[];
  /** Who each send from a tab was made for, in order: the Terminal (`{ id }`) of a Terminal send, null for the user's own. */
  sentOrigins: ({ number: number | null; name: string | null } | null)[];
  /** The options each run got, in order. */
  runOptions: { skipScripts?: boolean; delayMs?: number; stopOnFailure?: boolean }[];
  /** The options each OpenAPI generation got, dry runs included, in order. */
  openapiOptions: { authConfigurations?: boolean; paramDescriptions?: boolean; grouping?: string; baseUrlMode?: string; fixedBaseUrl?: string }[];
  /** How each OpenAPI generation was asked for, dry runs included, in order: `mode` is "generate" (Replace too, with `overwrite`) or "update". */
  openapiCalls: { mode: string; dryRun: boolean; overwrite: boolean; choices?: unknown }[];
  /** How many times the page asked what Add Agent Instructions… would write (`agent_instructions_plan`). */
  agentInstructionsPlanned: number;
  /** Each plan Add Agent Instructions… wrote (`add_agent_instructions`), in order. */
  agentInstructionsAdded: { files: { path: string; change: string; text: string }[] }[];
  /** The fake Terminals running now, with everything written to each. */
  terminals: { id: number; cwd: string; written: string }[];
  /** Each Terminal the shell was asked to start for an agent (`terminal_start_agent`, ADR-0018), in order. */
  agentStarts: { cwd: string; command: string; prompt: string }[];
  /** The settings it last saved. */
  settings: {
    panelHeight: number;
    /** The Agent command (Settings → General); null until chosen. */
    agentCommand?: string | null;
    theme: string;
    /** The Response position, under its pre-rename key. */
    layout: "horizontal" | "vertical";
    zoom: number;
    recentWorkspaces: string[];
    exec: Record<string, unknown>;
    showResolved: boolean;
    showSource: boolean;
    showAllFiles: boolean;
    newRequestsTakeShared: boolean;
    /** "Let programs in Terminals use HttpDesk" (Settings → General). */
    terminalAccess: boolean;
    portabilityEditors: { vscode: boolean; rider: boolean };
    portabilityWarnings: boolean;
    envView: "matrix" | "list";
    envMatrixWidths?: Record<string, { variable?: number | null; columns: Record<string, number> }>;
    /** The Environment order, by workspace root. */
    envOrder?: Record<string, string[]>;
    environmentSettings: Record<string, Record<string, { production?: boolean; color?: string | null }>>;
    trustedWorkspaces: string[];
    runnerOptions: Record<string, { delayMs: number; stopOnFailure: boolean }>;
    /** The workspaces whose Terminal panel hint about Agent instructions was dismissed. */
    agentHintDismissed?: string[];
    history: { enabled: boolean; maxPerRequest: number; maxAgeDays: number; maxSizeMb: number };
  };
  /** `.http` file models by path, as last saved. */
  files: Record<string, SavedFile>;
  /** Each workspace's Layout as last saved, by root. */
  layouts: Record<string, unknown>;
  /** What "Save body to file" wrote, by path. */
  savedBodies: Record<string, string>;
  /** What the Runner panel's Export wrote (`export_run`), in order. */
  runExports: { format: "junit" | "json"; path: string; requests: RunRequestReport[] }[];
  /** The response ids `response_shape` was asked for, in order. */
  shapeRequests: string[];
  /** The two env files as last written; an environment's Auth configurations are its `Security.Auth` in `shared`. */
  envFiles: { shared: EnvFile; private: EnvFile };
  /** Each folder's own environments below the root, as last saved, by folder ("api"). */
  folderPairs: Record<string, { shared: unknown[]; environments: { name: string; variables: { name: string; value: string; secret: boolean }[] }[] }>;
  /** The bodies the viewer fetched with `response_body`, in order: response id and view. */
  bodyRequests: { id: string; view: BodyFetchView }[];
  /** How many times the resolved preview called `preview_request`. */
  previewRequests: number;
  /** Whether the app has been given its settings yet. */
  settingsServed: boolean;
  /** The window title the app last set (null before it sets one). */
  title: string | null;
  /** How many times the app asked the window to close (Close Window), each one a close request it answers itself. */
  windowCloseRequests: number;
  /** Whether the window has closed: a close request the app let through. */
  windowClosed: boolean;
  /** The webview zoom the app last set (`1` is 100%), null before it sets one. */
  webviewZoom: number | null;
  /** The `.http` files `save_http_file` wrote, in order. */
  savedPaths: string[];
  /** The native menu bar as the app last sent it, with the state changes since applied. */
  menu: { layout: { label: string; items: MenuEntry[] }[] };
  /** Each `set_menu_state` batch, in order. */
  menuStateChanges: MenuStateChange[][];
  /** Every token request the mock's identity provider got, in order: the Auth configuration, its environment, and whether it gave a token. */
  tokenRequests: { name: string; environment: string; ok: boolean }[];
  /** The URLs the opener opened in the browser, in order (refused ones aren't listed). */
  openedUrls: string[];
  /** The script files "Open in default editor" opened, in order. */
  openedPaths: string[];
  /** The files Open in default app opened, in order. */
  openedInDefaultApp: string[];
  /** The paths Reveal showed in the OS file manager, in order. */
  revealedPaths: string[];
  /** The OS clipboard the clipboard plugin reads and writes. */
  clipboard: string;
  /** The texts the clipboard plugin wrote, in order. */
  clipboardWrites: string[];
  /** The response ids `release_response` was called with, in order. */
  releasedResponses: string[];
  /** Every History entry the mock keeps, oldest first, with the request as recorded (credentials masked). */
  history: (HistoryEntry & { workspace: string })[];
  /** The History entry ids `open_history_entry` opened, in order. */
  historyOpened: number[];
  /** The response ids `copy_response_body` copied to the clipboard, in order. */
  bodyCopies: string[];
}

/** A native menu entry as the app sends it (src/lib/menuLayout.ts `NativeEntry`). */
export type MenuEntry =
  | { kind: "item"; id: string; label: string; accelerator: string | null; enabled: boolean; checked: boolean | null }
  | { kind: "separator" }
  | { kind: "predefined"; item: string; label: string | null }
  | { kind: "submenu"; label: string; enabled: boolean; items: MenuEntry[] };
export type MenuItem = Extract<MenuEntry, { kind: "item" }>;
export type MenuStateChange = { id: string; enabled?: boolean; checked?: boolean };

/** The labels of the native menu bar's menus, as the app last sent it. */
export async function menuBar(page: Page): Promise<string[]> {
  return (await mockState(page, "menu")).layout.map((m) => m.label);
}

/** The first native menu item with this id (a command id), as it shows now; undefined if there's none. */
export async function menuItem(page: Page, id: string): Promise<MenuItem | undefined> {
  const find = (items: MenuEntry[]): MenuItem | undefined => {
    for (const e of items) {
      if (e.kind === "item" && e.id === id) return e;
      const inner = e.kind === "submenu" ? find(e.items) : undefined;
      if (inner) return inner;
    }
  };
  return find((await mockState(page, "menu")).layout.flatMap((m) => m.items));
}

/** Each batch of item state changes the app sent to the native menu, in order. */
export function menuStateChanges(page: Page): Promise<MenuStateChange[][]> {
  return mockState(page, "menuStateChanges");
}

/** Clicks a native menu item: the menu event the shell sends, carrying the item's id. */
export function menuClick(page: Page, id: string): Promise<void> {
  return page.evaluate((i) => (window as unknown as { __mock: { menuClick: (id: string) => Promise<void> } }).__mock.menuClick(i), id);
}

/** A command a program in a Terminal ran, as the shell forwards it to the page (ADR-0016): the page's own type. */
export type { ForwardedCommand };

/** Forwards `message` to the page as the shell does, and resolves with the reply the page gives the shell for it. */
export function terminalCommand(page: Page, message: ForwardedCommand): Promise<unknown> {
  return page.evaluate((m) => (window as unknown as { __mock: { terminalCommand: (m: ForwardedCommand) => Promise<unknown> } }).__mock.terminalCommand(m), message);
}

/** The page's reply to a forwarded command: its result, or why it wasn't done. */
export type TerminalReply<T = unknown> =
  | { result: T }
  | { error: { code: string; message: string } }
  /** The command was let go of before it finished (a Pending send). */
  | { pending: { reason: string; dialog?: string; message: string } };

/** What a forwarded command names a request with, and the options of `send` and `response`. */
export interface Addressed {
  /** `--full`. */
  full?: boolean;
  /** `--env <env>` (send only). */
  env?: string;
  /** `--wait <seconds>`. */
  wait?: number;
  /** The shell's id of the Terminal it ran in (1 unless given). */
  terminal?: number;
}

let forwardedIds = 10_000;
/** `httpdesk <command>` with `args`, run in the Terminal whose shell id is `terminal`, as the shell forwards it (each with an id of its own). */
export function forwarded(command: string, args: Record<string, unknown> = {}, terminal = 1): ForwardedCommand {
  return { id: ++forwardedIds, terminal: { id: terminal }, command, args };
}

/** `httpdesk <command> <file>#<request>` (`file` under the mock's /demo workspace), as the shell forwards it. */
export function requestCommand(command: string, file: string, request: string, more: Addressed = {}): ForwardedCommand {
  const args: Record<string, unknown> = { file: `/demo/${file}`, request, full: more.full ?? false };
  if (more.env !== undefined) args.env = more.env;
  if (more.wait !== undefined) args.wait = more.wait;
  return forwarded(command, args, more.terminal);
}

/** `httpdesk send <file>#<request>`, as the shell forwards it. */
export function sendCommand(file: string, request: string, more: Addressed = {}): ForwardedCommand {
  return requestCommand("send", file, request, more);
}

/** Forwards `message` and resolves with the page's reply, a send's result (`send` and `response` answer alike). */
export function terminalReply(page: Page, message: ForwardedCommand): Promise<TerminalReply<SendResult>> {
  return terminalCommand(page, message) as Promise<TerminalReply<SendResult>>;
}

/** The result of `message` (a `send` or `response`), which mustn't be refused. */
export async function answered(page: Page, message: ForwardedCommand): Promise<SendResult> {
  const answer = await terminalReply(page, message);
  if ("error" in answer) throw new Error(`refused: ${answer.error.code}: ${answer.error.message}`);
  if ("pending" in answer) throw new Error(`pending: ${answer.pending.message}`);
  return answer.result;
}

/** The refusal of `message`, which mustn't be done. */
export async function refusal(page: Page, message: ForwardedCommand): Promise<{ code: string; message: string; sent?: unknown }> {
  const answer = await terminalReply(page, message);
  if ("result" in answer) throw new Error(`${message.command} was done`);
  if ("pending" in answer) throw new Error(`pending: ${answer.pending.message}`);
  return answer.error;
}

/** The user presses the active request tab's Send button. */
export function userSends(page: Page): Promise<void> {
  return page.getByRole("button", { name: "Send", exact: true }).click();
}

/** The open request tabs, in order. */
export function requestTabs(page: Page): Locator {
  return page.getByRole("tablist", { name: "Open requests" }).getByRole("tab");
}

/** Whether a request tab's name is in italics: it is the Preview tab. */
export function italic(tab: Locator): Promise<boolean> {
  return tab.locator(".name").evaluate((el) => getComputedStyle(el).fontStyle === "italic");
}

/** Tells the page, as the shell does, that forwarded command `id` is cancelled: its program went away, or its Terminal closed. */
export function cancelTerminalCommand(page: Page, id: number): Promise<void> {
  return page.evaluate((i) => (window as unknown as { __mock: { cancelTerminalCommand: (id: number) => void } }).__mock.cancelTerminalCommand(i), id);
}

/**
 * Tells the page, as the shell does, that the wait of forwarded command `id` ran out (`send --wait`): the page says what
 * the command still waits on, which answers it (a pending reply), and the command carries on.
 */
export function letGoOfTerminalCommand(page: Page, id: number): Promise<void> {
  return page.evaluate((i) => (window as unknown as { __mock: { letGoOfTerminalCommand: (id: number) => void } }).__mock.letGoOfTerminalCommand(i), id);
}

/** One value of the mock's test-facing state, read from the page. */
export function mockState<K extends keyof MockState>(page: Page, key: K): Promise<MockState[K]> {
  return page.evaluate((k) => (window as unknown as { __mock: MockState }).__mock[k], key) as Promise<MockState[K]>;
}

/** The Import wizard's one-line outcome in its footer: what it will write, which a dry run fills in (#398). */
export function importSummary(importer: Locator): Locator {
  return importer.locator("footer").getByRole("status");
}

/** Waits for the Import wizard's summary dry run (`text`: what it then says), then forgets the
 *  generation calls so far, so that a test sees only those its own actions make. */
export async function importSummaryShown(page: Page, importer: Locator, text: string | RegExp = / file/): Promise<void> {
  await expect(importSummary(importer)).toContainText(text);
  await page.evaluate(() => {
    const mock = (window as unknown as { __mock: Pick<MockState, "openapiCalls" | "openapiOptions"> }).__mock;
    mock.openapiCalls.length = 0;
    mock.openapiOptions.length = 0;
  });
}

/** The text of the `.http` file at `path`, as the shell would have written it to disk. */
export function fileText(page: Page, path: string): Promise<string> {
  return page.evaluate((p) => (window as unknown as { __mock: { fileText: (p: string) => string } }).__mock.fileText(p), path);
}

/** Puts `text` in the `.http` file at `path` "on disk" (it's there after a reload too), new or not, without telling the page: no watcher event. */
export function writeFileText(page: Page, path: string, text: string): Promise<void> {
  return page.evaluate(([p, t]) => (window as unknown as { __mock: { writeText: (p: string, t: string) => void } }).__mock.writeText(p, t), [path, text]);
}

/** Deletes the file at `path` "on disk" without telling the page: no watcher event. */
export function deleteFile(page: Page, path: string): Promise<void> {
  return page.evaluate((p) => (window as unknown as { __mock: { deleteFile: (p: string) => void } }).__mock.deleteFile(p), path);
}

/** The OS clipboard's text, as the clipboard plugin (src/lib/clipboard.ts) reads and writes it. */
export function clipboard(page: Page): Promise<string> {
  return mockState(page, "clipboard");
}

/** Puts `text` on the OS clipboard, for the clipboard plugin to read. */
export function setClipboard(page: Page, text: string): Promise<void> {
  return page.evaluate((t) => {
    (window as unknown as { __mock: { clipboard: string } }).__mock.clipboard = t;
  }, text);
}

/** The file the next open-file dialog picks; null cancels it (the default). */
export function setFilePick(page: Page, path: string | null): Promise<void> {
  return page.evaluate((p) => {
    (window as unknown as { __mock: { filePick: string | null } }).__mock.filePick = p;
  }, path);
}

/** Makes the clipboard plugin's writes fail (or succeed again), as when the OS clipboard is unavailable. */
export function setClipboardFails(page: Page, fails: boolean): Promise<void> {
  return page.evaluate((f) => {
    (window as unknown as { __mock: { clipboardFails: boolean } }).__mock.clipboardFails = f;
  }, fails);
}

/** Forgets the bodies the viewer has fetched so far (`bodyRequests`). */
export function resetBodyRequests(page: Page): Promise<void> {
  return page.evaluate(() => (window as unknown as { __mock: { resetBodyRequests: () => void } }).__mock.resetBodyRequests());
}

/** A History entry for `seedHistory`: a send of `method url` from `file` at `time`, answered with `status` (null: no response, `error`). */
export type SeededEntry = {
  method?: string;
  url: string;
  /** The URL as written in the request (what links an unnamed request to it); `url` by default. */
  writtenUrl?: string;
  file?: string | null;
  name?: string | null;
  status?: number | null;
  error?: string;
  time: string;
};

/**
 * Gives the `/demo` workspace these History entries (kept like recorded ones, in
 * sessionStorage) before the app loads; call before `openApp`. A page reload keeps
 * them, with whatever was recorded since. They list but open without a response.
 */
export async function seedHistory(page: Page, entries: SeededEntry[]): Promise<void> {
  const stored = entries.map((e, i) => {
    const method = e.method ?? "GET";
    const status = e.status === undefined ? 200 : e.status;
    const request = { method, url: e.url, headers: [], bodyPreview: null, bodySize: 0 };
    return {
      id: i + 1, workspace: "/demo", time: e.time, file: e.file === undefined ? "api/pets.http" : e.file, name: e.name ?? null,
      writtenMethod: method, writtenUrl: e.writtenUrl ?? e.url, method, url: e.url, status, statusText: status === null ? null : "",
      durationMs: 12, size: status === null ? null : 34, error: status === null ? (e.error ?? "Connection refused") : null,
      cancelled: false, source: `${method} ${e.url}\n`, request, response: null, sendError: null, body: null,
    };
  });
  await page.addInitScript((json) => {
    if (!sessionStorage.getItem("httpdesk-mock-history")) sessionStorage.setItem("httpdesk-mock-history", json);
  }, JSON.stringify(stored));
}

/** Makes the mock's next sends answer like `?response=<kind>` (null: the default JSON). */
export function setMockResponse(page: Page, kind: string | null): Promise<void> {
  return page.evaluate((k) => {
    (window as unknown as { __mock: { response: string | null } }).__mock.response = k;
  }, kind);
}

/** Lets settings held by `?settingsDelay=hold` through. */
export function releaseSettings(page: Page): Promise<void> {
  return page.evaluate(() => (window as unknown as { __mock: { releaseSettings: () => void } }).__mock.releaseSettings());
}

/** Lets Pretty text held by `?pretty=hold` through. */
export function releasePretty(page: Page): Promise<void> {
  return page.evaluate(() => (window as unknown as { __mock: { releasePretty: () => void } }).__mock.releasePretty());
}

/** Lets held bodies through (`?body=hold`). */
export function releaseBody(page: Page): Promise<void> {
  return page.evaluate(() => (window as unknown as { __mock: { releaseBody: () => void } }).__mock.releaseBody());
}

/** An open request tab in the tab bar, by request name. */
export function tab(page: Page, name: string): Locator {
  return page
    .getByRole("tablist", { name: "Open requests" })
    .getByRole("tab")
    .filter({ has: page.locator(".name", { hasText: new RegExp(`^${escape(name)}$`) }) });
}

/** A confirm/prompt dialog (or any modal) by its title. */
export function dialog(page: Page, title: string): Locator {
  return page.getByRole("dialog", { name: title, exact: true });
}

/** The Import wizard: titled "Update import" while its Output folder holds an OpenAPI import. */
export function importWizard(page: Page): Locator {
  return page.getByRole("dialog", { name: /^(Import OpenAPI specification|Update import)$/ });
}

/** Waits for a dialog's opening animation (it scales in), so its boxes can be measured. */
export async function dialogSettled(form: Locator): Promise<void> {
  await form.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
}

/**
 * Waits until a CodeMirror completion list (`.cm-tooltip-autocomplete`) takes Enter
 * or Tab, so a test can press them once and expect the selected option applied.
 * CodeMirror leaves both keys alone while the list is disabled (it shows the last
 * results greyed out while a query for what was typed since is pending) and for its
 * interactionDelay, 75 ms after the list opened. Nothing in the DOM says when it
 * opened, so this notes when it first sees the list element (no earlier than that)
 * and waits until 100 ms have passed since. A list that closed and opened again is a
 * new element, so it waits again.
 *
 * Call it once typing is done, before asserting the options. A key press either
 * filters results still valid for what's typed (`validFor`) or disables or closes
 * the list until its sources are queried again, so the enabled list this waits for
 * reflects everything typed. Before that, a disabled list still shows results for
 * earlier text, which an assertion can read (and fail on at once, as a strict-mode
 * violation, when it has more rows than the assertion expects).
 */
export async function completionReady(list: Locator): Promise<void> {
  await expect(list).toBeVisible();
  await expect
    .poll(
      () =>
        list.evaluate((el) => {
          const w = window as unknown as { __completionSeen?: WeakMap<Element, number> };
          const seen = (w.__completionSeen ??= new WeakMap());
          if (!seen.has(el)) seen.set(el, Date.now());
          return !el.classList.contains("cm-tooltip-autocomplete-disabled") && Date.now() - seen.get(el)! >= 100;
        }),
      { message: "the completion list takes Enter", intervals: [50] },
    )
    .toBe(true);
}

/** A category's page in the open Settings modal: its tabpanel, named by its tab in the rail. */
export function settingsPage(page: Page, category: string): Locator {
  return dialog(page, "Settings").getByRole("tabpanel", { name: category, exact: true });
}

/** Selects a category in the open Settings modal's rail and returns its page. */
/** Opens Settings from its menu item (the topbar has no Settings button) and waits for it. */
export async function openSettings(page: Page): Promise<Locator> {
  await menuClick(page, "settings");
  await expect(dialog(page, "Settings")).toBeVisible();
  return dialog(page, "Settings");
}

export async function showSettingsPage(page: Page, category: string): Promise<Locator> {
  await dialog(page, "Settings").getByRole("tablist", { name: "Settings categories" }).getByRole("tab", { name: category, exact: true }).click();
  await expect(settingsPage(page, category)).toBeVisible();
  return settingsPage(page, category);
}

/** Switches the open Environments modal to its matrix (every environment side by side); it opens on the list. */
export async function showEnvironmentMatrix(page: Page): Promise<void> {
  const modal = dialog(page, "Environments");
  await modal.getByRole("radiogroup", { name: "View" }).getByRole("radio", { name: "Matrix" }).click();
  await expect(modal.getByRole("group", { name: "Environments matrix" })).toBeVisible();
}

/** Switches the open Environments modal back to its list (one environment at a time). */
export async function showEnvironmentList(page: Page): Promise<void> {
  const modal = dialog(page, "Environments");
  await modal.getByRole("radiogroup", { name: "View" }).getByRole("radio", { name: "List" }).click();
  await expect(modal.getByRole("group", { name: "Variables" })).toBeVisible();
}

/** Right-clicks a sidebar row and picks an item from its context menu. */
export async function treeMenu(page: Page, label: string, item: string): Promise<void> {
  await treeItem(page, label).click({ button: "right" });
  await page.getByRole("menuitem", { name: item, exact: true }).click();
}

/** The text currently selected in an input. */
export function selectedText(input: Locator): Promise<string> {
  return input.evaluate((el: HTMLInputElement) => el.value.slice(el.selectionStart ?? 0, el.selectionEnd ?? 0));
}

function escape(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The Explorer footer's Show all files toggle. */
export function showAllFilesButton(page: Page): Locator {
  return page.locator(".sidebar .foot").getByRole("button", { name: "Show all files", exact: true });
}

/** Turns Show all files on from the Explorer footer and waits for the other files to be listed. */
export async function showAllFiles(page: Page): Promise<void> {
  await showAllFilesButton(page).click();
  await expect(showAllFilesButton(page)).toHaveAttribute("aria-pressed", "true");
  await expect(treeItem(page, ".env")).toBeVisible();
}

/** What the Terminal on show draws (`__mock.terminalScreen`), or null with none on show. */
type TerminalScreen = { cols: number; rows: number; text: string } | null;
const terminalScreen = (page: Page) =>
  page.evaluate(() => (window as unknown as { __mock: { terminalScreen: () => TerminalScreen } }).__mock.terminalScreen());

/**
 * The text the Terminal on show draws, a row a line ("" with none on show). Its
 * WebGL renderer draws no text in the DOM, so poll this:
 * `expect.poll(() => terminalText(page)).toContain("$ ls")`.
 */
export async function terminalText(page: Page): Promise<string> {
  return (await terminalScreen(page))?.text ?? "";
}

/** The box, in the page, of the Terminal on show's cell at `row` and `col` (both from 0). */
export async function terminalCell(page: Page, row: number, col: number): Promise<{ x: number; y: number; width: number; height: number }> {
  const screen = await terminalScreen(page);
  const grid = await page.getByRole("region", { name: "Terminal" }).locator(".xterm-screen").boundingBox();
  expect(screen && grid, "a Terminal is on show").toBeTruthy();
  const width = grid!.width / screen!.cols;
  const height = grid!.height / screen!.rows;
  return { x: grid!.x + col * width, y: grid!.y + row * height, width, height };
}

/** Where `text` first shows on the Terminal on show: its row and column (from 0), or null. */
export async function terminalFind(page: Page, text: string): Promise<{ row: number; col: number } | null> {
  const screen = await terminalScreen(page);
  const rows = (screen?.text ?? "").split("\n").flatMap((line) => (line === "" ? [""] : line.match(new RegExp(`.{1,${screen!.cols}}`, "gu"))!));
  for (const [row, line] of rows.entries()) {
    const col = line.indexOf(text);
    if (col >= 0) return { row, col };
  }
  return null;
}

/** The colour of the page's pixel at `x`, `y`, as the screen shows it: `rgb(r, g, b)`. */
export async function pixel(page: Page, x: number, y: number): Promise<string> {
  const png = (await page.screenshot({ clip: { x, y, width: 1, height: 1 }, scale: "css" })).toString("base64");
  return page.evaluate(async (png) => {
    const image = new Image();
    image.src = `data:image/png;base64,${png}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
    return `rgb(${r}, ${g}, ${b})`;
  }, png);
}

/** In the Environments modal (`environments`), makes the selected environment Protected: its Settings tab's Sending. */
export async function markProtected(environments: Locator): Promise<void> {
  await environments.getByRole("radio", { name: "Settings", exact: true }).click();
  await environments.getByRole("radio", { name: "Protected", exact: true }).click();
}

/** In the Environments modal (`environments`), picks one of the selected environment's actions (Rename…, Duplicate, Delete environment…). */
export async function environmentAction(environments: Locator, item: "Rename…" | "Duplicate" | "Delete environment…"): Promise<void> {
  await environments.getByRole("button", { name: "Environment actions" }).click();
  await environments.page().getByRole("menuitem", { name: item }).click();
}
