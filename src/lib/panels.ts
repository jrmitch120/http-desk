// The panels below the requests: each one's name and the command that shows and hides it.
// The panel switcher (PanelArea.svelte) and the bottom bar's slots (PanelSlots.svelte) each
// list them in an order of their own.
import type { CommandId } from "./commands";
import type { PanelId } from "./store.svelte";

export const PANEL = {
  session: { label: "Session", command: "toggle-session" },
  runner: { label: "Runner", command: "toggle-runner" },
  terminal: { label: "Terminal", command: "toggle-terminal" },
  problems: { label: "Problems", command: "toggle-problems" },
} as const satisfies Record<PanelId, { label: string; command: CommandId }>;
