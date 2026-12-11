// The page's reference check (the Problems panel's list: each file's Undefined
// variables and shared `# @name`s) against the cases in the core's
// `tests/fixtures/reference-cases.json`, which `crates/httpdesk-core/tests/reference_parity.rs`
// also runs the core's check through (`references::reference_problems`, what
// `httpdesk check` reports): if either drifts from the expected answers, its side fails.
import { describe, expect, it } from "vitest";
import shared from "../../crates/httpdesk-core/tests/fixtures/reference-cases.json";
import { invokeCore } from "../dev/textCore";
import type { OutsideScope } from "./checks";
import { problemFiles } from "./problemsList";
import type { FileProblems, HttpFile } from "./types";

interface Case {
  case: string;
  /** The file's text, line by line. */
  lines: string[];
  /** The environment the file's folder gets. */
  environment?: Record<string, string>;
  /** The names of the Global variables that are set. */
  globals?: string[];
  /** What the core and the page both report: line, column, message. */
  problems: [number, number, string][];
  /** What the core reports besides; the page doesn't list it. */
  coreOnly?: [number, number, string][];
}

describe("the page's reference check and the core's", () => {
  for (const c of shared.cases as Case[]) {
    it(`agree: ${c.case}`, () => {
      // As the shell sends a file: what its text reads as (the real core, WASM).
      const file: FileProblems = { path: "/ws/case.http", problems: [], portability: [], file: invokeCore<HttpFile>("parse_file", { text: c.lines.join("\n") + "\n" }) };
      const outside: OutsideScope = {
        env: Object.fromEntries(Object.entries(c.environment ?? {}).map(([name, value]) => [name, { value, secret: false, source: "dev" }])),
        envName: "dev",
        globals: Object.fromEntries((c.globals ?? []).map((name) => [name, ""])),
      };
      const off = { editors: { vscode: false, rider: false }, level: "note" as const };
      const listed = problemFiles([file], off, () => outside)[0]?.entries ?? [];
      expect(listed.map((e) => [e.line, e.column, e.message])).toEqual(c.problems);
    });
  }
});
