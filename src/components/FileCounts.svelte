<script lang="ts">
  // A bordered, scrolling list of files, each with a short count after it ("3 requests"):
  // what an edit across files changes, shown before anything is written (Rename
  // variable, Rename Auth configuration, Set authorization…, Set header…). Paths are
  // shown relative to the workspace. See docs/controls.md "FileCounts".
  import { app } from "../lib/store.svelte";
  import { relativePath } from "../lib/http";

  interface Props {
    /** The files, in order: each `path` (absolute) with its `detail`. */
    files: readonly { path: string; detail: string }[];
    /** The list's accessible name ("Files to update"). */
    label: string;
    /**
     * Rows to keep room for, so the list doesn't grow or shrink as the files change
     * while the user chooses (stable layout): at most the list's height. 0, the default,
     * sizes it to its rows.
     */
    rows?: number;
    /** No border of its own: it sits inside a Summary, below its rows. */
    flush?: boolean;
  }
  let { files, label, rows = 0, flush = false }: Props = $props();

  const where = (path: string) => (app.root ? relativePath(app.root, path).replace(/^\.\//, "") : path);
</script>

<ul class="file-counts" class:flush aria-label={label} style:--rows={rows}>
  {#each files as row (row.path)}
    <li><span class="mono ellipsis">{where(row.path)}</span><span class="count">{row.detail}</span></li>
  {/each}
</ul>

<style>
  .file-counts {
    --row: 23px;
    list-style: none;
    margin: 0;
    padding: 4px 0;
    width: 100%;
    box-sizing: border-box;
    min-height: calc(min(var(--rows), 7.6) * var(--row) + 10px);
    max-height: 185px;
    overflow: auto;
    border: 1px solid var(--border);
    border-radius: var(--radius);
  }
  .flush {
    border: none;
    border-radius: 0;
  }
  li {
    display: flex;
    align-items: baseline;
    gap: var(--space-3);
    height: var(--row);
    box-sizing: border-box;
    padding: 3px var(--space-3);
  }
  .mono {
    flex: 1;
    min-width: 0;
  }
  .count {
    flex: none;
    font-size: 12px;
    color: var(--muted);
  }
</style>
