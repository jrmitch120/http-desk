/** What the bottom bar's Terminal item says. */
export interface TerminalSummary {
  /** The item's text, short: "2 Terminals", "2 · claude running", "3 · 2 running". */
  label: string;
  /** The same in full, for the tooltip and the accessible name: "3 Terminals, claude and npm running". */
  text: string;
  /** Whether any Terminal runs a program other than its shell. */
  running: boolean;
}

/**
 * The bottom bar's Terminal item, from the program each of the workspace's
 * Terminals runs in its foreground (null: only its shell). Null with no
 * Terminals: there is no item then.
 */
export function terminalSummary(programs: readonly (string | null)[]): TerminalSummary | null {
  const count = programs.length;
  if (!count) return null;
  const counted = `${count} ${count === 1 ? "Terminal" : "Terminals"}`;
  const running = programs.filter((p): p is string => p !== null);
  if (!running.length) return { label: counted, text: counted, running: false };
  const named = running.length === 1 ? running[0] : `${running.slice(0, -1).join(", ")} and ${running.at(-1)}`;
  return {
    label: `${count} · ${running.length === 1 ? running[0] : running.length} running`,
    text: `${counted}, ${named} running`,
    running: true,
  };
}
