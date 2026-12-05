<script lang="ts">
  // A bordered, scrolling list of files, each with a short count after it ("3 requests"):
  // what an edit across files changes, shown before anything is written (Rename
  // variable, Rename Auth configuration, Set authorization…, Set header…). Paths are
  // shown relative to the workspace. A file given its `items` (the requests' names) is a
  // disclosure that lists them below it. See docs/controls.md "FileCounts".
  import { app } from "../lib/store.svelte";
  import { relativePath } from "../lib/http";
  import DisclosureButton from "./DisclosureButton.svelte";
  import NameList from "./NameList.svelte";

  interface Props {
    /** The files, in order: each `path` (absolute) with its `detail`, and the names behind the detail. */
    files: readonly { path: string; detail: string; items?: readonly string[] }[];
    /** The list's accessible name ("Files to update"). */
    label: string;
    /** No border of its own: it sits inside a Summary, below its rows. */
    flush?: boolean;
  }
  let { files, label, flush = false }: Props = $props();

  const uid = Math.random().toString(36).slice(2);
  let open = $state<string[]>([]);
  const where = (path: string) => (app.root ? relativePath(app.root, path).replace(/^\.\//, "") : path);
</script>

<ul class="file-counts" class:flush aria-label={label}>
  {#each files as row, i (row.path)}
    {@const shown = !!row.items?.length && open.includes(row.path)}
    <li><div class="line" class:disclosure-row={!!row.items?.length}>{#if row.items?.length}<DisclosureButton expanded={shown} controls="files-{uid}-{i}" ontoggle={(on) => (open = on ? [...open, row.path] : open.filter((p) => p !== row.path))}><span class="mono ellipsis">{where(row.path)}</span></DisclosureButton>{:else}<span class="mono ellipsis">{where(row.path)}</span>{/if}<span class="count">{row.detail}</span></div>{#if shown}<NameList id="files-{uid}-{i}" groups={[{ path: row.path, names: row.items ?? [] }]} label={`In ${where(row.path)}`} />{/if}</li>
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
    max-height: 240px;
    overflow: auto;
    border: 1px solid var(--border);
    border-radius: var(--radius);
  }
  .flush {
    border: none;
    border-radius: 0;
  }
  /* Each line runs the list's full width, so a line's hover fill does. */
  .line {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    min-height: var(--row);
    padding: 0 var(--space-3);
  }
  .line > .mono,
  .line > :global(.disclosure) {
    flex: 1;
    min-width: 0;
    justify-content: flex-start;
  }
  li :global(.names) {
    padding-right: var(--space-3);
    padding-left: calc(var(--space-3) + 12px + var(--space-1));
  }
  .count {
    flex: none;
    font-size: 12px;
    color: var(--muted);
  }
</style>
