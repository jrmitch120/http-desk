<!--
  The Terminal panel's tabs, in the panel area's header (PanelArea.svelte): one
  tab per Terminal, named after the program running in it, else its shell
  (`Terminal.label`), then New Terminal. A tab's × and a middle-click end its
  Terminal. Keys as on the file tabs (TabBar.svelte): Left/Right (wrapping) and
  Home/End move focus between tabs, Enter and Space show the focused one.
-->
<script lang="ts">
  import { app } from "../lib/store.svelte";
  import type { Terminal } from "../lib/terminals.svelte";
  import { shortcutHint } from "../lib/commands";
  import { tooltip } from "../lib/popup/tooltip.svelte";
  import Icon from "./Icon.svelte";

  let strip: HTMLDivElement | undefined = $state();

  function onTabKey(e: KeyboardEvent, terminal: Terminal) {
    if (e.target !== e.currentTarget) return; // keys on the close button
    if (e.ctrlKey || e.metaKey || e.altKey) return; // the app's shortcuts
    const all = [...(strip?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])];
    const i = all.indexOf(e.currentTarget as HTMLElement);
    let to: HTMLElement | undefined;
    if (e.key === "ArrowRight") to = all[(i + 1) % all.length];
    else if (e.key === "ArrowLeft") to = all[(i - 1 + all.length) % all.length];
    else if (e.key === "Home") to = all[0];
    else if (e.key === "End") to = all[all.length - 1];
    else if (e.key === "Enter" || e.key === " ") app.terminals.active = terminal;
    else return;
    e.preventDefault();
    to?.focus();
  }
</script>

<div class="strip" bind:this={strip} role="tablist" aria-label="Terminals" onwheel={(e) => strip && (strip.scrollLeft += e.deltaY)}>
  {#each app.terminals.list as terminal (terminal)}
    {@const active = terminal === app.terminals.active}
    <div
      class="tab"
      class:active
      role="tab"
      aria-label={terminal.label}
      aria-selected={active}
      tabindex={active ? 0 : -1}
      onclick={() => app.showTerminal(terminal)}
      onkeydown={(e) => onTabKey(e, terminal)}
      onauxclick={(e) => e.button === 1 && app.terminals.close(terminal)}
    >
      <span class="name ellipsis">{terminal.label}</span>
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
