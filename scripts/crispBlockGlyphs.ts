// Vite plugin (ADR-0020): xterm.js's WebGL renderer draws a block element (U+2580–U+259F) as
// rectangles at eighths of a cell, unrounded. Where a cell's width or height in
// device pixels is odd, two pieces of one glyph (the quadrants of ▛, in the Claude
// Code logo) each cover half of the pixel they share, and it shows as a faint line.
// This rounds every edge to a whole device pixel. A cell's own edges already are,
// so pieces and neighbouring cells still meet exactly. Not fixed in xterm.js as of
// @xterm/addon-webgl 0.19 / 0.20 beta.
//
// The addon ships minified: the code changed is matched exactly, and the build
// fails if an update to the addon changes it, so the fix is never silently lost.
import type { Plugin } from "vite";

/** The addon's ES module (what Vite bundles). */
const ADDON = /[\\/]@xterm[\\/]addon-webgl[\\/]lib[\\/]addon-webgl\.mjs$/;

/** `drawBlockElementChar` (src/CustomGlyphs.ts) as @xterm/addon-webgl 0.19.0 ships it minified. */
const DRAW = "let a=e[r],l=s/8,u=o/8;i.fillRect(t+a.x*l,n+a.y*u,a.w*l,a.h*u)";
const ROUNDED =
  "let a=e[r],l=s/8,u=o/8,x0=Math.round(a.x*l),y0=Math.round(a.y*u);" +
  "i.fillRect(t+x0,n+y0,Math.round((a.x+a.w)*l)-x0,Math.round((a.y+a.h)*u)-y0)";

/** Rounds `code`'s block element drawing to whole pixels; throws if it isn't there to round. */
export function roundBlockGlyphs(code: string): string {
  const at = code.indexOf(DRAW);
  if (at < 0 || code.indexOf(DRAW, at + 1) >= 0) {
    throw new Error(
      "scripts/crispBlockGlyphs.ts: @xterm/addon-webgl's block element drawing isn't the code it rounds " +
        "(the addon was updated?). Find drawBlockElementChar in its lib/addon-webgl.mjs and update DRAW and ROUNDED, " +
        "or drop the plugin if the addon now rounds them itself.",
    );
  }
  return code.slice(0, at) + ROUNDED + code.slice(at + DRAW.length);
}

export function crispBlockGlyphs(): Plugin {
  return {
    name: "httpdesk:crisp-block-glyphs",
    // Before Vite's own transforms, in dev and in builds alike.
    enforce: "pre",
    transform(code, id) {
      if (ADDON.test(id.split("?")[0])) return { code: roundBlockGlyphs(code), map: null };
    },
  };
}
