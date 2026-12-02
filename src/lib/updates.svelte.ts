// In-app updates via tauri-plugin-updater. Releases publish a signed
// `latest.json` (see .github/workflows/release.yml); the app checks it on
// startup (if enabled) and from Settings → Check now. The Standalone build
// (GLOSSARY.md) only offers the new version's release page: it never
// downloads, installs or restarts.
import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { app } from "./store.svelte";
import { errorMessage } from "./api";
import { appInfo, openLink, releasePageUrl } from "./about";
import type { DialogButton } from "./dialog";

class Updates {
  checking = $state(false);
  /** Download progress 0..1 while installing, otherwise null. */
  progress = $state<number | null>(null);

  /** `manual` reports "up to date" and errors; the startup check stays quiet. */
  async check(manual: boolean) {
    if (this.checking || this.progress !== null) return;
    this.checking = true;
    let update: Update | null = null;
    let standalone = false;
    try {
      update = await check();
      if (update) standalone = await isStandalone();
    } catch (e) {
      if (manual) app.toast("error", `Couldn't check for updates: ${errorMessage(e)}`);
      else console.warn("update check failed", e);
      return;
    } finally {
      this.checking = false;
    }
    if (!update) {
      if (manual) app.toast("success", "HttpDesk is up to date.");
      return;
    }
    if (standalone) await this.offerDownload(update);
    else await this.offer(update);
  }

  /** The Standalone build's offer: the release page, opened in the browser. */
  private async offerDownload(update: Update) {
    const r = await ask(
      update,
      `You have version ${update.currentVersion}. You can download the new version from its release page.${releaseNotes(update)}`,
      { label: "Open download page", value: "download", role: "primary" },
    );
    if (r.button === "download") await openLink(releasePageUrl(update.version));
  }

  private async offer(update: Update) {
    const dirty = app.dirtyDocs().length;
    const notes = releaseNotes(update);
    const saveNote = dirty ? `\n\nYour unsaved changes will be saved first.` : "";
    const r = await ask(
      update,
      `You have version ${update.currentVersion}. HttpDesk will restart to finish the update.${saveNote}${notes}`,
      { label: dirty ? "Save, install and restart" : "Install and restart", value: "install", role: "primary" },
    );
    if (r.button !== "install") return;

    if (dirty) {
      await app.saveAll();
      if (app.dirtyDocs().length) {
        // A save that failed was reported; nothing was, if the user cancelled when asked what to keep.
        app.toast("info", "The update wasn't installed: some files are still unsaved.");
        return;
      }
    }

    let total = 0;
    let done = 0;
    this.progress = 0;
    try {
      await update.downloadAndInstall((e) => {
        if (e.event === "Started") total = e.data.contentLength ?? 0;
        else if (e.event === "Progress") {
          done += e.data.chunkLength;
          this.progress = total ? Math.min(1, done / total) : 0;
        } else if (e.event === "Finished") this.progress = 1;
      });
      // Windows exits during install; macOS and Linux need an explicit restart.
      await relaunch();
    } catch (e) {
      app.toast("error", `Update failed: ${errorMessage(e)}`);
    } finally {
      this.progress = null;
    }
  }
}

/**
 * Whether this is the Standalone build. If the shell can't say, it counts as one:
 * its offer only opens the release page, so it can never install a second copy.
 */
async function isStandalone(): Promise<boolean> {
  try {
    return (await appInfo()).standalone;
  } catch (e) {
    console.warn("couldn't tell which build this is", e);
    return true;
  }
}

/** The update dialog: "HttpDesk 0.5.0 is available", with Later and `primary`. */
function ask(update: Update, message: string, primary: DialogButton) {
  return app.choose(`HttpDesk ${update.version} is available`, message, [{ label: "Later", value: "later", role: "cancel" }, primary]);
}

function releaseNotes(update: Update): string {
  return update.body?.trim() ? `\n\n${update.body.trim()}` : "";
}

export const updates = new Updates();
