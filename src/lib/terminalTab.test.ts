import { describe, expect, it } from "vitest";
import { cleanTitle, terminalTab, type TerminalTabFacts } from "./terminalTab";

/** A Terminal on macOS or Linux, where the foreground program can be seen. */
const unix = (facts: Partial<TerminalTabFacts>): TerminalTabFacts => ({ number: 1, name: null, title: null, program: null, shell: "zsh", foregroundSeen: true, ...facts });
/** A Terminal on Windows, where it can't: its program is never known. */
const windows = (facts: Partial<TerminalTabFacts>): TerminalTabFacts => ({ number: 1, name: null, title: null, program: null, shell: "zsh", foregroundSeen: false, ...facts });

describe("terminalTab", () => {
  it("says the shell's name while only the shell runs", () => {
    expect(terminalTab(unix({}))).toEqual({ text: "zsh", tooltip: "zsh (Terminal 1)", number: 1 });
    expect(terminalTab(windows({}))).toEqual({ text: "zsh", tooltip: "zsh (Terminal 1)", number: 1 });
  });

  it("says the program running in the Terminal over its shell", () => {
    expect(terminalTab(unix({ program: "claude" }))).toEqual({ text: "claude", tooltip: "claude (Terminal 1)", number: 1 });
  });

  it("says Terminal before the shell has started, or when it couldn't", () => {
    expect(terminalTab(unix({ shell: null }))).toEqual({ text: "Terminal", tooltip: "Terminal 1", number: 1 });
  });

  it("says the Terminal name over the program and the shell", () => {
    expect(terminalTab(unix({ name: "api server" })).text).toBe("api server");
    expect(terminalTab(unix({ name: "api server", program: "npm" })).text).toBe("api server");
    expect(terminalTab(unix({ name: "api server", shell: null })).text).toBe("api server");
    expect(terminalTab(windows({ name: "api server" })).text).toBe("api server");
  });

  it("adds the running program to the tooltip when the tab says something else", () => {
    expect(terminalTab(unix({ name: "api server", program: "npm" })).tooltip).toBe("api server — npm");
  });

  it("doesn't repeat the program in the tooltip when the tab already says it", () => {
    expect(terminalTab(unix({ name: "npm", program: "npm" })).tooltip).toBe("npm");
  });

  it("gives only the name in the tooltip while only the shell runs", () => {
    expect(terminalTab(unix({ name: "scratch" })).tooltip).toBe("scratch");
  });

  it("shows the Terminal's number on the tab and in its tooltip while it has no Terminal name, as a Terminal send speaks of it", () => {
    expect(terminalTab(unix({ number: 3, program: "npm" }))).toEqual({ text: "npm", tooltip: "npm (Terminal 3)", number: 3 });
    expect(terminalTab(unix({ number: 3, name: "api server", program: "npm" }))).toEqual({ text: "api server", tooltip: "api server — npm", number: null });
  });

  describe("with a Terminal title", () => {
    it("says the title of the program running over the program, which the tooltip adds", () => {
      expect(terminalTab(unix({ title: "Fix the login bug", program: "claude" }))).toEqual({
        text: "Fix the login bug",
        tooltip: "Fix the login bug — claude (Terminal 1)",
        number: 1,
      });
    });

    it("ignores a title while only the shell runs, on macOS and Linux", () => {
      expect(terminalTab(unix({ title: "me@host: ~/code" }))).toEqual({ text: "zsh", tooltip: "zsh (Terminal 1)", number: 1 });
    });

    it("says the title on Windows, where what runs can't be seen", () => {
      expect(terminalTab(windows({ title: "Fix the login bug" }))).toEqual({ text: "Fix the login bug", tooltip: "Fix the login bug (Terminal 1)", number: 1 });
    });

    it("says the Terminal name over the title", () => {
      expect(terminalTab(unix({ name: "api server", title: "Fix the login bug", program: "claude" }))).toEqual({
        text: "api server",
        tooltip: "api server — claude",
        number: null,
      });
      expect(terminalTab(windows({ name: "api server", title: "Fix the login bug" })).text).toBe("api server");
    });

    it("doesn't repeat the program in the tooltip when the title is it", () => {
      expect(terminalTab(unix({ title: "claude", program: "claude" })).tooltip).toBe("claude (Terminal 1)");
    });
  });
});

describe("cleanTitle", () => {
  it("keeps an ordinary title as it is", () => {
    expect(cleanTitle("✳ Fix the login bug")).toBe("✳ Fix the login bug");
  });

  it("removes control characters and escape bytes", () => {
    expect(cleanTitle("a\x00b\x07c\x1b[31md\x7fe\x9bf")).toBe("abc[31mdef");
  });

  it("removes invisible formatting characters: bidi controls, zero-width characters, byte order marks", () => {
    expect(cleanTitle("‮evil‬ ⁦a⁩‎‏b")).toBe("evil ab");
    expect(cleanTitle("z​ero‌width⁠ ﻿bom")).toBe("zerowidth bom");
    expect(cleanTitle("‪​﻿")).toBeNull();
  });

  it("keeps the joiners and tags that emoji sequences are made of", () => {
    // Family (ZWJ sequence), rainbow flag (ZWJ, variation selector), flag of England (tag sequence).
    const emoji = "\u{1F468}‍\u{1F469}‍\u{1F467} \u{1F3F3}️‍\u{1F308} \u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}";
    expect(cleanTitle(emoji)).toBe(emoji);
    // Tags outside a flag hide text: they go.
    expect(cleanTitle("ok\u{E0001}\u{E0068}\u{E0069}\u{E007F}")).toBe("ok");
  });

  it("makes line breaks and runs of whitespace single spaces, and trims", () => {
    expect(cleanTitle("  one\r\ntwo\nthree\t\t four   five  six  ")).toBe("one two three four five six");
  });

  it("leaves one space where a control character stood between two", () => {
    expect(cleanTitle("a \x01 b")).toBe("a b");
  });

  it("caps a title at 256 characters", () => {
    expect(cleanTitle("x".repeat(1000))).toBe("x".repeat(256));
    expect(cleanTitle(`${"x".repeat(255)} y`)).toBe("x".repeat(255));
    // A character outside the BMP counts once and is never cut in half.
    expect(cleanTitle("😀".repeat(300))).toBe("😀".repeat(256));
  });

  it("is null for a title empty once cleaned", () => {
    expect(cleanTitle("")).toBeNull();
    expect(cleanTitle("   ")).toBeNull();
    expect(cleanTitle("\x1b\x07\r\n")).toBeNull();
  });
});
