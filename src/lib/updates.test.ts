// The update check as the user meets it: what the dialog says and offers, and
// what HttpDesk does after, in the installed build and the Standalone build
// (which only points at the release page; it never installs).
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppInfo } from "./types";
import type { DialogButton } from "./dialog";

const plugins = vi.hoisted(() => ({
  check: vi.fn(),
  relaunch: vi.fn(async () => {}),
  openUrl: vi.fn(async (_url: string) => {}),
  appInfo: vi.fn(),
}));
const app = vi.hoisted(() => ({
  toast: vi.fn(),
  choose: vi.fn(),
  dirtyDocs: vi.fn((): string[] => []),
  saveAll: vi.fn(async () => {}),
}));

vi.mock("@tauri-apps/plugin-updater", () => ({ check: plugins.check }));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: plugins.relaunch }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: plugins.openUrl }));
vi.mock("./api", () => ({ api: { appInfo: plugins.appInfo }, errorMessage: (e: unknown) => String(e) }));
vi.mock("./store.svelte", () => ({ app }));

function info(standalone: boolean): AppInfo {
  return { version: "0.4.0", os: "windows", arch: "x86_64", standalone };
}

function update() {
  return {
    version: "0.5.0",
    currentVersion: "0.4.0",
    body: "Faster sends.",
    downloadAndInstall: vi.fn(async () => {}),
  };
}

/** Answers the dialog by clicking the button labelled `label`. */
function click(label: string) {
  app.choose.mockImplementation(async (_title: string, _message: string, buttons: DialogButton[]) => {
    const b = buttons.find((x) => x.label === label);
    if (!b) throw new Error(`no "${label}" button`);
    return { button: b.value, value: "" };
  });
}

function dialog() {
  const [title, message, buttons] = app.choose.mock.calls[0] as [string, string, DialogButton[]];
  return { title, message, buttons: buttons.map((b) => ({ label: b.label, role: b.role })) };
}

async function load(standalone: boolean) {
  vi.resetModules();
  plugins.appInfo.mockResolvedValue(info(standalone));
  return (await import("./updates.svelte")).updates;
}

beforeEach(() => {
  vi.clearAllMocks();
  app.dirtyDocs.mockReturnValue([]);
});

describe("Standalone build, update found", () => {
  it("offers Later and Open download page, with no restart or save wording", async () => {
    const u = update();
    plugins.check.mockResolvedValue(u);
    app.dirtyDocs.mockReturnValue(["/w/a.http"]);
    click("Later");
    await (await load(true)).check(true);

    const d = dialog();
    expect(d.title).toBe("HttpDesk 0.5.0 is available");
    expect(d.message).toContain("You have version 0.4.0");
    expect(d.message).toContain("Faster sends.");
    expect(d.message).not.toMatch(/restart|saved|save/i);
    expect(d.buttons).toEqual([
      { label: "Later", role: "cancel" },
      { label: "Open download page", role: "primary" },
    ]);
  });

  it("Open download page opens that version's release page and installs nothing", async () => {
    const u = update();
    plugins.check.mockResolvedValue(u);
    app.dirtyDocs.mockReturnValue(["/w/a.http"]);
    click("Open download page");
    await (await load(true)).check(false);

    expect(plugins.openUrl).toHaveBeenCalledWith("https://github.com/jrmitch120/http-desk/releases/tag/v0.5.0");
    expect(u.downloadAndInstall).not.toHaveBeenCalled();
    expect(plugins.relaunch).not.toHaveBeenCalled();
    expect(app.saveAll).not.toHaveBeenCalled();
  });

  it("Later opens and installs nothing", async () => {
    const u = update();
    plugins.check.mockResolvedValue(u);
    click("Later");
    await (await load(true)).check(true);

    expect(plugins.openUrl).not.toHaveBeenCalled();
    expect(u.downloadAndInstall).not.toHaveBeenCalled();
    expect(plugins.relaunch).not.toHaveBeenCalled();
  });
});

describe("Build unknown, update found", () => {
  // If the shell can't say which build this is, offer the release page: it can
  // never install a second copy beside a Standalone build.
  it("offers the Standalone build's Open download page and installs nothing", async () => {
    const u = update();
    plugins.check.mockResolvedValue(u);
    click("Open download page");
    const updates = await load(false);
    plugins.appInfo.mockRejectedValue("no shell");
    await updates.check(true);

    expect(dialog().buttons).toEqual([
      { label: "Later", role: "cancel" },
      { label: "Open download page", role: "primary" },
    ]);
    expect(plugins.openUrl).toHaveBeenCalledWith("https://github.com/jrmitch120/http-desk/releases/tag/v0.5.0");
    expect(app.toast).not.toHaveBeenCalled();
    expect(u.downloadAndInstall).not.toHaveBeenCalled();
    expect(plugins.relaunch).not.toHaveBeenCalled();
  });
});

describe("Installed build, update found", () => {
  it("offers to install and restart, and does so", async () => {
    const u = update();
    plugins.check.mockResolvedValue(u);
    click("Install and restart");
    await (await load(false)).check(true);

    const d = dialog();
    expect(d.title).toBe("HttpDesk 0.5.0 is available");
    expect(d.message).toBe("You have version 0.4.0. HttpDesk will restart to finish the update.\n\nFaster sends.");
    expect(d.buttons).toEqual([
      { label: "Later", role: "cancel" },
      { label: "Install and restart", role: "primary" },
    ]);
    expect(u.downloadAndInstall).toHaveBeenCalledOnce();
    expect(plugins.relaunch).toHaveBeenCalledOnce();
    expect(plugins.openUrl).not.toHaveBeenCalled();
  });

  it("saves unsaved files before installing", async () => {
    const u = update();
    plugins.check.mockResolvedValue(u);
    app.dirtyDocs.mockReturnValueOnce(["/w/a.http"]).mockReturnValue([]);
    click("Save, install and restart");
    await (await load(false)).check(true);

    expect(dialog().message).toContain("Your unsaved changes will be saved first.");
    expect(app.saveAll).toHaveBeenCalledOnce();
    expect(u.downloadAndInstall).toHaveBeenCalledOnce();
    expect(plugins.relaunch).toHaveBeenCalledOnce();
  });
});

describe.each([
  ["Standalone", true],
  ["Installed", false],
])("%s build, manual check", (_name, standalone) => {
  it("says HttpDesk is up to date when there's no update", async () => {
    plugins.check.mockResolvedValue(null);
    await (await load(standalone)).check(true);

    expect(app.toast).toHaveBeenCalledWith("success", "HttpDesk is up to date.");
    expect(app.choose).not.toHaveBeenCalled();
  });

  it("reports a check that fails", async () => {
    plugins.check.mockRejectedValue("offline");
    await (await load(standalone)).check(true);

    expect(app.toast).toHaveBeenCalledWith("error", "Couldn't check for updates: offline");
    expect(app.choose).not.toHaveBeenCalled();
  });
});
