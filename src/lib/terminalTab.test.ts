import { describe, expect, it } from "vitest";
import { terminalTab } from "./terminalTab";

describe("terminalTab", () => {
  it("says the shell's name while only the shell runs", () => {
    expect(terminalTab({ name: null, program: null, shell: "zsh" })).toEqual({ text: "zsh", tooltip: "zsh" });
  });

  it("says the program running in the Terminal over its shell", () => {
    expect(terminalTab({ name: null, program: "claude", shell: "zsh" })).toEqual({ text: "claude", tooltip: "claude" });
  });

  it("says Terminal before the shell has started, or when it couldn't", () => {
    expect(terminalTab({ name: null, program: null, shell: null })).toEqual({ text: "Terminal", tooltip: "Terminal" });
  });

  it("says the Terminal name over the program and the shell", () => {
    expect(terminalTab({ name: "api server", program: null, shell: "zsh" }).text).toBe("api server");
    expect(terminalTab({ name: "api server", program: "npm", shell: "zsh" }).text).toBe("api server");
    expect(terminalTab({ name: "api server", program: null, shell: null }).text).toBe("api server");
  });

  it("adds the running program to the tooltip when the tab says something else", () => {
    expect(terminalTab({ name: "api server", program: "npm", shell: "zsh" }).tooltip).toBe("api server — npm");
  });

  it("doesn't repeat the program in the tooltip when the tab already says it", () => {
    expect(terminalTab({ name: "npm", program: "npm", shell: "zsh" }).tooltip).toBe("npm");
  });

  it("gives only the name in the tooltip while only the shell runs", () => {
    expect(terminalTab({ name: "scratch", program: null, shell: "zsh" }).tooltip).toBe("scratch");
  });
});
