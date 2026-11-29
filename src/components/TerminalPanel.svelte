<!--
  The Terminal panel (GLOSSARY "Terminal panel"): shows the workspace's active
  Terminal (its tabs are in the panel area's header, TerminalTabs.svelte). Showing
  it with no Terminal starts one. The Terminal itself, its emulator and
  scrollback, belongs to `app.terminals` (src/lib/terminals.svelte.ts), so hiding
  this panel ends nothing. While it shows, the active Terminal is asked now and
  then which program it's running, for its tab.
-->
<script lang="ts">
  import { onMount } from "svelte";
  import { app } from "../lib/store.svelte";
  import { commandForKey } from "../lib/commands";

  /** How often the Terminal showing is asked for its foreground program. */
  const PROGRAM_POLL_MS = 1500;

  let body: HTMLElement | undefined = $state();

  onMount(() => app.terminals.ensure());

  $effect(() => {
    const terminal = app.terminals.active;
    if (!terminal || !body) return;
    // Until the Terminal's own key rules (ADR-0005's amendment): an app shortcut stays the app's.
    terminal.attach(body, (e) => !!commandForKey(e));
    return () => terminal.detach();
  });

  // Only the Terminal on screen is asked: the others' tabs keep what they last said.
  $effect(() => {
    const terminal = app.terminals.active;
    if (!terminal) return;
    void terminal.refreshProgram();
    const poll = setInterval(() => void terminal.refreshProgram(), PROGRAM_POLL_MS);
    return () => clearInterval(poll);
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
