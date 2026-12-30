// Keeps the values in http-client.private.env.json out of coding agents' sessions.
// A Claude Code hook (.claude/settings.json), given each tool call as JSON on stdin.
//
// The `Read` deny rule beside it covers the file tools and `cat <file>`, but not a
// command that reads the file without naming it (`grep -r x .`). So:
// - PreToolUse refuses a recursive search that ignores .gitignore, while a private env
//   file exists. Needed as well as the next: a command that exits non-zero gets no
//   PostToolUse, so what it printed can't be redacted.
// - PostToolUse replaces any private value left in a tool's output, before the model or
//   the session's transcript gets it.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const PRIVATE = "http-client.private.env.json";
const PUBLIC = "http-client.env.json";
const SKIPPED = new Set([".git", "node_modules", "target", "dist"]);
/** Shorter values (`dev`, `true`) turn up in ordinary output, so they are left alone. */
const MIN_LENGTH = 6;

const input = JSON.parse(readFileSync(0, "utf8"));
const folders = foldersWithPrivateFile(process.env.CLAUDE_PROJECT_DIR ?? input.cwd);

if (folders.length > 0) {
  if (input.hook_event_name === "PreToolUse" && searchesIgnoredFiles(input.tool_input?.command ?? "")) {
    reply({
      permissionDecision: "deny",
      permissionDecisionReason:
        `This search would read ${PRIVATE}, which holds secrets. Use \`git grep --untracked\` or plain \`rg\`, ` +
        `which skip git-ignored files, or add --exclude='*.private.env.json' (rg: --glob='!*.private.env.json').`,
    });
  } else if (input.hook_event_name === "PostToolUse") {
    const secrets = [...new Set(folders.flatMap(secretsIn))].sort((a, b) => b.length - a.length);
    const before = JSON.stringify(input.tool_response);
    const updatedToolOutput = redact(input.tool_response, secrets);
    if (JSON.stringify(updatedToolOutput) !== before) reply({ updatedToolOutput });
  }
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

/** Whether a command in `line` is a recursive grep, or an rg told to read ignored files. */
function searchesIgnoredFiles(line) {
  if (/(?:--exclude|--glob|-g)[= ]?\S*private\.env/.test(line)) return false;
  return line.split(/[|;&\n`(]/).some((command) => {
    const c = command.trim().replace(/^(?:(?:sudo|time|command|xargs)\s+)+/, "");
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
