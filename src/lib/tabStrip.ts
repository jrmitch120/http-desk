// The keyboard of a strip of closable tabs: the file tabs (TabBar.svelte) and the
// Terminal tabs (TerminalTabs.svelte). Unlike a tablist whose selection follows
// focus (rovingTabs.ts), the arrows only move focus here, and Enter or Space
// shows the focused tab: showing a request or a Terminal is not free.

/**
 * A key pressed on a tab (the `role="tab"` element the handler is on, inside its
 * `role="tablist"`): Left and Right move focus to the tab before or after, going
 * round at the ends, Home and End to the first and last, and Enter and Space call
 * `show` for this one. Not with ⌘, Ctrl or Alt held (the app's shortcuts,
 * ADR-0005), and not for a key pressed on something inside the tab (its close
 * button). A key it handles has its default prevented.
 */
export function tabStripKey(e: KeyboardEvent, show: () => void): void {
  if (e.target !== e.currentTarget) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const tab = e.currentTarget as HTMLElement;
  const all = [...(tab.closest('[role="tablist"]')?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])];
  const i = all.indexOf(tab);
  let to: HTMLElement | undefined;
  if (e.key === "ArrowRight") to = all[(i + 1) % all.length];
  else if (e.key === "ArrowLeft") to = all[(i - 1 + all.length) % all.length];
  else if (e.key === "Home") to = all[0];
  else if (e.key === "End") to = all[all.length - 1];
  else if (e.key === "Enter" || e.key === " ") show();
  else return;
  e.preventDefault();
  to?.focus();
}
