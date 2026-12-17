// Ask agent (ADR-0018; GLOSSARY "Ask agent", "Agent command"): what the user's agent is
// told when it is started from the window, and which command line starts it. The prompt
// names where to look (file, request, environment, status line) and never holds values:
// it is typed into the user's shell, so it lands in their shell history. The agent reads
// the rest itself with `httpdesk`, which masks Secrets and prompt answers.

/** An agent HttpDesk knows the command line of. */
export interface AgentPreset {
  id: string;
  /** What the agent is called ("Claude Code"). */
  name: string;
  /** Its Agent command: `{prompt}` is where the quoted prompt goes. */
  command: string;
}

/** The agents offered in Settings → General → Agent command, in order. */
export const AGENT_PRESETS: readonly AgentPreset[] = [
  { id: "claude", name: "Claude Code", command: "claude {prompt}" },
  { id: "codex", name: "Codex", command: "codex {prompt}" },
  { id: "gemini", name: "Gemini CLI", command: "gemini -i {prompt}" },
  { id: "copilot", name: "GitHub Copilot CLI", command: "copilot -i {prompt}" },
];

/** The Agent command the first-use choice starts on, until the user picks another (nothing is saved until they confirm). */
export const DEFAULT_AGENT_COMMAND = AGENT_PRESETS[0].command;

/**
 * What Start Agent types for the Agent command `command`: each word holding `{prompt}` left
 * out (`{prompt}`, `"{prompt}"`, `--prompt={prompt}`), and so is an option just before such a
 * word, which would take it as its value (`gemini -i {prompt}` is `gemini`; `aider --message
 * {prompt} --yes` is `aider --yes`). Also the program a known agent's menu item and option
 * show. Words are split at spaces outside quotes and joined by one space. The same as
 * `without_prompt` in src-tauri/src/terminals/agent.rs.
 */
