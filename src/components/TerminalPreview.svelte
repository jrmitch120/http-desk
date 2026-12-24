<!--
  The Terminal panel's preview: each Terminal's number, tab text and whether a program runs
  in it, then the active one's last lines, read while this shows and at no other time. A
  click on one shows it with focus in it. Showing this never starts a Terminal: with none it
  says what the panel is for. New Terminal and Start Agent start one, by their commands.
-->
<script lang="ts">
  import { runCommand } from "../lib/commands";
  import { panelPreview } from "../lib/panelPreview.svelte";
  import { app } from "../lib/store.svelte";
  import { terminalSummary } from "../lib/terminalSummary";
  import Icon from "./Icon.svelte";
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

  /** Everything here goes to a Terminal: the preview closes first. */
  function go(to: () => void) {
    panelPreview.close();
    to();
  }
</script>

<PanelPreview id="terminal" label="Terminal" {status}>
  {#if terminals.length}
    <div role="list" aria-label="Terminals">
      {#each terminals as t (t)}
        {@const end = t.program ? "Running" : "Ready"}
        <PreviewRow number={t.number} text={t.tab.text} {end} label="{t.number} {t.tab.text} {end}: Show Terminal" onclick={() => go(() => app.showTerminal(t))} />
      {/each}
    </div>
    {#if screen}<div class="screen"><pre>{screen}</pre></div>{/if}
  {:else}
    <div class="screen"><p class="about">Open a shell in this workspace’s folder.</p></div>
  {/if}
  {#snippet actions()}
    <button class="btn small start" onclick={() => go(() => runCommand("new-terminal"))}><Icon name="plus" size={14} />New Terminal</button>
    <button class="btn small start" onclick={() => go(() => runCommand("start-agent"))}><Icon name="bot" size={14} />Start Agent</button>
  {/snippet}
</PanelPreview>

<style>
  /* Narrower than other small buttons, so the bottom row fits with Open panel and a button after it. */
  .start {
    padding: 0 6px;
  }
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
