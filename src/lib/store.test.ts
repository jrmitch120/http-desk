// Store behaviour that depends on async ordering (concurrent loads of the same
// file, refreshing documents the app itself rewrote), Orphaned tabs, search,
// sending, settings, toasts, startup and watcher resilience.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSettings, EnvironmentSet, ExchangeShape, FileProblems, HistoryEntry, HistorySummary, HttpFile, HttpResponse, OpenText, PortabilityMark, RequestProblems, RunProgress, TestResult, TreeNode, Usage } from "./types";
import type { ExplorerRow, ExtractChoice, RequestTab } from "./store.svelte";
import { basename, newRequest } from "./http";
import { isNote, portabilityLineMarks, requestChecks } from "./checks";
import { makeVarProvider } from "./vars";

const api = vi.hoisted(() => ({
  readHttpFile: vi.fn(),
  saveHttpFile: vi.fn(),
  setWindowTheme: vi.fn(async (_theme: AppSettings["theme"]) => {}),
  createFile: vi.fn(),
  createDir: vi.fn(),
  renamePath: vi.fn(),
  deletePath: vi.fn(),
  restoreFromTrash: vi.fn(),
  deletePermanently: vi.fn(),
  pathExists: vi.fn(),
  searchRequests: vi.fn(),
  findUsages: vi.fn(),
  sendRequest: vi.fn(),
  maskedSendError: vi.fn(async () => null),
  maskedSentRequest: vi.fn(async () => null),
  previewRequest: vi.fn(),
  promptAnswers: vi.fn(),
  answerPrompts: vi.fn(),
  forgetPromptAnswers: vi.fn(),
  exchangeShape: vi.fn(),
  cancelRequest: vi.fn(),
  runRequests: vi.fn(),
  releaseResponse: vi.fn(),
  saveSettings: vi.fn(),
  getSettings: vi.fn(),
  loadLayout: vi.fn(),
  saveLayout: vi.fn(),
  openWorkspace: vi.fn(),
  loadEnvironments: vi.fn(),
  loadFolderEnvironments: vi.fn(),
  saveEnvironments: vi.fn(),
  getTree: vi.fn(),
  trustWorkspace: vi.fn(),
  revokeWorkspaceTrust: vi.fn(),
  sessionCookies: vi.fn(),
  deleteCookie: vi.fn(),
  clearCookies: vi.fn(),
  clearSession: vi.fn(),
  namedExchanges: vi.fn(),
  removeNamedExchange: vi.fn(),
  clearNamedExchanges: vi.fn(),
  openExchange: vi.fn(),
  openHistoryEntry: vi.fn(),
  deleteHistoryEntry: vi.fn(),
  clearWorkspaceHistory: vi.fn(),
  requestVariable: vi.fn(),
  parseRequest: vi.fn(),
  requestSource: vi.fn(),
  parseFileText: vi.fn(),
  fileText: vi.fn(),
  workspaceProblems: vi.fn(),
  fileProblems: vi.fn(),
  resolvePaths: vi.fn(),
}));
const {
  readHttpFile,
  saveHttpFile,
  createFile,
  createDir,
  renamePath,
  deletePath,
  restoreFromTrash,
  deletePermanently,
  pathExists,
  searchRequests,
  findUsages,
  openWorkspace,
  getSettings,
  loadEnvironments,
  saveEnvironments,
  loadFolderEnvironments,
  getTree,
} = api;
vi.mock("./api", () => ({ api, errorMessage: (e: unknown) => String(e) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onCloseRequested: vi.fn(), setTitle: vi.fn(async () => {}) }),
}));
const webview = vi.hoisted(() => ({ setZoom: vi.fn(async (_zoom: number) => {}) }));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ setZoom: webview.setZoom }) }));
const clip = vi.hoisted(() => ({ writeClipboard: vi.fn(async (_text: string) => {}) }));
vi.mock("./clipboard", () => ({ writeClipboard: clip.writeClipboard, readClipboard: vi.fn(async () => "") }));

import { app } from "./store.svelte";
import { fileView, MOVE_MEASURE, sourceView } from "./textViews.svelte";
import { WORKSPACE_HISTORY } from "./history.svelte";
import { forceOS } from "./platform";
import { canRun, command, runCommand } from "./commands";
import { trackModal } from "./modal.svelte";
import { invokeCore } from "../dev/textCore";

const PATH = "/ws/api/books.http";

function file(...names: string[]): HttpFile {
  return {
    header: { comments: [], variables: [], raw: null },
    requests: names.map((n) => ({ ...newRequest(n), url: `https://example.com/${n}` })),
    trailing: "",
    lineEnding: "lf",
    bom: false,
  };
}

const later = <T>(ms: number, value: T) => new Promise<T>((r) => setTimeout(() => r(structuredClone(value)), ms));

/** A file of requests given as "METHOD name url" triples. */
function fileOf(...reqs: [method: string, name: string, url: string][]): HttpFile {
  return { ...file(), requests: reqs.map(([method, name, url]) => ({ ...newRequest(name), method, url })) };
}

/** Opens a tab on every request of the file at PATH. */
async function openAll(f: HttpFile) {
  readHttpFile.mockResolvedValueOnce(f);
  for (let i = 0; i < f.requests.length; i++) await app.openRequest(PATH, { index: i });
  return [...app.tabs] as RequestTab[];
}

beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset());
  renamePath.mockResolvedValue(undefined);
  pathExists.mockResolvedValue(true);
  deletePath.mockImplementation(async (path: string) => ({ kind: "trashed", item: `trash:${path}` }));
  loadFolderEnvironments.mockResolvedValue([]);
  api.releaseResponse.mockResolvedValue(undefined);
  api.workspaceProblems.mockResolvedValue([]);
  api.fileProblems.mockResolvedValue(null);
  // As the backend resolves them in a workspace with no symlinks.
  api.resolvePaths.mockImplementation(async (paths: string[]) => paths);
  app.dialog = null;
  app.toasts = [];
  app.tree = null;
  app.docs = {};
  app.tabs = [];
  app.activeTabId = null;
  app.runs = {};
});

describe("loadDoc", () => {
  it("shares one load between concurrent callers so open tabs keep resolving", async () => {
    // The import wizard opens a request while the explorer expands (and loads)
    // the same file; the explorer's read finishes last.
    readHttpFile.mockImplementationOnce(() => later(5, file("List", "Create")));
    readHttpFile.mockImplementationOnce(() => later(20, file("List", "Create")));

    await Promise.all([app.openRequest(PATH, { index: 0 }), app.loadDoc(PATH)]);

    const tab = app.tabs.find((t) => t.id === app.activeTabId)!;
    expect(app.requestFor(tab)?.name).toBe("List");
    expect(readHttpFile).toHaveBeenCalledTimes(1);
  });
});

describe("reloadOpen", () => {
  it("refreshes documents the app rewrote, keeping tabs on matching requests", async () => {
    readHttpFile.mockResolvedValueOnce(file("List", "Old"));
    await app.openRequest(PATH, { index: 0 });

    // Re-import overwrote the file; our own writes don't produce watcher events.
    readHttpFile.mockResolvedValueOnce(file("List", "New"));
    await app.reloadOpen([PATH, "/ws/api/not-open.http"]);

    expect(app.docs[PATH].file.requests.map((r) => r.name)).toEqual(["List", "New"]);
    expect(app.requestFor(app.tabs[0])?.name).toBe("List");
    expect(readHttpFile).toHaveBeenCalledTimes(2); // not-open.http isn't read
  });

  it("refreshes an open document the app rewrote under its resolved path, as through a symlinked folder", async () => {
    // /ws/api is a symlink to /ws/real/api: the backend names the files it writes by where they are.
    const linked = (p: string) => p.replace("/ws/api/", "/ws/real/api/");
    api.resolvePaths.mockImplementation(async (paths: string[]) => paths.map(linked));
    readHttpFile.mockResolvedValueOnce(file("List", "Old"));
    await app.openRequest(PATH, { index: 0 });

    readHttpFile.mockResolvedValueOnce(file("List", "New"));
    await app.reloadOpen([linked(PATH)]);

    expect(app.docs[PATH].file.requests.map((r) => r.name)).toEqual(["List", "New"]);
  });
});

describe("updateImportRefusal", () => {
  it("lists the import's files with unsaved edits however its folder is named, and only those", async () => {
    // As the backend resolves paths: relative to /ws, without a trailing slash, through the /ws/link symlink to /ws/api.
    api.resolvePaths.mockImplementation(async (paths: string[]) =>
      paths.map((p) => (p.startsWith("/") ? p : `/ws/${p}`).replace(/\/+$/, "").replace("//", "/").replace("/ws/link/", "/ws/api/")),
    );
    readHttpFile.mockResolvedValueOnce(file("List"));
    await app.openRequest(PATH, { index: 0 });
    readHttpFile.mockResolvedValueOnce(file("Other"));
    await app.openRequest("/ws/other/books.http", { index: 0 });
    for (const path of [PATH, "/ws/other/books.http"]) app.docs[path].file.requests[0].url = "https://example.com/edited";
    expect(app.dirtyDocs().sort()).toEqual([PATH, "/ws/other/books.http"]);

    for (const dir of ["/ws/api", "/ws/api/", "api", "/ws/link"]) {
      expect(await app.updateImportRefusal(dir)).toBe("books.http has unsaved edits. Save or revert it first.");
    }
    expect(await app.updateImportRefusal("/ws/elsewhere")).toBeNull();
  });
});

/** Types `value` into the name prompt the action opens and presses OK. */
async function answerPrompt<T>(action: Promise<T>, value: string): Promise<T> {
  await vi.waitFor(() => expect(app.dialog?.input).toBeTruthy());
  app.closeDialog("ok", value);
  return action;
}

const errors = () => app.toasts.filter((t) => t.kind === "error").map((t) => t.message);

describe("name prompts", () => {
  const bad = ["../x.http", "sub/x.http", "sub\\x.http", ".."];

  it.each(bad)("new file rejects %s before calling the backend", async (name) => {
    await answerPrompt(app.createFile("/ws"), name);
    expect(createFile).not.toHaveBeenCalled();
    expect(errors()).toEqual(["Names can't contain / or \\, or be . or .."]);
  });

  it.each(bad)("new folder rejects %s before calling the backend", async (name) => {
    await answerPrompt(app.createFolder("/ws"), name);
    expect(createDir).not.toHaveBeenCalled();
    expect(errors()).toHaveLength(1);
  });

  it.each(bad)("rename rejects %s before calling the backend", async (name) => {
    await answerPrompt(app.renamePath("/ws/pets.http"), name);
    expect(renamePath).not.toHaveBeenCalled();
    expect(errors()).toHaveLength(1);
  });

  it("accepts ordinary names, including ones with dots", async () => {
    await answerPrompt(app.createFolder("/ws"), "v1..v2");
    expect(createDir).toHaveBeenCalledWith("/ws/v1..v2");
    expect(errors()).toEqual([]);
  });
});

describe("renamePath", () => {
  it("keeps the .http extension when it's omitted", async () => {
    await answerPrompt(app.renamePath("/ws/pets.http"), "dogs");
    expect(renamePath).toHaveBeenCalledWith("/ws/pets.http", "/ws/dogs.http");
  });

  it("renaming pets.http to pets leaves pets.http", async () => {
    await answerPrompt(app.renamePath("/ws/pets.http"), "pets");
    expect(renamePath).not.toHaveBeenCalledWith("/ws/pets.http", "/ws/pets");
    expect(errors()).toEqual([]);
  });

  it("keeps a .rest extension", async () => {
    await answerPrompt(app.renamePath("/ws/pets.rest"), "dogs");
    expect(renamePath).toHaveBeenCalledWith("/ws/pets.rest", "/ws/dogs.rest");
  });

  it("doesn't add an extension to folders", async () => {
    await answerPrompt(app.renamePath("/ws/api"), "v2");
    expect(renamePath).toHaveBeenCalledWith("/ws/api", "/ws/v2");
  });

  it("allows case-only renames", async () => {
    await answerPrompt(app.renamePath("/ws/api.http"), "API.http");
    expect(renamePath).toHaveBeenCalledWith("/ws/api.http", "/ws/API.http");
  });
});

describe("watcher events", () => {
  const MOVED = "/ws/api/library.http";

  async function openAndEdit() {
    readHttpFile.mockResolvedValueOnce(file("List", "Create"));
    await app.openRequest(PATH, { index: 0 });
    app.requestFor(app.tabs[0])!.url = "https://example.com/edited";
  }

  it("shows no banner when a dirty file renamed inside the app still holds what was loaded", async () => {
    await openAndEdit();
    await app.movePath(PATH, MOVED);

    // A late event for our own rename: the disk still has the loaded content.
    readHttpFile.mockResolvedValueOnce(file("List", "Create"));
    await app.onExternalChange([PATH, MOVED]);

    expect(app.docs[MOVED].externalChange).toBe(false);
    expect(app.tabs[0].path).toBe(MOVED);
    expect(app.requestFor(app.tabs[0])?.url).toBe("https://example.com/edited");
  });

  it("still shows the banner when another editor changed a dirty file", async () => {
    await openAndEdit();

    readHttpFile.mockResolvedValueOnce(file("List", "Create", "Delete"));
    await app.onExternalChange([PATH]);

    expect(app.docs[PATH].externalChange).toBe(true);
    expect(app.requestFor(app.tabs[0])?.url).toBe("https://example.com/edited");
  });
});

describe("Orphaned tabs after reload", () => {
  it("re-attaches tabs by name + method + URL, then by name, then by position", async () => {
    const [list, create, get] = await openAll(
      fileOf(["GET", "List", "https://x/books"], ["POST", "Create", "https://x/books"], ["GET", "Get", "https://x/books/1"]),
    );

    // Another editor reordered List, changed Create's URL and renamed Get in place.
    readHttpFile.mockResolvedValueOnce(
      fileOf(["POST", "Create", "https://x/books/new"], ["GET", "List", "https://x/books"], ["GET", "Fetch", "https://x/books/{id}"]),
    );
    await app.reload(PATH);

    expect(app.tabs.map((t) => app.requestFor(t)?.name)).toEqual(["List", "Create", "Fetch"]);
    expect(app.requestFor(create)?.url).toBe("https://x/books/new");
    expect([list, create, get].map((t) => app.isOrphaned(t))).toEqual([false, false, false]);
  });

  it("falls back to position when requests were also added or removed", async () => {
    const [list, get] = await openAll(fileOf(["GET", "List", "https://x/books"], ["GET", "Get", "https://x/books/1"]));

    // Another editor renamed Get in place and added a request after it.
    readHttpFile.mockResolvedValueOnce(
      fileOf(["GET", "List", "https://x/books"], ["GET", "Fetch", "https://x/books/{id}"], ["DELETE", "Remove", "https://x/books/1"]),
    );
    await app.reload(PATH);

    expect(app.tabs.map((t) => app.requestFor(t)?.name)).toEqual(["List", "Fetch"]);
    expect([list, get].map((t) => app.isOrphaned(t))).toEqual([false, false]);
  });

  it("doesn't fall back to a position whose request another tab already holds", async () => {
    const [, create, get] = await openAll(
      fileOf(["GET", "List", "https://x/books"], ["POST", "Create", "https://x/books"], ["GET", "Get", "https://x/books/1"]),
    );

    // Create was removed, so Get moved up into its position; then Get was renamed.
    readHttpFile.mockResolvedValueOnce(fileOf(["GET", "List", "https://x/books"], ["GET", "Get", "https://x/books/{id}"]));
    await app.reload(PATH);

    expect(app.requestFor(get)?.url).toBe("https://x/books/{id}");
    expect(app.isOrphaned(create)).toBe(true);
  });

  it("keeps an unmatched tab open as an Orphaned tab with its edits and last response", async () => {
    const [list, remove] = await openAll(fileOf(["GET", "List", "https://x/books"], ["DELETE", "Remove", "https://x/books/1"]));
    app.requestFor(remove)!.headers.items.push({ enabled: true, name: "X-Reason", value: "cleanup" });
    const response = { status: 204, statusText: "No Content" } as HttpResponse;
    app.runs[remove.id] = { runId: "r1", loading: false, startedAt: 0, response };

    // Another editor removed the request; the user picks "Reload from disk".
    readHttpFile.mockResolvedValueOnce(fileOf(["GET", "List", "https://x/books"]));
    await app.reload(PATH);

    expect(app.tabs.map((t) => t.id)).toEqual([list.id, remove.id]);
    expect(app.isOrphaned(remove)).toBe(true);
    expect(app.isOrphaned(list)).toBe(false);
    expect(app.requestFor(remove)?.headers.items).toEqual([{ enabled: true, name: "X-Reason", value: "cleanup" }]);
    expect(app.runs[remove.id].response).toEqual(response);
    expect(app.docs[PATH].file.requests.map((r) => r.name)).toEqual(["List"]);
  });
});

describe("saving an Orphaned tab", () => {
  /** The backend writes the file and returns it re-parsed (without frontend keys). */
  const echoSave = () =>
    saveHttpFile.mockImplementation(async (_path: string, f: HttpFile) => ({
      ...f,
      requests: f.requests.map(({ _key, ...r }) => r),
    }));

  it("appends its request to the file and the tab becomes normal again", async () => {
    echoSave();
    const [, remove] = await openAll(fileOf(["GET", "List", "https://x/books"], ["DELETE", "Remove", "https://x/books/1"]));
    readHttpFile.mockResolvedValueOnce(fileOf(["GET", "Create", "https://x/books/new"], ["GET", "List", "https://x/books"]));
    await app.reload(PATH);

    app.activeTabId = remove.id;
    await app.saveActive();

    const written: HttpFile = saveHttpFile.mock.calls[0][1];
    expect(written.requests.map((r) => `${r.method} ${r.name}`)).toEqual(["GET Create", "GET List", "DELETE Remove"]);
    expect(app.isOrphaned(remove)).toBe(false);
    expect(app.requestFor(remove)?.name).toBe("Remove");
    expect(app.isDocDirty(PATH)).toBe(false);
  });

  it("counts its edits as unsaved changes, so Save all writes them back", async () => {
    echoSave();
    const [, remove] = await openAll(fileOf(["GET", "List", "https://x/books"], ["DELETE", "Remove", "https://x/books/1"]));
    app.requestFor(remove)!.url = "https://x/books/2";
    readHttpFile.mockResolvedValueOnce(fileOf(["GET", "List", "https://x/books"]));
    await app.reload(PATH);

    expect(app.isRequestDirty(PATH, remove.key)).toBe(true);
    expect(app.dirtyDocs()).toEqual([PATH]);

    await app.saveAll();

    const written: HttpFile = saveHttpFile.mock.calls[0][1];
    expect(written.requests.map((r) => r.url)).toEqual(["https://x/books", "https://x/books/2"]);
    expect(app.isOrphaned(remove)).toBe(false);
    expect(app.dirtyDocs()).toEqual([]);
  });

  it("leaves an unedited Orphaned tab out when the file is saved from another tab", async () => {
    echoSave();
    const [list, remove] = await openAll(fileOf(["GET", "List", "https://x/books"], ["DELETE", "Remove", "https://x/books/1"]));
    readHttpFile.mockResolvedValueOnce(fileOf(["GET", "List", "https://x/books"]));
    await app.reload(PATH);
    expect(app.isRequestDirty(PATH, remove.key)).toBe(false);

    app.requestFor(list)!.url = "https://x/books?page=2";
    app.activeTabId = list.id;
    await app.saveActive();

    const written: HttpFile = saveHttpFile.mock.calls[0][1];
    expect(written.requests.map((r) => r.name)).toEqual(["List"]);
    expect(app.isOrphaned(remove)).toBe(true);
    expect(app.requestFor(remove)?.name).toBe("Remove");
  });
});

describe("Orphaned tabs of a deleted file", () => {
  it("stay open, and saving recreates the file with all its requests", async () => {
    saveHttpFile.mockImplementation(async (_path: string, f: HttpFile) => f);
    const [list, remove] = await openAll(fileOf(["GET", "List", "https://x/books"], ["DELETE", "Remove", "https://x/books/1"]));
    readHttpFile.mockRejectedValueOnce("not found");
    await app.reload(PATH);

    expect(app.tabs).toHaveLength(2);
    expect([list, remove].map((t) => app.isOrphaned(t))).toEqual([true, true]);

    app.activeTabId = list.id;
    await app.saveActive();

    expect(saveHttpFile.mock.calls[0][1].requests.map((r: { name: string }) => r.name)).toEqual(["List", "Remove"]);
    expect([list, remove].map((t) => app.isOrphaned(t))).toEqual([false, false]);
  });
});

describe("closing an Orphaned tab", () => {
  it("drops its request when the user discards its edits", async () => {
    const [, remove] = await openAll(fileOf(["GET", "List", "https://x/books"], ["DELETE", "Remove", "https://x/books/1"]));
    app.requestFor(remove)!.url = "https://x/books/2";
    readHttpFile.mockResolvedValueOnce(fileOf(["GET", "List", "https://x/books"]));
    await app.reload(PATH);

    const closing = app.closeTab(remove.id);
    expect(app.dialog?.title).toBe('Save changes to "Remove"?');
    app.closeDialog("discard");
    await closing;

    expect(app.tabs).toHaveLength(1);
    expect(app.dirtyDocs()).toEqual([]);
    expect(saveHttpFile).not.toHaveBeenCalled();
  });
});

describe("Preview tabs (#248)", () => {
  beforeEach(() => {
    // Forget the tabs earlier tests closed, so the reopen list holds only this test's.
    while (canRun("reopen-tab")) runCommand("reopen-tab");
    app.tabs = [];
    app.activeTabId = null;
  });

  const books = () => fileOf(["GET", "List", "https://x/books"], ["DELETE", "Remove", "https://x/books/1"]);
  const names = () => app.tabs.map((t) => app.requestFor(t)?.name);

  it("a Preview tab whose request vanishes on reload closes instead of becoming an Orphaned tab", async () => {
    readHttpFile.mockResolvedValueOnce(books());
    await app.openRequest(PATH, { index: 0 });
    await app.openRequest(PATH, { index: 1 }, { preview: true });
    const remove = app.tabs[1];
    app.runs[remove.id] = { runId: "r1", loading: false, startedAt: 0, response: { status: 204 } as HttpResponse };

    // Another editor removed the request.
    readHttpFile.mockResolvedValueOnce(fileOf(["GET", "List", "https://x/books"]));
    await app.reload(PATH);

    expect(names()).toEqual(["List"]);
    expect(app.activeTabId).toBe(app.tabs[0].id);
    expect(app.docs[PATH].orphans).toEqual([]);
    expect(app.runs[remove.id]).toBeUndefined();
    expect(canRun("reopen-tab")).toBe(false);
    expect(app.toasts).toEqual([]);
  });

  it("a Preview tab whose file is deleted closes; kept tabs of it stay as Orphaned tabs", async () => {
    readHttpFile.mockResolvedValueOnce(books());
    await app.openRequest(PATH, { index: 0 });
    await app.openRequest(PATH, { index: 1 }, { preview: true });
    const list = app.tabs[0];

    pathExists.mockResolvedValueOnce(false);
    await app.onExternalChange([PATH]);

    expect(app.tabs).toEqual([list]);
    expect(app.isOrphaned(list)).toBe(true);
    expect(canRun("reopen-tab")).toBe(false);
    expect(app.toasts).toEqual([]);
  });

  it("a Preview tab whose file can't be read on reload closes too", async () => {
    readHttpFile.mockResolvedValueOnce(books());
    await app.openRequest(PATH, { index: 0 }, { preview: true });

    readHttpFile.mockRejectedValueOnce("not found");
    await app.reload(PATH);

    expect(app.tabs).toEqual([]);
    expect(canRun("reopen-tab")).toBe(false);
  });

  it("a kept tab whose request vanishes still becomes an Orphaned tab", async () => {
    readHttpFile.mockResolvedValueOnce(books());
    await app.openRequest(PATH, { index: 0 }, { preview: true });
    await app.openRequest(PATH, { index: 1 });
    const remove = app.tabs[1];

    readHttpFile.mockResolvedValueOnce(fileOf(["GET", "List", "https://x/books"]));
    await app.reload(PATH);

    expect(names()).toEqual(["List", "Remove"]);
    expect(app.isOrphaned(remove)).toBe(true);
    expect(app.tabs[0].preview).toBe(true);
  });

  // A revert only ever comes from closing the reverted request's own tab ("Don't save"),
  // so it never changes the request another tab, the Preview tab, shows.
  it("Don't save on closing another tab of the file leaves the Preview tab a Preview tab", async () => {
    readHttpFile.mockResolvedValueOnce(books());
    await app.openRequest(PATH, { index: 0 });
    await app.openRequest(PATH, { index: 1 }, { preview: true });
    const [list, remove] = app.tabs;
    app.requestFor(list)!.url += "?edited";

    const closing = app.closeTab(list.id);
    await answer("discard");
    await closing;
    app.noteTabEdits(remove.id);

    expect(app.tabs).toEqual([remove]);
    expect(remove.preview).toBe(true);
    expect(app.dirtyDocs()).toEqual([]);
  });
});

describe("restoring a workspace's Layout", () => {
  const WS = "/ws";
  const placed = (path: string, name: string, position: number) => ({ path, name, method: "GET", url: `https://x/${name}`, position, section: "params", responseView: { tab: "body", mode: "pretty", wrap: false } });
  /** A promise and what settles it. */
  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((r) => (resolve = r));
    return { promise, resolve };
  }
  const restoring = () => app.tabs.map((t) => [t.restoring?.name ?? null, !!t.restoring]);

  beforeEach(() => {
    openWorkspace.mockResolvedValue({ root: WS, tree: { name: "ws", path: WS, kind: "dir", children: [] }, gitignoreUpdated: false });
    getSettings.mockResolvedValue({ environments: {} });
    loadEnvironments.mockResolvedValue({ shared: [], environments: [], privateFileIgnored: true });
    api.saveLayout.mockResolvedValue(undefined);
  });

  it("makes each tab ready once its own file is read, and notes the dropped ones once all are", async () => {
    api.loadLayout.mockResolvedValue({ tabs: [placed("a.http", "List", 0), placed("b.http", "Gone", 3)], active: 0, expanded: [] });
    const slow = deferred<HttpFile>();
    readHttpFile.mockImplementation(async (path: string) => (path === `${WS}/a.http` ? fileOf(["GET", "List", "https://x/List"]) : slow.promise));

    await app.openWorkspace(WS);

    await vi.waitFor(() => expect(restoring()).toEqual([[null, false], ["Gone", true]]));
    expect(app.toasts).toEqual([]);
    slow.resolve(fileOf(["GET", "Other", "https://x/Other"]));
    await vi.waitFor(() => expect(app.toasts.map((t) => t.message)).toEqual(["1 tab wasn't restored: its request no longer exists."]));
    expect(restoring()).toEqual([[null, false]]);
  });

  it("brings back a file view, and saves it with the Layout", async () => {
    api.loadLayout.mockResolvedValue({ tabs: [placed("a.http", "List", 0), { kind: "file", path: "a.http" }, { kind: "file", path: "gone.http" }], active: 1, expanded: [] });
    readHttpFile.mockImplementation(async (path: string) => {
      if (path !== `${WS}/a.http`) throw new Error("No such file");
      return fileOf(["GET", "List", "https://x/List"]);
    });

    await app.openWorkspace(WS);

    // A file view whose file is gone is dropped.
    await vi.waitFor(() => expect(app.tabs.map((t) => [t.kind, t.path])).toEqual([["request", `${WS}/a.http`], ["file", `${WS}/a.http`]]));
    expect(app.activeTab?.kind).toBe("file");
    app.activeTabId = app.tabs[0].id;
    // What the app's effect does on each change.
    await vi.waitFor(async () => {
      app.layout.track();
      await app.layout.flush();
      expect(api.saveLayout).toHaveBeenCalled();
    });
    const [, saved] = api.saveLayout.mock.lastCall!;
    expect(saved).toMatchObject({ active: 0, tabs: [{ path: "a.http", name: "List" }, { kind: "file", path: "a.http" }] });
  });

  it("re-attaches a tab whose file was opened while the Layout was loading", async () => {
    const layout = deferred<unknown>();
    api.loadLayout.mockReturnValue(layout.promise);
    readHttpFile.mockImplementation(async () => fileOf(["GET", "List", "https://x/List"]));

    const opening = app.openWorkspace(WS);
    await vi.waitFor(() => expect(api.loadLayout).toHaveBeenCalled());
    const loading = app.loadDoc(`${WS}/a.http`);
    layout.resolve({ tabs: [placed("a.http", "List", 0)], active: 0, expanded: [] });
    await opening;
    await loading;

    await vi.waitFor(() => expect(restoring()).toEqual([[null, false]]));
    expect(app.requestFor(app.tabs[0])?.name).toBe("List");
    expect(app.toasts).toEqual([]);
  });
});

describe("Preview tabs (#249)", () => {
  // The Layout keeps which tab is the Preview tab, alongside "restoring a workspace's Layout".
  const WS = "/ws";
  const placed = (path: string, name: string, position: number, more: object = {}) => ({ path, name, method: "GET", url: `https://x/${name}`, position, section: "params", responseView: { tab: "body", mode: "pretty", wrap: false }, ...more });
  const books = () => fileOf(["GET", "List", "https://x/List"], ["GET", "Create", "https://x/Create"], ["GET", "Get", "https://x/Get"]);
  const shown = () => app.tabs.map((t) => [t.kind === "file" ? `file ${basename(t.path)}` : app.requestFor(t)?.name, !!t.preview]);
  const ready = () => vi.waitFor(() => expect(app.tabs.some((t) => t.restoring)).toBe(false));

  beforeEach(() => {
    openWorkspace.mockResolvedValue({ root: WS, tree: { name: "ws", path: WS, kind: "dir", children: [] }, gitignoreUpdated: false });
    getSettings.mockResolvedValue({ environments: {} });
    loadEnvironments.mockResolvedValue({ shared: [], environments: [], privateFileIgnored: true });
    api.saveLayout.mockResolvedValue(undefined);
    readHttpFile.mockImplementation(async () => books());
  });

  it("reopening the workspace brings back its Preview tab as the Preview tab, and every other tab kept", async () => {
    api.loadLayout.mockResolvedValue({ tabs: [placed("a.http", "List", 0), placed("a.http", "Create", 1, { preview: true }), placed("a.http", "Get", 2)], active: 0, expanded: [] });

    await app.openWorkspace(WS);
    await ready();

    expect(shown()).toEqual([["List", false], ["Create", true], ["Get", false]]);
  });

  it("the restored Preview tab stays one when its editor first shows its request, and the next navigation replaces it", async () => {
    api.loadLayout.mockResolvedValue({ tabs: [placed("a.http", "List", 0), placed("a.http", "Create", 1, { preview: true })], active: 1, expanded: [] });

    await app.openWorkspace(WS);
    await ready();
    // What the restored tab's editor does when it first shows.
    app.noteTabEdits(app.tabs[1].id);
    expect(shown()).toEqual([["List", false], ["Create", true]]);

    await app.openRequest(`${WS}/a.http`, { index: 2 }, { preview: true });
    expect(shown()).toEqual([["List", false], ["Get", true]]);
  });

  /** The Layout the app saves once its changes settle (what its effect does on each change). */
  async function savedLayout() {
    api.saveLayout.mockClear();
    await vi.waitFor(async () => {
      app.layout.track();
      await app.layout.flush();
      expect(api.saveLayout).toHaveBeenCalled();
    });
    return api.saveLayout.mock.lastCall![1];
  }

  it("the saved Layout marks the Preview tab, and no longer once it's kept", async () => {
    api.loadLayout.mockResolvedValue({ tabs: [placed("a.http", "List", 0)], active: 0, expanded: [] });
    await app.openWorkspace(WS);
    await ready();
    await savedLayout();

    await app.openRequest(`${WS}/a.http`, { index: 1 }, { preview: true });
    let saved = await savedLayout();
    expect(saved.tabs.map((t: { name: string; preview?: boolean }) => [t.name, t.preview])).toEqual([["List", undefined], ["Create", true]]);

    app.keepTab(app.tabs[1].id);
    saved = await savedLayout();
    expect(saved.tabs.map((t: { name: string; preview?: boolean }) => [t.name, t.preview])).toEqual([["List", undefined], ["Create", undefined]]);
  });

  it("a file view that's the Preview tab comes back as it, and is saved as it", async () => {
    api.loadLayout.mockResolvedValue({ tabs: [placed("a.http", "List", 0), { kind: "file", path: "a.http", preview: true }], active: 0, expanded: [] });

    await app.openWorkspace(WS);
    await ready();

    expect(shown()).toEqual([["List", false], ["file a.http", true]]);
    expect((await savedLayout()).tabs).toEqual([expect.not.objectContaining({ preview: true }), { kind: "file", path: "a.http", preview: true }]);
  });

  it("of several tabs a damaged Layout marks as the Preview tab, only the first comes back as it", async () => {
    api.loadLayout.mockResolvedValue({ tabs: [placed("a.http", "List", 0), placed("a.http", "Create", 1, { preview: true }), { kind: "file", path: "a.http", preview: true }, placed("a.http", "Get", 2, { preview: true })], active: 0, expanded: [] });

    await app.openWorkspace(WS);
    await ready();

    expect(shown()).toEqual([["List", false], ["Create", true], ["file a.http", false], ["Get", false]]);
  });

  it("a Layout saved before Preview tabs brings every tab back kept", async () => {
    api.loadLayout.mockResolvedValue({ tabs: [placed("a.http", "List", 0), { kind: "file", path: "a.http" }, placed("a.http", "Get", 2, { preview: "yes" })], active: 2, expanded: [] });

    await app.openWorkspace(WS);
    await ready();

    expect(shown()).toEqual([["List", false], ["file a.http", false], ["Get", false]]);
  });

  it("a restored Preview tab whose request is gone is dropped like any other such tab", async () => {
    api.loadLayout.mockResolvedValue({ tabs: [placed("a.http", "List", 0), placed("a.http", "Gone", 3, { preview: true })], active: 1, expanded: [] });

    await app.openWorkspace(WS);
    await ready();

    expect(shown()).toEqual([["List", false]]);
    await vi.waitFor(() => expect(app.toasts.map((t) => t.message)).toEqual(["1 tab wasn't restored: its request no longer exists."]));
    // With no Preview tab left, the next navigation opens one beside the active tab.
    await app.openRequest(`${WS}/a.http`, { index: 1 }, { preview: true });
    expect(shown()).toEqual([["List", false], ["Create", true]]);
  });
});

describe("a tab's request section and response view", () => {
  it("start on Params, and on the Body tab in Pretty without wrap", async () => {
    const [tab] = await openAll(fileOf(["GET", "List", "https://x/books"]));

    expect(tab.section).toBe("params");
    expect(tab.responseView).toEqual({ tab: "body", mode: "pretty", wrap: false });
  });

  it("are forgotten when the tab closes, so reopening its request starts afresh", async () => {
    const f = fileOf(["GET", "List", "https://x/books"]);
    const [tab] = await openAll(f);
    tab.section = "auth";
    tab.responseView = { tab: "headers", mode: "raw", wrap: true };
    await app.closeTab(tab.id);

    await app.openRequest(PATH, { index: 0 });

    expect((app.tabs[0] as RequestTab).section).toBe("params");
    expect((app.tabs[0] as RequestTab).responseView).toEqual({ tab: "body", mode: "pretty", wrap: false });
  });
});

describe("Reopen Closed Tab", () => {
  beforeEach(() => {
    // Forget the tabs earlier tests closed: what's left of them reopens, then goes.
    while (canRun("reopen-tab")) runCommand("reopen-tab");
    app.tabs = [];
    app.activeTabId = null;
  });

  const names = () => app.tabs.map((t) => app.requestFor(t)!.name);

  it("remembers the last 20 closed tabs", async () => {
    const all = Array.from({ length: 21 }, (_, i) => `R${i + 1}`);
    const tabs = await openAll(file(...all));
    for (const tab of tabs) await app.closeTab(tab.id);

    for (let i = 0; i < 20; i++) expect(runCommand("reopen-tab")).toBe(true);

    expect(names()).toEqual(all.slice(1));
    expect(canRun("reopen-tab")).toBe(false);
  });

  it("reopens a tab whose file was renamed in the app after it closed", async () => {
    const [tab] = await openAll(file("List"));
    await app.closeTab(tab.id);
    await app.movePath(PATH, "/ws/api/library.http");

    runCommand("reopen-tab");

    expect(app.activeTab).toMatchObject({ path: "/ws/api/library.http", key: tab.key });
    expect(names()).toEqual(["List"]);
  });

  it("skips a tab whose request another editor removed from the file", async () => {
    const [list, create] = await openAll(fileOf(["GET", "List", "https://x/books"], ["POST", "Create", "https://x/books"]));
    await app.closeTab(list.id);
    await app.closeTab(create.id);
    readHttpFile.mockResolvedValueOnce(fileOf(["GET", "List", "https://x/books"]));
    await app.reload(PATH);

    runCommand("reopen-tab");

    expect(names()).toEqual(["List"]);
    expect(canRun("reopen-tab")).toBe(false);
  });
});

describe("cancelling a request", () => {
  it("shows a neutral Cancelled state and keeps the previous response", async () => {
    const [tab] = await openAll(fileOf(["GET", "List", "https://x/books"]));
    const previous = { id: "r1", status: 200, statusText: "OK" } as HttpResponse;
    api.sendRequest.mockResolvedValueOnce(previous);
    await app.send(tab.id);

    // The backend rejects the pending send once it's cancelled.
    let reject!: (e: unknown) => void;
    api.sendRequest.mockReturnValueOnce(new Promise((_, r) => (reject = r)));
    api.cancelRequest.mockImplementationOnce(async () => reject("Request cancelled"));
    const sending = app.send(tab.id);
    await app.cancel(tab.id);
    await sending;

    expect(app.runs[tab.id]).toMatchObject({ loading: false, cancelled: true, response: previous });
    expect(app.runs[tab.id].error).toBeUndefined();
  });
});

describe("comparing History entries", () => {
  const released = () => api.releaseResponse.mock.calls.map(([id]) => id);
  const summary = (id: number, time: string) => ({ id, time }) as HistorySummary;
  const opening = (id: string) => ({ response: { id, status: 200 }, sendError: null, cancelled: false }) as unknown as HistoryEntry;

  it("puts the older of two entries on the left, and closing releases both entries but not the tab's response", async () => {
    const [tab] = await openAll(fileOf(["GET", "List", "https://x/books"]));
    api.sendRequest.mockResolvedValueOnce({ id: "r1", status: 200 } as HttpResponse);
    await app.send(tab.id);
    api.openHistoryEntry.mockImplementation(async (id: number) => opening(`h${id}`));

    await app.history.compare(summary(2, "2026-11-16T10:00:02Z"), { entry: summary(1, "2026-11-16T10:00:01Z") });
    expect(app.history.comparison?.a.response?.id).toBe("h1");
    expect(app.history.comparison?.b.response?.id).toBe("h2");

    app.history.closeComparison();
    expect(app.history.comparison).toBeNull();
    expect(released().sort()).toEqual(["h1", "h2"]);
  });

  it("an entry compared with the current response leaves that response with its tab", async () => {
    const [tab] = await openAll(fileOf(["GET", "List", "https://x/books"]));
    api.sendRequest.mockResolvedValueOnce({ id: "r1", status: 200 } as HttpResponse);
    await app.send(tab.id);
    api.openHistoryEntry.mockResolvedValueOnce(opening("h1"));

    await app.history.compare(summary(1, "2026-11-16T10:00:01Z"), { response: app.runs[tab.id].response! });
    expect(app.history.comparison?.b.label).toBe("current response");
    app.history.closeComparison();

    expect(released()).toEqual(["h1"]);
    expect(app.runs[tab.id].response?.id).toBe("r1");
  });

  it("when one entry can't be opened, the other is released and the reason shown", async () => {
    api.openHistoryEntry.mockResolvedValueOnce(opening("h1")).mockRejectedValueOnce("This History entry no longer exists");

    await app.history.compare(summary(1, "2026-11-16T10:00:01Z"), { entry: summary(2, "2026-11-16T10:00:02Z") });

    expect(app.history.comparison).toBeNull();
    expect(released()).toEqual(["h1"]);
    expect(app.toasts.map((t) => t.message)).toContain("This History entry no longer exists");
  });

  it("entries that open after the Compare view closed are released", async () => {
    let resolve!: (e: HistoryEntry) => void;
    api.openHistoryEntry.mockReturnValueOnce(new Promise((r) => (resolve = r)));
    const comparing = app.history.compare(summary(1, "2026-11-16T10:00:01Z"), { response: { id: "r9" } as HttpResponse });
    app.history.closeComparison();

    resolve(opening("late"));
    await comparing;
    expect(app.history.comparison).toBeNull();
    expect(released()).toEqual(["late"]);
  });
});

describe("deleting History", () => {
  const released = () => api.releaseResponse.mock.calls.map(([id]) => id);
  const summary = (id: number) => ({ id, time: "2026-11-16T10:00:00Z", method: "GET", url: `https://x/${id}` }) as HistorySummary;
  const opening = (id: string) => ({ response: { id, status: 200 }, sendError: null, cancelled: false, source: "", bodyKept: "whole" }) as unknown as HistoryEntry;
  /** Answers the confirmation `doing` asks with `button`. */
  async function confirming(doing: Promise<void>, button: string) {
    await vi.waitFor(() => expect(app.dialog).not.toBeNull());
    const title = app.dialog!.title;
    app.closeDialog(button);
    await doing;
    return title;
  }
  beforeEach(() => {
    api.openHistoryEntry.mockImplementation(async (id: number) => opening(`h${id}`));
    api.deleteHistoryEntry.mockResolvedValue(undefined);
    api.clearWorkspaceHistory.mockResolvedValue(undefined);
  });
  afterEach(() => app.history.reset());

  it("deletes an entry once confirmed, closing it where it's open and releasing its response", async () => {
    const [tab] = await openAll(fileOf(["GET", "List", "https://x/books"]));
    await app.history.open({ tab: tab.id }, summary(1));
    await app.history.open(WORKSPACE_HISTORY, summary(2));

    expect(await confirming(app.history.delete(summary(1)), "delete")).toBe("Delete this History entry?");

    expect(api.deleteHistoryEntry).toHaveBeenCalledWith(1);
    expect(app.history.openedIn({ tab: tab.id })).toBeUndefined();
    expect(app.history.openedIn(WORKSPACE_HISTORY)?.entry.id).toBe(2);
    expect(released()).toEqual(["h1"]);
  });

  it("keeps the entry when the confirmation is cancelled", async () => {
    await app.history.open(WORKSPACE_HISTORY, summary(1));
    await confirming(app.history.delete(summary(1)), "cancel");
    expect(api.deleteHistoryEntry).not.toHaveBeenCalled();
    expect(app.history.openedIn(WORKSPACE_HISTORY)?.entry.id).toBe(1);
  });

  it("clears the workspace's History once confirmed, closing every opened entry and the comparison", async () => {
    const [tab] = await openAll(fileOf(["GET", "List", "https://x/books"]));
    await app.history.open({ tab: tab.id }, summary(1));
    await app.history.open(WORKSPACE_HISTORY, summary(2));
    await app.history.compare(summary(3), { entry: summary(4) });
    const revision = app.history.revision;

    expect(await confirming(app.history.clearWorkspace(), "clear")).toBe("Clear workspace history?");

    expect(api.clearWorkspaceHistory).toHaveBeenCalled();
    expect([app.history.openedIn({ tab: tab.id }), app.history.openedIn(WORKSPACE_HISTORY), app.history.comparison]).toEqual([undefined, undefined, null]);
    expect(released().sort()).toEqual(["h1", "h2", "h3", "h4"]);
    expect(app.history.revision).toBeGreaterThan(revision);
  });

  it("an entry over the 10 MB cap opens marked with how much of its body was kept", async () => {
    const [tab] = await openAll(fileOf(["GET", "List", "https://x/books"]));
    api.openHistoryEntry.mockResolvedValueOnce({ ...opening("h1"), bodyKept: "truncated" });
    await app.history.open({ tab: tab.id }, summary(1));
    expect(app.runs[app.history.openedIn({ tab: tab.id })!.tab.id].bodyKept).toBe("truncated");
  });
});

describe("releasing responses", () => {
  const released = () => api.releaseResponse.mock.calls.map(([id]) => id);
  const response = (id: string) => ({ id, status: 200 }) as HttpResponse;

  it("releases the previous response when a send fails, since the tab no longer shows it", async () => {
    const [tab] = await openAll(fileOf(["GET", "List", "https://x/books"]));
    api.sendRequest.mockResolvedValueOnce(response("r1"));
    await app.send(tab.id);
    api.sendRequest.mockRejectedValueOnce({ kind: "connection", message: "refused", details: null });
    await app.send(tab.id);

    expect(app.runs[tab.id].response).toBeUndefined();
    expect(released()).toEqual(["r1"]);
  });

  it("releases a response that arrives after its tab closed", async () => {
    const [tab] = await openAll(fileOf(["GET", "List", "https://x/books"]));
    let resolve!: (r: HttpResponse) => void;
    api.sendRequest.mockReturnValueOnce(new Promise((r) => (resolve = r)));
    const sending = app.send(tab.id);
    await app.closeTab(tab.id);

    resolve(response("late"));
    await sending;
    expect(released()).toEqual(["late"]);
  });

  it("releases every tab's response when another workspace opens", async () => {
    const [list, create] = await openAll(fileOf(["GET", "List", "https://x/books"], ["POST", "Create", "https://x/books"]));
    api.sendRequest.mockResolvedValueOnce(response("r1")).mockResolvedValueOnce(response("r2"));
    await app.send(list.id);
    await app.send(create.id);
    openWorkspace.mockResolvedValue({ root: "/other", tree: { name: "other", path: "/other", kind: "dir", children: [] }, gitignoreUpdated: false });
    getSettings.mockResolvedValue({ environments: {} });
    loadEnvironments.mockResolvedValue({ shared: [], environments: [], privateFileIgnored: true });

    await app.openWorkspace("/other");

    expect(released().sort()).toEqual(["r1", "r2"]);
  });
});

describe("download progress", () => {
  it("counts bytes received for the in-flight send and drops the count when it completes", async () => {
    const [tab] = await openAll(fileOf(["GET", "List", "https://x/books"]));
    let resolve!: (r: HttpResponse) => void;
    api.sendRequest.mockReturnValueOnce(new Promise((r) => (resolve = r)));
    const sending = app.send(tab.id);
    const runId = app.runs[tab.id].runId;

    app.onSendProgress(runId, 1200);
    expect(app.runs[tab.id].received).toBe(1200);
    app.onSendProgress("some-other-run", 99);
    expect(app.runs[tab.id].received).toBe(1200);

    resolve({ id: "r1", status: 200 } as HttpResponse);
    await sending;
    expect(app.runs[tab.id].received).toBeUndefined();
    app.onSendProgress(runId, 5000);
    expect(app.runs[tab.id].received).toBeUndefined();
  });
});

describe("saving settings", () => {
  const settings = () => ({ theme: "dark", recentWorkspaces: [], environments: {} }) as unknown as AppSettings;

  beforeEach(() => {
    vi.stubGlobal("document", { documentElement: { dataset: {} } });
    app.toasts = [];
    app.settings = settings();
    app.root = "/ws";
  });

  it("shows an error toast when a theme toggle can't be saved", async () => {
    api.saveSettings.mockRejectedValueOnce("disk full");
    await app.updateSettings({ theme: "light" });
    expect(app.toasts.map((t) => [t.kind, t.message])).toEqual([["error", "Could not save settings: disk full"]]);
  });

  it("saves one at a time, so rapid changes end with the latest settings saved", async () => {
    // The backend keeps whichever save finishes last, and the first one is slow
    // (arrow presses on a pane separator, a live setting changed meanwhile).
    let stored: AppSettings | null = null;
    let inFlight = 0;
    let most = 0;
    const delays = [20, 1, 1, 1];
    api.saveSettings.mockImplementation(async (s: AppSettings) => {
      most = Math.max(most, ++inFlight);
      stored = await later(delays.shift() ?? 1, s);
      inFlight--;
    });

    const saves = [201, 202, 203].map((sidebarWidth) => app.updateSettings({ sidebarWidth }));
    expect(await Promise.all(saves)).toEqual([true, true, true]);
    expect(stored!.sidebarWidth).toBe(203);
    expect(most).toBe(1);

    // Later changes still save.
    await app.updateSettings({ sidebarWidth: 250 });
    expect(stored!.sidebarWidth).toBe(250);
  });

  it("reports a failed save to every change it carried", async () => {
    api.saveSettings.mockImplementationOnce(() => later(10, undefined));
    api.saveSettings.mockRejectedValueOnce("disk full");
    const saves = [app.updateSettings({ sidebarWidth: 201 }), app.updateSettings({ sidebarWidth: 202 }), app.updateSettings({ sidebarWidth: 203 })];
    expect(await Promise.all(saves)).toEqual([true, false, false]);
  });

  it("shows an error toast when the selected environment can't be saved", async () => {
    api.saveSettings.mockRejectedValueOnce("disk full");
    await app.selectEnvironment("staging");
    expect(app.envName).toBe("staging");
    expect(app.toasts.map((t) => t.kind)).toEqual(["error"]);
  });
});

describe("Preview tabs (#250)", () => {
  const settings = (patch: Partial<AppSettings> = {}) => ({ theme: "dark", recentWorkspaces: [], environments: {}, ...patch }) as unknown as AppSettings;

  beforeEach(() => {
    vi.stubGlobal("document", { documentElement: { dataset: {} } });
    app.settings = settings();
  });

  it("the Preview tabs setting is on by default, including in settings saved before it existed, and is saved as an app setting", async () => {
    expect(app.previewTabs).toBe(true);

    await app.setPreviewTabs(false);
    expect(app.previewTabs).toBe(false);
    expect(api.saveSettings).toHaveBeenLastCalledWith(expect.objectContaining({ previewTabs: false }));

    await app.setPreviewTabs(true);
    expect(api.saveSettings).toHaveBeenLastCalledWith(expect.objectContaining({ previewTabs: true }));
  });

  const books = () => fileOf(["GET", "List", "https://x/books"], ["POST", "Create", "https://x/books"]);
  const shown = () => app.tabs.map((t) => [app.requestFor(t)?.name, !!t.preview]);
  /** Navigates to request `index` of PATH as the sidebar's single click, Enter or Open does. */
  const browse = (index: number) => app.openRequest(PATH, { index }, { preview: true });

  it("while it's off, every navigation opens a kept tab", async () => {
    app.settings = settings({ previewTabs: false });
    readHttpFile.mockResolvedValueOnce(books());

    await browse(0);
    await browse(1);
    expect(shown()).toEqual([["List", false], ["Create", false]]);
  });

  it("while it's off, a File view opened as a navigation is kept too", async () => {
    app.settings = settings({ previewTabs: false });
    readHttpFile.mockResolvedValueOnce(books());

    await browse(0);
    await app.openFileView(PATH, {}, { preview: true });
    expect(app.tabs.map((t) => [t.kind === "file" ? "file" : app.requestFor(t)?.name, !!t.preview])).toEqual([["List", false], ["file", false]]);
  });

  it("turning it off makes the open Preview tab kept; turning it back on affects only later navigations", async () => {
    readHttpFile.mockResolvedValueOnce(fileOf(["GET", "List", "https://x/books"], ["POST", "Create", "https://x/books"], ["GET", "Get", "https://x/books/1"]));
    await browse(0);
    expect(shown()).toEqual([["List", true]]);

    // As the Settings window's switch changes it.
    await app.updateSettings({ previewTabs: false });
    expect(shown()).toEqual([["List", false]]);

    await app.setPreviewTabs(true);
    expect(shown()).toEqual([["List", false]]);
    await browse(1);
    await browse(2);
    expect(shown()).toEqual([["List", false], ["Get", true]]);
  });

  it("while it's off, a workspace whose Layout was saved with a Preview tab reopens with every tab kept", async () => {
    const WS = "/ws";
    const placed = (name: string, position: number, more: object = {}) => ({ path: "a.http", name, method: "GET", url: `https://x/${name}`, position, section: "params", responseView: { tab: "body", mode: "pretty", wrap: false }, ...more });
    openWorkspace.mockResolvedValue({ root: WS, tree: { name: "ws", path: WS, kind: "dir", children: [] }, gitignoreUpdated: false });
    // Turned off earlier, in another workspace.
    app.settings = settings({ previewTabs: false });
    getSettings.mockResolvedValue(settings({ previewTabs: false }));
    loadEnvironments.mockResolvedValue({ shared: [], environments: [], privateFileIgnored: true });
    api.saveLayout.mockResolvedValue(undefined);
    readHttpFile.mockImplementation(async () => books());
    api.loadLayout.mockResolvedValue({ tabs: [placed("List", 0), placed("Create", 1, { preview: true })], active: 1, expanded: [] });

    await app.openWorkspace(WS);
    await vi.waitFor(() => expect(app.tabs.some((t) => t.restoring)).toBe(false));

    expect(shown()).toEqual([["List", false], ["Create", false]]);
  });
});

describe("the sidebar", () => {
  const loaded = (extra: Record<string, unknown>) =>
    ({ theme: "dark", recentWorkspaces: [], environments: {}, sidebarWidth: 340, ...extra }) as unknown as AppSettings;

  beforeEach(() => {
    vi.stubGlobal("document", { documentElement: { dataset: {} } });
    api.saveSettings.mockReset().mockResolvedValue(undefined);
    app.settings = loaded({});
    app.root = "/ws";
    return () => vi.unstubAllGlobals();
  });

  it.each([
    ["missing", {}, true],
    ["not a bool", { sidebarHidden: "yes" }, true],
    ["false", { sidebarHidden: false }, true],
    ["true", { sidebarHidden: true }, false],
  ])("loads shown or hidden from settings (%s)", async (_, extra, shown) => {
    api.getSettings.mockResolvedValue(loaded(extra));
    await app.init();
    expect(app.sidebarShown).toBe(shown);
    expect(app.settings?.sidebarWidth).toBe(340);
  });

  it("is hidden and shown again by Show Sidebar, keeping its width and saving the choice", async () => {
    expect(command("toggle-sidebar").checked?.()).toBe(true);
    expect(runCommand("toggle-sidebar")).toBe(true);
    expect(app.sidebarShown).toBe(false);
    expect(command("toggle-sidebar").checked?.()).toBe(false);
    await vi.waitFor(() => expect(api.saveSettings).toHaveBeenLastCalledWith(expect.objectContaining({ sidebarHidden: true, sidebarWidth: 340 })));

    runCommand("toggle-sidebar");
    expect(app.sidebarShown).toBe(true);
    expect(app.settings?.sidebarWidth).toBe(340);
    await vi.waitFor(() => expect(api.saveSettings).toHaveBeenLastCalledWith(expect.objectContaining({ sidebarHidden: false, sidebarWidth: 340 })));
  });

  it("isn't toggled while a modal is open", () => {
    const closed = trackModal();
    try {
      expect(runCommand("toggle-sidebar")).toBe(false);
    } finally {
      closed();
    }
    expect(app.sidebarShown).toBe(true);
  });

  it("is shown by Search Requests, which then focuses its search box", () => {
    app.settings!.sidebarHidden = true;
    app.searchFocusWanted = false;
    runCommand("search");
    expect(app.sidebarShown).toBe(true);
    expect(app.searchFocusWanted).toBe(true);
  });

  it("is shown by Find usages, which lists its results there", async () => {
    app.settings!.sidebarHidden = true;
    findUsages.mockResolvedValue([]);
    await app.findUsages("host");
    expect(app.sidebarShown).toBe(true);
    expect(app.usages).toEqual({ name: "host", usages: [] });
  });

  it("isn't saved again when shown while already shown", async () => {
    app.showSidebar();
    runCommand("search");
    expect(api.saveSettings).not.toHaveBeenCalled();
  });
});

describe("zoom", () => {
  const loaded = (extra: Record<string, unknown>) =>
    ({ theme: "dark", recentWorkspaces: [], environments: {}, ...extra }) as unknown as AppSettings;
  const saved = () => api.saveSettings.mock.lastCall?.[0]?.zoom;

  beforeEach(() => {
    vi.stubGlobal("document", { documentElement: { dataset: {} } });
    api.saveSettings.mockReset().mockResolvedValue(undefined);
    webview.setZoom.mockClear();
    app.settings = loaded({});
    return () => vi.unstubAllGlobals();
  });

  it.each([
    ["missing", {}, 1],
    ["not a number", { zoom: "big" }, 1],
    ["out of range", { zoom: 3 }, 1],
    ["a level", { zoom: 1.25 }, 1.25],
    ["between two levels", { zoom: 1.05 }, 1.05],
  ])("loads the saved zoom and applies it to the webview (%s)", async (_, extra, zoom) => {
    api.getSettings.mockResolvedValue(loaded(extra));
    await app.init();
    expect(app.zoom).toBe(zoom);
    expect(webview.setZoom).toHaveBeenLastCalledWith(zoom);
  });

  it("steps up and down one level with Zoom In and Zoom Out, saving each", async () => {
    expect(runCommand("zoom-in")).toBe(true);
    expect(app.zoom).toBe(1.1);
    expect(webview.setZoom).toHaveBeenLastCalledWith(1.1);
    await vi.waitFor(() => expect(saved()).toBe(1.1));
    runCommand("zoom-in");
    expect(app.zoom).toBe(1.25);
    runCommand("zoom-out");
    runCommand("zoom-out");
    runCommand("zoom-out");
    expect(app.zoom).toBe(0.9);
    expect(webview.setZoom).toHaveBeenLastCalledWith(0.9);
    await vi.waitFor(() => expect(saved()).toBe(0.9));
  });

  it("goes back to 100% with Actual Size", async () => {
    app.settings!.zoom = 1.5;
    expect(runCommand("zoom-reset")).toBe(true);
    expect(app.zoom).toBe(1);
    expect(webview.setZoom).toHaveBeenLastCalledWith(1);
    await vi.waitFor(() => expect(saved()).toBe(1));
  });

  it("disables Zoom In at the top level, Zoom Out at the bottom and Actual Size at 100%", () => {
    expect([canRun("zoom-in"), canRun("zoom-out"), canRun("zoom-reset")]).toEqual([true, true, false]);
    app.settings!.zoom = 1.5;
    expect([canRun("zoom-in"), canRun("zoom-out"), canRun("zoom-reset")]).toEqual([false, true, true]);
    app.settings!.zoom = 0.5;
    expect([canRun("zoom-in"), canRun("zoom-out"), canRun("zoom-reset")]).toEqual([true, false, true]);
    expect(runCommand("zoom-out")).toBe(false);
    expect(app.zoom).toBe(0.5);
    expect(api.saveSettings).not.toHaveBeenCalled();
  });

  it("moves from a hand-edited zoom between two levels to the next level", () => {
    app.settings!.zoom = 1.05;
    runCommand("zoom-in");
    expect(app.zoom).toBe(1.1);
    app.settings!.zoom = 1.05;
    runCommand("zoom-out");
    expect(app.zoom).toBe(1);
  });

  it("doesn't zoom while a modal is open", () => {
    const closed = trackModal();
    try {
      expect(runCommand("zoom-in")).toBe(false);
    } finally {
      closed();
    }
    expect(app.zoom).toBe(1);
  });
});

describe("portability notes (Settings → Portability)", () => {
  const loaded = (extra: Record<string, unknown>) =>
    ({ theme: "dark", recentWorkspaces: [], environments: {}, ...extra }) as unknown as AppSettings;
  const req = newRequest();
  const marks: PortabilityMark[] = [{ line: 1, construct: "no-log", support: "jetbrains-only", label: "# @no-log", hover: "VS Code ignores it" }];
  /** The strip's portability entries and the source's markers, as the settings show them. */
  const shown = () => {
    const checks = requestChecks(req, makeVarProvider({ env: {}, fileVars: [], requestVars: [], envName: "dev" }), { portability: { marks, settings: app.portability } });
    return { strip: checks.filter((c) => c.kind === "portability").map((c) => [isNote(c), c.level]), gutter: portabilityLineMarks(marks, app.portability).map((m) => m.kind) };
  };

  beforeEach(() => {
    vi.stubGlobal("document", { documentElement: { dataset: {} } });
    api.saveSettings.mockReset().mockResolvedValue(undefined);
    return () => vi.unstubAllGlobals();
  });

  it.each([
    ["missing", {}, { vscode: false, rider: false }, "note"],
    ["not an object", { portabilityEditors: "yes", portabilityWarnings: "yes" }, { vscode: false, rider: false }, "note"],
    ["not bools", { portabilityEditors: { vscode: "on", rider: 1 }, portabilityWarnings: true }, { vscode: false, rider: false }, "warning"],
    ["one on", { portabilityEditors: { vscode: true }, portabilityWarnings: false }, { vscode: true, rider: false }, "note"],
    ["both on, as warnings", { portabilityEditors: { vscode: true, rider: true }, portabilityWarnings: true }, { vscode: true, rider: true }, "warning"],
  ])("show only for the editors turned on, as quiet notes unless warnings are on (%s)", async (_, extra, editors, level) => {
    api.getSettings.mockResolvedValue(loaded(extra));
    await app.init();
    expect(app.portability).toEqual({ editors, level });
  });

  it("show once an editor is turned on, become warnings when switched on, and keep the warnings while the editor is off, saving each", async () => {
    app.settings = loaded({});
    expect(shown()).toEqual({ strip: [], gutter: [] });

    await app.updateSettings({ portabilityEditors: { vscode: true, rider: false } });
    expect(shown()).toEqual({ strip: [[true, "note"]], gutter: ["jetbrains-only"] });
    expect(api.saveSettings).toHaveBeenLastCalledWith(expect.objectContaining({ portabilityEditors: { vscode: true, rider: false } }));

    await app.updateSettings({ portabilityWarnings: true });
    expect(shown()).toEqual({ strip: [[false, "warning"]], gutter: ["warning"] });
    expect(api.saveSettings).toHaveBeenLastCalledWith(expect.objectContaining({ portabilityWarnings: true }));

    await app.updateSettings({ portabilityEditors: { vscode: false, rider: false } });
    expect(shown()).toEqual({ strip: [], gutter: [] });
    expect(app.settings?.portabilityWarnings).toBe(true);

    await app.updateSettings({ portabilityEditors: { vscode: true, rider: false } });
    expect(shown()).toEqual({ strip: [[false, "warning"]], gutter: ["warning"] });
  });
});

describe("theme", () => {
  /** A stand-in for the OS appearance as `matchMedia("(prefers-color-scheme: dark)")` reports it. */
  function osAppearance(dark: boolean) {
    const listeners = new Set<(e: { matches: boolean }) => void>();
    const query = {
      matches: dark,
      addEventListener: (_: "change", f: (e: { matches: boolean }) => void) => listeners.add(f),
      removeEventListener: (_: "change", f: (e: { matches: boolean }) => void) => listeners.delete(f),
    };
    vi.stubGlobal("matchMedia", (q: string) => (q === "(prefers-color-scheme: dark)" ? query : { matches: false, addEventListener() {}, removeEventListener() {} }));
    return {
      set(next: boolean) {
        query.matches = next;
        for (const f of listeners) f({ matches: next });
      },
    };
  }
  const applied = () => (document.documentElement.dataset as { theme?: string }).theme;
  const start = async (theme: AppSettings["theme"] | undefined) => {
    api.getSettings.mockResolvedValue({ theme, recentWorkspaces: [], environments: {} } as unknown as AppSettings);
    await app.init();
  };

  beforeEach(() => {
    vi.stubGlobal("document", { documentElement: { dataset: {} } });
    api.setWindowTheme.mockClear();
    app.toasts = [];
    return () => vi.unstubAllGlobals();
  });

  it.each(["dark", "light"] as const)("keeps a saved %s theme whatever the OS appearance is", async (theme) => {
    osAppearance(theme === "light");
    await start(theme);
    expect(applied()).toBe(theme);
    expect(app.effectiveTheme).toBe(theme);
    expect(api.setWindowTheme).toHaveBeenLastCalledWith(theme);
  });

  it.each([
    [true, "dark"],
    [false, "light"],
  ])("resolves System through prefers-color-scheme (OS dark: %s)", async (dark, theme) => {
    osAppearance(dark);
    await start("system");
    expect(applied()).toBe(theme);
    expect(app.effectiveTheme).toBe(theme);
    // The native window follows the OS too, so its title bar and scrollbars agree.
    expect(api.setWindowTheme).toHaveBeenLastCalledWith("system");
  });

  it("switches live when the OS appearance changes while System is chosen", async () => {
    const os = osAppearance(false);
    await start("system");
    os.set(true);
    expect(applied()).toBe("dark");
    os.set(false);
    expect(applied()).toBe("light");
  });

  it("asks the shell nothing when the OS appearance changes while System is chosen", async () => {
    const os = osAppearance(false);
    await start("system");
    api.setWindowTheme.mockClear();
    os.set(true);
    os.set(false);
    // The window already follows the OS, so its theme hasn't changed.
    expect(api.setWindowTheme).not.toHaveBeenCalled();
  });

  it("ignores OS appearance changes while a fixed theme is chosen", async () => {
    const os = osAppearance(false);
    await start("light");
    os.set(true);
    expect(applied()).toBe("light");
  });

  it("applies a theme picked later at once, and the native window with it", async () => {
    osAppearance(true);
    await start("light");
    await app.updateSettings({ theme: "system" });
    expect(applied()).toBe("dark");
    expect(api.setWindowTheme).toHaveBeenLastCalledWith("system");
    await app.updateSettings({ theme: "light" });
    expect(applied()).toBe("light");
    expect(api.setWindowTheme).toHaveBeenLastCalledWith("light");
    await app.updateSettings({ theme: "dark" });
    expect(api.setWindowTheme).toHaveBeenLastCalledWith("dark");
    // Saving another setting leaves the window theme alone.
    api.setWindowTheme.mockClear();
    await app.updateSettings({ zoom: 1.1 });
    expect(api.setWindowTheme).not.toHaveBeenCalled();
  });

  it("follows the OS when the settings have no theme", async () => {
    osAppearance(false);
    await start(undefined);
    expect(applied()).toBe("light");
  });

  it("treats an unknown theme in a hand-edited settings file as System, as the start-up script does", async () => {
    osAppearance(false);
    await start("sepia" as AppSettings["theme"]);
    expect(app.themeChoice).toBe("system");
    expect(applied()).toBe("light");
    expect(app.effectiveTheme).toBe("light");
    expect(api.setWindowTheme).toHaveBeenLastCalledWith("system");
  });
});

describe("toasts", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    app.toasts = [];
    return () => vi.useRealTimers();
  });

  it("dismiss themselves after a while", () => {
    app.toast("error", "Save failed");
    vi.advanceTimersByTime(6000);
    expect(app.toasts).toHaveLength(1);
    vi.advanceTimersByTime(2000);
    expect(app.toasts).toHaveLength(0);
  });

  it("stay while held (hovered or text in them selected), then dismiss", () => {
    app.toast("error", "Save failed");
    app.holdToast(app.toasts[0].id, true);
    vi.advanceTimersByTime(60_000);
    expect(app.toasts.map((t) => t.message)).toEqual(["Save failed"]);

    app.holdToast(app.toasts[0].id, false);
    vi.advanceTimersByTime(2000);
    expect(app.toasts).toHaveLength(0);
  });
});

describe("startup", () => {
  const settings = (recentWorkspaces: string[]) =>
    ({ theme: "dark", recentWorkspaces, environments: {} }) as unknown as AppSettings;

  beforeEach(() => {
    vi.stubGlobal("document", { documentElement: { dataset: {} } });
    app.root = null;
    app.starting = true;
    api.loadEnvironments.mockResolvedValue({ shared: [], environments: [], privateFileIgnored: null });
  });

  it("is still starting (no Welcome screen) until the last workspace has reopened", async () => {
    api.getSettings.mockResolvedValue(settings(["/ws"]));
    api.pathExists.mockResolvedValue(true);
    let opened!: () => void;
    api.openWorkspace.mockReturnValueOnce(new Promise((r) => (opened = () => r({ root: "/ws", tree: { name: "ws", path: "/ws", kind: "dir" } }))));

    const starting = app.init();
    await vi.waitFor(() => expect(api.openWorkspace).toHaveBeenCalled());
    expect(app.starting).toBe(true);
    opened();
    await starting;

    expect(app.root).toBe("/ws");
    expect(app.starting).toBe(false);
  });

  it("removes recent workspaces whose folders are gone", async () => {
    api.getSettings.mockResolvedValue(settings(["/gone", "/ws", "/also-gone"]));
    api.pathExists.mockImplementation(async (p: string) => p === "/ws");

    await app.init();

    expect(api.saveSettings).toHaveBeenCalledTimes(1);
    expect(api.saveSettings.mock.calls[0][0].recentWorkspaces).toEqual(["/ws"]);
    expect(app.settings?.recentWorkspaces).toEqual(["/ws"]);
    expect(api.openWorkspace).not.toHaveBeenCalled(); // the last one is gone
    expect(app.starting).toBe(false);
  });

  describe("pane sizes left in localStorage by older versions", () => {
    let stored: Map<string, string>;
    beforeEach(() => {
      stored = new Map([
        ["sidebarWidth", "340"],
        ["splitRatio", "0.35"],
        ["unrelated", "kept"],
      ]);
      vi.stubGlobal("localStorage", {
        getItem: (k: string) => stored.get(k) ?? null,
        setItem: (k: string, v: string) => void stored.set(k, String(v)),
        removeItem: (k: string) => void stored.delete(k),
      });
      api.getSettings.mockResolvedValue({
        ...settings([]),
        sidebarWidth: 280,
        splitRatio: { horizontal: 0.5, vertical: 0.5 },
      });
      return () => vi.unstubAllGlobals();
    });

    it("are moved into settings once, then removed from localStorage", async () => {
      await app.init();

      expect(api.saveSettings).toHaveBeenCalledTimes(1);
      // The old single ratio applied to both layouts.
      expect(api.saveSettings.mock.calls[0][0]).toMatchObject({
        sidebarWidth: 340,
        splitRatio: { horizontal: 0.35, vertical: 0.35 },
      });
      expect([...stored.keys()]).toEqual(["unrelated"]);

      await app.init();
      expect(api.saveSettings).toHaveBeenCalledTimes(1);
    });

    it("ignores values that aren't usable sizes", async () => {
      stored.set("sidebarWidth", "wide");
      stored.delete("splitRatio");

      await app.init();

      expect(api.saveSettings).not.toHaveBeenCalled();
      expect(app.settings).toMatchObject({ sidebarWidth: 280, splitRatio: { horizontal: 0.5, vertical: 0.5 } });
      expect([...stored.keys()]).toEqual(["unrelated"]);
    });
  });
});

describe("watcher resilience", () => {
  beforeEach(() => {
    app.root = "/ws";
    app.tree = { name: "ws", path: "/ws", kind: "dir", children: [] };
  });

  it("keeps the open workspace and shows why when the new one can't be watched", async () => {
    openWorkspace.mockRejectedValueOnce("Could not watch /other for changes: too many open files");
    readHttpFile.mockResolvedValueOnce(file("List"));
    await app.openRequest(PATH, { index: 0 });

    await app.openWorkspace("/other");

    expect(app.root).toBe("/ws");
    expect(app.tabs).toHaveLength(1);
    expect(app.toasts.map((t) => [t.kind, t.message])).toEqual([["error", "Could not watch /other for changes: too many open files"]]);
  });

  it("says so when the workspace folder is deleted or moved, without a cryptic tree error", async () => {
    getTree.mockRejectedValue("No such file or directory (os error 2)");

    app.onWorkspaceMissing("/ws");
    await app.refreshTree();

    expect(app.toasts.map((t) => t.message)).toEqual(['The workspace folder "ws" was deleted or moved. Open it again from where it is now.']);
  });

  it("ignores a missing-folder report for a workspace that is no longer open", () => {
    app.onWorkspaceMissing("/old");
    expect(app.toasts).toEqual([]);
  });

  it("shows watcher errors", () => {
    app.onWatchError("inotify watch limit reached");
    expect(app.toasts.map((t) => [t.kind, t.message])).toEqual([
      ["error", "Watching the workspace for changes failed: inotify watch limit reached. Changes made outside HttpDesk may not show up."],
    ]);
  });
});

describe("opening a workspace", () => {
  const tree = { name: "ws", path: "/ws", kind: "dir" as const, children: [] };
  beforeEach(() => {
    app.toasts = [];
    getSettings.mockResolvedValue({ environments: {} });
    loadEnvironments.mockResolvedValue({ shared: [], environments: [], privateFileIgnored: true });
  });

  it("tells the user when it added the private env file to .gitignore", async () => {
    openWorkspace.mockResolvedValueOnce({ root: "/ws", tree, gitignoreUpdated: true });
    await app.openWorkspace("/ws");
    expect(app.toasts.map((t) => [t.kind, t.message])).toEqual([["info", "Added http-client.private.env.json to .gitignore"]]);
  });

  it("stays quiet when .gitignore was left alone", async () => {
    openWorkspace.mockResolvedValueOnce({ root: "/ws", tree, gitignoreUpdated: false });
    await app.openWorkspace("/ws");
    expect(app.toasts).toEqual([]);
  });
});

describe("window title", () => {
  const tree = { name: "my-api", path: "/dev/my-api", kind: "dir" as const, children: [] };
  const environments = [
    { name: "local", variables: [] },
    { name: "staging", variables: [] },
  ];
  beforeEach(() => {
    vi.stubGlobal("document", { documentElement: { dataset: {} } });
    app.toasts = [];
    getSettings.mockResolvedValue({ environments: { "/dev/my-api": "staging" } });
    loadEnvironments.mockResolvedValue({ shared: [], environments, privateFileIgnored: true });
    openWorkspace.mockResolvedValue({ root: "/dev/my-api", tree, gitignoreUpdated: false });
  });

  it("is just the app name with no workspace open", () => {
    app.root = null;
    expect(app.windowTitle).toBe("HttpDesk");
  });

  it("names the workspace and the active environment", async () => {
    await app.openWorkspace("/dev/my-api");
    expect(app.windowTitle).toBe("my-api — staging");
  });

  it("follows the environment as it changes, and drops it when none is selected", async () => {
    await app.openWorkspace("/dev/my-api");
    await app.selectEnvironment("local");
    expect(app.windowTitle).toBe("my-api — local");
    await app.selectEnvironment(null);
    expect(app.windowTitle).toBe("my-api");
  });

  it("names the file a file view shows", async () => {
    await app.openWorkspace("/dev/my-api");
    readHttpFile.mockResolvedValueOnce(file("List"));
    await app.openFileView("/dev/my-api/books.http");
    expect(app.windowTitle).toBe("books.http — my-api — staging");
  });
});

describe("switching workspace with unsaved files", () => {
  const other = { name: "other", path: "/other", kind: "dir" as const, children: [] };
  beforeEach(() => {
    openWorkspace.mockReset().mockResolvedValue({ root: "/other", tree: other, gitignoreUpdated: false });
    getSettings.mockResolvedValue({ environments: {} });
    loadEnvironments.mockResolvedValue({ shared: [], environments: [], privateFileIgnored: true });
  });

  async function openEdited() {
    const [list] = await openAll(fileOf(["GET", "List", "https://x/books"]));
    app.requestFor(list)!.url = "https://x/books?page=2";
  }

  it("offers Save all, Don't save and Cancel", async () => {
    await openEdited();
    const switching = app.openWorkspace("/other");
    await vi.waitFor(() => expect(app.dialog).not.toBeNull());
    expect(app.dialog!.title).toBe("Unsaved changes");
    expect(app.dialog!.buttons.map((b) => b.label)).toEqual(["Cancel", "Don't save", "Save all"]);
    app.closeDialog("cancel");
    await switching;
  });

  it("Save all saves the files, then switches", async () => {
    await openEdited();
    saveHttpFile.mockImplementation(async (_path: string, f: HttpFile) => structuredClone(f));

    const switching = app.openWorkspace("/other");
    await answer("save");
    await switching;

    expect(saveHttpFile).toHaveBeenCalledTimes(1);
    expect(saveHttpFile.mock.calls[0][1].requests[0].url).toBe("https://x/books?page=2");
    expect(saveHttpFile.mock.invocationCallOrder[0]).toBeLessThan(openWorkspace.mock.invocationCallOrder[0]);
    expect(app.root).toBe("/other");
    expect(app.tabs).toEqual([]);
  });

  it("stays in the current workspace when a save fails", async () => {
    await openEdited();
    saveHttpFile.mockRejectedValue("disk full");

    const switching = app.openWorkspace("/other");
    await answer("save");
    await switching;

    expect(openWorkspace).not.toHaveBeenCalled();
    expect(app.tabs).toHaveLength(1);
    expect(app.dirtyDocs()).toEqual([PATH]);
  });

  it("Don't save switches without saving; Cancel stays", async () => {
    await openEdited();
    const cancelled = app.openWorkspace("/other");
    await answer("cancel");
    await cancelled;
    expect(openWorkspace).not.toHaveBeenCalled();
    expect(app.dirtyDocs()).toEqual([PATH]);

    const discarded = app.openWorkspace("/other");
    await answer("discard");
    await discarded;
    expect(saveHttpFile).not.toHaveBeenCalled();
    expect(app.root).toBe("/other");
  });
});

describe("quitting or closing the window with unsaved files", () => {
  async function openEdited() {
    const [list] = await openAll(fileOf(["GET", "List", "https://x/books"]));
    app.requestFor(list)!.url = "https://x/books?page=2";
  }

  it("quits at once when nothing is unsaved", async () => {
    await openAll(fileOf(["GET", "List", "https://x/books"]));
    expect(await app.confirmQuit()).toBe(true);
    expect(app.dialog).toBeNull();
  });

  it("Cancel keeps the app open with the edits", async () => {
    await openEdited();
    const quitting = app.confirmQuit();
    expect(await answer("cancel")).toBe("Unsaved changes");
    expect(await quitting).toBe(false);
    expect(app.dirtyDocs()).toEqual([PATH]);
  });

  it("Save all saves, then quits; Don't save quits without saving", async () => {
    await openEdited();
    saveHttpFile.mockImplementation(async (_path: string, f: HttpFile) => structuredClone(f));
    const saving = app.confirmQuit();
    await answer("save");
    expect(await saving).toBe(true);
    expect(saveHttpFile).toHaveBeenCalledTimes(1);

    app.requestFor(app.tabs[0])!.url = "https://x/books?page=3";
    const discarding = app.confirmQuit();
    await answer("discard");
    expect(await discarding).toBe(true);
    expect(saveHttpFile).toHaveBeenCalledTimes(1);
  });

  it("a second quit request while the first is asking adds no second dialog", async () => {
    await openEdited();
    const first = app.confirmQuit();
    const second = app.confirmQuit(); // ⌘Q again, or the window's close button
    expect(await second).toBe(false);
    await answer("cancel");
    expect(await first).toBe(false);
    expect(app.dialog).toBeNull();

    const again = app.confirmQuit(); // asks again once the first was answered
    await answer("discard");
    expect(await again).toBe(true);
  });
});

describe("OpenAPI Overwrite", () => {
  const OTHER = "/ws/api/pets.http";

  it("names open files with unsaved edits among the files it would replace", async () => {
    const [list] = await openAll(fileOf(["GET", "List", "https://x/books"]));
    app.requestFor(list)!.url = "https://x/books?page=2";

    const asking = app.confirmOverwrite([PATH, OTHER]);
    await vi.waitFor(() => expect(app.dialog).not.toBeNull());
    expect(app.dialog!.title).toBe("Overwrite existing files?");
    expect(app.dialog!.message).toBe(
      "2 files already exist: books.http, pets.http. Overwriting replaces their contents. " +
        "books.http is open with unsaved edits, which will be lost.",
    );
    app.closeDialog("overwrite");
    expect(await asking).toBe(true);
  });

  it("doesn't mention open files without unsaved edits", async () => {
    await openAll(fileOf(["GET", "List", "https://x/books"]));
    const asking = app.confirmOverwrite([OTHER, PATH]);
    await vi.waitFor(() => expect(app.dialog).not.toBeNull());
    expect(app.dialog!.message).toBe("2 files already exist: pets.http, books.http. Overwriting replaces their contents.");
    app.closeDialog("cancel");
    expect(await asking).toBe(false);
  });

  it("Cancel leaves the open document and its edits alone", async () => {
    const [list] = await openAll(fileOf(["GET", "List", "https://x/books"]));
    app.requestFor(list)!.url = "https://x/books?page=2";

    const asking = app.confirmOverwrite([PATH]);
    expect(await answer("cancel")).toBe("Overwrite existing files?");
    expect(await asking).toBe(false);

    expect(app.requestFor(list)!.url).toBe("https://x/books?page=2");
    expect(readHttpFile).toHaveBeenCalledTimes(1);
  });

  it("only replaces the open document once the overwritten file is reloaded", async () => {
    const [list] = await openAll(fileOf(["GET", "List", "https://x/books"]));
    app.requestFor(list)!.url = "https://x/books?page=2";
    const asking = app.confirmOverwrite([PATH]);
    await answer("overwrite");
    expect(await asking).toBe(true);
    expect(app.dirtyDocs()).toEqual([PATH]); // confirming alone changes nothing

    readHttpFile.mockResolvedValueOnce(fileOf(["GET", "List", "https://x/generated"]));
    await app.reloadOpen([PATH]);

    expect(app.requestFor(list)!.url).toBe("https://x/generated");
    expect(app.dirtyDocs()).toEqual([]);
  });
});

describe("search", () => {
  it("finds a request that was added but not saved, by its name", async () => {
    const [list] = await openAll(fileOf(["GET", "List", "https://x/books"]));
    app.requestFor(list)!.url = "https://x/books?page=2"; // unsaved, so adding doesn't save
    await app.addRequest(PATH, { ...newRequest("Archive"), method: "POST", url: "https://x/archive" });
    expect(saveHttpFile).not.toHaveBeenCalled();
    searchRequests.mockResolvedValue([]); // the file on disk has no such request

    const hits = await app.searchRequests("archive");

    expect(hits).toEqual([{ path: PATH, index: 1, name: "Archive", method: "POST", url: "https://x/archive" }]);
  });

  it("opens the request that was clicked even after unsaved edits moved it from its disk position", async () => {
    const onDisk = fileOf(["GET", "List", "https://x/books"], ["GET", "Get", "https://x/books/1"]);
    searchRequests.mockResolvedValue([{ path: PATH, index: 1, name: "Get", method: "GET", url: "https://x/books/1" }]);
    const [hit] = await app.searchRequests("get"); // file not open yet: found on disk

    // Before clicking, the user opens the file and inserts a request above "Get" without saving.
    const [list] = await openAll(onDisk);
    app.requestFor(list)!.url = "https://x/books?page=2";
    await app.duplicateRequest(PATH, list.key);
    expect(app.docs[PATH].file.requests.map((r) => r.name)).toEqual(["List", "List copy", "Get"]);

    await app.openSearchHit(hit);

    expect(app.requestFor(app.activeTab)?.name).toBe("Get");
  });

  it("lists results in workspace file order whether or not a file is open", async () => {
    const OTHER = "/ws/zoo.http";
    app.tree = {
      name: "ws",
      path: "/ws",
      kind: "dir",
      children: [
        { name: "api", path: "/ws/api", kind: "dir", children: [{ name: "books.http", path: PATH, kind: "file" }] },
        { name: "zoo.http", path: OTHER, kind: "file" },
      ],
    };
    await openAll(fileOf(["GET", "List", "https://x/books"]));
    searchRequests.mockResolvedValue([
      { path: PATH, index: 0, name: "List", method: "GET", url: "https://x/books" },
      { path: OTHER, index: 0, name: "List animals", method: "GET", url: "https://x/zoo" },
    ]);

    const hits = await app.searchRequests("list");

    expect(hits.map((h) => h.path)).toEqual([PATH, OTHER]);
  });

  it("matches a result to its request by name + method + URL", async () => {
    const [, , post] = await openAll(
      fileOf(["GET", "Item", "https://x/items"], ["GET", "Item", "https://x/items/1"], ["POST", "Item", "https://x/items"]),
    );
    app.activeTabId = null;

    await app.openSearchHit({ path: PATH, index: 0, name: "Item", method: "POST", url: "https://x/items" });

    expect(app.activeTabId).toBe(post.id);
  });
});

describe("dialog queue", () => {
  it("shows one dialog at a time and resolves each with the user's own answer", async () => {
    const del = app.choose("Delete request", 'Delete "List"?', [
      { label: "Cancel", value: "cancel", role: "cancel" },
      { label: "Delete", value: "delete", role: "primary", danger: true },
    ]);
    const name = app.prompt("Rename request", "List");

    // The prompt waits until the confirm is answered.
    expect(app.dialog?.title).toBe("Delete request");
    app.closeDialog("delete");
    expect(app.dialog?.title).toBe("Rename request");
    expect(app.dialog?.input?.value).toBe("List");
    app.closeDialog("ok", "List books");

    expect(await del).toEqual({ button: "delete", value: "" });
    expect(await name).toBe("List books");
    expect(app.dialog).toBeNull();
  });
});

/** Waits for a dialog to be on screen, answers it, and returns its title. */
async function answer(button: string, value = ""): Promise<string> {
  await vi.waitFor(() => expect(app.dialog).not.toBeNull());
  const title = app.dialog!.title;
  app.closeDialog(button, value);
  return title;
}

describe("closing several tabs", () => {
  async function openEdited() {
    const tabs = await openAll(fileOf(["GET", "List", "https://x/books"], ["POST", "Create", "https://x/books"], ["GET", "Get", "https://x/books/1"]));
    for (const t of tabs) app.requestFor(t)!.url += "?edited";
    return tabs;
  }

  it("Close all asks about each unsaved tab in turn; Don't save on each closes them all", async () => {
    await openEdited();

    const closing = app.closeTabs(app.tabs.map((t) => t.id));
    const titles = [await answer("discard"), await answer("discard"), await answer("discard")];
    await closing;

    expect(titles).toEqual(['Save changes to "List"?', 'Save changes to "Create"?', 'Save changes to "Get"?']);
    expect(app.tabs).toEqual([]);
    expect(app.dialog).toBeNull();
    expect(saveHttpFile).not.toHaveBeenCalled();
  });

  it("Cancel stops the remaining closes and leaves those tabs open", async () => {
    const [list, create, get] = await openEdited();

    const closing = app.closeTabs([list.id, create.id, get.id]);
    await answer("discard");
    await answer("cancel");
    await closing;

    expect(app.tabs.map((t) => t.id)).toEqual([create.id, get.id]);
    expect(app.dialog).toBeNull();
    expect(app.isRequestDirty(PATH, create.key)).toBe(true);
  });
});

describe("deleting", () => {
  beforeEach(() => forceOS("mac"));
  afterEach(() => forceOS(null));

  it("moves to the trash after one confirmation, closing the file's tabs", async () => {
    await openAll(file("List"));

    const deleting = app.deleteRows([{ path: PATH }]);
    expect(await answer("delete")).toBe("Move to Trash");
    await deleting;

    expect(deletePath).toHaveBeenCalledWith(PATH);
    expect(deletePermanently).not.toHaveBeenCalled();
    expect(app.dialog).toBeNull();
    expect(app.tabs).toEqual([]);
  });

  it("asks before deleting permanently when the trash is unavailable", async () => {
    deletePath.mockResolvedValue({ kind: "trashUnavailable" });
    await openAll(file("List"));

    const deleting = app.deleteRows([{ path: PATH }]);
    await answer("delete");
    expect(await answer("delete")).toBe("Couldn't Move to the Trash");
    await deleting;

    expect(deletePermanently).toHaveBeenCalledWith(PATH);
    expect(app.tabs).toEqual([]);
  });

  it("leaves the file and its tabs alone when the permanent delete is cancelled", async () => {
    deletePath.mockResolvedValue({ kind: "trashUnavailable" });
    const tabs = await openAll(file("List"));

    const deleting = app.deleteRows([{ path: PATH }]);
    await answer("delete");
    await answer("cancel");
    await deleting;

    expect(deletePermanently).not.toHaveBeenCalled();
    expect(app.tabs).toEqual(tabs);
    expect(app.docs[PATH]).toBeDefined();
  });
});

describe("Delete on the Explorer selection (#413)", () => {
  // The tree shows api/v2/orders.http before api/books.http, and zoo.http after api/.
  const ORDERS = "/ws/api/v2/orders.http";
  const ZOO = "/ws/zoo.http";
  const files: Record<string, HttpFile> = {};
  beforeEach(() => {
    forceOS("mac");
    app.root = "/ws";
    app.expanded = {};
    app.clearTreeSelection();
    app.tree = {
      name: "ws",
      path: "/ws",
      kind: "dir",
      children: [
        {
          name: "api",
          path: "/ws/api",
          kind: "dir",
          children: [
            { name: "v2", path: "/ws/api/v2", kind: "dir", children: [{ name: "orders.http", path: ORDERS, kind: "file" }] },
            { name: "books.http", path: PATH, kind: "file" },
          ],
        },
        { name: "zoo.http", path: ZOO, kind: "file" },
      ],
    };
    files[ORDERS] = fileOf(["GET", "Orders", "https://x/orders"], ["POST", "Order", "https://x/order"]);
    files[PATH] = fileOf(["GET", "Books", "https://x/books"], ["POST", "Book", "https://x/book"]);
    files[ZOO] = fileOf(["GET", "Animals", "https://x/zoo"], ["POST", "Animal", "https://x/animal"]);
    readHttpFile.mockImplementation(async (path: string) => structuredClone(files[path]));
    saveHttpFile.mockImplementation(async (_path: string, f: HttpFile) => structuredClone(f));
  });
  afterEach(() => forceOS(null));

  const keyOf = (path: string, name: string) => app.docs[path].file.requests.find((r) => r.name === name)!._key!;
  const names = (path: string) => app.docs[path].file.requests.map((r) => r.name);
  const savedPaths = () => saveHttpFile.mock.calls.map((c) => c[0]);

  it("deletes the whole selection after one confirmation; what a selected folder or file holds goes with it", async () => {
    await Promise.all([app.loadDoc(ORDERS), app.loadDoc(PATH), app.loadDoc(ZOO)]);
    app.selectRow({ path: "/ws/api" }, "toggle");
    app.selectRow({ path: PATH }, "toggle");
    app.selectRow({ path: ORDERS, key: keyOf(ORDERS, "Order") }, "toggle");
    app.selectRow({ path: ZOO, key: keyOf(ZOO, "Animal") }, "toggle");

    const deleting = app.deleteRows(app.actingRows({ path: ZOO, key: keyOf(ZOO, "Animal") }));
    expect(await answer("delete")).toBe("Delete");
    await deleting;

    expect(app.dialog).toBeNull();
    expect(deletePath.mock.calls).toEqual([["/ws/api"]]);
    expect(names(ZOO)).toEqual(["Animals"]);
    expect(savedPaths()).toEqual([ZOO]);
    expect(app.docs[PATH]).toBeUndefined();
    expect(app.docs[ORDERS]).toBeUndefined();
    expect(app.treeSelection).toEqual([]);
  });

  it("from a row that isn't selected, deletes that row alone", async () => {
    await Promise.all([app.loadDoc(PATH), app.loadDoc(ZOO)]);
    app.selectRow({ path: PATH, key: keyOf(PATH, "Book") }, "toggle");
    app.selectRow({ path: PATH, key: keyOf(PATH, "Books") }, "toggle");

    const deleting = app.deleteRows(app.actingRows({ path: ZOO, key: keyOf(ZOO, "Animal") }));
    expect(await answer("delete")).toBe("Delete request");
    await deleting;

    expect(names(ZOO)).toEqual(["Animals"]);
    expect(names(PATH)).toEqual(["Books", "Book"]);
  });

  it("the confirmation counts the requests, files and folders, names the first few, says where they go and warns of unsaved edits lost", async () => {
    await Promise.all([app.loadDoc(ORDERS), app.loadDoc(PATH), app.loadDoc(ZOO)]);
    app.docs[ORDERS].file.requests[0].url += "?edited";
    app.docs[PATH].file.requests[0].url += "?edited";
    for (const row of [{ path: ZOO, key: keyOf(ZOO, "Animal") }, { path: ZOO, key: keyOf(ZOO, "Animals") }, { path: "/ws/api/v2" }, { path: PATH }])
      app.selectRow(row, "toggle");

    const deleting = app.deleteRows(app.selectedRows);
    await vi.waitFor(() => expect(app.dialog).not.toBeNull());
    expect(app.dialog!.message).toBe(
      'Delete 2 requests, 1 file and 1 folder ("Animal", "Animals", "v2" and 1 more)? The requests are removed from their files. The file and folder go to the Trash. 2 files have unsaved edits that will be lost.',
    );
    expect(app.dialog!.buttons.map((b) => b.label)).toEqual(["Cancel", "Delete"]);
    expect(await answer("cancel")).toBe("Delete");
    await deleting;

    expect(deletePath).not.toHaveBeenCalled();
    expect(names(ZOO)).toEqual(["Animals", "Animal"]);
  });

  it("folders and files alone are moved to the trash, in the platform's words", async () => {
    forceOS("windows");
    app.selectRow({ path: "/ws/api/v2" }, "toggle");
    app.selectRow({ path: ZOO }, "toggle");

    const deleting = app.deleteRows(app.selectedRows);
    await vi.waitFor(() => expect(app.dialog).not.toBeNull());
    expect(app.dialog!.message).toBe('Delete 1 file and 1 folder ("v2" and "zoo.http")? The file and folder go to the Recycle Bin.');
    expect(app.dialog!.buttons.map((b) => b.label)).toEqual(["Cancel", "Delete"]);
    await answer("delete");
    await deleting;

    expect(deletePath.mock.calls).toEqual([["/ws/api/v2"], [ZOO]]);
  });

  it("a single file with unsaved edits warns they will be lost", async () => {
    await app.loadDoc(ZOO);
    app.docs[ZOO].file.requests[0].url += "?edited";

    const deleting = app.deleteRows([{ path: ZOO }]);
    await vi.waitFor(() => expect(app.dialog).not.toBeNull());
    expect(app.dialog!.message).toBe('Move "zoo.http" to the Trash? 1 file has unsaved edits that will be lost.');
    await answer("cancel");
    await deleting;
  });

  it("refuses the whole batch, naming the file, while a view of a request's file doesn't parse", async () => {
    api.parseRequest.mockImplementation(async (text: string) => invokeCore("parse_request", { text }));
    await Promise.all([app.loadDoc(PATH), app.loadDoc(ZOO)]);
    await app.texts.edit(PATH, sourceView(keyOf(PATH, "Book")), "### Book\nPOST {{host}}/book and more\n");
    app.selectRow({ path: ZOO }, "toggle");
    app.selectRow({ path: ZOO, key: keyOf(ZOO, "Animal") }, "toggle");
    app.selectRow({ path: PATH, key: keyOf(PATH, "Book") }, "toggle");

    await app.deleteRows(app.selectedRows);

    expect(app.dialog).toBeNull();
    expect(errors()).toEqual([
      'Nothing was deleted: in books.http, the source of "Book" doesn\'t parse, so it can\'t be changed until it does. Fix the text, or save the file and choose what to keep.',
    ]);
    expect(deletePath).not.toHaveBeenCalled();
    expect(names(PATH)).toEqual(["Books", "Book"]);
  });

  it("saves the clean files requests are deleted from, leaves a dirty one with unsaved edits, and closes the tabs of everything deleted", async () => {
    await app.openRequest(ZOO, { index: 1 });
    await app.openRequest(PATH, { index: 0 });
    await app.openRequest(PATH, { index: 1 });
    await app.openRequest(ORDERS, { index: 0 });
    app.requestFor(app.tabs.find((t) => t.path === PATH && t.kind === "request" && app.requestFor(t)!.name === "Books")!)!.url += "?edited";
    const kept = app.tabs.find((t) => t.path === PATH && t.kind === "request" && app.requestFor(t)!.name === "Books")!;
    saveHttpFile.mockClear();

    const deleting = app.deleteRows([{ path: ZOO, key: keyOf(ZOO, "Animal") }, { path: PATH, key: keyOf(PATH, "Book") }, { path: "/ws/api/v2" }]);
    await answer("delete");
    await deleting;

    expect(savedPaths()).toEqual([ZOO]);
    expect(names(ZOO)).toEqual(["Animals"]);
    expect(names(PATH)).toEqual(["Books"]);
    expect(app.isDocDirty(PATH)).toBe(true);
    expect(app.tabs.map((t) => t.id)).toEqual([kept.id]);
  });

  it("asks once about deleting permanently what the trash couldn't take; Cancel keeps those, the rest stays deleted", async () => {
    deletePath.mockImplementation(async (p: string) => (p === ZOO ? { kind: "trashed", item: "trash:zoo" } : { kind: "trashUnavailable" }));
    await app.openRequest(ZOO, { index: 0 });
    await app.openRequest(PATH, { index: 0 });

    const deleting = app.deleteRows([{ path: "/ws/api/v2" }, { path: PATH }, { path: ZOO }]);
    await answer("delete");
    await vi.waitFor(() => expect(app.dialog).not.toBeNull());
    expect(app.dialog!.message).toBe(`2 items ("v2" and "books.http") can't go to the Trash. Delete them permanently? This can't be undone.`);
    expect(await answer("cancel")).toBe("Couldn't Move to the Trash");
    await deleting;

    expect(app.dialog).toBeNull();
    expect(deletePermanently).not.toHaveBeenCalled();
    expect(app.tabs.map((t) => t.path)).toEqual([PATH]);
    expect(app.docs[ZOO]).toBeUndefined();
  });

  it("deletes permanently all the trash couldn't take when told to", async () => {
    deletePath.mockResolvedValue({ kind: "trashUnavailable" });

    const deleting = app.deleteRows([{ path: "/ws/api/v2" }, { path: ZOO }]);
    await answer("delete");
    await answer("delete");
    await deleting;

    expect(deletePermanently.mock.calls).toEqual([["/ws/api/v2"], [ZOO]]);
  });

  it("asks the Explorer to focus the row after the ones deleted, else the one before", async () => {
    app.expanded = { "/ws": true, "/ws/api": true, "/ws/api/v2": true, [PATH]: true };
    await Promise.all([app.loadDoc(ORDERS), app.loadDoc(PATH)]);

    // The shell's tree after the first delete: v2 gone.
    const tree: TreeNode = JSON.parse(JSON.stringify(app.tree));
    tree.children![0].children!.shift();
    api.getTree.mockResolvedValue(tree);

    let deleting = app.deleteRows([{ path: "/ws/api/v2" }, { path: PATH, key: keyOf(PATH, "Books") }]);
    await answer("delete");
    await deleting;
    expect(app.explorerRowWanted).toEqual({ path: PATH });

    deleting = app.deleteRows([{ path: ZOO }]);
    await answer("delete");
    await deleting;
    expect(app.explorerRowWanted).toEqual({ path: PATH, key: keyOf(PATH, "Book") });
  });
});

describe("Duplicate on the Explorer selection (#425)", () => {
  // The tree shows api/v2/orders.http before api/books.http, and zoo.http after api/.
  const ORDERS = "/ws/api/v2/orders.http";
  const ZOO = "/ws/zoo.http";
  const files: Record<string, HttpFile> = {};
  beforeEach(() => {
    app.root = "/ws";
    app.expanded = {};
    app.clearTreeSelection();
    app.tree = {
      name: "ws",
      path: "/ws",
      kind: "dir",
      children: [
        {
          name: "api",
          path: "/ws/api",
          kind: "dir",
          children: [
            { name: "v2", path: "/ws/api/v2", kind: "dir", children: [{ name: "orders.http", path: ORDERS, kind: "file" }] },
            { name: "books.http", path: PATH, kind: "file" },
          ],
        },
        { name: "zoo.http", path: ZOO, kind: "file" },
      ],
    };
    files[ORDERS] = fileOf(["GET", "Orders", "https://x/orders"], ["POST", "Order", "https://x/order"]);
    files[PATH] = fileOf(["GET", "Books", "https://x/books"], ["POST", "Book", "https://x/book"]);
    files[ZOO] = fileOf(["GET", "Animals", "https://x/zoo"], ["POST", "Animal", "https://x/animal"]);
    readHttpFile.mockImplementation(async (path: string) => structuredClone(files[path]));
    saveHttpFile.mockImplementation(async (_path: string, f: HttpFile) => structuredClone(f));
  });

  const keyOf = (path: string, name: string) => app.docs[path].file.requests.find((r) => r.name === name)!._key!;
  const names = (path: string) => app.docs[path].file.requests.map((r) => r.name);

  it("copies each selected request right after its original; a selected folder's requests aren't copied", async () => {
    await Promise.all([app.loadDoc(ORDERS), app.loadDoc(PATH), app.loadDoc(ZOO)]);
    app.selectRow({ path: PATH, key: keyOf(PATH, "Books") }, "toggle");
    app.selectRow({ path: ZOO, key: keyOf(ZOO, "Animals") }, "toggle");
    app.selectRow({ path: "/ws/api/v2" }, "toggle");

    await app.duplicateRows(app.actingRows({ path: ZOO, key: keyOf(ZOO, "Animals") }));

    expect(names(PATH)).toEqual(["Books", "Books copy", "Book"]);
    expect(names(ZOO)).toEqual(["Animals", "Animals copy", "Animal"]);
    expect(names(ORDERS)).toEqual(["Orders", "Order"]);
  });

  it("saves a clean file straight after its copy is added; a file with unsaved edits keeps the copy as an unsaved edit", async () => {
    await Promise.all([app.loadDoc(PATH), app.loadDoc(ZOO)]);
    app.docs[PATH].file.requests[0].url += "?edited";

    await app.duplicateRows([
      { path: PATH, key: keyOf(PATH, "Book") },
      { path: ZOO, key: keyOf(ZOO, "Animal") },
    ]);

    expect(saveHttpFile.mock.calls.map((c) => c[0])).toEqual([ZOO]);
    expect(app.isDocDirty(ZOO)).toBe(false);
    expect(names(PATH)).toEqual(["Books", "Book", "Book copy"]);
    expect(app.isDocDirty(PATH)).toBe(true);
  });

  it("opens no tab, and leaves the Explorer selection exactly the copies", async () => {
    await Promise.all([app.loadDoc(PATH), app.loadDoc(ZOO)]);
    app.selectRow({ path: PATH, key: keyOf(PATH, "Books") }, "toggle");
    app.selectRow({ path: PATH, key: keyOf(PATH, "Book") }, "toggle");
    app.selectRow({ path: ZOO }, "toggle");

    await app.duplicateRows(app.selectedRows);

    expect(app.tabs).toEqual([]);
    expect(names(PATH)).toEqual(["Books", "Books copy", "Book", "Book copy"]);
    expect(names(ZOO)).toEqual(["Animals", "Animal"]);
    expect(app.selectedRows).toEqual([
      { path: PATH, key: keyOf(PATH, "Books copy") },
      { path: PATH, key: keyOf(PATH, "Book copy") },
    ]);
  });

  it("skips a file whose text doesn't parse, copies the rest, and one toast names the skipped file and why", async () => {
    api.parseFileText.mockImplementation(async (text: string) => invokeCore("parse_file_text", { text }));
    api.fileText.mockImplementation(async (f: HttpFile) => invokeCore("file_text", { file: f }));
    await Promise.all([app.loadDoc(ORDERS), app.loadDoc(PATH), app.loadDoc(ZOO)]);
    await app.openFileView(PATH);
    await app.texts.edit(PATH, fileView, "### Books\nGET {{host}}/books and more\n");
    app.clearTreeSelection();

    await app.duplicateRows([
      { path: ORDERS, key: keyOf(ORDERS, "Order") },
      { path: PATH, key: keyOf(PATH, "Book") },
      { path: ZOO, key: keyOf(ZOO, "Animals") },
    ]);

    expect(errors()).toEqual([
      "Not duplicated: books.http (the text in books.http's file view doesn't parse, so books.http can't be changed until it does). Fix the text, or save the file and choose what to keep.",
    ]);
    expect(names(PATH)).toEqual(["Books", "Book"]);
    expect(names(ORDERS)).toEqual(["Orders", "Order", "Order copy"]);
    expect(names(ZOO)).toEqual(["Animals", "Animals copy", "Animal"]);
    expect(app.selectedRows).toEqual([
      { path: ORDERS, key: keyOf(ORDERS, "Order copy") },
      { path: ZOO, key: keyOf(ZOO, "Animals copy") },
    ]);
  });

  it("outside a selection of several rows, makes one copy and opens it, as single Duplicate does", async () => {
    await Promise.all([app.loadDoc(PATH), app.loadDoc(ZOO)]);
    app.selectRow({ path: PATH, key: keyOf(PATH, "Books") }, "toggle");
    app.selectRow({ path: PATH, key: keyOf(PATH, "Book") }, "toggle");

    await app.duplicateRows(app.actingRows({ path: ZOO, key: keyOf(ZOO, "Animal") }));

    expect(names(ZOO)).toEqual(["Animals", "Animal", "Animal copy"]);
    expect(names(PATH)).toEqual(["Books", "Book"]);
    expect(app.requestFor(app.activeTab)?.name).toBe("Animal copy");
  });
});

describe("Changing the requests of a clean file from the Explorer", () => {
  const keys = () => app.docs[PATH].file.requests.map((r) => r._key!);
  const names = () => app.docs[PATH].file.requests.map((r) => r.name);
  const actions: [string, string[], () => Promise<unknown>][] = [
    ["Duplicate", ["List", "List copy", "Create"], () => app.duplicateRequest(PATH, keys()[0])],
    ["Delete", ["Create"], async () => {
      const deleting = app.deleteRows([{ path: PATH, key: keys()[0] }]);
      await answer("delete");
      await deleting;
    }],
    ["Rename", ["Renamed", "Create"], () => answerPrompt(app.renameRequest(PATH, keys()[0]), "Renamed")],
    ["New request", ["List", "Create", "New request"], () => app.addRequest(PATH)],
  ];

  it.each(actions)("%s never reads as unsaved while it's written", async (_, after, act) => {
    await openAll(fileOf(["GET", "List", "https://x/books"], ["POST", "Create", "https://x/books"]));
    const dirty: boolean[] = [];
    saveHttpFile.mockImplementation(async (_path: string, f: HttpFile) => {
      dirty.push(app.isDocDirty(PATH));
      return structuredClone(f);
    });

    await act();

    expect(dirty).toEqual([false]);
    expect(names()).toEqual(after);
    expect(app.isDocDirty(PATH)).toBe(false);
  });

  it.each(actions)("%s keeps text typed a moment before in another request's Source view", async (_, after, act) => {
    api.parseRequest.mockImplementation(async (text: string) => invokeCore("parse_request", { text }));
    saveHttpFile.mockImplementation(async (_path: string, f: HttpFile) => structuredClone(f));
    await openAll(fileOf(["GET", "List", "https://x/books"], ["POST", "Create", "https://x/books"]));
    const create = keys()[1];
    void app.texts.edit(PATH, sourceView(create), "### Create\nPUT https://x/typed\n");

    await act();
    await app.save(PATH);

    expect(names()).toEqual(after);
    expect(app.docs[PATH].file.requests.find((r) => r._key === create)).toMatchObject({ method: "PUT", url: "https://x/typed" });
  });

  describe("Undo Delete", () => {
    const deleted = async () => {
      api.parseRequest.mockImplementation(async (text: string) => invokeCore("parse_request", { text }));
      saveHttpFile.mockImplementation(async (_path: string, f: HttpFile) => structuredClone(f));
      await openAll(fileOf(["GET", "List", "https://x/books"], ["POST", "Create", "https://x/books"]));
      await actions.find(([name]) => name === "Delete")![2]();
      expect(names()).toEqual(["Create"]);
    };

    it("never reads as unsaved while it's written", async () => {
      await deleted();
      const dirty: boolean[] = [];
      saveHttpFile.mockImplementation(async (_path: string, f: HttpFile) => {
        dirty.push(app.isDocDirty(PATH));
        return structuredClone(f);
      });
      await app.undo();
      expect(dirty).toEqual([false]);
      expect(names()).toEqual(["List", "Create"]);
      expect(app.isDocDirty(PATH)).toBe(false);
    });

    it("stays as an unsaved edit when the save fails", async () => {
      await deleted();
      saveHttpFile.mockRejectedValue("disk full");
      await app.undo();
      expect(names()).toEqual(["List", "Create"]);
      expect(app.isDocDirty(PATH)).toBe(true);
      expect(errors()).toEqual(["Save failed: disk full"]);
    });

    it("keeps text typed a moment before in another request's Source view", async () => {
      await deleted();
      void app.texts.edit(PATH, sourceView(keys()[0]), "### Create\nPUT https://x/typed\n");
      await app.undo();
      await app.save(PATH);
      expect(app.docs[PATH].file.requests.map((r) => r.url)).toEqual(["https://x/books", "https://x/typed"]);
    });
  });

  it.each(actions)("%s stays as an unsaved edit when the save fails", async (_, after, act) => {
    await openAll(fileOf(["GET", "List", "https://x/books"], ["POST", "Create", "https://x/books"]));
    saveHttpFile.mockRejectedValue("disk full");

    await act();

    expect(names()).toEqual(after);
    expect(app.isDocDirty(PATH)).toBe(true);
    expect(errors()).toEqual(["Save failed: disk full"]);
  });
});

describe("Changes to a file while it's being saved", () => {
  let disk: HttpFile;
  /** Ends the save under way, once there is one. */
  let endSave: () => Promise<void>;
  const names = () => app.docs[PATH].file.requests.map((r) => r.name);
  const onDisk = () => disk.requests.map((r) => r.name);
  const request = (name: string) => app.docs[PATH].file.requests.find((r) => r.name === name)!;
  const row = (name: string) => ({ path: PATH, key: request(name)._key! });
  const finish = async (...actions: Promise<unknown>[]) => {
    let done = false;
    const all = Promise.all(actions).then(() => (done = true));
    while (!done) {
      await endSave();
      await new Promise((r) => setTimeout(r));
    }
    await all;
  };
  const remove = async (name: string) => {
    const deleting = app.deleteRows([row(name)]);
    await answer("delete");
    return { deleting };
  };

  beforeEach(async () => {
    const saves: (() => void)[] = [];
    endSave = async () => saves.shift()?.();
    api.parseRequest.mockImplementation(async (text: string) => invokeCore("parse_request", { text }));
    saveHttpFile.mockImplementation(async (_path: string, f: HttpFile) => {
      const written = structuredClone(f);
      await new Promise<void>((end) => saves.push(end));
      disk = structuredClone(written);
      return written;
    });
    await openAll(fileOf(["GET", "A", "https://x/a"], ["GET", "B", "https://x/b"], ["GET", "C", "https://x/c"]));
  });
  const saving = (times = 1) => vi.waitFor(() => expect(saveHttpFile).toHaveBeenCalledTimes(times));

  it.each<[string, () => Promise<unknown>[], string[]]>([
    ["two Duplicates", () => [app.duplicateRequest(PATH, row("A").key), app.duplicateRequest(PATH, row("B").key)], ["A", "A copy", "B", "B copy", "C"]],
    ["two New requests", () => [app.addRequest(PATH), app.addRequest(PATH)], ["A", "B", "C", "New request", "New request"]],
    ["a move, then Duplicate", () => [app.stepRequests(row("A"), 1), app.duplicateRequest(PATH, row("C").key)], ["B", "A", "C", "C copy"]],
    ["a move, then Save", () => [app.stepRequests(row("A"), 1), app.save(PATH)], ["B", "A", "C"]],
  ])("%s: both are kept", async (_, act, after) => {
    await finish(...act());
    expect(names()).toEqual(after);
    expect(onDisk()).toEqual(after);
    expect(app.isDocDirty(PATH)).toBe(false);
  });

  it("Delete, then a move: both are kept", async () => {
    const c = row("C");
    const { deleting } = await remove("A");
    await saving();
    await finish(deleting, app.stepRequests(c, -1));
    expect(names()).toEqual(["C", "B"]);
    expect(onDisk()).toEqual(["C", "B"]);
  });

  it("a request reopened while its Delete is saved leaves no tab", async () => {
    const a = row("A");
    const { deleting } = await remove("A");
    await saving();
    await app.openRequest(PATH, { key: a.key });
    await finish(deleting);
    expect(app.tabs.some((t) => t.kind === "request" && t.key === a.key)).toBe(false);
  });

  it.each<[string, () => Promise<unknown>, string[]]>([
    ["Save", () => { request("A").url = "https://x/edited"; return app.save(PATH); }, ["A", "B", "C"]],
    ["a move", () => app.stepRequests(row("A"), 1), ["B", "A", "C"]],
    ["Duplicate", () => app.duplicateRequest(PATH, row("A").key), ["A", "A copy", "B", "C"]],
  ])("an edit made while %s is written is kept, unsaved", async (_, act, after) => {
    const done = act();
    await saving();
    request("B").url = "https://x/typed";
    await finish(done);
    expect(names()).toEqual(after);
    expect(onDisk()).toEqual(after);
    expect(request("B").url).toBe("https://x/typed");
    expect(app.docs[PATH].file.requests.filter((r) => app.isRequestDirty(PATH, r._key!)).map((r) => r.name)).toEqual(["B"]);
    // Taken back, nothing is left unsaved.
    request("B").url = "https://x/b";
    expect(app.isDocDirty(PATH)).toBe(false);
  });

  it("Source view text typed while the file is saved is kept, read or not, parsing or not", async () => {
    for (const [text, url] of [["### B\nGET https://x/typed\n", "https://x/typed"], ["### B\nGET https://x/b and more\n", null]] as const) {
      saveHttpFile.mockClear();
      const done = app.save(PATH);
      await saving();
      void app.texts.edit(PATH, sourceView(row("B").key), text);
      await finish(done);
      if (url) expect(request("B").url).toBe(url);
      else expect(app.texts.isInvalid(PATH, sourceView(row("B").key))).toBe(true);
      expect(app.isRequestDirty(PATH, row("B").key)).toBe(true);
    }
  });

  it("an action is refused over text typed a moment before that doesn't parse", async () => {
    const key = row("B").key;
    void app.texts.edit(PATH, sourceView(key), "### B\nGET https://x/b and more\n");
    const renaming = answerPrompt(app.renameRequest(PATH, key), "Renamed");
    await finish(renaming);
    expect(names()).toEqual(["A", "B", "C"]);
    expect(app.texts.isInvalid(PATH, sourceView(key))).toBe(true);
    expect(errors()).toHaveLength(1);
  });
});

it("Undo Delete after a reorder takes back its own divider, not another with the same text", async () => {
  saveHttpFile.mockImplementation(async (_path: string, f: HttpFile) => structuredClone(f));
  const line = "### -----\n\n";
  const file = fileOf(["GET", "A", "https://x/a"], ["GET", "B", "https://x/b"], ["GET", "C", "https://x/c"], ["GET", "D", "https://x/d"]);
  file.requests[0].leading = file.requests[2].leading = line;
  await openAll(file);
  const key = (name: string) => app.docs[PATH].file.requests.find((r) => r.name === name)!._key!;
  const b = key("B");
  const deleting = app.deleteRows([{ path: PATH, key: key("C") }]);
  await answer("delete");
  await deleting;
  await app.moveRequests({ path: PATH, key: b }, { key: key("D"), where: "after" });
  await app.undo();
  expect(app.docs[PATH].file.requests.map((r) => [r.name, r.leading])).toEqual([["A", line], ["C", line], ["D", ""], ["B", ""]]);
});

describe("Edits across files", () => {
  const OTHER = "/ws/other.http";
  const header = (path: string, i: number) => app.docs[path].file.requests[i].headers.items.map((h) => `${h.name}: ${h.value}`);
  const file = () => fileOf(["GET", "List", "https://x/books"], ["POST", "Create", "https://x/books"]);

  /** Set header… `X-Trace: on` on every request of both files. */
  async function setHeader() {
    const requests = [PATH, OTHER].flatMap((path) => app.docs[path].file.requests.map((r) => ({ path, key: r._key! })));
    const setting = app.setHeader({ kind: "selection", requests });
    await vi.waitFor(() => expect(app.settingHeader).not.toBeNull());
    app.closeSettingHeader({ change: { op: "set", name: "X-Trace", value: "on" }, replace: true });
    return setting;
  }

  beforeEach(async () => {
    app.root = "/ws";
    api.parseRequest.mockImplementation(async (text: string) => invokeCore("parse_request", { text }));
    saveHttpFile.mockImplementation(async (_path: string, f: HttpFile) => structuredClone(f));
    await openAll(file());
    readHttpFile.mockResolvedValueOnce(file());
    await app.loadDoc(OTHER);
  });

  it("clean files never read as unsaved while they're written", async () => {
    const dirty: [string, boolean][] = [];
    saveHttpFile.mockImplementation(async (path: string, f: HttpFile) => {
      dirty.push([path, app.isDocDirty(path)]);
      return structuredClone(f);
    });
    expect(await setHeader()).toBe(true);
    expect(dirty).toEqual([[PATH, false], [OTHER, false]]);
    for (const path of [PATH, OTHER]) for (const i of [0, 1]) expect(header(path, i)).toEqual(["X-Trace: on"]);
    expect(app.dirtyDocs()).toEqual([]);
    expect(app.toasts.at(-1)!.message).toBe("Set X-Trace on 4 requests in 2 files.");
  });

  it("a file whose save fails keeps the edit unsaved and is named; the other is saved", async () => {
    saveHttpFile.mockRejectedValueOnce("disk full");
    await setHeader();
    for (const path of [PATH, OTHER]) for (const i of [0, 1]) expect(header(path, i)).toEqual(["X-Trace: on"]);
    expect(app.dirtyDocs()).toEqual([PATH]);
    expect(app.toasts.at(-1)!.message).toBe("Set X-Trace on 4 requests in 2 files. books.http couldn't be saved, so it was left unsaved.");
  });

  it("text typed a moment before is kept as an unsaved edit, and its file named", async () => {
    const create = app.docs[PATH].file.requests[1]._key!;
    const requests = [{ path: PATH, key: app.docs[PATH].file.requests[0]._key! }];
    const setting = app.setHeader({ kind: "selection", requests });
    await vi.waitFor(() => expect(app.settingHeader).not.toBeNull());
    void app.texts.edit(PATH, sourceView(create), "### Create\nPUT https://x/typed\n");
    app.closeSettingHeader({ change: { op: "set", name: "X-Trace", value: "on" }, replace: true });
    await setting;
    expect(header(PATH, 0)).toEqual(["X-Trace: on"]);
    expect(app.docs[PATH].file.requests[1]).toMatchObject({ method: "PUT", url: "https://x/typed" });
    expect(saveHttpFile).not.toHaveBeenCalled();
    expect(app.toasts.at(-1)!.message).toContain("books.http had unsaved edits");
  });
});

describe("Reordering requests within their Request file (#420)", () => {
  const ZOO = "/ws/zoo.http";
  /** The text of each file "on disk", which the real core reads and writes. */
  let disk: Record<string, string> = {};
  const LIST = "### List\nGET https://x/books\n\n";
  const CREATE = "### Create\nPOST https://x/books\n\n";
  const REMOVE = "### Remove\nDELETE https://x/books/1\n\n";
  const PING = "### Ping\nGET https://x/ping\n\n";
  const DIVIDER = "### ---- admin ----\n\n";

  beforeEach(() => {
    app.root = "/ws";
    app.expanded = {};
    app.clearTreeSelection();
    app.tree = {
      name: "ws",
      path: "/ws",
      kind: "dir",
      children: [
        { name: "api", path: "/ws/api", kind: "dir", children: [{ name: "books.http", path: PATH, kind: "file" }] },
        { name: "zoo.http", path: ZOO, kind: "file" },
      ],
    };
    disk = { [ZOO]: "### Animals\nGET https://x/zoo\n\n### Animal\nPOST https://x/animal\n" };
    const read = (text: string) => invokeCore<HttpFile>("parse_file", { text });
    readHttpFile.mockImplementation(async (path: string) => read(disk[path]));
    saveHttpFile.mockImplementation(async (path: string, f: HttpFile) => read((disk[path] = invokeCore<string>("file_text", { file: f }))));
    api.parseRequest.mockImplementation(async (text: string) => invokeCore("parse_request", { text }));
    api.requestSource.mockImplementation(async (request: unknown) => invokeCore("request_source", { request }));
    api.parseFileText.mockImplementation(async (text: string) => invokeCore("parse_file_text", { text }));
    api.fileText.mockImplementation(async (f: HttpFile) => invokeCore("file_text", { file: f }));
  });

  const open = async (...parts: string[]) => {
    disk[PATH] = parts.join("");
    await app.loadDoc(PATH);
  };
  const keyOf = (path: string, name: string) => app.docs[path].file.requests.find((r) => r.name === name)!._key!;
  const row = (name: string) => ({ path: PATH, key: keyOf(PATH, name) });
  const names = (path = PATH) => app.docs[path].file.requests.map((r) => r.name);
  /** Drops the request `name` (with those that move with it) before or after `target`. */
  const drop = (name: string, where: "before" | "after", target: string) => app.moveRequests(row(name), { key: keyOf(PATH, target), where });

  it("moves a request before or after another of its file, and saves the clean file", async () => {
    await open(LIST, CREATE, REMOVE);

    await drop("Remove", "before", "List");
    expect(disk[PATH]).toBe(REMOVE + LIST + CREATE);
    await drop("Remove", "after", "List");
    expect(disk[PATH]).toBe(LIST + REMOVE + CREATE);
    expect(names()).toEqual(["List", "Remove", "Create"]);
    expect(app.isDocDirty(PATH)).toBe(false);
  });

  it("a clean file never reads as unsaved while its new order is written", async () => {
    await open(LIST, DIVIDER, CREATE, REMOVE);
    const write = saveHttpFile.getMockImplementation()!;
    const dirty: boolean[] = [];
    saveHttpFile.mockImplementation(async (path: string, f: HttpFile) => {
      dirty.push(app.isDocDirty(PATH));
      return write(path, f);
    });
    await drop("Create", "before", "List");
    await app.stepRequests(row("Create"), 1);
    expect(dirty).toEqual([false, false]);
    expect(names()).toEqual(["List", "Create", "Remove"]);
  });

  it("keeps the new order as an unsaved edit when the save fails, and says so", async () => {
    await open(LIST, CREATE);
    saveHttpFile.mockRejectedValueOnce("disk full");
    await drop("Create", "before", "List");
    expect(names()).toEqual(["Create", "List"]);
    expect(app.isDocDirty(PATH)).toBe(true);
    expect(errors()).toEqual(["Save failed: disk full"]);
  });

  it("leaves a file with unsaved edits unsaved, its new order joining them", async () => {
    await open(LIST, CREATE, REMOVE);
    app.docs[PATH].file.requests[0].url += "?edited";

    await drop("Create", "after", "Remove");

    expect(saveHttpFile).not.toHaveBeenCalled();
    expect(app.isDocDirty(PATH)).toBe(true);
    expect(names()).toEqual(["List", "Remove", "Create"]);
    expect(app.docs[PATH].file.requests[0].url).toBe("https://x/books?edited");
    // Only what was edited reads as edited, not the requests around the moved one.
    expect(["List", "Remove", "Create"].map((n) => app.isRequestDirty(PATH, keyOf(PATH, n)))).toEqual([true, false, false]);
  });

  it("does nothing where dropping would change nothing: no save, no unsaved edits, no moved text", async () => {
    await open(LIST, DIVIDER, CREATE, REMOVE);

    expect(app.wouldMoveRequests(row("Create"), { key: keyOf(PATH, "List"), where: "after" })).toBe(false);
    expect(app.wouldMoveRequests(row("Create"), { key: keyOf(PATH, "Remove"), where: "after" })).toBe(true);
    await drop("Create", "after", "List");
    await drop("Create", "before", "Remove");
    await drop("Create", "before", "Create");

    expect(saveHttpFile).not.toHaveBeenCalled();
    expect(app.isDocDirty(PATH)).toBe(false);
    expect(app.docs[PATH].file.requests[1].leading).toBe(DIVIDER);
  });

  it("moves the selected requests of the file together, in file order, and nothing else selected", async () => {
    await open(LIST, CREATE, REMOVE, PING);
    await app.loadDoc(ZOO);
    for (const r of [row("Ping"), row("List"), { path: ZOO, key: keyOf(ZOO, "Animal") }, { path: "/ws/api" }]) app.selectRow(r, "toggle");
    const selected = structuredClone(app.selectedRows);

    await drop("Ping", "after", "Create");

    expect(disk[PATH]).toBe(CREATE + LIST + PING + REMOVE);
    expect(names(ZOO)).toEqual(["Animals", "Animal"]);
    expect(renamePath).not.toHaveBeenCalled();
    expect(app.selectedRows).toEqual(selected);
  });

  it("moves a request outside the selection alone", async () => {
    await open(LIST, CREATE, REMOVE, PING);
    app.selectRow(row("List"), "toggle");
    app.selectRow(row("Create"), "toggle");

    await drop("Ping", "before", "List");

    expect(names()).toEqual(["Ping", "List", "Create", "Remove"]);
  });

  it("steps one place up or down past the nearest other request, and not past either end", async () => {
    await open(LIST, CREATE, REMOVE, PING);

    await app.stepRequests(row("Create"), -1);
    expect(names()).toEqual(["Create", "List", "Remove", "Ping"]);
    await app.stepRequests(row("Create"), -1);
    expect(saveHttpFile).toHaveBeenCalledTimes(1);
    await app.stepRequests(row("Create"), 1);
    expect(names()).toEqual(["List", "Create", "Remove", "Ping"]);

    // Several selected: gathered past the request after the last, or before the first, of them.
    app.selectRow(row("List"), "toggle");
    app.selectRow(row("Remove"), "toggle");
    await app.stepRequests(row("Remove"), 1);
    expect(names()).toEqual(["Create", "Ping", "List", "Remove"]);
    await app.stepRequests(row("List"), 1);
    expect(saveHttpFile).toHaveBeenCalledTimes(3);
    await app.stepRequests(row("List"), -1);
    expect(names()).toEqual(["Create", "List", "Remove", "Ping"]);
  });

  it("steps taken while the last one is being saved are each made and saved", async () => {
    await open(LIST, CREATE, REMOVE, PING);

    await Promise.all([app.stepRequests(row("List"), 1), app.stepRequests(row("List"), 1), app.stepRequests(row("List"), 1)]);

    expect(disk[PATH]).toBe(CREATE + REMOVE + PING + LIST);
    expect(app.isDocDirty(PATH)).toBe(false);
  });

  it("keeps open tabs on their own requests, with their edits, and opens none", async () => {
    await open(LIST, CREATE, REMOVE);
    await app.openRequest(PATH, { key: keyOf(PATH, "List") });
    await app.openRequest(PATH, { key: keyOf(PATH, "Remove") });
    app.requestFor(app.activeTab)!.url += "/edited";
    const tabs = app.tabs.map((t) => t.id);

    await drop("Remove", "before", "List");
    await app.save(PATH);

    expect(app.tabs.map((t) => t.id)).toEqual(tabs);
    expect(app.tabs.map((t) => app.requestFor(t)!.url)).toEqual(["https://x/books", "https://x/books/1/edited"]);
  });

  describe("text between requests", () => {
    it("stays where it is when the request after it moves", async () => {
      await open(LIST, DIVIDER, CREATE, REMOVE);
      await drop("Create", "before", "List");
      expect(disk[PATH]).toBe(CREATE + LIST + DIVIDER + REMOVE);
    });

    it("goes to the end of the file when that request was the last", async () => {
      await open(LIST, CREATE, DIVIDER, REMOVE);
      await drop("Remove", "before", "List");
      expect(disk[PATH]).toBe(REMOVE + LIST + CREATE + DIVIDER);
    });

    it("a request dropped between a request and a divider lands above the divider", async () => {
      await open(LIST, DIVIDER, CREATE, REMOVE);
      await drop("Remove", "after", "List");
      expect(disk[PATH]).toBe(LIST + REMOVE + DIVIDER + CREATE);
    });

    it("keeps its order when several requests with text before them move", async () => {
      const notes = "### a note\n";
      await open(LIST, DIVIDER, CREATE, notes, REMOVE, PING);
      app.selectRow(row("Create"), "toggle");
      app.selectRow(row("Remove"), "toggle");
      await drop("Create", "before", "List");
      expect(disk[PATH]).toBe(CREATE + REMOVE + LIST + DIVIDER + notes + "\n" + PING);
    });

    it("Don't save on a moved request keeps the text that changed hands where it went", async () => {
      await open(LIST, DIVIDER, CREATE, REMOVE);
      app.docs[PATH].file.requests[0].url += "?edited";
      await drop("Create", "before", "List");
      await app.discardChanges({ kind: "request", path: PATH, key: keyOf(PATH, "Create") });
      await app.discardChanges({ kind: "request", path: PATH, key: keyOf(PATH, "Remove") });
      await app.discardChanges({ kind: "request", path: PATH, key: keyOf(PATH, "List") });
      await app.save(PATH);
      expect(disk[PATH]).toBe(CREATE + LIST + DIVIDER + REMOVE);
    });
  });

  describe("and Undo", () => {
    it("Undo Discard after the request moved gives back its edits, not the text that changed hands", async () => {
      await open(LIST, DIVIDER, CREATE, REMOVE);
      app.docs[PATH].file.requests[1].url += "/edited";
      app.docs[PATH].file.requests[2].url += "/edited";
      await app.discardChanges({ kind: "selection", rows: [row("Create"), row("Remove")] });
      await app.stepRequests(row("Create"), -1);
      expect(disk[PATH]).toBe(CREATE + LIST + DIVIDER + REMOVE);

      await app.undo();
      await app.save(PATH);

      expect(disk[PATH].match(/admin/g)).toHaveLength(1);
      expect(disk[PATH]).toMatch(/^### Create\nPOST https:\/\/x\/books\/edited\n\n### List\n[^]*---- admin ----\n\n### Remove\nDELETE https:\/\/x\/books\/1\/edited\n/);
    });

    it("Undo Delete after another request moved in puts the request back after its divider", async () => {
      await open(LIST, DIVIDER, CREATE, REMOVE, PING);
      const deleting = app.deleteRows([row("Create")]);
      await answer("delete");
      await deleting;
      await drop("Ping", "after", "List");
      expect(disk[PATH]).toBe(LIST + PING + DIVIDER + REMOVE);

      await app.undo();

      expect(disk[PATH]).toBe(LIST + PING + DIVIDER + CREATE + REMOVE);
    });

    it("Undo Delete finds the divider at the end of the file too", async () => {
      await open(LIST, CREATE, DIVIDER, REMOVE);
      const deleting = app.deleteRows([row("Remove")]);
      await answer("delete");
      await deleting;
      await drop("Create", "before", "List");

      await app.undo();

      expect(disk[PATH]).toBe(CREATE + LIST + DIVIDER + REMOVE);
    });
  });

  it("Discard changes on a request the move didn't take text from or give any still discards an edit to its text", async () => {
    await open(LIST, DIVIDER, CREATE, REMOVE, "### a note\n\n", PING);
    await app.texts.edit(PATH, sourceView(keyOf(PATH, "Ping")), "### another note\n\n" + PING);
    await drop("Create", "before", "List");
    await app.discardChanges({ kind: "request", path: PATH, key: keyOf(PATH, "Ping") });
    await app.save(PATH);
    expect(disk[PATH]).toBe(CREATE + LIST + DIVIDER + REMOVE + "### a note\n\n" + PING);
  });

  describe("blank lines", () => {
    it("puts one wherever two blocks become neighbours without one", async () => {
      await open("### List\nGET https://x/books\n### Create\nPOST https://x/books\n### Remove\nDELETE https://x/books/1");
      await drop("Remove", "before", "Create");
      expect(disk[PATH]).toBe("### List\nGET https://x/books\n\n### Remove\nDELETE https://x/books/1\n\n### Create\nPOST https://x/books\n");
    });

    it("leaves the blocks the move didn't make neighbours as they were", async () => {
      await open("### List\nGET https://x/books\n### Create\nPOST https://x/books\n", REMOVE, PING);
      await drop("Ping", "before", "Remove");
      expect(disk[PATH]).toBe("### List\nGET https://x/books\n### Create\nPOST https://x/books\n\n" + PING + REMOVE);
    });

    it.each([
      ["CRLF", (s: string) => s.replaceAll("\n", "\r\n")],
      ["mixed", (s: string) => s.replaceAll("\n", "\r\n").replace("\r\n", "\n")],
    ])("takes the file's ending, and %s endings are kept", async (_, ends) => {
      await open(ends(LIST) + ends(CREATE).replaceAll(/(?<!\r)\n/g, "\r\n") + "### Remove\r\nDELETE https://x/books/1");
      await drop("Remove", "before", "List");
      expect(disk[PATH]).toBe("### Remove\r\nDELETE https://x/books/1\r\n\r\n" + ends(LIST) + ends(CREATE).replaceAll(/(?<!\r)\n/g, "\r\n"));
    });

    it("stays out once it's taken out in the file view", async () => {
      await open("### List\nGET https://x/books\n### Create\nPOST https://x/books\n### Remove\nDELETE https://x/books/1\n");
      app.docs[PATH].file.requests[0].url += "/edited";
      await drop("Remove", "before", "Create");
      const text = (await app.texts.textFor(PATH, fileView))!;
      expect(text).toContain("/1\n\n### Create");
      const typed = text.replace("/1\n\n### Create", "/1\n### Create");
      await app.texts.edit(PATH, fileView, typed);
      await app.save(PATH);
      expect(disk[PATH]).toBe(typed);
    });

    it("is there in text that parses typed in a neighbour's Source view, and saved with it", async () => {
      await open("### List\nGET https://x/books\n### Create\nPOST https://x/books\n### Remove\nDELETE https://x/books/1\n");
      app.docs[PATH].file.requests[0].url += "?edited";
      await drop("Remove", "before", "Create");
      await app.texts.edit(PATH, sourceView(keyOf(PATH, "Create")), "### Create\nPUT https://x/books\n");
      await app.save(PATH);
      expect(disk[PATH]).toMatch(/DELETE https:\/\/x\/books\/1\n\n### Create\nPUT/);
    });
  });

  it("a first request without ### moves down and reads back as the same request", async () => {
    await open("# @name first\n@page = 2\nGET https://x/first?page={{page}}\n", CREATE);
    const [first, second] = app.docs[PATH].file.requests.map((r) => r._key!);

    await app.moveRequests({ path: PATH, key: first }, { key: second, where: "after" });

    expect(disk[PATH]).toBe(CREATE + "###\n# @name first\n@page = 2\nGET https://x/first?page={{page}}\n");
    expect(app.docs[PATH].file.requests[1]).toMatchObject({ _key: first, variables: [{ name: "page", value: "2" }] });
  });

  describe("text that doesn't parse", () => {
    const BROKEN = (name: string) => `### ${name}\nGET https://x and more\n`;
    const untouched = async (move: Promise<void>, ...order: string[]) => {
      const before = $snapshot();
      await move;
      expect(names()).toEqual(order);
      expect($snapshot()).toBe(before);
      expect(saveHttpFile).not.toHaveBeenCalled();
    };
    const $snapshot = () => JSON.stringify(app.docs[PATH].file);

    it("in the file view refuses the move", async () => {
      await open(LIST, CREATE);
      await app.openFileView(PATH);
      await app.texts.edit(PATH, fileView, BROKEN("List"));
      await untouched(drop("Create", "before", "List"), "List", "Create");
      expect(errors()).toEqual(["The text in books.http's file view doesn't parse, so books.http can't be changed until it does. Fix the text, or save the file and choose what to keep."]);
    });

    it("in a moved request's Source view refuses the whole move", async () => {
      await open(LIST, CREATE, REMOVE);
      await app.texts.edit(PATH, sourceView(keyOf(PATH, "Create")), BROKEN("Create"));
      app.selectRow(row("Create"), "toggle");
      app.selectRow(row("Remove"), "toggle");
      await untouched(drop("Remove", "before", "List"), "List", "Create", "Remove");
      expect(errors()).toEqual(['The source of "Create" doesn\'t parse, so it can\'t be changed until it does. Fix the text, or save the file and choose what to keep.']);
    });

    it("in the Source view of a request that would take over text refuses the move", async () => {
      await open(LIST, DIVIDER, CREATE, REMOVE);
      await app.texts.edit(PATH, sourceView(keyOf(PATH, "Remove")), BROKEN("Remove"));
      await untouched(drop("Create", "before", "List"), "List", "Create", "Remove");
      expect(errors()).toHaveLength(1);
    });

    it("in another request's Source view doesn't block the move, and is kept", async () => {
      // Its neighbours have no blank line between them, so the move puts one before it.
      await open("### List\nGET https://x/books\n### Create\nPOST https://x/books\n### Remove\nDELETE https://x/books/1\n");
      const create = keyOf(PATH, "Create");
      await app.texts.edit(PATH, sourceView(create), BROKEN("Create"));

      await drop("Remove", "before", "Create");

      expect(errors()).toEqual([]);
      expect(names()).toEqual(["List", "Remove", "Create"]);
      expect(app.texts.typed(PATH, sourceView(create))?.text).toBe(BROKEN("Create"));
    });
  });
});

describe("production guard", () => {
  beforeEach(() => {
    app.root = "/ws";
    app.settings = {
      theme: "dark",
      recentWorkspaces: [],
      environments: {},
      environmentSettings: { "/ws": { prod: { production: true }, staging: { color: "blue" } } },
    } as unknown as AppSettings;
    app.envName = "prod";
    const env = (name: string) => ({ name, variables: [] });
    app.envSet = { shared: [], environments: [env("prod"), env("staging")], privateFileIgnored: null };
    app.envFolders = [];
    api.sendRequest.mockResolvedValue({ id: "r1", status: 200 } as HttpResponse);
  });

  it("doesn't ask when the request's folder doesn't define the selected production environment (it's sent with none)", async () => {
    // books.http is in api/, whose env files define only dev (ADR-0004).
    app.envFolders = [{ dir: "api", set: { shared: [], environments: [{ name: "dev", variables: [] }], privateFileIgnored: null } }];
    const tab = await tabFor("POST");
    await app.send(tab.id);
    expect(app.dialog).toBeNull();
    expect(api.sendRequest).toHaveBeenCalledTimes(1);
  });

  async function tabFor(method: string) {
    const [tab] = await openAll(fileOf([method, "Req", "https://api.example.com/books"]));
    return tab;
  }

  it("asks before sending a POST with a Protected environment, naming the environment and method", async () => {
    const tab = await tabFor("POST");
    const sending = app.send(tab.id);
    await vi.waitFor(() => expect(app.dialog).not.toBeNull());
    expect(app.dialog!.title).toBe('Send POST to "prod"?');
    expect(app.dialog!.message).toBe('"prod" is protected, so HttpDesk asks before sending anything but GET, HEAD or OPTIONS.');
    expect(app.dialog!.buttons.find((b) => b.focus)?.value).toBe("cancel");
    app.closeDialog("send");
    await sending;
    expect(api.sendRequest).toHaveBeenCalledTimes(1);
  });

  it("doesn't send when the confirmation is cancelled", async () => {
    const tab = await tabFor("DELETE");
    const sending = app.send(tab.id);
    await answer("cancel");
    await sending;
    expect(api.sendRequest).not.toHaveBeenCalled();
    expect(app.runs[tab.id]).toBeUndefined();
  });

  it.each(["PUT", "PATCH", "PURGE"])("asks for %s too", async (method) => {
    const tab = await tabFor(method);
    const sending = app.send(tab.id);
    await answer("cancel");
    await sending;
    expect(api.sendRequest).not.toHaveBeenCalled();
  });

  it.each(["GET", "HEAD", "OPTIONS"])("sends %s without asking", async (method) => {
    const tab = await tabFor(method);
    await app.send(tab.id);
    expect(app.dialog).toBeNull();
    expect(api.sendRequest).toHaveBeenCalledTimes(1);
  });

  it("doesn't ask when the selected environment isn't production", async () => {
    app.envName = "staging";
    const tab = await tabFor("POST");
    await app.send(tab.id);
    expect(app.dialog).toBeNull();
    expect(api.sendRequest).toHaveBeenCalledTimes(1);
  });

  it("asks only once when Send is pressed again while it's asking", async () => {
    const tab = await tabFor("POST");
    const first = app.send(tab.id);
    await vi.waitFor(() => expect(app.dialog).not.toBeNull());
    const second = app.send(tab.id);
    app.closeDialog("send");
    await Promise.all([first, second]);
    expect(app.dialog).toBeNull();
    expect(api.sendRequest).toHaveBeenCalledTimes(1);
  });

  it("asks before sending a request first for another's Request variables", async () => {
    const [, me] = await openAll(chained());
    app.activeTabId = me.id;
    const sending = app.sendFirst(me.id, "login");
    expect(await answer("cancel")).toMatch(/^Send \w+ to "prod"\?$/);
    await sending;
    expect(api.sendRequest).not.toHaveBeenCalled();
  });
});

/** A file whose `# @name login` POST is read by a GET's Request variable. */
function chained(): HttpFile {
  const f = fileOf(["POST", "Log in", "https://example.com/login"], ["GET", "Me", "https://example.com/me"]);
  f.requests[0].directives = [{ name: "name", value: "login" }];
  f.requests[1].headers.items = [{ name: "X-Token", value: "{{login.response.body.$.token}}", enabled: true }];
  return f;
}

describe("Request variables", () => {
  beforeEach(() => {
    app.envName = null;
    app.envSet = null;
    app.envFolders = [];
    api.sendRequest.mockResolvedValue({ id: "r1", status: 200 } as HttpResponse);
  });

  it("send and preview name the file's named requests, so the Session's exchanges are read", async () => {
    const [, me] = await openAll(chained());
    await app.send(me.id);
    await app.preview(me);
    expect(api.sendRequest.mock.lastCall![0].requestNames).toEqual(["login"]);
    expect(api.previewRequest.mock.lastCall![0].requestNames).toEqual(["login"]);
  });

  it("Send first opens the named request and sends it, never the request that asked", async () => {
    const f = chained();
    readHttpFile.mockResolvedValueOnce(f);
    await app.openRequest(PATH, { index: 1 });
    const me = app.activeTab!;

    await app.sendFirst(me.id, "login");

    expect(api.sendRequest).toHaveBeenCalledTimes(1);
    expect(api.sendRequest.mock.lastCall![0].request.url).toBe("https://example.com/login");
    expect(app.requestFor(app.activeTab!)?.name).toBe("Log in");
    expect(app.runs[app.activeTab!.id]?.response?.id).toBe("r1");
  });

  it("a named request's send changes the Session, so views reading it ask again", async () => {
    const [login, me] = await openAll(chained());
    const before = app.sessionVersion;
    await app.send(me.id);
    expect(app.sessionVersion).toBe(before);
    await app.send(login.id);
    expect(app.sessionVersion).toBe(before + 1);
  });

  it("Send first does nothing when no request in the file has that name any more", async () => {
    const [, me] = await openAll(chained());
    await app.sendFirst(me.id, "gone");
    expect(api.sendRequest).not.toHaveBeenCalled();
  });
});

// #137: scripts run only in a Trusted workspace, asked the first time a send would run one.
describe("workspace trust", () => {
  const HANDLER = '> {% client.test("ok", () => {}); %}';

  beforeEach(() => {
    app.root = "/ws";
    app.settings = { theme: "dark", recentWorkspaces: [], environments: {}, environmentSettings: {}, trustedWorkspaces: [] } as unknown as AppSettings;
    app.envName = null;
    app.envSet = { shared: [], environments: [], privateFileIgnored: null };
    app.envFolders = [];
    api.sendRequest.mockResolvedValue({ id: "r1", status: 200, tests: [] } as unknown as HttpResponse);
    api.trustWorkspace.mockResolvedValue(["/ws"]);
    api.revokeWorkspaceTrust.mockResolvedValue([]);
  });

  async function tabWith(handler: string | null) {
    const f = fileOf(["GET", "Req", "https://api.example.com/books"]);
    f.requests[0].responseHandler = handler;
    const [tab] = await openAll(f);
    return tab;
  }

  const skipped = (call: number) => api.sendRequest.mock.calls[call][0].skipScripts;

  it("asks before running a handler in an untrusted workspace, with Trust and run, Send without scripts and Cancel", async () => {
    const tab = await tabWith(HANDLER);
    const sending = app.send(tab.id);
    await vi.waitFor(() => expect(app.dialog).not.toBeNull());
    expect(app.dialog!.buttons.map((b) => b.label)).toEqual(["Cancel", "Send without scripts", "Trust and run"]);
    expect(app.dialog!.buttons.find((b) => b.focus)?.value).toBe("cancel");
    expect(app.dialog!.message).toMatch(/\/ws/);
    app.closeDialog("cancel");
    await sending;
    expect(api.sendRequest).not.toHaveBeenCalled();
    expect(app.runs[tab.id]).toBeUndefined();
  });

  it("Trust and run trusts the workspace in the shell, sends with scripts, and never asks again", async () => {
    const tab = await tabWith(HANDLER);
    const sending = app.send(tab.id);
    await answer("trust");
    await sending;
    expect(api.trustWorkspace).toHaveBeenCalledTimes(1);
    expect(app.settings!.trustedWorkspaces).toEqual(["/ws"]);
    expect(skipped(0)).toBe(false);
    await app.send(tab.id);
    expect(app.dialog).toBeNull();
    expect(skipped(1)).toBe(false);
    expect(api.saveSettings).not.toHaveBeenCalled();
  });

  it("Send without scripts sends without them, and isn't asked again until the workspace is opened again", async () => {
    const tab = await tabWith(HANDLER);
    const sending = app.send(tab.id);
    await answer("skip");
    await sending;
    expect(skipped(0)).toBe(true);
    await app.send(tab.id);
    expect(app.dialog).toBeNull();
    expect(skipped(1)).toBe(true);
    expect(api.trustWorkspace).not.toHaveBeenCalled();

    openWorkspace.mockResolvedValue({ root: "/ws", tree: { name: "ws", path: "/ws", isDir: true, children: [] }, gitignoreUpdated: false });
    getSettings.mockResolvedValue(app.settings);
    loadEnvironments.mockResolvedValue({ shared: [], environments: [], privateFileIgnored: null });
    await app.openWorkspace("/ws");
    const again = await tabWith(HANDLER);
    const third = app.send(again.id);
    await answer("cancel");
    await third;
    expect(api.sendRequest).toHaveBeenCalledTimes(2);
  });

  it("never asks in a Trusted workspace", async () => {
    app.settings!.trustedWorkspaces = ["/ws"];
    const tab = await tabWith(HANDLER);
    await app.send(tab.id);
    expect(app.dialog).toBeNull();
    expect(skipped(0)).toBe(false);
  });

  it.each([null, ">> ./saved.json"])("never asks for a request without a script (%s)", async (handler) => {
    const tab = await tabWith(handler);
    await app.send(tab.id);
    expect(app.dialog).toBeNull();
    expect(api.sendRequest).toHaveBeenCalledTimes(1);
  });

  it("revoking trust goes through the shell and asks again on the next send", async () => {
    app.settings!.trustedWorkspaces = ["/ws"];
    await app.revokeTrust("/ws");
    expect(api.revokeWorkspaceTrust).toHaveBeenCalledWith("/ws");
    expect(app.settings!.trustedWorkspaces).toEqual([]);
    const tab = await tabWith(HANDLER);
    const sending = app.send(tab.id);
    await answer("cancel");
    await sending;
    expect(api.sendRequest).not.toHaveBeenCalled();
  });

  it("a send the shell refuses as untrusted forgets the trust this page thought it had", async () => {
    app.settings!.trustedWorkspaces = ["/ws"];
    api.sendRequest.mockRejectedValueOnce({ kind: "untrustedWorkspace", message: "not trusted", details: null });
    const tab = await tabWith(HANDLER);
    await app.send(tab.id);
    expect(app.runs[tab.id].error?.kind).toBe("untrustedWorkspace");
    expect(app.settings!.trustedWorkspaces).toEqual([]);
  });

  /** `chained()` with a handler on Me, which reads `login`. The Session has no exchange for `login`. */
  function chainedWithHandler(order: "login first" | "reader first" = "login first"): HttpFile {
    const f = chained();
    f.requests[1].responseHandler = HANDLER;
    if (order === "reader first") f.requests.reverse();
    api.exchangeShape.mockResolvedValue(null);
    app.sessionVersion++; // so no shape read before is used
    app.runner = null;
    return f;
  }

  it("never asks for a send blocked by an unsent request: the shell reports the block", async () => {
    const [, me] = await openAll(chainedWithHandler());
    const unsent = { kind: "unsentRequest", message: "Send `login` first", details: { names: ["login"] } };
    api.sendRequest.mockRejectedValueOnce(unsent);

    await app.send(me.id);

    expect(app.dialog).toBeNull();
    expect(api.exchangeShape).toHaveBeenCalledWith(PATH, "login");
    expect(skipped(0)).toBe(false);
    expect(app.runs[me.id].error?.kind).toBe("unsentRequest");
  });

  it("asks for a send whose Request variables read a request already sent", async () => {
    const [, me] = await openAll(chainedWithHandler());
    api.exchangeShape.mockResolvedValue({ received: "", status: 200, response: { headers: [], body: null }, request: { headers: [], body: null } });
    app.sessionVersion++; // `login` was sent since
    const sending = app.send(me.id);
    await answer("cancel");
    await sending;
    expect(api.sendRequest).not.toHaveBeenCalled();
  });

  it("never asks for a run whose only scripts are in requests blocked as unsent", async () => {
    await openAll(chainedWithHandler("reader first"));
    api.runRequests.mockResolvedValue({ cancelled: false, requests: [] });

    await app.runFile(PATH);

    expect(app.dialog).toBeNull();
    expect(api.runRequests.mock.calls[0][0].options.skipScripts).toBe(false);
  });

  it("asks for a run whose scripted request reads one sent earlier in the run", async () => {
    await openAll(chainedWithHandler("login first"));
    api.runRequests.mockResolvedValue({ cancelled: false, requests: [] });
    const running = app.runFile(PATH);
    await answer("cancel");
    await running;
    expect(api.runRequests).not.toHaveBeenCalled();
  });
});

describe("test markers", () => {
  const pass = (name: string): TestResult => ({ name, passed: true, message: null });
  const fail = (name: string): TestResult => ({ name, passed: false, message: "nope" });
  const responding = (id: string, tests: TestResult[]) =>
    api.sendRequest.mockResolvedValueOnce({ id, status: 200, tests, logs: [] } as unknown as HttpResponse);

  beforeEach(() => {
    app.settings = { theme: "dark", recentWorkspaces: [], environments: {}, environmentSettings: {}, trustedWorkspaces: [] } as unknown as AppSettings;
    app.envName = null;
    app.clearTestMarks();
  });

  it("are green when every test of the latest send passed, red when any failed", async () => {
    const [list, create] = await openAll(fileOf(["GET", "List", "https://x/books"], ["POST", "Create", "https://x/books"]));
    responding("r1", [pass("a"), pass("b")]);
    await app.send(list.id);
    responding("r2", [pass("a"), fail("Response handler")]);
    await app.send(create.id);
    expect(app.testMark(list.key)).toBe("passed");
    expect(app.testMark(create.key)).toBe("failed");

    responding("r3", [fail("a")]);
    await app.send(list.id);
    expect(app.testMark(list.key)).toBe("failed");
  });

  it("go away when the latest send had no tests or failed, and stay when it was cancelled", async () => {
    const [tab] = await openAll(fileOf(["GET", "List", "https://x/books"]));
    responding("r1", [pass("a")]);
    await app.send(tab.id);
    responding("r2", []);
    await app.send(tab.id);
    expect(app.testMark(tab.key)).toBeUndefined();

    responding("r3", [pass("a")]);
    await app.send(tab.id);
    api.sendRequest.mockRejectedValueOnce({ kind: "refused", message: "refused", details: null });
    await app.send(tab.id);
    expect(app.testMark(tab.key)).toBeUndefined();

    responding("r4", [fail("a")]);
    await app.send(tab.id);
    let reject!: (e: unknown) => void;
    api.sendRequest.mockReturnValueOnce(new Promise((_, r) => (reject = r)));
    api.cancelRequest.mockImplementationOnce(async () => reject("Request cancelled"));
    const sending = app.send(tab.id);
    await app.cancel(tab.id);
    await sending;
    expect(app.testMark(tab.key)).toBe("failed");
  });

  it("outlast the tab, since they belong to the request", async () => {
    const [tab] = await openAll(fileOf(["GET", "List", "https://x/books"]));
    responding("r1", [pass("a")]);
    await app.send(tab.id);
    app.closeTab(tab.id);
    expect(app.testMark(tab.key)).toBe("passed");
  });

  it("clear with the Session: on opening a workspace, or all at once", async () => {
    const [tab] = await openAll(fileOf(["GET", "List", "https://x/books"]));
    responding("r1", [pass("a")]);
    await app.send(tab.id);
    app.clearTestMarks();
    expect(app.testMark(tab.key)).toBeUndefined();

    responding("r2", [fail("a")]);
    await app.send(tab.id);
    openWorkspace.mockResolvedValue({ root: "/ws", tree: { name: "ws", path: "/ws", isDir: true, children: [] }, gitignoreUpdated: false });
    getSettings.mockResolvedValue(app.settings);
    loadEnvironments.mockResolvedValue({ shared: [], environments: [], privateFileIgnored: null });
    await app.openWorkspace("/ws");
    expect(app.testMark(tab.key)).toBeUndefined();
  });

  it("one request's can be cleared alone", async () => {
    const [list, create] = await openAll(fileOf(["GET", "List", "https://x/books"], ["POST", "Create", "https://x/books"]));
    responding("r1", [pass("a")]);
    await app.send(list.id);
    responding("r2", [pass("a")]);
    await app.send(create.id);
    app.clearTestMark(list.key);
    expect(app.testMark(list.key)).toBeUndefined();
    expect(app.testMark(create.key)).toBe("passed");
  });
});

describe("environment settings", () => {
  beforeEach(() => {
    vi.stubGlobal("document", { documentElement: { dataset: {} } });
    app.root = "/ws";
    app.settings = {
      theme: "dark",
      recentWorkspaces: [],
      environments: {},
      environmentSettings: { "/other": { prod: { production: true } }, "/ws": { gone: { color: "red" } } },
    } as unknown as AppSettings;
    api.saveSettings.mockResolvedValue(undefined);
  });

  it("replace the workspace's, leaving out environments with nothing set and other workspaces alone", async () => {
    expect(await app.saveEnvironmentSettings({ prod: { production: true, color: "red" }, dev: { production: false, color: null } })).toBe(true);
    expect(app.environmentSettings("prod")).toEqual({ production: true, color: "red" });
    expect(app.environmentSettings("dev")).toEqual({});
    expect(app.environmentSettings("gone")).toEqual({});
    expect(api.saveSettings.mock.lastCall![0].environmentSettings).toEqual({
      "/other": { prod: { production: true } },
      "/ws": { prod: { production: true, color: "red" } },
    });
  });

  it("carry a matrix column's width to a renamed environment, and drop those of environments gone", async () => {
    app.settings!.envMatrixWidths = {
      "/other": { columns: { local: 300 } },
      "/ws": { variable: 120, columns: { $shared: 180, local: 100, staging: 116 } },
    };
    expect(await app.carryMatrixWidth("local", "dev")).toBe(true);
    // The old name keeps it until saved: another folder may still have a `local`.
    expect(app.matrixWidths()).toEqual({ variable: 120, columns: { $shared: 180, local: 100, staging: 116, dev: 100 } });
    expect(await app.carryMatrixWidth("qa", "test")).toBe(true);
    expect(app.matrixWidths().columns.test).toBeUndefined();

    expect(await app.keepMatrixWidths(["dev"])).toBe(true);
    expect(api.saveSettings.mock.lastCall![0].envMatrixWidths).toEqual({
      "/other": { columns: { local: 300 } },
      "/ws": { variable: 120, columns: { $shared: 180, dev: 100 } },
    });
  });

  it("list the workspace's environments in its order, then the ones it doesn't include in first-found order", () => {
    const env = (name: string) => ({ name, variables: [] });
    app.envSet = { shared: [], environments: [env("local"), env("staging"), env("prod")], privateFileIgnored: null };
    app.envFolders = [{ dir: "api", set: { shared: [], environments: [env("qa"), env("local")], privateFileIgnored: null } }];
    app.settings!.envOrder = { "/other": ["qa", "local"], "/ws": ["prod", "gone", "local"] };
    expect(app.envNames).toEqual(["prod", "local", "staging", "qa"]);
    app.settings!.envOrder = {};
    expect(app.envNames).toEqual(["local", "staging", "prod", "qa"]);
  });

  it("save the workspace's order, keeping names missing from the files and other workspaces' orders", async () => {
    app.settings!.envOrder = { "/other": ["qa", "local"], "/ws": ["local"] };
    expect(await app.saveEnvironmentOrder(["prod", "gone", "local"])).toBe(true);
    expect(app.environmentOrder()).toEqual(["prod", "gone", "local"]);
    expect(api.saveSettings.mock.lastCall![0].envOrder).toEqual({ "/other": ["qa", "local"], "/ws": ["prod", "gone", "local"] });
    // The Production mark and colour are kept apart from it.
    expect(api.saveSettings.mock.lastCall![0].environmentSettings).toEqual({ "/other": { prod: { production: true } }, "/ws": { gone: { color: "red" } } });
  });

  it("keep a name missing from the files in its place until an order without it is saved", async () => {
    const env = (name: string) => ({ name, variables: [] });
    app.envFolders = [];
    app.envSet = { shared: [], environments: [env("local"), env("staging")], privateFileIgnored: null };
    expect(await app.saveEnvironmentOrder(["staging", "qa", "local"])).toBe(true);
    expect(app.envNames).toEqual(["staging", "local"]);
    // `qa` reappears in the files (another branch): back in its place.
    app.envSet = { shared: [], environments: [env("local"), env("staging"), env("qa")], privateFileIgnored: null };
    expect(app.envNames).toEqual(["staging", "qa", "local"]);
    // Deleted in the dialog: the saved order drops it, so a `qa` that comes back goes last.
    expect(await app.saveEnvironmentOrder(["staging", "local"])).toBe(true);
    expect(api.saveSettings.mock.lastCall![0].envOrder["/ws"]).toEqual(["staging", "local"]);
    expect(app.envNames).toEqual(["staging", "local", "qa"]);
  });

  it("start an order for a workspace that has none, and report a failed save", async () => {
    expect(app.environmentOrder()).toEqual([]);
    api.saveSettings.mockRejectedValueOnce(new Error("disk full"));
    expect(await app.saveEnvironmentOrder(["b", "a"])).toBe(false);
    expect(await app.saveEnvironmentOrder(["b", "a"])).toBe(true);
    expect(api.saveSettings.mock.lastCall![0].envOrder).toEqual({ "/ws": ["b", "a"] });
  });

  it("give the selected environment's colour, ignoring names outside the palette", () => {
    app.settings!.environmentSettings["/ws"] = { a: { color: "green" }, b: { color: "#123456" } };
    app.envName = "a";
    expect(app.envColor).toBe("green");
    app.envName = "b";
    expect(app.envColor).toBeNull();
    app.envName = null;
    expect(app.envColor).toBeNull();
  });
});

describe("find usages", () => {
  const usage = (index: number, name: string, url: string): Usage => ({
    kind: "request",
    path: PATH,
    index,
    name,
    method: "GET",
    url,
    field: { kind: "header", index: 0, name: "Authorization", part: "value" },
    disabled: false,
    start: 7,
    end: 16,
  });

  it("searches open documents as they are on screen and lists what the backend found", async () => {
    const [list] = await openAll(fileOf(["GET", "List", "https://x/books"]));
    app.requestFor(list)!.url = "{{host}}/books"; // unsaved
    findUsages.mockResolvedValue([usage(0, "List", "{{host}}/books")]);

    await app.findUsages("host");

    const [name, open] = findUsages.mock.lastCall!;
    expect(name).toBe("host");
    expect(open).toHaveLength(1);
    expect(open[0].path).toBe(PATH);
    expect(open[0].file.requests[0].url).toBe("{{host}}/books");
    expect(app.usages).toEqual({ name: "host", usages: [usage(0, "List", "{{host}}/books")] });
  });

  it("keeps only the latest search when two overlap", async () => {
    findUsages.mockImplementationOnce(() => later(30, [usage(0, "Old", "x")])).mockImplementationOnce(() => later(5, []));
    const first = app.findUsages("a");
    await app.findUsages("b");
    await first;
    expect(app.usages).toEqual({ name: "b", usages: [] });
  });

  it("opens a usage's request on the field that holds it, even after unsaved edits moved it", async () => {
    const [list] = await openAll(fileOf(["GET", "List", "https://x/books"], ["GET", "Get", "https://x/books/1"]));
    await app.duplicateRequest(PATH, list.key); // "Get" moves to index 2
    const u = usage(1, "Get", "https://x/books/1");

    await app.openUsage(u);

    expect(app.requestFor(app.activeTab)?.name).toBe("Get");
    expect(app.fieldWanted).toEqual({ tabId: app.activeTabId, field: { kind: "header", index: 0, name: "Authorization", part: "value" } });
  });

  it("opens a File variable's row in its file's request Settings", async () => {
    readHttpFile.mockResolvedValueOnce(fileOf(["GET", "List", "https://x/books"]));

    await app.openUsage({ kind: "fileVariable", path: PATH, index: 0, name: "base", start: 0, end: 8 });

    expect(app.requestFor(app.activeTab)?.name).toBe("List");
    expect(app.requestSettingsFor).toBe(app.activeTabId);
    expect(app.definitionWanted).toEqual({ kind: "file", name: "base" });
  });

  it("opens an environment value's row in the Environments modal, on the folder of its env file", async () => {
    app.root = "/ws";
    await app.openUsage({ kind: "environment", path: "/ws/http-client.env.json", env: "dev", name: "url", secret: false, start: 0, end: 8 });

    expect(app.modal).toBe("env");
    expect(app.definitionWanted).toEqual({ kind: "env", env: "dev", name: "url", dir: "" });

    // One in a nested folder's file opens that folder's environments.
    await app.openUsage({ kind: "environment", path: "/ws/api/users/http-client.private.env.json", env: "dev", name: "token", secret: true, start: 0, end: 8 });
    expect(app.definitionWanted).toEqual({ kind: "env", env: "dev", name: "token", dir: "api/users" });
  });
});

describe("Edit on a File variable declared in a request", () => {
  it("shows the declaring request's .http source at that @name line: the request's own, else the last one in the file", async () => {
    const f = fileOf(["GET", "List", "https://x/books"], ["GET", "Get", "https://x/books/1"], ["GET", "Other", "https://x/o"]);
    f.requests[0].variables = [{ name: "id", value: "1" }, { name: "page", value: "1" }];
    f.requests[1].variables = [{ name: "page", value: "2" }];
    f.requests[2].variables = [{ name: "page", value: "3" }, { name: "size", value: "9" }];
    const [list] = await openAll(f);
    app.activeTabId = list.id;

    // List's own @page wins for List.
    await app.editDefinition(list.id, { kind: "request", name: "page" });
    expect(app.activeTabId).toBe(list.id);
    expect(app.fieldWanted).toEqual({ tabId: list.id, field: { kind: "variable", index: 1, name: "page" } });

    // @size is only Other's: its tab comes forward on that line.
    await app.editDefinition(list.id, { kind: "request", name: "size" });
    expect(app.requestFor(app.activeTab)?.name).toBe("Other");
    expect(app.fieldWanted).toEqual({ tabId: app.activeTabId, field: { kind: "variable", index: 1, name: "size" } });
  });
});

describe("renaming a variable", () => {
  const OTHER = "/ws/api/authors.http";
  const envSet = (): EnvironmentSet => ({
    shared: [],
    environments: [
      { name: "dev", variables: [{ name: "token", value: "t", secret: true }, { name: "auth", value: "Bearer {{token}}", secret: false }] },
    ],
    privateFileIgnored: true,
  });
  const inUrl = (path: string, index: number, name: string, url: string): Usage => ({
    kind: "request",
    path,
    index,
    name,
    method: "GET",
    url,
    field: { kind: "url" },
    disabled: false,
    start: 0,
    end: 9,
  });

  beforeEach(() => {
    app.root = "/ws";
    app.envSet = envSet();
    saveEnvironments.mockResolvedValue({ gitignoreUpdated: false });
    loadEnvironments.mockImplementation(async () => structuredClone(saveEnvironments.mock.lastCall![0]));
    saveHttpFile.mockImplementation(async (_path: string, f: HttpFile) => structuredClone(f));
  });

  /** Renames `token` to `apiToken` through the form, as the user would. */
  async function rename(usages: Usage[] | null) {
    const done = app.renameVariable("token");
    expect(app.renaming?.name).toBe("token");
    app.closeRenaming({ name: "apiToken", usages });
    return done;
  }

  it("without updating references, renames it in every environment and touches no .http file", async () => {
    expect(await rename(null)).toBe(true);

    expect(saveEnvironments).toHaveBeenCalledWith({
      ...envSet(),
      environments: [
        { name: "dev", variables: [{ name: "apiToken", value: "t", secret: true }, { name: "auth", value: "Bearer {{token}}", secret: false }] },
      ],
    }, "");
    expect(app.envSet?.environments[0].variables[0].name).toBe("apiToken");
    expect(saveHttpFile).not.toHaveBeenCalled();
    expect(readHttpFile).not.toHaveBeenCalled();
  });

  it("updating references saves files that had no unsaved edits, and only renames in memory in one that had", async () => {
    // books.http is open with an unsaved edit; authors.http isn't open.
    const [list] = await openAll(fileOf(["GET", "List", "{{token}}/books"], ["GET", "Get", "https://x/1"]));
    app.requestFor(list)!.name = "List all"; // unsaved
    readHttpFile.mockResolvedValueOnce(fileOf(["GET", "Authors", "{{token}}/authors"]));

    expect(
      await rename([
        inUrl(PATH, 0, "List all", "{{token}}/books"),
        inUrl(OTHER, 0, "Authors", "{{token}}/authors"),
        { kind: "environment", path: "/ws/http-client.env.json", env: "dev", name: "auth", secret: false, start: 7, end: 16 },
      ]),
    ).toBe(true);

    expect(saveEnvironments.mock.lastCall![0].environments[0].variables).toEqual([
      { name: "apiToken", value: "t", secret: true },
      { name: "auth", value: "Bearer {{apiToken}}", secret: false },
    ]);
    expect(saveHttpFile).toHaveBeenCalledTimes(1);
    const [path, saved] = saveHttpFile.mock.lastCall!;
    expect(path).toBe(OTHER);
    expect(saved.requests[0].url).toBe("{{apiToken}}/authors");
    expect(app.isDocDirty(OTHER)).toBe(false);
    // The open file has the rename on screen, and is still unsaved.
    expect(app.docs[PATH].file.requests.map((r) => r.url)).toEqual(["{{apiToken}}/books", "https://x/1"]);
    expect(app.isDocDirty(PATH)).toBe(true);
    expect(app.toasts.at(-1)?.message).toBe("Renamed token to apiToken in every environment and 2 files. books.http had unsaved edits, so it was left unsaved.");
  });

  it("in a nested folder's environments: renames in that folder's files only, with only its env values' references", async () => {
    const apiPair = (): EnvironmentSet => ({
      shared: [],
      environments: [{ name: "dev", variables: [{ name: "token", value: "api-t", secret: true }, { name: "url", value: "{{token}}", secret: false }] }],
      privateFileIgnored: true,
    });
    loadEnvironments.mockImplementation(async (dir?: string) => (dir === "api" ? apiPair() : envSet()));
    const done = app.renameVariable("token", "api");
    app.closeRenaming({
      name: "apiToken",
      usages: [
        // The root's auth uses the root's token: not this folder's to rename.
        { kind: "environment", path: "/ws/http-client.env.json", env: "dev", name: "auth", secret: false, start: 7, end: 16 },
        { kind: "environment", path: "/ws/api/http-client.env.json", env: "dev", name: "url", secret: false, start: 0, end: 9 },
      ],
    });
    expect(await done).toBe(true);

    expect(saveEnvironments.mock.calls).toEqual([
      [
        {
          ...apiPair(),
          environments: [{ name: "dev", variables: [{ name: "apiToken", value: "api-t", secret: true }, { name: "url", value: "{{apiToken}}", secret: false }] }],
        },
        "api",
      ],
    ]);
    expect(app.toasts.at(-1)?.message).toBe("Renamed token to apiToken in every environment of api/.");
  });

  describe("with env files in folders below (ADR-0004: the nearest folder wins)", () => {
    const pair = (token: boolean): EnvironmentSet => ({
      shared: [],
      environments: [{ name: "dev", variables: token ? [{ name: "token", value: "own", secret: true }] : [{ name: "host", value: "h", secret: false }] }],
      privateFileIgnored: true,
    });
    const files: Record<string, HttpFile> = {
      "/ws/a.http": fileOf(["GET", "A", "{{token}}/a"]),
      "/ws/api/b.http": fileOf(["GET", "B", "{{token}}/b"]),
      "/ws/api/v2/c.http": fileOf(["GET", "C", "{{token}}/c"]),
      "/ws/web/d.http": fileOf(["GET", "D", "{{token}}/d"]),
    };
    const usages = Object.entries(files).map(([path, f]) => inUrl(path, 0, f.requests[0].name, f.requests[0].url));

    beforeEach(() => {
      // api/ has env files defining token, web/ has some that don't.
      app.envFolders = [
        { dir: "api", set: pair(true) },
        { dir: "web", set: pair(false) },
      ];
      loadEnvironments.mockImplementation(async (dir?: string) =>
        dir === "api" ? pair(true) : dir === "web" ? pair(false) : structuredClone(saveEnvironments.mock.lastCall?.[0] ?? envSet()),
      );
      readHttpFile.mockImplementation(async (path: string) => structuredClone(files[path]));
      findUsages.mockResolvedValue(usages);
    });

    it("renaming the root's variable rewrites only files that don't get the name from a nearer folder", async () => {
      expect(await rename(usages)).toBe(true);
      expect(saveHttpFile.mock.calls.map(([path, f]) => [path, f.requests[0].url])).toEqual([
        ["/ws/a.http", "{{apiToken}}/a"],
        ["/ws/web/d.http", "{{apiToken}}/d"],
      ]);
    });

    it("renaming a folder's variable rewrites only files in or below it", async () => {
      const done = app.renameVariable("token", "api");
      app.closeRenaming({ name: "apiToken", usages });
      expect(await done).toBe(true);
      expect(saveEnvironments.mock.calls.map(([, dir]) => dir)).toEqual(["api"]);
      expect(saveHttpFile.mock.calls.map(([path]) => path)).toEqual(["/ws/api/b.http", "/ws/api/v2/c.http"]);
    });

    it("the form is given that folder's env files (for the name check) and exactly the references that change", async () => {
      const done = app.renameVariable("token", "web");
      expect(app.renaming).toMatchObject({ name: "token", dir: "web" });
      const plan = await app.renamePlan("token", "web");
      expect(plan.pair).toEqual(pair(false));
      expect(plan.usages.map((u) => u.path)).toEqual(["/ws/web/d.http"]);
      app.closeRenaming(null);
      await done;
    });
  });

  it("cancelling the form changes nothing", async () => {
    const done = app.renameVariable("token");
    app.closeRenaming(null);
    expect(await done).toBe(false);
    expect(saveEnvironments).not.toHaveBeenCalled();
  });

  it("stops before touching any file if the environments can't be saved", async () => {
    saveEnvironments.mockRejectedValue("disk full");
    expect(await rename([inUrl(OTHER, 0, "Authors", "{{token}}/authors")])).toBe(false);
    expect(readHttpFile).not.toHaveBeenCalled();
    expect(app.toasts.at(-1)?.message).toBe("Could not save environments: disk full");
  });
});

describe("Prompt variables", () => {
  /** A stand-in for the shell's Session: prompt answers by request key. */
  let session: Map<string, Record<string, string>>;
  /** The answers the Session held for each sent request, in order. */
  let sentAnswers: Record<string, string>[];
  beforeEach(() => {
    app.root = "/ws";
    app.settings = null;
    app.envName = null;
    session = new Map();
    sentAnswers = [];
    api.promptAnswers.mockImplementation(async (key: string) => ({ ...session.get(key) }));
    api.answerPrompts.mockImplementation(async (key: string, answers: Record<string, string>) => {
      session.set(key, { ...session.get(key), ...answers });
    });
    api.forgetPromptAnswers.mockImplementation(async (key: string) => session.delete(key));
    api.sendRequest.mockImplementation(async (args: { requestKey: string }) => {
      sentAnswers.push({ ...session.get(args.requestKey) });
      return { id: "r1", status: 200 } as HttpResponse;
    });
  });

  /** A tab on a POST that declares `otp` (with help text) and `password`. */
  async function promptingTab() {
    const f = fileOf(["GET", "Login", "https://api.example.com/login?otp={{otp}}"]);
    f.requests[0].directives = [
      { name: "prompt", value: "otp Your one-time password" },
      { name: "prompt", value: "password" },
    ];
    const [tab] = await openAll(f);
    return tab;
  }
  const sentPrompts = (call = 0) => sentAnswers[call];

  it("asks once for all of them, in order, with their descriptions and masking, then sends with the values", async () => {
    const tab = await promptingTab();
    const sending = app.send(tab.id);
    await vi.waitFor(() => expect(app.dialog).not.toBeNull());
    expect(app.dialog!.fields).toEqual([
      { label: "otp", help: "Your one-time password", masked: false, value: "" },
      { label: "password", help: "", masked: true, value: "" },
    ]);
    expect(api.sendRequest).not.toHaveBeenCalled();
    app.closeDialog("send", "", ["123456", "s3cret"]);
    await sending;
    expect(api.sendRequest).toHaveBeenCalledTimes(1);
    expect(sentPrompts()).toEqual({ otp: "123456", password: "s3cret" });
  });

  it("cancelling the form cancels the send", async () => {
    const tab = await promptingTab();
    const sending = app.send(tab.id);
    await answer("cancel");
    await sending;
    expect(api.sendRequest).not.toHaveBeenCalled();
    expect(app.runs[tab.id]).toBeUndefined();
    expect(await app.promptAnswers(tab)).toEqual({});
  });

  it("remembers the values: a second send, or one after reopening the tab, doesn't ask again", async () => {
    const tab = await promptingTab();
    const first = app.send(tab.id);
    await vi.waitFor(() => expect(app.dialog).not.toBeNull());
    app.closeDialog("send", "", ["123456", "s3cret"]);
    await first;

    await app.send(tab.id);
    await app.closeTab(tab.id);
    await app.openRequest(PATH, { index: 0 });
    await app.send(app.activeTabId!);
    expect(app.dialog).toBeNull();
    expect(api.sendRequest).toHaveBeenCalledTimes(3);
    expect(sentPrompts(2)).toEqual({ otp: "123456", password: "s3cret" });
  });

  it("asks only for prompts without a remembered value, and again for all after forgetting", async () => {
    const tab = await promptingTab();
    const first = app.send(tab.id);
    await vi.waitFor(() => expect(app.dialog).not.toBeNull());
    app.closeDialog("send", "", ["123456", "s3cret"]);
    await first;

    app.requestFor(tab)!.directives.push({ name: "prompt", value: "user Who to log in as" });
    const second = app.send(tab.id);
    await vi.waitFor(() => expect(app.dialog).not.toBeNull());
    expect(app.dialog!.fields!.map((f) => f.label)).toEqual(["user"]);
    app.closeDialog("send", "", ["ann"]);
    await second;
    expect(sentPrompts(1)).toEqual({ otp: "123456", password: "s3cret", user: "ann" });

    await app.forgetPrompts(tab);
    expect(await app.promptAnswers(tab)).toEqual({});
    const third = app.send(tab.id);
    await vi.waitFor(() => expect(app.dialog).not.toBeNull());
    expect(app.dialog!.fields!.map((f) => f.label)).toEqual(["otp", "password", "user"]);
    app.closeDialog("cancel");
    await third;
  });

  it("are remembered per request", async () => {
    const f = fileOf(["GET", "A", "https://x/a"], ["GET", "B", "https://x/b"]);
    for (const r of f.requests) r.directives = [{ name: "prompt", value: "otp" }];
    const [a, b] = await openAll(f);
    const first = app.send(a.id);
    await vi.waitFor(() => expect(app.dialog).not.toBeNull());
    app.closeDialog("send", "", ["1"]);
    await first;
    const second = app.send(b.id);
    await vi.waitFor(() => expect(app.dialog).not.toBeNull());
    app.closeDialog("cancel");
    await second;
    expect(api.sendRequest).toHaveBeenCalledTimes(1);
  });

  it("are kept in the Session, which the send and the resolved preview read by the request's key", async () => {
    const tab = await promptingTab();
    api.previewRequest.mockResolvedValue(null);
    const sending = app.send(tab.id);
    await vi.waitFor(() => expect(app.dialog).not.toBeNull());
    app.closeDialog("send", "", ["1", "2"]);
    await sending;
    expect(api.answerPrompts).toHaveBeenCalledWith(tab.key, { otp: "1", password: "2" });
    expect(api.sendRequest.mock.calls[0][0]).toMatchObject({ requestKey: tab.key });
    expect(api.sendRequest.mock.calls[0][0]).not.toHaveProperty("promptValues");
    await app.preview(tab);
    expect(api.previewRequest.mock.calls[0][0]).toMatchObject({ requestKey: tab.key });
  });

  it("a request without prompts is sent at once, without asking the Session", async () => {
    readHttpFile.mockResolvedValueOnce(fileOf(["GET", "Plain", "https://x"]));
    await app.openRequest("/ws/api/plain.http", { index: 0 });
    void app.send(app.activeTabId!);
    expect(app.runs[app.activeTabId!]?.loading).toBe(true);
    expect(api.promptAnswers).not.toHaveBeenCalled();
  });

  it("opening a workspace tells views showing the Session's answers to read them again", async () => {
    openWorkspace.mockResolvedValue({ root: "/other", tree: { name: "other", path: "/other", kind: "dir", children: [] }, gitignoreUpdated: false });
    getSettings.mockResolvedValue(null);
    loadEnvironments.mockResolvedValue({ shared: [], environments: [], privateFileIgnored: null });
    const before = app.sessionVersion;
    await app.openWorkspace("/other");
    expect(app.sessionVersion).not.toBe(before);
  });
});

describe("what Request variable completion reads from the Session", () => {
  const login = (status: number): ExchangeShape => ({
    received: "2026-11-13T10:02:03.000Z",
    status,
    response: { headers: ["X-Token"], body: { keys: [["token", {}]] } },
    request: { headers: [], body: null },
  });

  it("reads a named request's latest exchange once, then again after the Session changes", async () => {
    api.exchangeShape.mockResolvedValueOnce(null).mockResolvedValueOnce(login(201));
    api.sendRequest.mockResolvedValue({ id: "r1", status: 201 } as HttpResponse);
    const f = fileOf(["POST", "Login", "https://api.example.com/login"]);
    f.requests[0].directives = [{ name: "name", value: "login" }];
    const [tab] = await openAll(f);

    expect(await app.exchangeShape(PATH, "login")).toBeNull();
    expect(await app.exchangeShape(PATH, "login")).toBeNull();
    expect(api.exchangeShape).toHaveBeenCalledTimes(1);
    expect(api.exchangeShape).toHaveBeenCalledWith(PATH, "login");

    await app.send(tab.id);
    expect(await app.exchangeShape(PATH, "login")).toMatchObject({ status: 201 });
    expect(api.exchangeShape).toHaveBeenCalledTimes(2);
  });

  it("offers nothing when the Session can't be read", async () => {
    api.exchangeShape.mockRejectedValueOnce("gone");
    expect(await app.exchangeShape("/ws/unreadable.http", "login")).toBeNull();
  });
});

describe("the Session panel", () => {
  beforeEach(() => {
    app.root = "/ws";
    app.settings = null;
    app.envName = null;
    api.sendRequest.mockResolvedValue({ id: "r1", status: 200 } as HttpResponse);
  });

  it("a response that set cookies tells views showing the Session to read it again", async () => {
    const [tab] = await openAll(fileOf(["GET", "Login", "https://x/login"]));
    const setCookie = { name: "sid", value: "1" } as HttpResponse["cookies"][number];
    api.sendRequest.mockResolvedValueOnce({ id: "r1", status: 200, cookies: [setCookie] } as HttpResponse);
    const before = app.sessionVersion;
    await app.send(tab.id);
    expect(app.sessionVersion).toBe(before + 1);

    api.sendRequest.mockResolvedValueOnce({ id: "r2", status: 200, cookies: [] as HttpResponse["cookies"] } as HttpResponse);
    await app.send(tab.id);
    expect(app.sessionVersion).toBe(before + 1);
  });

  it("deleting a cookie or clearing them asks the shell and tells the panel to read the jar again", async () => {
    let before = app.sessionVersion;
    await app.deleteCookie({ domain: "example.com", path: "/", name: "sid" });
    expect(api.deleteCookie).toHaveBeenCalledWith("example.com", "/", "sid");
    expect(app.sessionVersion).not.toBe(before);

    before = app.sessionVersion;
    await app.clearCookies();
    expect(api.clearCookies).toHaveBeenCalledTimes(1);
    expect(app.sessionVersion).not.toBe(before);
  });

  it("Clear session empties the shell's Session only once the user confirms", async () => {
    const before = app.sessionVersion;
    let clearing = app.clearSession();
    await vi.waitFor(() => expect(app.dialog?.title).toBe("Clear the session?"));
    app.closeDialog("cancel");
    await clearing;
    expect(api.clearSession).not.toHaveBeenCalled();
    expect(app.sessionVersion).toBe(before);

    clearing = app.clearSession();
    await vi.waitFor(() => expect(app.dialog).not.toBeNull());
    app.closeDialog("clear");
    await clearing;
    expect(api.clearSession).toHaveBeenCalledTimes(1);
    expect(app.sessionVersion).not.toBe(before);
  });

  it("Clear session drops every tab's and tree row's test marker, which belong to the Session", async () => {
    app.markTests("k1", [{ name: "ok", passed: true, message: null }]);
    app.markTests("k2", [{ name: "bad", passed: false, message: "no" }]);

    const clearing = app.clearSession();
    await vi.waitFor(() => expect(app.dialog).not.toBeNull());
    app.closeDialog("clear");
    await clearing;

    expect(app.testMark("k1")).toBeUndefined();
    expect(app.testMark("k2")).toBeUndefined();
  });

  describe("Named exchanges", () => {
    const pass = [{ name: "ok", passed: true, message: null }];
    const responding = (id: string) => api.sendRequest.mockResolvedValueOnce({ id, status: 200, tests: pass, logs: [] } as unknown as HttpResponse);
    beforeEach(() => app.clearTestMarks());

    it("removing one asks the shell, drops the marker of the request whose send it was, and has views read the Session again", async () => {
      const [login, me] = await openAll(chained());
      responding("r1");
      await app.send(login.id);
      responding("r2");
      await app.send(me.id);
      const before = app.sessionVersion;

      await app.removeNamedExchange({ file: PATH, name: "login" });

      expect(api.removeNamedExchange).toHaveBeenCalledWith(PATH, "login");
      expect(app.testMark(login.key)).toBeUndefined();
      expect(app.testMark(me.key)).toBe("passed");
      expect(app.sessionVersion).not.toBe(before);
    });

    it("clearing them drops the markers of the named requests' sends only", async () => {
      const [login, me] = await openAll(chained());
      responding("r1");
      await app.send(login.id);
      responding("r2");
      await app.send(me.id);

      await app.clearNamedExchanges();

      expect(api.clearNamedExchanges).toHaveBeenCalledTimes(1);
      expect(app.testMark(login.key)).toBeUndefined();
      expect(app.testMark(me.key)).toBe("passed");
    });

    it("of two requests sharing a name, removing it drops the marker of the one sent last", async () => {
      const f = chained();
      f.requests[1].directives = [{ name: "name", value: "login" }];
      const [first, second] = await openAll(f);
      responding("r1");
      await app.send(first.id);
      responding("r2");
      await app.send(second.id);

      await app.removeNamedExchange({ file: PATH, name: "login" });

      expect(app.testMark(first.key)).toBe("passed");
      expect(app.testMark(second.key)).toBeUndefined();
    });

    it("opening one shows its response in a view of its own, leaving the tab's; closing it releases the copy", async () => {
      const [login] = await openAll(chained());
      responding("r1");
      await app.send(login.id);
      api.openExchange.mockResolvedValueOnce({ id: "x1", status: 200 } as HttpResponse);

      await app.openExchange({ file: PATH, name: "login", status: 200, received: "2026-11-13T09:05:07.000Z" });

      expect(api.openExchange).toHaveBeenCalledWith(PATH, "login");
      const shown = app.shownExchange!;
      expect(shown.entry.name).toBe("login");
      expect(app.runs[shown.tab.id]?.response?.id).toBe("x1");
      expect(app.runs[login.id]?.response?.id).toBe("r1");

      app.closeExchange();
      expect(app.shownExchange).toBeNull();
      expect(app.runs[shown.tab.id]).toBeUndefined();
      expect(api.releaseResponse).toHaveBeenCalledWith("x1");
      expect(api.releaseResponse).not.toHaveBeenCalledWith("r1");
    });

    it("an exchange that's gone by the time it's opened says so", async () => {
      api.openExchange.mockRejectedValueOnce("`login` has no exchange in this Session");
      await app.openExchange({ file: PATH, name: "login", status: 200, received: "2026-11-13T09:05:07.000Z" });
      expect(app.shownExchange).toBeNull();
      expect(app.toasts.map((t) => t.message)).toContain("`login` has no exchange in this Session");
    });
  });

  it("the Session command shows the panel; run again it hides it only with focus in the panel (#195)", () => {
    // No page here: a document with focus nowhere, whose focus marks the command turns on.
    const was = globalThis.document;
    vi.stubGlobal("document", { activeElement: null, documentElement: { toggleAttribute: () => {} } });
    try {
      app.panel = null;
      expect(runCommand("toggle-session")).toBe(true);
      expect(app.panel).toBe("session");
      expect(command("toggle-session").checked?.()).toBe(true);
      // Focus is elsewhere: it focuses the panel's list instead.
      runCommand("toggle-session");
      expect(app.panel).toBe("session");
      app.togglePanel("session", true);
      expect(app.panel).toBeNull();
    } finally {
      vi.stubGlobal("document", was);
    }
  });

  it("hiding a panel hides it wherever focus is, and leaves another panel showing", () => {
    app.panel = "problems";
    app.hidePanel("problems");
    expect(app.panel).toBeNull();
    app.panel = "session";
    app.hidePanel("problems");
    expect(app.panel).toBe("session");
  });
});

describe("per-directory environments", () => {
  const env = (...names: string[]) => names.map((name) => ({ name, variables: [{ name: "host", value: name, secret: false }] }));
  const rootSet = { shared: [], environments: env("dev", "prod"), privateFileIgnored: null };
  const apiSet = { shared: [], environments: env("dev", "prod", "qa"), privateFileIgnored: null };
  const tree = { name: "ws", path: "/ws", kind: "dir" as const, children: [] };
  beforeEach(() => {
    app.root = "/ws";
    app.envName = null;
    app.envFolders = [];
    loadEnvironments.mockResolvedValue(rootSet);
    loadFolderEnvironments.mockResolvedValue([{ dir: "api", set: apiSet }]);
  });

  it("each request takes its own folder's environments, and the picker gets every name in the workspace", async () => {
    await app.loadEnvironments();
    expect(app.envSetFor("/ws/api/users/list.http")).toEqual(apiSet);
    expect(app.envSetFor("/ws/web/home.http")).toEqual(rootSet);
    expect(app.envNames).toEqual(["dev", "prod", "qa"]);
  });

  it("keeps a selected environment only a folder defines, also when the workspace opens", async () => {
    app.envName = "qa";
    await app.loadEnvironments();
    expect(app.envName).toBe("qa");

    getSettings.mockResolvedValue({ environments: { "/ws": "qa" } });
    openWorkspace.mockResolvedValueOnce({ root: "/ws", tree, gitignoreUpdated: false });
    await app.openWorkspace("/ws");
    expect(app.envName).toBe("qa");

    loadFolderEnvironments.mockResolvedValue([]);
    await app.loadEnvironments();
    expect(app.envName).toBeNull();
  });

  it("editing or adding a nested env file, or changing a folder, reloads them", async () => {
    await app.onExternalChange(["/ws/api/users/http-client.private.env.json"]);
    expect(loadFolderEnvironments).toHaveBeenCalledTimes(1);
    expect(app.envFolders).toEqual([{ dir: "api", set: apiSet }]);

    // A folder holding env files that's moved in or deleted is reported as the folder.
    await app.onExternalChange(["/ws/legacy"]);
    expect(loadFolderEnvironments).toHaveBeenCalledTimes(2);

    await app.onExternalChange(["/ws/api/pets.http"]);
    expect(loadFolderEnvironments).toHaveBeenCalledTimes(2);
  });

  it("moving or deleting a folder in the app reloads them (the watcher ignores the app's own changes)", async () => {
    await app.movePath("/ws/api.http", "/ws/v1.http");
    expect(loadFolderEnvironments).not.toHaveBeenCalled();
    await app.movePath("/ws/api", "/ws/v1");
    expect(loadFolderEnvironments).toHaveBeenCalledTimes(1);

    const deleting = app.deleteRows([{ path: "/ws/v1" }]);
    await answer("delete");
    await deleting;
    expect(loadFolderEnvironments).toHaveBeenCalledTimes(2);
  });

  it("a folder's env file that can't be read is reported, and the root's environments still load", async () => {
    loadFolderEnvironments.mockRejectedValueOnce("api/http-client.env.json is not a valid environment file");
    await app.loadEnvironments();
    expect(app.envSet).toEqual(rootSet);
    expect(app.envFolders).toEqual([]);
    expect(app.toasts.map((t) => t.message)).toEqual(["api/http-client.env.json is not a valid environment file"]);
  });
});

describe("Extract to variable", () => {
  beforeEach(() => {
    app.root = "/ws";
    app.settings = null;
    app.envName = null;
    app.envSet = { shared: [], environments: [], privateFileIgnored: true };
    app.closeExtraction(null);
  });

  it("to a File variable: adds an @name line at the top of the file, unsaved, and returns the name", async () => {
    const [tab] = await openAll(fileOf(["GET", "List", "https://api.example.com/books"]));
    const extracting = app.extractVariable(tab.id, "https://api.example.com");
    await vi.waitFor(() => expect(app.extraction).not.toBeNull());
    expect(app.extraction!.value).toBe("https://api.example.com");
    app.closeExtraction({ name: "baseUrl", target: { kind: "file" } });

    expect(await extracting).toBe("baseUrl");
    expect(app.docs[PATH].file.header.variables).toEqual([{ name: "baseUrl", value: "https://api.example.com" }]);
    expect(app.isDocDirty(PATH)).toBe(true);
    expect(saveHttpFile).not.toHaveBeenCalled();
    expect(app.extraction).toBeNull();
  });

  /** Two environments; `staging` already has a Secret. */
  const twoEnvs = () => ({
    shared: [{ name: "version", value: "v1", secret: false }],
    environments: [
      { name: "local", variables: [{ name: "token", value: "dev", secret: false }] },
      { name: "staging", variables: [{ name: "token", value: "s3cret", secret: true }] },
    ],
    privateFileIgnored: true,
  });
  /** Extracts `value` from the tab's request with `choice` and returns what the store returned. */
  async function extract(tabId: string, value: string, choice: ExtractChoice | null) {
    const extracting = app.extractVariable(tabId, value);
    await vi.waitFor(() => expect(app.extraction).not.toBeNull());
    app.closeExtraction(choice);
    return extracting;
  }

  it("to the selected environment: saves it in that environment's env file and reloads the environments", async () => {
    app.envSet = twoEnvs();
    app.envName = "staging";
    api.saveEnvironments.mockResolvedValue({ gitignoreUpdated: false });
    loadEnvironments.mockResolvedValue(twoEnvs());
    const [tab] = await openAll(fileOf(["GET", "List", "https://api.example.com/books"]));

    expect(await extract(tab.id, "https://api.example.com", { name: "baseUrl", target: { kind: "env", env: "staging" } })).toBe("baseUrl");

    const saved = api.saveEnvironments.mock.calls[0][0];
    expect(saved.environments).toEqual([
      { name: "local", variables: [{ name: "token", value: "dev", secret: false }] },
      {
        name: "staging",
        variables: [
          { name: "token", value: "s3cret", secret: true },
          { name: "baseUrl", value: "https://api.example.com", secret: false },
        ],
      },
    ]);
    expect(saved.shared).toEqual([{ name: "version", value: "v1", secret: false }]);
    expect(loadEnvironments).toHaveBeenCalled();
    expect(app.docs[PATH].file.header.variables).toEqual([]);
  });

  it("to all environments: sets the same value in each, replacing a same-named one in place (a Secret stays a Secret)", async () => {
    app.envSet = twoEnvs();
    api.saveEnvironments.mockResolvedValue({ gitignoreUpdated: false });
    loadEnvironments.mockResolvedValue(twoEnvs());
    const [tab] = await openAll(fileOf(["GET", "List", "https://api.example.com/books?key=abc"]));

    expect(await extract(tab.id, "abc", { name: "token", target: { kind: "all" } })).toBe("token");

    expect(api.saveEnvironments.mock.calls[0][0].environments).toEqual([
      { name: "local", variables: [{ name: "token", value: "abc", secret: false }] },
      { name: "staging", variables: [{ name: "token", value: "abc", secret: true }] },
    ]);
    expect(app.toasts.map((t) => t.message)).toContain("Added token to every environment");
  });

  it("returns null when the env files can't be written, or when cancelled, so the field keeps its text", async () => {
    app.envSet = twoEnvs();
    api.saveEnvironments.mockRejectedValue("disk full");
    const [tab] = await openAll(fileOf(["GET", "List", "https://api.example.com/books"]));

    expect(await extract(tab.id, "https://api.example.com", { name: "baseUrl", target: { kind: "env", env: "local" } })).toBeNull();
    expect(app.toasts.map((t) => t.message)).toContain("Could not save environments: disk full");

    expect(await extract(tab.id, "https://api.example.com", null)).toBeNull();
    expect(app.docs[PATH].file.header.variables).toEqual([]);
    expect(app.isDocDirty(PATH)).toBe(false);
  });

  it("from a request in a nested folder: writes to the folders whose env files supply each environment to it", async () => {
    // PATH is in api/. dev's public file is the root's, its private one api/'s; qa is api/'s only.
    const rootPair = () => ({ shared: [], environments: [{ name: "dev", variables: [{ name: "host", value: "h", secret: false }] }], privateFileIgnored: true });
    const apiPair = () => ({
      shared: [],
      environments: [
        { name: "dev", variables: [{ name: "token", value: "old", secret: true }] },
        { name: "qa", variables: [] },
      ],
      privateFileIgnored: true,
    });
    app.envSet = rootPair();
    app.envFolders = [
      {
        dir: "api",
        set: {
          shared: [],
          environments: [
            { name: "dev", source: { public: "", private: "api" }, variables: [{ name: "host", value: "h", secret: false }, { name: "token", value: "old", secret: true }] },
            { name: "qa", source: { public: "api" }, variables: [] },
          ],
          privateFileIgnored: true,
        },
      },
    ];
    loadEnvironments.mockImplementation(async (dir?: string) => (dir === "api" ? apiPair() : rootPair()));
    api.saveEnvironments.mockResolvedValue({ gitignoreUpdated: false });
    const [tab] = await openAll(fileOf(["GET", "List", "https://api.example.com/books?key=abc"]));

    expect(await extract(tab.id, "abc", { name: "token", target: { kind: "all" } })).toBe("token");
    expect(api.saveEnvironments.mock.calls).toEqual([
      [
        {
          shared: [],
          environments: [
            { name: "dev", variables: [{ name: "token", value: "abc", secret: true }] },
            { name: "qa", variables: [{ name: "token", value: "abc", secret: false }] },
          ],
          privateFileIgnored: true,
        },
        "api",
      ],
    ]);

    // A new value of dev goes to the root, whose shareable file supplies dev here.
    api.saveEnvironments.mockClear();
    app.envName = "dev";
    await extract(tab.id, "https://api.example.com", { name: "baseUrl", target: { kind: "env", env: "dev" } });
    expect(api.saveEnvironments.mock.calls[0][1]).toBe("");
    expect(api.saveEnvironments.mock.calls[0][0].environments[0].variables).toContainEqual({ name: "baseUrl", value: "https://api.example.com", secret: false });
  });

  it("to a File variable that exists: replaces the value of the definition the request uses, adding no line", async () => {
    const f = fileOf(["GET", "A", "https://a.example.com/x"], ["GET", "B", "https://b.example.com/y"]);
    f.header.variables = [{ name: "host", value: "old" }, { name: "id", value: "1" }];
    f.requests[1].variables = [{ name: "host", value: "own" }];
    const [a, b] = await openAll(f);
    const file = () => app.docs[PATH].file;

    await extract(a.id, "https://a.example.com", { name: "host", target: { kind: "file" } });
    expect(file().header.variables).toEqual([{ name: "host", value: "https://a.example.com" }, { name: "id", value: "1" }]);

    // B declares its own @host, which wins over the file's, so that one changes.
    await extract(b.id, "https://b.example.com", { name: "host", target: { kind: "file" } });
    expect(file().requests[1].variables).toEqual([{ name: "host", value: "https://b.example.com" }]);
    expect(file().header.variables[0]).toEqual({ name: "host", value: "https://a.example.com" });
  });
});

describe("Run file", () => {
  /** A stand-in for the shell's Session: prompt answers by request key. */
  let session: Map<string, Record<string, string>>;
  /** What each `run_requests` call reports, by request index; `sent` by default. */
  let reports: (index: number) => RunProgress["state"];
  beforeEach(() => {
    app.root = "/ws";
    app.settings = null;
    app.envName = null;
    app.envSet = null;
    app.envFolders = [];
    app.runner = null;
    session = new Map();
    reports = () => "sent";
    api.promptAnswers.mockImplementation(async (key: string) => ({ ...session.get(key) }));
    api.answerPrompts.mockImplementation(async (key: string, answers: Record<string, string>) => {
      session.set(key, { ...session.get(key), ...answers });
    });
    // Like the shell: each request is reported sending, then as `reports` says.
    api.runRequests.mockImplementation(async ({ runId, selection }: { runId: string; selection: { requests: unknown[] } }) => {
      for (let index = 0; index < selection.requests.length; index++) {
        app.onRunProgress({ runId, index, state: "sending" });
        const state = reports(index);
        if (state === "sent") {
          const response = { id: `r${index}`, status: 200, tests: [{ name: "ok", passed: index !== 1, message: null }] } as HttpResponse;
          app.onRunProgress({ runId, index, state, response, failed: index === 1 });
        } else if (state === "cancelled") {
          app.onRunProgress({ runId, index, state });
          return { cancelled: true };
        }
      }
      return { cancelled: false };
    });
  });

  const sentRequests = () => api.runRequests.mock.calls[0][0].selection.requests as { request: { url: string }; requestKey: string }[];

  it("sends every request of the file in order: an open tab's edits, else the file on disk, marking unsaved edits", async () => {
    const f = fileOf(["GET", "A", "https://example.com/a"], ["POST", "B", "https://example.com/b"]);
    readHttpFile.mockResolvedValueOnce(f);
    await app.openRequest(PATH, { index: 0 });
    app.requestFor(app.activeTab)!.url = "https://example.com/edited";

    await app.runFile(PATH);

    expect(sentRequests().map((r) => r.request.url)).toEqual(["https://example.com/edited", "https://example.com/b"]);
    expect(app.runner!.items.map((i) => [i.name, i.unsaved])).toEqual([
      ["A", true],
      ["B", false],
    ]);
  });

  it("shows each result as it arrives, and marks the requests' tests", async () => {
    await openAll(fileOf(["GET", "A", "https://example.com/a"], ["GET", "B", "https://example.com/b"]));

    await app.runFile(PATH);

    expect(app.panel).toBe("runner");
    expect(app.runner!.running).toBe(false);
    expect(app.runner!.items.map((i) => [i.state, i.response?.id])).toEqual([
      ["passed", "r0"],
      ["failed", "r1"],
    ]);
    expect(app.runner!.items.map((i) => app.testMark(i.key))).toEqual(["passed", "failed"]);
    expect(app.runs).toEqual({}); // a run doesn't replace what the tabs show
  });

  it("a named request's marker goes when the exchange its run recorded is forgotten", async () => {
    const f = fileOf(["GET", "A", "https://example.com/a"], ["GET", "B", "https://example.com/b"]);
    f.requests[0].directives = [{ name: "name", value: "login" }];
    const [a, b] = await openAll(f);
    await app.runFile(PATH);

    await app.removeNamedExchange({ file: PATH, name: "login" });

    expect(app.testMark(a.key)).toBeUndefined();
    expect(app.testMark(b.key)).toBe("failed");
  });

  it("after a stop, shows which requests didn't run", async () => {
    await openAll(fileOf(["GET", "A", "https://example.com/a"], ["GET", "B", "https://example.com/b"], ["GET", "C", "https://example.com/c"]));
    reports = (i) => (i === 1 ? "cancelled" : "sent");

    await app.runFile(PATH);

    expect(app.runner!.items.map((i) => i.state)).toEqual(["passed", "cancelled", "notRun"]);
  });

  it("asks once, up front, for each Prompt variable no request has an answer for", async () => {
    const f = fileOf(["GET", "A", "https://example.com/a?otp={{otp}}"], ["GET", "B", "https://example.com/b?otp={{otp}}"]);
    f.requests[0].directives = [{ name: "prompt", value: "otp One-time code" }];
    f.requests[1].directives = [
      { name: "prompt", value: "otp" },
      { name: "prompt", value: "user" },
    ];
    const [a, b] = await openAll(f);
    session.set(b.key, { user: "ada" });

    const running = app.runFile(PATH);
    await vi.waitFor(() => expect(app.dialog).not.toBeNull());
    expect(app.dialog!.fields!.map((x) => [x.label, x.help])).toEqual([["otp", "One-time code"]]);
    expect(api.runRequests).not.toHaveBeenCalled();
    app.closeDialog("run", "", ["123456"]);
    await running;

    expect(session.get(a.key)).toEqual({ otp: "123456" });
    expect(session.get(b.key)).toEqual({ user: "ada", otp: "123456" });
    expect(sentRequests().map((r) => r.requestKey)).toEqual([a.key, b.key]);
  });

  it("with a Production environment, asks once listing the requests that aren't GET, HEAD or OPTIONS; Cancel runs nothing", async () => {
    app.settings = { environmentSettings: { "/ws": { prod: { production: true } } } } as unknown as AppSettings;
    app.envSet = { shared: [], environments: [{ name: "prod", variables: [] }], privateFileIgnored: null };
    app.envName = "prod";
    await openAll(fileOf(["GET", "List", "https://example.com/a"], ["POST", "Create", "https://example.com/b"], ["DELETE", "Remove", "https://example.com/c"]));

    const running = app.runFile(PATH);
    await vi.waitFor(() => expect(app.dialog).not.toBeNull());
    expect(app.dialog!.message).toMatch(/"prod"/);
    expect(app.dialog!.message).toMatch(/POST Create/);
    expect(app.dialog!.message).toMatch(/DELETE Remove/);
    expect(app.dialog!.message).not.toMatch(/List/);
    expect(app.dialog!.buttons.find((b) => b.focus)?.value).toBe("cancel");
    app.closeDialog("cancel");
    await running;

    expect(api.runRequests).not.toHaveBeenCalled();
    expect(app.dialog).toBeNull();
  });

  it("a new run lets go of the last run's responses", async () => {
    await openAll(fileOf(["GET", "A", "https://example.com/a"]));
    await app.runFile(PATH);
    await app.runFile(PATH);
    expect(api.releaseResponse).toHaveBeenCalledWith("r0");
  });

  it("runs with the workspace's runner options", async () => {
    app.settings = { runnerOptions: { "/ws": { delayMs: 250, stopOnFailure: true }, "/other": { delayMs: 9, stopOnFailure: false } } } as unknown as AppSettings;
    await openAll(fileOf(["GET", "A", "https://example.com/a"]));

    await app.runFile(PATH);

    expect(api.runRequests.mock.calls[0][0].options).toEqual({ skipScripts: false, delayMs: 250, stopOnFailure: true });
  });

  it("Re-run failed runs only the failed requests, in order, as their tabs show them now", async () => {
    const f = fileOf(["GET", "A", "https://example.com/a"], ["GET", "B", "https://example.com/b"], ["GET", "C", "https://example.com/c"]);
    const [, b] = await openAll(f);
    reports = (i) => (i === 2 ? "cancelled" : "sent"); // B fails, C is stopped
    await app.runFile(PATH);
    expect(app.runner!.items.map((i) => i.state)).toEqual(["passed", "failed", "cancelled"]);
    app.requestFor(b)!.url = "https://example.com/fixed";
    reports = () => "sent";

    await app.rerunFailed();

    const rerun = api.runRequests.mock.calls[1][0].selection.requests as { request: { url: string }; requestKey: string }[];
    expect(rerun.map((r) => [r.request.url, r.requestKey])).toEqual([["https://example.com/fixed", b.key]]);
    expect(app.runner!.items.map((i) => [i.name, i.state, i.unsaved])).toEqual([["B", "passed", true]]);
  });
});

describe("Run folder and Run selection", () => {
  // The tree shows api/v2/orders.http before api/books.http, and zoo.http after api/.
  const ORDERS = "/ws/api/v2/orders.http";
  const ZOO = "/ws/zoo.http";
  const files: Record<string, HttpFile> = {};
  beforeEach(() => {
    app.root = "/ws";
    app.settings = null;
    app.envName = null;
    app.envSet = null;
    app.envFolders = [];
    app.runner = null;
    app.expanded = {};
    app.clearTreeSelection();
    app.tree = {
      name: "ws",
      path: "/ws",
      kind: "dir",
      children: [
        {
          name: "api",
          path: "/ws/api",
          kind: "dir",
          children: [
            { name: "v2", path: "/ws/api/v2", kind: "dir", children: [{ name: "orders.http", path: ORDERS, kind: "file" }] },
            { name: "books.http", path: PATH, kind: "file" },
          ],
        },
        { name: "zoo.http", path: ZOO, kind: "file" },
      ],
    };
    files[ORDERS] = fileOf(["GET", "Orders", "https://x/orders"], ["POST", "Order", "https://x/order"]);
    files[PATH] = fileOf(["GET", "Books", "https://x/books"], ["POST", "Book", "https://x/book"]);
    files[ZOO] = fileOf(["GET", "Animals", "https://x/zoo"]);
    readHttpFile.mockImplementation(async (path: string) => structuredClone(files[path]));
    api.promptAnswers.mockResolvedValue({});
    api.runRequests.mockResolvedValue({ cancelled: false });
  });

  const sentUrls = () => (api.runRequests.mock.calls[0][0].selection.requests as { request: { url: string } }[]).map((r) => r.request.url);
  const keyOf = (path: string, name: string) => app.docs[path].file.requests.find((r) => r.name === name)!._key!;
  /** The selected requests (not files or folders) as "file name/request name", for reading. */
  const selected = () => app.selectedRows.filter((r) => r.key !== undefined).map((r) => `${basename(r.path)}/${app.docs[r.path].file.requests.find((q) => q._key === r.key)!.name}`);

  it("Run folder sends every request of every file under it, subfolders included, in the order the tree shows them", async () => {
    await app.openRequest(PATH, { index: 1 });
    app.requestFor(app.activeTab)!.url = "https://x/edited";

    await app.runFolder("/ws/api");

    expect(sentUrls()).toEqual(["https://x/orders", "https://x/order", "https://x/books", "https://x/edited"]);
    expect(app.runner!.title).toBe("api");
    expect(app.runner!.items.map((i) => [i.path, i.name, i.unsaved])).toEqual([
      [ORDERS, "Orders", false],
      [ORDERS, "Order", false],
      [PATH, "Books", false],
      [PATH, "Book", true],
    ]);
  });

  it("Run selection sends exactly the requests picked across files, in tree order, whatever order they were picked in", async () => {
    await Promise.all([app.loadDoc(PATH), app.loadDoc(ZOO), app.loadDoc(ORDERS)]);
    app.selectRow({ path: ZOO, key: keyOf(ZOO, "Animals") }, "toggle");
    app.selectRow({ path: PATH, key: keyOf(PATH, "Book") }, "toggle");
    app.selectRow({ path: ORDERS, key: keyOf(ORDERS, "Orders") }, "toggle");

    await app.runSelection();

    expect(sentUrls()).toEqual(["https://x/orders", "https://x/book", "https://x/zoo"]);
    expect(app.runner!.title).toBe("3 selected requests");
  });

  it("Run selection on a mixed selection sends the picked requests and every request in the picked files and folders, in tree order, each once (#412)", async () => {
    await app.loadDoc(ZOO);
    // Picked bottom-up; the folder and its file aren't loaded or expanded. Animals is picked with its file.
    app.selectRow({ path: ZOO, key: keyOf(ZOO, "Animals") }, "toggle");
    app.selectRow({ path: ZOO }, "toggle");
    app.selectRow({ path: PATH }, "toggle");
    app.selectRow({ path: "/ws/api/v2" }, "toggle");

    await app.runSelection();

    expect(sentUrls()).toEqual(["https://x/orders", "https://x/order", "https://x/books", "https://x/book", "https://x/zoo"]);
    expect(app.runner!.title).toBe("5 selected requests");
  });

  it("Set header on a mixed selection changes the picked requests and every request in the picked files and folders, each once (#412)", async () => {
    saveHttpFile.mockImplementation(async (_path: string, f: HttpFile) => structuredClone(f));
    await Promise.all([app.loadDoc(ZOO), app.loadDoc(PATH)]);
    app.selectRow({ path: ZOO }, "toggle");
    app.selectRow({ path: ZOO, key: keyOf(ZOO, "Animals") }, "toggle");
    app.selectRow({ path: PATH, key: keyOf(PATH, "Book") }, "toggle");
    app.selectRow({ path: "/ws/api/v2" }, "toggle");

    const setting = app.setHeader({ kind: "selection", requests: await app.selectionRequests() });
    await vi.waitFor(() => expect(app.settingHeader).not.toBeNull());
    app.closeSettingHeader({ change: { op: "set", name: "X-Trace", value: "on" }, replace: true });
    expect(await setting).toBe(true);

    const traced = (path: string) => app.docs[path].file.requests.filter((r) => r.headers.items.some((h) => h.name === "X-Trace")).map((r) => r.name);
    expect(traced(ORDERS)).toEqual(["Orders", "Order"]);
    expect(traced(PATH)).toEqual(["Book"]);
    expect(traced(ZOO)).toEqual(["Animals"]);
    expect(app.toasts.at(-1)!.message).toBe("Set X-Trace on 4 requests in 3 files.");
  });

  it("⌘/Ctrl-click adds to the open request and toggles; a plain click goes back to just the open request", async () => {
    await app.openRequest(ORDERS, { index: 0 });
    await app.loadDoc(PATH);

    app.selectRow({ path: PATH, key: keyOf(PATH, "Book") }, "toggle");
    expect(selected()).toEqual(["orders.http/Orders", "books.http/Book"]);
    app.selectRow({ path: ORDERS, key: keyOf(ORDERS, "Orders") }, "toggle");
    expect(selected()).toEqual(["books.http/Book"]);

    app.selectRow({ path: ORDERS, key: keyOf(ORDERS, "Order") }, "only");
    await app.openRequest(ORDERS, { key: keyOf(ORDERS, "Order") });
    expect(selected()).toEqual(["orders.http/Order"]);
  });

  it("Shift-click selects the requests the explorer shows from the last one clicked, across files", async () => {
    app.expanded = { "/ws": true, "/ws/api": true, "/ws/api/v2": true, [ORDERS]: true, [PATH]: true };
    await Promise.all([app.loadDoc(ORDERS), app.loadDoc(PATH), app.loadDoc(ZOO)]);
    await app.openRequest(ORDERS, { index: 1 });
    app.selectRow({ path: ORDERS, key: keyOf(ORDERS, "Order") }, "only");

    app.selectRow({ path: PATH, key: keyOf(PATH, "Book") }, "range");
    expect(selected()).toEqual(["orders.http/Order", "books.http/Books", "books.http/Book"]);

    // From the same start, upwards; zoo.http is collapsed, so its request isn't in reach.
    app.selectRow({ path: ORDERS, key: keyOf(ORDERS, "Orders") }, "range");
    expect(selected()).toEqual(["orders.http/Orders", "orders.http/Order"]);
  });

  /** The Explorer selection's rows, as a folder or file's workspace-relative path or "file name/request name". */
  const rows = () =>
    app.selectedRows.map((r) => (r.key ? `${basename(r.path)}/${app.docs[r.path].file.requests.find((q) => q._key === r.key)!.name}` : r.path.slice("/ws/".length)));

  it("⌘/Ctrl-click toggles folders, files and requests in one selection, without expanding anything (#410)", async () => {
    await app.loadDoc(PATH);

    app.selectRow({ path: "/ws/api" }, "toggle");
    app.selectRow({ path: ZOO }, "toggle");
    app.selectRow({ path: PATH, key: keyOf(PATH, "Book") }, "toggle");
    expect(rows()).toEqual(["api", "zoo.http", "books.http/Book"]);
    expect(app.isTreeSelected("/ws/api")).toBe(true);
    expect(app.isTreeSelected(ZOO)).toBe(true);
    expect(app.isTreeSelected(PATH)).toBe(false);
    expect(app.expanded["/ws/api"]).toBeFalsy();

    app.selectRow({ path: ZOO }, "toggle");
    expect(rows()).toEqual(["api", "books.http/Book"]);
  });

  it("Shift-click selects every row the explorer shows from the last one toggled, whatever its kind (#410)", async () => {
    app.expanded = { "/ws": true, "/ws/api": true, "/ws/api/v2": true, [ORDERS]: true };
    await Promise.all([app.loadDoc(ORDERS), app.loadDoc(PATH)]);

    app.selectRow({ path: "/ws/api/v2" }, "toggle");
    app.selectRow({ path: ZOO }, "range");
    // books.http is collapsed: its row is in the range, its requests aren't.
    expect(rows()).toEqual(["api/v2", "api/v2/orders.http", "orders.http/Orders", "orders.http/Order", "api/books.http", "zoo.http"]);

    // From the same anchor, upwards, a request to a folder.
    app.selectRow({ path: ORDERS, key: keyOf(ORDERS, "Order") }, "toggle");
    app.selectRow({ path: "/ws/api" }, "range");
    expect(rows()).toEqual(["api", "api/v2", "api/v2/orders.http", "orders.http/Orders", "orders.http/Order"]);

    // A plain click drops the picked rows.
    app.selectRow({ path: "/ws/api" }, "only");
    expect(rows()).toEqual([]);
  });

  it("⌘/Ctrl-click on a folder or file with nothing picked selects just that row, not the open request too (#410)", async () => {
    await app.openRequest(ORDERS, { index: 0 });

    app.selectRow({ path: "/ws/api" }, "toggle");
    expect(rows()).toEqual(["api"]);
    app.selectRow({ path: ZOO }, "toggle");
    expect(rows()).toEqual(["api", "zoo.http"]);

    app.clearTreeSelection();
    app.selectRow({ path: ZOO }, "toggle");
    expect(rows()).toEqual(["zoo.http"]);
  });

  it("collapsing a folder deselects the rows under it with Windows paths too (#410)", () => {
    app.treeSelection = [{ path: "C:\\ws\\api" }, { path: "C:\\ws\\api\\books.http" }, { path: "C:\\ws\\zoo.http" }];
    app.collapse("C:\\ws\\api");
    expect(app.treeSelection).toEqual([{ path: "C:\\ws\\api" }, { path: "C:\\ws\\zoo.http" }]);
  });

  it("collapsing a folder or file deselects the rows it hides; the collapsed row stays selected (#410)", async () => {
    app.expanded = { "/ws": true, "/ws/api": true, "/ws/api/v2": true, [ORDERS]: true, [PATH]: true };
    await Promise.all([app.loadDoc(ORDERS), app.loadDoc(PATH), app.loadDoc(ZOO)]);
    app.selectRow({ path: "/ws/api" }, "toggle");
    app.selectRow({ path: "/ws/api/v2" }, "range");
    app.selectRow({ path: ORDERS, key: keyOf(ORDERS, "Order") }, "toggle");
    app.selectRow({ path: PATH, key: keyOf(PATH, "Book") }, "toggle");
    app.selectRow({ path: ZOO }, "toggle");

    app.collapse(ORDERS);
    expect(app.expanded[ORDERS]).toBe(false);
    expect(rows()).toEqual(["api", "api/v2", "books.http/Book", "zoo.http"]);

    app.collapse("/ws/api");
    expect(rows()).toEqual(["api", "zoo.http"]);

    app.expanded["/ws/api"] = true;
    app.selectRow({ path: PATH }, "toggle");
    app.collapseAll();
    expect(app.expanded).toEqual({ "/ws": true });
    expect(rows()).toEqual(["api", "zoo.http"]);
  });
});

describe("editing a request's source (#163)", () => {
  // The real core (WASM) reads and writes the text, as the shell does.
  const TEXT = "@host = https://example.com\n\n### List\n// hand formatted\nGET   {{host}}/books\nAccept: application/json\n\n### Create\nPOST {{host}}/books\n";
  const parsed = () => invokeCore<HttpFile>("parse_file", { text: TEXT });
  beforeEach(() => {
    api.parseRequest.mockImplementation(async (text: string) => invokeCore("parse_request", { text }));
    api.requestSource.mockImplementation(async (request: unknown) => invokeCore("request_source", { request }));
    saveHttpFile.mockImplementation(async (_path: string, f: HttpFile) => structuredClone(f));
  });

  it("updates the request from what the user types", async () => {
    const [list] = await openAll(parsed());
    await app.texts.edit(PATH, sourceView(list.key), "### List\nPUT {{host}}/books/1\nAccept: text/plain\nX-Trace: on\n");
    const req = app.requestFor(list)!;
    expect([req.method, req.url]).toEqual(["PUT", "{{host}}/books/1"]);
    expect(req.headers.items.map((h) => `${h.name}: ${h.value}`)).toEqual(["Accept: text/plain", "X-Trace: on"]);
    expect(app.isRequestDirty(PATH, list.key)).toBe(true);
  });

  it("shows a request as written, and an edit in the structured editors renders it again", async () => {
    const [list] = await openAll(parsed());
    expect(await app.texts.textFor(PATH, sourceView(list.key))).toBe("### List\n// hand formatted\nGET   {{host}}/books\nAccept: application/json\n\n");

    await app.texts.edit(PATH, sourceView(list.key), "### List\n// hand formatted\nGET  {{host}}/books\nAccept: application/json\n\n");
    app.requestFor(list)!.headers.items.push({ enabled: true, name: "X-Trace", value: "on" });

    expect(app.texts.typed(PATH, sourceView(list.key))).toBeNull();
    // Written from the request: a header-only edit adds just its line to the text as typed (#303).
    expect(await app.texts.textFor(PATH, sourceView(list.key))).toBe("### List\n// hand formatted\nGET  {{host}}/books\nAccept: application/json\nX-Trace: on\n\n");
  });

  it("an authorization edit in the structured editors changes only its line (#304)", async () => {
    const [list] = await openAll(parsed());
    const req = app.requestFor(list)!;
    req.auth = { ...req.auth, kind: "bearer", token: "{{token}}" };

    // First in the header area; the rest as written.
    expect(await app.texts.textFor(PATH, sourceView(list.key))).toBe("### List\n// hand formatted\nGET   {{host}}/books\nAuthorization: Bearer {{token}}\nAccept: application/json\n\n");
  });

  it("keeps the last valid request while the text doesn't parse, and reads dirty", async () => {
    const [list] = await openAll(parsed());
    const before = JSON.parse(JSON.stringify(app.requestFor(list)));

    const broken = "### List\nGET {{host}}/books and more\n";
    await app.texts.edit(PATH, sourceView(list.key), broken);
    expect(JSON.parse(JSON.stringify(app.requestFor(list)))).toEqual(before);
    expect(app.texts.isInvalid(PATH, sourceView(list.key))).toBe(true);
    expect(app.texts.typed(PATH, sourceView(list.key))).toMatchObject({ text: broken, parses: false, problems: [{ line: 2, code: "unparseable-request-line" }] });
    expect(await app.texts.textFor(PATH, sourceView(list.key))).toBe(broken);
    expect(app.isRequestDirty(PATH, list.key)).toBe(true);
    expect(app.isDocDirty(PATH)).toBe(true);

    // No request line at all.
    await app.texts.edit(PATH, sourceView(list.key), "### List\n# not yet\n");
    expect(app.texts.isInvalid(PATH, sourceView(list.key))).toBe(true);
    expect(JSON.parse(JSON.stringify(app.requestFor(list)))).toEqual(before);
  });

  it("reads clean again once the text is back to what was saved", async () => {
    const [list] = await openAll(parsed());
    const saved = (await app.texts.textFor(PATH, sourceView(list.key)))!;

    await app.texts.edit(PATH, sourceView(list.key), saved.replace("Accept", "X-Accept"));
    expect(app.isRequestDirty(PATH, list.key)).toBe(true);
    await app.texts.edit(PATH, sourceView(list.key), saved);
    expect(app.isRequestDirty(PATH, list.key)).toBe(false);

    await app.texts.edit(PATH, sourceView(list.key), saved.replace("/books", "/books and"));
    expect(app.isRequestDirty(PATH, list.key)).toBe(true);
    await app.texts.edit(PATH, sourceView(list.key), saved);
    expect(app.isRequestDirty(PATH, list.key)).toBe(false);
    expect(app.isDocDirty(PATH)).toBe(false);
  });

  const savedRequest = (i: number) => (saveHttpFile.mock.lastCall![1] as HttpFile).requests[i];

  it("sends text typed just before Send, without waiting for the pause", async () => {
    const [list] = await openAll(parsed());
    api.sendRequest.mockResolvedValueOnce({ id: "r1", status: 200 } as HttpResponse);
    void app.texts.edit(PATH, sourceView(list.key), "### List\nGET {{host}}/books\nX-Trace: on\n");
    await app.send(list.id);
    expect(api.sendRequest.mock.lastCall![0].request.headers.items).toEqual([{ enabled: true, name: "X-Trace", value: "on" }]);
  });

  it("saves text typed just before Save, without waiting for the pause", async () => {
    const [list] = await openAll(parsed());
    void app.texts.edit(PATH, sourceView(list.key), "### List\nGET {{host}}/books\nX-Trace: on\n");
    await app.saveTab(list);
    expect(savedRequest(0).headers.items).toEqual([{ enabled: true, name: "X-Trace", value: "on" }]);
    expect(app.isDocDirty(PATH)).toBe(false);
  });

  it("finds the files a body reads in text that doesn't parse, placed in it", async () => {
    const [list] = await openAll(parsed());
    await app.texts.edit(PATH, sourceView(list.key), "### List\nPOST {{host}}/books and more\n\n< ./body.json\n");
    const typed = app.texts.typed(PATH, sourceView(list.key))!;
    expect(typed.parses).toBe(false);
    expect(typed.files.map((f) => [f.path, f.missing.line, f.missing.code])).toEqual([["./body.json", 4, "missing-file"]]);
  });

  it("forgets text that doesn't parse when its tab closes", async () => {
    const [list] = await openAll(parsed());
    await app.texts.edit(PATH, sourceView(list.key), "### List\nGET {{host}}/books and\n");
    const closing = app.closeTab(list.id);
    app.closeDialog("discard");
    await closing;
    expect(app.dirtyDocs()).toEqual([]);
  });
});

describe("saving while a request's source doesn't parse (#164)", () => {
  // The real core (WASM) reads and writes the text, and saving writes and reads back the file as the shell does.
  const TEXT = "@host = https://example.com\n\n### List\n// hand formatted\nGET   {{host}}/books\nAccept: application/json\n\n### Create\nPOST {{host}}/books\n";
  const LIST = "### List\n// hand formatted\nGET   {{host}}/books\nAccept: application/json\n\n";
  const BROKEN = "### List\n// hand formatted\nGET   {{host}}/books and more\nAccept application/json\n\n";
  const parsed = () => invokeCore<HttpFile>("parse_file", { text: TEXT });
  /** The text the last save wrote. */
  const written = () => invokeCore<string>("file_text", { file: saveHttpFile.mock.lastCall![1] });
  beforeEach(() => {
    api.parseRequest.mockImplementation(async (text: string) => invokeCore("parse_request", { text }));
    api.requestSource.mockImplementation(async (request: unknown) => invokeCore("request_source", { request }));
    saveHttpFile.mockImplementation(async (_path: string, file: HttpFile) =>
      invokeCore("parse_file", { text: invokeCore<string>("file_text", { file }) }),
    );
  });

  it("Save as written saves the request the parser recovered, which is the typed text byte for byte", async () => {
    const [list] = await openAll(parsed());
    await app.texts.edit(PATH, sourceView(list.key), BROKEN);

    const saving = app.saveTab(list);
    expect(await answer("written")).toBe('Save "List" as written?');
    expect(await saving).toBe(true);

    expect(written()).toBe(TEXT.replace(LIST, BROKEN));
    const req = app.requestFor(list)!;
    expect(req.url).toBe("{{host}}/books and more");
    // The header line that doesn't read as one is kept as written, not in the Headers table.
    expect(req.headers.items).toEqual([]);
    expect(app.texts.isInvalid(PATH, sourceView(list.key))).toBe(false);
    expect(app.isRequestDirty(PATH, list.key)).toBe(false);
    expect(app.dirtyDocs()).toEqual([]);
    expect(await app.texts.textFor(PATH, sourceView(list.key))).toBe(BROKEN);
  });

  it("Revert to last valid restores the last valid request and its source, and saves that", async () => {
    const [list] = await openAll(parsed());
    const edited = LIST.replace("Accept: application/json\n", "Accept: application/json\nX-Trace: on\n");
    await app.texts.edit(PATH, sourceView(list.key), edited);
    await app.texts.edit(PATH, sourceView(list.key), BROKEN);

    const saving = app.saveTab(list);
    await answer("revert");
    expect(await saving).toBe(true);

    expect(written()).toBe(TEXT.replace(LIST, edited));
    expect(app.requestFor(list)!.headers.items.map((h) => h.name)).toEqual(["Accept", "X-Trace"]);
    expect(app.texts.typed(PATH, sourceView(list.key))).toBeNull();
    expect(await app.texts.textFor(PATH, sourceView(list.key))).toBe(edited);
    expect(app.dirtyDocs()).toEqual([]);
  });

  it("text typed after the request's block doesn't parse, and Save as written adds it to the file after the request", async () => {
    const [list, create] = await openAll(parsed());
    const typed = `${LIST}### Typed too\nGET {{host}}/typed\n\n# a note\n`;
    await app.texts.edit(PATH, sourceView(list.key), typed);
    expect(app.texts.isInvalid(PATH, sourceView(list.key))).toBe(true);
    // (`# a note` after the blank line is the typed request's body, sent as written.)
    expect(app.texts.typed(PATH, sourceView(list.key))?.problems.map((p) => [p.line, p.code])).toEqual([
      [6, "text-after-request"],
      [9, "commented-out-body"],
    ]);

    const saving = app.saveTab(list);
    expect(await answer("written")).toBe('Save "List" as written?');
    expect(await saving).toBe(true);

    expect(written()).toBe(TEXT.replace(LIST, typed));
    expect(app.docs[PATH].file.requests.map((r) => r.name)).toEqual(["List", "Typed too", "Create"]);
    // Each tab is still on its own request.
    expect([app.requestFor(list)!.name, app.requestFor(create)!.name]).toEqual(["List", "Create"]);
    expect(app.dirtyDocs()).toEqual([]);
  });

  const CREATE_BROKEN = "### Create\nPOST {{host}}/books now\n";

  it("Save all asks about each text that doesn't parse, and Cancel leaves everything as it is", async () => {
    const [list, create] = await openAll(parsed());
    await app.texts.edit(PATH, sourceView(list.key), BROKEN);
    // Typed just before Save all: read without waiting for the pause.
    void app.texts.edit(PATH, sourceView(create.key), CREATE_BROKEN);

    const cancelled = app.saveAll();
    expect(await answer("written")).toBe('Save "List" as written?');
    expect(await answer("cancel")).toBe('Save "Create" as written?');
    await cancelled;
    expect(saveHttpFile).not.toHaveBeenCalled();
    expect([app.texts.typed(PATH, sourceView(list.key))?.text, app.texts.typed(PATH, sourceView(create.key))?.text]).toEqual([BROKEN, CREATE_BROKEN]);
    expect(app.requestFor(list)!.url).toBe("{{host}}/books");
    expect(app.dirtyDocs()).toEqual([PATH]);

    const saving = app.saveAll();
    await answer("written");
    await answer("revert");
    await saving;
    expect(saveHttpFile).toHaveBeenCalledOnce();
    expect(written()).toBe(TEXT.replace(LIST, BROKEN));
    expect(app.dirtyDocs()).toEqual([]);
  });

  it("closing a tab and choosing Save asks too", async () => {
    const [list] = await openAll(parsed());
    await app.texts.edit(PATH, sourceView(list.key), BROKEN);

    const closing = app.closeTab(list.id);
    expect(await answer("save")).toBe('Save changes to "List"?');
    expect(await answer("cancel")).toBe('Save "List" as written?');
    expect(await closing).toBe(false);
    expect(app.tabs.map((t) => t.id)).toContain(list.id);
    expect(saveHttpFile).not.toHaveBeenCalled();

    const closed = app.closeTab(list.id);
    await answer("save");
    await answer("written");
    expect(await closed).toBe(true);
    expect(written()).toBe(TEXT.replace(LIST, BROKEN));
  });

  it("quitting with Save all asks too, and Cancel keeps the app open", async () => {
    const [list] = await openAll(parsed());
    await app.texts.edit(PATH, sourceView(list.key), BROKEN);

    const quitting = app.confirmQuit();
    expect(await answer("save")).toBe("Unsaved changes");
    await answer("cancel");
    expect(await quitting).toBe(false);
    expect(app.texts.isInvalid(PATH, sourceView(list.key))).toBe(true);
  });

  it("text with no request line saves as written as text of the file, not a request, and its tab closes", async () => {
    const [list, create] = await openAll(parsed());
    await app.texts.edit(PATH, sourceView(list.key), "### List\n// nothing yet\n");

    const saving = app.saveTab(list);
    await vi.waitFor(() => expect(app.dialog).not.toBeNull());
    expect(app.dialog!.title).toBe('Save "List" as written?');
    expect(app.dialog!.message).toContain("has no request line");
    expect(app.dialog!.buttons.map((b) => b.value)).toEqual(["cancel", "revert", "written"]);
    app.closeDialog("written");
    expect(await saving).toBe(true);
    expect(written()).toBe("@host = https://example.com\n\n### List\n// nothing yet\n### Create\nPOST {{host}}/books\n");
    expect(app.tabs.map((t) => t.id)).toEqual([create.id]);
  });

  it("text with no request line can be reverted", async () => {
    const [list] = await openAll(parsed());
    await app.texts.edit(PATH, sourceView(list.key), "### List\n// nothing yet\n");

    const saving = app.saveTab(list);
    await vi.waitFor(() => expect(app.dialog).not.toBeNull());
    app.closeDialog("revert");
    expect(await saving).toBe(true);
    expect(written()).toBe(TEXT);
  });
});

describe("viewing a whole file as text (#166)", () => {
  // The real core (WASM) reads and writes the text, as the shell does.
  const TEXT = "@host = https://example.com\n\n### List\n// hand formatted\nGET   {{host}}/books\nAccept: application/json\n\n### Create\nPOST {{host}}/books\n";
  const parsed = (text = TEXT) => invokeCore<HttpFile>("parse_file", { text });
  beforeEach(() => {
    api.parseFileText.mockImplementation(async (text: string) => invokeCore("parse_file_text", { text }));
    api.fileText.mockImplementation(async (f: HttpFile) => invokeCore("file_text", { file: f }));
    api.parseRequest.mockImplementation(async (text: string) => invokeCore("parse_request", { text }));
    api.requestSource.mockImplementation(async (request: unknown) => invokeCore("request_source", { request }));
    saveHttpFile.mockImplementation(async (_path: string, f: HttpFile) => structuredClone(f));
  });
  const fileTab = () => app.tabs.find((t) => t.kind === "file" && t.path === PATH);

  it("opens the file as one text, in a tab of its own", async () => {
    await openAll(parsed());
    await app.openFileView(PATH);
    expect(app.activeTab).toBe(fileTab());
    expect(await app.texts.textFor(PATH, fileView)).toBe(TEXT);
    // Once: opening it again shows the same tab.
    await app.openFileView(PATH);
    expect(app.tabs.filter((t) => t.kind === "file")).toHaveLength(1);
  });

  it("an edit in the file view updates an open request tab of that file", async () => {
    const [list, create] = await openAll(parsed());
    await app.openFileView(PATH);
    const typed = TEXT.replace("POST {{host}}/books\n", "POST {{host}}/books\nX-Trace: on\n");
    await app.texts.edit(PATH, fileView, typed);

    expect(app.requestFor(create)!.headers.items).toEqual([{ enabled: true, name: "X-Trace", value: "on" }]);
    expect(app.isRequestDirty(PATH, create.key)).toBe(true);
    expect(app.isRequestDirty(PATH, list.key)).toBe(false);
    // The change came from the text, so the text stays as typed.
    expect(app.texts.typed(PATH, fileView)?.text).toBe(typed);
    expect(await app.texts.textFor(PATH, fileView)).toBe(typed);
  });

  it("marks the task in which a request typed above others moves them along, and no other read", async () => {
    await openAll(parsed());
    await app.openFileView(PATH);
    const moves = () => performance.getEntriesByName(MOVE_MEASURE, "measure").length;
    performance.clearMeasures(MOVE_MEASURE);

    // A request changed where it is, and one added after the last: none moves.
    const changed = TEXT.replace("### Create", "### Create it");
    await app.texts.edit(PATH, fileView, changed);
    await app.texts.edit(PATH, fileView, `${changed}\n### Last\nGET {{host}}/last\n`);
    expect(moves()).toBe(0);

    // `@page`, not yet a File variable, reads as a request above the others.
    await app.texts.edit(PATH, fileView, `${changed}\n### Last\nGET {{host}}/last\n`.replace("\n\n### List", "\n@page\n\n### List"));
    expect(moves()).toBe(1);
    // The request going moves them back, and that read's measure replaces the last one's.
    await app.texts.edit(PATH, fileView, `${changed}\n### Last\nGET {{host}}/last\n`);
    expect(moves()).toBe(1);
  });

  it("an edit in a request tab shows in the file view", async () => {
    const [list] = await openAll(parsed());
    await app.openFileView(PATH);
    await app.texts.edit(PATH, fileView, TEXT.replace("### Create", "### Create it"));
    app.requestFor(list)!.headers.items.push({ enabled: true, name: "X-Trace", value: "on" });

    expect(app.texts.typed(PATH, fileView)).toBeNull();
    expect(await app.texts.textFor(PATH, fileView)).toBe(
      // A header-only edit adds just its line (#303).
      "@host = https://example.com\n\n### List\n// hand formatted\nGET   {{host}}/books\nAccept: application/json\nX-Trace: on\n\n### Create it\nPOST {{host}}/books\n",
    );
  });

  it("an edit in a request's source shows in the file view, and the file view's in the source", async () => {
    const [list] = await openAll(parsed());
    await app.openFileView(PATH);
    await app.texts.edit(PATH, sourceView(list.key), "### List\nGET {{host}}/books/1\n\n");
    expect(await app.texts.textFor(PATH, fileView)).toBe("@host = https://example.com\n\n### List\nGET {{host}}/books/1\n\n### Create\nPOST {{host}}/books\n");

    await app.texts.edit(PATH, fileView, TEXT.replace("GET   {{host}}/books", "GET   {{host}}/books/2"));
    expect(app.texts.typed(PATH, sourceView(list.key))).toBeNull();
    expect(await app.texts.textFor(PATH, sourceView(list.key))).toBe("### List\n// hand formatted\nGET   {{host}}/books/2\nAccept: application/json\n\n");
  });

  it("an edit reads only the block it touched, and updates only that request (#168)", async () => {
    await openAll(parsed());
    await app.openFileView(PATH);
    await app.texts.edit(PATH, fileView, TEXT.replace("### Create", "### Create it"));
    const [list] = app.docs[PATH].file.requests;
    api.parseFileText.mockClear();

    await app.texts.edit(PATH, fileView, TEXT.replace("### Create", "### Create it").replace("POST {{host}}/books", "POST {{host}}/books/new"));
    expect(api.parseFileText.mock.calls).toEqual([["### Create it\nPOST {{host}}/books/new\n"]]);
    expect(app.docs[PATH].file.requests[0]).toBe(list);
    expect(app.docs[PATH].file.requests.map((r) => [r.name, r.url])).toEqual([
      ["List", "{{host}}/books"],
      ["Create it", "{{host}}/books/new"],
    ]);
  });

  it("an edit to the File variables at the top changes the header only", async () => {
    await openAll(parsed());
    await app.openFileView(PATH);
    const requests = [...app.docs[PATH].file.requests];
    await app.texts.edit(PATH, fileView, TEXT.replace("@host = https://example.com", "@host = https://example.org\n@token = t"));
    expect(app.docs[PATH].file.header.variables).toEqual([
      { name: "host", value: "https://example.org" },
      { name: "token", value: "t" },
    ]);
    expect(app.docs[PATH].file.requests).toEqual(requests);
    expect(app.docs[PATH].file.requests.every((r, i) => r === requests[i])).toBe(true);
    expect(app.isDocDirty(PATH)).toBe(true);
  });

  it("keeps the last valid file while the text doesn't parse, and reads dirty", async () => {
    const [list, create] = await openAll(parsed());
    await app.openFileView(PATH);
    const before = JSON.parse(JSON.stringify(app.docs[PATH].file));

    const broken = TEXT.replace("POST {{host}}/books", "POST {{host}}/books and more");
    await app.texts.edit(PATH, fileView, broken);
    expect(JSON.parse(JSON.stringify(app.docs[PATH].file))).toEqual(before);
    expect(app.texts.isInvalid(PATH, fileView)).toBe(true);
    expect(app.texts.typed(PATH, fileView)).toMatchObject({ text: broken, parses: false, problems: [{ line: 9, code: "unparseable-request-line" }] });
    expect(await app.texts.textFor(PATH, fileView)).toBe(broken);
    expect(app.isDocDirty(PATH)).toBe(true);
    expect([app.isRequestDirty(PATH, list.key), app.isRequestDirty(PATH, create.key)]).toEqual([false, false]);

    // Back to the saved text: clean again.
    await app.texts.edit(PATH, fileView, TEXT);
    expect(app.texts.isInvalid(PATH, fileView)).toBe(false);
    expect(app.isDocDirty(PATH)).toBe(false);
  });

  it("keeps each request's tab on its request as requests come and go around it", async () => {
    const [list, create] = await openAll(parsed());
    await app.openFileView(PATH);
    const added = TEXT.replace("### List", "### First\nGET {{host}}/first\n\n### List").replace("POST {{host}}/books", "POST {{host}}/books/new");
    await app.texts.edit(PATH, fileView, added);
    expect(app.docs[PATH].file.requests.map((r) => r.name)).toEqual(["First", "List", "Create"]);
    expect(app.requestFor(list)!.name).toBe("List");
    expect(app.requestFor(create)!.url).toBe("{{host}}/books/new");

    // A request removed from the text closes its tab, as deleting it does.
    await app.texts.edit(PATH, fileView, "@host = https://example.com\n\n### Create\nPOST {{host}}/books\n");
    expect(app.tabs.map((t) => t.id)).toEqual([create.id, fileTab()!.id]);
    expect(app.isRequestDirty(PATH, create.key)).toBe(false);
  });

  it("a request typed back into the text is the request it was: its tab comes back, and the file reads clean", async () => {
    const [list, create] = await openAll(parsed());
    await app.openFileView(PATH);
    await app.texts.edit(PATH, fileView, "@host = https://example.com\n\n### Create\nPOST {{host}}/books\n");
    expect(app.tabs.map((t) => t.id)).toEqual([create.id, fileTab()!.id]);
    expect(app.isDocDirty(PATH)).toBe(true);

    // Undo, or the block pasted back.
    await app.texts.edit(PATH, fileView, TEXT);
    expect(app.docs[PATH].file.requests.map((r) => r._key)).toEqual([list.key, create.key]);
    expect(app.tabs.map((t) => (t.kind === "request" ? t.key : "file"))).toEqual([list.key, create.key, "file"]);
    expect(app.isDocDirty(PATH)).toBe(false);
    // Where it was, not in front: the user is typing in the file view.
    expect(app.activeTab).toBe(fileTab());
  });

  it("a request cut and pasted elsewhere in the text keeps its tab", async () => {
    const [list] = await openAll(parsed());
    await app.openFileView(PATH);
    await app.texts.edit(PATH, fileView, "@host = https://example.com\n\n### Create\nPOST {{host}}/books\n");
    await app.texts.edit(PATH, fileView, "@host = https://example.com\n\n### Create\nPOST {{host}}/books\n\n### List\n// hand formatted\nGET   {{host}}/books\nAccept: application/json\n");
    expect(app.docs[PATH].file.requests.map((r) => r.name)).toEqual(["Create", "List"]);
    expect(app.docs[PATH].file.requests[1]._key).toBe(list.key);
    expect(app.tabs.some((t) => t.kind === "request" && t.key === list.key)).toBe(true);
    expect(app.isDocDirty(PATH)).toBe(true);
  });

  it("an edit to the text after the last request reads as unsaved", async () => {
    await openAll(parsed());
    await app.openFileView(PATH);
    await app.texts.edit(PATH, fileView, TEXT + "\n### notes\n# todo\n");
    expect(app.docs[PATH].file.requests.map((r) => r.name)).toEqual(["List", "Create"]);
    expect(app.isDocDirty(PATH)).toBe(true);
    await app.texts.edit(PATH, fileView, TEXT);
    expect(app.isDocDirty(PATH)).toBe(false);
  });

  it("text the core couldn't be asked about stays as typed, and a Save asks about it", async () => {
    await openAll(parsed());
    await app.openFileView(PATH);
    api.parseFileText.mockRejectedValueOnce(new Error("no answer"));
    const typed = TEXT.replace("POST {{host}}/books", "POST {{host}}/books/new");
    await app.texts.edit(PATH, fileView, typed);
    expect(app.toasts.at(-1)?.message).toContain("no answer");
    expect(app.texts.typed(PATH, fileView)).toMatchObject({ text: typed, parses: false });
    expect(app.isDocDirty(PATH)).toBe(true);
    // Typing on reads it again.
    await app.texts.edit(PATH, fileView, typed + "\n");
    expect(app.texts.isInvalid(PATH, fileView)).toBe(false);
  });

  it("asks about text typed a moment before its tab closes", async () => {
    readHttpFile.mockResolvedValue(parsed());
    await app.openFileView(PATH);
    void app.texts.edit(PATH, fileView, TEXT.replace("### Create", "### Create it"));
    const closing = app.closeTab(fileTab()!.id);
    await vi.waitFor(() => expect(app.dialog?.title).toBe("Save changes to books.http?"));
    app.closeDialog("cancel");
    expect(await closing).toBe(false);
  });

  it("keeps a CRLF file's line endings and its byte order mark", async () => {
    const crlf = "﻿" + TEXT.replaceAll("\n", "\r\n");
    const [list, create] = await openAll(parsed(crlf));
    await app.openFileView(PATH);
    // The editor shows lines; the file's line endings and BOM aren't part of the text.
    expect(await app.texts.textFor(PATH, fileView)).toBe(TEXT);

    await app.texts.edit(PATH, fileView, TEXT.replace("POST {{host}}/books", "POST {{host}}/books/new"));
    expect(app.isRequestDirty(PATH, list.key)).toBe(false);
    expect(app.isRequestDirty(PATH, create.key)).toBe(true);
    await app.save(PATH);
    const written = saveHttpFile.mock.lastCall![1] as HttpFile;
    expect([written.lineEnding, written.bom]).toEqual(["crlf", true]);
    expect(invokeCore("file_text", { file: written })).toBe(crlf.replace("POST {{host}}/books", "POST {{host}}/books/new"));
  });

  it("saves text typed just before Save, without waiting for the pause", async () => {
    await openAll(parsed());
    await app.openFileView(PATH);
    void app.texts.edit(PATH, fileView, TEXT.replace("@host = https://example.com", "@host = https://example.org"));
    await app.saveTab(fileTab()!);
    expect((saveHttpFile.mock.lastCall![1] as HttpFile).header.variables).toEqual([{ name: "host", value: "https://example.org" }]);
    expect(app.isDocDirty(PATH)).toBe(false);
  });

  it("asks before closing a file view with unsaved edits when no other tab shows the file", async () => {
    readHttpFile.mockResolvedValue(parsed());
    await app.openFileView(PATH);
    await app.texts.edit(PATH, fileView, TEXT.replace("### Create", "### Create it"));
    const closing = app.closeTab(fileTab()!.id);
    await vi.waitFor(() => expect(app.dialog?.title).toBe("Save changes to books.http?"));
    app.closeDialog("discard");
    expect(await closing).toBe(true);
    expect(app.tabs).toEqual([]);
    expect(app.dirtyDocs()).toEqual([]);
  });

  it("reopens a closed file view", async () => {
    await openAll(parsed());
    await app.openFileView(PATH);
    await app.closeTab(fileTab()!.id);
    expect(fileTab()).toBeUndefined();
    app.reopenClosedTab();
    expect(app.activeTab).toBe(fileTab());
  });

  it("can be asked to show a line", async () => {
    await openAll(parsed());
    await app.openFileView(PATH, { line: 8 });
    expect(app.fileLineWanted).toEqual({ tabId: fileTab()!.id, line: 8 });
  });
});

describe("a file with mixed line endings in its views (#161, #166)", () => {
  // Mostly CRLF; the `Accept` line ends in LF. The real core reads and writes the text, and saving writes and reads it back as the shell does.
  const TEXT = "@host = https://example.com\r\n\r\n### List\r\nGET {{host}}/books\r\nAccept: application/json\n\r\n### Create\r\nPOST {{host}}/books\r\n";
  const written = () => invokeCore<string>("file_text", { file: saveHttpFile.mock.lastCall![1] });
  beforeEach(() => {
    api.parseFileText.mockImplementation(async (text: string) => invokeCore("parse_file_text", { text }));
    api.fileText.mockImplementation(async (f: HttpFile) => invokeCore("file_text", { file: f }));
    api.parseRequest.mockImplementation(async (text: string) => invokeCore("parse_request", { text }));
    api.requestSource.mockImplementation(async (request: unknown) => invokeCore("request_source", { request }));
    saveHttpFile.mockImplementation(async (_path: string, file: HttpFile) => invokeCore("parse_file", { text: invokeCore<string>("file_text", { file }) }));
  });

  it("shows each line with its own ending, and new lines typed in with the file's", async () => {
    await openAll(invokeCore<HttpFile>("parse_file", { text: TEXT }));
    await app.openFileView(PATH);
    expect(app.texts.lineBreak(PATH)).toBe("\r\n");
    const shown = (await app.texts.textFor(PATH, fileView))!;
    expect(shown).toBe(TEXT);

    // As the editor gives it back: the edited line keeps its ending, the new one gets CRLF.
    await app.texts.edit(PATH, fileView, shown.replace("POST {{host}}/books\r\n", "POST {{host}}/books\r\nX-Trace: on\r\n"));
    await app.saveAll();
    expect(written()).toBe(TEXT.replace("POST {{host}}/books\r\n", "POST {{host}}/books\r\nX-Trace: on\r\n"));
  });

  it("an edit in a request's Source view keeps the other lines' endings", async () => {
    const [list] = await openAll(invokeCore<HttpFile>("parse_file", { text: TEXT }));
    const source = (await app.texts.textFor(PATH, sourceView(list.key)))!;
    expect(source).toBe("### List\r\nGET {{host}}/books\r\nAccept: application/json\n\r\n");
    await app.texts.edit(PATH, sourceView(list.key), source.replace("/books\r\n", "/books/1\r\n"));
    await app.saveAll();
    expect(written()).toBe(TEXT.replace("GET {{host}}/books\r\n", "GET {{host}}/books/1\r\n"));
  });

  it("a request edited in its sections is written with the file's ending", async () => {
    const [list] = await openAll(invokeCore<HttpFile>("parse_file", { text: TEXT }));
    app.requestFor(list)!.url = "{{host}}/books/2";
    await app.saveAll();
    expect(written()).toBe(TEXT.replace("GET {{host}}/books\r\nAccept: application/json\n", "GET {{host}}/books/2\r\nAccept: application/json\r\n"));
  });
});

describe("the Problems panel (#172)", () => {
  const AUTHORS = "/ws/api/authors.http";
  const BROKEN = "### List\nGET https://example.com/books\n\n### Search\nGET https://example.com/search for books\n";
  const FINE = "### Authors\nGET https://example.com/authors\n";
  /** The `.http` files on disk, by path. */
  let disk: Record<string, string>;
  /** The shell's `file_problems` of `text`, as far as these tests need: the real core (WASM) reads it (no body files here). */
  const found = (path: string, text: string): FileProblems => ({
    path,
    problems: invokeCore<RequestProblems>("text_problems", { text }).problems,
    portability: [],
    ...(text.includes("{{") ? { file: invokeCore<HttpFile>("parse_file", { text }) } : {}),
  });
  const textOf = (has: { text?: string; file?: HttpFile }) => has.text ?? (has.file ? invokeCore<string>("file_text", { file: has.file }) : undefined);
  /** What the panel lists: each file's problems as [line, code], by path. */
  const listed = () =>
    Object.values(app.problems.files)
      .map((f) => [f.path, f.problems.map((p) => [p.line, p.code])])
      .sort(([a], [b]) => String(a).localeCompare(String(b)));

  beforeEach(async () => {
    disk = { [PATH]: BROKEN, [AUTHORS]: FINE };
    readHttpFile.mockImplementation(async (path: string) => invokeCore<HttpFile>("parse_file", { text: disk[path] }));
    api.fileText.mockImplementation(async (f: HttpFile) => invokeCore("file_text", { file: f }));
    api.parseFileText.mockImplementation(async (text: string) => invokeCore("parse_file_text", { text }));
    api.workspaceProblems.mockImplementation(async (open: OpenText[]) =>
      Object.keys(disk)
        .map((path) => {
          const doc = open.find((o) => o.path === path);
          return found(path, (doc && textOf(doc)) ?? disk[path]);
        })
        .filter((f) => f.problems.length || f.file),
    );
    api.fileProblems.mockImplementation(async (path: string, has: { text?: string; file?: HttpFile } = {}) => {
      const text = textOf(has) ?? disk[path];
      return text === undefined ? null : found(path, text);
    });
    app.root = "/ws";
    await app.problems.scan();
  });

  it("lists every file with problems, by line in the file", () => {
    expect(listed()).toEqual([[PATH, [[5, "unparseable-request-line"]]]]);
  });

  it("lists a file's Undefined variables for the selected environment, and the count follows", async () => {
    disk[AUTHORS] = "### Authors\nGET {{base}}/authors\n";
    await app.problems.scan();
    const authors = () => app.problems.list.find((f) => f.path === AUTHORS)?.entries.map((e) => [e.line, e.message]);
    expect(authors()).toEqual([[2, "{{base}} is undefined"]]);
    expect(app.problems.count).toBe(2);

    app.envSet = { shared: [{ name: "base", value: "https://example.com", secret: false }], environments: [], privateFileIgnored: true };
    expect(authors()).toBeUndefined();
    expect(app.problems.count).toBe(1);
  });

  it("fixing a problem in an open document removes its entry without saving", async () => {
    await app.openRequest(PATH, { index: 1 });
    app.requestFor(app.tabs[0])!.url = "https://example.com/search/books";

    // What the app's effect does on each change.
    await vi.waitFor(() => {
      app.problems.track();
      expect(listed()).toEqual([]);
    });
    expect(saveHttpFile).not.toHaveBeenCalled();
  });

  it("breaking a request in its Source view lists it before it's saved, at its line in the file", async () => {
    api.parseRequest.mockImplementation(async (text: string) => invokeCore("parse_request", { text }));
    await app.openRequest(PATH, { index: 0 });
    void app.texts.edit(PATH, sourceView((app.tabs[0] as RequestTab).key), "### List\n# @nmae x\nGET https://example.com/books and more\n\n");

    await vi.waitFor(() => {
      app.problems.track();
      expect(listed()).toEqual([[PATH, [[2, "unknown-directive"], [3, "unparseable-request-line"], [6, "unparseable-request-line"]]]]);
    });
    expect(saveHttpFile).not.toHaveBeenCalled();
  });

  it("breaking an open document in its file view lists it before it's saved, at its line in the text", async () => {
    await app.openFileView(AUTHORS);
    void app.texts.edit(AUTHORS, fileView, `${FINE}\n### Broken\n# @nmae x\nGET https://example.com/a b\n`);

    await vi.waitFor(() => {
      app.problems.track();
      expect(listed()).toEqual([
        [AUTHORS, [[5, "unknown-directive"], [6, "unparseable-request-line"]]],
        [PATH, [[5, "unparseable-request-line"]]],
      ]);
    });
    expect(saveHttpFile).not.toHaveBeenCalled();
  });

  it("an external change to a file updates its entries", async () => {
    disk[AUTHORS] = "### Authors\n# @nmae authors\nGET https://example.com/authors\n";
    await app.onExternalChange([AUTHORS]);
    await vi.waitFor(() => expect(listed()).toEqual([[AUTHORS, [[2, "unknown-directive"]]], [PATH, [[5, "unparseable-request-line"]]]]));

    // Fixed by another editor, then deleted.
    disk[PATH] = BROKEN.replace("search for books", "search/books");
    await app.onExternalChange([PATH]);
    await vi.waitFor(() => expect(listed()).toEqual([[AUTHORS, [[2, "unknown-directive"]]]]));
    delete disk[AUTHORS];
    await app.onExternalChange([AUTHORS]);
    await vi.waitFor(() => expect(listed()).toEqual([]));
  });

  it("reads the workspace again when a folder changes", async () => {
    const MOVED_IN = "/ws/old/broken.http";
    disk[MOVED_IN] = "GET https://example.com/a b\n";
    await app.onExternalChange(["/ws/old"]);
    await vi.waitFor(() => expect(listed()).toEqual([[PATH, [[5, "unparseable-request-line"]]], [MOVED_IN, [[1, "unparseable-request-line"]]]]));
  });
});

describe("the file view and request tabs while text doesn't parse (#174)", () => {
  // The real core (WASM) reads and writes the text, and saving writes and reads back the file as the shell does.
  const TEXT = "@host = https://example.com\n\n### List\n// hand formatted\nGET   {{host}}/books\nAccept: application/json\n\n### Create\nPOST {{host}}/books\n";
  const parsed = (text = TEXT) => invokeCore<HttpFile>("parse_file", { text });
  /** The text the last save wrote. */
  const written = () => invokeCore<string>("file_text", { file: saveHttpFile.mock.lastCall![1] });
  beforeEach(() => {
    api.parseFileText.mockImplementation(async (text: string) => invokeCore("parse_file_text", { text }));
    api.fileText.mockImplementation(async (f: HttpFile) => invokeCore("file_text", { file: f }));
    api.parseRequest.mockImplementation(async (text: string) => invokeCore("parse_request", { text }));
    api.requestSource.mockImplementation(async (request: unknown) => invokeCore("request_source", { request }));
    saveHttpFile.mockImplementation(async (_path: string, file: HttpFile) =>
      invokeCore("parse_file", { text: invokeCore<string>("file_text", { file }) }),
    );
  });
  const fileTab = () => app.tabs.find((t) => t.kind === "file" && t.path === PATH)!;
  const BROKEN = TEXT.replace("POST {{host}}/books", "POST {{host}}/books and more");

  it("text that doesn't parse in the file view makes the file's request tabs read-only, until it parses again", async () => {
    const [list, create] = await openAll(parsed());
    await app.openFileView(PATH);
    expect([app.texts.lock(list), app.texts.lock(create), app.texts.lock(fileTab())]).toEqual([null, null, null]);

    await app.texts.edit(PATH, fileView, BROKEN);
    expect(app.texts.lock(list)).toEqual({
      reason: "The text in books.http's file view doesn't parse. Until it does, this request can't be edited here.",
      heldBy: { kind: "file" },
    });
    expect(app.texts.lock(create)?.heldBy).toEqual({ kind: "file" });
    // The view holding the text stays editable.
    expect(app.texts.lock(fileTab())).toBeNull();

    await app.texts.edit(PATH, fileView, TEXT.replace("POST {{host}}/books", "POST {{host}}/books/new"));
    expect([app.texts.lock(list), app.texts.lock(create)]).toEqual([null, null]);
  });

  it("an error the file came with locks nothing while the text around it is edited", async () => {
    const [list, create] = await openAll(parsed(BROKEN));
    await app.openFileView(PATH);
    const typed = BROKEN.replace("Accept: application/json", "Accept: text/plain");
    await app.texts.edit(PATH, fileView, typed);
    // The error is still listed, but the text stands for the file: the document follows it.
    expect(app.texts.typed(PATH, fileView)).toMatchObject({ parses: true, problems: [{ code: "unparseable-request-line" }] });
    expect([app.texts.lock(list), app.texts.lock(create)]).toEqual([null, null]);
    expect(app.requestFor(list)!.headers.items[0].value).toBe("text/plain");
    await app.save(PATH);
    expect(app.dialog).toBeNull();
    expect(written()).toBe(typed);

    // Text typed into the line that doesn't parse is new text that doesn't.
    await app.texts.edit(PATH, fileView, typed.replace("and more", "and more still"));
    expect(app.texts.isInvalid(PATH, fileView)).toBe(true);
    expect(app.texts.lock(list)?.heldBy).toEqual({ kind: "file" });
  });

  it("closing a request tab with edits drops nothing while the file view's text doesn't parse", async () => {
    const [list] = await openAll(parsed());
    await app.openFileView(PATH);
    app.requestFor(list)!.headers.items.push({ enabled: true, name: "X-Trace", value: "on" });
    const typed = BROKEN.replace("Accept: application/json", "Accept: application/json\nX-Trace: on");
    await app.texts.edit(PATH, fileView, typed);
    expect(app.texts.isInvalid(PATH, fileView)).toBe(true);

    // Not asked: Don't save would revert the request and drop the text unseen.
    expect(await app.closeTab(list.id)).toBe(true);
    expect(app.dialog).toBeNull();
    expect(app.texts.typed(PATH, fileView)?.text).toBe(typed);
  });

  it("Send doesn't send the last valid request while its source doesn't parse", async () => {
    const [, create] = await openAll(parsed());
    await app.texts.edit(PATH, sourceView(create.key), "### Create\nPOST {{host}}/books and more\n");
    await app.send(create.id);
    expect(app.toasts.at(-1)?.message).toBe(`The source of "Create" doesn't parse. Fix the text to send it.`);
    expect(app.runs[create.id]).toBeUndefined();
  });

  it("text that doesn't parse in a request's source makes the file view read-only, until it parses again", async () => {
    const [list, create] = await openAll(parsed());
    await app.openFileView(PATH);

    await app.texts.edit(PATH, sourceView(create.key), "### Create\nPOST {{host}}/books and more\n");
    expect(app.texts.lock(fileTab())).toEqual({
      reason: `The source of "Create" doesn't parse. Until it does, books.http can't be edited here.`,
      heldBy: { kind: "request", key: create.key },
    });
    // Another request of the file stays editable: an edit to it leaves that text as it is.
    expect(app.texts.lock(list)).toBeNull();
    // The request's own tab can be edited only in that source: an edit in its sections would drop the text.
    expect(app.texts.lock(create)).toEqual({
      reason: "This request's source doesn't parse. Until it does, the request can be edited only in its source.",
      heldBy: { kind: "request", key: create.key },
    });

    await app.texts.edit(PATH, sourceView(create.key), "### Create\nPOST {{host}}/books/new\n");
    expect(app.texts.lock(fileTab())).toBeNull();
  });

  it("Save as written from the file view writes its text byte for byte", async () => {
    const [list, create] = await openAll(parsed());
    await app.openFileView(PATH);
    const broken = BROKEN.replace("Accept: application/json", "Accept application/json");
    await app.texts.edit(PATH, fileView, broken);

    const saving = app.saveTab(fileTab());
    expect(await answer("written")).toBe('Save "books.http" as written?');
    expect(await saving).toBe(true);

    expect(written()).toBe(broken);
    expect(app.requestFor(create)!.url).toBe("{{host}}/books and more");
    expect(app.texts.isInvalid(PATH, fileView)).toBe(false);
    expect(app.dirtyDocs()).toEqual([]);
    expect(await app.texts.textFor(PATH, fileView)).toBe(broken);
    expect(app.texts.lock(list)).toBeNull();
  });

  it("Revert to last valid from the file view saves the file as it last parsed", async () => {
    const [, create] = await openAll(parsed());
    await app.openFileView(PATH);
    const edited = TEXT.replace("POST {{host}}/books", "POST {{host}}/books/new");
    await app.texts.edit(PATH, fileView, edited);
    await app.texts.edit(PATH, fileView, BROKEN);

    const saving = app.saveTab(fileTab());
    expect(await answer("revert")).toBe('Save "books.http" as written?');
    expect(await saving).toBe(true);

    expect(written()).toBe(edited);
    expect(app.requestFor(create)!.url).toBe("{{host}}/books/new");
    expect(app.texts.typed(PATH, fileView)).toBeNull();
    expect(await app.texts.textFor(PATH, fileView)).toBe(edited);
    expect(app.dirtyDocs()).toEqual([]);
  });

  it("asks about a request's source, then the file view, when both hold text that doesn't parse; the file view's answer is saved", async () => {
    const [list] = await openAll(parsed());
    await app.openFileView(PATH);
    // Both typed in the moment before either was read (each view is read-only once the other's is).
    void app.texts.edit(PATH, sourceView(list.key), "### List\nGET {{host}}/books and less\n\n");
    void app.texts.edit(PATH, fileView, BROKEN);

    const saving = app.saveTab(fileTab());
    expect(await answer("written")).toBe('Save "List" as written?');
    expect(await answer("written")).toBe('Save "books.http" as written?');
    expect(await saving).toBe(true);
    expect(written()).toBe(BROKEN);
    expect([app.texts.typed(PATH, sourceView(list.key)), app.texts.typed(PATH, fileView)]).toEqual([null, null]);
    expect(app.dirtyDocs()).toEqual([]);
  });

  const FILE_HELD = "The text in books.http's file view doesn't parse, so books.http can't be changed until it does. Fix the text, or save the file and choose what to keep.";

  it("while the file view's text doesn't parse, nothing from outside the views changes the file, and each says why", async () => {
    const [list, create] = await openAll(parsed());
    await app.openFileView(PATH);
    await app.texts.edit(PATH, fileView, BROKEN);
    app.definitionWanted = null;
    const urls = () => app.docs[PATH].file.requests.map((r) => r.url);
    const before = urls();

    await app.duplicateRequest(PATH, list.key);
    await app.renameRequest(PATH, list.key);
    await app.deleteRows([{ path: PATH, key: create.key }]);
    await app.addRequest(PATH);
    await app.restoreRequest(PATH, list.key, "### List\nGET https://example.com/restored\n");
    await app.editDefinition(list.id, { kind: "file", name: "token", add: true });

    expect(app.dialog).toBeNull();
    expect(errors()).toEqual(Array(6).fill(FILE_HELD));
    expect(urls()).toEqual(before);
    expect(app.definitionWanted).toBeNull();
    expect(app.texts.typed(PATH, fileView)?.text).toBe(BROKEN);
    expect(saveHttpFile).not.toHaveBeenCalled();
  });

  it("while a request's source doesn't parse, nothing from outside it changes that request; the file's others can be", async () => {
    const [list, create] = await openAll(parsed());
    const broken = "### Create\nPOST {{host}}/books and more\n";
    await app.texts.edit(PATH, sourceView(create.key), broken);
    const held = `The source of "Create" doesn't parse, so it can't be changed until it does. Fix the text, or save the file and choose what to keep.`;

    await app.renameRequest(PATH, create.key);
    await app.deleteRows([{ path: PATH, key: create.key }]);
    await app.restoreRequest(PATH, create.key, "### Create\nPOST https://example.com/restored\n");
    expect(app.dialog).toBeNull();
    expect(errors()).toEqual([held, held, held]);
    expect(app.requestFor(create)!.url).toBe("{{host}}/books");
    expect(app.texts.typed(PATH, sourceView(create.key))?.text).toBe(broken);

    // Copying it changes nothing it stands for, nor does renaming another request.
    await app.duplicateRequest(PATH, create.key);
    const renaming = app.renameRequest(PATH, list.key);
    await vi.waitFor(() => expect(app.dialog?.title).toBe("Rename request"));
    app.closeDialog("ok", "Books");
    await renaming;
    expect(app.docs[PATH].file.requests.map((r) => r.name)).toEqual(["Books", "Create", "Create copy"]);
    expect(app.texts.typed(PATH, sourceView(create.key))?.text).toBe(broken);
  });

  it("Rename variable changes nothing while a file it would rewrite holds text that doesn't parse", async () => {
    await openAll(parsed());
    await app.openFileView(PATH);
    await app.texts.edit(PATH, fileView, BROKEN);
    app.root = "/ws";
    app.envSet = { shared: [{ name: "host", value: "https://example.com", secret: false }], environments: [], privateFileIgnored: true };
    const usage: Usage = { kind: "request", path: PATH, index: 0, name: "List", method: "GET", url: "{{host}}/books", field: { kind: "url" }, disabled: false, start: 0, end: 8 };

    const renaming = app.renameVariable("host");
    app.closeRenaming({ name: "base", usages: [usage] });
    expect(await renaming).toBe(false);
    expect(saveEnvironments).not.toHaveBeenCalled();
    expect(errors()).toEqual([FILE_HELD]);
    expect(app.texts.typed(PATH, fileView)?.text).toBe(BROKEN);
  });
});

describe("the request under a file view's cursor (#167)", () => {
  const TEXT = "@host = https://example.com\n\n### List\nGET {{host}}/books\n\n### Create\nPOST {{host}}/books\n";
  beforeEach(() => {
    api.parseFileText.mockImplementation(async (text: string) => invokeCore("parse_file_text", { text }));
    api.fileText.mockImplementation(async (f: HttpFile) => invokeCore("file_text", { file: f }));
    readHttpFile.mockResolvedValue(invokeCore<HttpFile>("parse_file", { text: TEXT }));
    app.clearTreeSelection();
  });
  const fileTab = () => app.tabs.find((t) => t.kind === "file" && t.path === PATH)!;
  const keyOf = (name: string) => app.docs[PATH].file.requests.find((r) => r.name === name)!._key!;

  it("is the explorer's selection while the file view is active", async () => {
    await app.openFileView(PATH);
    expect(app.selectedRows).toEqual([]);
    app.setFileCursor(fileTab().id, 1);
    expect(app.selectedRows).toEqual([{ path: PATH, key: keyOf("Create") }]);
    app.setFileCursor(fileTab().id, null);
    expect(app.selectedRows).toEqual([]);
  });

  it("is sent from its own tab, opened and made active, when the file view sends", async () => {
    await app.openFileView(PATH);
    app.setFileCursor(fileTab().id, 1);
    api.sendRequest.mockResolvedValueOnce({ id: "r1", status: 201 } as HttpResponse);
    await app.send(fileTab().id);

    expect(api.sendRequest).toHaveBeenCalledTimes(1);
    expect(api.sendRequest.mock.lastCall![0]).toMatchObject({ request: { method: "POST", url: "{{host}}/books" } });
    const tab = app.activeTab as RequestTab;
    expect([tab.kind, tab.key]).toEqual(["request", keyOf("Create")]);
    expect(app.runs[tab.id].response).toMatchObject({ id: "r1" });
  });

  it("is read from text typed just before the send", async () => {
    await app.openFileView(PATH);
    void app.texts.edit(PATH, fileView, TEXT + "\n### Delete\nDELETE {{host}}/books/1\n");
    app.setFileCursor(fileTab().id, 2);
    api.sendRequest.mockResolvedValueOnce({ id: "r1", status: 204 } as HttpResponse);
    await app.send(fileTab().id);
    expect(api.sendRequest.mock.lastCall![0]).toMatchObject({ request: { method: "DELETE", url: "{{host}}/books/1" } });
  });

  it("isn't sent while the text doesn't parse, and isn't selected", async () => {
    await app.openFileView(PATH);
    await app.texts.edit(PATH, fileView, TEXT.replace("POST {{host}}/books", "POST {{host}}/books and more"));
    app.setFileCursor(fileTab().id, 0);
    expect(app.selectedRows).toEqual([]);
    await app.send(fileTab().id);
    expect(api.sendRequest).not.toHaveBeenCalled();
    expect(app.activeTab).toBe(fileTab());
  });

  it("sends nothing outside a request", async () => {
    await app.openFileView(PATH);
    app.setFileCursor(fileTab().id, null);
    await app.send(fileTab().id);
    expect(api.sendRequest).not.toHaveBeenCalled();
  });

  it("a file view can be asked to show a request", async () => {
    await app.openFileView(PATH);
    await app.openFileView(PATH, { key: keyOf("Create") });
    expect(app.fileRequestWanted).toEqual({ tabId: fileTab().id, key: keyOf("Create") });
  });
});

describe("Preview tabs (#245)", () => {
  beforeEach(() => {
    // Forget the tabs earlier tests closed, so the reopen list holds only this test's.
    while (canRun("reopen-tab")) runCommand("reopen-tab");
    app.tabs = [];
    app.activeTabId = null;
  });

  const books = () => fileOf(["GET", "List", "https://x/books"], ["POST", "Create", "https://x/books"], ["GET", "Get", "https://x/books/1"]);
  const shown = () => app.tabs.map((t) => [app.requestFor(t)?.name, !!t.preview]);
  /** Navigates to request `index` of PATH as the sidebar's single click does. */
  const browse = async (index: number) => app.openRequest(PATH, { key: (await app.loadDoc(PATH))!.file.requests[index]._key }, { preview: true });
  /** What the active tab's editor does whenever its request changes, whatever changed it. */
  const editorSees = () => app.activeTabId && app.noteTabEdits(app.activeTabId);

  it("a navigation opens a Preview tab just after the active tab, and the next one replaces it in place", async () => {
    readHttpFile.mockResolvedValueOnce(books());
    await app.openRequest(PATH, { index: 0 });
    await app.openRequest(PATH, { index: 2 });
    app.activeTabId = app.tabs[0].id;

    await browse(1);
    expect(shown()).toEqual([["List", false], ["Create", true], ["Get", false]]);
    expect(app.requestFor(app.activeTab)?.name).toBe("Create");

    app.activeTabId = app.tabs[0].id;
    readHttpFile.mockResolvedValueOnce(fileOf(["GET", "Authors", "https://x/authors"]));
    await app.openRequest("/ws/api/authors.http", { index: 0 }, { preview: true });
    expect(shown()).toEqual([["List", false], ["Authors", true], ["Get", false]]);
    expect(app.requestFor(app.activeTab)?.name).toBe("Authors");
  });

  it("opening a request is kept unless asked for a Preview tab, so other ways of opening are as before", async () => {
    readHttpFile.mockResolvedValueOnce(books());
    await app.openRequest(PATH, { index: 0 });
    await app.openRequest(PATH, { index: 1 });
    expect(shown()).toEqual([["List", false], ["Create", false]]);
  });

  it("navigating to a request already open in any tab focuses that tab and leaves the Preview tab alone", async () => {
    readHttpFile.mockResolvedValueOnce(books());
    await app.openRequest(PATH, { index: 0 });
    await browse(1);
    const tabs = [...app.tabs];

    await browse(0);
    expect(app.tabs).toEqual(tabs);
    expect(shown()).toEqual([["List", false], ["Create", true]]);
    expect(app.activeTabId).toBe(tabs[0].id);

    await browse(1);
    expect(app.tabs).toEqual(tabs);
    expect(app.activeTabId).toBe(tabs[1].id);
  });

  it("a replaced Preview tab doesn't go on the Reopen Closed Tab list; one the user closes does", async () => {
    readHttpFile.mockResolvedValueOnce(books());
    await browse(0);
    await browse(1);
    expect(canRun("reopen-tab")).toBe(false);

    await app.closeTab(app.tabs[0].id);
    runCommand("reopen-tab");
    expect(shown()).toEqual([["Create", false]]);
    expect(canRun("reopen-tab")).toBe(false);
  });

  it("the first change made in the Preview tab's editor keeps it", async () => {
    readHttpFile.mockResolvedValueOnce(books());
    await browse(0);
    const [tab] = app.tabs;
    // As the URL bar, a section or a rename in the tab does: straight into the request.
    app.requestFor(tab)!.headers.items.push({ enabled: true, name: "X-Trace", value: "on" });
    editorSees();
    expect(shown()).toEqual([["List", false]]);

    await browse(1);
    expect(shown()).toEqual([["List", false], ["Create", true]]);
  });

  it("text typed in the Preview tab's Source view keeps it at once", async () => {
    readHttpFile.mockResolvedValueOnce(books());
    await browse(0);
    const [tab] = app.tabs as RequestTab[];
    void app.texts.edit(PATH, sourceView(tab.key), "### List\nGET https://x/books?page=2\n");
    expect(shown()).toEqual([["List", false]]);
  });

  it("Rename from the Preview tab keeps it; Rename from the explorer doesn't", async () => {
    saveHttpFile.mockImplementation(async (_path: string, f: HttpFile) => structuredClone(f));
    readHttpFile.mockResolvedValueOnce(books());
    await browse(0);
    const renaming = app.renameRequest(PATH, (app.tabs[0] as RequestTab).key);
    await vi.waitFor(() => expect(app.dialog).not.toBeNull());
    app.closeDialog("ok", "Listing");
    await renaming;
    editorSees();
    expect(shown()).toEqual([["Listing", true]]);

    runCommand("rename-request");
    await vi.waitFor(() => expect(app.dialog).not.toBeNull());
    app.closeDialog("ok", "All books");
    await vi.waitFor(() => expect(shown()).toEqual([["All books", false]]));
  });

  it("a replaced Preview tab lets go of its response", async () => {
    readHttpFile.mockResolvedValueOnce(books());
    await browse(0);
    const [tab] = app.tabs;
    app.runs[tab.id] = { runId: "r", loading: false, startedAt: 0, response: { id: "r1", status: 200 } as HttpResponse };
    await browse(1);
    expect(app.runs[tab.id]).toBeUndefined();
    expect(api.releaseResponse.mock.calls.map(([id]) => id)).toEqual(["r1"]);
  });

  it("a Send from the Preview tab keeps it", async () => {
    readHttpFile.mockResolvedValueOnce(books());
    await browse(0);
    api.sendRequest.mockResolvedValueOnce({ id: "r1", status: 200 } as HttpResponse);
    await app.send(app.tabs[0].id);
    expect(shown()).toEqual([["List", false]]);
  });

  it("looking around the Preview tab (its section, its response view) leaves it a Preview tab", async () => {
    readHttpFile.mockResolvedValueOnce(books());
    await browse(0);
    const [tab] = app.tabs as RequestTab[];
    app.showSection(tab.id, "headers");
    tab.responseView.tab = "headers";
    tab.responseView.wrap = true;
    editorSees();
    expect(shown()).toEqual([["List", true]]);
  });

  it("a Run that includes the Preview tab's request leaves it a Preview tab", async () => {
    app.root = "/ws";
    app.settings = null;
    app.envName = null;
    app.envSet = null;
    app.envFolders = [];
    api.runRequests.mockResolvedValue({ cancelled: false });
    readHttpFile.mockResolvedValueOnce(books());
    await browse(0);

    await app.runFile(PATH);
    editorSees();

    expect(api.runRequests).toHaveBeenCalled();
    expect(shown()).toEqual([["List", true]]);
  });

  it("Rename variable rewriting the Preview tab's request leaves it a Preview tab", async () => {
    app.root = "/ws";
    app.envFolders = [];
    app.envSet = { shared: [], environments: [{ name: "dev", variables: [{ name: "token", value: "t", secret: true }] }], privateFileIgnored: true };
    saveEnvironments.mockResolvedValue({ gitignoreUpdated: false });
    loadEnvironments.mockImplementation(async () => structuredClone(saveEnvironments.mock.lastCall?.[0] ?? app.envSet));
    saveHttpFile.mockImplementation(async (_path: string, f: HttpFile) => structuredClone(f));
    readHttpFile.mockResolvedValueOnce(fileOf(["GET", "List", "{{token}}/books"], ["GET", "Get", "https://x/1"]));
    await browse(0);

    const done = app.renameVariable("token");
    app.closeRenaming({
      name: "apiToken",
      usages: [{ kind: "request", path: PATH, index: 0, name: "List", method: "GET", url: "{{token}}/books", field: { kind: "url" }, disabled: false, start: 0, end: 9 }],
    });
    expect(await done).toBe(true);
    editorSees();

    expect(app.requestFor(app.tabs[0])?.url).toBe("{{apiToken}}/books");
    expect(shown()).toEqual([["List", true]]);
  });

  describe("with edits made elsewhere", () => {
    // The real core (WASM) reads and writes the file view's text, as the shell does.
    const TEXT = "@host = https://example.com\n\n### List\nGET {{host}}/books\n\n### Create\nPOST {{host}}/books\n";
    beforeEach(() => {
      api.parseFileText.mockImplementation(async (text: string) => invokeCore("parse_file_text", { text }));
      api.fileText.mockImplementation(async (f: HttpFile) => invokeCore("file_text", { file: f }));
      api.parseRequest.mockImplementation(async (text: string) => invokeCore("parse_request", { text }));
      api.requestSource.mockImplementation(async (request: unknown) => invokeCore("request_source", { request }));
      readHttpFile.mockResolvedValueOnce(invokeCore<HttpFile>("parse_file", { text: TEXT }));
    });

    it("replaces a Preview tab with unsaved edits without asking, and the edits stay in the document", async () => {
      await app.openFileView(PATH);
      await browse(0);
      await app.texts.edit(PATH, fileView, TEXT.replace("### List", "### Listing"));
      const list = app.docs[PATH].file.requests[0];
      expect(app.isRequestDirty(PATH, list._key!)).toBe(true);
      editorSees();
      // Changed from the file view, not from the tab: still a Preview tab.
      expect(shown()).toEqual([[undefined, false], ["Listing", true]]);

      await browse(1);

      expect(app.dialog).toBeNull();
      expect(shown()).toEqual([[undefined, false], ["Create", true]]);
      expect(app.docs[PATH].file.requests[0].name).toBe("Listing");
      expect(app.isRequestDirty(PATH, list._key!)).toBe(true);
    });
  });

  it("a kept open (the sidebar's double-click) of the request in the Preview tab keeps that tab: one tab, kept", async () => {
    readHttpFile.mockResolvedValueOnce(books());
    // The double-click's first click opened the Preview tab.
    await browse(0);
    await app.openRequest(PATH, { key: app.docs[PATH].file.requests[0]._key });
    expect(shown()).toEqual([["List", false]]);

    await browse(1);
    expect(shown()).toEqual([["List", false], ["Create", true]]);
    await app.openRequest(PATH, { key: app.docs[PATH].file.requests[0]._key });
    expect(shown()).toEqual([["List", false], ["Create", true]]);
  });
});

describe("Preview tabs (#246)", () => {
  beforeEach(() => {
    // Forget the tabs earlier tests closed, so the reopen list holds only this test's.
    while (canRun("reopen-tab")) runCommand("reopen-tab");
    app.tabs = [];
    app.activeTabId = null;
  });

  const books = () => fileOf(["GET", "List", "https://x/books"], ["POST", "Create", "https://x/books"]);
  const shown = () => app.tabs.map((t) => [app.requestFor(t)?.name, !!t.preview]);
  /** Navigates to request `index` of PATH as the sidebar's single click does. */
  const browse = async (index: number) => app.openRequest(PATH, { key: (await app.loadDoc(PATH))!.file.requests[index]._key }, { preview: true });

  it("Keep open is enabled only on the Preview tab and keeps it: the next navigation opens a new Preview tab beside it", async () => {
    readHttpFile.mockResolvedValueOnce(books());
    await app.openRequest(PATH, { index: 0 });
    expect(canRun("keep-tab")).toBe(false);

    await browse(1);
    expect(canRun("keep-tab")).toBe(true);
    expect(runCommand("keep-tab")).toBe(true);
    expect(shown()).toEqual([["List", false], ["Create", false]]);
    expect(canRun("keep-tab")).toBe(false);

    readHttpFile.mockResolvedValueOnce(fileOf(["GET", "Authors", "https://x/authors"]));
    await app.openRequest("/ws/api/authors.http", { index: 0 }, { preview: true });
    expect(shown()).toEqual([["List", false], ["Create", false], ["Authors", true]]);
  });

  it("keeping a kept tab (a double-click on it) changes nothing", async () => {
    readHttpFile.mockResolvedValueOnce(books());
    await app.openRequest(PATH, { index: 0 });
    await browse(1);
    app.keepTab(app.tabs[0].id);
    expect(shown()).toEqual([["List", false], ["Create", true]]);
  });
});

describe("Preview tabs (#247)", () => {
  beforeEach(() => {
    // Forget the tabs earlier tests closed, so the reopen list holds only this test's.
    while (canRun("reopen-tab")) runCommand("reopen-tab");
    app.tabs = [];
    app.activeTabId = null;
  });

  const books = () => fileOf(["GET", "List", "https://x/books"], ["POST", "Create", "https://x/books"], ["GET", "Get", "https://x/books/1"]);
  /** Each tab, as [its request's name (a file view: "file"), whether it's the Preview tab]. */
  const shown = () => app.tabs.map((t) => [t.kind === "file" ? "file" : app.requestFor(t)?.name, !!t.preview]);
  /** Navigates to request `index` of PATH as the sidebar's single click does. */
  const browse = async (index: number) => app.openRequest(PATH, { key: (await app.loadDoc(PATH))!.file.requests[index]._key }, { preview: true });

  it("a File view opened as a navigation is the Preview tab: it replaces the one there is, and the next navigation replaces it", async () => {
    readHttpFile.mockResolvedValueOnce(books());
    await app.openRequest(PATH, { index: 0 });
    await browse(1);

    await app.openFileView(PATH, {}, { preview: true });
    expect(shown()).toEqual([["List", false], ["file", true]]);
    expect(app.activeTab?.kind).toBe("file");

    await browse(2);
    expect(shown()).toEqual([["List", false], ["Get", true]]);
  });

  it("opening a File view is kept unless asked for a Preview tab; a kept open of the previewed File view keeps it", async () => {
    readHttpFile.mockResolvedValueOnce(books());
    await app.openFileView(PATH);
    expect(shown()).toEqual([["file", false]]);

    app.tabs = [];
    await app.openFileView(PATH, {}, { preview: true });
    await app.openFileView(PATH);
    expect(shown()).toEqual([["file", false]]);
  });

  it("navigating to a File view already open focuses it and leaves the Preview tab alone", async () => {
    readHttpFile.mockResolvedValueOnce(books());
    await app.openFileView(PATH);
    await browse(0);
    const tabs = [...app.tabs];

    await app.openFileView(PATH, { line: 4 }, { preview: true });
    expect(app.tabs).toEqual(tabs);
    expect(shown()).toEqual([["file", false], ["List", true]]);
    expect(app.activeTabId).toBe(tabs[0].id);
    expect(app.fileLineWanted).toEqual({ tabId: tabs[0].id, line: 4 });
  });

  it("the first text edit in a File view Preview tab keeps it", async () => {
    readHttpFile.mockResolvedValueOnce(books());
    await app.openFileView(PATH, {}, { preview: true });
    void app.texts.edit(PATH, fileView, "### List\nGET https://x/books?page=2\n");
    expect(shown()).toEqual([["file", false]]);
  });

  it("a sidebar search hit opens a Preview tab, and the next one replaces it", async () => {
    readHttpFile.mockResolvedValueOnce(books());
    await app.openRequest(PATH, { index: 0 });
    await app.openSearchHit({ path: PATH, index: 1, name: "Create", method: "POST", url: "https://x/books" });
    expect(shown()).toEqual([["List", false], ["Create", true]]);

    await app.openSearchHit({ path: PATH, index: 2, name: "Get", method: "GET", url: "https://x/books/1" });
    expect(shown()).toEqual([["List", false], ["Get", true]]);

    // One already open is focused, the Preview tab left alone.
    await app.openSearchHit({ path: PATH, index: 0, name: "List", method: "GET", url: "https://x/books" });
    expect(shown()).toEqual([["List", false], ["Get", true]]);
    expect(app.activeTabId).toBe(app.tabs[0].id);
  });

  it("a Find usages result opens its request in a Preview tab, on the field holding it", async () => {
    readHttpFile.mockResolvedValueOnce(books());
    await app.openRequest(PATH, { index: 0 });
    const usage = (index: number, name: string, method: string, url: string): Usage => ({
      kind: "request",
      path: PATH,
      index,
      name,
      method,
      url,
      field: { kind: "url" },
      disabled: false,
      start: 0,
      end: 4,
    });

    await app.openUsage(usage(1, "Create", "POST", "https://x/books"));
    expect(shown()).toEqual([["List", false], ["Create", true]]);
    expect(app.fieldWanted).toEqual({ tabId: app.activeTabId, field: { kind: "url" } });

    await app.openUsage(usage(2, "Get", "GET", "https://x/books/1"));
    expect(shown()).toEqual([["List", false], ["Get", true]]);
  });

  it("a File variable's Find usages result opens its file's request in a Preview tab", async () => {
    readHttpFile.mockResolvedValueOnce(books());
    await app.openUsage({ kind: "fileVariable", path: PATH, index: 0, name: "base", start: 0, end: 8 });
    expect(shown()).toEqual([["List", true]]);
  });

  describe("what creates or changes something opens a kept tab, beside the Preview tab", () => {
    beforeEach(async () => {
      saveHttpFile.mockImplementation(async (_path: string, f: HttpFile) => structuredClone(f));
      readHttpFile.mockResolvedValueOnce(books());
      await app.openRequest(PATH, { index: 0 });
      await browse(1);
      app.activeTabId = app.tabs[0].id;
    });

    it("new request", async () => {
      await app.addRequest(PATH, { ...newRequest("Archive"), method: "POST", url: "https://x/archive" });
      expect(shown()).toEqual([["List", false], ["Archive", false], ["Create", true]]);
    });

    it("new file", async () => {
      readHttpFile.mockResolvedValueOnce(fileOf(["GET", "New request", "https://httpbin.org/get"]));
      await answerPrompt(app.createFile("/ws"), "new.http");
      expect(shown()).toEqual([["List", false], ["New request", false], ["Create", true]]);
    });

    it("Duplicate", async () => {
      await app.duplicateRequest(PATH, (app.tabs[0] as RequestTab).key);
      expect(shown()).toEqual([["List", false], ["List copy", false], ["Create", true]]);
    });

    it("History's Restore request", async () => {
      api.parseRequest.mockImplementationOnce(async (text: string) => invokeCore("parse_request", { text }));
      await app.restoreRequest(PATH, null, "### Restored\nGET https://x/restored\n");
      expect(shown()).toEqual([["List", false], ["Restored", false], ["Create", true]]);
    });

    it("Send `name` first", async () => {
      app.envName = null;
      app.envSet = null;
      app.envFolders = [];
      app.docs[PATH].file.requests[2].directives = [{ name: "name", value: "item" }];
      api.sendRequest.mockResolvedValueOnce({ id: "r1", status: 200 } as HttpResponse);
      await app.sendFirst(app.tabs[0].id, "item");
      expect(shown()).toEqual([["List", false], ["Get", false], ["Create", true]]);
    });

    it("Reopen Closed Tab", async () => {
      await app.closeTab(app.tabs[0].id);
      app.reopenClosedTab();
      expect(shown()).toEqual([["List", false], ["Create", true]]);
    });
  });

  it("a request typed back into the File view comes back in a kept tab, as it was", async () => {
    const TEXT = "@host = https://example.com\n\n### List\nGET {{host}}/books\n\n### Create\nPOST {{host}}/books\n";
    api.parseFileText.mockImplementation(async (text: string) => invokeCore("parse_file_text", { text }));
    api.fileText.mockImplementation(async (f: HttpFile) => invokeCore("file_text", { file: f }));
    readHttpFile.mockResolvedValueOnce(invokeCore<HttpFile>("parse_file", { text: TEXT }));
    await app.openRequest(PATH, { index: 0 });
    await app.openFileView(PATH);
    await browse(1);
    app.activeTabId = app.tabs[1].id;

    await app.texts.edit(PATH, fileView, "@host = https://example.com\n\n### Create\nPOST {{host}}/books\n");
    expect(shown()).toEqual([["file", false], ["Create", true]]);
    await app.texts.edit(PATH, fileView, TEXT);
    expect(shown()).toEqual([["List", false], ["file", false], ["Create", true]]);
  });

  describe("a Send from a File view", () => {
    const TEXT = "@host = https://example.com\n\n### List\nGET {{host}}/books\n\n### Create\nPOST {{host}}/books\n";
    beforeEach(() => {
      api.parseFileText.mockImplementation(async (text: string) => invokeCore("parse_file_text", { text }));
      api.fileText.mockImplementation(async (f: HttpFile) => invokeCore("file_text", { file: f }));
      readHttpFile.mockResolvedValueOnce(invokeCore<HttpFile>("parse_file", { text: TEXT }));
      api.sendRequest.mockResolvedValueOnce({ id: "r1", status: 201 } as HttpResponse);
    });
    const fileTab = () => app.tabs.find((t) => t.kind === "file")!;

    it("from the Preview tab keeps it, and opens the request under the cursor in a kept tab", async () => {
      await app.openFileView(PATH, {}, { preview: true });
      app.setFileCursor(fileTab().id, 1);
      await app.send(fileTab().id);
      expect(shown()).toEqual([["file", false], ["Create", false]]);
      expect(app.requestFor(app.activeTab)?.name).toBe("Create");
    });

    it("keeps the Preview tab already showing the request under the cursor", async () => {
      await app.openFileView(PATH);
      await browse(1);
      app.activeTabId = fileTab().id;
      app.setFileCursor(fileTab().id, 1);
      await app.send(fileTab().id);
      expect(shown()).toEqual([["file", false], ["Create", false]]);
    });
  });
});

describe("Discard changes (#411)", () => {
  const BOOKS = () => fileOf(["GET", "List", "https://x/books"], ["POST", "Create", "https://x/books"]);

  it("on a request puts it back as last saved; its tab stays open, clean", async () => {
    const [list, create] = await openAll(BOOKS());
    app.requestFor(list)!.url = "https://x/books?edited";
    app.requestFor(create)!.url = "https://x/books/new";
    expect(app.hasUnsavedEdits(PATH, list.key)).toBe(true);

    await app.discardChanges({ kind: "request", path: PATH, key: list.key });

    expect(app.dialog).toBeNull();
    expect(app.requestFor(list)!.url).toBe("https://x/books");
    expect(app.isRequestDirty(PATH, list.key)).toBe(false);
    expect(app.hasUnsavedEdits(PATH, list.key)).toBe(false);
    expect(app.tabs.map((t) => t.id)).toEqual([list.id, create.id]);
    // Only that request: the other keeps its edits.
    expect(app.requestFor(create)!.url).toBe("https://x/books/new");
    expect(saveHttpFile).not.toHaveBeenCalled();
    expect(readHttpFile).toHaveBeenCalledTimes(1);
  });

  it("on a request never saved drops it and closes its tab", async () => {
    const [list] = await openAll(BOOKS());
    app.requestFor(list)!.url = "https://x/books?edited";
    await app.addRequest(PATH, { ...newRequest("Archive"), method: "POST", url: "https://x/archive" });
    const archive = app.activeTab as RequestTab;
    expect(app.hasUnsavedEdits(PATH, archive.key)).toBe(true);

    await app.discardChanges({ kind: "request", path: PATH, key: archive.key });

    expect(app.docs[PATH].file.requests.map((r) => r.name)).toEqual(["List", "Create"]);
    expect(app.tabs.map((t) => t.id)).not.toContain(archive.id);
    expect(app.tabs).toHaveLength(2);
    expect(app.isRequestDirty(PATH, list.key)).toBe(true);
  });

  it("on an Orphaned tab's request puts back its last saved state; the tab stays an Orphaned tab", async () => {
    const [, create] = await openAll(BOOKS());
    app.requestFor(create)!.url = "https://x/books/new";
    readHttpFile.mockResolvedValueOnce(fileOf(["GET", "List", "https://x/books"]));
    await app.reload(PATH);
    expect(app.isOrphaned(create)).toBe(true);

    await app.discardChanges({ kind: "request", path: PATH, key: create.key });

    expect(app.requestFor(create)!.url).toBe("https://x/books");
    expect(app.isOrphaned(create)).toBe(true);
    expect(app.dirtyDocs()).toEqual([]);
  });

  it("on a file drops every unsaved edit: changed, added and deleted requests, and file variables", async () => {
    const disk = () => fileOf(["GET", "List", "https://x/books"], ["POST", "Create", "https://x/books"], ["DELETE", "Remove", "https://x/books/1"]);
    const [list, create, remove] = await openAll(disk());
    const doc = app.docs[PATH];
    app.requestFor(list)!.url = "https://x/books?edited";
    doc.file.header.variables.push({ name: "host", value: "https://x" });
    await app.addRequest(PATH, { ...newRequest("Archive"), method: "POST", url: "https://x/archive" });
    const archive = app.activeTab as RequestTab;
    const deleting = app.deleteRows([{ path: PATH, key: create.key }]);
    await answer("delete");
    await deleting;
    expect(app.hasUnsavedEdits(PATH)).toBe(true);
    expect(app.hasUnsavedEdits("/ws/api")).toBe(true);

    readHttpFile.mockResolvedValueOnce(disk());
    await app.discardChanges({ kind: "file", path: PATH });

    expect(app.dialog).toBeNull();
    expect(saveHttpFile).not.toHaveBeenCalled();
    expect(app.isDocDirty(PATH)).toBe(false);
    expect(app.hasUnsavedEdits("/ws/api")).toBe(false);
    // The request deleted but not saved is back.
    expect(app.docs[PATH].file.requests.map((r) => r.name)).toEqual(["List", "Create", "Remove"]);
    expect(app.docs[PATH].file.header.variables).toEqual([]);
    // Open tabs stay open on the version on disk; the never-saved request's closes.
    expect(app.tabs.map((t) => t.id)).toEqual([list.id, remove.id]);
    expect(app.tabs.map((t) => t.id)).not.toContain(archive.id);
    expect(app.requestFor(list)!.url).toBe("https://x/books");
    expect(app.isOrphaned(list)).toBe(false);
  });

  it("on a file keeps tabs on requests whose name, method and URL were all edited", async () => {
    const [list, create] = await openAll(BOOKS());
    Object.assign(app.requestFor(list)!, { name: "Everything", method: "PUT", url: "https://x/all" });

    readHttpFile.mockResolvedValueOnce(BOOKS());
    await app.discardChanges({ kind: "file", path: PATH });

    expect(app.tabs.map((t) => t.id)).toEqual([list.id, create.id]);
    expect(app.requestFor(list)).toMatchObject({ name: "List", method: "GET", url: "https://x/books" });
    expect(app.isOrphaned(list)).toBe(false);
    expect(app.isDocDirty(PATH)).toBe(false);
  });

  describe("while text doesn't parse", () => {
    // The real core (WASM) reads the text.
    const TEXT = "@host = https://example.com\n\n### List\nGET {{host}}/books\n\n### Create\nPOST {{host}}/books\n";
    const parsed = () => invokeCore<HttpFile>("parse_file", { text: TEXT });
    beforeEach(() => {
      api.parseFileText.mockImplementation(async (text: string) => invokeCore("parse_file_text", { text }));
      api.fileText.mockImplementation(async (f: HttpFile) => invokeCore("file_text", { file: f }));
      api.parseRequest.mockImplementation(async (text: string) => invokeCore("parse_request", { text }));
      api.requestSource.mockImplementation(async (request: unknown) => invokeCore("request_source", { request }));
    });

    it("a file whose file view text doesn't parse reads as on disk again, its views clean and editable", async () => {
      const [list, create] = await openAll(parsed());
      await app.openFileView(PATH);
      // An edit that parses, then one that doesn't.
      await app.texts.edit(PATH, fileView, TEXT.replace("GET {{host}}/books", "GET {{host}}/books/all"));
      expect(app.requestFor(list)!.url).toBe("{{host}}/books/all");
      await app.texts.edit(PATH, fileView, TEXT.replace("POST {{host}}/books", "POST {{host}}/books and more"));
      expect(app.texts.isInvalid(PATH, fileView)).toBe(true);
      expect(app.hasUnsavedEdits(PATH)).toBe(true);

      readHttpFile.mockResolvedValueOnce(parsed());
      await app.discardChanges({ kind: "file", path: PATH });

      expect(errors()).toEqual([]);
      expect(app.texts.isInvalid(PATH, fileView)).toBe(false);
      expect(app.texts.typed(PATH, fileView)).toBeNull();
      expect(app.isDocDirty(PATH)).toBe(false);
      expect(app.requestFor(list)!.url).toBe("{{host}}/books");
      expect(app.tabs.map((t) => t.id)).toEqual([list.id, create.id, app.tabs[2].id]);
      expect([app.texts.lock(list), app.texts.lock(create)]).toEqual([null, null]);
    });

    it("isn't offered on a request while its file view text doesn't parse; the file's still is", async () => {
      const [list] = await openAll(parsed());
      await app.openFileView(PATH);
      await app.texts.edit(PATH, fileView, TEXT.replace("GET {{host}}/books", "GET {{host}}/books/all"));
      await app.texts.edit(PATH, fileView, TEXT.replace("GET {{host}}/books", "GET {{host}}/books/all and more"));
      expect(app.texts.isInvalid(PATH, fileView)).toBe(true);
      expect(app.isRequestDirty(PATH, list.key)).toBe(true);

      expect(app.hasUnsavedEdits(PATH, list.key)).toBe(false);
      expect(app.hasUnsavedEditsIn([{ path: PATH, key: list.key }])).toBe(false);
      expect(app.hasUnsavedEdits(PATH)).toBe(true);
      expect(app.hasUnsavedEditsIn([{ path: PATH }, { path: PATH, key: list.key }])).toBe(true);

      // Discard changes on a selection leaves such a request alone, with no error.
      await app.discardChanges({ kind: "selection", rows: [{ path: PATH, key: list.key }] });
      expect(app.isRequestDirty(PATH, list.key)).toBe(true);
      expect(app.toasts.filter((t) => t.kind === "error")).toEqual([]);
    });

    it("a request whose Source view text doesn't parse is put back as last saved", async () => {
      const [list, create] = await openAll(parsed());
      await app.texts.edit(PATH, sourceView(create.key), "### Create\nPOST {{host}}/books and more\n");
      expect(app.texts.isInvalid(PATH, sourceView(create.key))).toBe(true);
      expect(app.hasUnsavedEdits(PATH, create.key)).toBe(true);

      await app.discardChanges({ kind: "request", path: PATH, key: create.key });

      expect(errors()).toEqual([]);
      expect(app.texts.isInvalid(PATH, sourceView(create.key))).toBe(false);
      expect(app.isDocDirty(PATH)).toBe(false);
      expect(app.tabs.map((t) => t.id)).toEqual([list.id, create.id]);
    });
  });

  describe("on a folder", () => {
    const OTHER = "/ws/api/v2/orders.http";
    const ELSEWHERE = "/ws/docs/notes.http";
    async function editFiles(...paths: string[]) {
      for (const p of paths) {
        readHttpFile.mockResolvedValueOnce(BOOKS());
        const doc = (await app.loadDoc(p))!;
        doc.file.requests[0].url = "https://x/books?edited";
      }
    }

    it("discards every Request file under it with unsaved edits, after one confirmation naming how many", async () => {
      await editFiles(PATH, OTHER, ELSEWHERE);
      expect(app.hasUnsavedEdits("/ws/api")).toBe(true);

      readHttpFile.mockImplementation(async () => BOOKS());
      const discarding = app.discardChanges({ kind: "folder", path: "/ws/api" });
      await vi.waitFor(() => expect(app.dialog).not.toBeNull());
      expect(app.dialog!.message).toContain("2 files");
      expect(app.dialog!.buttons.map((b) => b.label)).toEqual(["Cancel", "Discard changes"]);
      app.closeDialog("discard");
      await discarding;

      expect(app.dirtyDocs()).toEqual([ELSEWHERE]);
      expect(app.hasUnsavedEdits("/ws/api")).toBe(false);
    });

    it("Cancel discards nothing", async () => {
      await editFiles(PATH, OTHER);
      const discarding = app.discardChanges({ kind: "folder", path: "/ws/api" });
      await answer("cancel");
      await discarding;

      expect(app.dirtyDocs().sort()).toEqual([PATH, OTHER]);
      expect(readHttpFile).toHaveBeenCalledTimes(2);
    });

    it("asks nothing when only one file under it has unsaved edits", async () => {
      await editFiles(OTHER, ELSEWHERE);
      readHttpFile.mockImplementation(async () => BOOKS());
      await app.discardChanges({ kind: "folder", path: "/ws/api" });

      expect(app.dialog).toBeNull();
      expect(app.dirtyDocs()).toEqual([ELSEWHERE]);
    });
  });

  describe("on the Explorer selection (#414)", () => {
    const OTHER = "/ws/api/v2/orders.http";
    const NOTES = "/ws/docs/notes.http";
    const LEFT = "/ws/left.http";
    async function editFile(p: string) {
      readHttpFile.mockResolvedValueOnce(BOOKS());
      const doc = (await app.loadDoc(p))!;
      doc.file.requests[0].url = "https://x/books?edited";
    }

    it("discards a selected request, a selected file and the Request files under a selected folder, after one confirmation naming how many files", async () => {
      const [list, create] = await openAll(BOOKS());
      app.requestFor(list)!.url = "https://x/books?edited";
      app.requestFor(create)!.url = "https://x/books/new";
      await editFile(OTHER);
      await editFile(NOTES);
      await editFile(LEFT);
      const rows = [{ path: PATH, key: list.key }, { path: "/ws/api/v2" }, { path: NOTES }];
      expect(app.hasUnsavedEditsIn(rows)).toBe(true);

      readHttpFile.mockImplementation(async () => BOOKS());
      const discarding = app.discardChanges({ kind: "selection", rows });
      await vi.waitFor(() => expect(app.dialog).not.toBeNull());
      expect(app.dialog!.message).toContain("3 files");
      expect(app.dialog!.buttons.map((b) => b.label)).toEqual(["Cancel", "Discard changes"]);
      app.closeDialog("discard");
      await discarding;

      // Only the selected request of its file: the other keeps its edits.
      expect(app.requestFor(list)!.url).toBe("https://x/books");
      expect(app.requestFor(create)!.url).toBe("https://x/books/new");
      expect(app.dirtyDocs().sort()).toEqual([PATH, LEFT].sort());
      expect(app.hasUnsavedEditsIn(rows)).toBe(false);
    });

    it("Cancel discards nothing", async () => {
      await editFile(OTHER);
      await editFile(NOTES);
      const discarding = app.discardChanges({ kind: "selection", rows: [{ path: OTHER }, { path: NOTES }] });
      await answer("cancel");
      await discarding;

      expect(app.dirtyDocs().sort()).toEqual([OTHER, NOTES].sort());
    });

    it("asks nothing when only one file is affected, however many of its rows are selected", async () => {
      const [list, create] = await openAll(BOOKS());
      app.requestFor(list)!.url = "https://x/books?edited";
      app.requestFor(create)!.url = "https://x/books/new";
      await editFile(NOTES);
      readHttpFile.mockImplementation(async () => BOOKS());

      // A request whose file is selected too is discarded with the file, once.
      await app.discardChanges({ kind: "selection", rows: [{ path: PATH, key: list.key }, { path: PATH, key: create.key }, { path: "/ws/api" }, { path: "/ws/docs/other.http" }] });

      expect(app.dialog).toBeNull();
      expect(app.dirtyDocs()).toEqual([NOTES]);
      expect(app.tabs.map((t) => t.id)).toEqual([list.id, create.id]);
    });

    it("has nothing to discard when no selected row has unsaved edits", async () => {
      const [list, create] = await openAll(BOOKS());
      app.requestFor(create)!.url = "https://x/books/new";
      await editFile(NOTES);
      expect(app.hasUnsavedEditsIn([{ path: PATH, key: list.key }, { path: "/ws/api/v2" }])).toBe(false);
    });
  });
});

describe("Save on the Explorer selection (#424)", () => {
  const BOOKS = () => fileOf(["GET", "List", "https://x/books"], ["POST", "Create", "https://x/books"]);
  const OTHER = "/ws/api/v2/orders.http";
  const DEEP = "/ws/api/v2/deep/more.http";
  const NOTES = "/ws/docs/notes.http";
  const LEFT = "/ws/left.http";
  const CLEAN = "/ws/api/v2/clean.http";
  async function load(p: string, edited = true) {
    readHttpFile.mockResolvedValueOnce(BOOKS());
    const doc = (await app.loadDoc(p))!;
    if (edited) doc.file.requests[0].url = "https://x/books?edited";
  }
  const savedPaths = () => saveHttpFile.mock.calls.map((c) => c[0] as string);
  beforeEach(() => {
    saveHttpFile.mockImplementation(async (_path: string, f: HttpFile) => structuredClone(f));
  });

  it("saves every unsaved Request file under a selected folder, a selected file and a selected request's file, each once", async () => {
    const [list, create] = await openAll(BOOKS());
    app.requestFor(list)!.url = "https://x/books?edited";
    await load(OTHER);
    await load(DEEP);
    await load(CLEAN, false);
    await load(NOTES);
    await load(LEFT);
    const rows = [{ path: "/ws/api/v2" }, { path: OTHER }, { path: NOTES }, { path: PATH, key: list.key }, { path: PATH, key: create.key }];
    expect(app.canSaveRows(rows)).toBe(true);

    expect(await app.saveRows(rows)).toBe(true);

    expect(app.dialog).toBeNull();
    expect(savedPaths().sort()).toEqual([OTHER, DEEP, NOTES, PATH].sort());
    expect(app.dirtyDocs()).toEqual([LEFT]);
    expect(app.canSaveRows(rows)).toBe(false);
  });

  it("has nothing to save when nothing the rows cover has unsaved edits", async () => {
    const [list] = await openAll(BOOKS());
    await load(CLEAN, false);
    await load(NOTES);
    const rows = [{ path: PATH, key: list.key }, { path: "/ws/api/v2" }, { path: "/ws/api/.env.json" }];
    expect(app.canSaveRows(rows)).toBe(false);

    await app.saveRows(rows);

    expect(saveHttpFile).not.toHaveBeenCalled();
    expect(app.dialog).toBeNull();
  });

  describe("while text doesn't parse", () => {
    const TEXT = "@host = https://example.com\n\n### List\nGET {{host}}/books\n\n### Create\nPOST {{host}}/books\n";
    const parsed = () => invokeCore<HttpFile>("parse_file", { text: TEXT });
    beforeEach(() => {
      api.parseRequest.mockImplementation(async (text: string) => invokeCore("parse_request", { text }));
      api.requestSource.mockImplementation(async (request: unknown) => invokeCore("request_source", { request }));
      saveHttpFile.mockImplementation(async (_path: string, file: HttpFile) => invokeCore("parse_file", { text: invokeCore<string>("file_text", { file }) }));
    });

    /** Two texts that don't parse: the Source views of both requests at PATH; and an edit in NOTES. */
    async function twoBroken() {
      const [list, create] = await openAll(parsed());
      await app.texts.edit(PATH, sourceView(list.key), "### List\nGET {{host}}/books and more\n\n");
      await app.texts.edit(PATH, sourceView(create.key), "### Create\nPOST {{host}}/books and more\n");
      await load(NOTES);
      return [list, create];
    }

    it("asks Save as written / Revert to last valid once for each, then saves every file", async () => {
      const [list] = await twoBroken();
      const saving = app.saveRows([{ path: PATH, key: list.key }, { path: NOTES }]);
      expect(await answer("written")).toBe('Save "List" as written?');
      expect(await answer("revert")).toBe('Save "Create" as written?');
      expect(await saving).toBe(true);

      expect(app.dialog).toBeNull();
      expect(savedPaths().sort()).toEqual([NOTES, PATH].sort());
      expect(app.dirtyDocs()).toEqual([]);
      expect(app.requestFor(list)!.url).toBe("{{host}}/books and more");
    });

    it.each([["the first"], ["the second"]])("Cancel on %s dialog saves nothing", async (which) => {
      const [list, create] = await twoBroken();
      const saving = app.saveRows([{ path: PATH, key: list.key }, { path: NOTES }]);
      if (which === "the second") await answer("written");
      await answer("cancel");
      expect(await saving).toBe(false);

      expect(saveHttpFile).not.toHaveBeenCalled();
      expect(app.dirtyDocs().sort()).toEqual([NOTES, PATH].sort());
      expect(app.texts.isInvalid(PATH, sourceView(list.key))).toBe(true);
      expect(app.texts.isInvalid(PATH, sourceView(create.key))).toBe(true);
    });
  });
});

describe("Undo Delete and Undo Discard (#415)", () => {
  const ZOO = "/ws/zoo.http";
  let disk: Record<string, HttpFile>;
  beforeEach(() => {
    forceOS("mac");
    app.root = "/ws";
    app.expanded = {};
    app.clearTreeSelection();
    app.tree = {
      name: "ws",
      path: "/ws",
      kind: "dir",
      children: [
        {
          name: "api",
          path: "/ws/api",
          kind: "dir",
          children: [
            { name: "v2", path: "/ws/api/v2", kind: "dir", children: [] },
            { name: "books.http", path: PATH, kind: "file" },
          ],
        },
        { name: "zoo.http", path: ZOO, kind: "file" },
      ],
    };
    const books = fileOf(["GET", "Books", "https://x/books"], ["POST", "Book", "https://x/book"], ["DELETE", "Unbook", "https://x/book/1"]);
    books.requests[1].leading = "# Writing\n\n";
    disk = { [PATH]: books, [ZOO]: fileOf(["GET", "Animals", "https://x/zoo"], ["POST", "Animal", "https://x/animal"]) };
    readHttpFile.mockImplementation(async (path: string) => structuredClone(disk[path]));
    saveHttpFile.mockImplementation(async (path: string, f: HttpFile) => {
      disk[path] = structuredClone(f);
      return structuredClone(f);
    });
  });
  afterEach(() => forceOS(null));

  const keyOf = (path: string, name: string) => app.docs[path].file.requests.find((r) => r.name === name)!._key!;
  const names = (path: string) => app.docs[path].file.requests.map((r) => r.name);
  async function deleting(rows: ExplorerRow[]) {
    const done = app.deleteRows(rows);
    await answer("delete");
    await done;
  }

  it("a Delete, being confirmed, shows no toast; Undo puts the request back with its leading text and saves it back", async () => {
    await app.loadDoc(PATH);
    await deleting([{ path: PATH, key: keyOf(PATH, "Book") }]);
    expect(disk[PATH].requests.map((r) => r.name)).toEqual(["Books", "Unbook"]);

    expect(app.toasts).toEqual([]);
    expect(app.undoLabel).toBe("Undo Delete");
    void app.undo();
    await vi.waitFor(() => expect(names(PATH)).toEqual(["Books", "Book", "Unbook"]));

    await vi.waitFor(() => expect(disk[PATH].requests.map((r) => [r.name, r.leading])).toEqual([["Books", ""], ["Book", "# Writing\n\n"], ["Unbook", ""]]));
    expect(app.isDocDirty(PATH)).toBe(false);
    expect(app.undoLabel).toBeNull();
    expect(errors()).toEqual([]);
  });

  it("a request deleted from a file with unsaved edits comes back as an unsaved edit", async () => {
    await app.loadDoc(PATH);
    app.docs[PATH].file.requests[0].url += "?edited";
    await deleting([{ path: PATH, key: keyOf(PATH, "Unbook") }]);
    saveHttpFile.mockClear();

    await app.undo();

    expect(names(PATH)).toEqual(["Books", "Book", "Unbook"]);
    expect(saveHttpFile).not.toHaveBeenCalled();
    expect(app.isDocDirty(PATH)).toBe(true);
    expect(app.docs[PATH].file.requests[0].url).toBe("https://x/books?edited");
  });

  it("undoes a batch as one step, and names in one toast the trashed items the backend can't find again (macOS)", async () => {
    deletePath.mockResolvedValue({ kind: "trashed", item: null });
    await Promise.all([app.loadDoc(PATH), app.loadDoc(ZOO)]);
    await deleting([{ path: PATH, key: keyOf(PATH, "Book") }, { path: PATH, key: keyOf(PATH, "Unbook") }, { path: "/ws/api/v2" }, { path: ZOO, key: keyOf(ZOO, "Animals") }]);
    expect(app.toasts).toEqual([]);
    expect(names(PATH)).toEqual(["Books"]);
    app.toasts = [];

    await app.undo();

    expect(names(PATH)).toEqual(["Books", "Book", "Unbook"]);
    expect(disk[PATH].requests.map((r) => [r.name, r.leading])).toEqual([["Books", ""], ["Book", "# Writing\n\n"], ["Unbook", ""]]);
    expect(disk[PATH].trailing).toBe("");
    expect(names(ZOO)).toEqual(["Animals", "Animal"]);
    expect(app.toasts.map((t) => t.message)).toEqual(['Not restored: "v2" is in the Trash.']);
    expect(app.undoLabel).toBeNull();
  });

  it("Undo restores trashed files and folders from the Trash, files with their unsaved edits and dirty dots", async () => {
    restoreFromTrash.mockResolvedValue("restored");
    await app.loadDoc(ZOO);
    app.docs[ZOO].file.requests[1].url = "https://x/animal?edited";
    const [books] = await openAll(structuredClone(disk[PATH]));
    app.requestFor(books)!.url = "https://x/books?edited";
    await deleting([{ path: "/ws/api" }, { path: ZOO }]);
    expect(app.docs[ZOO]).toBeUndefined();
    expect(app.tabs).toEqual([]);
    getTree.mockClear();

    await app.undo();

    expect(restoreFromTrash.mock.calls).toEqual([
      ["trash:/ws/api", "/ws/api"],
      ["trash:" + ZOO, ZOO],
    ]);
    expect(app.docs[ZOO].file.requests[1].url).toBe("https://x/animal?edited");
    expect(app.isDocDirty(ZOO)).toBe(true);
    expect(app.isRequestDirty(ZOO, app.docs[ZOO].file.requests[1]._key!)).toBe(true);
    expect(app.isRequestDirty(ZOO, app.docs[ZOO].file.requests[0]._key!)).toBe(false);
    expect(app.docs[PATH].file.requests[0].url).toBe("https://x/books?edited");
    expect(app.isDocDirty(PATH)).toBe(true);
    expect(getTree).toHaveBeenCalled();
    // No tab reopens; opening the request shows its restored edits.
    expect(app.tabs).toEqual([]);
    await app.openRequest(PATH, { index: 0 });
    expect(app.requestFor(app.activeTab)!.url).toBe("https://x/books?edited");
    expect(saveHttpFile).not.toHaveBeenCalled();
    expect(app.toasts.filter((t) => t.kind !== "info")).toEqual([]);
  });

  it("Undo restores what it can and names in one toast the items whose path is taken or that are no longer in the Trash, overwriting nothing", async () => {
    await app.loadDoc(ZOO);
    app.docs[ZOO].file.requests[1].url = "https://x/animal?edited";
    await deleting([{ path: "/ws/api/v2" }, { path: PATH }, { path: ZOO }]);
    restoreFromTrash.mockImplementation(async (_item: string, path: string) => (path === ZOO ? "pathTaken" : path === PATH ? "notInTrash" : "restored"));
    app.toasts = [];

    await app.undo();

    expect(restoreFromTrash).toHaveBeenCalledTimes(3);
    expect(app.toasts.map((t) => t.message)).toEqual(['Not restored: "books.http" is no longer in the Trash and "zoo.http"\'s path is taken.']);
    // The file now at zoo.http's path keeps what it has: no unsaved edits are laid over it.
    expect(app.docs[ZOO]).toBeUndefined();
    expect(app.undoLabel).toBeNull();
  });

  it("puts a request back after the request that preceded it if it still exists, else at the end of the file, when the file changed on disk", async () => {
    await app.loadDoc(PATH);
    await deleting([{ path: PATH, key: keyOf(PATH, "Unbook") }]);
    // Edited elsewhere: a request added after Book.
    disk[PATH].requests.push({ ...newRequest("Rebook"), method: "PUT", url: "https://x/book/2" });
    await app.reload(PATH);
    await app.undo();
    expect(names(PATH)).toEqual(["Books", "Book", "Unbook", "Rebook"]);

    await deleting([{ path: PATH, key: keyOf(PATH, "Unbook") }]);
    // Edited elsewhere: Book, which preceded Unbook, is gone.
    disk[PATH].requests = disk[PATH].requests.filter((r) => r.name !== "Book");
    await app.reload(PATH);
    await app.undo();
    expect(names(PATH)).toEqual(["Books", "Rebook", "Unbook"]);
    expect(app.isDocDirty(PATH)).toBe(false);
  });

  it("only the latest action is undoable, once", async () => {
    await app.loadDoc(PATH);
    app.docs[PATH].file.requests[0].url += "?edited";
    await app.discardChanges({ kind: "file", path: PATH });
    await deleting([{ path: PATH, key: keyOf(PATH, "Unbook") }]);

    await app.undo();
    await app.undo();

    expect(names(PATH)).toEqual(["Books", "Book", "Unbook"]);
    expect(app.docs[PATH].file.requests[0].url).toBe("https://x/books");
  });

  it("a confirmed Discard changes shows no toast, and stays undoable", async () => {
    await Promise.all([app.loadDoc(PATH), app.loadDoc(ZOO)]);
    app.docs[PATH].file.requests[0].url += "?edited";
    app.docs[ZOO].file.requests[0].url += "?edited";
    const done = app.discardChanges({ kind: "folder", path: "/ws" });
    await answer("discard");
    await done;

    expect(app.isDocDirty(PATH) || app.isDocDirty(ZOO)).toBe(false);
    expect(app.toasts).toEqual([]);
    expect(app.undoLabel).toBe("Undo Discard");
    await app.undo();
    expect(app.docs[ZOO].file.requests[0].url).toBe("https://x/zoo?edited");
  });

  it("a permanent delete leaves nothing to undo", async () => {
    deletePath.mockResolvedValue({ kind: "trashUnavailable" });
    await app.loadDoc(PATH);
    await deleting([{ path: PATH, key: keyOf(PATH, "Books") }]);
    const done = app.deleteRows([{ path: ZOO }]);
    await answer("delete");
    await answer("delete");
    await done;

    expect(deletePermanently).toHaveBeenCalledWith(ZOO);
    expect(app.undoLabel).toBeNull();
    expect(app.toasts).toEqual([]);
  });

  it("Undo of Discard changes on a file brings back exactly the unsaved edits discarded", async () => {
    const tabs = await openAll(structuredClone(disk[PATH]));
    const doc = app.docs[PATH];
    doc.file.requests[0].url = "https://x/books?edited";
    doc.file.header.variables.push({ name: "host", value: "https://x" });
    await app.addRequest(PATH, { ...newRequest("Archive"), method: "POST", url: "https://x/archive" });
    const added = app.docs[PATH].file.requests.at(-1)!._key!;

    await app.discardChanges({ kind: "file", path: PATH });
    expect(app.isDocDirty(PATH)).toBe(false);
    expect(app.toasts).toEqual([]);
    expect(app.undoLabel).toBe("Undo Discard");

    await app.undo();

    expect(names(PATH)).toEqual(["Books", "Book", "Unbook", "Archive"]);
    expect(app.docs[PATH].file.requests[0].url).toBe("https://x/books?edited");
    expect(app.docs[PATH].file.header.variables).toEqual([{ name: "host", value: "https://x" }]);
    expect(app.isRequestDirty(PATH, added)).toBe(true);
    expect(app.isRequestDirty(PATH, tabs[1].key)).toBe(false);
    // No tab reopens: the never-saved request's tab closed with the discard.
    expect(app.tabs.map((t) => t.id)).toEqual(tabs.map((t) => t.id));
    expect(saveHttpFile).not.toHaveBeenCalled();
  });

  it("Undo of Discard changes on a request, and on a selection, as one step", async () => {
    const [books, book] = await openAll(structuredClone(disk[PATH]));
    await app.loadDoc(ZOO);
    app.requestFor(books)!.url = "https://x/books?edited";
    app.requestFor(book)!.url = "https://x/book?edited";
    app.docs[ZOO].file.requests[1].url = "https://x/animal?edited";

    await app.discardChanges({ kind: "request", path: PATH, key: books.key });
    expect(app.toasts).toEqual([]);
    await app.undo();
    expect(app.requestFor(books)!.url).toBe("https://x/books?edited");

    const discarding = app.discardChanges({ kind: "selection", rows: [{ path: PATH, key: books.key }, { path: ZOO }] });
    await answer("discard");
    await discarding;
    expect(app.dirtyDocs()).toEqual([PATH]);
    await app.undo();
    expect(app.requestFor(books)!.url).toBe("https://x/books?edited");
    expect(app.requestFor(book)!.url).toBe("https://x/book?edited");
    expect(app.docs[ZOO].file.requests[1].url).toBe("https://x/animal?edited");
  });

  it("never overwrites: a file edited since the discard is named as not restored", async () => {
    await app.loadDoc(PATH);
    app.docs[PATH].file.requests[0].url = "https://x/books?edited";
    await app.discardChanges({ kind: "file", path: PATH });
    app.docs[PATH].file.requests[1].url = "https://x/book?newer";

    await app.undo();

    expect(app.docs[PATH].file.requests[0].url).toBe("https://x/books");
    expect(app.docs[PATH].file.requests[1].url).toBe("https://x/book?newer");
    expect(app.toasts.at(-1)?.message).toBe("Not restored: books.http has been changed since.");
  });

  it("the undo step is dropped when another workspace opens", async () => {
    await app.loadDoc(PATH);
    await deleting([{ path: PATH, key: keyOf(PATH, "Books") }]);
    expect(app.undoLabel).toBe("Undo Delete");
    openWorkspace.mockResolvedValue({ root: "/other", tree: { name: "other", path: "/other", kind: "dir", children: [] }, gitignoreUpdated: false });
    getSettings.mockResolvedValue({ environments: {} });
    loadEnvironments.mockResolvedValue({ shared: [], environments: [], privateFileIgnored: true });
    api.loadLayout.mockResolvedValue(null);
    api.saveLayout.mockResolvedValue(undefined);

    await app.openWorkspace("/other");

    expect(app.undoLabel).toBeNull();
  });
});

describe("Copy path on the Explorer selection (#422)", () => {
  // The tree shows api/v2/orders.http before api/books.http, and zoo.http after api/.
  const ORDERS = "/ws/api/v2/orders.http";
  const ZOO = "/ws/zoo.http";
  const files: Record<string, HttpFile> = {};
  beforeEach(async () => {
    app.root = "/ws";
    app.expanded = {};
    app.clearTreeSelection();
    clip.writeClipboard.mockReset();
    clip.writeClipboard.mockImplementation(async () => {});
    app.tree = {
      name: "ws",
      path: "/ws",
      kind: "dir",
      children: [
        {
          name: "api",
          path: "/ws/api",
          kind: "dir",
          children: [
            { name: "v2", path: "/ws/api/v2", kind: "dir", children: [{ name: "orders.http", path: ORDERS, kind: "file" }] },
            { name: "books.http", path: PATH, kind: "file" },
          ],
        },
        { name: "zoo.http", path: ZOO, kind: "file" },
      ],
    };
    files[ORDERS] = fileOf(["GET", "Orders", "https://x/orders"]);
    files[PATH] = fileOf(["GET", "Books", "https://x/books"], ["POST", "Book", "https://x/book"]);
    files[ZOO] = fileOf(["GET", "Animals", "https://x/zoo"], ["POST", "Animal", "https://x/animal"]);
    readHttpFile.mockImplementation(async (path: string) => structuredClone(files[path]));
    await Promise.all([app.loadDoc(ORDERS), app.loadDoc(PATH), app.loadDoc(ZOO)]);
  });

  const keyOf = (path: string, name: string) => app.docs[path].file.requests.find((r) => r.name === name)!._key!;
  /** A mixed selection, picked out of Explorer order: two requests in zoo.http, a folder,
   *  a file and one of that file's requests, and a request in a file under the folder. */
  const mixed = (): ExplorerRow[] => [
    { path: ZOO, key: keyOf(ZOO, "Animal") },
    { path: "/ws/api/v2" },
    { path: PATH, key: keyOf(PATH, "Book") },
    { path: ZOO, key: keyOf(ZOO, "Animals") },
    { path: PATH },
    { path: ORDERS, key: keyOf(ORDERS, "Orders") },
  ];

  it("lists absolute paths in Explorer order, a request standing for its file, each path once", () => {
    expect(app.rowPaths(mixed(), false)).toEqual(["/ws/api/v2", ORDERS, PATH, ZOO]);
  });

  it("lists paths relative to the workspace folder", () => {
    expect(app.rowPaths(mixed(), true)).toEqual(["api/v2", "api/v2/orders.http", "api/books.http", "zoo.http"]);
  });

  it("copies the paths one per line, with no toast", async () => {
    await app.copyRowPaths(mixed(), true);
    expect(clip.writeClipboard.mock.calls).toEqual([["api/v2\napi/v2/orders.http\napi/books.http\nzoo.http"]]);
    expect(app.toasts).toEqual([]);
  });

  it("copies one row's path, with no toast", async () => {
    await app.copyRowPaths([{ path: ZOO, key: keyOf(ZOO, "Animal") }], false);
    expect(clip.writeClipboard.mock.calls).toEqual([[ZOO]]);
    expect(app.toasts).toEqual([]);
  });

  it("copies every file of a selection begun with a plain click on an other file", () => {
    app.selectPath(PATH);
    app.selectRow({ path: ZOO }, "toggle");
    expect(app.rowPaths(app.actingRows({ path: ZOO }), false)).toEqual([PATH, ZOO]);
  });

  it("a failed clipboard write shows the error toast", async () => {
    clip.writeClipboard.mockRejectedValue("denied");
    await app.copyRowPaths(mixed(), false);
    expect(app.toasts.map((t) => [t.kind, t.message])).toEqual([["error", "Couldn't copy the path: denied"]]);
  });
});

describe("Move on the Explorer selection (#423)", () => {
  const ORDERS = "/ws/api/v2/orders.http";
  const ZOO = "/ws/zoo.http";
  const DEST = "/ws/dest";
  const files: Record<string, HttpFile> = {};
  beforeEach(() => {
    app.root = "/ws";
    app.expanded = {};
    app.clearTreeSelection();
    app.tree = {
      name: "ws",
      path: "/ws",
      kind: "dir",
      children: [
        {
          name: "api",
          path: "/ws/api",
          kind: "dir",
          children: [
            { name: "v2", path: "/ws/api/v2", kind: "dir", children: [{ name: "orders.http", path: ORDERS, kind: "file" }] },
            { name: "books.http", path: PATH, kind: "file" },
          ],
        },
        { name: "dest", path: DEST, kind: "dir", children: [] },
        { name: "zoo.http", path: ZOO, kind: "file" },
      ],
    };
    getTree.mockImplementation(async () => structuredClone(app.tree));
    files[ORDERS] = fileOf(["GET", "Orders", "https://x/orders"]);
    files[PATH] = fileOf(["GET", "Books", "https://x/books"], ["POST", "Book", "https://x/book"]);
    files[ZOO] = fileOf(["GET", "Animals", "https://x/zoo"]);
    readHttpFile.mockImplementation(async (path: string) => structuredClone(files[path]));
    loadEnvironments.mockResolvedValue({ shared: [], environments: [], privateFileIgnored: true });
  });

  const keyOf = (path: string, name: string) => app.docs[path].file.requests.find((r) => r.name === name)!._key!;

  it("moves the selected folders and files into the folder and leaves selected requests in their files", async () => {
    await app.loadDoc(PATH);
    const book = keyOf(PATH, "Book");
    const rows: ExplorerRow[] = [{ path: "/ws/api/v2" }, { path: PATH, key: book }, { path: ZOO }];

    await app.moveRows(rows, DEST);

    expect(renamePath.mock.calls).toEqual([
      ["/ws/api/v2", "/ws/dest/v2"],
      [ZOO, "/ws/dest/zoo.http"],
    ]);
    expect(app.docs[PATH].file.requests.map((r) => r.name)).toEqual(["Books", "Book"]);
    expect(app.toasts).toEqual([]);
  });

  it("a selected row inside another selected row moves with it, once", async () => {
    await app.loadDoc(ORDERS);
    const rows: ExplorerRow[] = [{ path: ORDERS }, { path: "/ws/api" }, { path: ORDERS, key: keyOf(ORDERS, "Orders") }];

    await app.moveRows(rows, DEST);

    expect(renamePath.mock.calls).toEqual([["/ws/api", "/ws/dest/api"]]);
    expect(app.docs["/ws/dest/api/v2/orders.http"]).toBeDefined();
    expect(app.docs[ORDERS]).toBeUndefined();
  });

  it("a move that would overwrite is refused, the others still go ahead, and one toast names each refusal and why", async () => {
    renamePath.mockImplementation(async (_from: string, to: string) => {
      if (to !== "/ws/dest/books.http") throw `${to} already exists`;
    });
    const rows: ExplorerRow[] = [{ path: "/ws/api/v2" }, { path: PATH }, { path: ZOO }];

    await app.moveRows(rows, DEST);

    expect(renamePath.mock.calls.map((c) => c[0])).toEqual(["/ws/api/v2", PATH, ZOO]);
    expect(app.toasts.map((t) => [t.kind, t.message])).toEqual([
      ["error", "Not moved: v2 (/ws/dest/v2 already exists) and zoo.http (/ws/dest/zoo.http already exists)."],
    ]);
  });

  it("reloads environments as each single move does: only when a moved row isn't a Request file", async () => {
    renamePath.mockImplementation(async (_from: string, to: string) => {
      if (to === "/ws/dest/v2") throw `${to} already exists`;
    });
    loadEnvironments.mockClear();

    await app.moveRows([{ path: "/ws/api/v2" }, { path: ZOO }], DEST);

    expect(renamePath.mock.calls.map((c) => c[0])).toEqual(["/ws/api/v2", ZOO]);
    expect(loadEnvironments).not.toHaveBeenCalled();

    renamePath.mockReset();
    renamePath.mockResolvedValue(undefined);
    await app.moveRows([{ path: "/ws/api/v2" }, { path: PATH }], DEST);

    expect(loadEnvironments).toHaveBeenCalled();
  });

  it("the Explorer selection follows the rows it moved, and what was inside them", async () => {
    await app.loadDoc(ORDERS);
    const orders = keyOf(ORDERS, "Orders");
    app.selectRow({ path: "/ws/api/v2" }, "toggle");
    app.selectRow({ path: ORDERS, key: orders }, "toggle");
    app.selectRow({ path: ZOO }, "toggle");

    await app.moveRows(app.actingRows({ path: ZOO }), DEST);

    expect(app.treeSelection).toEqual([{ path: "/ws/dest/v2" }, { path: "/ws/dest/v2/orders.http", key: orders }, { path: "/ws/dest/zoo.http" }]);
  });

  it("the Explorer selection follows a single move", async () => {
    app.selectRow({ path: ZOO }, "toggle");

    await app.movePath(ZOO, "/ws/dest/zoo.http");

    expect(app.treeSelection).toEqual([{ path: "/ws/dest/zoo.http" }]);
  });

  it("the drag carries the selection from a selected row of several, else the row alone", async () => {
    app.selectRow({ path: "/ws/api/v2" }, "toggle");
    app.selectRow({ path: ZOO }, "toggle");
    expect(app.actingRows({ path: ZOO })).toEqual([{ path: "/ws/api/v2" }, { path: ZOO }]);
    expect(app.actingRows({ path: PATH })).toEqual([{ path: PATH }]);

    app.clearTreeSelection();
    app.selectRow({ path: ZOO }, "toggle");
    expect(app.actingRows({ path: ZOO })).toEqual([{ path: ZOO }]);
  });

  it("one row refused alone shows the error as a single move does today", async () => {
    renamePath.mockRejectedValue("/ws/dest/zoo.http already exists");

    await app.moveRows([{ path: ZOO }], DEST);

    expect(app.toasts.map((t) => t.message)).toEqual(["/ws/dest/zoo.http already exists"]);
  });
});
