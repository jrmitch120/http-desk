<!--
  The Terminal panel (GLOSSARY "Terminal panel"): shows the workspace's active
  Terminal. Showing it with no Terminal starts one. The Terminal itself, its
  emulator and scrollback, belongs to `app.terminals` (src/lib/terminals.svelte.ts),
  so hiding this panel ends nothing.

  A right-click on the Terminal opens the app's own menu (ADR-0002), not the
  edit menu a text field gets: the emulator's input is a textarea, but nothing
  in a Terminal is cut or edited in place.
-->
<script lang="ts">
  import { onMount } from "svelte";
  import { app } from "../lib/store.svelte";
  import { runCommand } from "../lib/commands";
  import { menu } from "../lib/menu.svelte";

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
        { label: "Hide panel", icon: "x", action: () => app.hidePanel("terminal") },
      ],
      { label: "Terminal" },
    );
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="terminal" bind:this={body} oncontextmenu={contextMenu}></div>

<style>
  .terminal {
    flex: 1;
    min-height: 0;
    position: relative;
    margin: 6px 0 0 12px;
  }
  /* The emulator measures this box to choose its columns and rows. */
  .terminal :global(.terminal-emulator) {
    position: absolute;
    inset: 0;
  }
</style>