export function withoutPrompt(command: string): string {
  const kept: string[] = [];
  for (const word of command.match(/(?:'[^']*'?|"[^"]*"?|\S)+/g) ?? []) {
    if (!word.includes("{prompt}")) {
      kept.push(word);
      continue;
    }
    const before = kept.at(-1);
    if (before?.startsWith("-") && !before.includes("=") && !word.startsWith("-")) kept.pop();
  }
  return kept.join(" ");
}

/** The agent an Agent command starts. */
export interface ChosenAgent {
  /** What "Starts: …" says: a known agent's name, else the command line itself. */
  name: string;
  command: string;
  /** The known agent whose command line this is; null for one of the user's own. */
  preset: AgentPreset | null;
}

/** The agent the saved Agent command `saved` starts; null while none is chosen (unset or blank). */
export function chosenAgent(saved: string | null | undefined): ChosenAgent | null {
  const command = saved?.trim();
  if (!command) return null;
  const preset = AGENT_PRESETS.find((p) => p.command === command) ?? null;
  return { name: preset?.name ?? command, command, preset };
}

/** A response the user asks about: the latest one of a request's tab. */
export interface ResponseContext {
  place: "response";
  /** The Request file as `httpdesk` is given it in a Terminal: its path in the workspace folder (`api/orders.http`). */
  file: string;
  /** The request as `httpdesk` names it: what the window calls it (`displayName`). */
  request: string;
  /** The environment the request was sent with (ADR-0004: none where its folders don't define the selected one); null with none. */
  environment: string | null;
  status: number;
  /** The status's reason phrase as the server sent it; may be empty. */
  statusText: string;
  /** How many of the response's tests failed, of how many: set only when some did. */
  failedTests?: { failed: number; total: number };
}

/** A request's latest send that failed, so it has no response: what went wrong isn't part of it,
 *  as the error can hold the resolved URL; the agent reads it with `httpdesk response`, masked. */
export interface SendFailedContext {
  place: "send-failed";
  /** As in `ResponseContext`. */
  file: string;
  request: string;
  environment: string | null;
}

/** A request the user asks about, from its menu or Request → Ask Agent… with no response. */
export interface RequestContext {
  place: "request";
  /** As in `ResponseContext`. */
  file: string;
  request: string;
  /** The environment it would be sent with now. */
  environment: string | null;
  /** Its file has edits not saved yet: the agent is told to leave the file alone until they are. */
  unsaved: boolean;
}

/** A problem the user asks about: an entry of the Problems panel. */
export interface ProblemContext {
  place: "problem";
  /** The Request file as `httpdesk` is given it in a Terminal: its path in the workspace folder. */
  file: string;
  /** 1-based, in the file's text. */
  line: number;
  /** What it is, as `httpdesk check` names it (`missing-file`). Never its message. */
  code: string;
  /** Whether the file has unsaved edits: only the window has that text, so the agent reads it with
   *  `httpdesk problems`, and is told to leave the file alone until they are saved. */
  unsaved: boolean;
}

/** What the user was looking at when they picked Ask agent: one shape for each place it is offered. */
export type AskContext = ResponseContext | SendFailedContext | RequestContext | ProblemContext;

/** `<file>#<request>`: how every `httpdesk` command names a request. */
const address = (c: { file: string; request: string }) => `${c.file}#${c.request}`;

/** `text` as one word of a POSIX shell command, for a command line the agent is told to run. */
const quoted = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

/** A response's status line as the prompt gives it. The reason phrase is the server's: it is kept
 *  short and can't close the backticks it is put in. */
function statusLine(c: ResponseContext): string {
  const phrase = c.statusText.replace(/[`\p{Cc}]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 60);
  return phrase ? `${c.status} ${phrase}` : String(c.status);
}

/** " and N of M tests failed" when some of the response's tests did. */
const testsFailed = (c: ResponseContext) => (c.failedTests ? ` and ${c.failedTests.failed} of ${c.failedTests.total} tests failed` : "");

const withEnvironment = (environment: string | null) => (environment ? `with environment \`${environment}\`` : "with no environment");

/** What the agent is told when the file it is pointed at has edits the user hasn't saved. */
const UNSAVED_EDITS = "The user has unsaved edits to this file in HttpDesk; don't edit it until they save.";

/** What of the window the prompt depends on, beside the place. */
export interface AskWindow {
  /** Programs in Terminals can use the app: "Let programs in Terminals use HttpDesk" is on and
   *  the shell opened its socket. Without it `httpdesk response` fails, so the agent is pointed
   *  at the file; `httpdesk check` works on files alone, so it stays. */
  terminalAccess: boolean;
  /** The Agent instructions text, while the workspace folder's AGENTS.md doesn't hold the
   *  block: the prompt starts with it. Null while it does (or it isn't known). */
  agentInstructions: string | null;
}

/** A window with Terminal access whose workspace has the Agent instructions: the prompt adds nothing. */
const PLAIN: AskWindow = { terminalAccess: true, agentInstructions: null };

/** What the agent is told about `c`, before the user's own ask: the popover shows it read-only. A case for each place. */
export function askContext(c: AskContext, w: AskWindow = PLAIN): string {
  switch (c.place) {
    case "response": {
      const look = w.terminalAccess ? `Run \`httpdesk response ${quoted(address(c))}\` to see the exchange.` : `Read it in \`${c.file}\`.`;
      return `In HttpDesk, \`${address(c)}\` got \`${statusLine(c)}\` ${withEnvironment(c.environment)}${testsFailed(c)}. ${look}`;
    }
    case "send-failed": {
      const look = w.terminalAccess ? `Run \`httpdesk response ${quoted(address(c))}\` to see why.` : `Read it in \`${c.file}\`.`;
      return `In HttpDesk, sending \`${address(c)}\` failed ${withEnvironment(c.environment)}. ${look}`;
    }
    case "request":
      // Nothing window-only: the agent reads the file itself.
      return [`In HttpDesk, I'm looking at \`${address(c)}\` ${withEnvironment(c.environment)}.`, c.unsaved && UNSAVED_EDITS].filter(Boolean).join(" ");
    case "problem": {
      // `httpdesk problems` needs the window; `check` works on the saved file alone.
      const run = c.unsaved && w.terminalAccess ? "httpdesk problems" : `httpdesk check ${quoted(c.file)}`;
      return [`In HttpDesk, \`${c.file}\` line ${c.line} has a problem, \`${c.code}\`. Run \`${run}\` to see it.`, c.unsaved && UNSAVED_EDITS].filter(Boolean).join(" ");
    }
  }
}

/** Whether the response or failed send `c` is about went wrong: what the response view's Ask agent button is shown for. */
export function wentWrong(c: ResponseContext | SendFailedContext): boolean {
  return c.place === "send-failed" || c.status >= 400 || !!c.failedTests;
}

/** The ask the popover starts with for `c`: the usual one where something went wrong, none otherwise. A case for each place. */
export function defaultAsk(c: AskContext): string {
  switch (c.place) {
    case "response":
    case "send-failed":
      return wentWrong(c) ? "Find out why and suggest a fix." : "";
    case "request":
      return "";
    case "problem":
      return "Fix this.";
  }
}

/** The prompt the agent is started with: the Agent instructions while the workspace lacks them,
 *  what it is told about `c`, then the user's `ask`. */
export function agentPrompt(c: AskContext, ask: string, w: AskWindow = PLAIN): string {
  return [w.agentInstructions?.trim(), askContext(c, w), ask.trim()].filter(Boolean).join(" ");
}
