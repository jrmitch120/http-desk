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

/** The Agent command while none is chosen. */
export const DEFAULT_AGENT_COMMAND = AGENT_PRESETS[0].command;

/** The agent an Agent command starts. */
export interface ChosenAgent {
  /** What "Starts: …" says: a known agent's name, else the command line itself. */
  name: string;
  command: string;
  /** The known agent whose command line this is; null for one of the user's own. */
  preset: AgentPreset | null;
}

/** The agent the saved Agent command `saved` starts (unset or blank: the default's). */
export function chosenAgent(saved: string | null | undefined): ChosenAgent {
  const command = saved?.trim() || DEFAULT_AGENT_COMMAND;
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
  /** The selected environment's name; null with none. */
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

/** What the user was looking at when they picked Ask agent: one shape for each place it is offered. */
export type AskContext = ResponseContext | SendFailedContext;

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

/** What the agent is told about `c`, before the user's own ask: the popover shows it read-only. A case for each place. */
export function askContext(c: AskContext): string {
  switch (c.place) {
    case "response":
      return `In HttpDesk, \`${address(c)}\` got \`${statusLine(c)}\` ${withEnvironment(c.environment)}${testsFailed(c)}. Run \`httpdesk response ${quoted(address(c))}\` to see the exchange.`;
    case "send-failed":
      return `In HttpDesk, sending \`${address(c)}\` failed ${withEnvironment(c.environment)}. Run \`httpdesk response ${quoted(address(c))}\` to see why.`;
  }
}

/** Whether `c` is about something that went wrong: what the response view's Ask agent button is shown for. */
export function wentWrong(c: AskContext): boolean {
  switch (c.place) {
    case "response":
      return c.status >= 400 || !!c.failedTests;
    case "send-failed":
      return true;
  }
}

/** The ask the popover starts with for `c`: the usual one where something went wrong, none otherwise. A case for each place. */
export function defaultAsk(c: AskContext): string {
  switch (c.place) {
    case "response":
    case "send-failed":
      return wentWrong(c) ? "Find out why and suggest a fix." : "";
  }
}

/** The prompt the agent is started with: what it is told about `c`, then the user's `ask`. */
export function agentPrompt(c: AskContext, ask: string): string {
  return [askContext(c), ask.trim()].filter(Boolean).join(" ");
}
