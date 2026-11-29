<!--
  The Terminal panel (GLOSSARY "Terminal panel"): shows the workspace's active
  Terminal. Showing it with no Terminal starts one. The Terminal itself, its
  emulator and scrollback, belongs to `app.terminals` (src/lib/terminals.svelte.ts),
  so hiding this panel ends nothing.
-->
<script lang="ts">
  import { onMount } from "svelte";
  import { app } from "../lib/store.svelte";
  import { commandForKey } from "../lib/commands";

  let body: HTMLElement | undefined = $state();

  onMount(() => app.terminals.ensure());

  $effect(() => {
    const terminal = app.terminals.active;
    if (!terminal || !body) return;
    // Until the Terminal's own key rules (ADR-0005's amendment): an app shortcut stays the app's.
    terminal.attach(body, (e) => !!commandForKey(e));
    return () => terminal.detach();
  });
</script>

<div class="terminal" bind:this={body}></div>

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
