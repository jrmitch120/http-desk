import { describe, expect, it } from "vitest";
import { terminalSummary } from "./terminalSummary";

describe("terminalSummary", () => {
  it("is nothing with no Terminals", () => {
    expect(terminalSummary([])).toBeNull();
  });

  it("counts the Terminals while only their shells run", () => {
    expect(terminalSummary([null])).toEqual({ label: "1 Terminal", text: "1 Terminal", running: false });
    expect(terminalSummary([null, null, null])).toEqual({ label: "3 Terminals", text: "3 Terminals", running: false });
  });

  it("names the program one Terminal runs, after the count", () => {
    expect(terminalSummary(["claude"])).toEqual({ label: "1 · claude running", text: "1 Terminal, claude running", running: true });
    expect(terminalSummary([null, "npm", null])).toEqual({ label: "3 · npm running", text: "3 Terminals, npm running", running: true });
  });

  it("says how many Terminals run a program when several do, and names them all in the full text", () => {
    expect(terminalSummary(["claude", null, "npm"])).toEqual({
      label: "3 · 2 running",
      text: "3 Terminals, claude and npm running",
      running: true,
    });
    expect(terminalSummary(["claude", "npm", "claude"])).toEqual({
      label: "3 · 3 running",
      text: "3 Terminals, claude, npm and claude running",
      running: true,
    });
  });
});
