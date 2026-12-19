// How a Terminal's emulator draws (ADR-0020): with WebGL where the webview has it, so
// block elements and box drawing (U+2500–U+259F: the Claude Code logo, TUI borders)
// are drawn by xterm.js to fill their cells. The DOM renderer draws them with the
// font, and the bundled JetBrains Mono subsets don't have them: they fall back to a
// system font whose glyphs are narrower or shorter than a cell, which leaves lines
// through them. Without WebGL, or once its context is lost, the DOM renderer draws.
import type { Terminal } from "@xterm/xterm";
import { WebglAddon } from "@xterm/addon-webgl";

/** Draws `xterm` (already opened) with WebGL if it can; leaves it on the DOM renderer if not. */
export function useWebgl(xterm: Terminal): void {
  let webgl: WebglAddon;
  try {
    webgl = new WebglAddon();
    webgl.onContextLoss(() => webgl.dispose());
    xterm.loadAddon(webgl);
  } catch {
    // No WebGL2 here: the DOM renderer it already has keeps drawing.
  }
}
