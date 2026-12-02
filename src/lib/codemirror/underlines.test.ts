import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { checkUnderlines, setUnderlines, underlines, underlinesAt } from "./underlines";
import type { Check } from "../checks";
import type { Problem } from "../types";

const SOURCE = ["### Broken", "# @nmae x", "# @name login", "POST {{baseUrl}}/pets two", "#~ X-Off: {{token}}", "", "< ./payload.json  ", ""].join("\n");

/** The underlined text of each underline, with its severity and message. */
const marked = (text: string, checks: Check[]) => checkUnderlines(text, checks).map((u) => [text.slice(u.from, u.to), u.severity, u.message]);
const problem = (line: number, column: number, code: Problem["code"], severity: Problem["severity"] = "warning"): Check => ({
  kind: "problem",
  problem: { line, column, severity, code, message: `${code} here` },
});

describe("underlines in the request's source", () => {
  it("underline each problem from its column to the end of its line, with its message", () => {
    const checks = [problem(2, 3, "unknown-directive"), problem(4, 1, "unparseable-request-line", "error"), problem(7, 1, "missing-file", "error")];
    expect(marked(SOURCE, checks)).toEqual([
      ["@nmae x", "warning", "unknown-directive here"],
      ["POST {{baseUrl}}/pets two", "error", "unparseable-request-line here"],
      ["< ./payload.json", "error", "missing-file here"],
    ]);
  });

  it("count a problem's column in characters, not UTF-16 units", () => {
    expect(marked("# 🙂 @nmae\n", [problem(1, 5, "unknown-directive")])).toEqual([["@nmae", "warning", "unknown-directive here"]]);
  });

  it("underline each sent reference to an Undefined variable, and a duplicate # @name's line", () => {
    const checks: Check[] = [
      { kind: "undefined", name: "baseUrl", sections: ["url"], fixes: [] },
      { kind: "undefined", name: "token", sections: ["headers"], fixes: [] },
      { kind: "duplicateName", name: "login", others: 1 },
      { kind: "portability", level: "note", note: { kind: "riderRefuses", name: "login" } },
      { kind: "portability", level: "note", note: { kind: "differs", editor: "vscode", lines: [2] } },
    ];
    expect(marked(SOURCE, checks)).toEqual([
      ["@name login", "warning", "# @name login is also the name of another request in this file"],
      ["{{baseUrl}}", "warning", "{{baseUrl}} is undefined"],
    ]);
  });

  it("leave out a problem whose line the text doesn't have", () => {
    expect(marked("GET /\n", [problem(9, 1, "header-after-body")])).toEqual([]);
  });

  it("show in an editor, follow its edits, and give their messages where they are", () => {
    let state = EditorState.create({ doc: SOURCE, extensions: underlines() });
    state = state.update({ effects: setUnderlines.of(checkUnderlines(SOURCE, [problem(4, 1, "unparseable-request-line", "error")])) }).state;
    const at = SOURCE.indexOf("pets two");
    expect(underlinesAt(state, at).map((u) => u.message)).toEqual(["unparseable-request-line here"]);
    expect(underlinesAt(state, 0)).toEqual([]);
    state = state.update({ changes: { from: 0, insert: "# a comment\n" } }).state;
    expect(underlinesAt(state, at + 12).map((u) => u.message)).toEqual(["unparseable-request-line here"]);
  });
});

describe("a reference to an Auth configuration there isn't", () => {
  const source = ["GET https://x.test/", 'Authorization: Bearer {{$auth.token("nope")}}', "X-Id: {{ $auth.idToken('nope') }}", 'X-Ok: {{$auth.token("api")}}', '# X-Off: {{$auth.token("nope")}}', ""].join("\n");
  const missing = (env: string | null): Check => ({ kind: "authConfiguration", name: "nope", env, sections: ["headers"], fixes: [] });

  it("is underlined as an error wherever a sent line writes it, saying which configuration and environment", () => {
    expect(marked(source, [missing("dev")])).toEqual([
      ['{{$auth.token("nope")}}', "error", "No Auth configuration `nope` in environment `dev`"],
      ["{{ $auth.idToken('nope') }}", "error", "No Auth configuration `nope` in environment `dev`"],
    ]);
  });

  it("says that no environment is selected when none is", () => {
    expect(marked(source, [missing(null)])[0]).toEqual(['{{$auth.token("nope")}}', "error", "Auth configuration `nope` needs an environment, and none is selected"]);
  });

  it("is underlined where a sent line uses the variable whose value holds it, naming the variable", () => {
    const through = ["GET https://x.test/{{ok}}", "Authorization: Bearer {{ tok }}", "# X-Off: {{tok}}", ""].join("\n");
    const check: Check = { kind: "authConfiguration", name: "nope", env: "dev", sections: ["headers"], through: ["tok"], fixes: [] };
    expect(marked(through, [check])).toEqual([["{{ tok }}", "error", "No Auth configuration `nope` in environment `dev`, which {{tok}} refers to"]]);
  });
});
