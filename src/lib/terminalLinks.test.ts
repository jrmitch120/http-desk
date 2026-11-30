import { describe, expect, it } from "vitest";
import { followsLink } from "./terminalLinks";

const click = (held: { metaKey?: boolean; ctrlKey?: boolean } = {}) => ({ metaKey: false, ctrlKey: false, ...held });

describe("followsLink", () => {
  it("is ⌘-click on macOS, where Ctrl-click is a right-click", () => {
    expect(followsLink(click({ metaKey: true }), "mac")).toBe(true);
    expect(followsLink(click({ ctrlKey: true }), "mac")).toBe(false);
    expect(followsLink(click(), "mac")).toBe(false);
  });

  it("is Ctrl-click on Windows and Linux", () => {
    for (const os of ["windows", "linux"] as const) {
      expect(followsLink(click({ ctrlKey: true }), os)).toBe(true);
      expect(followsLink(click({ metaKey: true }), os)).toBe(false);
      expect(followsLink(click(), os)).toBe(false);
    }
  });
});
