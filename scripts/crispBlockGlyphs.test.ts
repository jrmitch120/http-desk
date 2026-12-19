import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { roundBlockGlyphs } from "./crispBlockGlyphs";

const addon = readFileSync(createRequire(import.meta.url).resolve("@xterm/addon-webgl").replace(/\.js$/, ".mjs"), "utf8");

describe("roundBlockGlyphs", () => {
  it("finds the block element drawing in the installed @xterm/addon-webgl, and rounds it", () => {
    const rounded = roundBlockGlyphs(addon);
    expect(rounded).toContain("Math.round((a.x+a.w)*l)-x0");
    expect(rounded.length).toBeGreaterThan(addon.length);
  });

  it("refuses code without it, so an addon update can't drop the fix unnoticed", () => {
    expect(() => roundBlockGlyphs("const x = 1;")).toThrow(/update DRAW and ROUNDED/);
  });
});
