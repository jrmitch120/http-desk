import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPT = fileURLToPath(new URL("./agent-secret-guard.mjs", import.meta.url));
const SECRET = "canary-7f3a91c2e5";
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "secret-guard-"));
  mkdirSync(join(dir, "api"));
  writePrivate(JSON.stringify({ dev: { clientSecret: SECRET, host: "https://dev.test", pin: "123", quoted: 'pass"word' } }));
  writeFileSync(join(dir, "api/http-client.env.json"), JSON.stringify({ dev: { host: "https://dev.test" } }));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const writePrivate = (text: string) => writeFileSync(join(dir, "api/http-client.private.env.json"), text);

/** What the hook answers; null when it leaves the call alone. */
const hook = (event: object) => answer(event)?.hookSpecificOutput ?? null;
function answer(event: object) {
  const run = spawnSync(process.execPath, [SCRIPT], {
    input: JSON.stringify({ cwd: dir, ...event }),
    env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
    encoding: "utf8",
  });
  expect(run.stderr).toBe("");
  expect(run.status).toBe(0);
  return run.stdout ? JSON.parse(run.stdout) : null;
}
const before = (command: string) => hook({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } });
const after = (tool_response: unknown) => hook({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_response });

describe("before a command", () => {
  it.each(["grep -rn secret .", "cd api && grep -R secret", "ls | xargs grep --recursive x", "rg --no-ignore x .", "rg -uu x", "cat api/http-client.private.env.json", "Get-Content api/http-client.private.env.json"])("refuses %s", (command) => {
    expect(before(command)?.permissionDecision).toBe("deny");
  });

  it.each([
    "rg -n secret .",
    "git grep --untracked secret",
    "grep -n recursive README.md",
    "grep -rn --exclude='*.private.env.json' secret .",
    "rg --no-ignore --glob='!*.private.env.json' x",
    "cargo test",
    "git check-ignore api/http-client.private.env.json",
  ])("allows %s", (command) => {
    expect(before(command)).toBeNull();
  });

  it.each([{ file_path: "/w/http-client.private.env.json" }, { path: "/w/http-client.private.env.json" }, { paths: ["a", "http-client.private.env.json"] }])(
    "refuses a file tool given %o",
    (tool_input) => {
      expect(hook({ hook_event_name: "PreToolUse", tool_name: "Read", tool_input })?.permissionDecision).toBe("deny");
    },
  );

  it("allows any search when there is no private env file", () => {
    rmSync(join(dir, "api/http-client.private.env.json"));
    expect(before("grep -rn secret .")).toBeNull();
  });
});

describe("after a tool", () => {
  it("redacts private values and keeps the output's shape", () => {
    expect(after({ stdout: `a ${SECRET} b`, stderr: "", interrupted: false })?.updatedToolOutput).toEqual({
      stdout: "a <REDACTED> b",
      stderr: "",
      interrupted: false,
    });
  });

  it("answers Copilot CLI in its own shape", () => {
    const tool_result = { result_type: "success", text_result_for_llm: `a ${SECRET} b` };
    expect(answer({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_result })).toEqual({
      modifiedResult: { resultType: "success", textResultForLlm: "a <REDACTED> b" },
    });
  });

  it("redacts a value as JSON text writes it", () => {
    expect(after({ stdout: String.raw`"quoted": "pass\"word"` })?.updatedToolOutput.stdout).toBe('"quoted": "<REDACTED>"');
  });

  it("redacts from a private file whose JSON is broken", () => {
    writePrivate(`{ "dev": { "clientSecret": "${SECRET}", `);
    expect(after({ stdout: SECRET })?.updatedToolOutput.stdout).toBe("<REDACTED>");
  });

  it("leaves values the public file has, and very short ones, alone", () => {
    expect(after({ stdout: "https://dev.test 123" })).toBeNull();
  });
});
