---
status: accepted
---

# Terminals draw with xterm.js's WebGL renderer, with block element edges rounded at build time

Full-screen programs in a Terminal (ADR-0012) draw with block elements and box drawing (U+2500–U+259F): Claude Code's logo, TUI borders. xterm.js's DOM renderer draws those with the font. The bundled JetBrains Mono subsets don't have them, so they fall back to a system font. On macOS (SF Mono, Menlo) that fills the cell. On Windows (Consolas, then whatever has the rest) it doesn't, and the logo shows lines between its cells. So a Terminal now draws with the WebGL renderer (`@xterm/addon-webgl`, `src/lib/terminalRenderer.ts`), which draws those characters itself to fill their cells whatever the font. Where WebGL isn't available, or its context is lost, the DOM renderer draws as before.

- **Block element edges are rounded to whole device pixels by a Vite plugin (`scripts/crispBlockGlyphs.ts`).** The WebGL renderer places a block element's pieces at unrounded eighths of a cell. Where a cell is an odd number of pixels wide or tall, two pieces of one glyph (the quadrants of ▛, by the logo's eyes) each half-cover the pixel they share, which shows as a faint line. Not fixed upstream as of 0.19 and the 0.20 beta. The plugin rewrites that one snippet of the addon's minified ES module, matched exactly, and fails the build if an addon update changes it: the fix can't be lost silently, and dropping the plugin is part of updating to an addon that rounds them itself. The addon is excluded from dev pre-bundling so the dev server runs the same code as builds.
- **Browser tests read a Terminal's screen through the mock, not the DOM.** The WebGL renderer draws no text in the DOM, so `.xterm-rows` is gone. `__mock.terminalScreen()` gives the Terminal on show's size and text, from xterm.js's buffer (`Terminal.screen`), and `e2e/helpers.ts` finds text, cells and drawn colours from it, sampling pixels from a screenshot for what is drawn. Headless Chromium has WebGL through SwiftShader, so the tests run the renderer the app ships.

## Considered options

- **Bundle JetBrains Mono's block and box glyphs and keep the DOM renderer.** Rejected: smaller, and the tests could have kept reading the DOM, but the DOM renderer still draws them as text, so rows and cells can show seams wherever the font's glyph and the cell don't line up exactly, as at Windows' fractional display scales.
- **Ship the addon fix as a `pnpm patch`.** Rejected: the addon is one minified line, so the patch was 575 KB of diff for a one-statement change, unreadable in review.
- **Keep the DOM renderer in browser tests only.** Rejected: the tests would no longer run the renderer the app ships, and the drawing they check (theme colours, block elements filling their cells) is exactly what differs between the two.
