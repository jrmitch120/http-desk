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

/**
 * What a command still waits on (a Pending send), when the program stops waiting
 * for it: `Pending` in the core's `live.rs`. The user, in the dialog `dialog`, or
 * the server the request went to; `other` for a send between the two (about to
 * ask, or about to go out). `message` says it in a sentence for the program.
 */
export interface Pending {
  reason: "waiting-for-user" | "waiting-for-server" | "other";
  dialog?: SendDialog;
  message: string;
}

/** Thrown by a command to answer at once that what it reports is still going: the reply is this pending one. */
export class StillPending extends Error {
  constructor(readonly pending: Pending) {
    super(pending.message);
  }
}
