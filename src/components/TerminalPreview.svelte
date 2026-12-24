<!--
  The Terminal panel's preview: each Terminal's number, tab text and whether a program runs
  in it, then the active one's last lines, read while this shows and at no other time. It
  never starts a Terminal: with none it says what the panel is for.
-->
<script lang="ts">
  import { app } from "../lib/store.svelte";
  import { terminalSummary } from "../lib/terminalSummary";
  import PanelPreview from "./PanelPreview.svelte";
  import PreviewRow from "./PreviewRow.svelte";

  const LINES = 6;
  const READ_MS = 400;

  const terminals = $derived(app.terminals.list);
  const status = $derived(terminalSummary(terminals.map((t) => t.program))?.label);

  let screen = $state("");
  $effect(() => {
    const active = app.terminals.active;
    const read = () => (screen = active?.lastLines(LINES) ?? "");
    read();
    const timer = setInterval(read, READ_MS);
    return () => clearInterval(timer);
  });
</script>

<PanelPreview id="terminal" label="Terminal" {status}>
  {#if terminals.length}
    <div role="list" aria-label="Terminals">
      {#each terminals as t (t)}<PreviewRow number={t.number} text={t.tab.text} state={t.program ? "Running" : "Ready"} />{/each}
    </div>
    {#if screen}<div class="screen"><pre>{screen}</pre></div>{/if}
  {:else}
    <div class="screen"><p class="about">Open a shell in this workspace’s folder.</p></div>
  {/if}
</PanelPreview>

<style>
  .screen {
    margin-top: 6px;
    padding-top: 8px;
    border-top: 1px solid var(--border);
  }
  pre {
    margin: 0;
    padding: 0 8px;
    overflow: hidden;
    font: 11.5px/1.55 var(--mono);
    color: var(--term-fg);
    text-overflow: ellipsis;
  }
</style>
