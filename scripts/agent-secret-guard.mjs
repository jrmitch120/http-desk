// Keeps the values in http-client.private.env.json out of coding agents' sessions.
// A hook given each tool call as JSON on stdin. .claude/settings.json sets it up for both
// Claude Code and GitHub Copilot CLI, which reads that file's hooks but not its deny rules.
//
// - PreToolUse refuses to open the file, and a recursive search that ignores .gitignore
//   (`grep -r x .`) while one exists.
// - PostToolUse replaces any private value left in a tool's output before the model gets it.
//
// Refusing matters even where redacting would do. Claude Code sends no PostToolUse for a
// command that exits non-zero, and Copilot's session log on disk keeps the output as it was
// before redaction.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const PRIVATE = "http-client.private.env.json";
const PUBLIC = "http-client.env.json";
const SKIPPED = new Set([".git", "node_modules", "target", "dist"]);
/** Shorter values (`dev`, `true`) turn up in ordinary output, so they are left alone. */
const MIN_LENGTH = 6;
/** Programs that print a file they are given, PowerShell's included. */
const PRINTS = /^(?:cat|bat|head|tail|less|more|sed|awk|jq|strings|[ef]?grep|rg|type|gc|get-content|sls|select-string)\s/i;

const input = JSON.parse(readFileSync(0, "utf8"));
const toolInput = input.tool_input ?? {};
const folders = foldersWithPrivateFile(process.env.CLAUDE_PROJECT_DIR ?? input.cwd);

if (input.hook_event_name === "PreToolUse") {
  const paths = [toolInput.file_path, toolInput.path, toolInput.paths].flat();
  if (paths.some((p) => typeof p === "string" && p.endsWith(PRIVATE))) {
    deny(`${PRIVATE} holds secrets, so agents can't open it. Ask the user about what it should contain.`);
  } else if (folders.length > 0 && readsPrivateFile(String(toolInput.command ?? ""))) {
    deny(
      `This command would print ${PRIVATE}, which holds secrets. To search, use \`git grep --untracked\` or plain \`rg\`, ` +
        `which skip git-ignored files, or add --exclude='*.private.env.json' (rg: --glob='!*.private.env.json').`,
    );
  }
} else if (input.hook_event_name === "PostToolUse" && folders.length > 0) {
  const secrets = [...new Set(folders.flatMap(secretsIn))].sort((a, b) => b.length - a.length);
  // Copilot has `tool_result` where Claude Code has `tool_response`, and takes the new one its own way.
  const copilot = input.tool_result;
  const before = copilot ? copilot.text_result_for_llm : input.tool_response;
  const after = redact(before, secrets);
  if (JSON.stringify(after) !== JSON.stringify(before)) {
    if (copilot) console.log(JSON.stringify({ modifiedResult: { resultType: copilot.result_type, textResultForLlm: after } }));
    else reply({ updatedToolOutput: after });
  }
}

function deny(permissionDecisionReason) {
  reply({ permissionDecision: "deny", permissionDecisionReason });
}

function reply(output) {
  console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: input.hook_event_name, ...output } }));
}

function foldersWithPrivateFile(dir) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const below = entries.filter((e) => e.isDirectory() && !SKIPPED.has(e.name)).flatMap((e) => foldersWithPrivateFile(join(dir, e.name)));
  return entries.some((e) => e.name === PRIVATE) ? [dir, ...below] : below;
}

/** Whether a command in `line` prints the private file by name, is a recursive grep, or is an
 *  rg told to read ignored files. */
function readsPrivateFile(line) {
  if (/(?:--exclude|--glob|-g)[= ]?\S*private\.env/.test(line)) return false;
  return line.split(/[|;&\n`(]/).some((command) => {
    const c = command.trim().replace(/^(?:(?:sudo|time|command|xargs)\s+)+/, "");
    if (PRINTS.test(c) && c.includes(".private.env")) return true;
    if (/^[ef]?grep\s/.test(c)) return /\s(?:-[a-zA-Z]*[rR]|--(?:dereference-)?recursive\b)/.test(c);
    return /^rg\s/.test(c) && /\s(?:--no-ignore|--unrestricted|-[a-zA-Z]*u)/.test(c);
  });
}

/** The private file's values, as they are and as JSON text writes them. A value the public
 *  file has too isn't a secret. */
function secretsIn(folder) {
  const open = new Set(valuesOf(join(folder, PUBLIC)));
  return valuesOf(join(folder, PRIVATE))
    .filter((v) => v.length >= MIN_LENGTH && !open.has(v) && !/^\{\{[^{}]*\}\}$/.test(v))
    .flatMap((v) => [v, JSON.stringify(v).slice(1, -1)]);
}

function valuesOf(file) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return [];
  }
  try {
    const leaves = (v) => (v && typeof v === "object" ? Object.values(v).flatMap(leaves) : [String(v)]);
    return leaves(JSON.parse(text.replace(/^\uFEFF/, "")));
  } catch {
    // Broken JSON (an edit half done) still holds secrets: take every string after a colon.
    return [...text.matchAll(/:\s*"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]);
  }
}

function redact(value, secrets) {
  if (typeof value === "string") return secrets.reduce((text, s) => text.replaceAll(s, "<REDACTED>"), value);
  if (Array.isArray(value)) return value.map((v) => redact(v, secrets));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redact(v, secrets)]));
  return value;
}
