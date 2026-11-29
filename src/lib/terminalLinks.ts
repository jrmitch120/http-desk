// Links in a Terminal's output (#257, ADR-0012): ⌘-click (Ctrl-click on Windows
// and Linux) on an http or https URL opens it in the browser. A plain click
// belongs to the Terminal: it starts a selection, or goes to a program that asked
// for the mouse. The shell opens the link (`open_terminal_link`), and refuses
// anything that isn't http or https whatever this page sends it.
import { WebLinksAddon } from "@xterm/addon-web-links";
import { api, errorMessage } from "./api";
import { currentOS, type OS } from "./platform";

/** Whether a click with these keys held follows a link: ⌘ on macOS, Ctrl elsewhere. */
export function followsLink(e: { metaKey: boolean; ctrlKey: boolean }, os: OS = currentOS()): boolean {
  return os === "mac" ? e.metaKey : e.ctrlKey;
}

/**
 * The emulator addon that finds the http(s) URLs in a Terminal's output and opens
 * the one that is ⌘/Ctrl-clicked. `failed` is told when a link couldn't be opened.
 */
export function terminalLinks(failed: (message: string) => void): WebLinksAddon {
  return new WebLinksAddon((e, url) => {
    if (!followsLink(e)) return;
    api.openTerminalLink(url).catch((error) => failed(`Couldn't open ${url}: ${errorMessage(error)}`));
  });
}
