<!-- The Problems panel's preview: the first five problems (Portability notes left out), each with its file and line. -->
<script lang="ts">
  import { basename } from "../lib/http";
  import { shownProblemCount } from "../lib/problemCount";
  import { app } from "../lib/store.svelte";
  import PanelPreview from "./PanelPreview.svelte";
  import PreviewRow from "./PreviewRow.svelte";

  const ROWS = 5;
  const problems = $derived(app.problems.list.flatMap((f) => f.entries.filter((e) => e.tone !== "note").map((e) => ({ ...e, path: f.path }))).slice(0, ROWS));
  const count = $derived(app.problems.count);
</script>

<PanelPreview id="problems" label="Problems" status={count ? shownProblemCount(count) : ""}>
  {#if problems.length}
    <div role="list" aria-label="Problems">
      {#each problems as p, i (i)}<PreviewRow text={p.message} note="{basename(p.path)}, line {p.line}" />{/each}
    </div>
  {:else}
    <p class="about">No problems in this workspace.</p>
  {/if}
</PanelPreview>
