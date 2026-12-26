import { joinAnd } from "./http";

/** The workspace's Terminals summed up; the bottom bar's Terminal slot says it in full. */
export interface TerminalSummary {
  /** Short, for the Terminal's Panel preview: "2 Terminals", "2 · claude running", "3 · 2 running". */
  label: string;
  /** The same in full, for the slot's accessible name: "3 Terminals, claude and npm running". */
  text: string;
  /** Whether any Terminal runs a program other than its shell. */
  running: boolean;
}

/**
 * Sums up the workspace's Terminals from the program each runs in its
 * foreground (null: only its shell). Null with no Terminals.
 */
export function terminalSummary(programs: readonly (string | null)[]): TerminalSummary | null {
  const count = programs.length;
  if (!count) return null;
  const counted = `${count} ${count === 1 ? "Terminal" : "Terminals"}`;
  const running = programs.filter((p): p is string => p !== null);
  if (!running.length) return { label: counted, text: counted, running: false };
  return {
    label: `${count} · ${running.length === 1 ? running[0] : running.length} running`,
    text: `${counted}, ${joinAnd(running)} running`,
    running: true,
  };
}
