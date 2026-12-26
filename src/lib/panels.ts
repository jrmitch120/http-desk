// The panels below the requests: each one's name and the command that shows and hides it.
// The panel switcher (PanelArea.svelte) and the bottom bar's slots (PanelSlots.svelte) list
// them in this order. The Runner is last: its slot changes width during a Run.
import type { CommandId } from "./commands";
import type { PanelId } from "./store.svelte";

export const PANEL = {
  session: { label: "Session", command: "toggle-session" },
  terminal: { label: "Terminal", command: "toggle-terminal" },
  problems: { label: "Problems", command: "toggle-problems" },
  runner: { label: "Runner", command: "toggle-runner" },
} as const satisfies Record<PanelId, { label: string; command: CommandId }>;
