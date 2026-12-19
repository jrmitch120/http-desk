<!--
  The Terminal panel (GLOSSARY "Terminal panel"): shows the workspace's active
  Terminal (its tabs are in the panel area's header, TerminalTabs.svelte). Showing
  it with no Terminal starts one. The Terminal itself, its emulator and
  scrollback, belongs to `app.terminals` (src/lib/terminals.svelte.ts), so hiding
  this panel ends nothing. Which program a Terminal runs, for its tab, is asked
  there too (`Terminals.watch`).

  Over the Terminal's bottom right corner, where a new Terminal has no output yet, the hint about Agent instructions
  (`app.agentHint`, #364) when the workspace's first Terminal started without them.
  It floats rather than taking a row: it appears once a lookup has answered, and
  going or coming it moves nothing (docs/controls.md, "Stable layout").

  A right-click on the Terminal opens the app's own menu (ADR-0002), not the
  edit menu a text field gets: the emulator's input is a textarea, but nothing
  in a Terminal is cut or edited in place.
-->
<script lang="ts">
  import { onMount } from "svelte";
  import { app } from "../lib/store.svelte";
  import { runCommand } from "../lib/commands";
  import { menu } from "../lib/menu.svelte";
  import Banner from "./Banner.svelte";

  let body: HTMLElement | undefined = $state();

  onMount(() => app.terminals.ensure());

  $effect(() => {
    const terminal = app.terminals.active;
    if (!terminal || !body) return;
    terminal.attach(body);
    return () => terminal.detach();
  });

  function contextMenu(e: MouseEvent) {
    const terminal = app.terminals.active;
    if (!terminal) return;
    // The menu puts focus back where it was when it closes: in the Terminal, wherever it was before.
    terminal.focus();
    const { copy, paste, "select-all": selectAll } = terminal.editActions;
    menu.show(
      e,
      [
        { label: "Copy", icon: "copy", disabled: copy?.disabled, action: copy?.run },
        { label: "Paste", icon: "paste", action: paste?.run },
        { label: "Select all", icon: "select-all", action: selectAll?.run },
        { separator: true },
        { label: "Clear", icon: "trash", action: () => runCommand("clear-terminal") },
        { separator: true },
        { label: "New Terminal", icon: "plus", action: () => runCommand("new-terminal") },
        { label: "Start Agent", icon: "bot", action: () => runCommand("start-agent") },
        { label: "Close Terminal", icon: "x", action: () => runCommand("close-terminal") },
        { separator: true },
        { label: "Hide panel", icon: "chevron-down", action: () => app.hidePanel("terminal") },
      ],
      { label: "Terminal" },
    );
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="terminal" bind:this={body} oncontextmenu={contextMenu}>
  {#if app.agentHint.shown}
    <Banner severity="info" inline class="agent-hint">
      Agents in this workspace don't know about <code>httpdesk</code> yet.
      {#snippet actions()}
        <button class="btn small" onclick={() => (app.modal = "agent-instructions")}>Add Agent Instructions…</button>
        <button class="btn small" onclick={() => void app.agentHint.dismiss()}>Dismiss</button>
      {/snippet}
    </Banner>
  {/if}
</div>

<style>
  /* Floats over the Terminal, opaque, so it moves nothing as it comes and goes. */
  .terminal :global(.banner.agent-hint) {
    position: absolute;
    bottom: var(--space-2);
    right: var(--space-3);
    z-index: 1;
    max-width: calc(100% - 2 * var(--space-3));
    background:
      linear-gradient(color-mix(in srgb, var(--info) 12%, transparent), color-mix(in srgb, var(--info) 12%, transparent)),
      var(--popup-bg);
    box-shadow: var(--popup-shadow);
  }
  .terminal {
    flex: 1;
    min-height: 0;
    position: relative;
    margin: 6px 0 0 12px;
  }
  /* The emulator measures this box to choose its columns and rows. Its own stacking
     context keeps xterm.js's layers (the WebGL renderer's link layer is z-index 2)
     under what floats over it, such as the hint. */
  .terminal :global(.terminal-emulator) {
    position: absolute;
    inset: 0;
    z-index: 0;
  }
</style>
