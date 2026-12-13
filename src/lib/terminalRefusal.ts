// How a command from a Terminal is refused (ADR-0016): the error codes the
// protocol has (`ErrorCode` in crates/httpdesk-core/src/live.rs) and the
// `Refusal` a command throws. Apart from terminalCommands.svelte.ts (which
// re-exports both) so the modules commands use, such as terminalAddress, can
// throw one without importing the dispatcher.

/** Why a command wasn't done: `ErrorCode` in the core's `live.rs`, as the CLI and `--json` spell it. */
export type TerminalErrorCode =
  | "not-ready"
  | "unknown-command"
  | "bad-arguments"
  | "not-found"
  | "ambiguous"
  | "outside-workspace"
  | "unsaved-edits"
  | "wrong-environment"
  | "already-sending"
  | "declined"
  | "blocked"
  | "cancelled"
  | "not-sent-yet"
  | "send-failed";

/** Thrown by a command to refuse: the reply is the error with this code and message. */
export class Refusal extends Error {
  constructor(
    readonly code: TerminalErrorCode,
    message: string,
  ) {
    super(message);
  }
}
