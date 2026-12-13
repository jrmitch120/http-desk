<!--
  The Terminal panel's tabs, in the panel area's header (PanelArea.svelte): one
  tab per Terminal, saying its Terminal name, else its Terminal title, else the
  program running in it, else its shell (`Terminal.tab`, src/lib/terminalTab.ts),
  then New Terminal. A Terminal with no Terminal name shows its Terminal number
  before that, small and muted (drawn by CSS, so it isn't part of the tab's text or
  name; its tooltip says "(Terminal 2)"): what a Terminal send calls it by. A tab's ×
  and a middle-click end its Terminal. Keys as on the file tabs (`tabStripKey`,
  src/lib/tabStrip.ts): Left/Right (wrapping) and Home/End move focus between tabs,
  Enter and Space show the focused one.

  Renaming (#315): a double-click on a tab, Rename… in its context menu, or F2 on
  a focused tab turns the tab's text into a field for the Terminal name. Enter
  commits, Escape cancels, leaving the field commits. After Enter or Escape focus
  goes to the Terminal, or back to the tab when F2 started the rename. While the
  field shows, the tab's own handlers leave the field's events alone.
-->
<script lang="ts">
  import { tick } from "svelte";
  import { app } from "../lib/store.svelte";
  import { tabStripKey } from "../lib/tabStrip";
  import { shortcutHint } from "../lib/commands";
  import { tooltip } from "../lib/popup/tooltip.svelte";
  import { menu } from "../lib/menu.svelte";
  import { textFieldAttrs } from "../lib/textField";
  import type { Terminal } from "../lib/terminals.svelte";
  import Icon from "./Icon.svelte";

  let strip: HTMLDivElement | undefined = $state();

  /**
   * The rename under way: its Terminal, what the field started with, and where
   * focus returns after Enter or Escape: to the tab when F2 started it, else to
   * the Terminal.
   */
  let renaming = $state<{ terminal: Terminal; initial: string; returnTo: "tab" | "terminal" } | null>(null);

  /** Whether `terminal` hasn't ended. */
  const isOpen = (terminal: Terminal) => app.terminals.list.includes(terminal);

  // A Terminal that ends while it is being renamed takes its rename with it.
  $effect(() => {
    if (renaming && !isOpen(renaming.terminal)) renaming = null;
  });

  function startRename(terminal: Terminal, returnTo: "tab" | "terminal") {
    renaming = { terminal, initial: terminal.name ?? "", returnTo };
  }

  /** Ends the rename: `name` is what was typed (null: cancelled). `refocus`: by Enter or Escape, not by focus leaving. */
  function endRename(name: string | null, refocus: boolean) {
    const ending = renaming;
    if (!ending) return;
    renaming = null;
    const { terminal, returnTo } = ending;
    if (name !== null) terminal.rename(name);
    if (!refocus || !isOpen(terminal)) return;
    if (returnTo === "tab") void tick().then(() => tabOf(terminal)?.focus());
    else app.showTerminal(terminal);
  }

  function tabOf(terminal: Terminal): HTMLElement | undefined {
    return strip?.querySelectorAll<HTMLElement>('[role="tab"]')[app.terminals.list.indexOf(terminal)];
  }

  /** Whether `e` happened in the rename field, which the tab's own handlers leave alone. */
  const inField = (e: Event) => e.target instanceof HTMLInputElement;

  function fieldKey(e: KeyboardEvent & { currentTarget: HTMLInputElement }) {
    if (e.key === "Enter") endRename(e.currentTarget.value, true);
    else if (e.key === "Escape") endRename(null, true);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }

  /** The field takes focus, its text selected, once it is in the page. */
  function field(input: HTMLInputElement) {
    fieldEl = input;
    input.focus();
    input.select();
    return { destroy: () => fieldEl === input && (fieldEl = null) };
  }
  let fieldEl: HTMLInputElement | null = null;
  /** Whether focus went from the field to its edit menu. */
  let inEditMenu = $state(false);

  /** Focus leaving the field commits, unless it went to the field's edit menu, which gives it back. */
  function fieldBlur(e: FocusEvent & { currentTarget: HTMLInputElement }) {
    if (e.relatedTarget instanceof Element && e.relatedTarget.closest('[role="menu"]')) inEditMenu = true;
    else endRename(e.currentTarget.value, false);
  }

  // The edit menu closed without giving focus back to the field (a click elsewhere): that commits too.
  $effect(() => {
    if (!inEditMenu || menu.open) return;
    inEditMenu = false;
    if (fieldEl && document.activeElement !== fieldEl) endRename(fieldEl.value, false);
  });

  function tabKey(e: KeyboardEvent, terminal: Terminal) {
    const plain = !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
    if (e.key === "F2" && plain && e.target === e.currentTarget) {
      e.preventDefault();
      e.stopPropagation();
      startRename(terminal, "tab");
    } else tabStripKey(e, () => (app.terminals.active = terminal));
  }

  function tabMenu(e: MouseEvent, terminal: Terminal) {
    // The field has the edit menu, like every text field.
    if (inField(e)) return;
    menu.show(
      e,
      [
        {
          label: "Rename…",
          icon: "edit",
          action: () => {
            app.terminals.active = terminal;
            startRename(terminal, "terminal");
          },
        },
        { label: "Close", icon: "x", action: () => app.terminals.close(terminal) },
      ],
      { label: `Terminal ${terminal.label}` },
    );
  }
</script>

<div class="strip" bind:this={strip} role="tablist" aria-label="Terminals" onwheel={(e) => strip && (strip.scrollLeft += e.deltaY)}>
  {#each app.terminals.list as terminal (terminal)}
    {@const active = terminal === app.terminals.active}
    {@const editing = renaming?.terminal === terminal ? renaming : null}
    <div
      class="tab"
      class:active
      role="tab"
      aria-label={terminal.label}
      aria-selected={active}
      tabindex={active ? 0 : -1}
      use:tooltip={() => (editing ? null : terminal.tab.tooltip)}
      onclick={(e) => inField(e) || app.showTerminal(terminal)}
      ondblclick={(e) => inField(e) || startRename(terminal, "terminal")}
      onkeydown={(e) => tabKey(e, terminal)}
      onauxclick={(e) => !inField(e) && e.button === 1 && app.terminals.close(terminal)}
      oncontextmenu={(e) => tabMenu(e, terminal)}
    >
      {#if editing}
        <input
          {...textFieldAttrs}
          class="rename"
          aria-label="Terminal name"
          value={editing.initial}
          placeholder={terminal.label}
          use:field
          onkeydown={fieldKey}
          onblur={fieldBlur}
        />
      {:else}
        {@const number = terminal.tab.number}
        {#if number !== null}<span class="number" data-number={number}></span>{/if}
        <span class="name ellipsis">{terminal.label}</span>
      {/if}
      <button class="close" aria-label="Close Terminal" use:tooltip onclick={(e) => (e.stopPropagation(), app.terminals.close(terminal))}>
        <Icon name="x" size={11} />
      </button>
    </div>
  {/each}
</div>
<button class="icon-btn" aria-label="New Terminal ({shortcutHint('new-terminal')})" use:tooltip onclick={() => app.newTerminal()}>
  <Icon name="plus" size={12} />
</button>

<style>
  .strip {
    display: flex;
    gap: 2px;
    min-width: 0;
    overflow-x: auto;
    overflow-y: hidden;
    scrollbar-width: none;
  }
  .strip::-webkit-scrollbar {
    display: none;
  }
  .tab {
    display: flex;
    align-items: center;
    gap: 2px;
    height: 22px;
    padding: 0 2px 0 8px;
    max-width: 160px;
    flex: none;
    border-radius: var(--radius-sm);
    color: var(--muted);
    font-size: 12px;
    cursor: pointer;
  }
  .tab:hover {
    background: var(--hover);
    color: var(--text-2);
  }
  .tab.active {
    background: var(--panel-2);
    color: var(--text);
  }
  /* The strip scrolls, so it clips: the ring sits fully inside the tab. */
  :global(:root[data-focus-marks]) .tab:focus {
    outline: var(--focus-ring);
    outline-offset: var(--focus-ring-inset);
  }
  .name {
    min-width: 0;
  }
  .number {
    flex: none;
    margin-right: 3px;
    color: var(--faint);
    font-size: 10.5px;
    font-variant-numeric: tabular-nums;
  }
  .number::before {
    content: attr(data-number);
  }
  /* In place of the name; no wider than a tab's name can be, so the tab doesn't grow past its limit. */
  .rename {
    width: 120px;
    min-width: 0;
    height: 18px;
    padding: 0 4px;
    margin-left: -5px;
    border: 1px solid var(--focus);
    border-radius: var(--radius-sm);
    background: var(--panel-2);
    color: var(--text);
    font: inherit;
    outline: none;
  }
  .rename::placeholder {
    color: var(--faint);
  }
  .close {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 18px;
    height: 18px;
    flex: none;
    border: none;
    background: none;
    color: var(--muted);
    border-radius: var(--radius-sm);
    cursor: pointer;
    opacity: 0;
  }
  .tab:hover .close,
  .tab.active .close,
  .close:focus {
    opacity: 1;
  }
  .close:hover {
    background: var(--hover);
    color: var(--text);
  }
  :global(:root[data-focus-marks]) .close:focus {
    outline: var(--focus-ring);
    outline-offset: var(--focus-ring-offset);
  }
</style>
