// How the page names the Terminal a Terminal send came from (ADR-0016).
import type { SendOrigin } from "./types";

/** What marks a Terminal send: its Terminal name at the time of the send, else "Terminal <number>". */
export function originLabel(origin: SendOrigin): string {
  return origin.name ?? `Terminal ${origin.id}`;
}
