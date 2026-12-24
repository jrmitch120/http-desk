<!-- The Problems' Panel preview: the first five problems (Portability notes left out), each with its file and line. A click goes there, in the Preview tab. -->
<script lang="ts">
  import { basename } from "../lib/http";
  import { panelPreview } from "../lib/panelPreview.svelte";
  import { shownProblemCount } from "../lib/problemCount";
  import { app } from "../lib/store.svelte";
  import PanelPreview from "./PanelPreview.svelte";
  import PreviewRow from "./PreviewRow.svelte";

  const ROWS = 5;
  const problems = $derived(app.problems.list.flatMap((f) => f.entries.filter((e) => e.tone !== "note").map((e) => ({ ...e, path: f.path }))).slice(0, ROWS));
  const count = $derived(app.problems.count);

  function goTo({ path, line, column }: (typeof problems)[number]) {
    panelPreview.close();
    void app.openFileView(path, { line, column }, { preview: true });
  }
</script>

<PanelPreview id="problems" status={count ? shownProblemCount(count) : ""}>
  {#if problems.length}
    <div role="list" aria-label="Problems">
      {#each problems as p, i (i)}
        {@const note = `${basename(p.path)}, line ${p.line}`}
        <PreviewRow text={p.message} {note} end="Go to" label="{p.message} {note}: Go to line" onclick={() => goTo(p)} />
      {/each}
    </div>
  {:else}
    <p class="about">No problems in this workspace.</p>
  {/if}
</PanelPreview>
