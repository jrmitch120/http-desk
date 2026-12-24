<!--
  The Runner's Panel preview: the Run's requests with their states, up to six. When there
  are more, the failed ones and the one being sent come first; the one being sent is
  always among the six.
  Its buttons run in place: the Runner panel stays closed, and the rows above follow the Run.
-->
<script lang="ts">
  import { tick } from "svelte";
  import { basename } from "../lib/http";
  import { tooltip } from "../lib/popup/tooltip.svelte";
  import { app } from "../lib/store.svelte";
  import type { RunItem } from "../lib/runner.svelte";
  import { RUN_STATE_LABEL, runSummary } from "../lib/runSummary";
  import Badge from "./Badge.svelte";
  import Icon from "./Icon.svelte";
  import PanelPreview from "./PanelPreview.svelte";

  const ROWS = 6;
  const MARK: Record<RunItem["state"], string> = { passed: "✓", failed: "✕", sending: "…", queued: "", cancelled: "■", notRun: "" };

  const run = $derived(app.runner);
  const summary = $derived(run && runSummary(run.items, run.running).compact);
  const status = $derived(summary ? `${summary.label} ${summary.failed}`.trimEnd() : "");

  const wanted = (i: RunItem) => i.state === "failed" || i.state === "sending";
  const rows = $derived.by(() => {
    const all = run?.items ?? [];
    if (all.length <= ROWS) return all;
    const first = [...all.filter(wanted), ...all.filter((i) => !wanted(i))];
    const sending = first.findIndex((i) => i.state === "sending");
    // Six failures fill the rows: the one being sent takes the last.
    return sending < ROWS ? first.slice(0, ROWS) : [...first.slice(0, ROWS - 1), first[sending]];
  });

  /** With no Run yet, what there is to run: the active tab's file. */
  const file = $derived(app.activeTab?.path);
  const IN_PLACE = { inPlace: true };

  // A Run starting or ending replaces the buttons: focus on one that goes moves to the last of the new ones.
  let buttons = $state<HTMLElement>();
  $effect.pre(() => {
    void [app.running, app.canRerunFailed, run];
    if (!buttons?.contains(document.activeElement)) return;
    void tick().then(() => {
      if (document.activeElement === document.body) buttons?.querySelector<HTMLElement>("button:last-of-type")?.focus();
    });
  });
  let fileName = $state<HTMLElement>();
  const cutName = () => (file && fileName && fileName.scrollWidth > fileName.clientWidth ? basename(file) : null);
</script>

<PanelPreview id="runner" {status}>
  {#snippet actions()}
    <span class="buttons" bind:this={buttons}>
      {#if app.running}
        <button class="btn small" onclick={() => app.stopRun()}><Icon name="stop" />Stop</button>
      {:else}
        {#if app.canRerunFailed}
          <button class="btn small" onclick={() => app.rerunFailed(IN_PLACE)}><Icon name="refresh" />Re-run failed</button>
        {/if}
        {#if run}
          <button class="btn small" onclick={() => app.runAgain(IN_PLACE)}><Icon name="play" size={12} />Run again</button>
        {:else if file}
          <button class="btn small file" use:tooltip={cutName} onclick={() => app.runFile(file, IN_PLACE)}>
            <Icon name="play" size={12} /><span class="ellipsis" bind:this={fileName}>Run {basename(file)}</span>
          </button>
        {/if}
      {/if}
    </span>
  {/snippet}
  {#if run}
    <div class="rows" role="list" aria-label="Requests">
      {#each rows as i (i)}
        <div class="row" role="listitem">
          <Badge method={i.method} />
          <span class="name ellipsis">{i.name}</span>
          <span class={i.state} role="img" aria-label={RUN_STATE_LABEL[i.state]}>{MARK[i.state]}</span>
        </div>
      {/each}
    </div>
  {:else}
    <p class="about">Send a whole file or folder in order, and see what passed.</p>
  {/if}
</PanelPreview>

<style>
  .rows {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 0 var(--space-2);
    color: var(--text-2);
  }
  .row {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    height: var(--space-6);
  }
  .name {
    flex: 1;
    min-width: 0;
    color: var(--text);
  }
  /* The buttons are the bottom row's own. */
  .buttons {
    display: contents;
  }
  /* A long file name gives way to Open panel. */
  .file {
    min-width: 0;
  }
  .passed {
    color: var(--success);
  }
  .failed {
    color: var(--warning);
  }
</style>
