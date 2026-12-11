// How the page speaks of the Terminal a Terminal send came from (ADR-0016): one way
// for the dialog line, the History mark and the mark's tooltip.
import type { SendOrigin } from "./types";

/**
 * The Terminal in a sentence: `the Terminal "agent"` by its Terminal name at the time
 * of the send, else `Terminal 2` by the number its tab showed, else (the window no
 * longer had it) `a Terminal`.
 */
function terminalCalled({ number, name }: SendOrigin): string {
  if (name !== null) return `the Terminal "${name}"`;
  return number !== null ? `Terminal ${number}` : "a Terminal";
}

/** What marks a Terminal send: its Terminal name at the time of the send, else "Terminal <number>". */
export function originLabel({ number, name }: SendOrigin): string {
  return name ?? (number !== null ? `Terminal ${number}` : "Terminal");
}

/** The mark's tooltip and accessible name: which Terminal's program sent it. */
export function originSaid(origin: SendOrigin): string {
  return `Sent by a program in ${terminalCalled(origin)}`;
}

/** The line a dialog of a Terminal send shows: which Terminal asked. */
export function askerLine(origin: SendOrigin): string {
  return `A program in ${terminalCalled(origin)} asked to send this request.`;
}
