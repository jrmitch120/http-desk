// How a command from a Terminal is refused (ADR-0016): the error codes the
// protocol has (`ErrorCode` in crates/httpdesk-core/src/live.rs) and the
// `Refusal` a command throws, and the `StillPending` one throws to answer at once
// that what it reports hasn't finished. Apart from terminalCommands.svelte.ts (which
// re-exports both) so the modules commands use, such as terminalAddress, can
// throw one without importing the dispatcher.
import type { SendDialog } from "./dialog";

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
  | "no-requests"
  | "run-in-progress"
  | "send-failed";

/**
 * Thrown by a command to refuse: the reply is the error with this code and message, and,
 * for a send that went out and got no response, `sent`: what went out.
 */
export class Refusal extends Error {
  constructor(
    readonly code: TerminalErrorCode,
    message: string,
    readonly sent?: unknown,
  ) {
    super(message);
  }
}

/**
 * What a command still waits on (a Pending send), when the program stops waiting
 * for it: `Pending` in the core's `live.rs`. The user, in the dialog `dialog`, the
 * server the request goes to, or (a Pending run) the requests still to send. `message` says it in a sentence for the program.
 */
export interface Pending {
  reason: "waiting-for-user" | "waiting-for-server" | "requests-to-send";
  dialog?: SendDialog;
  message: string;
  /** What the command has to say so far, in its result's shape: a Pending run's rows of the requests that have ended. */
  result?: unknown;
}

/** Thrown by a command to answer at once that what it reports is still going: the reply is this pending one. */
export class StillPending extends Error {
  constructor(readonly pending: Pending) {
    super(pending.message);
  }
}
