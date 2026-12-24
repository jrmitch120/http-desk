<!--
  The Runner panel's preview: the Run's requests with their states, up to six. When there
  are more, the failed ones and the one being sent come first, so they aren't cut off.
-->
<script lang="ts">
  import { app } from "../lib/store.svelte";
  import type { RunItem } from "../lib/runner.svelte";
  import { RUN_STATE_LABEL, runSummary } from "../lib/runSummary";
  import Badge from "./Badge.svelte";
  import PanelPreview from "./PanelPreview.svelte";

  const ROWS = 6;
  const MARK: Record<RunItem["state"], string> = { passed: "✓", failed: "✕", sending: "…", queued: "", cancelled: "■", notRun: "" };

  const run = $derived(app.runner);
  const summary = $derived(run && runSummary(run.items, run.running).compact);
  const status = $derived(summary ? `${summary.label} ${summary.failed}`.trimEnd() : "");

  const wanted = (i: RunItem) => i.state === "failed" || i.state === "sending";
  const rows = $derived.by(() => {
    const all = run?.items ?? [];
    return all.length <= ROWS ? all : [...all.filter(wanted), ...all.filter((i) => !wanted(i))].slice(0, ROWS);
  });
</script>

<PanelPreview id="runner" label="Runner" {status}>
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
    padding: 0 8px;
    color: var(--text-2);
  }
  .row {
    display: flex;
    align-items: center;
    gap: 8px;
    height: 24px;
  }
  .name {
    flex: 1;
    min-width: 0;
    color: var(--text);
  }
  .passed {
    color: var(--success);
  }
  .failed {
    color: var(--warning);
  }
</style>
